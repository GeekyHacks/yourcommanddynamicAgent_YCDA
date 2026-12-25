'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { mapJobToViewModel, createOperatorViewProvider } = require('../operatorPanel');
const { panelHtml } = require('../operatorPanelHtml');

function sampleJob(overrides = {}) {
  const now = new Date().toISOString();
  return {
    id: 'job-1',
    createdAt: now,
    updatedAt: now,
    status: 'running',
    role: 'FOCWARE Engineer',
    skills: ['security-review'],
    goal: 'Add a feature',
    phase: 'plan',
    turns: 0,
    checkpoints: [],
    blocked: null,
    ...overrides,
  };
}

test('maps a running plan-phase job to a friendly view model', () => {
  const view = mapJobToViewModel(sampleJob());
  assert.deepEqual(view, {
    id: 'job-1',
    status: 'running',
    phase: 'plan',
    friendlyStatus: 'In progress',
    friendlyPhase: 'Planning',
    progressStep: 0,
    goal: 'Add a feature',
    role: 'FOCWARE Engineer',
    blockedDecision: null,
    blockedAt: null,
    awaiting: null,
    lastCheckpoint: null,
    checkpointCount: 0,
    updatedAt: view.updatedAt,
  });
});

test('maps a job waiting for approval to a Waiting for approval view model', () => {
  const view = mapJobToViewModel(
    sampleJob({
      awaiting: { kind: 'request-authorization', at: '2026-01-01T00:00:00.000Z' },
    }),
  );
  assert.equal(view.friendlyStatus, 'Waiting for approval');
  assert.deepEqual(view.awaiting, {
    kind: 'request-authorization',
    at: '2026-01-01T00:00:00.000Z',
  });
});

test('maps a blocked job to a view model carrying its blocked decision', () => {
  const view = mapJobToViewModel(
    sampleJob({
      status: 'blocked',
      phase: 'implement',
      blocked: {
        decision: 'Approval needed for the schema change.',
        at: '2026-01-01T00:00:00.000Z',
      },
      checkpoints: [{ phase: 'plan', at: 'x', summary: 'Planned' }],
    }),
  );
  assert.equal(view.friendlyStatus, 'Waiting for a decision');
  assert.equal(view.progressStep, 2);
  assert.equal(view.blockedDecision, 'Approval needed for the schema change.');
  assert.equal(view.blockedAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(view.lastCheckpoint, { phase: 'plan', summary: 'Planned' });
  assert.equal(view.checkpointCount, 1);
});

test('maps a complete job to Done with the final timeline step', () => {
  const view = mapJobToViewModel(sampleJob({ status: 'complete', phase: 'done' }));
  assert.equal(view.friendlyStatus, 'Done');
  assert.equal(view.friendlyPhase, 'Done');
  assert.equal(view.progressStep, 5);
});

test('truncates long goals and blocked decisions for safe display', () => {
  const view = mapJobToViewModel(
    sampleJob({
      goal: 'x'.repeat(300),
      blocked: { decision: 'y'.repeat(500), at: 'x' },
    }),
  );
  assert.ok(view.goal.length <= 141);
  assert.ok(view.blockedDecision.length <= 241);
});

test('a provider without a workspace reports guidance instead of jobs', async () => {
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: () => {},
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => null,
    isOnboarded: async () => true,
  });
  await provider.resolveWebviewView(webviewView);
  assert.equal(webviewView.webview.options.enableScripts, true);
  assert.ok(webviewView.webview.html.length > 0);
  assert.deepEqual(
    posted.map((message) => message.type),
    ['jobsUpdated'],
  );
  assert.match(posted[0].payload.notice, /Open a local folder/);
  assert.deepEqual(posted[0].payload.jobs, []);
});

test('a provider lists jobs and answers getJob with a detail view model', async () => {
  const store = {
    async list() {
      return [sampleJob({ id: 'job-a' })];
    },
    async load(id) {
      return sampleJob({ id });
    },
  };
  let receiveHandler;
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: (handler) => {
        receiveHandler = handler;
      },
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\\Work\\project',
    storeFactory: () => store,
    pollIntervalMs: 60000,
  });
  await provider.resolveWebviewView(webviewView);

  const initial = posted.find((message) => message.type === 'jobsUpdated');
  assert.ok(initial, 'an initial jobsUpdated message is sent');
  assert.equal(initial.payload.jobs.length, 1);
  assert.equal(initial.payload.jobs[0].friendlyStatus, 'In progress');

  await receiveHandler({ v: 1, type: 'getJob', payload: { id: 'job-a' } });
  await new Promise((resolve) => setImmediate(resolve));
  const detail = posted.find((message) => message.type === 'jobDetail');
  assert.ok(detail, 'a jobDetail message is sent');
  assert.equal(detail.payload.id, 'job-a');
});

test('a provider fails closed with a friendly message when a job record is corrupt', async () => {
  const store = {
    async list() {
      throw new Error('Corrupt job record at .ycda/jobs/bad.json: unexpected token');
    },
  };
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: () => {},
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\\Work\\project',
    storeFactory: () => store,
    pollIntervalMs: 60000,
  });
  await provider.resolveWebviewView(webviewView);
  const error = posted.find((message) => message.type === 'error');
  assert.ok(error, 'an error message is sent');
  assert.match(error.payload.message, /could not be read/);
});

test('a provider answers listPresets and runs a startJob request through the injected runner', async () => {
  const store = {
    async list() {
      return [];
    },
  };
  let receiveHandler;
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: (handler) => {
        receiveHandler = handler;
      },
    },
    onDidDispose: () => {},
  };
  const ran = [];
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\\Work\\project',
    storeFactory: () => store,
    pollIntervalMs: 60000,
    presets: [{ id: 'implement', title: 'Implement', description: 'Build it' }],
    buildSpec: (presetId, goal) => ({ spec: { role: 'R', skills: [], goal } }),
    runJob: async (spec) => {
      ran.push(spec);
      return { ok: true, id: 'job-9' };
    },
  });
  await provider.resolveWebviewView(webviewView);

  await receiveHandler({ v: 1, type: 'listPresets', payload: {} });
  const presets = posted.find((message) => message.type === 'presets');
  assert.ok(presets, 'a presets message is sent');
  assert.equal(presets.payload.presets[0].id, 'implement');

  await receiveHandler({ v: 1, type: 'startJob', payload: { preset: 'implement', goal: 'Do it' } });
  assert.deepEqual(ran, [{ role: 'R', skills: [], goal: 'Do it' }]);
  const started = posted.find((message) => message.type === 'jobStarted');
  assert.ok(started, 'a jobStarted message is sent');
  assert.equal(started.payload.id, 'job-9');
});

test('a provider reports an error when a startJob request uses an unknown preset', async () => {
  const store = {
    async list() {
      return [];
    },
  };
  let receiveHandler;
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: (handler) => {
        receiveHandler = handler;
      },
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\\Work\\project',
    storeFactory: () => store,
    pollIntervalMs: 60000,
    buildSpec: () => ({ error: 'Unknown preset.' }),
    runJob: async () => ({ ok: true, id: 'never-used' }),
  });
  await provider.resolveWebviewView(webviewView);

  await receiveHandler({ v: 1, type: 'startJob', payload: { preset: 'nope', goal: 'x' } });
  const error = posted.find((message) => message.type === 'error');
  assert.ok(error, 'an error message is sent');
  assert.equal(error.payload.message, 'Unknown preset.');
});

test('a job change event refreshes the job list for the watched workspace only', async () => {
  const { createJobEvents } = require('../jobEvents');
  const jobEvents = createJobEvents();
  let listed = 0;
  const store = {
    async list() {
      listed += 1;
      return [];
    },
  };
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: () => {},
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\\Work\\project',
    storeFactory: () => store,
    pollIntervalMs: 60000,
    jobEvents,
  });
  await provider.resolveWebviewView(webviewView);
  const before = listed;

  jobEvents.emitChange('C:\\Work\\project');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(listed > before, 'a matching change triggers a refresh');

  const afterMatching = listed;
  jobEvents.emitChange('C:\\Other\\project');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(listed, afterMatching, 'a change in another workspace is ignored');
});
test('a copyJobDetails request writes the job summary to the clipboard and confirms', async () => {
  const store = {
    async list() {
      return [];
    },
    async load(id) {
      return sampleJob({
        id,
        status: 'blocked',
        blocked: { decision: 'Need owner approval', at: '2026-01-01T00:00:00.000Z' },
      });
    },
  };
  let receiveHandler;
  let clipped = null;
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: (handler) => {
        receiveHandler = handler;
      },
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\Work\project',
    storeFactory: () => store,
    pollIntervalMs: 60000,
    isOnboarded: async () => true,
    writeClipboard: async (text) => {
      clipped = text;
    },
  });
  await provider.resolveWebviewView(webviewView);

  await receiveHandler({ v: 1, type: 'copyJobDetails', payload: { id: 'job-1' } });
  assert.ok(clipped.includes('job-1'));
  assert.ok(clipped.includes('Need owner approval'));
  const notice = posted.find((message) => message.type === 'notice');
  assert.ok(notice, 'a notice message is sent');
  assert.match(notice.payload.message, /copied/i);
});

test('a provider shows onboarding when unseen and persists the dismissal', async () => {
  let seen = false;
  let receiveHandler;
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: (handler) => {
        receiveHandler = handler;
      },
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\Work\project',
    storeFactory: () => ({
      async list() {
        return [];
      },
    }),
    pollIntervalMs: 60000,
    isOnboarded: async () => seen,
    markOnboarded: async () => {
      seen = true;
    },
  });
  await provider.resolveWebviewView(webviewView);
  const onboarding = posted.find((message) => message.type === 'onboarding');
  assert.ok(onboarding, 'an onboarding message is sent');
  assert.ok(onboarding.payload.text.length > 0);

  await receiveHandler({ v: 1, type: 'dismissOnboarding', payload: {} });
  assert.equal(seen, true);
});

test('a provider skips onboarding once it has been seen', async () => {
  const posted = [];
  const webviewView = {
    webview: {
      options: {},
      html: '',
      postMessage: (message) => posted.push(JSON.parse(message)),
      onDidReceiveMessage: () => {},
    },
    onDidDispose: () => {},
  };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => 'C:\Work\project',
    storeFactory: () => ({
      async list() {
        return [];
      },
    }),
    pollIntervalMs: 60000,
    isOnboarded: async () => true,
  });
  await provider.resolveWebviewView(webviewView);
  assert.equal(
    posted.find((message) => message.type === 'onboarding'),
    undefined,
  );
});

test('registers the message handler before loading the webview HTML', async () => {
  const order = [];
  const webview = {
    options: {},
    postMessage: () => {},
    onDidReceiveMessage: () => {
      order.push('receive');
    },
  };
  Object.defineProperty(webview, 'html', {
    get() {
      return '';
    },
    set() {
      order.push('html');
    },
  });
  const webviewView = { webview, onDidDispose: () => {} };
  const provider = createOperatorViewProvider(null, {
    getTargetRoot: () => null,
    isOnboarded: async () => true,
  });
  await provider.resolveWebviewView(webviewView);
  assert.deepEqual(order, ['receive', 'html']);
});

test('the webview script parses JSON string messages from the host', () => {
  assert.match(panelHtml(), /JSON\.parse\(message\)/);
});

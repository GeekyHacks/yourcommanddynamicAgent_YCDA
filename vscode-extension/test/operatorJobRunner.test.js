'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createOperatorJobRunner } = require('../operatorJobRunner');
const { createJobStore } = require('../jobStore');
const { createJobEvents } = require('../jobEvents');

function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ycda-operator-'));
  const agents = path.join(root, '.github', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(
    path.join(agents, 'focware-engineer.agent.md'),
    ['---', 'name: FOCWARE Engineer', 'description: "Primary working agent."', '---', 'body'].join(
      '\n',
    ),
    'utf8',
  );
  return root;
}

function modelWith(actions) {
  return {
    name: 'Test model',
    sendRequest() {
      assert.ok(actions.length, 'No extra model turn is allowed');
      const action = actions.shift();
      return {
        text: (async function* () {
          yield JSON.stringify(action);
        })(),
      };
    },
  };
}

function createVscode(root, { approve = true } = {}) {
  return {
    LanguageModelChatMessage: {
      User: (content) => ({ role: 'user', content }),
      Assistant: (content) => ({ role: 'assistant', content }),
    },
    FileSystemError: class FileSystemError extends Error {},
    CancellationTokenSource: class {
      constructor() {
        this.token = {
          isCancellationRequested: false,
          onCancellationRequested: () => ({ dispose() {} }),
        };
      }
      dispose() {}
    },
    window: {
      activeTextEditor: undefined,
      showWarningMessage: async () => (approve ? 'Approve request' : 'Cancel'),
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: root, scheme: 'file' } }],
      getWorkspaceFolder: () => undefined,
    },
  };
}

async function waitForStatus(store, jobId, statuses, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const job = await store.load(jobId);
    if (statuses.includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for status ${statuses.join(' or ')}`);
}

async function waitForJobs(store, count, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const jobs = await store.list();
    if (jobs.length >= count) return jobs;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for a persisted job');
}

test('run requires a local folder', async () => {
  const vscode = createVscode(fixtureRoot());
  vscode.workspace.workspaceFolders = [];
  const runner = createOperatorJobRunner(vscode, {});
  const result = await runner.run({ role: 'FOCWARE Engineer', skills: [], goal: 'Do it' });
  assert.deepEqual(result, { ok: false, error: 'Open a local folder to run a YCDA job.' });
});

test('run reports when no model is selected', async () => {
  const vscode = createVscode(fixtureRoot());
  const runner = createOperatorJobRunner(vscode, { selectModels: async () => [] });
  const result = await runner.run({ role: 'FOCWARE Engineer', skills: [], goal: 'Do it' });
  assert.deepEqual(result, {
    ok: false,
    error: 'Select a model in Copilot Chat to run a YCDA job.',
  });
});

test('run does not start a job when authorization is denied', async () => {
  const root = fixtureRoot();
  const vscode = createVscode(root, { approve: false });
  const runner = createOperatorJobRunner(vscode, { selectModels: async () => [modelWith([])] });
  const result = await runner.run({ role: 'FOCWARE Engineer', skills: [], goal: 'Do it' });
  assert.equal(result.ok, false);
  assert.match(result.error, /not authorized/);
  const store = createJobStore(root);
  const jobs = await store.list();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'blocked');
  assert.equal(jobs[0].awaiting, null);
  assert.match(jobs[0].blocked.decision, /not authorized/);
});

test('run persists a waiting-for-approval job before the consent is resolved', async () => {
  const root = fixtureRoot();
  const vscode = createVscode(root);
  let resolveApproval;
  vscode.window.showWarningMessage = () =>
    new Promise((resolve) => {
      resolveApproval = resolve;
    });
  const runner = createOperatorJobRunner(vscode, {
    selectModels: async () => [modelWith([])],
  });
  const store = createJobStore(root);
  const runPromise = runner.run({ role: 'FOCWARE Engineer', skills: [], goal: 'Do it' });
  const jobs = await waitForJobs(store, 1);
  assert.equal(jobs[0].status, 'running');
  assert.equal(jobs[0].awaiting.kind, 'request-authorization');

  resolveApproval('Approve request');
  const result = await runPromise;
  assert.equal(result.ok, true);
  const cleared = await store.load(result.id);
  assert.equal(cleared.awaiting, null);
});

test('run persists the initial job, returns its id, and completes all phases', async () => {
  const root = fixtureRoot();
  const vscode = createVscode(root);
  const jobEvents = createJobEvents();
  const actions = ['plan', 'test', 'implement', 'review', 'verify'].map((phase) => ({
    action: 'answer',
    message: `${phase} summary`,
  }));
  const runner = createOperatorJobRunner(vscode, {
    jobEvents,
    selectModels: async () => [modelWith(actions)],
  });
  const result = await runner.run({ role: 'FOCWARE Engineer', skills: [], goal: 'Do it' });
  assert.equal(result.ok, true);
  assert.equal(typeof result.id, 'string');

  const store = createJobStore(root);
  const job = await waitForStatus(store, result.id, ['complete', 'blocked']);
  assert.equal(job.status, 'complete');
  assert.equal(job.phase, 'done');
  assert.deepEqual(
    job.checkpoints.map((entry) => entry.phase),
    ['plan', 'test', 'implement', 'review', 'verify'],
  );
});

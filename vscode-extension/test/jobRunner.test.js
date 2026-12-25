'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createJobRunner, parseJobSpec } = require('../jobRunner');

const vscode = {
  LanguageModelChatMessage: {
    User: (content) => ({ role: 'user', content }),
    Assistant: (content) => ({ role: 'assistant', content }),
  },
  FileSystemError: class FileSystemError {},
};

function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ycda-runner-'));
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

function responseWith() {
  const output = [];
  return {
    output,
    markdown: (text) => output.push(text),
  };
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

function executeRecorder() {
  const executed = [];
  return {
    executed,
    async execute(action) {
      executed.push(action);
      return { ok: true, message: `Handled ${action.action}.` };
    },
  };
}

function spec(root, overrides = {}) {
  return {
    role: 'FOCWARE Engineer',
    skills: ['security-review'],
    goal: 'Add a feature',
    ...overrides,
  };
}

async function runJob(root, model, specValue, requestTools, options = {}) {
  const response = responseWith();
  const token = { isCancellationRequested: false };
  await createJobRunner(vscode, { ycdaRoot: root, ...options })(
    { command: 'run-job', model, prompt: JSON.stringify(specValue) },
    { history: [] },
    response,
    token,
    requestTools,
    { uri: { fsPath: root, scheme: 'file' } },
    [],
  );
  return response;
}

function savedJobs(root) {
  const dir = path.join(root, '.ycda', 'jobs');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
}

function savedJob(root) {
  const names = savedJobs(root);
  assert.equal(names.length, 1);
  return JSON.parse(fs.readFileSync(path.join(root, '.ycda', 'jobs', names[0]), 'utf8'));
}

test('parseJobSpec accepts a valid job spec and rejects malformed ones', () => {
  assert.deepEqual(parseJobSpec('{"role":"R","skills":["a","a"],"goal":"G"}').spec, {
    role: 'R',
    skills: ['a'],
    goal: 'G',
    jobId: undefined,
    decision: undefined,
  });
  for (const invalid of [
    '',
    'not json',
    '{"role":"R"}',
    '{"role":"R","goal":"G","skills":"nope"}',
    '{"role":"R","skills":[],"goal":""}',
    '{"role":"R","skills":[],"goal":"G","jobId":5}',
  ]) {
    assert.ok(parseJobSpec(invalid).error, `expected rejection for ${invalid}`);
  }
});

test('runs all five phases and persists a complete job with a checkpoint per phase', async () => {
  const root = fixtureRoot();
  const tools = executeRecorder();
  const actions = ['plan', 'test', 'implement', 'review', 'verify'].map((phase) => ({
    action: 'answer',
    message: `${phase} summary`,
  }));
  const response = await runJob(root, modelWith(actions), spec(root), tools);

  const job = savedJob(root);
  assert.equal(job.status, 'complete');
  assert.equal(job.phase, 'done');
  assert.deepEqual(
    job.checkpoints.map((entry) => entry.phase),
    ['plan', 'test', 'implement', 'review', 'verify'],
  );
  assert.match(response.output.join('\n'), /completed all phases/);
});

test('a BLOCKED answer stops the job and persists the exact missing decision', async () => {
  const root = fixtureRoot();
  const response = await runJob(
    root,
    modelWith([{ action: 'answer', message: 'BLOCKED: need owner approval for schema' }]),
    spec(root),
    executeRecorder(),
  );

  const job = savedJob(root);
  assert.equal(job.status, 'blocked');
  assert.equal(job.blocked.decision, 'need owner approval for schema');
  assert.match(response.output.join('\n'), /need owner approval for schema/);
  assert.equal(job.turns, 1);
});

test('an unknown role blocks before any model request and persists the decision', async () => {
  const root = fixtureRoot();
  const tools = executeRecorder();
  const response = await runJob(root, modelWith([]), spec(root, { role: 'Ghost' }), tools);

  const job = savedJob(root);
  assert.equal(job.status, 'blocked');
  assert.match(job.blocked.decision, /"Ghost" is not defined/);
  assert.match(response.output.join('\n'), /is not defined/);
  assert.equal(tools.executed.length, 0);
});

test('resume without a decision stays blocked; a supplied decision continues the job', async () => {
  const root = fixtureRoot();
  await runJob(
    root,
    modelWith([{ action: 'answer', message: 'BLOCKED: need database approval' }]),
    spec(root),
    executeRecorder(),
  );
  const jobId = savedJob(root).id;

  const blockedResponse = await runJob(
    root,
    modelWith([]),
    spec(root, { jobId }),
    executeRecorder(),
  );
  assert.equal(savedJob(root).status, 'blocked');
  assert.match(blockedResponse.output.join('\n'), /need database approval/);

  const actions = ['plan', 'test', 'implement', 'review', 'verify'].map((phase) => ({
    action: 'answer',
    message: `${phase} summary`,
  }));
  await runJob(
    root,
    modelWith(actions),
    spec(root, { jobId, decision: 'database approved' }),
    executeRecorder(),
  );

  const resumed = savedJob(root);
  assert.equal(resumed.status, 'complete');
  assert.equal(resumed.checkpoints[0].phase, 'plan');
});

test('plan phase is read-only and never dispatches edits or commands', async () => {
  const root = fixtureRoot();
  const tools = executeRecorder();
  const actions = [
    { action: 'edit_file', path: 'README.md', content: 'x' },
    { action: 'run_command', command: ['node', '--version'] },
    { action: 'answer', message: 'plan summary' },
    { action: 'answer', message: 'test summary' },
    { action: 'answer', message: 'implement summary' },
    { action: 'answer', message: 'review summary' },
    { action: 'answer', message: 'verify summary' },
  ];
  await runJob(root, modelWith(actions), spec(root), tools);

  assert.equal(tools.executed.length, 0);
  assert.equal(savedJob(root).status, 'complete');
});

test('resuming a completed job does not re-run phases', async () => {
  const root = fixtureRoot();
  const actions = ['plan', 'test', 'implement', 'review', 'verify'].map((phase) => ({
    action: 'answer',
    message: `${phase} summary`,
  }));
  await runJob(root, modelWith(actions), spec(root), executeRecorder());
  const jobId = savedJob(root).id;

  const response = await runJob(root, modelWith([]), spec(root, { jobId }), executeRecorder());
  assert.match(response.output.join('\n'), /already complete/);
  assert.equal(savedJob(root).status, 'complete');
});

test('a checkpoint action persists a note when the phase does not complete', async () => {
  const root = fixtureRoot();
  const actions = [
    { action: 'checkpoint', message: 'mid-plan note' },
    { action: 'answer', message: 'BLOCKED: need more context' },
  ];
  await runJob(root, modelWith(actions), spec(root), executeRecorder());

  const job = savedJob(root);
  assert.equal(job.status, 'blocked');
  assert.equal(job.phase, 'plan');
  assert.deepEqual(
    job.checkpoints.map((entry) => entry.summary),
    ['mid-plan note'],
  );
});

test('emits a change event for the workspace after job writes', async () => {
  const { createJobEvents } = require('../jobEvents');
  const root = fixtureRoot();
  const jobEvents = createJobEvents();
  const changes = [];
  const unsubscribe = jobEvents.onChange((changedRoot) => changes.push(changedRoot));
  const actions = ['plan', 'test', 'implement', 'review', 'verify'].map((phase) => ({
    action: 'answer',
    message: `${phase} summary`,
  }));
  await runJob(root, modelWith(actions), spec(root), executeRecorder(), { jobEvents });
  unsubscribe();

  assert.ok(changes.length >= 1);
  assert.ok(changes.every((changedRoot) => changedRoot === root));
});

test('a cancelled job is persisted as blocked with a resumable decision', async () => {
  const root = fixtureRoot();
  const response = responseWith();
  const token = { isCancellationRequested: true };
  await createJobRunner(vscode, { ycdaRoot: root })(
    { command: 'run-job', model: modelWith([]), prompt: JSON.stringify(spec(root)) },
    { history: [] },
    response,
    token,
    executeRecorder(),
    { uri: { fsPath: root, scheme: 'file' } },
    [],
  );

  const job = savedJob(root);
  assert.equal(job.status, 'blocked');
  assert.match(job.blocked.decision, /cancelled/i);
  assert.match(response.output.join('\n'), /cancelled/i);
});

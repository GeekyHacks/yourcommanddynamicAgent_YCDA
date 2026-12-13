const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createDeadline } = require('../requestDeadline');
const { readModelResponse } = require('../modelResponseRunner');
const { createAgentHandler } = require('../agent');

const parentToken = { isCancellationRequested: false };
const never = () => new Promise(() => {});
const response = (text) => ({ text: (async function* () { yield text; })() });

test('analysis send attempts time out at 90 seconds and stop after three attempts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deadline = createDeadline(parentToken, 600_000, 'analysis-timeout');
  const tokens = [];
  const failures = [];
  const pending = readModelResponse({
    sendRequest(_messages, _options, token) {
      tokens.push(token);
      return never();
    },
  }, [], deadline.token, [], {
    modelFailure: (...args) => failures.push(args), modelRequest() {},
  }, 1, deadline);
  await nextTurn();
  t.mock.timers.tick(89_999);
  await nextTurn();
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].isCancellationRequested, false);
  for (let index = 0; index < 3; index += 1) {
    t.mock.timers.tick(index === 0 ? 1 : 90_000);
    await nextTurn();
    assert.equal(tokens[index].isCancellationRequested, true);
  }
  assert.deepEqual(await pending, { timeoutFailure: true });
  assert.equal(tokens.length, 3);
  assert.deepEqual(failures.map((args) => [args[1], args[2], args[4]]),
    [[1, 'timeout', true], [2, 'timeout', true], [3, 'timeout', false]]);
  deadline.dispose();
});

test('one deadline covers send and stream; partial and late output is discarded', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deadline = createDeadline(parentToken, 600_000, 'analysis-timeout');
  let finishSend;
  let finishStream;
  let attempts = 0;
  let firstToken;
  const pending = readModelResponse({
    async sendRequest(_messages, _options, token) {
      attempts += 1;
      if (attempts > 1) return response('recovered');
      firstToken = token;
      await new Promise((resolve) => { finishSend = resolve; });
      return { text: (async function* () {
        yield 'partial action';
        await new Promise((resolve) => { finishStream = resolve; });
        yield 'late action';
      })() };
    },
  }, [], deadline.token, [], undefined, 1, deadline);
  await nextTurn();
  t.mock.timers.tick(60_000);
  finishSend();
  await nextTurn();
  t.mock.timers.tick(29_999);
  await nextTurn();
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  await nextTurn();
  assert.deepEqual(await pending, { text: 'recovered' });
  assert.equal(firstToken.isCancellationRequested, true);
  finishStream();
  await nextTurn();
  assert.equal(attempts, 2);
  deadline.dispose();
});

test('timeouts and connection failures share the same three-attempt budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deadline = createDeadline(parentToken, 600_000, 'analysis-timeout');
  let attempts = 0;
  const pending = readModelResponse({
    async sendRequest() {
      attempts += 1;
      if (attempts === 2) throw { code: 'ERR_CONNECTION_RESET' };
      return never();
    },
  }, [], deadline.token, [], undefined, 1, deadline);
  await nextTurn();
  t.mock.timers.tick(90_000);
  await nextTurn();
  assert.equal(attempts, 3);
  t.mock.timers.tick(90_000);
  assert.deepEqual(await pending, { timeoutFailure: true });
  assert.equal(attempts, 3);
  deadline.dispose();
});

function setup(model, execute = async () => ({ ok: true, message: 'Inspected' })) {
  const output = [];
  const trace = [];
  let ended = false;
  let authorize = async () => ({ ok: true });
  const handler = createAgentHandler({
    LanguageModelChatMessage: { User: (content) => ({ content }), Assistant: (content) => ({ content }) },
    window: {},
    workspace: { workspaceFolders: [] },
  }, {
    authorizeAnalysis: (...args) => authorize(...args),
    execute,
    endAnalysis() { ended = true; },
  }, { outputChannel: { appendLine: (line) => trace.push(line) } });
  return {
    output, trace,
    get ended() { return ended; },
    set authorize(callback) { authorize = callback; },
    run: () => handler({ command: 'analyze', prompt: '', model }, { history: [] },
      { markdown: (text) => output.push(text) }, parentToken),
  };
}

test('overall 10-minute limit starts after approval and prevents late model actions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let approve;
  let finish;
  const tokens = [];
  let actions = 0;
  const state = setup({
    sendRequest(_messages, _options, token) {
      tokens.push(token);
      return new Promise((resolve) => { finish = resolve; });
    },
  }, async () => { actions += 1; return { ok: true, message: 'Inspected' }; });
  state.authorize = () => new Promise((resolve) => { approve = resolve; });
  const pending = state.run();
  await nextTurn();
  t.mock.timers.tick(700_000);
  approve({ ok: true });
  await nextTurn();
  assert.equal(tokens.length, 1);
  for (let index = 0; index < 7; index += 1) {
    t.mock.timers.tick(80_000);
    finish(response('{"action":"read_file","path":"README.md"}'));
    await nextTurn();
  }
  assert.equal(actions, 7);
  t.mock.timers.tick(39_999);
  await nextTurn();
  assert.equal(state.ended, false);
  t.mock.timers.tick(1);
  await pending;
  assert.equal(state.ended, true);
  assert.equal(tokens.at(-1).isCancellationRequested, true);
  assert.match(state.output.join('\n'), /10-minute.*incomplete/i);
  assert.match(state.trace.join('\n'), /stage=analysis-timeout.*reportStatus=not-created/);
  finish(response('{"action":"create_file","path":"ycda-analysis/project-summary.md","content":"late"}'));
  await nextTurn();
  assert.equal(actions, 7);
  assert.equal(tokens.length, 8);
});

test('overall timeout stops a stalled tool and reports uncertain in-flight report writes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let toolToken;
  let finish;
  let sends = 0;
  const state = setup({
    async sendRequest() {
      sends += 1;
      return response('{"action":"create_file","path":"ycda-analysis/project-summary.md","content":"report"}');
    },
  }, (_action, _folder, token) => {
    toolToken = token;
    return new Promise((resolve) => { finish = resolve; });
  });
  const pending = state.run();
  await nextTurn();
  t.mock.timers.tick(600_000);
  await pending;
  assert.equal(toolToken.isCancellationRequested, true);
  assert.match(state.trace.join('\n'), /stage=analysis-timeout.*reportStatus=write-pending/);
  assert.match(state.output.join('\n'), /report write.*pending/i);
  assert.doesNotMatch(state.output.join('\n'), /No report was created/);
  const outputCount = state.output.length;
  finish({ ok: true, message: 'Created' });
  await nextTurn();
  assert.equal(sends, 1);
  assert.equal(state.output.length, outputCount);
});

test('parent cancellation interrupts a stalled send immediately without retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const parent = createDeadline(parentToken, 1000, 'cancelled');
  const deadline = createDeadline(parent.token, 600_000, 'analysis-timeout');
  let calls = 0;
  let childToken;
  const pending = readModelResponse({
    sendRequest(_messages, _options, token) { calls += 1; childToken = token; return never(); },
  }, [], deadline.token, [], undefined, 1, deadline);
  await nextTurn();
  t.mock.timers.tick(1000);
  assert.deepEqual(await pending, { cancelled: true });
  assert.equal(calls, 1);
  assert.equal(childToken.isCancellationRequested, true);
  deadline.dispose();
  parent.dispose();
});

test('parent cancellation interrupts a stalled stream without executing its partial action', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const parent = createDeadline(parentToken, 1000, 'cancelled');
  const deadline = createDeadline(parent.token, 600_000, 'analysis-timeout');
  let calls = 0;
  let childToken;
  const pending = readModelResponse({
    async sendRequest(_messages, _options, token) {
      calls += 1;
      childToken = token;
      return { text: (async function* () {
        yield '{"action":"read_file","path":"README.md"}';
        await never();
      })() };
    },
  }, [], deadline.token, [], undefined, 1, deadline);
  await nextTurn();
  t.mock.timers.tick(1000);
  assert.deepEqual(await pending, { cancelled: true });
  assert.equal(calls, 1);
  assert.equal(childToken.isCancellationRequested, true);
  deadline.dispose();
  parent.dispose();
});

test('a retried report write is traced accurately and later timeout cannot claim completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let writes = 0;
  const state = setup({
    async sendRequest() {
      calls += 1;
      if (calls === 1) throw { code: 'ERR_CONNECTION_RESET' };
      if (calls === 2) {
        return response('{"action":"create_file","path":"ycda-analysis/project-summary.md","content":"report"}');
      }
      return never();
    },
  }, async () => { writes += 1; return { ok: true, message: 'Created report' }; });
  const pending = state.run();
  await nextTurn();
  for (let index = 0; index < 3; index += 1) {
    t.mock.timers.tick(90_000);
    await nextTurn();
  }
  await pending;
  assert.equal(writes, 1);
  assert.equal(calls, 5);
  assert.match(state.output.join('\n'), /analysis is incomplete/i);
  assert.match(state.output.join('\n'), /report was created or updated/i);
  assert.doesNotMatch(state.output.join('\n'), /No report was created/);
  assert.match(state.trace.join('\n'), /event=action.*turn=1 attempt=2/);
  assert.match(state.trace.join('\n'), /turn=2 attempt=3.*stage=model-timeout.*reportStatus=created/);
});

test('completion and unexpected errors clean up cancellation listeners and timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let subscriptions = 0;
  const parent = {
    isCancellationRequested: false,
    onCancellationRequested() {
      subscriptions += 1;
      return { dispose() { subscriptions -= 1; } };
    },
  };
  const deadline = createDeadline(parent, 600_000, 'analysis-timeout');
  let childToken;
  assert.deepEqual(await readModelResponse({
    async sendRequest(_messages, _options, token) { childToken = token; return response('done'); },
  }, [], deadline.token, [], undefined, 1, deadline), { text: 'done' });
  const failure = new Error('Unexpected');
  await assert.rejects(readModelResponse({
    async sendRequest() { throw failure; },
  }, [], deadline.token, [], undefined, 2, deadline), (error) => error === failure);
  deadline.dispose();
  assert.equal(subscriptions, 0);
  t.mock.timers.tick(600_000);
  assert.equal(childToken.isCancellationRequested, false);
});

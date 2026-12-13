const assert = require('node:assert/strict');
const test = require('node:test');
const { createAgentHandler } = require('../agent');
const {
  MAX_CONNECTION_ATTEMPTS,
  classifyModelError,
  readModelResponse,
} = require('../modelResponseRunner');

function createVscode() {
  return {
    LanguageModelChatMessage: {
      User: (content) => ({ role: 'user', content }),
      Assistant: (content) => ({ role: 'assistant', content }),
    },
    window: {},
    workspace: { workspaceFolders: [], getWorkspaceFolder: () => undefined },
  };
}

test('does not retry past the cause-depth bound or loop through cyclic causes', async () => {
  const beyondBound = { code: 'ERR_CONNECTION_RESET' };
  let deepCause = beyondBound;
  for (let depth = 0; depth < 12; depth += 1) deepCause = { cause: deepCause };
  const cyclicCause = {};
  cyclicCause.cause = cyclicCause;

  for (const error of [deepCause, cyclicCause]) {
    let attempts = 0;
    const handler = createAgentHandler(createVscode(), {
      async authorizeRequest() {
        return { ok: true };
      },
      endAnalysis() {},
      execute() {
        assert.fail('No action should run');
      },
    });

    await assert.rejects(
      handler(
        {
          prompt: 'Summarize',
          model: {
            async sendRequest() {
              attempts += 1;
              throw error;
            },
          },
        },
        { history: [] },
        { markdown() {} },
        { isCancellationRequested: false },
      ),
      (actual) => actual === error,
    );
    assert.equal(attempts, 1);
  }
});

test('classifies nested HTTP/2 ping failures as retryable connections', () => {
  const error = {
    cause: Object.assign(new Error('net::ERR_HTTP2_PING_FAILED'), {
      code: 'ERR_HTTP2_PING_FAILED',
    }),
  };
  assert.equal(classifyModelError(error), 'connection');
  assert.equal(classifyModelError(new Error('net::ERR_HTTP2_PING_FAILED')), 'connection');
});

test('retries HTTP/2 ping failure while sending and reports the failure code', async () => {
  let attempts = 0;
  const activity = [];
  const failures = [];
  const model = {
    async sendRequest() {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error('net::ERR_HTTP2_PING_FAILED'), {
          code: 'ERR_HTTP2_PING_FAILED',
        });
      }
      return {
        text: (async function* () {
          yield '{"action":"answer","message":"Recovered"}';
        })(),
      };
    },
  };
  const result = await readModelResponse(
    model,
    [],
    { isCancellationRequested: false },
    activity,
    { modelFailure: (...args) => failures.push(args), modelRequest() {} },
    1,
  );
  assert.equal(result.text, '{"action":"answer","message":"Recovered"}');
  assert.equal(attempts, 2);
  assert.match(activity[0], /retrying model request \(2 of 3\)/);
  assert.equal(failures[0][3], 'ERR_HTTP2_PING_FAILED');
});

test('retries HTTP/2 ping failure while streaming', async () => {
  let attempts = 0;
  const activity = [];
  const model = {
    async sendRequest() {
      attempts += 1;
      if (attempts === 1) {
        return {
          text: (async function* () {
            throw Object.assign(new Error('HTTP/2 ping failed'), {
              cause: Object.assign(new Error('ERR_HTTP2_PING_FAILED'), {
                code: 'ERR_HTTP2_PING_FAILED',
              }),
            });
          })(),
        };
      }
      return { text: (async function* () { yield 'Recovered stream'; })() };
    },
  };
  const result = await readModelResponse(
    model,
    [],
    { isCancellationRequested: false },
    activity,
    undefined,
    1,
  );
  assert.deepEqual(result, { text: 'Recovered stream' });
  assert.equal(attempts, 2);
  assert.match(activity[0], /retrying model request \(2 of 3\)/);
});

test('stops after the bounded HTTP/2 ping retry count', async () => {
  let attempts = 0;
  const activity = [];
  const failures = [];
  const model = {
    async sendRequest() {
      attempts += 1;
      throw Object.assign(new Error('net::ERR_HTTP2_PING_FAILED'), {
        code: 'ERR_HTTP2_PING_FAILED',
      });
    },
  };
  const result = await readModelResponse(
    model,
    [],
    { isCancellationRequested: false },
    activity,
    { modelFailure: (...args) => failures.push(args), modelRequest() {} },
    4,
  );
  assert.deepEqual(result, { connectionFailure: true });
  assert.equal(attempts, MAX_CONNECTION_ATTEMPTS);
  assert.equal(activity.length, MAX_CONNECTION_ATTEMPTS - 1);
  assert.equal(failures.at(-1)[4], false);
});

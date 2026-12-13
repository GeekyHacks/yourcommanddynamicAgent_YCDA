const assert = require('node:assert/strict');
const test = require('node:test');
const { createAgentHandler, parseAction } = require('../agent');
const { readModelResponse } = require('../modelResponseRunner');
const { createAnalysisDiagnosticTrace } = require('../analysisDiagnosticTrace');

const token = { isCancellationRequested: false };
const read = '{"action":"read_file","path":"README.md"}';
const report = '{"action":"create_file","path":"ycda-analysis/project-summary.md","content":"Report"}';
const answer = '{"action":"answer","message":"Analysis saved."}';
const response = (...fragments) => ({
  text: (async function* () { for (const fragment of fragments) yield fragment; })(),
});

function setup(replies, inspectMessages = () => {}) {
  const output = [];
  const trace = [];
  const executed = [];
  let approvals = 0;
  let ended = false;
  let sends = 0;
  const handler = createAgentHandler({
    LanguageModelChatMessage: {
      User: (content) => ({ role: 'user', content }),
      Assistant: (content) => ({ role: 'assistant', content }),
    },
    window: {},
    workspace: { workspaceFolders: [] },
  }, {
    async authorizeAnalysis() { approvals += 1; return { ok: true }; },
    endAnalysis() { ended = true; },
    async execute(action) {
      executed.push(action);
      return { ok: true, message: 'Tool completed.' };
    },
  }, { outputChannel: { appendLine: (line) => trace.push(line) } });
  return {
    output, trace, executed,
    get sends() { return sends; },
    get approvals() { return approvals; },
    get ended() { return ended; },
    run: () => handler({
      command: 'analyze',
      prompt: 'PRIVATE_USER_PROMPT',
      model: {
        async sendRequest(messages) {
          sends += 1;
          assert.equal(output.length, 0, 'Chat activity must remain final-only');
          inspectMessages(messages, sends);
          assert.ok(replies.length, 'No extra model turn is allowed');
          return response(replies.shift());
        },
      },
    }, { history: [] }, {
      markdown: (text) => output.push(text),
      progress() { assert.fail('No live chat progress'); },
    }, token),
  };
}

test('analysis classifies rejected responses and sends specific safe correction feedback', async (t) => {
  const cases = [
    ['', 'empty-response', /no text/i],
    ['PRIVATE_RESPONSE prose', 'invalid-json', /valid JSON.*no prose/i],
    ['[{"action":"read_file","path":"PRIVATE_SOURCE"}]', 'invalid-shape', /one JSON object.*string.*action/i],
    ['{"action":"PRIVATE_UNSUPPORTED_TOOL"}', 'unsupported-action', /supported action/i],
    ['{"action":"read_file","PRIVATE_FIELD":"PRIVATE_SOURCE"}', 'invalid-fields', /exactly these fields: action, path/i],
    ['{"action":"read_file","path":{"PRIVATE_NESTED":"PRIVATE_SOURCE"}}', 'invalid-types', /path must be a string/i],
  ];
  for (const [invalid, reason, correction] of cases) {
    await t.test(reason, async () => {
      const state = setup([invalid, read, report, answer], (messages, turn) => {
        if (turn !== 2) return;
        const feedback = messages.at(-1).content;
        assert.match(feedback, correction);
        assert.doesNotMatch(feedback, /PRIVATE_/);
        assert.match(feedback, /Do not repeat completed actions/i);
        assert.equal(messages.some((message) => message.role === 'assistant' && !message.content.trim()), false);
      });
      await state.run();
      assert.equal(state.approvals, 1);
      assert.equal(state.ended, true);
      assert.deepEqual(state.executed.map((action) => action.action), ['read_file', 'create_file']);
      const diagnostics = state.trace.join('\n');
      assert.match(diagnostics, new RegExp(`event=parseFailure.*reason=${reason} retainedChars=${invalid.length} truncated=false`));
      assert.match(state.output.join('\n'), new RegExp(`Model response rejected \\(${reason}\\)`));
      assert.doesNotMatch(diagnostics + state.output.join('\n'), /PRIVATE_/);
      assert.match(state.output.join('\n'), /Analysis saved/);
    });
  }
});

test('mixed parse rejections still stop at three without executing or leaking response data', async () => {
  const state = setup([
    'PRIVATE_NOT_JSON',
    '{"action":"toString","PRIVATE_FIELD":"PRIVATE_VALUE"}',
    '{"action":"read_file","path":"PRIVATE_PATH","extra":"PRIVATE_SECRET"}',
  ]);
  await state.run();
  assert.equal(state.sends, 3);
  assert.equal(state.executed.length, 0);
  assert.match(state.output.join('\n'), /3 consecutive unusable/);
  assert.match(state.trace.join('\n'), /stage=invalid-response-limit/);
  assert.doesNotMatch(state.trace.join('\n') + state.output.join('\n'), /PRIVATE_|toString/);
});

test('shared parser preserves whole-response fences without accepting embedded or batched actions', () => {
  for (const text of [read, ` \n\`\`\`json\n${read}\n\`\`\`\n `]) {
    assert.deepEqual(parseAction(text), { action: 'read_file', path: 'README.md' });
  }
  for (const text of [
    `Here is an action:\n${read}`,
    `${read}\n${report}`,
    `[${read},${report}]`,
    '{"action":"read_file","path":"README.md","content":"extra"}',
    '{"action":"create_file","path":"report.md","content":42}',
    '{"action":"run_command","command":["node",42]}',
  ]) assert.equal(parseAction(text), undefined);
});

test('successful actions reset the rejection guard after two consecutive parse failures', async () => {
  const state = setup(['bad JSON', '', read, 'bad JSON', '', report, answer]);
  await state.run();
  assert.equal(state.sends, 7);
  assert.equal(state.executed.length, 2);
  assert.match(state.output.join('\n'), /Analysis saved/);
  assert.doesNotMatch(state.output.join('\n'), /3 consecutive unusable/);
});

test('output truncation is distinguished from an exact-limit complete response', async () => {
  const atLimit = read.padEnd(64 * 1024);
  const complete = await readModelResponse({ sendRequest: async () => response(atLimit) },
    [], token, [], undefined, 1);
  assert.deepEqual(complete, { text: atLimit });
  assert.deepEqual(parseAction(complete.text), { action: 'read_file', path: 'README.md' });
  for (const fragments of [[atLimit + 'x'], [atLimit, 'x']]) {
    const truncated = await readModelResponse({ sendRequest: async () => response(...fragments) },
      [], token, [], undefined, 1);
    assert.equal(truncated.text.length, 64 * 1024);
    assert.equal(truncated.truncated, true);
  }
});

test('analysis never executes a clipped valid prefix and instead requests a shorter response', async () => {
  const clipped = read.padEnd(64 * 1024) + 'PRIVATE_TRAILING_RESPONSE';
  const state = setup([clipped, read, report, answer], (messages, turn) => {
    if (turn === 2) assert.match(messages.at(-1).content, /exceeded.*65,536.*shorter/i);
  });
  await state.run();
  assert.deepEqual(state.executed.map((action) => action.action), ['read_file', 'create_file']);
  assert.match(state.trace.join('\n'), /event=parseFailure.*reason=output-limit retainedChars=65536 truncated=true/);
  assert.doesNotMatch(state.trace.join('\n') + state.output.join('\n'), /PRIVATE_/);
});

test('a connection retry discards both partial text and its truncation marker', async () => {
  let attempts = 0;
  const result = await readModelResponse({
    async sendRequest() {
      attempts += 1;
      if (attempts > 1) return response(read);
      return { text: (async function* () {
        yield 'x'.repeat(64 * 1024 + 1);
        throw { code: 'ERR_CONNECTION_RESET' };
      })() };
    },
  }, [], token, [], undefined, 1);
  assert.equal(attempts, 2);
  assert.deepEqual(result, { text: read });
});

test('ordinary and plan requests cannot execute a truncated valid action prefix either', async () => {
  for (const command of [undefined, 'plan']) {
    const output = [];
    const handler = createAgentHandler({
      LanguageModelChatMessage: { User: (content) => ({ content }) },
      window: {},
      workspace: { workspaceFolders: [] },
    }, {
      async authorizeRequest() { return { ok: true }; },
      endAnalysis() {},
      execute() { assert.fail('A truncated response cannot execute any action'); },
    });
    await handler({
      command,
      prompt: 'Read project overview',
      model: { sendRequest: async () => response(read.padEnd(64 * 1024), 'PRIVATE_EXTRA') },
    }, { history: [] }, { markdown: (text) => output.push(text) }, token);
    assert.match(output.join('\n'), /No action from the truncated response was executed/);
    assert.doesNotMatch(output.join('\n'), /PRIVATE_EXTRA|README\.md/);
  }
});

test('parse diagnostics do not echo unexpected reason strings or nonnumeric counts', () => {
  const lines = [];
  const trace = createAnalysisDiagnosticTrace({ appendLine: (line) => lines.push(line) }, 'test');
  trace.parseFailure(1, 1, 'PRIVATE_REASON\nfake=event', 'PRIVATE_COUNT', 'PRIVATE_FLAG');
  assert.match(lines[0], /reason=invalid-response retainedChars=0 truncated=false/);
  assert.doesNotMatch(lines.join('\n'), /PRIVATE_|fake=event/);
});

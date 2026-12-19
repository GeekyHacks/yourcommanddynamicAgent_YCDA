const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { createAgentHandler, parseAction } = require('../agent');
const { fixture } = require('../vscodeFixture');

class ChatRequestTurn {
  constructor(prompt) {
    this.prompt = prompt;
  }
}

class ChatResponseTurn {
  constructor(response) {
    this.response = response;
  }
}

class ChatResponseMarkdownPart {
  constructor(value) {
    this.value = value;
  }
}

const vscode = {
  ChatRequestTurn,
  ChatResponseTurn,
  ChatResponseMarkdownPart,
  LanguageModelChatMessage: {
    User: (content) => ({ role: 'user', content }),
    Assistant: (content) => ({ role: 'assistant', content }),
  },
  window: {},
  workspace: { workspaceFolders: [], getWorkspaceFolder: () => undefined },
};

function modelResponse(text) {
  return {
    text: (async function* () {
      yield text;
    })(),
  };
}

test('analysis trace distinguishes send and stream failures without raw details', async () => {
  const trace = [];
  const sendHandler = createAgentHandler(vscode, {
    async authorizeAnalysis() { return { ok: true }; },
    endAnalysis() {},
    execute() { assert.fail('No action after connection failure'); },
  }, { outputChannel: { appendLine(line) { trace.push(line); } }, extensionVersion: '0.1.7' });

  await sendHandler(
    {
      command: 'analyze',
      model: {
        id: 'safe-send-model',
        async sendRequest() {
          throw Object.assign(new Error('PRIVATE_PROVIDER_SEND_DETAIL'), { code: 'ERR_CONNECTION_RESET' });
        },
      },
      prompt: 'PRIVATE_PROMPT_SEND',
    },
    { history: [] },
    { markdown() {} },
    { isCancellationRequested: false },
  );

  const sendText = trace.join('\n');
  assert.match(sendText, /event=modelFailure.*kind=send.*code=ERR_CONNECTION_RESET.*retry=true/);
  assert.doesNotMatch(sendText, /PRIVATE_PROVIDER_SEND_DETAIL|PRIVATE_PROMPT_SEND|C:\\|\/Workspace/);

  trace.length = 0;
  let streamCalls = 0;
  const streamHandler = createAgentHandler(vscode, {
    async authorizeAnalysis() { return { ok: true }; },
    endAnalysis() {},
    execute() { return { ok: true }; },
  }, { outputChannel: { appendLine(line) { trace.push(line); } }, extensionVersion: '0.1.7' });

  await streamHandler(
    {
      command: 'analyze',
      model: {
        id: 'safe-stream-model',
        async sendRequest() {
          streamCalls += 1;
          if (streamCalls === 1) {
            return { text: (async function* () { throw Object.assign(new Error('PRIVATE_STREAM_DETAIL'), { code: 'ERR_HTTP2_PROTOCOL_ERROR' }); })() };
          }
          return modelResponse('{"action":"answer","message":"Done"}');
        },
      },
      prompt: 'PRIVATE_PROMPT_STREAM',
    },
    { history: [] },
    { markdown() {} },
    { isCancellationRequested: false },
  );

  const streamText = trace.join('\n');
  assert.match(streamText, /event=modelFailure.*kind=stream.*code=ERR_HTTP2_PROTOCOL_ERROR.*retry=true/);
  assert.doesNotMatch(streamText, /PRIVATE_STREAM_DETAIL|PRIVATE_PROMPT_STREAM|C:\\|\/Workspace/);
});

test('analysis emits metadata-only live diagnostics without live chat messages', async () => {
  const trace = [];
  const output = [];
  const actions = [
    { action: 'read_file', path: 'README.md' },
    {
      action: 'create_file',
      path: 'ycda-analysis/project-summary.md',
      content: 'SECRET_REPORT_CONTENT',
    },
    { action: 'answer', message: 'Report created.' },
  ];
  const handler = createAgentHandler(
    vscode,
    {
      async authorizeAnalysis() {
        return { ok: true };
      },
      endAnalysis() {},
      async execute(action) {
        if (action.action === 'read_file') {
          return {
            ok: true,
            action: 'read_file',
            path: 'README.md',
            content: 'SECRET_FILE_CONTENT',
          };
        }
        return { ok: true, action: action.action, path: action.path };
      },
      getAnalysisEvidenceStatus() {
        return {
          readCount: 1,
          searchCount: 1,
          listedCount: 1,
          outstanding: ['Read at least one architecture source.'],
        };
      },
    },
    {
      outputChannel: {
        appendLine(line) {
          trace.push(line);
        },
      },
      extensionVersion: '0.1.7',
    },
  );

  await handler(
    {
      command: 'analyze',
      model: {
        id: 'safe/model-1',
        name: 'Selected Provider Model',
        sendRequest: async () => modelResponse(JSON.stringify(actions.shift())),
      },
      prompt: 'PRIVATE PROMPT',
    },
    { history: [] },
    {
      markdown: (text) => output.push(text),
      progress: () => assert.fail('No live analysis progress'),
    },
    { isCancellationRequested: false },
  );

  assert.ok(trace.length > 0);
  const text = trace.join('\n');
  assert.match(text, /extensionVersion=0\.1\.7/);
  assert.match(text, /model=safe\/model-1/);
  assert.match(text, /run=/);
  assert.match(text, /turn=1/);
  assert.match(text, /attempt=/);
  assert.match(text, /elapsed=/);
  assert.match(text, /inputUtf8Bytes=14/);
  assert.match(text, /action=read_file.*success=true.*count=1/);
  assert.match(text, /stage=answer.*status=success/);
  assert.doesNotMatch(
    text,
    /PRIVATE PROMPT|SECRET_REPORT_CONTENT|SECRET_FILE_CONTENT|Selected Provider Model|C:\\/,
  );
});

test('shows activity only after the agent finishes', async () => {
  const output = [];
  let modelCalls = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute() {
      return { ok: true, action: 'read_file', path: 'README.md', content: 'Overview' };
    },
  });
  await handler(
    {
      model: {
        async sendRequest() {
          assert.deepEqual(output, [], 'Activity must not be shown during the request');
          return modelResponse(
            ++modelCalls === 1
              ? '{"action":"read_file","path":"README.md"}'
              : '{"action":"answer","message":"Done."}',
          );
        },
      },
      prompt: 'Summarize',
    },
    { history: [] },
    {
      markdown: (text) => output.push(text),
      progress() {
        assert.fail('No live progress');
      },
    },
    { isCancellationRequested: false },
  );
  assert.equal(output[0], 'Done.');
  assert.match(output.at(-1), /Shared README\.md/);
});

test('shows collected activity when a request is cancelled', async () => {
  const output = [];
  const token = {
    isCancellationRequested: false,
    onCancellationRequested() {
      return { dispose() {} };
    },
  };
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute() {
      token.isCancellationRequested = true;
      return { ok: true, action: 'read_file', path: 'README.md', content: 'Overview' };
    },
  });
  await handler(
    {
      model: {
        async sendRequest() {
          return modelResponse('{"action":"read_file","path":"README.md"}');
        },
      },
      prompt: 'Summarize',
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    token,
  );
  assert.match(output.at(-1), /Shared README\.md/);
});

test('one request approval covers project reads, commands and command output', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const {
    calls,
    folder,
    tools,
    vscode: api,
  } = fixture({ 'README.md': 'Project' }, ['Approve request'], {
    spawnProcess() {
      setImmediate(() => {
        child.stdout.emit('data', 'command output');
        child.emit('close', 0);
      });
      return child;
    },
  });
  api.workspace.workspaceFolders = [folder];
  api.LanguageModelChatMessage = vscode.LanguageModelChatMessage;
  const actions = [
    { action: 'list_files', pattern: '**/*' },
    { action: 'read_file', path: 'README.md' },
    { action: 'run_command', command: ['node', '--version'] },
    { action: 'answer', message: 'Done' },
  ];
  const messages = [];
  await createAgentHandler(api, () => tools)(
    {
      model: {
        name: 'Test model',
        async sendRequest(history) {
          messages.push(history.map((message) => message.content).join('\n'));
          return modelResponse(JSON.stringify(actions.shift()));
        },
      },
      prompt: 'Inspect and run a command',
    },
    { history: [] },
    { markdown() {} },
    { isCancellationRequested: false },
  );
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 1);
  assert.match(messages.at(-1), /command output/);
  assert.match(calls.find(([kind]) => kind === 'confirm')[2].detail, /commands.*output/is);
});

test('request approval is scoped to mode, workspace, trust and lifetime', async () => {
  const {
    calls,
    folder,
    tools,
    vscode: api,
  } = fixture({ 'README.md': 'Project' }, ['Approve request']);
  const token = { isCancellationRequested: false };
  assert.equal((await tools.authorizeRequest(folder, { name: 'Test' }, token, true)).ok, true);
  const read = { action: 'read_file', path: 'README.md' };
  assert.equal((await tools.execute(read, folder, token, 'request-plan')).ok, true);
  assert.equal((await tools.execute(read, folder, token, 'request')).ok, false);
  assert.equal(
    (
      await tools.execute(
        { action: 'run_command', command: ['node'] },
        folder,
        token,
        'request-plan',
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await tools.execute(
        read,
        { uri: { ...folder.uri, fsPath: folder.uri.fsPath + '-other' } },
        token,
        'request-plan',
      )
    ).ok,
    false,
  );
  api.workspace.isTrusted = false;
  assert.equal((await tools.execute(read, folder, token, 'request-plan')).ok, false);
  api.workspace.isTrusted = true;
  token.isCancellationRequested = true;
  assert.equal((await tools.execute(read, folder, token, 'request-plan')).ok, false);
  tools.endAnalysis();
  assert.equal((await tools.execute(read, folder, undefined, 'request-plan')).ok, false);
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 1);
});

test('denying request authorization stops before a model request', async () => {
  const { folder, tools, vscode: api } = fixture({}, ['Cancel']);
  api.workspace.workspaceFolders = [folder];
  const output = [];
  await createAgentHandler(api, () => tools)(
    {
      model: {
        sendRequest() {
          assert.fail('Model must not be called');
        },
      },
      prompt: 'Inspect',
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );
  assert.match(output.join(''), /not authorized/i);
});

test('accepts only known action shapes', () => {
  assert.deepEqual(parseAction('{"action":"read_file","path":"README.md"}'), {
    action: 'read_file',
    path: 'README.md',
  });
  assert.equal(parseAction('{"action":"run_command","command":"python test.py"}'), undefined);
  assert.equal(
    parseAction('{"action":"run_command","command":["python","test.py"],"shell":true}'),
    undefined,
  );
  assert.equal(parseAction('{"action":"toString"}'), undefined);
});

test('returns approved tool results to the selected model before answering', async () => {
  const calls = [];
  const model = {
    async sendRequest(messages) {
      calls.push(messages);
      return modelResponse(
        calls.length === 1
          ? '{"action":"read_file","path":"README.md"}'
          : '{"action":"answer","message":"The README describes the project."}',
      );
    },
  };
  const toolResults = [];
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute(action) {
      toolResults.push(action);
      return {
        ok: true,
        action: 'read_file',
        path: 'README.md',
        content: 'Project overview',
      };
    },
  });
  const output = [];

  await handler(
    { model, prompt: 'Summarize README.md' },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );

  assert.deepEqual(toolResults, [{ action: 'read_file', path: 'README.md' }]);
  assert.ok(calls[1].some((message) => message.content.includes('Project overview')));
  assert.ok(output.some((text) => text.includes('Shared README.md')));
  assert.ok(output.some((text) => text.includes('describes the project')));
});

test('plan requests can read but cannot dispatch edits, new files, or commands', async () => {
  const actions = [
    { action: 'read_file', path: 'README.md' },
    { action: 'edit_file', path: 'README.md', content: 'unauthorized edit' },
    { action: 'create_file', path: 'new.txt', content: 'unauthorized new file' },
    { action: 'run_command', command: ['python', '-m', 'unittest'] },
    { action: 'answer', message: 'Plan complete.' },
  ];
  const executed = [];
  const output = [];
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute(action) {
      executed.push(action);
      return { ok: true, action: 'read_file', path: 'README.md', content: 'Overview' };
    },
  });
  await handler(
    {
      model: { sendRequest: async () => modelResponse(JSON.stringify(actions.shift())) },
      command: 'plan',
      prompt: 'Plan a documentation update',
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );

  assert.deepEqual(executed, [{ action: 'read_file', path: 'README.md' }]);
  assert.equal((output.join('').match(/Plan mode/g) || []).length, 3);
  assert.equal(output[0], 'Plan complete.');
});

test('analysis mode requires a linked evidence-based project report', async () => {
  const calls = [];
  const lifecycle = [];
  const actions = [
    { action: 'read_file', path: 'README.md' },
    { action: 'create_file', path: 'src/app.js', content: 'should be blocked' },
    { action: 'run_command', command: ['npm', 'test'] },
    {
      action: 'create_file',
      path: 'ycda-analysis/project-summary.md',
      content: '# Project summary',
    },
    { action: 'answer', message: 'Analysis saved.' },
  ];
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      lifecycle.push('approve');
      return { ok: true };
    },
    endAnalysis() {
      lifecycle.push('end');
    },
    async execute(action, folder, token, mode) {
      calls.push({ action, mode });
      if (action.action === 'read_file') {
        return { ok: true, action: 'read_file', path: action.path, content: 'Project overview' };
      }
      return { ok: true, action: action.action, path: action.path, message: 'Created report.' };
    },
  });
  const output = [];
  await handler(
    {
      model: {
        sendRequest: async () => {
          lifecycle.push('model');
          return modelResponse(JSON.stringify(actions.shift()));
        },
      },
      command: 'analyze',
      prompt: 'Document this project.',
    },
    { history: [] },
    { markdown: (text) => output.push(text), progress() {} },
    { isCancellationRequested: false },
  );

  assert.ok(calls.every(({ mode }) => mode === 'analyze'));
  assert.deepEqual(
    calls.map(({ action }) => action.action),
    ['read_file', 'create_file', 'run_command', 'create_file'],
  );
  assert.match(output.join(''), /analysis/i);
  assert.equal(lifecycle[0], 'approve');
  assert.equal(lifecycle.at(-1), 'end');
});

test('analysis denial stops before any model call or tool action', async () => {
  const output = [];
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      return { ok: false, message: 'Analysis not authorized.' };
    },
    endAnalysis() {},
    execute() {
      assert.fail('No action may run after denial.');
    },
  });
  await handler(
    {
      command: 'analyze',
      prompt: '',
      model: {
        sendRequest() {
          assert.fail('No model call may run before approval.');
        },
      },
    },
    { history: [] },
    {
      markdown: (text) => output.push(text),
      progress() {
        assert.fail('No analysis progress after denial.');
      },
    },
    { isCancellationRequested: false },
  );
  assert.match(output.join(''), /not authorized/i);
});

test('stops after consecutive unusable model responses with a clear analysis message', async () => {
  const output = [];
  let modelCalls = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      return { ok: true };
    },
    endAnalysis() {},
    execute() {
      assert.fail('Malformed responses must not execute a tool.');
    },
  });
  await handler(
    {
      command: 'analyze',
      prompt: 'Summarize this project.',
      model: {
        async sendRequest() {
          modelCalls += 1;
          return modelResponse('This is not a YCDA action.');
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text), progress() {} },
    { isCancellationRequested: false },
  );
  assert.equal(modelCalls, 3);
  assert.match(output.join(' '), /3 consecutive unusable model responses/i);
  assert.match(output.join(' '), /no report was created/i);
  assert.doesNotMatch(output.join(' '), /reached its 48-model-request limit/i);
});

test('valid analysis actions reset the consecutive unusable-response count', async () => {
  const output = [];
  const actions = [
    'malformed response',
    '{"action":"read_file","path":"README.md"}',
    'malformed response',
    '{"action":"create_file","path":"ycda-analysis/project-summary.md","content":"# Summary"}',
    '{"action":"answer","message":"Analysis saved."}',
  ];
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute(action) {
      return {
        ok: true,
        action: action.action,
        path: action.path,
        content: action.action === 'read_file' ? 'Project overview' : undefined,
      };
    },
  });
  await handler(
    {
      command: 'analyze',
      prompt: 'Summarize this project.',
      model: {
        async sendRequest() {
          return modelResponse(actions.shift());
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text), progress() {} },
    { isCancellationRequested: false },
  );
  assert.equal(actions.length, 0);
  assert.match(output.join(' '), /Analysis saved/);
  assert.doesNotMatch(output.join(' '), /3 consecutive model responses/i);
});

test('stops after three rejected analysis actions instead of exhausting the request limit', async () => {
  const output = [];
  let modelCalls = 0;
  let toolCalls = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute() {
      toolCalls += 1;
      return { ok: false, message: 'Use a workspace-relative glob.' };
    },
  });
  await handler(
    {
      command: 'analyze',
      prompt: 'Summarize this project.',
      model: {
        async sendRequest() {
          modelCalls += 1;
          return modelResponse('{"action":"list_files","pattern":"../src/**"}');
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text), progress() {} },
    { isCancellationRequested: false },
  );
  assert.equal(modelCalls, 3);
  assert.equal(toolCalls, 3);
  assert.match(output.join(' '), /3 consecutive unusable model responses or rejected actions/i);
  assert.doesNotMatch(output.join(' '), /reached its 48-model-request limit/i);
});

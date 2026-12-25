const assert = require('node:assert/strict');
const test = require('node:test');
const { activate } = require('../extension');
const { createAgentHandler } = require('../agent');
const manifest = require('../package.json');

class ChatRequestTurn {
  constructor(prompt) {
    this.prompt = prompt;
  }
}

class ChatResponseMarkdownPart {
  constructor(value) {
    this.value = value;
  }
}

class ChatResponseTurn {
  constructor(response) {
    this.response = response;
  }
}

function createVscode() {
  return {
    ChatRequestTurn,
    ChatResponseMarkdownPart,
    ChatResponseTurn,
    LanguageModelChatMessage: {
      User: (content) => ({ role: 'user', content }),
      Assistant: (content) => ({ role: 'assistant', content }),
    },
    window: {},
    workspace: {
      workspaceFolders: [],
      getWorkspaceFolder: () => undefined,
    },
  };
}

test('retries a transient HTTP/2 stream failure before executing a model action', async () => {
  const vscode = createVscode();
  const output = [];
  const executed = [];
  let attempts = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      return { ok: true };
    },
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute(action) {
      executed.push(action);
      return { ok: true, action: 'read_file', path: action.path, content: 'Overview' };
    },
  });
  await handler(
    {
      prompt: 'Summarize',
      model: {
        async sendRequest() {
          attempts += 1;
          return {
            text: (async function* () {
              if (attempts === 1) {
                yield '{"action":"read_file",';
                throw new Error('net::ERR_HTTP2_PROTOCOL_ERROR');
              }
              yield attempts === 2
                ? '{"action":"read_file","path":"README.md"}'
                : '{"action":"answer","message":"Done."}';
            })(),
          };
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(attempts, 3);
  assert.deepEqual(executed, [{ action: 'read_file', path: 'README.md' }]);
  assert.equal(output[0], 'Done.');
  assert.match(output.at(-1), /retry/i);
});

test('retries ERR_CONNECTION_RESET, discards partial output, and executes only the complete retry', async () => {
  const vscode = createVscode();
  const output = [];
  const executed = [];
  let attempts = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute(action) {
      executed.push(action);
      return { ok: true, action: 'read_file', path: action.path, content: 'Overview' };
    },
  });
  await handler(
    {
      prompt: 'Summarize',
      model: {
        async sendRequest() {
          attempts += 1;
          return {
            text: (async function* () {
              if (attempts === 1) {
                yield '{"action":"run_command","command":[';
              }
              if (attempts <= 2)
                throw attempts === 1
                  ? { code: 'ERR_CONNECTION_RESET', message: 'Connection failed' }
                  : Object.assign(new Error('Provider request failed'), {
                      cause: new Error('net::ERR_CONNECTION_RESET private provider details'),
                    });
              yield attempts === 3
                ? '{"action":"read_file","path":"README.md"}'
                : '{"action":"answer","message":"Done."}';
            })(),
          };
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(attempts, 4);
  assert.deepEqual(executed, [{ action: 'read_file', path: 'README.md' }]);
  assert.equal(output[0], 'Done.');
  assert.doesNotMatch(output.join(''), /private provider details|run_command/);
  assert.match(output.at(-1), /retry/i);
});

test('stops after three connection-reset failures without exposing provider details', async () => {
  const vscode = createVscode();
  const output = [];
  let attempts = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    execute() {
      assert.fail('No action should run');
    },
  });
  await handler(
    {
      prompt: 'Summarize',
      model: {
        async sendRequest() {
          attempts += 1;
          throw new Error('net::ERR_CONNECTION_RESET private provider details');
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(attempts, 3);
  assert.match(output[0], /stopped after three model connection failures/i);
  assert.doesNotMatch(output.join(''), /private provider details/);
});

test('stops after three HTTP/2 failures without exposing provider details', async () => {
  const vscode = createVscode();
  const output = [];
  let attempts = 0;
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    execute() {
      assert.fail('No action should run');
    },
  });
  await handler(
    {
      prompt: 'Summarize',
      model: {
        async sendRequest() {
          attempts += 1;
          throw new Error('net::ERR_HTTP2_PROTOCOL_ERROR private provider details');
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(attempts, 3);
  assert.match(output[0], /stopped after three model connection failures/i);
  assert.doesNotMatch(output.join(''), /private provider details/);
  assert.match(output.at(-1), /retry/i);
});

test('does not retry unrelated model errors or cancelled connection failures', async () => {
  const vscode = createVscode();
  let attempts = 0;
  const token = { isCancellationRequested: false };
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    execute() {
      assert.fail('No action should run');
    },
  });
  const response = { markdown() {} };
  await assert.rejects(
    handler(
      {
        prompt: '',
        model: {
          async sendRequest() {
            attempts += 1;
            throw new Error('Authentication failed');
          },
        },
      },
      { history: [] },
      response,
      token,
    ),
    /Authentication failed/,
  );
  assert.equal(attempts, 1);
  attempts = 0;
  await handler(
    {
      prompt: '',
      model: {
        async sendRequest() {
          attempts += 1;
          token.isCancellationRequested = true;
          throw new Error('net::ERR_HTTP2_PROTOCOL_ERROR');
        },
      },
    },
    { history: [] },
    response,
    token,
  );
  assert.equal(attempts, 1);

  token.isCancellationRequested = false;
  attempts = 0;
  await handler(
    {
      prompt: '',
      model: {
        async sendRequest() {
          attempts += 1;
          token.isCancellationRequested = true;
          throw new Error('net::ERR_CONNECTION_RESET');
        },
      },
    },
    { history: [] },
    response,
    token,
  );
  assert.equal(attempts, 1);
});

test('reports unexpected provider aborts as interrupted requests', async () => {
  const vscode = createVscode();
  const output = [];
  const handler = createAgentHandler(vscode, {
    async authorizeAnalysis() {
      return { ok: true };
    },
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    execute() {
      assert.fail('No action should run');
    },
  });
  await handler(
    {
      command: 'analyze',
      prompt: 'Summarize',
      model: {
        async sendRequest() {
          const error = new Error('This operation was aborted');
          error.name = 'AbortError';
          throw error;
        },
      },
    },
    { history: [] },
    { markdown: (text) => output.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(output.length, 2);
  assert.match(output[0], /interrupted while waiting for the selected model/i);
  assert.match(output[0], /no response was completed/i);
  assert.match(output.at(-1), /\*\*Activity\*\*/);
  assert.doesNotMatch(output.join(''), /This operation was aborted/i);
});

test('sends conversation history through the model selected for this request', async () => {
  const vscode = createVscode();
  const received = [];
  const token = { isCancellationRequested: false };
  const model = {
    sendRequest: async (messages, options, receivedToken) => {
      received.push({ messages, options, token: receivedToken });
      return {
        text: (async function* () {
          yield 'YCDA ';
          yield 'response';
        })(),
      };
    },
  };
  const markdown = [];
  const handler = createAgentHandler(vscode, {
    async authorizeRequest() {
      return { ok: true };
    },
    endAnalysis() {},
    async execute() {
      assert.fail('A plain-text model answer must not trigger tools.');
    },
  });

  await handler(
    { model, prompt: 'Current question' },
    {
      history: [
        new ChatRequestTurn('Earlier question'),
        new ChatResponseTurn([new ChatResponseMarkdownPart('Earlier answer')]),
      ],
    },
    { markdown: (part) => markdown.push(part) },
    token,
  );

  assert.deepEqual(received[0].messages.slice(0, 2), [
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Earlier answer' },
  ]);
  assert.equal(received[0].messages[2].role, 'user');
  assert.match(received[0].messages[2].content, /User task:\nCurrent question/);
  assert.deepEqual(received[0].options, {});
  // The model receives a deadline-scoped token that still forwards parent cancellation.
  assert.notEqual(received[0].token, token);
  assert.equal(received[0].token.isCancellationRequested, false);
  assert.equal(typeof received[0].token.onCancellationRequested, 'function');
  assert.deepEqual(markdown, ['YCDA response']);
});

test('does not substitute a different model when request has no selected model', async () => {
  const handler = createAgentHandler(createVscode(), {
    async execute() {
      assert.fail('No model should not trigger tools.');
    },
  });
  const markdown = [];

  await handler(
    { prompt: 'Question' },
    { history: [] },
    { markdown: (part) => markdown.push(part) },
    { isCancellationRequested: false },
  );

  assert.match(markdown.join(''), /select a model/i);
});
function activationFixture(version) {
  const subscriptions = [];
  const participant = { dispose() {} };
  const commands = [];
  const channels = [];
  const views = [];
  let registeredId;
  const vscode = {
    version,
    env: {},
    window: {
      createOutputChannel(name) {
        const channel = {
          name,
          lines: [],
          appendLine(line) {
            this.lines.push(line);
          },
          dispose() {},
        };
        channels.push(channel);
        return channel;
      },
      registerWebviewViewProvider(id) {
        const view = { id, dispose() {} };
        views.push(view);
        return view;
      },
    },
    commands: {
      registerCommand(id) {
        const command = { id, dispose() {} };
        commands.push(command);
        return command;
      },
    },
    chat: {
      createChatParticipant(id) {
        registeredId = id;
        return participant;
      },
    },
  };
  return {
    subscriptions,
    vscode,
    participant,
    commands,
    channels,
    views,
    get registeredId() {
      return registeredId;
    },
  };
}

test('activates the chat participant declared in the extension manifest', () => {
  const fixture = activationFixture('1.146.0');
  const { subscriptions, vscode, participant, channels } = fixture;

  activate({ subscriptions }, vscode);

  assert.equal(fixture.registeredId, manifest.contributes.chatParticipants[0].id);
  assert.ok(manifest.extensionDependencies.includes('GitHub.copilot-chat'));
  assert.deepEqual(
    manifest.contributes.chatParticipants[0].commands.map(({ name }) => name).sort(),
    ['analyze', 'plan', 'run-job'],
  );
  assert.deepEqual(manifest.contributes.commands.map(({ command: id }) => id).sort(), [
    'ycda.openOperatorConsole',
    'ycda.reconcileFailedPilotCleanup',
    'ycda.runChatPilot',
  ]);
  assert.deepEqual(
    subscriptions.map((entry) => entry?.name ?? entry?.id ?? entry),
    [
      'YCDA Analysis Trace',
      participant,
      'YCDA Chat Pilot',
      'ycda.runChatPilot',
      'ycda.reconcileFailedPilotCleanup',
      'ycda.operatorConsole',
      'ycda.openOperatorConsole',
    ],
  );
});

test('registers the pinned pilot only in its supported environment', () => {
  const { subscriptions, vscode, commands } = activationFixture('1.146.0');
  activate({ subscriptions }, vscode);
  assert.deepEqual(
    commands.map(({ id }) => id),
    ['ycda.runChatPilot', 'ycda.reconcileFailedPilotCleanup', 'ycda.openOperatorConsole'],
  );
});

test('does not register the pilot on other VS Code versions or platforms', () => {
  const { subscriptions, vscode, commands } = activationFixture('1.110.0');
  activate({ subscriptions }, vscode);
  assert.deepEqual(
    commands.map(({ id }) => id),
    ['ycda.openOperatorConsole'],
  );
});

test('a pilot load failure never prevents the chat participant from activating', () => {
  const fixture = activationFixture('1.146.0');
  const { subscriptions, vscode, channels } = fixture;
  const pilotPath = require.resolve('../pilotCommand');
  const originalLoad = require.cache[pilotPath];
  // Simulate a broken optional pilot module, for example a missing runtime dependency.
  require.cache[pilotPath] = {
    id: pilotPath,
    filename: pilotPath,
    loaded: true,
    exports: {
      registerPilotCommand() {
        throw Object.assign(new Error('missing ws runtime'), { code: 'MODULE_NOT_FOUND' });
      },
    },
  };
  try {
    activate({ subscriptions }, vscode);
  } finally {
    if (originalLoad === undefined) delete require.cache[pilotPath];
    else require.cache[pilotPath] = originalLoad;
  }
  assert.equal(fixture.registeredId, manifest.contributes.chatParticipants[0].id);
  assert.equal(channels[0].name, 'YCDA Analysis Trace');
  assert.match(
    channels.at(-1).lines.join('\n'),
    /pilot-unavailable=MODULE_NOT_FOUND; chat participant remains available/,
  );
});

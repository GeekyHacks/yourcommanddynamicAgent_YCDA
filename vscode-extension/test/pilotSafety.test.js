const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { WebSocketServer } = require('ws');
const { validEndpoint, connectTransport, connectHost, probeHostPipe } = require('../pilotHost');
const {
  TOOL, pilotWorkspace, createPilotWorkspace, cleanupPilotWorkspace, assertPilotAgent, assertPilotTools,
} = require('../pilotWorkspace');
const {
  registerPilotCommand, COMMAND, CLEANUP_COMMAND, STATE_KEY, HISTORY_KEY,
} = require('../pilotCommand');
const { runChatPilot } = require('../chatPilot');

test('discovery failures retain a safe diagnostic and verified cleanup without creating a workspace', async () => {
  const records = [];
  const result = await runChatPilot({
    registry: path.join(os.tmpdir(), `ycda-missing-${randomUUID()}`),
    storage: os.tmpdir(), token: { isCancellationRequested: false },
    save: async record => records.push(record), progress() {},
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.failureStage, 'discovery');
  assert.equal(result.errorCode, 'ENOENT');
  assert.equal(result.workspace, undefined);
  assert.deepEqual(result.cleanup, { terminal: true, connection: true, workspace: true });
  assert.deepEqual(records.at(-1), result);
  assert.ok(!JSON.stringify(result).includes('ycda-missing'));
});

test('only accepts local editor-owned, authenticated, version-pinned named pipes', () => {
  const entry = {
    schemaVersion: 2, type: 'editor', protocolVersion: '1.1.0', pid: 1,
    connectionToken: 'unit-test-secret', endpoint: { type: 'socket', path: '\\\\.\\pipe\\ycda-test' },
  };
  assert.equal(validEndpoint(entry), true);
  for (const changes of [
    { connectionToken: '' }, { type: 'standalone' }, { protocolVersion: '0.8.0' },
    { endpoint: { type: 'socket', path: '\\\\remote\\pipe\\host' } },
    { endpoint: { type: 'socket', path: '\\\\.\\pipe\\host?redirect' } },
    { endpoint: { type: 'tcp', host: 'localhost', port: 3000 } },
  ]) assert.equal(validEndpoint({ ...entry, ...changes }), false);
});

test('named-pipe transport preserves frame order and authenticates without logging tokens', async (t) => {
  const pipe = `\\\\.\\pipe\\ycda-test-${randomUUID()}`;
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  t.after(() => { wss.close(); server.close(); });
  await new Promise(resolve => server.listen(pipe, resolve));
  wss.on('connection', (socket, request) => {
    assert.equal(new URL(request.url, 'http://localhost').searchParams.get('tkn'), 'test-token');
    socket.send('first');
    socket.send('second');
    socket.on('message', data => socket.send(data.toString()));
  });
  const transport = await connectTransport({ connectionToken: 'test-token', endpoint: { path: pipe } });
  t.after(() => transport.close());
  assert.deepEqual(await transport.recv(), { kind: 'text', text: 'first' });
  assert.deepEqual(await transport.recv(), { kind: 'text', text: 'second' });
  transport.send({ id: 1 });
  assert.deepEqual(await transport.recv(), { kind: 'text', text: '{"id":1}' });
  transport.close();
  assert.equal(await transport.recv(), null);
});

test('host transport failures preserve only allowlisted diagnostic codes', async () => {
  const endpoint = `\\\\.\\pipe\\ycda-missing-${randomUUID()}`;
  await assert.rejects(connectTransport({
    connectionToken: 'test-token', endpoint: { path: endpoint },
  }), error => {
    assert.equal(error.pilotStage, 'transport');
    assert.ok(['ENOENT', 'ECONNREFUSED', 'EPERM', 'EACCES'].includes(error.code));
    assert.ok(!error.message.includes(endpoint));
    return true;
  });
  for (const suffix of ['?redirect', '#fragment', ':extra', '\n']) {
    await assert.rejects(connectTransport({
      connectionToken: 'test-token', endpoint: { path: `\\\\.\\pipe\\ycda${suffix}` },
    }), error => error.pilotStage === 'transport' && error.message === 'Unsupported Agent Host pipe path.');
  }
});

test('transport declares socketPath so extension-host proxy routing cannot replace the pipe', async (t) => {
  const pipe = `\\\\.\\pipe\\ycda-proxy-test-${randomUUID()}`;
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  t.after(() => { wss.close(); server.close(); });
  await new Promise(resolve => server.listen(pipe, resolve));
  wss.on('connection', (socket, request) => {
    assert.equal(new URL(request.url, 'http://localhost').searchParams.get('tkn'), 'test-token');
    socket.send('pipe-confirmed');
  });
  const originalRequest = http.request;
  const substitutedAgent = new http.Agent();
  t.after(() => substitutedAgent.destroy());
  substitutedAgent.createConnection = (_, callback) => {
    const error = new Error('Simulated extension-host HTTP agent replacement');
    error.code = 'ECONNREFUSED';
    queueMicrotask(() => callback(error));
  };
  let declaredPipe;
  t.mock.method(http, 'request', (options, callback) => {
    declaredPipe = options.socketPath;
    return originalRequest({ ...options, ...(!options.socketPath ? { agent: substitutedAgent } : {}) }, callback);
  });
  const transport = await connectTransport({ connectionToken: 'test-token', endpoint: { path: pipe } });
  t.after(() => transport.close());
  assert.equal(declaredPipe, pipe);
  assert.deepEqual(await transport.recv(), { kind: 'text', text: 'pipe-confirmed' });
});

test('pipe probe opens and closes only the discovered named pipe', async (t) => {
  const pipe = `\\\\.\\pipe\\ycda-probe-${randomUUID()}`;
  let accepted = 0;
  const server = net.createServer(socket => { accepted++; socket.end(); });
  t.after(() => server.close());
  await new Promise(resolve => server.listen(pipe, resolve));
  const result = await probeHostPipe('unused', {
    discover: async () => ({ endpoint: { path: pipe } }),
  });
  assert.equal(accepted, 1);
  assert.deepEqual(result, {
    status: 'connected', stage: 'pipe-connected', cleanup: { connection: true },
  });
  assert.equal(result.workspace, undefined);
  assert.equal(result.chat, undefined);
});

test('pipe probe records safe failure details and confirms failed-socket cleanup', async () => {
  const endpoint = `\\\\.\\pipe\\ycda-missing-${randomUUID()}`;
  const result = await probeHostPipe('unused', {
    discover: async () => ({ endpoint: { path: endpoint } }),
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.failureStage, 'pipe-connect');
  assert.ok(['ENOENT', 'ECONNREFUSED', 'EPERM', 'EACCES'].includes(result.errorCode));
  assert.deepEqual(result.cleanup, { connection: true });
  assert.ok(!JSON.stringify(result).includes(endpoint));
});

test('host initialization failures identify their protocol stage and preserve cleanup status', async () => {
  const failure = new Error('test initialization failure');
  const calls = [];
  const client = {
    connect() { calls.push('connect'); },
    async initialize() { throw failure; },
    async shutdown() { calls.push('shutdown'); },
  };
  await assert.rejects(connectHost('unused', {
    discover: async () => ({ connectionToken: 'unused', endpoint: { path: 'unused' } }),
    importClient: async () => ({ AhpClient: function MockClient() { return client; } }),
    connectTransport: async () => ({ close() {} }),
  }), error => {
    assert.equal(error.pilotStage, 'initialize');
    assert.equal(error.cleanupFailed, undefined);
    assert.equal(error.code, undefined);
    assert.deepEqual(calls, ['connect', 'shutdown']);
    return true;
  });
});

test('host customization evidence preserves the exact model and rejects active hooks', () => {
  const uri = 'file:///C:/pilot/.github/agents/ycda-pilot.agent.md';
  const agent = { type: 'agent', uri, model: 'deepseek/deepseek-v4-pro' };
  assert.equal(assertPilotAgent([{ type: 'directory', children: [agent] }], uri), uri);
  assert.throws(() => assertPilotAgent([{ ...agent, model: 'auto' }], uri), /exact pilot model/);
  assert.throws(() => assertPilotAgent([{ ...agent, enabled: false }], uri), /confirm the pilot agent/);
  assert.throws(() => assertPilotAgent([agent, { type: 'hook' }], uri), /active hooks/);
});

test('active client must keep the explicit nonempty tool allowlist', () => {
  const clients = [{ clientId: 'me', tools: [{ name: TOOL }] }];
  assert.equal(assertPilotTools(clients, 'me').clientId, 'me');
  for (const tools of [[], [{ name: 'shell' }], [{ name: TOOL }, { name: 'shell' }], undefined]) {
    assert.throws(() => assertPilotTools([{ clientId: 'me', tools }], 'me'), /tool allowlist/);
  }
  assert.throws(() => assertPilotTools(clients, 'other'), /tool allowlist/);
});

test('assertPilotAgent matches the host percent-encoded drive-letter URI form', () => {
  const local = 'file:///C:/Users/ABDU/AppData/Local/Temp/pilot/.github/agents/ycda-pilot.agent.md';
  const host = 'file:///c%3A/Users/ABDU/AppData/Local/Temp/pilot/.github/agents/ycda-pilot.agent.md';
  const agent = { type: 'agent', uri: host, model: 'deepseek/deepseek-v4-pro' };
  assert.equal(assertPilotAgent([{ type: 'directory', children: [agent] }], local), host);
});

test('cleanup removes owned files but preserves unexpected files and rejects changed agents', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ycda-pilot-test-'));
  const workspace = pilotWorkspace(root);
  await createPilotWorkspace(workspace);
  const original = await fs.readFile(workspace.agent, 'utf8');
  await fs.writeFile(workspace.agent, 'user edit');
  await assert.rejects(cleanupPilotWorkspace(workspace), /changed/);
  assert.equal(await fs.readFile(workspace.agent, 'utf8'), 'user edit');
  await fs.writeFile(workspace.agent, original);
  const unexpected = path.join(root, 'unexpected.txt');
  await fs.writeFile(unexpected, 'preserve');
  await assert.rejects(cleanupPilotWorkspace(workspace), { code: 'ENOTEMPTY' });
  assert.equal(await fs.readFile(unexpected, 'utf8'), 'preserve');
  await fs.unlink(unexpected);
  await cleanupPilotWorkspace(workspace);
  await assert.rejects(fs.lstat(root), { code: 'ENOENT' });
});

function commandFixture(
  prior, approval = 'Run no-database pilot', result = { status: 'blocked', stage: 'model' },
  reconcile = async () => { throw new Error('test cleanup remains unresolved'); },
) {
  const callbacks = new Map();
  let calls = 0;
  let probeCalls = 0;
  let saved = prior;
  let history = [];
  const errors = [];
  const output = [];
  const api = {
    version: '1.146.0', env: {}, workspace: { isTrusted: true },
    window: {
      createOutputChannel: () => ({ appendLine: line => output.push(line), show() {}, dispose() {} }),
      showInformationMessage: async () => approval,
      showErrorMessage: async message => errors.push(message),
      showWarningMessage: async message => errors.push(message),
      withProgress: async (_, task) => task({ report() {} }, { isCancellationRequested: false }),
    },
    commands: {
      registerCommand: (id, cb) => { callbacks.set(id, cb); return { dispose() {} }; },
      executeCommand: async () => {},
    },
    Uri: { parse: value => value },
    ProgressLocation: { Notification: 1 },
  };
  const context = {
    subscriptions: [], globalStorageUri: { fsPath: os.tmpdir() },
    globalState: {
      get: (key, fallback) => {
        if (key === STATE_KEY) return saved;
        if (key === HISTORY_KEY) return history.length ? history : fallback;
        throw new Error(`unexpected state key: ${key}`);
      },
      update: async (key, value) => {
        if (key === STATE_KEY) saved = value;
        else if (key === HISTORY_KEY) history = value;
        else throw new Error(`unexpected state key: ${key}`);
      },
    },
  };
  registerPilotCommand(
    context,
    api,
    async () => { calls++; return result; },
    async () => { probeCalls++; return { status: 'connected', stage: 'pipe-connected', cleanup: { connection: true } }; },
    reconcile,
  );
  return {
    api,
    invoke: () => callbacks.get(COMMAND)(),
    invokeCleanup: () => callbacks.get(CLEANUP_COMMAND)(),
    calls: () => calls, probeCalls: () => probeCalls,
    errors, output, saved: () => saved, history: () => history,
  };
}

test('cleanup-only recovery requires scoped approval and never starts another pilot', async () => {
  const previous = {
    id: '9ef05e3c-5978-45e0-9e10-c6b9d424cca4',
    session: 'ahp-session:/9ef05e3c-5978-45e0-9e10-c6b9d424cca4',
    status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  const reconciled = {
    ...previous,
    status: 'blocked',
    cleanup: { ...previous.cleanup, workspace: true },
    cleanupRecovery: { sessionAbsent: true, connection: true, workspace: true },
  };
  let reconciliations = 0;
  let approvalDetail;
  const fixture = commandFixture(
    previous,
    'Reconcile failed pilot cleanup only',
    { status: 'blocked' },
    async record => {
      reconciliations++;
      assert.equal(record, previous);
      return reconciled;
    },
  );
  fixture.api.window.showInformationMessage = async (_, options) => {
    if (options?.modal) approvalDetail = options.detail;
    return 'Reconcile failed pilot cleanup only';
  };

  await fixture.invokeCleanup();

  assert.equal(reconciliations, 1);
  assert.equal(fixture.calls(), 0);
  assert.equal(fixture.probeCalls(), 0);
  assert.equal(fixture.saved(), reconciled);
  assert.deepEqual(fixture.history(), [{ original: previous, reconciled }]);
  assert.match(approvalDetail, /will not start another chat/i);

  await fixture.invokeCleanup();
  assert.equal(reconciliations, 1);
  assert.deepEqual(fixture.history(), [{ original: previous, reconciled }]);
});

test('dismissing cleanup-only approval leaves unresolved evidence untouched', async () => {
  const previous = {
    id: '9ef05e3c-5978-45e0-9e10-c6b9d424cca4',
    session: 'ahp-session:/9ef05e3c-5978-45e0-9e10-c6b9d424cca4',
    status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  let reconciliations = 0;
  const fixture = commandFixture(previous, undefined, undefined, async () => {
    reconciliations++;
    throw new Error('must not reconcile after dismissal');
  });
  fixture.api.window.showInformationMessage = async () => undefined;

  await fixture.invokeCleanup();

  assert.equal(reconciliations, 0);
  assert.equal(fixture.saved(), previous);
  assert.deepEqual(fixture.history(), []);
});

test('cleanup-only recovery does not persist incomplete verification evidence', async () => {
  const previous = {
    id: '9ef05e3c-5978-45e0-9e10-c6b9d424cca4',
    session: 'ahp-session:/9ef05e3c-5978-45e0-9e10-c6b9d424cca4',
    status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  const fixture = commandFixture(previous, 'Reconcile failed pilot cleanup only', undefined, async () => ({
    ...previous,
    status: 'blocked',
    cleanupRecovery: { sessionAbsent: true, connection: true, workspace: false },
  }));
  fixture.api.window.showInformationMessage = async (_, options) => options?.modal
    ? 'Reconcile failed pilot cleanup only' : undefined;

  await fixture.invokeCleanup();

  assert.equal(fixture.saved(), previous);
  assert.deepEqual(fixture.history(), []);
  assert.ok(fixture.errors.some(message => message.includes('could not be verified')));
});

test('denial, untrusted workspaces, unsupported hosts, and unresolved pilots never create chats', async () => {
  const denied = commandFixture(undefined, undefined);
  // Override the default parameter deliberately to simulate dismissal.
  denied.api.window.showInformationMessage = async () => undefined;
  const untrusted = commandFixture();
  untrusted.api.workspace.isTrusted = false;
  const unsupported = commandFixture();
  unsupported.api.version = '1.147.0';
  for (const fixture of [denied, untrusted, unsupported, commandFixture({ status: 'running' }),
    commandFixture({ status: 'cleanup-failed' })]) {
    await fixture.invoke();
    assert.equal(fixture.calls(), 0);
  }
});

test('pipe-only approval runs the host probe without invoking the chat pilot', async () => {
  const fixture = commandFixture(undefined, 'Probe Agent Host pipe only');
  await fixture.invoke();
  assert.equal(fixture.probeCalls(), 1);
  assert.equal(fixture.calls(), 0);
});

test('requires scoped retry approval before reconciling and archiving failed cleanup', async () => {
  const previous = {
    id: 'old-run', status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  let reconciliations = 0;
  const reconciled = {
    ...previous, status: 'blocked',
    cleanup: { ...previous.cleanup, workspace: true },
    cleanupRecovery: { sessionAbsent: true, workspace: true },
  };
  let approvalDetail;
  const fixture = commandFixture(previous, 'Run no-database pilot', { status: 'blocked' }, async record => {
    reconciliations++;
    assert.ok(approvalDetail.includes('verify or dispose only the previous owned session'));
    assert.equal(record, previous);
    return reconciled;
  });
  fixture.api.window.showInformationMessage = async (_, options) => {
    approvalDetail = options?.detail;
    return 'Run no-database pilot';
  };

  await fixture.invoke();

  assert.equal(reconciliations, 1);
  assert.equal(fixture.calls(), 1);
  assert.equal(fixture.saved(), reconciled);
  assert.deepEqual(fixture.history(), [{ original: previous, reconciled }]);
});

test('dismissing retry approval leaves the failed run and workspace untouched', async () => {
  const previous = {
    id: 'old-run', status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  const fixture = commandFixture(previous);
  fixture.api.window.showInformationMessage = async () => undefined;

  await fixture.invoke();

  assert.equal(fixture.calls(), 0);
  assert.equal(fixture.saved(), previous);
  assert.deepEqual(fixture.history(), []);
});

test('failed cleanup reconciliation preserves unresolved evidence and prevents a new run', async () => {
  const previous = {
    id: 'old-run', status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  const fixture = commandFixture(previous);

  await fixture.invoke();

  assert.equal(fixture.calls(), 0);
  assert.equal(fixture.saved(), previous);
  assert.deepEqual(fixture.history(), []);
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('completed operations release the lock while result notifications remain undismissed', async () => {
  for (const mode of ['probe', 'blocked', 'complete']) {
    const notice = deferred();
    const approval = mode === 'probe' ? 'Probe Agent Host pipe only' : 'Run no-database pilot';
    const result = mode === 'complete' ? { status: 'awaiting-visibility', id: 'test-id' }
      : { status: 'blocked', stage: 'model' };
    const fixture = commandFixture(undefined, approval, result);
    fixture.api.window.showInformationMessage = (_, options) => options?.modal
      ? Promise.resolve(approval) : notice.promise;
    fixture.api.window.showErrorMessage = () => notice.promise;
    let settled = false;
    const invocation = fixture.invoke().then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    const releasedBeforeDismissal = settled;
    // Settle the fake notification even if the regression assertion fails.
    notice.resolve();
    await invocation;
    assert.equal(releasedBeforeDismissal, true, `${mode} notification retained the execution lock`);
    await fixture.invoke();
    assert.equal(mode === 'probe' ? fixture.probeCalls() : fixture.calls(), 2);
  }
});

test('approval and active execution still reject duplicate invocations', async () => {
  const approval = deferred();
  const execution = deferred();
  const fixture = commandFixture();
  fixture.api.window.showInformationMessage = () => approval.promise;
  fixture.api.window.withProgress = () => execution.promise;
  let settled = false;
  const invocation = fixture.invoke().then(() => { settled = true; });
  await fixture.invoke();
  assert.equal(fixture.errors.length, 1);
  assert.match(fixture.errors[0], /awaiting-approval/);
  assert.equal(fixture.calls(), 0);
  approval.resolve('Run no-database pilot');
  await new Promise(resolve => setImmediate(resolve));
  await fixture.invoke();
  assert.equal(fixture.errors.length, 2);
  assert.match(fixture.errors[1], /executing/);
  assert.equal(settled, false);
  execution.resolve({ status: 'blocked', stage: 'model' });
  await invocation;
});

test('notification delivery failures are observed without retaining the execution lock', async () => {
  const fixture = commandFixture();
  fixture.api.window.showErrorMessage = async () => { throw new Error('private details'); };
  await fixture.invoke();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(fixture.output.some(line => line.includes('notification-failed')));
  assert.ok(!fixture.output.join('\n').includes('private details'));
  await fixture.invoke();
  assert.equal(fixture.calls(), 2);
});

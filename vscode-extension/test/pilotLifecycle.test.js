const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WebSocketServer } = require('ws');
const { connectTransport } = require('../pilotHost');
const { disposeOwnedSession, reconcileFailedPilot, runChatPilot } = require('../chatPilot');
const { TOOL, PilotValidationError } = require('../pilotWorkspace');

test('transport reports only matching create-session progress counters', async (t) => {
  const pipe = `\\\\.\\pipe\\ycda-progress-test-${randomUUID()}`;
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  t.after(() => { wss.close(); server.close(); });
  await new Promise(resolve => server.listen(pipe, resolve));
  wss.on('connection', socket => {
    socket.send(JSON.stringify({
      jsonrpc: '2.0', method: 'root/progress',
      params: {
        channel: 'ahp-root://', progressToken: 'owned-token',
        progress: 3, total: 9, message: 'do not retain this text',
      },
    }));
    socket.send(JSON.stringify({
      jsonrpc: '2.0', method: 'root/progress',
      params: { channel: 'ahp-root://', progressToken: 'other-token', progress: 7, total: 9 },
    }));
    socket.send(JSON.stringify({
      jsonrpc: '2.0', method: 'root/progress',
      params: { channel: 'ahp-root://', progressToken: 'owned-token', progress: -1, total: 9 },
    }));
  });
  const progress = [];
  const transport = await connectTransport(
    { connectionToken: 'test-token', endpoint: { path: pipe } },
    { progressToken: 'owned-token', onProgress: value => progress.push(value) },
  );
  t.after(() => transport.close());
  await transport.recv();
  await transport.recv();
  await transport.recv();
  assert.deepEqual(progress, [{ progress: 3, total: 9 }]);
});

function failedSessionDependencies(disposeFails = false) {
  const calls = [];
  let createParams;
  let connectProgressToken;
  let readinessTimeout;
  let disposed = false;
  let disposedSession;
  const client = {
    connectionState: { status: 'connected' },
    async request(method, params) {
      calls.push(method);
      if (method === 'resolveSessionConfig') {
        return { values: { effectiveApprovalMode: 'default', permissions: { allow: [], deny: ['Shell', 'Read', 'Edit', 'WebFetch'] } } };
      }
      if (method === 'createSession') createParams = params;
      if (method === 'disposeSession' && disposeFails) throw new Error('dispose failed');
      if (method === 'disposeSession') {
        disposed = true;
        disposedSession = params.channel;
      }
      return {};
    },
    events() {
      return (async function* () {
        if (disposed && !disposeFails) {
          yield {
            channel: 'ahp-root://',
            event: { type: 'sessionRemoved', params: { session: disposedSession } },
          };
        }
      }());
    },
    async shutdown() {
      calls.push('shutdown');
      this.connectionState = { status: 'closed' };
    },
  };
  return {
    calls,
    createParams: () => createParams,
    connectHost: async (_, options) => {
      connectProgressToken = options.progressToken;
      options.onProgress({ progress: 3, total: 9 });
      return {
        client, clientId: 'test-client',
        root: { agents: [{ provider: 'copilotcli', models: [{ id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] }] },
      };
    },
    connectProgressToken: () => connectProgressToken,
    readinessTimeout: () => readinessTimeout,
    loadProtocol: async () => ({ sessionReducer: () => ({}), chatReducer: () => ({}) }),
    watchChannel: async () => ({
      state: () => ({ lifecycle: 'creating' }),
      wait: async (_, timeoutMs) => {
        readinessTimeout = timeoutMs;
        throw new Error('Host evidence timed out.');
      },
      close: async () => { calls.push('unsubscribe-session'); },
    }),
    createWorkspace: async workspace => { calls.push('create-workspace'); return workspace; },
    cleanupWorkspace: async () => { calls.push('cleanup-workspace'); },
  };
}

test('failed session readiness disposes the owned host session before workspace cleanup', async () => {
  const dependencies = failedSessionDependencies();
  const result = await runChatPilot({
    registry: 'unused', storage: 'unused', token: { isCancellationRequested: false },
    save: async () => {}, progress() {},
  }, dependencies);
  assert.equal(result.status, 'blocked');
  assert.equal(result.sessionDisposal, 'disposed');
  assert.ok(dependencies.calls.indexOf('disposeSession') < dependencies.calls.indexOf('cleanup-workspace'));
  assert.equal(dependencies.createParams().progressToken, dependencies.connectProgressToken());
  assert.equal(dependencies.readinessTimeout(), 120000);
  assert.deepEqual(result.creationProgress, [{ progress: 3, total: 9 }]);
  assert.equal(result.cleanup.workspace, true);
});

test('validation failures save only allowlisted reasons without sending a turn', async () => {
  const secret = 'private-provider-details-DO-NOT-RETAIN';
  const cases = [
    { reason: 'agent-not-found', customizations: () => [] },
    { reason: 'active-hook', customizations: uri => [{ type: 'agent', uri }, { type: 'hook', text: secret }] },
    { reason: 'agent-model-mismatch', customizations: uri => [{ type: 'agent', uri, model: secret }] },
    { reason: 'agent-tools-mismatch', tools: [{ name: secret }] },
    { reason: 'invalid-chat-identity', chat: secret },
    { reason: 'chat-not-fresh', activeTurn: { text: secret } },
    { step: 'agent-customization', customizations: () => { throw new Error(secret); } },
    { step: 'agent-customization', customizations: () => { throw new PilotValidationError(secret, secret); } },
    { step: 'chat-subscription', subscribeFails: true },
    { reason: 'agent-not-found', customizations: () => [], cleanupFails: true },
  ];
  for (const item of cases) {
    const dependencies = failedSessionDependencies();
    const saved = [];
    let agentUri;
    let sent = false;
    dependencies.createWorkspace = async workspace => { agentUri = workspace.agentUri; };
    dependencies.disposeSession = async () => { if (item.cleanupFails) throw new Error(secret); };
    dependencies.watchChannel = async (_client, channel) => {
      if (channel.startsWith('ahp-chat:/')) {
        if (item.subscribeFails) throw new Error(secret);
        return { state: () => ({ activeTurn: item.activeTurn }), close: async () => {} };
      }
      const state = {
        lifecycle: 'creating',
        defaultChat: item.chat || 'ahp-chat:/owned',
        activeClients: [{ clientId: 'test-client', tools: item.tools || [{ name: TOOL }] }],
        get customizations() {
          return item.customizations ? item.customizations(agentUri)
            : [{ type: 'agent', uri: agentUri, model: 'deepseek/deepseek-v4-pro' }];
        },
      };
      return {
        state: () => state,
        wait: async predicate => {
          if (predicate(state)) return state;
          const error = new Error('Host evidence timed out.');
          error.code = 'ETIMEDOUT';
          throw error;
        },
        close: async () => {},
      };
    };
    const originalConnect = dependencies.connectHost;
    dependencies.connectHost = async (...args) => {
      const host = await originalConnect(...args);
      host.client.dispatch = () => { sent = true; };
      return host;
    };
    const result = await runChatPilot({
      registry: 'unused', storage: os.tmpdir(), token: { isCancellationRequested: false },
      save: async record => saved.push(record), progress() {},
    }, dependencies);
    assert.equal(result.status, item.cleanupFails ? 'cleanup-failed' : 'blocked');
    assert.equal(result.failureStage, 'validating-agent');
    assert.equal(result.validationReason, item.reason);
    assert.equal(result.validationStep, item.step || (item.reason === 'invalid-chat-identity'
      ? 'chat-identity' : item.reason === 'chat-not-fresh' ? 'chat-freshness' : 'agent-customization'));
    assert.equal(sent, false);
    assert.equal(result.cleanup.workspace, !item.cleanupFails);
    assert.deepEqual(saved.at(-1), result);
    assert.ok(!JSON.stringify(saved).includes(secret));
  }
});

test('waits for the pilot agent customization before sending from a deferred default chat', async () => {
  let session;
  const chat = 'ahp-chat:/owned';
  const calls = [];
  let agentUri;
  let observeChat;
  const client = {
    connectionState: { status: 'connected' },
    async request(method) {
      if (method === 'resolveSessionConfig') {
        return {
          values: {
            effectiveApprovalMode: 'default',
            permissions: { allow: [], deny: ['Shell', 'Read', 'Edit', 'WebFetch'] },
          },
        };
      }
      return {};
    },
    dispatch(channel, action) {
      calls.push({ channel, action });
      if (channel === chat && action.type === 'chat/turnStarted') {
        observeChat({ channel, action: { type: 'chat/usage', turnId: action.turnId, usage: { model: 'deepseek/deepseek-v4-pro' } } });
        observeChat({ channel, action: { type: 'chat/turnComplete', turnId: action.turnId, duration: 1 } });
      }
    },
    events() {
      return (async function* () {
        yield {
          channel: 'ahp-root://',
          event: { type: 'sessionRemoved', params: { session } },
        };
      }());
    },
    async shutdown() { this.connectionState = { status: 'closed' }; },
  };
  const result = await runChatPilot({
    registry: 'unused', storage: os.tmpdir(),
    token: { isCancellationRequested: false }, save: async () => {}, progress() {},
  }, {
    loadProtocol: async () => ({ sessionReducer: state => state, chatReducer: state => state }),
    connectHost: async () => ({
      client, clientId: 'test-client',
      root: { agents: [{ provider: 'copilotcli', models: [{ id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] }] },
    }),
    createWorkspace: async workspace => { agentUri = workspace.agentUri; },
    cleanupWorkspace: async () => { calls.push('cleanup-workspace'); },
    watchChannel: async (_client, channel, _reducer, observe) => {
      if (channel.startsWith('ahp-session:/')) {
        session = channel;
        const state = {
          lifecycle: 'creating',
          defaultChat: chat,
          activeClients: [{ clientId: 'test-client', tools: [{ name: TOOL }] }],
          customizations: [],
        };
        return {
          state: () => state,
          wait: async predicate => {
            if (!predicate(state)) {
              calls.push('publish-agent-customization');
              state.customizations = [{
                type: 'plugin',
                children: [{ type: 'agent', uri: agentUri, model: 'deepseek/deepseek-v4-pro', tools: [TOOL] }],
              }];
            }
            if (!predicate(state)) throw new Error('Deferred chat was not available.');
            return state;
          },
          close: async () => { calls.push('unsubscribe-session'); },
        };
      }
      observeChat = observe;
      return {
        state: () => ({ activeTurn: undefined, turns: [] }),
        wait: async predicate => {
          if (!predicate()) throw new Error('Pilot turn did not complete.');
        },
        close: async () => { calls.push('unsubscribe-chat'); },
      };
    },
  });

  assert.equal(result.status, 'awaiting-visibility');
  assert.equal(result.sessionLifecycle, 'creating');
  assert.equal(result.actualModel, 'deepseek/deepseek-v4-pro');
  assert.equal(result.terminal, 'chat/turnComplete');
  assert.ok(calls.indexOf('publish-agent-customization')
    < calls.findIndex(call => call.channel === chat && call.action.type === 'chat/turnStarted'));
  assert.ok(calls.some(call => call.channel === chat && call.action.type === 'chat/turnStarted'));
  assert.ok(calls.includes('cleanup-workspace'));
});

test('a passing retained-visibility run is not marked cleanup-failed when the host holds the workspace', async () => {
  let session;
  const chat = 'ahp-chat:/owned';
  let agentUri;
  let observeChat;
  const client = {
    connectionState: { status: 'connected' },
    async request(method) {
      if (method === 'resolveSessionConfig') {
        return { values: { effectiveApprovalMode: 'default', permissions: { allow: [], deny: ['Shell', 'Read', 'Edit', 'WebFetch'] } } };
      }
      return {};
    },
    dispatch(channel, action) {
      if (channel === chat && action.type === 'chat/turnStarted') {
        observeChat({ channel, action: { type: 'chat/usage', turnId: action.turnId, usage: { model: 'deepseek-v4-pro' } } });
        observeChat({ channel, action: { type: 'chat/turnComplete', turnId: action.turnId, duration: 1 } });
      }
    },
    events() {
      return (async function* () {
        yield { channel: 'ahp-root://', event: { type: 'sessionRemoved', params: { session } } };
      }());
    },
    async shutdown() { this.connectionState = { status: 'closed' }; },
  };
  const result = await runChatPilot({
    registry: 'unused', storage: os.tmpdir(),
    token: { isCancellationRequested: false }, save: async () => {}, progress() {},
  }, {
    loadProtocol: async () => ({ sessionReducer: state => state, chatReducer: state => state }),
    connectHost: async () => ({
      client, clientId: 'test-client',
      root: { agents: [{ provider: 'copilotcli', models: [{ id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] }] },
    }),
    createWorkspace: async workspace => { agentUri = workspace.agentUri; },
    cleanupWorkspace: async () => { throw new Error('host holds workspace'); },
    watchChannel: async (_client, channel, _reducer, observe) => {
      if (channel.startsWith('ahp-session:/')) {
        session = channel;
        const state = {
          lifecycle: 'creating',
          defaultChat: chat,
          activeClients: [{ clientId: 'test-client', tools: [{ name: TOOL }] }],
          customizations: [{ type: 'agent', uri: agentUri, model: 'deepseek/deepseek-v4-pro' }],
        };
        return {
          state: () => state,
          wait: async predicate => {
            if (!predicate(state)) throw new Error('Session not ready.');
            return state;
          },
          close: async () => {},
        };
      }
      observeChat = observe;
      return {
        state: () => ({ activeTurn: undefined, turns: [] }),
        wait: async predicate => {
          if (!predicate()) throw new Error('Pilot turn did not complete.');
        },
        close: async () => {},
      };
    },
  });
  assert.equal(result.status, 'awaiting-visibility');
  assert.equal(result.sessionDisposal, 'retained-for-visibility');
  assert.equal(result.cleanup.workspace, false);
});

test('session disposal must be acknowledged and confirmed by the root removal event', async () => {
  const session = 'ahp-session:/owned';
  const events = (async function* () {
    yield { channel: 'ahp-root://', event: { type: 'sessionRemoved', params: { session } } };
  }());
  const calls = [];
  await disposeOwnedSession({
    events: () => events,
    request: async (method, params) => { calls.push([method, params]); },
  }, session);
  assert.deepEqual(calls, [['disposeSession', { channel: session }]]);
});

test('failed cleanup is reconciled only after host absence and owned workspace cleanup are verified', async () => {
  const id = randomUUID();
  const workspace = path.join(os.tmpdir(), `pilot-${id}`);
  const previous = {
    id, session: `ahp-session:/${id}`, workspace, status: 'cleanup-failed',
    sessionDisposal: 'failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  const calls = [];
  const result = await reconcileFailedPilot(previous, { registry: 'unused', storage: os.tmpdir() }, {
    connectHost: async () => ({
      client: {
        async request(method, params) {
          calls.push(method);
          assert.deepEqual(params, { channel: 'ahp-root://', limit: 100 });
          return { items: [] };
        },
        async shutdown() { calls.push('shutdown'); this.connectionState = { status: 'closed' }; },
        connectionState: { status: 'connected' },
      },
    }),
    cleanupWorkspace: async ownedWorkspace => {
      calls.push('cleanup-workspace');
      assert.equal(ownedWorkspace.root, workspace);
    },
  });

  assert.equal(result.status, 'blocked');
  assert.equal(result.sessionDisposal, 'failed');
  assert.equal(result.cleanup.workspace, true);
  assert.equal(result.cleanupRecovery.sessionAbsent, true);
  assert.equal(result.cleanupRecovery.workspace, true);
  assert.ok(calls.indexOf('shutdown') < calls.indexOf('cleanup-workspace'));
});

test('failed cleanup disposes an existing owned session before deleting its workspace', async () => {
  const id = randomUUID();
  const workspace = path.join(os.tmpdir(), `pilot-${id}`);
  const previous = {
    id, session: `ahp-session:/${id}`, workspace, status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  const calls = [];
  await reconcileFailedPilot(previous, { registry: 'unused', storage: os.tmpdir() }, {
    connectHost: async () => ({
      client: {
        async request() { return { items: [{ resource: previous.session }] }; },
        async shutdown() { calls.push('shutdown'); this.connectionState = { status: 'closed' }; },
        connectionState: { status: 'connected' },
      },
    }),
    disposeSession: async (_client, session) => {
      assert.equal(session, previous.session);
      calls.push('dispose');
    },
    cleanupWorkspace: async () => { calls.push('cleanup-workspace'); },
  });
  assert.deepEqual(calls, ['dispose', 'shutdown', 'cleanup-workspace']);
});

test('failed cleanup reconciliation never removes a workspace before session disposal is confirmed', async () => {
  const id = randomUUID();
  const workspace = path.join(os.tmpdir(), `pilot-${id}`);
  const previous = {
    id, session: `ahp-session:/${id}`, workspace, status: 'cleanup-failed',
    cleanup: { terminal: true, connection: true, workspace: false },
  };
  let cleaned = false;
  await assert.rejects(reconcileFailedPilot(previous, { registry: 'unused', storage: os.tmpdir() }, {
    connectHost: async () => ({
      client: {
        async request() { return { items: [{ resource: previous.session }] }; },
        async shutdown() {},
      },
    }),
    disposeSession: async () => { throw new Error('disposal unconfirmed'); },
    cleanupWorkspace: async () => { cleaned = true; },
  }), /Pilot session cleanup could not be verified/);
  assert.equal(cleaned, false);
  assert.equal(previous.status, 'cleanup-failed');
});

test('session disposal without a matching removal event is not verified', async () => {
  const session = 'ahp-session:/owned';
  const events = (async function* () {
    yield { channel: 'ahp-root://', event: { type: 'sessionRemoved', params: { session: 'ahp-session:/other' } } };
  }());
  await assert.rejects(disposeOwnedSession({
    events: () => events,
    request: async () => {},
  }, session, 5), /not confirmed/);
});

test('failed session disposal preserves its workspace and blocks pilot replay', async () => {
  const dependencies = failedSessionDependencies(true);
  const result = await runChatPilot({
    registry: 'unused', storage: 'unused', token: { isCancellationRequested: false },
    save: async () => {}, progress() {},
  }, dependencies);
  assert.equal(result.status, 'cleanup-failed');
  assert.equal(result.sessionDisposal, 'failed');
  assert.ok(!dependencies.calls.includes('cleanup-workspace'));
  assert.equal(result.cleanup.workspace, false);
});

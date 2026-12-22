const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { connectHost } = require('./pilotHost');
const { REQUIRED_MODEL, REQUIRED_MODEL_NAME, createPilotEvidence } = require('./pilotEvidence');
const { watchChannel } = require('./pilotChannel');
const {
  TOOL, PilotValidationError, pilotWorkspace, createPilotWorkspace, cleanupPilotWorkspace, assertPilotAgent,
  assertPilotTools,
} = require('./pilotWorkspace');

const PERMISSIONS = { allow: [], deny: ['Shell', 'Read', 'Edit', 'WebFetch'] };
const VALIDATION_REASONS = new Set([
  'active-hook', 'agent-not-found', 'agent-model-mismatch', 'agent-tools-mismatch',
  'invalid-chat-identity', 'chat-not-fresh',
]);
const RUNTIME_CODES = new Set([
  'ENOENT', 'EACCES', 'EPERM', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_UNSUPPORTED_ESM_URL_SCHEME',
  'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING', 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG',
]);

async function disposeOwnedSession(client, session, timeoutMs = 5000) {
  const events = client.events();
  let timer;
  try {
    await client.request('disposeSession', { channel: session });
    const removed = (async () => {
      for await (const event of events) {
        if (event.channel === 'ahp-root://' && event.event.type === 'sessionRemoved'
            && event.event.params.session === session) return true;
      }
      return false;
    })();
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    if (await Promise.race([removed, timeout])) return;
    throw new Error('Host session disposal was not confirmed.');
  } finally {
    clearTimeout(timer);
    await events.return?.();
  }
}

async function sessionExists(client, session) {
  let cursor;
  const seenCursors = new Set();
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    const params = { channel: 'ahp-root://', limit: 100 };
    if (cursor) params.cursor = cursor;
    const page = await client.request('listSessions', params);
    if (!Array.isArray(page.items)) throw new Error('Host session catalog is unavailable.');
    if (page.items.some(item => item.resource === session)) return true;
    if (!page.nextCursor) return false;
    if (typeof page.nextCursor !== 'string' || seenCursors.has(page.nextCursor)) {
      throw new Error('Host session catalog could not be verified.');
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error('Host session catalog could not be fully verified.');
}

async function reconcileFailedPilot(record, { registry, storage }, dependencies = {}) {
  const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (record?.status !== 'cleanup-failed' || record.cleanup?.terminal !== true
      || record.cleanup?.connection !== true || !idPattern.test(record.id || '')
      || record.session !== `ahp-session:/${record.id}`) {
    throw new Error('This unresolved pilot cannot be reconciled automatically.');
  }
  const expectedWorkspace = path.resolve(storage, `pilot-${record.id}`);
  const recordedWorkspace = path.resolve(record.workspace || '');
  if (process.platform !== 'win32' || recordedWorkspace.toLowerCase() !== expectedWorkspace.toLowerCase()) {
    throw new Error('The failed pilot workspace is not an owned recovery path.');
  }
  const connect = dependencies.connectHost || connectHost;
  const disposeSession = dependencies.disposeSession || disposeOwnedSession;
  const cleanupWorkspace = dependencies.cleanupWorkspace || cleanupPilotWorkspace;
  const host = await connect(registry);
  let wasPresent;
  let sessionVerified = false;
  try {
    wasPresent = await sessionExists(host.client, record.session);
    if (wasPresent) await disposeSession(host.client, record.session);
    sessionVerified = true;
  } catch {
    sessionVerified = false;
  } finally {
    try {
      await host.client.shutdown();
    } catch {
      throw new Error('Recovery connection shutdown was not verified.');
    }
  }
  if (!sessionVerified) throw new Error('Pilot session cleanup could not be verified.');
  if (host.client.connectionState.status !== 'closed') {
    throw new Error('Recovery connection shutdown was not verified.');
  }
  const workspace = pilotWorkspace(expectedWorkspace);
  await cleanupWorkspace(workspace);
  return {
    ...record,
    status: 'blocked',
    cleanup: { ...record.cleanup, workspace: true },
    cleanupRecovery: {
      sessionAbsent: true,
      sessionWasPresent: wasPresent,
      connection: true,
      workspace: true,
      verifiedAt: new Date().toISOString(),
    },
  };
}

async function runChatPilot({ registry, storage, token, save, progress }, dependencies = {}) {
  const id = randomUUID();
  const session = `ahp-session:/${id}`;
  const turnId = randomUUID();
  const progressToken = randomUUID();
  const record = { id, session, turnId, status: 'running', stage: 'loading-protocol', visibility: 'unverified' };
  const loadProtocol = dependencies.loadProtocol || (() => import('@microsoft/agent-host-protocol'));
  const connect = dependencies.connectHost || connectHost;
  const watch = dependencies.watchChannel || watchChannel;
  const createWorkspace = dependencies.createWorkspace || createPilotWorkspace;
  const cleanupWorkspace = dependencies.cleanupWorkspace || cleanupPilotWorkspace;
  const disposeSession = dependencies.disposeSession || disposeOwnedSession;
  let host;
  let workspace;
  let sessionWatch;
  let chatWatch;
  let evidence;
  let validationStep;
  let sent = false;
  let sessionCreationAttempted = false;
  const stage = async (name) => {
    record.stage = name;
    await save({ ...record });
    progress(name);
    if (token.isCancellationRequested) throw new Error('Pilot cancelled.');
  };
  await save({ ...record });
  try {
    const { sessionReducer, chatReducer } = await loadProtocol();
    await stage('connecting');
    host = await connect(registry, {
      progressToken,
      onProgress: value => {
        record.creationProgress = [...(record.creationProgress || []), value].slice(-20);
      },
    });
    const provider = host.root.agents.find(agent => agent.provider === 'copilotcli');
    if (!provider?.models.some(model => model.id === REQUIRED_MODEL && model.name === REQUIRED_MODEL_NAME)) {
      throw new Error('Required model is unavailable.');
    }
    await stage('preparing');
    record.workspace = path.join(storage, `pilot-${id}`);
    workspace = pilotWorkspace(record.workspace);
    await createWorkspace(workspace);
    const resolved = await host.client.request('resolveSessionConfig', {
      channel: 'ahp-root://', provider: 'copilotcli', workingDirectory: workspace.uri,
      config: { isolation: 'folder', autoApprove: 'default', mode: 'interactive', permissions: PERMISSIONS },
    });
    if (resolved.values.effectiveApprovalMode !== 'default'
        || JSON.stringify(resolved.values.permissions) !== JSON.stringify(PERMISSIONS)) {
      throw new Error('Host did not preserve pilot permission restrictions.');
    }
    await stage('creating');
    sessionCreationAttempted = true;
    await host.client.request('createSession', {
      channel: session, provider: 'copilotcli', workingDirectories: [workspace.uri],
      config: resolved.values,
      progressToken,
      activeClient: {
        clientId: host.clientId, displayName: 'YCDA no-database pilot',
        customizations: [{
          type: 'plugin',
          id: 'ycda-no-database-pilot',
          name: 'YCDA No Database Pilot',
          uri: workspace.pluginUri,
          nonce: id,
        }],
        tools: [{
          name: TOOL, description: 'Safety tripwire. Do not call; no execution handler is provided.',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        }],
      },
    });
    sessionWatch = await watch(host.client, session, sessionReducer);
    await sessionWatch.wait(state => {
      if (state.lifecycle === 'failed') {
        record.creationFailed = true;
        throw new Error('Host session creation failed.');
      }
      return typeof state.defaultChat === 'string';
    }, 120000, token);
    await stage('validating-agent');
    validationStep = 'agent-customization';
    let agentUri;
    await sessionWatch.wait(state => {
      if (typeof state.defaultChat !== 'string') return false;
      try {
        agentUri = assertPilotAgent(state.customizations, workspace.agentUri);
        assertPilotTools(state.activeClients, host.clientId);
        return true;
      } catch (error) {
        if (error instanceof PilotValidationError && error.reason === 'agent-not-found') return false;
        throw error;
      }
    }, 120000, token);
    validationStep = 'chat-identity';
    const chat = sessionWatch.state().defaultChat;
    if (typeof chat !== 'string' || !/^ahp-chat:\/[a-z0-9-]+$/i.test(chat)) {
      throw new PilotValidationError('invalid-chat-identity', 'Invalid owned chat identity.');
    }
    record.chat = chat;
    evidence = createPilotEvidence(chat, turnId);
    validationStep = 'chat-subscription';
    chatWatch = await watch(host.client, chat, chatReducer, action => evidence.observe(action));
    validationStep = 'chat-freshness';
    if (chatWatch.state().activeTurn || chatWatch.state().turns?.length) {
      throw new PilotValidationError('chat-not-fresh', 'Pilot chat is not fresh.');
    }
    validationStep = 'title-dispatch';
    host.client.dispatch(session, { type: 'session/titleChanged', title: `YCDA Extension Pilot ${id.slice(0, 8)}` });
    await stage('sending');
    sent = true;
    host.client.dispatch(chat, {
      type: 'chat/turnStarted', turnId, startedAt: new Date().toISOString(),
      message: {
        text: 'No-database visibility pilot. Do not use tools. Reply exactly YCDA-PILOT: 42 (19 plus 23).',
        origin: { kind: 'user' }, model: { id: REQUIRED_MODEL }, agent: { uri: agentUri },
      },
    });
    await stage('awaiting-terminal');
    await chatWatch.wait(() => {
      const result = evidence.result();
      if (['failed', 'wrong-model', 'unexpected-tool'].includes(result.status)) {
        throw new Error('Pilot evidence rejected.');
      }
      return !!result.terminal;
    }, 120000, token);
    Object.assign(record, evidence.result());
    if (record.status !== 'complete') throw new Error('Pilot did not complete with exact-model evidence.');
    record.status = 'awaiting-visibility';
  } catch (error) {
    record.status = token.isCancellationRequested ? 'cancelled' : 'blocked';
    record.failureStage = error.pilotStage || record.stage;
    if (record.failureStage === 'validating-agent' && validationStep) {
      record.validationStep = validationStep;
      if (error instanceof PilotValidationError && VALIDATION_REASONS.has(error.reason)) {
        record.validationReason = error.reason;
      } else if (validationStep === 'agent-customization' && error.code === 'ETIMEDOUT') {
        record.validationReason = 'agent-not-found';
      }
    }
    record.errorCode = typeof error.code === 'number' || RUNTIME_CODES.has(error.code) ? error.code : undefined;
    record.errorType = ['Error', 'TypeError', 'SyntaxError', 'ReferenceError'].includes(error.name)
      ? error.name : 'Error';
    record.hostCleanupFailed = error.cleanupFailed === true;
  } finally {
    record.cleanup = { terminal: !sent, connection: false, workspace: !workspace };
    if (sessionWatch) record.sessionLifecycle = sessionWatch.state()?.lifecycle;
    if (sessionCreationAttempted && record.status !== 'awaiting-visibility') {
      record.sessionDisposal = 'failed';
      try {
        await disposeSession(host.client, session);
        record.sessionDisposal = 'disposed';
      } catch {
        record.cleanup.workspace = false;
      }
    } else if (sessionCreationAttempted) record.sessionDisposal = 'retained-for-visibility';
    if (sent && chatWatch) {
      try {
        if (!evidence.result().terminal && !['failed'].includes(evidence.result().status)) {
          host.client.dispatch(record.chat, { type: 'chat/turnCancelled', turnId, duration: 0 });
          await chatWatch.wait(() => !!evidence.result().terminal, 15000);
        }
        record.cleanup.terminal = !!evidence.result().terminal
          || (evidence.result().status === 'failed' && !chatWatch.state().activeTurn);
        Object.assign(record, {
          actualModel: evidence.result().actualModel, terminal: evidence.result().terminal,
          toolCalls: evidence.result().toolCalls,
        });
      } catch {
        record.cleanup.terminal = false;
      }
    }
    if (host) {
      try {
        await chatWatch?.close();
        await sessionWatch?.close();
      } catch {
        record.cleanup.subscriptions = false;
      }
      try {
        await host.client.shutdown();
        record.cleanup.connection = host.client.connectionState.status === 'closed';
      } catch {
        record.cleanup.connection = false;
      }
    } else record.cleanup.connection = !record.hostCleanupFailed;
    if (workspace) {
      if (record.sessionDisposal === 'failed') record.cleanup.workspace = false;
      else try {
        await cleanupWorkspace(workspace);
        record.cleanup.workspace = true;
      } catch {
        record.cleanup.workspace = false;
      }
    }
    const retained = record.sessionDisposal === 'retained-for-visibility';
    if (record.sessionDisposal === 'failed'
        || (!retained && !Object.values(record.cleanup).every(Boolean))) {
      record.status = 'cleanup-failed';
    }
    record.stage = 'finished';
    await save({ ...record });
  }
  return record;
}

module.exports = { runChatPilot, disposeOwnedSession, reconcileFailedPilot };

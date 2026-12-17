const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');

const PROTOCOL = '1.1.0';
const LOCAL_PIPE = /^\\\\\.\\pipe\\[^:?#\s]+$/;
const SAFE_ERROR_CODES = new Set([
  'ENOENT', 'EACCES', 'EPERM', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED',
]);

function stagedError(error, stage, message, cleanupFailed = false) {
  const wrapped = new Error(message);
  wrapped.pilotStage = stage;
  if (SAFE_ERROR_CODES.has(error?.code)) wrapped.code = error.code;
  if (cleanupFailed) wrapped.cleanupFailed = true;
  return wrapped;
}

function validEndpoint(entry) {
  return entry?.schemaVersion === 2 && entry.type === 'editor'
    && entry.protocolVersion === PROTOCOL
    && Number.isSafeInteger(entry.pid) && entry.pid > 0
    && typeof entry.connectionToken === 'string' && entry.connectionToken.length > 0
    && entry.endpoint?.type === 'socket'
    && typeof entry.endpoint.path === 'string'
    && LOCAL_PIPE.test(entry.endpoint.path);
}

async function discoverHost(registry) {
  const candidates = [];
  for (const name of await fs.readdir(registry)) {
    if (!/^[a-f0-9]+\.json$/.test(name)) continue;
    const file = path.join(registry, name);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) {
      throw new Error('Unsafe endpoint registry entry.');
    }
    const entry = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!validEndpoint(entry)) continue;
    try {
      process.kill(entry.pid, 0);
      candidates.push(entry);
    } catch (error) {
      if (error.code !== 'ESRCH') throw new Error('Cannot verify Agent Host process.');
    }
  }
  if (candidates.length !== 1) {
    throw new Error('Pilot requires exactly one live editor host using AHP 1.1.0.');
  }
  return candidates[0];
}

async function probeHostPipe(registry, dependencies = {}) {
  let socket;
  const result = { status: 'blocked', cleanup: { connection: true } };
  try {
    const entry = await (dependencies.discover || discoverHost)(registry);
    result.stage = 'connecting';
    socket = (dependencies.connect || net.connect)(entry.endpoint.path);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error('Named-pipe connection timed out.');
        error.code = 'ETIMEDOUT';
        socket.destroy(error);
      }, 5000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
    });
    result.status = 'connected';
    result.stage = 'pipe-connected';
  } catch (error) {
    result.failureStage = result.stage === 'connecting' ? 'pipe-connect' : 'discovery';
    if (SAFE_ERROR_CODES.has(error?.code)) result.errorCode = error.code;
  } finally {
    if (socket) {
      result.cleanup.connection = await new Promise(resolve => {
        if (socket.closed) {
          resolve(true);
          return;
        }
        const onClose = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          socket.removeListener('close', onClose);
          resolve(false);
        }, 5000);
        socket.once('close', onClose);
        socket.destroy();
      });
    }
  }
  if (!result.cleanup.connection) result.status = 'cleanup-failed';
  return result;
}

// The editor's local WebSocket handshake is carried over a Windows named pipe.
function connectTransport(entry, progressOptions = {}) {
  return new Promise((resolve, reject) => {
    if (!LOCAL_PIPE.test(entry.endpoint.path)) {
      reject(stagedError(undefined, 'transport', 'Unsupported Agent Host pipe path.'));
      return;
    }
    let queue = [];
    let pending;
    let ended = false;
    let failure;
    // ws+unix sets socketPath, preserving local IPC routing through VS Code's HTTP patch.
    const socket = new WebSocket(`ws+unix:${entry.endpoint.path}:/?tkn=${encodeURIComponent(entry.connectionToken)}`, {
      createConnection: () => net.connect(entry.endpoint.path),
      handshakeTimeout: 10000,
      maxPayload: 4 * 1024 * 1024,
      perMessageDeflate: false,
      followRedirects: false,
    });
    const finish = (error) => {
      ended = true;
      failure = error;
      if (pending) {
        const waiter = pending;
        pending = undefined;
        if (error) waiter.reject(error);
        else waiter.resolve(null);
      }
    };
    socket.on('error', cause => {
      const error = stagedError(cause, 'transport', 'Agent Host transport failed.');
      finish(error);
      socket.terminate();
      reject(error);
    });
    socket.on('close', () => finish(failure));
    socket.on('message', (data, binary) => {
      if (binary || queue.length >= 4096) {
        finish(new Error('Agent Host protocol frame rejected.'));
        socket.terminate();
        return;
      }
      const text = data.toString('utf8');
      observeCreateProgress(text, progressOptions);
      const frame = { kind: 'text', text };
      if (pending) {
        const waiter = pending;
        pending = undefined;
        waiter.resolve(frame);
      } else queue.push(frame);
    });
    socket.once('open', () => resolve({
      send(message) {
        if (ended) throw new Error('Agent Host transport is closed.');
        socket.send(typeof message === 'string' ? message : JSON.stringify(message));
      },
      recv() {
        if (failure) return Promise.reject(failure);
        if (queue.length) return Promise.resolve(queue.shift());
        if (ended) return Promise.resolve(null);
        return new Promise((resolveNext, rejectNext) => {
          pending = { resolve: resolveNext, reject: rejectNext };
        });
      },
      close() {
        queue = [];
        finish();
        socket.terminate();
      },
    }));
  });
}

function observeCreateProgress(text, { progressToken, onProgress }) {
  if (!progressToken || typeof onProgress !== 'function') return;
  let message;
  try {
    message = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const params = message?.params;
  if (message?.method !== 'root/progress' || params?.channel !== 'ahp-root://'
      || params.progressToken !== progressToken
      || !Number.isSafeInteger(params.progress) || params.progress < 0
      || (params.total !== undefined
        && (!Number.isSafeInteger(params.total) || params.total < params.progress))) return;
  onProgress(params.total === undefined
    ? { progress: params.progress }
    : { progress: params.progress, total: params.total });
}

async function connectHost(registry, dependencies = {}) {
  let entry;
  try {
    entry = await (dependencies.discover || discoverHost)(registry);
  } catch (error) {
    throw stagedError(error, 'discovery', 'Agent Host discovery failed.');
  }
  let AhpClient;
  try {
    ({ AhpClient } = await (dependencies.importClient
      || (() => import('@microsoft/agent-host-protocol/client')))());
  } catch (error) {
    throw stagedError(error, 'protocol-module', 'Agent Host protocol could not be loaded.');
  }
  let transport;
  try {
    transport = await (dependencies.connectTransport || connectTransport)(entry, {
      progressToken: dependencies.progressToken,
      onProgress: dependencies.onProgress,
    });
  } catch (error) {
    throw stagedError(error, 'transport', 'Agent Host transport failed.');
  }
  const client = new AhpClient(transport, { requestTimeoutMs: 15000 });
  const clientId = `ycda-pilot-${randomUUID()}`;
  client.connect();
  try {
    const init = await client.initialize({
      clientId, protocolVersions: [PROTOCOL], initialSubscriptions: ['ahp-root://'],
    });
    if (init.protocolVersion !== PROTOCOL) throw new Error('Unsupported host protocol.');
    const root = init.snapshots.find(snapshot => snapshot.resource === 'ahp-root://')?.state;
    if (!Array.isArray(root?.agents)) throw new Error('Missing host model catalog.');
    return { client, clientId, root };
  } catch (error) {
    let cleanupFailed = false;
    try {
      await client.shutdown();
    } catch {
      cleanupFailed = true;
    }
    throw stagedError(error, 'initialize', 'Agent Host initialization failed.', cleanupFailed);
  }
}

module.exports = {
  validEndpoint, connectTransport, discoverHost, probeHostPipe, connectHost,
  observeCreateProgress,
};

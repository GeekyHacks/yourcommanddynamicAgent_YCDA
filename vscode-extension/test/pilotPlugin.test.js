const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runChatPilot } = require('../chatPilot');
const {
  pilotWorkspace, createPilotWorkspace, cleanupPilotWorkspace,
} = require('../pilotWorkspace');

test('create session publishes the owned pilot plugin as an active-client customization', async () => {
  let createParams;
  let ownedWorkspace;
  const client = {
    connectionState: { status: 'connected' },
    async request(method, params) {
      if (method === 'resolveSessionConfig') {
        return {
          values: {
            effectiveApprovalMode: 'default',
            permissions: { allow: [], deny: ['Shell', 'Read', 'Edit', 'WebFetch'] },
          },
        };
      }
      if (method === 'createSession') createParams = params;
      return {};
    },
    async shutdown() { this.connectionState = { status: 'closed' }; },
  };
  const result = await runChatPilot({
    registry: 'unused', storage: os.tmpdir(), token: { isCancellationRequested: false },
    save: async () => {}, progress() {},
  }, {
    loadProtocol: async () => ({ sessionReducer: () => ({}), chatReducer: () => ({}) }),
    connectHost: async () => ({
      client,
      clientId: 'test-client',
      root: {
        agents: [{
          provider: 'copilotcli',
          models: [{ id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
        }],
      },
    }),
    watchChannel: async () => ({
      state: () => ({ lifecycle: 'creating' }),
      wait: async () => { throw new Error('Simulated readiness timeout.'); },
      close: async () => {},
    }),
    createWorkspace: async workspace => {
      ownedWorkspace = workspace;
      return workspace;
    },
    cleanupWorkspace: async () => {},
    disposeSession: async () => {},
  });

  assert.equal(result.status, 'blocked');
  assert.deepEqual(createParams.activeClient.customizations, [{
    type: 'plugin',
    id: 'ycda-no-database-pilot',
    name: 'YCDA No Database Pilot',
    uri: ownedWorkspace.pluginUri,
    nonce: result.id,
  }]);
});

test('pilot workspace contains the Copilot agent plugin and removes only unchanged owned files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ycda-pilot-plugin-'));
  const workspace = pilotWorkspace(root);
  let originalManifest;
  try {
    await createPilotWorkspace(workspace);
    originalManifest = await fs.readFile(workspace.manifest, 'utf8');
    const agent = await fs.readFile(workspace.agent, 'utf8');
    assert.equal(JSON.parse(originalManifest).name, 'ycda-no-database-pilot');
    assert.match(agent, /model: deepseek\/deepseek-v4-pro/);
    assert.match(workspace.agent, /\.github[\\/]agents/);

    await fs.writeFile(workspace.manifest, 'user edit');
    try {
      await assert.rejects(cleanupPilotWorkspace(workspace), /changed/);
      assert.equal(await fs.readFile(workspace.manifest, 'utf8'), 'user edit');
      assert.equal(await fs.readFile(workspace.agent, 'utf8'), agent);
    } finally {
      await fs.writeFile(workspace.manifest, originalManifest);
    }
  } finally {
    await cleanupPilotWorkspace(workspace);
  }
  await assert.rejects(fs.lstat(root), { code: 'ENOENT' });
});

test('pilot cleanup still removes a previous agent-only workspace', async () => {
  const currentRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ycda-pilot-current-'));
  const legacyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ycda-pilot-legacy-'));
  const currentWorkspace = pilotWorkspace(currentRoot);
  const legacyWorkspace = pilotWorkspace(legacyRoot);
  try {
    await createPilotWorkspace(currentWorkspace);
    const agentContent = await fs.readFile(currentWorkspace.agent, 'utf8');
    await fs.mkdir(path.dirname(legacyWorkspace.legacyAgent), { recursive: true });
    await fs.writeFile(legacyWorkspace.legacyAgent, agentContent, { flag: 'wx' });
    await cleanupPilotWorkspace(legacyWorkspace);
    await assert.rejects(fs.lstat(legacyRoot), { code: 'ENOENT' });
  } finally {
    await cleanupPilotWorkspace(legacyWorkspace);
    await cleanupPilotWorkspace(currentWorkspace);
  }
});

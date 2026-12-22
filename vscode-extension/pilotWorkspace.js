const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const TOOL = 'ycda_pilot_echo';
class PilotValidationError extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}
const AGENT = [
  '---',
  'name: YCDA No Database Pilot',
  'description: Harmless arithmetic visibility pilot with no workspace tools.',
  'model: deepseek/deepseek-v4-pro',
  `tools: ["${TOOL}"]`,
  'disable-model-invocation: true',
  '---',
  'Answer the arithmetic prompt directly. Do not invoke tools.',
  'Never read or change files, run commands, or access databases or network tools.',
  '',
].join('\n');

const PLUGIN_MANIFEST = `${JSON.stringify({
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'ycda-no-database-pilot',
  description: 'Ephemeral YCDA no-database validation agent.',
  version: '1.0.0',
}, null, 2)}\n`;

function pilotWorkspace(root) {
  const agent = path.join(root, '.github', 'agents', 'ycda-pilot.agent.md');
  const legacyAgent = path.join(root, 'com.github.copilot', 'agents', 'ycda-pilot.agent.md');
  return {
    root,
    agent,
    legacyAgent,
    manifest: path.join(root, 'plugin.json'),
    pluginUri: pathToFileURL(`${root}${path.sep}`).href,
    uri: pathToFileURL(root).href,
    agentUri: pathToFileURL(agent).href,
  };
}

async function createPilotWorkspace(workspace) {
  await fs.mkdir(path.dirname(workspace.agent), { recursive: true });
  await fs.writeFile(workspace.manifest, PLUGIN_MANIFEST, { flag: 'wx' });
  await fs.writeFile(workspace.agent, AGENT, { flag: 'wx' });
}

async function cleanupPilotWorkspace(workspace) {
  // Only owned, unchanged files are removed. Unexpected host/user files block cleanup.
  const ownedFiles = [
    [workspace.manifest, PLUGIN_MANIFEST],
    [workspace.agent, AGENT],
    [workspace.legacyAgent, AGENT],
  ];
  for (const [file, contents] of ownedFiles) {
    try {
      if (await fs.readFile(file, 'utf8') !== contents) {
        throw new Error('Pilot workspace changed; cleanup requires inspection.');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const [file] of ownedFiles) {
    try {
      await fs.unlink(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const directories = [
    path.dirname(workspace.agent),
    path.dirname(path.dirname(workspace.agent)),
    path.dirname(workspace.legacyAgent),
    path.dirname(path.dirname(workspace.legacyAgent)),
    workspace.root,
  ];
  for (const directory of directories) {
    try {
      await fs.rmdir(directory);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  try {
    await fs.lstat(workspace.root);
    throw new Error('Pilot directory still exists.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function normalizeUri(uri) {
  try {
    return decodeURIComponent(uri).toLowerCase();
  } catch {
    return String(uri).toLowerCase();
  }
}

function assertPilotAgent(customizations, agentUri) {
  let selected;
  function inspect(entries, enabled = true) {
    for (const item of entries || []) {
      const active = enabled && item.enabled !== false;
      if (!active) continue;
      if (item.type === 'hook') {
        throw new PilotValidationError('active-hook', 'Pilot cannot run with active hooks.');
      }
      if (item.type === 'agent' && normalizeUri(item.uri) === normalizeUri(agentUri)) selected = item;
      inspect(item.children, active);
    }
  }
  inspect(customizations);
  if (!selected) throw new PilotValidationError('agent-not-found', 'Host did not confirm the pilot agent.');
  if (selected.model !== 'deepseek/deepseek-v4-pro') {
    throw new PilotValidationError('agent-model-mismatch', 'Host did not confirm the exact pilot model.');
  }
  return selected.uri;
}

function assertPilotTools(activeClients, clientId) {
  const client = (activeClients || []).find(item => item.clientId === clientId);
  const tools = client?.tools;
  if (!Array.isArray(tools) || tools.length !== 1 || tools[0]?.name !== TOOL) {
    throw new PilotValidationError('agent-tools-mismatch', 'Host did not confirm the pilot tool allowlist.');
  }
  return client;
}

module.exports = {
  TOOL, PilotValidationError, pilotWorkspace, createPilotWorkspace, cleanupPilotWorkspace, assertPilotAgent,
  assertPilotTools,
};

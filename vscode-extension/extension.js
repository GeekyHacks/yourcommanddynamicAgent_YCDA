const PARTICIPANT_ID = 'ycda.agent';
const { createAgentHandler } = require('./agent');
const { createWorkspaceTools } = require('./workspaceTools');
const { createOperatorViewProvider } = require('./operatorPanel');
const { createJobEvents } = require('./jobEvents');
const { createOperatorJobRunner } = require('./operatorJobRunner');
const { listPresets } = require('./presets');

function activate(context, vscode) {
  const api = vscode || require('vscode');
  const outputChannel = api.window?.createOutputChannel?.('YCDA Analysis Trace');
  if (outputChannel) context.subscriptions.push(outputChannel);
  const jobEvents = createJobEvents();
  const participant = api.chat.createChatParticipant(
    PARTICIPANT_ID,
    createAgentHandler(api, () => createWorkspaceTools(api), { outputChannel, jobEvents }),
  );
  context.subscriptions.push(participant);

  registerPilot(context, api);
  registerOperatorConsole(context, api, jobEvents, outputChannel);
}

// The `/run-job` orchestration is declared as a chat-participant command in
// package.json (like /plan and /analyze) and routes through the existing chat
// submission path. It needs no additional VS Code command registration, so the
// pilot's Windows 1.146.0 version/platform gate does not apply here.

// The pinned no-database pilot is an optional prototype. It is loaded lazily and
// must never prevent the chat participant from activating.
function registerPilot(context, api) {
  if (process.platform !== 'win32' || api.version !== '1.146.0' || api.env?.remoteName) {
    return;
  }
  try {
    const { registerPilotCommand } = require('./pilotCommand');
    registerPilotCommand(context, api);
  } catch (error) {
    api.window
      ?.createOutputChannel?.('YCDA Chat Pilot')
      ?.appendLine(
        `pilot-unavailable=${error?.code || error?.name || 'error'}; chat participant remains available.`,
      );
  }
}

// The operator console. It is registered unconditionally: it lists existing
// jobs, shows plain-language status, and starts jobs from curated presets. It
// never approves commands itself and never needs a platform or version gate.
function registerOperatorConsole(context, api, jobEvents, outputChannel) {
  const operatorJobRunner = createOperatorJobRunner(api, {
    jobEvents,
    log: (line) => outputChannel?.appendLine(line),
  });
  const provider = createOperatorViewProvider(api, {
    jobEvents,
    presets: listPresets(),
    runJob: (spec) => operatorJobRunner.run(spec),
    log: (line) => outputChannel?.appendLine(line),
  });
  context.subscriptions.push(
    api.window.registerWebviewViewProvider('ycda.operatorConsole', provider),
  );
  context.subscriptions.push(
    api.commands.registerCommand('ycda.openOperatorConsole', async () => {
      await api.commands.executeCommand('ycda.operatorConsole.focus');
    }),
  );
}

module.exports = { activate };

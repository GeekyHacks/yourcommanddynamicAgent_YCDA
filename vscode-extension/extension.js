const PARTICIPANT_ID = 'ycda.agent';
const { createAgentHandler } = require('./agent');
const { createWorkspaceTools } = require('./workspaceTools');

function activate(context, vscode) {
  const api = vscode || require('vscode');
  const outputChannel = api.window?.createOutputChannel?.('YCDA Analysis Trace');
  if (outputChannel) context.subscriptions.push(outputChannel);
  const participant = api.chat.createChatParticipant(
    PARTICIPANT_ID,
    createAgentHandler(api, () => createWorkspaceTools(api), { outputChannel }),
  );
  context.subscriptions.push(participant);

  registerPilot(context, api);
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

module.exports = { activate };

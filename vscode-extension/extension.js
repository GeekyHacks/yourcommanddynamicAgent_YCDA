const PARTICIPANT_ID = "ycda.agent";
const { createAgentHandler } = require("./agent");
const { createWorkspaceTools } = require("./workspaceTools");

function activate(context, vscode) {
    const api = vscode || require("vscode");
    const outputChannel = api.window?.createOutputChannel?.("YCDA Analysis Trace");
    if (outputChannel) context.subscriptions.push(outputChannel);
    const participant = api.chat.createChatParticipant(
        PARTICIPANT_ID,
        createAgentHandler(api, () => createWorkspaceTools(api), { outputChannel }),
    );
    context.subscriptions.push(participant);
    const { registerPilotCommand } = require("./pilotCommand");
    registerPilotCommand(context, api);
}

module.exports = { activate };

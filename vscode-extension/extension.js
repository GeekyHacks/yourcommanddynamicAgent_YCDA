const PARTICIPANT_ID = "ycda.agent";
const { createAgentHandler } = require("./agent");
const { createWorkspaceTools } = require("./workspaceTools");

function activate(context, vscode) {
    const api = vscode || require("vscode");
    const participant = api.chat.createChatParticipant(
        PARTICIPANT_ID,
        createAgentHandler(api, () => createWorkspaceTools(api)),
    );
    context.subscriptions.push(participant);
}

module.exports = { activate };

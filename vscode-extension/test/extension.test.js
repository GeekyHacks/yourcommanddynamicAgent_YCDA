const assert = require("node:assert/strict");
const test = require("node:test");
const { activate } = require("../extension");
const { createAgentHandler } = require("../agent");
const manifest = require("../package.json");

class ChatRequestTurn {
    constructor(prompt) {
        this.prompt = prompt;
    }
}

class ChatResponseMarkdownPart {
    constructor(value) {
        this.value = value;
    }
}

class ChatResponseTurn {
    constructor(response) {
        this.response = response;
    }
}

function createVscode() {
    return {
        ChatRequestTurn,
        ChatResponseMarkdownPart,
        ChatResponseTurn,
        LanguageModelChatMessage: {
            User: (content) => ({ role: "user", content }),
            Assistant: (content) => ({ role: "assistant", content }),
        },
        window: {},
        workspace: {
            workspaceFolders: [],
            getWorkspaceFolder: () => undefined,
        },
    };
}

test("sends conversation history through the model selected for this request", async () => {
    const vscode = createVscode();
    const received = [];
    const token = { isCancellationRequested: false };
    const model = {
        sendRequest: async (messages, options, receivedToken) => {
            received.push({ messages, options, token: receivedToken });
            return {
                text: (async function* () {
                    yield "YCDA ";
                    yield "response";
                })(),
            };
        },
    };
    const markdown = [];
    const handler = createAgentHandler(vscode, {
        async execute() {
            assert.fail("A plain-text model answer must not trigger tools.");
        },
    });

    await handler(
        { model, prompt: "Current question" },
        {
            history: [
                new ChatRequestTurn("Earlier question"),
                new ChatResponseTurn([
                    new ChatResponseMarkdownPart("Earlier answer"),
                ]),
            ],
        },
        { markdown: (part) => markdown.push(part) },
        token,
    );

    assert.deepEqual(received[0].messages.slice(0, 2), [
        { role: "user", content: "Earlier question" },
        { role: "assistant", content: "Earlier answer" },
    ]);
    assert.equal(received[0].messages[2].role, "user");
    assert.match(received[0].messages[2].content, /User task:\nCurrent question/);
    assert.deepEqual(received[0].options, {});
    assert.equal(received[0].token, token);
    assert.deepEqual(markdown, ["YCDA response"]);
});

test("does not substitute a different model when request has no selected model", async () => {
    const handler = createAgentHandler(createVscode(), {
        async execute() {
            assert.fail("No model should not trigger tools.");
        },
    });
    const markdown = [];

    await handler(
        { prompt: "Question" },
        { history: [] },
        { markdown: (part) => markdown.push(part) },
        { isCancellationRequested: false },
    );

    assert.match(markdown.join(""), /select a model/i);
});

test("activates the chat participant declared in the extension manifest", () => {
    const subscriptions = [];
    const participant = { dispose() {} };
    let registeredId;
    const vscode = {
        chat: {
            createChatParticipant(id) {
                registeredId = id;
                return participant;
            },
        },
    };

    activate({ subscriptions }, vscode);

    assert.equal(registeredId, manifest.contributes.chatParticipants[0].id);
    assert.ok(manifest.extensionDependencies.includes("GitHub.copilot-chat"));
    assert.deepEqual(subscriptions, [participant]);
});

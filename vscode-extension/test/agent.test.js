const assert = require("node:assert/strict");
const test = require("node:test");
const { createAgentHandler, parseAction } = require("../agent");

class ChatRequestTurn {
    constructor(prompt) {
        this.prompt = prompt;
    }
}

class ChatResponseTurn {
    constructor(response) {
        this.response = response;
    }
}

class ChatResponseMarkdownPart {
    constructor(value) {
        this.value = value;
    }
}

const vscode = {
    ChatRequestTurn,
    ChatResponseTurn,
    ChatResponseMarkdownPart,
    LanguageModelChatMessage: {
        User: (content) => ({ role: "user", content }),
        Assistant: (content) => ({ role: "assistant", content }),
    },
    window: {},
    workspace: { workspaceFolders: [], getWorkspaceFolder: () => undefined },
};

function modelResponse(text) {
    return {
        text: (async function* () {
            yield text;
        })(),
    };
}

test("accepts only known action shapes", () => {
    assert.deepEqual(parseAction('{"action":"read_file","path":"README.md"}'), {
        action: "read_file",
        path: "README.md",
    });
    assert.equal(parseAction('{"action":"run_command","command":"python test.py"}'), undefined);
    assert.equal(parseAction('{"action":"run_command","command":["python","test.py"],"shell":true}'), undefined);
    assert.equal(parseAction('{"action":"toString"}'), undefined);
});

test("returns approved tool results to the selected model before answering", async () => {
    const calls = [];
    const model = {
        async sendRequest(messages) {
            calls.push(messages);
            return modelResponse(calls.length === 1
                ? '{"action":"read_file","path":"README.md"}'
                : '{"action":"answer","message":"The README describes the project."}');
        },
    };
    const toolResults = [];
    const handler = createAgentHandler(vscode, {
        async execute(action) {
            toolResults.push(action);
            return {
                ok: true,
                action: "read_file",
                path: "README.md",
                content: "Project overview",
            };
        },
    });
    const output = [];

    await handler(
        { model, prompt: "Summarize README.md" },
        { history: [] },
        { markdown: (text) => output.push(text) },
        { isCancellationRequested: false },
    );

    assert.deepEqual(toolResults, [{ action: "read_file", path: "README.md" }]);
    assert.ok(calls[1].some((message) => message.content.includes("Project overview")));
    assert.ok(output.some((text) => text.includes("Shared README.md")));
    assert.ok(output.some((text) => text.includes("describes the project")));
});

test("plan requests can read but cannot dispatch edits, new files, or commands", async () => {
    const actions = [
        { action: "read_file", path: "README.md" },
        { action: "edit_file", path: "README.md", content: "unauthorized edit" },
        { action: "create_file", path: "new.txt", content: "unauthorized new file" },
        { action: "run_command", command: ["python", "-m", "unittest"] },
        { action: "answer", message: "Plan complete." },
    ];
    const executed = [];
    const output = [];
    const handler = createAgentHandler(vscode, {
        async execute(action) {
            executed.push(action);
            return { ok: true, action: "read_file", path: "README.md", content: "Overview" };
        },
    });
    await handler(
        {
            model: { sendRequest: async () => modelResponse(JSON.stringify(actions.shift())) },
            command: "plan",
            prompt: "Plan a documentation update",
        },
        { history: [] },
        { markdown: (text) => output.push(text) },
        { isCancellationRequested: false },
    );

    assert.deepEqual(executed, [{ action: "read_file", path: "README.md" }]);
    assert.equal(output.filter((text) => text.includes("Plan mode")).length, 3);
    assert.equal(output.at(-1), "Plan complete.");
});

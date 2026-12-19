const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const test = require("node:test");
const { fixture } = require("../vscodeFixture");

test("does not read a file unless the user approves sharing it", async () => {
    const { calls, folder, tools } = fixture(
        { "src/app.py": "print('hello')" },
        ["Cancel"],
    );

    const result = await tools.execute({ action: "read_file", path: "src/app.py" }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /not shared/i);
    assert.equal(calls.filter(([kind]) => kind === "openTextDocument").length, 0);
});

test("shares an approved project file with the selected model", async () => {
    const { calls, folder, tools } = fixture(
        { "src/app.py": "print('hello')" },
        ["Share file"],
    );

    const result = await tools.execute({ action: "read_file", path: "src/app.py" }, folder);

    assert.deepEqual(result, {
        ok: true,
        action: "read_file",
        path: "src/app.py",
        content: "print('hello')",
    });
    assert.equal(calls.filter(([kind]) => kind === "openTextDocument").length, 1);
});

test("rejects paths outside the open workspace", async () => {
    const { calls, folder, tools } = fixture({}, ["Share file"]);

    const result = await tools.execute({ action: "read_file", path: "../outside.txt" }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /relative to the open workspace/i);
    assert.equal(calls.some(([kind]) => kind === "confirm"), false);
});

test("shares file paths only after approval and filters sensitive paths", async () => {
    const { folder, tools } = fixture({
        "src/app.py": "print('hello')",
        ".env": "SECRET=value",
    }, ["Share paths"]);

    const result = await tools.execute({ action: "list_files", pattern: "**/*" }, folder);

    assert.equal(result.ok, true);
    assert.deepEqual(result.paths, ["src/app.py"]);
});

test("does not edit an existing file without approval to share it", async () => {
    const { files, folder, tools, root } = fixture(
        { "src/app.py": "old text" },
        ["Cancel"],
    );

    await tools.execute({ action: "read_file", path: "src/app.py" }, folder);
    const result = await tools.execute({
        action: "edit_file",
        path: "src/app.py",
        content: "new text",
    }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /approve sharing/i);
    assert.equal(files.get(path.join(root, "src/app.py")), "old text");
});

test("applies the exact edit automatically after sharing the file", async () => {
    const { calls, documents, folder, tools, root } = fixture(
        { "src/app.py": "old text" },
        ["Share file"],
    );

    await tools.execute({ action: "read_file", path: "src/app.py" }, folder);
    const result = await tools.execute({
        action: "edit_file",
        path: "src/app.py",
        content: "approved replacement",
    }, folder);

    assert.equal(result.ok, true);
    assert.equal(documents.get(path.join(root, "src/app.py")).getText(), "approved replacement");
    assert.deepEqual(calls.filter(([kind]) => kind === "confirm").map((call) => call[3]), [
        ["Share file", "Cancel"],
    ]);
});

test("creates a new file automatically without prompting", async () => {
    const { calls, files, folder, tools, root } = fixture({ "src/app.py": "existing" });

    const result = await tools.execute({
        action: "create_file",
        path: "src/new.py",
        content: "new file",
    }, folder);

    assert.equal(result.ok, true);
    assert.equal(files.get(path.join(root, "src/new.py")), "new file");
    assert.equal(calls.some(([kind]) => kind === "confirm"), false);
});

test("creates missing parent directories for a new file", async () => {
    const { calls, files, folder, tools, root } = fixture({});
    const result = await tools.execute({
        action: "create_file",
        path: "docs/new/report.md",
        content: "# Summary",
    }, folder);

    assert.equal(result.ok, true);
    assert.ok(calls.some(([kind, target]) =>
        kind === "createDirectory" && target === path.join(root, "docs")));
    assert.equal(files.get(path.join(root, "docs", "new", "report.md")), "# Summary");
});

test("does not overwrite an existing target as a new file", async () => {
    const { files, folder, tools, root } = fixture({ "src/app.py": "existing" });

    const result = await tools.execute({
        action: "create_file",
        path: "src/app.py",
        content: "replacement",
    }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /already exists/i);
    assert.equal(files.get(path.join(root, "src/app.py")), "existing");
});

test("does not overwrite a document changed after it was shared", async () => {
    const { folder, tools, root, documents } = fixture({ "src/app.py": "original" }, ["Share file"]);

    await tools.execute({ action: "read_file", path: "src/app.py" }, folder);
    documents.get(path.join(root, "src/app.py")).setText("user edit");
    const result = await tools.execute({
        action: "edit_file",
        path: "src/app.py",
        content: "model replacement",
    }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /changed after it was shared/i);
    assert.equal(documents.get(path.join(root, "src/app.py")).getText(), "user edit");
});

test("does not automatically change any files in an untrusted workspace", async () => {
    const { documents, files, folder, tools, root } = fixture(
        { "src/app.py": "original" },
        ["Share file"],
        { isTrusted: false },
    );
    await tools.execute({ action: "read_file", path: "src/app.py" }, folder);

    for (const action of [
        { action: "edit_file", path: "src/app.py", content: "updated" },
        { action: "create_file", path: "src/new.py", content: "new" },
    ]) {
        const result = await tools.execute(action, folder);
        assert.equal(result.ok, false);
        assert.match(result.message, /trusted workspace/i);
    }
    assert.equal(documents.get(path.join(root, "src/app.py")).getText(), "original");
    assert.equal(files.has(path.join(root, "src/new.py")), false);
});

test("rejects ambiguous Windows paths before applying automatic changes", {
    skip: process.platform !== "win32",
}, async () => {
    const { calls, folder, tools } = fixture({ "src/app.py": "original" });
    for (const name of ["src/.. /outside.txt", "src/app.py:alternate", "src/.env.", "src/CON.txt"]) {
        const result = await tools.execute({ action: "create_file", path: name, content: "new" }, folder);
        assert.equal(result.ok, false);
        assert.match(result.message, /invalid Windows path/i);
    }
    assert.equal(calls.some(([kind]) => kind === "stat"), false);
});

test("does not automatically change VS Code workspace configuration", async () => {
    const original = '{"version":"2.0.0"}';
    const { documents, files, folder, tools, root } = fixture(
        { ".vscode/tasks.json": original },
        ["Share file"],
    );
    await tools.execute({ action: "read_file", path: ".vscode/tasks.json" }, folder);

    for (const [action, target] of [
        ["edit_file", ".vscode/tasks.json"],
        ["create_file", "project.code-workspace"],
    ]) {
        const result = await tools.execute({ action, path: target, content: "{}" }, folder);
        assert.equal(result.ok, false);
        assert.match(result.message, /workspace configuration/i);
    }
    assert.equal(documents.get(path.join(root, ".vscode/tasks.json")).getText(), original);
    assert.equal(files.has(path.join(root, "project.code-workspace")), false);
});

test("never shares a secret-looking file", async () => {
    const { calls, folder, tools } = fixture({ ".env": "SECRET=value" }, ["Share file"]);

    const result = await tools.execute({ action: "read_file", path: ".env" }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /secrets/i);
    assert.equal(calls.some(([kind]) => kind === "readFile" || kind === "confirm"), false);
});

test("never shares deployment-style credential files", async () => {
    const { calls, folder, tools } = fixture(
        {
            "config/deploy.yaml": "token: abc",
            "settings.json": '{"secret": "x"}',
            "config.yaml": "password: hunter2",
            "tokens.json": '{"token":"y"}',
        },
        ["Share file"],
    );

    for (const filePath of ["config/deploy.yaml", "settings.json", "config.yaml", "tokens.json"]) {
        const result = await tools.execute({ action: "read_file", path: filePath }, folder);
        assert.equal(result.ok, false, filePath);
        assert.match(result.message, /secrets/i, filePath);
    }
    assert.equal(calls.some(([kind]) => kind === "readFile" || kind === "confirm"), false);
});

test("still shares ordinary configuration-like project files", async () => {
    const { folder, tools } = fixture(
        {
            "src/app.json": '{"ok": true}',
            "docs/values.md": "# Values",
        },
        ["Share file", "Share file"],
    );

    for (const filePath of ["src/app.json", "docs/values.md"]) {
        const result = await tools.execute({ action: "read_file", path: filePath }, folder);
        assert.equal(result.ok, true, filePath);
    }
});

test("refuses to apply an edit when the file changes after sharing", async () => {
    const { folder, tools, root, documents } = fixture({ "src/app.py": "original" }, ["Share file"]);

    const shared = await tools.execute({ action: "read_file", path: "src/app.py" }, folder);
    assert.equal(shared.ok, true);
    const doc = documents.get(require("node:path").join(root, "src/app.py"));
    doc.setText("original\nconcurrent change");
    const result = await tools.execute(
        { action: "edit_file", path: "src/app.py", content: "model replacement" },
        folder,
    );

    assert.equal(result.ok, false);
    assert.match(result.message, /changed after it was shared|changed again/i);
    assert.equal(doc.getText(), "original\nconcurrent change");
});

test("refuses symlink targets", async () => {
    const { folder, tools } = fixture(
        { "linked.txt": "outside" },
        ["Share file"],
        { symlinks: ["linked.txt"] },
    );

    const result = await tools.execute({ action: "read_file", path: "linked.txt" }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /symbolic links/i);
});

test("requires explicit approval for exact no-shell commands", async () => {
    const process = new EventEmitter();
    process.stdout = new EventEmitter();
    process.stderr = new EventEmitter();
    let received;
    const spawnProcess = (executable, args, settings) => {
        received = { executable, args, settings };
        setImmediate(() => {
            process.stdout.emit("data", Buffer.from("test output"));
            process.emit("close", 0, null);
        });
        return process;
    };
    const { calls, folder, tools } = fixture({}, ["Run command", "Keep output local"], { spawnProcess });
    const result = await tools.execute({
        action: "run_command",
        command: ["python", "-m", "unittest"],
    }, folder);

    assert.equal(result.ok, true);
    assert.equal(result.outputShared, false);
    assert.equal(result.output, "");
    assert.match(calls.find(([kind]) => kind === "confirm")[2].detail, /python.*unittest/);
    assert.deepEqual(received, {
        executable: "python",
        args: ["-m", "unittest"],
        settings: { cwd: folder.uri.fsPath, shell: false, windowsHide: true },
    });
});

test("shares command output only after separate approval", async () => {
    const process = new EventEmitter();
    process.stdout = new EventEmitter();
    process.stderr = new EventEmitter();
    const spawnProcess = () => {
        setImmediate(() => {
            process.stdout.emit("data", Buffer.from("safe test summary"));
            process.emit("close", 0, null);
        });
        return process;
    };
    const { folder, tools } = fixture({}, ["Run command", "Share output"], { spawnProcess });

    const result = await tools.execute({
        action: "run_command",
        command: ["python", "-m", "unittest"],
    }, folder);

    assert.equal(result.outputShared, true);
    assert.equal(result.output, "safe test summary");
});

test("does not execute shell interpreters even when proposed", async () => {
    let started = false;
    const { folder, tools } = fixture({}, [], {
        spawnProcess() {
            started = true;
        },
    });

    const result = await tools.execute({
        action: "run_command",
        command: ["powershell.exe", "-Command", "Write-Output unsafe"],
    }, folder);

    assert.equal(result.ok, false);
    assert.match(result.message, /does not start shell interpreters/i);
    assert.equal(started, false);
});

test("does not start a command unless the user approves it", async () => {
    let started = false;
    const { folder, tools } = fixture({}, ["Cancel"], {
        spawnProcess() {
            started = true;
        },
    });

    const result = await tools.execute({
        action: "run_command",
        command: ["python", "-m", "unittest"],
    }, folder);

    assert.equal(result.ok, false);
    assert.equal(started, false);
});

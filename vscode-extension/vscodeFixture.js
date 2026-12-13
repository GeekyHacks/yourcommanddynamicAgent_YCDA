const path = require("node:path");
const { createWorkspaceTools } = require("./workspaceTools");

function fixture(initialFiles = {}, confirmations = [], options = {}) {
    const root = path.resolve("ycda-test-workspace");
    const symlinks = new Set((options.symlinks || []).map((name) => path.join(root, name)));
    const files = new Map(
        Object.entries(initialFiles).map(([name, value]) => [
            path.join(root, name),
            value,
        ]),
    );
    const documents = new Map();
    const calls = [];
    const folder = { name: "test", uri: { fsPath: root, scheme: "file" } };
    const uri = (fsPath) => ({ fsPath, scheme: "file", toString: () => fsPath });
    const fs = {
        async stat(target) {
            calls.push(["stat", target.fsPath]);
            if (files.has(target.fsPath)) {
                return {
                    type: symlinks.has(target.fsPath) ? 65 : 1,
                    size: Buffer.byteLength(files.get(target.fsPath)),
                };
            }
            if (target.fsPath === root || [...files.keys()].some((file) => file.startsWith(target.fsPath + path.sep))) {
                return { type: 2, size: 0 };
            }
            const error = new Error("not found");
            error.code = "FileNotFound";
            throw error;
        },
        async readFile(target) {
            calls.push(["readFile", target.fsPath]);
            if (!files.has(target.fsPath)) {
                const error = new Error("not found");
                error.code = "FileNotFound";
                throw error;
            }
            return Buffer.from(files.get(target.fsPath), "utf8");
        },
        async createDirectory(target) {
            calls.push(["createDirectory", target.fsPath]);
            files.set(target.fsPath + path.sep + ".directory-marker", "");
        },
    };
    class WorkspaceEdit {
        constructor() {
            this.operations = [];
        }
        replace(target, range, content) {
            this.operations.push({ kind: "replace", target, content });
        }
        createFile(target, settings) {
            this.operations.push({ kind: "create", target, settings });
        }
        insert(target, position, content) {
            this.operations.push({ kind: "insert", target, content });
        }
    }
    const vscode = {
        Uri: { joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)) },
        RelativePattern: class RelativePattern {
            constructor(base, pattern) {
                this.base = base;
                this.pattern = pattern;
            }
        },
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        WorkspaceEdit,
        Range: class Range {
            constructor(start, end) {
                this.start = start;
                this.end = end;
            }
        },
        Position: class Position {
            constructor(line, character) {
                this.line = line;
                this.character = character;
            }
        },
        workspace: {
            fs,
            isTrusted: options.isTrusted ?? true,
            async openTextDocument(target) {
                calls.push(["openTextDocument", target.fsPath]);
                if (!files.has(target.fsPath)) {
                    const error = new Error("not found");
                    error.code = "FileNotFound";
                    throw error;
                }
                if (!documents.has(target.fsPath)) {
                    let text = files.get(target.fsPath);
                    documents.set(target.fsPath, {
                        uri: target,
                        version: 1,
                        isDirty: false,
                        getText: () => text,
                        positionAt: (offset) => offset,
                        setText(value) {
                            text = value;
                            this.version += 1;
                            this.isDirty = true;
                        },
                    });
                }
                return documents.get(target.fsPath);
            },
            async applyEdit(edit) {
                for (const operation of edit.operations) {
                    if (operation.kind === "create") {
                        if (files.has(operation.target.fsPath)) {
                            return false;
                        }
                        files.set(operation.target.fsPath, "");
                    }
                    if (operation.kind === "replace") {
                        documents.get(operation.target.fsPath).setText(operation.content);
                    }
                    if (operation.kind === "insert") {
                        const document = await this.openTextDocument(operation.target);
                        document.setText(operation.content);
                        files.set(operation.target.fsPath, operation.content);
                    }
                }
                return true;
            },
            async findFiles() {
                calls.push(["findFiles"]);
                return [...files.keys()].map(uri);
            },
        },
        window: {
            async showWarningMessage(message, dialogOptions, ...items) {
                calls.push(["confirm", message, dialogOptions, items]);
                return confirmations.shift();
            },
        },
    };
    const tools = createWorkspaceTools(vscode, {
        spawnProcess: options.spawnProcess,
    });
    return { calls, documents, files, folder, tools, root, vscode };
}

module.exports = { fixture };

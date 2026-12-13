const { spawn } = require("node:child_process");
const path = require("node:path");

const MAX_COMMAND_ARGS = 32;
const MAX_COMMAND_OUTPUT = 16 * 1024;
const COMMAND_TIMEOUT_MS = 120000;
const SHELL_EXECUTABLES = new Set([
    "bash",
    "bash.exe",
    "sh",
    "sh.exe",
    "zsh",
    "zsh.exe",
    "fish",
    "fish.exe",
    "cmd",
    "cmd.exe",
    "command.com",
    "powershell",
    "powershell.exe",
    "pwsh",
    "pwsh.exe",
    "wsl",
    "wsl.exe",
    "wscript",
    "wscript.exe",
    "cscript",
    "cscript.exe",
]);

function escapeForDisplay(value) {
    return value.replace(
        /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,
        (character) => `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`,
    );
}

function executeCommand(spawnProcess, command, cwd) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let outputSize = 0;
        let truncated = false;
        let timedOut = false;
        let settled = false;
        const child = spawnProcess(command[0], command.slice(1), {
            cwd,
            shell: false,
            windowsHide: true,
        });
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, COMMAND_TIMEOUT_MS);
        const append = (chunk) => {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const remaining = MAX_COMMAND_OUTPUT - outputSize;
            if (remaining <= 0) {
                truncated = true;
                return;
            }
            const accepted = buffer.subarray(0, remaining);
            chunks.push(accepted);
            outputSize += accepted.length;
            truncated = truncated || accepted.length < buffer.length;
        };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        child.once("error", (error) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (["ENOENT", "EACCES", "EPERM"].includes(error.code)) {
                resolve({ error: `Could not start the approved command (${error.code}).` });
            } else {
                reject(error);
            }
        });
        child.once("close", (code) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            const output = Buffer.concat(chunks).toString("utf8") + (truncated ? "\n[output truncated]" : "");
            resolve({ exitCode: code, timedOut, output });
        });
    });
}

function createCommandTool(vscode, spawnProcess = spawn) {
    return async function runCommand(action, folder, preauthorized = false, stillAuthorized = () => true) {
        const command = action.command;
        if (
            !Array.isArray(command) ||
            command.length === 0 ||
            command.length > MAX_COMMAND_ARGS ||
            command.some((part) => typeof part !== "string" || part.includes("\0") || part.length > 2048) ||
            !command[0].trim() ||
            JSON.stringify(command).length > 4096
        ) {
            return { ok: false, message: "A command must be a non-empty executable and argument list." };
        }
        const executable = path.basename(command[0]).toLowerCase();
        if (SHELL_EXECUTABLES.has(executable)) {
            return { ok: false, message: "YCDA does not start shell interpreters." };
        }
        if (folder.uri.scheme !== "file") {
            return { ok: false, message: "Commands require a local file-backed workspace." };
        }
        if (!preauthorized) {
            const displayedCommand = JSON.stringify(command.map(escapeForDisplay));
            const approval = await vscode.window.showWarningMessage(
                "Run this exact command in the workspace?",
                {
                    modal: true,
                    detail: `Executable and arguments:\n${displayedCommand}\nWorking directory: ${escapeForDisplay(folder.uri.fsPath)}\nShell: disabled.`,
                },
                "Run command",
                "Cancel",
            );
            if (approval !== "Run command") {
                return { ok: false, message: "The command was not run." };
            }
        } else if (!stillAuthorized()) {
            return {
                ok: false,
                message: "The request was cancelled or authorization ended; the command was not run.",
            };
        }
        const result = await executeCommand(spawnProcess, command, folder.uri.fsPath);
        if (result.error) {
            return { ok: false, message: result.error };
        }
        let output = "";
        let outputShared = false;
        if (preauthorized && result.output && stillAuthorized()) {
            output = result.output;
            outputShared = true;
        } else if (!preauthorized && result.output) {
            const share = await vscode.window.showWarningMessage(
                "Share this command output with the selected model?",
                { modal: true, detail: escapeForDisplay(result.output) },
                "Share output",
                "Keep output local",
            );
            if (share === "Share output") {
                output = result.output;
                outputShared = true;
            }
        }
        return {
            ok: true,
            action: "run_command",
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            output,
            outputShared,
        };
    };
}

module.exports = { createCommandTool };

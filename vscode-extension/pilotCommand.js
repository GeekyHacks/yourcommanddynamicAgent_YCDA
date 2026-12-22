const path = require('node:path');
const { reconcileFailedPilot, runChatPilot } = require('./chatPilot');
const { probeHostPipe } = require('./pilotHost');

const COMMAND = 'ycda.runChatPilot';
const CLEANUP_COMMAND = 'ycda.reconcileFailedPilotCleanup';
const STATE_KEY = 'ycda.chatPilot';
const HISTORY_KEY = 'ycda.chatPilot.history';

function registerPilotCommand(
  context, api, run = runChatPilot, probe = probeHostPipe, reconcile = reconcileFailedPilot,
) {
  const output = api.window.createOutputChannel('YCDA Chat Pilot');
  let activeStage;
  const notify = (method, message) => {
    Promise.resolve().then(() => api.window[method](message)).catch(() => {
      output.appendLine(`notification-failed=${method}; inspect YCDA Chat Pilot and saved evidence.`);
    });
  };
  const command = api.commands.registerCommand(COMMAND, async () => {
    if (activeStage) {
      notify('showWarningMessage', `YCDA pilot is already running; stage=${activeStage}. No duplicate started.`);
      return;
    }
    activeStage = 'checking';
    try {
      const previous = context.globalState.get(STATE_KEY);
      if (previous?.status === 'running') {
        notify('showErrorMessage', 'An unresolved YCDA pilot exists. Inspect its saved evidence before retrying; no automatic replay.');
        return;
      }
      if (process.platform !== 'win32' || api.version !== '1.146.0' || api.env.remoteName) {
        notify('showErrorMessage', 'This pilot is pinned to local Windows VS Code 1.146.0 and AHP 1.1.0.');
        return;
      }
      if (!api.workspace.isTrusted) {
        notify('showErrorMessage', 'YCDA pilot requires workspace trust.');
        return;
      }
      activeStage = 'awaiting-approval';
      const recoveryScope = previous?.status === 'cleanup-failed'
        ? ' Before retrying, YCDA will verify or dispose only the previous owned session, verify shutdown, remove only its unchanged owned workspace, and archive the failed evidence.'
        : '';
      const approved = await api.window.showInformationMessage(
        'Run the no-database chat pilot or probe the Agent Host pipe only?',
        {
          modal: true,
          detail: `${recoveryScope} The full pilot uses the local editor Agent Host, a temporary extension-owned Agent Plugin, and an agent restricted to a harmless echo tool. The pipe-only probe opens and closes the discovered local named pipe; it creates no chat or workspace and sends no credentials. Neither option grants project reads, edits, shell commands, or database access. Provider consent remains independent. No phase batch will run.`,
        },
        'Run no-database pilot',
        'Probe Agent Host pipe only',
      );
      if (approved === 'Probe Agent Host pipe only') {
        activeStage = 'probing-pipe';
        const result = await probe(path.join(process.env.APPDATA, 'Code', 'agent-host', 'local-endpoint', 'entries'));
        output.appendLine(`pipe-probe=${JSON.stringify(result)}`);
        output.show(true);
        if (result.status !== 'connected' || !result.cleanup?.connection) {
          notify('showErrorMessage',
            `YCDA Agent Host pipe probe ${result.status}; stage=${result.failureStage || result.stage}. See YCDA Chat Pilot.`,
          );
        } else {
          notify('showInformationMessage', 'Agent Host named-pipe connection and cleanup verified. No chat or workspace was created.');
        }
        return result;
      }
      if (approved !== 'Run no-database pilot') return;
      if (previous?.status === 'cleanup-failed') {
        activeStage = 'reconciling-cleanup';
        let reconciled;
        try {
          reconciled = await reconcile(previous, {
            registry: path.join(process.env.APPDATA, 'Code', 'agent-host', 'local-endpoint', 'entries'),
            storage: context.globalStorageUri.fsPath,
          });
        } catch {
          output.appendLine('Previous cleanup remains unresolved; saved evidence and workspace were preserved.');
          notify('showErrorMessage', 'Previous YCDA pilot cleanup could not be verified. No new chat was started.');
          return;
        }
        const history = context.globalState.get(HISTORY_KEY, []);
        const entries = Array.isArray(history) ? history : [];
        if (!entries.some(entry => entry?.original?.id === previous.id)) {
          entries.push({ original: previous, reconciled });
        }
        await context.globalState.update(HISTORY_KEY, entries.slice(-20));
        await context.globalState.update(STATE_KEY, reconciled);
        output.appendLine('Previous cleanup reconciled and original evidence archived.');
      }
      activeStage = 'executing';
      const result = await api.window.withProgress(
        { location: api.ProgressLocation.Notification, title: 'YCDA no-database chat pilot', cancellable: true },
        (progress, token) => run({
          registry: path.join(process.env.APPDATA, 'Code', 'agent-host', 'local-endpoint', 'entries'),
          storage: context.globalStorageUri.fsPath,
          token,
          progress: message => {
            activeStage = message;
            progress.report({ message });
            output.appendLine(`stage=${message}`);
          },
          save: async record => { await context.globalState.update(STATE_KEY, record); },
        }),
      );
      output.appendLine(JSON.stringify(result));
      output.show(true);
      if (result.status !== 'awaiting-visibility') {
        notify('showErrorMessage', `YCDA pilot blocked: ${result.status}; stage=${result.failureStage || result.stage}. See YCDA Chat Pilot. No coordinator started.`);
        return result;
      }
      const link = api.Uri.parse(`agent-host-session://ahp-session/${result.id}`);
      activeStage = 'opening-chat';
      await api.commands.executeCommand('vscode.open', link);
      notify('showInformationMessage',
        'DeepSeek V4 Pro and terminal completion verified. Native chat visibility still needs inspection. No coordinator started.',
      );
      return result;
    } catch {
      output.appendLine('Pilot command failed; inspect saved pilot evidence before retrying.');
      notify('showErrorMessage', 'YCDA pilot command failed. No coordinator started; saved evidence remains available.');
    } finally {
      activeStage = undefined;
    }
  });
  const cleanupCommand = api.commands.registerCommand(CLEANUP_COMMAND, async () => {
    if (activeStage) {
      notify('showWarningMessage', `YCDA pilot is already running; stage=${activeStage}. No cleanup started.`);
      return;
    }
    activeStage = 'checking-cleanup';
    try {
      const previous = context.globalState.get(STATE_KEY);
      if (previous?.status !== 'cleanup-failed') {
        notify('showWarningMessage', 'No unresolved YCDA pilot cleanup is available.');
        return;
      }
      if (process.platform !== 'win32' || api.version !== '1.146.0' || api.env.remoteName) {
        notify('showErrorMessage', 'Pilot cleanup recovery is pinned to local Windows VS Code 1.146.0.');
        return;
      }
      activeStage = 'awaiting-cleanup-approval';
      const approved = await api.window.showInformationMessage(
        'Reconcile the failed YCDA pilot cleanup only?',
        {
          modal: true,
          detail: 'YCDA will inspect only the exact saved Agent Host session and its extension-owned workspace. It will verify session absence, connection shutdown, and unchanged workspace cleanup. It will not start another chat, read or edit project files, run tests, or access a database.',
        },
        'Reconcile failed pilot cleanup only',
      );
      if (approved !== 'Reconcile failed pilot cleanup only') return;

      activeStage = 'reconciling-cleanup';
      const reconciled = await reconcile(previous, {
        registry: path.join(process.env.APPDATA, 'Code', 'agent-host', 'local-endpoint', 'entries'),
        storage: context.globalStorageUri.fsPath,
      });
      if (reconciled?.id !== previous.id || reconciled?.session !== previous.session
          || reconciled.status !== 'blocked' || reconciled.cleanupRecovery?.sessionAbsent !== true
          || reconciled.cleanupRecovery?.connection !== true
          || reconciled.cleanupRecovery?.workspace !== true || reconciled.cleanup?.workspace !== true) {
        throw new Error('Cleanup recovery evidence was incomplete.');
      }

      const history = context.globalState.get(HISTORY_KEY, []);
      const entries = Array.isArray(history) ? history : [];
      if (!entries.some(entry => entry?.original?.id === previous.id)) {
        entries.push({ original: previous, reconciled });
      }
      await context.globalState.update(HISTORY_KEY, entries.slice(-20));
      await context.globalState.update(STATE_KEY, reconciled);
      output.appendLine(`cleanup-recovery=${JSON.stringify({
        id: reconciled.id,
        sessionAbsent: reconciled.cleanupRecovery.sessionAbsent,
        connection: reconciled.cleanupRecovery.connection,
        workspace: reconciled.cleanupRecovery.workspace,
      })}`);
      output.show(true);
      notify('showInformationMessage', 'Failed pilot cleanup verified. No new chat was started.');
      return reconciled;
    } catch {
      output.appendLine('Cleanup recovery remains unresolved; saved evidence and workspace were preserved.');
      output.show(true);
      notify('showErrorMessage', 'Failed pilot cleanup could not be verified. No new chat was started.');
    } finally {
      activeStage = undefined;
    }
  });
  context.subscriptions.push(output, command, cleanupCommand);
}

module.exports = { COMMAND, CLEANUP_COMMAND, STATE_KEY, HISTORY_KEY, registerPilotCommand };

'use strict';

// Runs a YCDA job outside the chat participant: the Operator Console calls
// `run(spec)` to start a phased job. It reuses the existing job runner, job
// store, workspace tools, and request deadline so behavior and safety gates
// stay identical to the chat `/run-job` path. The initial job record is
// persisted before the phases start, so `run` returns quickly with the job id
// and the console can watch progress through the shared job-events feed.

const { createJobRunner, initialJob } = require('./jobRunner');
const { createJobStore } = require('./jobStore');
const { createWorkspaceTools } = require('./workspaceTools');
const { runWithRequestDeadline } = require('./requestDeadline');

function workspaceFolder(vscode) {
  const activeUri = vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri;
  return (
    (activeUri && vscode.workspace.getWorkspaceFolder(activeUri)) ||
    (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]) ||
    null
  );
}

function createOperatorJobRunner(vscode, options = {}) {
  const selectModels =
    options.selectModels || (() => vscode.lm.selectChatModels({ vendor: 'copilot' }));
  const runJob = createJobRunner(vscode, { jobEvents: options.jobEvents });
  const log = options.log || (() => {});

  async function run(spec) {
    const folder = workspaceFolder(vscode);
    if (!folder || !folder.uri || !folder.uri.fsPath || folder.uri.scheme !== 'file') {
      return { ok: false, error: 'Open a local folder to run a YCDA job.' };
    }

    const requestTools = createWorkspaceTools(vscode);
    const models = await selectModels();
    const model = models && models[0];
    if (!model) {
      return { ok: false, error: 'Select a model in Copilot Chat to run a YCDA job.' };
    }
    log(`operator-job: model "${model.name || model.id || 'unknown'}" selected`);

    const source = new vscode.CancellationTokenSource();
    const token = source.token;
    const root = folder.uri.fsPath;
    const store = createJobStore(root, {
      onWrite: () => options.jobEvents?.emitChange(root),
    });

    // Persist the job first, marked as waiting for the request authorization, so
    // the console shows a live "waiting for approval" state while the consent
    // dialog is open. That consent is the only approval point for a console job.
    const job = initialJob(spec);
    job.awaiting = { kind: 'request-authorization', at: new Date().toISOString() };
    await store.save(job);
    const jobId = job.id;

    let approval;
    try {
      approval = await requestTools.authorizeRequest(folder, model, token, false);
    } catch {
      approval = { ok: false, message: 'Authorization failed; no work was started.' };
    }

    if (!approval.ok) {
      log('operator-job: authorization denied');
      try {
        const denied = await store.load(jobId);
        denied.status = 'blocked';
        denied.awaiting = null;
        denied.blocked = {
          decision: 'The request was not authorized, so no work was started.',
          at: new Date().toISOString(),
        };
        await store.save(denied);
      } catch {
        // Leave the record as-is when it cannot be read back safely.
      }
      source.dispose();
      return { ok: false, error: approval.message };
    }

    try {
      const ready = await store.load(jobId);
      ready.awaiting = null;
      await store.save(ready);
    } catch {
      // The runner below still starts from the persisted record.
    }

    const activity = [];
    const response = { markdown: (text) => activity.push(text) };
    const markUnexpectedStop = async () => {
      try {
        const current = await store.load(jobId);
        if (current.status === 'running') {
          current.status = 'blocked';
          current.blocked = {
            decision:
              'The job stopped unexpectedly before finishing. A developer should review it before retrying.',
            at: new Date().toISOString(),
          };
          await store.save(current);
        }
      } catch {
        // Leave the record as-is when it cannot be read back safely.
      }
    };

    log(`operator-job: starting phases for ${jobId}`);
    runWithRequestDeadline(token, response, undefined, (deadline) =>
      runJob(
        {
          model,
          prompt: JSON.stringify({ role: spec.role, skills: spec.skills, goal: spec.goal, jobId }),
        },
        {},
        response,
        deadline.token,
        requestTools,
        folder,
        activity,
        deadline,
      ),
    )
      .catch((error) => {
        // Raw provider details never reach the console; log them for a developer.
        log(`operator-job: ${jobId} failed`);
        console.error('[ycda] operator job failed', error);
        return markUnexpectedStop();
      })
      .finally(() => {
        log(`operator-job: ${jobId} phases finished`);
        if (activity.length) {
          log(`operator-job: ${jobId} output: ${activity.join(' | ')}`);
        }
        requestTools.endAnalysis();
        source.dispose();
      });

    return { ok: true, id: jobId };
  }

  return { run };
}

module.exports = { createOperatorJobRunner, workspaceFolder };

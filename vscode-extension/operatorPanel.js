'use strict';

// The YCDA Operator Console: a webview sidebar that lists persisted jobs,
// renders a plain-language detail view, and starts jobs from curated presets.
// Starting a job is the only action it can take; it never edits files or
// approves commands directly (those stay in the chat participant / developer
// path). All data flows through the strict uiBridge protocol; the webview runs
// sandboxed with scripts enabled and no Node access.

const { createPanelState } = require('./panelState');
const { compose, parsePanelMessage } = require('./uiBridge');
const { createJobStore } = require('./jobStore');
const { panelHtml } = require('./operatorPanelHtml');
const { buildJobSpec } = require('./presets');

const PHASE_ORDER = ['plan', 'test', 'implement', 'review', 'verify', 'done'];

const PHASE_LABELS = {
  plan: 'Planning',
  test: 'Testing',
  implement: 'Implementing',
  review: 'Reviewing',
  verify: 'Verifying',
  done: 'Done',
};

const ONBOARDING_TEXT = [
  'Pick a preset and describe what you want done.',
  'Jobs run in five steps: Plan, Test, Implement, Review, Verify.',
  'A job may pause to ask for approval on commands. Approvals are never automatic.',
  'If a job stops, it shows exactly what decision it needs. Copy the details for a developer.',
];

function truncate(value, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function friendlyStatus(job) {
  if (job.awaiting) return 'Waiting for approval';
  if (job.status === 'complete') return 'Done';
  if (job.status === 'blocked') return 'Waiting for a decision';
  if (job.status === 'running') return 'In progress';
  return job.status;
}

function friendlyPhase(phase) {
  return PHASE_LABELS[phase] || phase;
}

function progressStep(phase) {
  const index = PHASE_ORDER.indexOf(phase);
  return index < 0 ? 0 : index;
}

function mapJobToViewModel(job) {
  const last = job.checkpoints.length ? job.checkpoints[job.checkpoints.length - 1] : null;
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    friendlyStatus: friendlyStatus(job),
    friendlyPhase: friendlyPhase(job.phase),
    progressStep: progressStep(job.phase),
    goal: truncate(job.goal, 140),
    role: job.role,
    blockedDecision: job.blocked ? truncate(job.blocked.decision, 240) : null,
    blockedAt: job.blocked ? job.blocked.at : null,
    awaiting: job.awaiting ? { kind: job.awaiting.kind, at: job.awaiting.at } : null,
    lastCheckpoint: last ? { phase: last.phase, summary: truncate(last.summary, 160) } : null,
    checkpointCount: job.checkpoints.length,
    updatedAt: job.updatedAt,
  };
}

function friendlyLoadError(error) {
  const text = error && error.message ? error.message : String(error);
  if (/Corrupt job record|Invalid job record/.test(text)) {
    return 'A job record could not be read and was skipped so no unsafe data is shown.';
  }
  return 'The job list could not be loaded right now.';
}

function createOperatorViewProvider(vscode, options = {}) {
  const getTargetRoot =
    options.getTargetRoot ||
    (() => {
      const folder =
        (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]) || null;
      return folder && folder.uri ? folder.uri.fsPath : null;
    });
  const storeFactory = options.storeFactory || ((root) => createJobStore(root));
  const pollIntervalMs = options.pollIntervalMs || 1500;
  const presets = options.presets || [];
  const runJob = options.runJob || null;
  const buildSpec = options.buildSpec || buildJobSpec;
  const log = options.log || (() => {});
  const writeClipboard = options.writeClipboard || ((text) => vscode.env.clipboard.writeText(text));
  const isOnboarded =
    options.isOnboarded ||
    (() =>
      Promise.resolve(
        Boolean(
          vscode?.workspace?.getConfiguration?.('ycdaOperator')?.get?.('onboardingSeen', false),
        ),
      ));
  const markOnboarded =
    options.markOnboarded ||
    (() =>
      vscode?.workspace
        ?.getConfiguration?.('ycdaOperator')
        ?.update?.('onboardingSeen', true, vscode?.ConfigurationTarget?.Global));

  let current = null;

  function ensureCurrent() {
    const root = getTargetRoot();
    if (!root) {
      return null;
    }
    if (!current || current.root !== root) {
      if (current) {
        if (current.unsubscribe) current.unsubscribe();
        current.state.stop();
      }
      const store = storeFactory(root);
      const state = createPanelState({ load: () => store.list(), intervalMs: pollIntervalMs });
      const unsubscribe = options.jobEvents
        ? options.jobEvents.onChange((changedRoot) => {
            if (changedRoot === root) state.refresh();
          })
        : null;
      current = { root, store, state, unsubscribe };
    }
    return current;
  }

  function sendJobs(webview, jobs, notice) {
    webview.postMessage(
      compose('jobsUpdated', {
        jobs: jobs.map(mapJobToViewModel),
        notice: jobs.length === 0 ? notice : null,
      }),
    );
  }

  async function handleListJobs(webview) {
    log('operator-console: listJobs received');
    const active = ensureCurrent();
    if (!active) {
      webview.postMessage(
        compose('jobsUpdated', { jobs: [], notice: 'Open a local folder to see YCDA jobs.' }),
      );
      return;
    }
    try {
      sendJobs(webview, await active.store.list(), 'No jobs yet. Start a job to see it here.');
    } catch (error) {
      webview.postMessage(compose('error', { message: friendlyLoadError(error) }));
    }
  }

  async function handleGetJob(webview, id) {
    const active = ensureCurrent();
    if (!active) {
      webview.postMessage(compose('error', { message: 'Open a local folder to see YCDA jobs.' }));
      return;
    }
    try {
      webview.postMessage(compose('jobDetail', mapJobToViewModel(await active.store.load(id))));
    } catch (error) {
      webview.postMessage(compose('error', { message: friendlyLoadError(error) }));
    }
  }

  async function handleListPresets(webview) {
    log(`operator-console: listPresets -> ${presets.length} presets`);
    webview.postMessage(compose('presets', { presets }));
  }

  async function handleStartJob(webview, presetId, goal) {
    if (!runJob) {
      webview.postMessage(compose('error', { message: 'Starting jobs is not available here.' }));
      return;
    }
    const spec = buildSpec(presetId, goal);
    if (!spec || spec.error) {
      webview.postMessage(compose('error', { message: spec ? spec.error : 'Unknown preset.' }));
      return;
    }
    const result = await runJob(spec.spec);
    if (!result || !result.ok) {
      webview.postMessage(
        compose('error', { message: (result && result.error) || 'The job could not be started.' }),
      );
      return;
    }
    webview.postMessage(compose('jobStarted', { id: result.id }));
    await handleListJobs(webview);
  }

  async function handleCopyJobDetails(webview, id) {
    const active = ensureCurrent();
    if (!active) {
      webview.postMessage(compose('error', { message: 'Open a local folder to see YCDA jobs.' }));
      return;
    }
    try {
      const view = mapJobToViewModel(await active.store.load(id));
      const lines = [
        `YCDA job: ${view.id}`,
        `Goal: ${view.goal}`,
        `Status: ${view.friendlyStatus}`,
        view.blockedDecision ? `Needs: ${view.blockedDecision}` : null,
      ].filter(Boolean);
      await writeClipboard(lines.join('\n'));
      webview.postMessage(compose('notice', { message: 'Job details copied to your clipboard.' }));
    } catch (error) {
      webview.postMessage(compose('error', { message: friendlyLoadError(error) }));
    }
  }

  async function onMessage(webview, raw) {
    let message;
    try {
      message = parsePanelMessage(raw);
    } catch (error) {
      log(`operator-console: rejected message: ${error.message}`);
      webview.postMessage(compose('error', { message: error.message }));
      return;
    }
    if (message.type === 'listJobs') {
      await handleListJobs(webview);
    } else if (message.type === 'getJob') {
      await handleGetJob(webview, message.payload.id);
    } else if (message.type === 'listPresets') {
      await handleListPresets(webview);
    } else if (message.type === 'startJob') {
      await handleStartJob(webview, message.payload.preset, message.payload.goal);
    } else if (message.type === 'copyJobDetails') {
      await handleCopyJobDetails(webview, message.payload.id);
    } else if (message.type === 'dismissOnboarding') {
      try {
        await markOnboarded();
      } catch {
        // Never block the console on a missing configuration write.
      }
    }
  }

  return {
    async resolveWebviewView(webviewView) {
      log(`operator-console: resolving view with ${presets.length} presets`);
      webviewView.webview.options = { enableScripts: true };
      // Register the message handler before the HTML loads so the webview's
      // initial `listJobs` / `listPresets` requests are never dropped.
      webviewView.webview.onDidReceiveMessage((raw) => onMessage(webviewView.webview, raw));
      webviewView.webview.html = panelHtml();
      const active = ensureCurrent();
      if (!active) {
        webviewView.webview.postMessage(
          compose('jobsUpdated', { jobs: [], notice: 'Open a local folder to see YCDA jobs.' }),
        );
      } else {
        active.state.onUpdate(({ ok, jobs, error }) => {
          if (!ok) {
            webviewView.webview.postMessage(
              compose('error', { message: friendlyLoadError(error) }),
            );
            return;
          }
          sendJobs(webviewView.webview, jobs, 'No jobs yet. Start a job to see it here.');
        });
        await active.state.start();
      }
      webviewView.onDidDispose(() => {
        if (current) {
          if (current.unsubscribe) current.unsubscribe();
          current.state.stop();
          current = null;
        }
      });
      try {
        const seen = await isOnboarded();
        if (!seen) {
          webviewView.webview.postMessage(compose('onboarding', { text: ONBOARDING_TEXT }));
        }
      } catch {
        // Never block the console on a missing onboarding flag.
      }
    },
  };
}

module.exports = {
  PHASE_ORDER,
  PHASE_LABELS,
  ONBOARDING_TEXT,
  mapJobToViewModel,
  friendlyLoadError,
  createOperatorViewProvider,
};

const { performance } = require('node:perf_hooks');

const MODEL_ATTEMPT_TIMEOUT_MS = 90_000;
const ANALYSIS_TIMEOUT_MS = 600_000;

class RequestStopped extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

// Adapt an AbortSignal to VS Code's structural CancellationToken contract.
function createDeadline(parentToken, timeoutMs, kind) {
  const controller = new AbortController();
  const { signal } = controller;
  const expiresAt = performance.now() + timeoutMs;
  const stop = (reason) => {
    if (!signal.aborted) controller.abort(new RequestStopped(reason));
  };
  const timer = setTimeout(() => stop(kind), timeoutMs);
  const subscription = parentToken?.onCancellationRequested?.(() => stop('cancelled'));
  const token = {
    get isCancellationRequested() {
      return signal.aborted || parentToken?.isCancellationRequested === true;
    },
    onCancellationRequested(listener, thisArgs, disposables) {
      let disposed = false;
      const notify = () => {
        if (!disposed) listener.call(thisArgs);
      };
      if (signal.aborted) queueMicrotask(notify);
      else signal.addEventListener('abort', notify, { once: true });
      const disposable = {
        dispose() {
          disposed = true;
          signal.removeEventListener('abort', notify);
        },
      };
      disposables?.push(disposable);
      return disposable;
    },
  };

  function check() {
    if (parentToken?.isCancellationRequested) stop('cancelled');
    if (performance.now() >= expiresAt) stop(kind);
    if (signal.aborted) throw signal.reason;
  }

  async function wait(operation) {
    check();
    let onStop;
    const stopped = new Promise((_resolve, reject) => {
      onStop = () => reject(signal.reason);
      signal.addEventListener('abort', onStop, { once: true });
    });
    const work = Promise.resolve().then(async () => {
      check();
      const result = await operation();
      // Do not throw for a cancellation that arrives while the operation finishes;
      // the caller still observes it through the deadline token and can report it.
      return result;
    });
    try {
      // Both promises remain observed; late provider completion cannot become an action.
      return await Promise.race([work, stopped]);
    } finally {
      signal.removeEventListener('abort', onStop);
    }
  }

  return {
    token,
    check,
    wait,
    dispose() {
      clearTimeout(timer);
      subscription?.dispose();
    },
  };
}

async function runWithAnalysisDeadline(token, response, trace, run) {
  return runWithRequestDeadline(token, response, trace, run, { analysis: true });
}

// Bound every request (not only /analyze) so a stalled provider cannot hang a turn.
// Analysis keeps its overall 10-minute budget; other requests rely on the per-attempt
// model timeout enforced inside modelResponseRunner.
async function runWithRequestDeadline(token, response, trace, run, options = {}) {
  // Only /analyze has an overall deadline; ordinary requests rely on the
  // per-attempt model timeout in modelResponseRunner.
  const analysis = options.analysis === true;
  const deadline = createDeadline(
    token,
    // Node clamps timers above ~24.8 days; use a finite bound for non-analysis requests.
    analysis ? ANALYSIS_TIMEOUT_MS : 2_147_483_647,
    analysis ? 'analysis-timeout' : 'request-timeout',
  );
  deadline.turn = 0;
  deadline.attempt = 0;
  deadline.reportCreated = false;
  deadline.reportWritePending = false;
  try {
    await run(deadline);
  } catch (error) {
    if (!(error instanceof RequestStopped)) throw error;
    const reportStatus = deadline.reportWritePending
      ? 'write-pending'
      : deadline.reportCreated
        ? 'created'
        : 'not-created';
    trace?.stop(
      deadline.turn,
      deadline.attempt,
      error.kind,
      error.kind === 'cancelled' ? 'cancelled' : 'timeout',
      reportStatus,
    );
    if (error.kind !== 'cancelled') {
      const limit =
        error.kind === 'analysis-timeout'
          ? 'the 10-minute analysis deadline'
          : error.kind === 'request-timeout'
            ? 'the request deadline'
            : 'the three-attempt model limit (90 seconds per attempt)';
      const report = deadline.reportWritePending
        ? 'A report write was pending and may still complete in VS Code; inspect the report before retrying.'
        : deadline.reportCreated
          ? 'The report was created or updated, but analysis did not finish; review it before retrying.'
          : 'No report was created or updated by this run.';
      response.markdown(`YCDA stopped at ${limit}; analysis is incomplete. ${report}`);
    }
  } finally {
    deadline.dispose();
  }
}

module.exports = {
  createDeadline,
  RequestStopped,
  runWithAnalysisDeadline,
  runWithRequestDeadline,
  MODEL_ATTEMPT_TIMEOUT_MS,
};

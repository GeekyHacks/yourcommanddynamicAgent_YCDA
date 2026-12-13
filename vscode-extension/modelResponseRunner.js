const { performance } = require('node:perf_hooks');
const { createDeadline, RequestStopped, MODEL_ATTEMPT_TIMEOUT_MS } = require('./requestDeadline');

const MAX_MODEL_OUTPUT = 64 * 1024;
const MAX_CONNECTION_ATTEMPTS = 3;
const MAX_ERROR_CAUSE_DEPTH = 8;
const CONNECTION_ERROR_CODES = [
  'ERR_HTTP2_PROTOCOL_ERROR',
  'ERR_HTTP2_PING_FAILED',
  'ERR_CONNECTION_RESET',
];
const CONNECTION_ERROR_PATTERN =
  /(?:^|[^A-Z0-9_])(?:net::)?(?:ERR_HTTP2_PROTOCOL_ERROR|ERR_HTTP2_PING_FAILED|ERR_CONNECTION_RESET)(?=$|[^A-Z0-9_])/i;

function classifyModelError(error) {
  const seen = new Set();
  let current = error;
  for (let depth = 0; depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) break;
    seen.add(current);
    const code = typeof current.code === 'string' ? current.code.toUpperCase() : '';
    const name = typeof current.name === 'string' ? current.name : '';
    const message = typeof current.message === 'string' ? current.message : '';
    if (name === 'AbortError' || code === 'ABORT_ERR' || /\boperation was aborted\b/i.test(message)) return 'aborted';
    if (
      CONNECTION_ERROR_CODES.includes(code) ||
      CONNECTION_ERROR_PATTERN.test(message)
    ) return 'connection';
    current = current.cause;
  }
  return undefined;
}

function knownConnectionCode(error) {
  const seen = new Set();
  let current = error;
  for (let depth = 0; depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) break;
    seen.add(current);
    const code = typeof current.code === 'string' ? current.code.toUpperCase() : '';
    const message = typeof current.message === 'string' ? current.message : '';
    const knownCode = CONNECTION_ERROR_CODES.find(
      (candidate) => code === candidate || message.toUpperCase().includes(candidate),
    );
    if (knownCode) return knownCode;
    current = current.cause;
  }
  return 'unknown_connection';
}

async function readModelResponse(model, messages, token, activity, trace, turn, deadline) {
  try {
    return await readWithRetries(model, messages, token, activity, trace, turn, deadline);
  } catch (error) {
    if (error instanceof RequestStopped && error.kind === 'cancelled') {
      trace?.modelFailure(turn, deadline?.attempt || 1, 'cancellation', 'none', false);
      return { cancelled: true };
    }
    throw error;
  }
}

async function readWithRetries(model, messages, token, activity, trace, turn, deadline) {
  for (let attempt = 1; attempt <= MAX_CONNECTION_ATTEMPTS; attempt += 1) {
    deadline?.check();
    if (token.isCancellationRequested) return { cancelled: true };
    if (deadline) {
      deadline.turn = turn;
      deadline.attempt = attempt;
    }
    const startedAt = performance.now();
    const attemptDeadline = deadline
      ? createDeadline(token, MODEL_ATTEMPT_TIMEOUT_MS, 'model-timeout') : undefined;
    const attemptToken = attemptDeadline?.token || token;
    let phase = 'send';
    try {
      const read = async () => {
        const result = await model.sendRequest(messages, {}, attemptToken);
        attemptDeadline?.check();
        phase = 'stream';
        let text = '';
        let truncated = false;
        for await (const fragment of result.text) {
          attemptDeadline?.check();
          if (token.isCancellationRequested) throw new RequestStopped('cancelled');
          const remaining = MAX_MODEL_OUTPUT - text.length;
          if (fragment.length > remaining) truncated = true;
          if (remaining > 0) text += fragment.slice(0, remaining);
        }
        return truncated ? { text, truncated: true } : { text };
      };
      const response = await (attemptDeadline ? attemptDeadline.wait(read) : read());
      deadline?.check();
      trace?.modelRequest(turn, attempt, Math.round(performance.now() - startedAt), 'success');
      return response;
    } catch (error) {
      deadline?.check();
      if (token.isCancellationRequested || (error instanceof RequestStopped && error.kind === 'cancelled')) {
        trace?.modelFailure(turn, attempt, 'cancellation', 'none', false);
        return { cancelled: true };
      }
      if (error instanceof RequestStopped && error.kind === 'model-timeout') {
        const retry = attempt < MAX_CONNECTION_ATTEMPTS;
        trace?.modelFailure(turn, attempt, 'timeout', 'MODEL_ATTEMPT_TIMEOUT', retry);
        trace?.modelRequest(turn, attempt, Math.round(performance.now() - startedAt), 'timeout');
        if (!retry) return { timeoutFailure: true };
        activity.push(`YCDA: Model attempt exceeded 90 seconds; retrying model request (${attempt + 1} of ${MAX_CONNECTION_ATTEMPTS}).`);
        continue;
      }
      const errorKind = classifyModelError(error);
      if (errorKind === 'aborted') {
        trace?.modelFailure(turn, attempt, 'aborted', 'none', false);
        return { interrupted: true };
      }
      if (errorKind !== 'connection') {
        trace?.modelFailure(turn, attempt, 'unexpected', 'none', false);
        throw error;
      }
      recordConnectionFailure(trace, turn, attempt, startedAt, phase, error, activity);
      if (attempt === MAX_CONNECTION_ATTEMPTS) return { connectionFailure: true };
    } finally {
      attemptDeadline?.dispose();
    }
  }
}

function recordConnectionFailure(trace, turn, attempt, startedAt, phase, error, activity) {
  const retry = attempt < MAX_CONNECTION_ATTEMPTS;
  trace?.modelFailure(turn, attempt, phase, knownConnectionCode(error), retry);
  if (!retry) return;
  const duration = Math.round(performance.now() - startedAt);
  activity.push(`YCDA: Model connection failed; retrying model request (${attempt + 1} of ${MAX_CONNECTION_ATTEMPTS}).`);
  trace?.modelRequest(turn, attempt + 1, duration, 'retry');
}

module.exports = { classifyModelError, readModelResponse, MAX_CONNECTION_ATTEMPTS };

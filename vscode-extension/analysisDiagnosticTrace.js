const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { REJECTION_MESSAGES } = require('./actionResponse');

function safeModelId(model) {
  const candidate = typeof model?.id === 'string' ? model.id : '';
  const safe = candidate.replace(/[^A-Za-z0-9._/-]/g, '-').slice(0, 64);
  return safe && !safe.startsWith('/') && !safe.includes('..') ? safe : 'selected';
}

function safeGlob(pattern) {
  if (
    typeof pattern !== 'string' ||
    pattern.startsWith('/') ||
    pattern.includes('\\') ||
    pattern.includes('..')
  ) {
    return 'restricted';
  }
  return pattern.replace(/[\r\n\x00]/g, ' ').slice(0, 120);
}

function createAnalysisDiagnosticTrace(outputChannel, extensionVersion) {
  const runId = crypto.randomUUID().slice(0, 8);
  let startMs;
  let modelId = 'selected';
  let actionCount = 0;
  let successCount = 0;
  let failureCount = 0;

  function elapsed() {
    return startMs === undefined ? 0 : Math.max(0, Math.round(performance.now() - startMs));
  }

  function append(fields) {
    if (!outputChannel) return;
    outputChannel.appendLine(
      `YCDA analysis trace ${Object.entries(fields)
        .map(([key, value]) => `${key}=${String(value).replace(/[\r\n]/g, ' ')}`)
        .join(' ')}`,
    );
  }

  function start(model, prompt) {
    startMs = performance.now();
    modelId = safeModelId(model);
    append({
      run: runId,
      event: 'start',
      extensionVersion: String(extensionVersion || 'unknown'),
      model: modelId,
      turn: 1,
      attempt: 1,
      elapsed: elapsed(),
      inputUtf8Bytes: Buffer.byteLength(typeof prompt === 'string' ? prompt : '', 'utf8'),
    });
  }

  function modelRequest(turn, attempt, durationMs, phase) {
    append({
      run: runId,
      event: 'modelRequest',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      duration: durationMs,
      phase,
    });
  }

  function modelFailure(turn, attempt, kind, code, retry) {
    append({
      run: runId,
      event: 'modelFailure',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      kind,
      code: code || 'none',
      retry: retry ? 'true' : 'false',
    });
  }

  function parseFailure(turn, attempt, reason, retainedChars, truncated) {
    append({
      run: runId,
      event: 'parseFailure',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      prematureAnswer: 'false',
      reason: Object.hasOwn(REJECTION_MESSAGES, reason) ? reason : 'invalid-response',
      retainedChars: Number.isInteger(retainedChars) && retainedChars >= 0 ? retainedChars : 0,
      truncated: truncated === true ? 'true' : 'false',
    });
  }

  function prematureAnswer(turn, attempt) {
    append({
      run: runId,
      event: 'prematureAnswer',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      parseFailure: 'false',
    });
  }

  function action(turn, attempt, actionName, result, pattern) {
    actionCount += 1;
    if (result?.ok) successCount += 1;
    else failureCount += 1;
    append({
      run: runId,
      event: 'action',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      action: actionName,
      ...(actionName === 'list_files' ? { glob: safeGlob(pattern) } : {}),
      success: result?.ok ? 'true' : 'false',
      count: actionCount,
      successCount,
      failureCount,
    });
  }

  function evidence(status) {
    append({
      run: runId,
      event: 'evidence',
      model: modelId,
      elapsed: elapsed(),
      readCount: status?.readCount || 0,
      searchCount: status?.searchCount || 0,
      listedCount: status?.listedCount || 0,
      outstanding: (status?.outstanding || []).length,
    });
  }

  function stop(turn, attempt, stage, status, reportStatus) {
    append({
      run: runId,
      event: 'stop',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      stage,
      status,
      reportStatus,
      actionCount,
      successCount,
      failureCount,
    });
  }

  function approval(result) {
    append({
      run: runId,
      event: 'approval',
      model: modelId,
      elapsed: elapsed(),
      status: result ? 'approved' : 'cancelled',
    });
  }

  function unexpected(turn, attempt) {
    append({
      run: runId,
      event: 'unexpectedError',
      model: modelId,
      turn,
      attempt,
      elapsed: elapsed(),
      stage: 'run',
      status: 'failed',
    });
  }

  return {
    start,
    modelRequest,
    modelFailure,
    parseFailure,
    prematureAnswer,
    action,
    evidence,
    stop,
    approval,
    unexpected,
  };
}

module.exports = { createAnalysisDiagnosticTrace, safeModelId };

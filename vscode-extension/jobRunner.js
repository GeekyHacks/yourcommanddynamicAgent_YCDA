'use strict';

// Phased autonomous-job orchestration: plan -> test -> implement -> review ->
// verify. The runner drives the existing model loop (`readModelResponse`) and
// workspace tools (`requestTools.execute`) with a strict per-phase model budget
// of 8 turns and a checkpoint persisted at every phase boundary. Blocked is a
// terminal state: YCDA stops and persists the exact missing decision or
// approval and never re-plans to bypass an unspecified business rule.

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inspectAction, REJECTION_MESSAGES } = require('./actionResponse');
const { readModelResponse } = require('./modelResponseRunner');
const { composeTaskPrompt } = require('./promptComposer');
const { discoverRegistry } = require('./agentRegistry');
const { createJobStore, PHASES } = require('./jobStore');

const PHASE_BUDGET = 8;
const MAX_CONSECUTIVE_INVALID = 3;

const PHASE_INSTRUCTIONS = {
  plan: 'Phase plan: research the project (list and read files only) and record a concrete plan for the goal. This phase is read-only.',
  test: 'Phase test: write one meaningful failing test for the next planned slice, following repository test conventions.',
  implement: 'Phase implement: make the smallest change that makes the failing test pass.',
  review: 'Phase review: self-review the implemented changes and run the security-review skill; fix CRITICAL findings first.',
  verify: 'Phase verify: run focused checks, then the full test suites where authorized; report actual results and verification gaps.',
};

// The CLI submits a JSON job specification as the chat prompt for /run-job.
// One job has exactly one role, selected at creation (resolved decision 1).
function parseJobSpec(prompt) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text.startsWith('{')) {
    return {
      error: 'run-job requires a JSON job specification: {"role":"...","skills":["..."],"goal":"..."}.',
    };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: 'The run-job job specification is not valid JSON.' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'The run-job job specification must be a JSON object.' };
  }
  if (typeof value.role !== 'string' || !value.role.trim()) {
    return { error: 'The run-job job specification requires a non-empty "role" string.' };
  }
  const skills = value.skills === undefined ? [] : value.skills;
  if (!Array.isArray(skills) || skills.some((skill) => typeof skill !== 'string')) {
    return { error: 'The run-job job specification requires "skills" to be an array of strings.' };
  }
  if (typeof value.goal !== 'string' || !value.goal.trim()) {
    return { error: 'The run-job job specification requires a non-empty "goal" string.' };
  }
  if (value.jobId !== undefined && (typeof value.jobId !== 'string' || !value.jobId.trim())) {
    return { error: 'The run-job "jobId" must be a non-empty string when supplied.' };
  }
  if (value.decision !== undefined && (typeof value.decision !== 'string' || !value.decision.trim())) {
    return { error: 'The run-job "decision" must be a non-empty string when supplied.' };
  }
  return {
    spec: {
      role: value.role.trim(),
      skills: [...new Set(skills.map((skill) => skill.trim()).filter(Boolean))],
      goal: value.goal.trim(),
      jobId: value.jobId,
      decision: typeof value.decision === 'string' ? value.decision.trim() : undefined,
    },
  };
}

function initialJob(spec) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    status: 'running',
    role: spec.role,
    skills: spec.skills,
    goal: spec.goal,
    phase: 'plan',
    turns: 0,
    checkpoints: [],
    blocked: null,
  };
}

function blockedMessage(job) {
  const decision = job.blocked?.decision || 'Unspecified missing decision or approval.';
  return [
    `YCDA job ${job.id} is blocked.`,
    `Missing decision or approval: ${decision}`,
    'No further work was attempted. Resume the job with an explicit decision to continue.',
  ].join('\n');
}

function terminalMessage(job, status) {
  const phase = job.phase || 'unknown';
  const notes = {
    'cancelled': `YCDA job ${job.id} was cancelled during phase ${phase}. Resume to continue from this phase.`,
    'timeout': `YCDA job ${job.id} stopped during phase ${phase} after the three-attempt model limit (90 seconds per attempt). Resume to continue.`,
    'interrupted': `YCDA job ${job.id} was interrupted during phase ${phase}. No response completed; resume to continue.`,
    'connection-failure': `YCDA job ${job.id} stopped during phase ${phase} after three model connection failures. Check your network or proxy, then resume.`,
  };
  return notes[status] || `YCDA job ${job.id} stopped during phase ${phase}.`;
}

function summarizeTool(result) {
  if (result.action === 'read_file') {
    return `Shared ${result.path} with the selected model.`;
  }
  if (result.action === 'list_files') {
    return `Shared ${result.paths.length} matching file paths.`;
  }
  if (result.action === 'run_command') {
    const status = result.timedOut ? 'timed out' : `exited with code ${result.exitCode}`;
    return `Approved command ${status}; output ${result.outputShared ? 'was shared' : 'was kept local'}.`;
  }
  return result.message;
}

function phasePromptText(job, phase, resumeDecision) {
  const lines = [
    `You are executing a YCDA job under role "${job.role}".`,
    PHASE_INSTRUCTIONS[phase],
    'Return exactly one JSON action per response.',
    'When this phase goal is met, return an answer action whose message is a one-sentence phase summary.',
    'If an unspecified business rule, missing approval, or missing decision blocks this phase, return an answer action whose message starts with "BLOCKED: " followed by the exact missing decision or approval. Never invent or bypass business rules.',
    'You may return a checkpoint action with a short message to record progress within this phase.',
  ];
  if (resumeDecision) {
    lines.push(`User decision: ${resumeDecision}`);
  }
  if (job.checkpoints.length > 0) {
    lines.push('Checkpoints so far:');
    for (const entry of job.checkpoints) {
      lines.push(`- ${entry.phase}: ${entry.summary}`);
    }
  }
  lines.push(`User goal:\n${job.goal}`);
  return lines.join('\n');
}

function correctionFeedback(parsed) {
  return `YCDA rejected the response (${parsed.reason}); no action from it was executed. ${parsed.correction} Choose the next necessary action for the current phase.`;
}

async function runPhase(job, phase, context, resumeDecision) {
  const prompt = composeTaskPrompt(phasePromptText(job, phase, resumeDecision), {
    role: job.role,
    skills: job.skills,
    registry: context.registry,
  });
  const messages = [context.vscode.LanguageModelChatMessage.User(prompt)];
  let consecutiveInvalid = 0;
  let turns = 0;
  for (let turn = 1; turn <= PHASE_BUDGET; turn += 1) {
    context.deadline?.check();
    if (context.token.isCancellationRequested) {
      return { status: 'cancelled', turns };
    }
    const result = await readModelResponse(
      context.model,
      messages,
      context.token,
      context.activity,
      context.trace,
      turn,
      context.deadline,
    );
    context.deadline?.check();
    turns = turn;
    if (result.timeoutFailure) return { status: 'timeout', turns };
    if (result.cancelled) return { status: 'cancelled', turns };
    if (result.interrupted) return { status: 'interrupted', turns };
    if (result.connectionFailure) return { status: 'connection-failure', turns };

    const text = result.text;
    const parsed = inspectAction(text, result.truncated);
    const action = parsed.action;
    if (!action) {
      consecutiveInvalid += 1;
      context.activity.push(
        `YCDA: Model response rejected (${parsed.reason}). ${REJECTION_MESSAGES[parsed.reason]}`,
      );
      if (consecutiveInvalid >= MAX_CONSECUTIVE_INVALID) {
        return {
          status: 'blocked',
          turns,
          decision: `Phase ${phase} stopped after ${MAX_CONSECUTIVE_INVALID} consecutive unusable model responses or rejected actions. Resume with an explicit decision to retry the phase.`,
        };
      }
      if (text.trim() && !result.truncated) {
        messages.push(context.vscode.LanguageModelChatMessage.Assistant(text));
      }
      messages.push(context.vscode.LanguageModelChatMessage.User(correctionFeedback(parsed)));
      continue;
    }

    if (action.action === 'answer') {
      const answer = action.message.trim();
      if (answer.toUpperCase().startsWith('BLOCKED:')) {
        const decision = answer.slice('BLOCKED:'.length).trim() || 'Unspecified missing decision or approval.';
        return { status: 'blocked', turns, decision };
      }
      return { status: 'complete', turns, summary: answer };
    }

    if (action.action === 'checkpoint') {
      const summary = action.message.trim() || `Checkpoint in phase ${phase}`;
      const at = new Date().toISOString();
      const index = job.checkpoints.findIndex((entry) => entry.phase === phase);
      const entry = { phase, at, summary };
      if (index >= 0) job.checkpoints[index] = entry;
      else job.checkpoints.push(entry);
      await context.store.save(job);
      consecutiveInvalid = 0;
      messages.push(context.vscode.LanguageModelChatMessage.Assistant(text));
      messages.push(
        context.vscode.LanguageModelChatMessage.User(
          JSON.stringify({ ok: true, message: 'Checkpoint saved.' }),
        ),
      );
      continue;
    }

    let toolResult;
    if (phase === 'plan' && !['list_files', 'read_file'].includes(action.action)) {
      toolResult = { ok: false, message: 'Plan phase is read-only and does not change files or run commands.' };
    } else {
      try {
        toolResult = await context.requestTools.execute(action, context.folder, context.token, 'request');
      } catch (error) {
        if (context.vscode.FileSystemError && error instanceof context.vscode.FileSystemError) {
          toolResult = { ok: false, message: `Workspace operation failed (${error.code}).` };
        } else {
          throw error;
        }
      }
    }
    if (toolResult) {
      context.activity.push(`YCDA: ${summarizeTool(toolResult)}`);
      consecutiveInvalid = toolResult.ok ? 0 : consecutiveInvalid + 1;
    }
    if (consecutiveInvalid >= MAX_CONSECUTIVE_INVALID) {
      return {
        status: 'blocked',
        turns,
        decision: `Phase ${phase} stopped after ${MAX_CONSECUTIVE_INVALID} consecutive rejected tool actions. Resume with an explicit decision to retry the phase.`,
      };
    }
    messages.push(context.vscode.LanguageModelChatMessage.Assistant(text));
    messages.push(
      context.vscode.LanguageModelChatMessage.User(
        `YCDA action result:\n${JSON.stringify(toolResult)}`,
      ),
    );
  }
  return {
    status: 'blocked',
    turns,
    decision: `Phase ${phase} reached its ${PHASE_BUDGET}-turn model budget without declaring completion. Resume with an explicit decision to retry or advance this phase.`,
  };
}

function createJobRunner(vscode, options = {}) {
  return async function runJob(
    request,
    _context,
    response,
    token,
    requestTools,
    folder,
    activity,
    deadline,
  ) {
    if (!request.model) {
      response.markdown('Select a model in Copilot Chat to run a YCDA job.');
      return;
    }
    const parsed = parseJobSpec(request.prompt);
    if (parsed.error) {
      response.markdown(parsed.error);
      return;
    }
    const spec = parsed.spec;
    const targetRoot = folder?.uri?.fsPath;
    if (!targetRoot) {
      response.markdown('Open a local file-backed workspace to run a YCDA job.');
      return;
    }
    const ycdaRoot = options.ycdaRoot || path.resolve(__dirname, '..');
    let registry;
    try {
      registry = discoverRegistry([ycdaRoot, targetRoot]);
    } catch (error) {
      response.markdown(`YCDA could not load agent and skill definitions: ${error.message}`);
      return;
    }
    const store = createJobStore(targetRoot);
    let job;
    if (spec.jobId) {
      try {
        job = await store.load(spec.jobId);
      } catch (error) {
        response.markdown(`YCDA could not resume job ${spec.jobId}: ${error.message}`);
        return;
      }
    } else {
      job = initialJob(spec);
    }

    // One job = one role, selected at creation (resolved decision 1). Resume
    // keeps the stored role; per-phase role switching is a future concern.
    const roleEntry = registry.find('agent', job.role);
    if (!roleEntry) {
      job.status = 'blocked';
      job.blocked = {
        decision: `Role "${job.role}" is not defined in .github/agents for YCDA or the target project. Create a job with a defined role name.`,
        at: new Date().toISOString(),
      };
      await store.save(job);
      response.markdown(blockedMessage(job));
      return;
    }

    let resumeDecision;
    if (job.status === 'blocked') {
      if (!spec.decision) {
        response.markdown(blockedMessage(job));
        return;
      }
      job.status = 'running';
      job.blocked = null;
      job.updatedAt = new Date().toISOString();
      resumeDecision = spec.decision;
    }
    if (job.status === 'complete') {
      response.markdown(`YCDA job ${job.id} is already complete; no phases were re-run.`);
      return;
    }
    await store.save(job);

    const context = {
      registry,
      store,
      requestTools,
      folder,
      token,
      activity,
      deadline,
      trace: undefined,
      model: request.model,
      vscode,
    };
    const startIndex = Math.max(0, PHASES.indexOf(job.phase));
    for (let index = startIndex; index < PHASES.length; index += 1) {
      const phase = PHASES[index];
      job.phase = phase;
      await store.save(job);
      const result = await runPhase(job, phase, context, resumeDecision);
      resumeDecision = undefined;
      job.turns += result.turns;
      if (result.status === 'blocked') {
        job.status = 'blocked';
        job.blocked = { decision: result.decision, at: new Date().toISOString() };
        await store.save(job);
        response.markdown(blockedMessage(job));
        return;
      }
      if (result.status !== 'complete') {
        job.updatedAt = new Date().toISOString();
        await store.save(job);
        response.markdown(terminalMessage(job, result.status));
        return;
      }
      await store.checkpoint(job, phase, result.summary);
    }
    job.status = 'complete';
    job.updatedAt = new Date().toISOString();
    await store.save(job);
    response.markdown(
      `YCDA job ${job.id} completed all phases (${PHASES.join(' -> ')}). Job status saved under .ycda/jobs/.`,
    );
  };
}

module.exports = { createJobRunner, parseJobSpec, PHASE_BUDGET };

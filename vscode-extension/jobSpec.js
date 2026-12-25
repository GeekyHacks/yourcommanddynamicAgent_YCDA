'use strict';

// Job specification parsing and the initial persisted record for a phased job.
// One job has exactly one role, selected at creation (resolved decision 1).

const { randomUUID } = require('node:crypto');

// The CLI submits a JSON job specification as the chat prompt for /run-job.
function parseJobSpec(prompt) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text.startsWith('{')) {
    return {
      error:
        'run-job requires a JSON job specification: {"role":"...","skills":["..."],"goal":"..."}.',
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
  if (
    value.decision !== undefined &&
    (typeof value.decision !== 'string' || !value.decision.trim())
  ) {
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
    awaiting: null,
  };
}

module.exports = { parseJobSpec, initialJob };

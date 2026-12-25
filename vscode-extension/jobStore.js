'use strict';

// Atomic, idempotent, database-free persistence for YCDA jobs and their phase
// checkpoints under `<target>/.ycda/jobs/<job-id>.json`. Writes go to a
// temporary sibling file and are renamed into place, so a crash cannot leave a
// partially written job record. Loading or listing fails closed on corrupt JSON
// instead of returning a half-valid record.

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const PHASES = ['plan', 'test', 'implement', 'review', 'verify'];
const STATUSES = ['running', 'blocked', 'complete'];
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

// On Windows, renaming a temp file over its destination can transiently fail
// with EPERM/EBUSY when a reader (e.g. the console's polling list) holds the
// destination open. Retry briefly with backoff so a live update never loses a
// persisted record.
const RENAME_RETRY_DELAYS_MS = [5, 10, 20, 40];

async function renameWithRetry(temporary, filePath) {
  let lastError;
  for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await fs.promises.rename(temporary, filePath);
      return;
    } catch (error) {
      lastError = error;
      const retryable =
        error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES');
      if (!retryable || attempt === RENAME_RETRY_DELAYS_MS.length) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastError;
}

function assertValidId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new Error(`Invalid job id "${id}"; ids must match ${ID_PATTERN}.`);
  }
}

function nextPhase(phase) {
  const index = PHASES.indexOf(phase);
  if (index < 0 || index === PHASES.length - 1) {
    return 'done';
  }
  return PHASES[index + 1];
}

function assertNonEmptyString(value, label, record) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(
      `Invalid job record${record ? ` ${record}` : ''}: ${label} must be a non-empty string.`,
    );
  }
}

function validateJob(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    throw new Error('Invalid job record: expected an object.');
  }
  assertValidId(job.id);
  assertNonEmptyString(job.createdAt, 'createdAt');
  assertNonEmptyString(job.updatedAt, 'updatedAt');
  assertNonEmptyString(job.role, 'role');
  assertNonEmptyString(job.goal, 'goal');
  if (!STATUSES.includes(job.status)) {
    throw new Error(`Invalid job record ${job.id}: status must be one of ${STATUSES.join(', ')}.`);
  }
  if (![...PHASES, 'done'].includes(job.phase)) {
    throw new Error(
      `Invalid job record ${job.id}: phase must be one of ${[...PHASES, 'done'].join(', ')}.`,
    );
  }
  if (!Array.isArray(job.skills) || job.skills.some((skill) => typeof skill !== 'string')) {
    throw new Error(`Invalid job record ${job.id}: skills must be an array of strings.`);
  }
  if (!Number.isInteger(job.turns) || job.turns < 0) {
    throw new Error(`Invalid job record ${job.id}: turns must be a non-negative integer.`);
  }
  if (!Array.isArray(job.checkpoints)) {
    throw new Error(`Invalid job record ${job.id}: checkpoints must be an array.`);
  }
  for (const entry of job.checkpoints) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid job record ${job.id}: checkpoint entries must be objects.`);
    }
    assertNonEmptyString(entry.phase, 'checkpoint phase', job.id);
    assertNonEmptyString(entry.at, 'checkpoint at', job.id);
    assertNonEmptyString(entry.summary, 'checkpoint summary', job.id);
  }
  if (job.blocked !== null) {
    if (!job.blocked || typeof job.blocked !== 'object' || Array.isArray(job.blocked)) {
      throw new Error(`Invalid job record ${job.id}: blocked must be null or an object.`);
    }
    assertNonEmptyString(job.blocked.decision, 'blocked decision', job.id);
    assertNonEmptyString(job.blocked.at, 'blocked at', job.id);
  }
  if (job.awaiting !== null && job.awaiting !== undefined) {
    if (!job.awaiting || typeof job.awaiting !== 'object' || Array.isArray(job.awaiting)) {
      throw new Error(`Invalid job record ${job.id}: awaiting must be null or an object.`);
    }
    assertNonEmptyString(job.awaiting.kind, 'awaiting kind', job.id);
    assertNonEmptyString(job.awaiting.at, 'awaiting at', job.id);
  }
  return job;
}

function createJobStore(rootDir, options = {}) {
  const jobsDir = path.join(rootDir, '.ycda', 'jobs');

  function pathFor(id) {
    assertValidId(id);
    return path.join(jobsDir, `${id}.json`);
  }

  async function writeAtomic(job) {
    const filePath = pathFor(job.id);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      await fs.promises.writeFile(temporary, `${JSON.stringify(job, null, 2)}\n`, 'utf8');
      await renameWithRetry(temporary, filePath);
    } catch (error) {
      await fs.promises.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    options.onWrite?.(job);
    return job;
  }

  async function load(id) {
    const filePath = pathFor(id);
    let text;
    try {
      const stat = await fs.promises.lstat(filePath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Job ${id} is a symbolic link and was not loaded.`);
      }
      text = await fs.promises.readFile(filePath, 'utf8');
    } catch (error) {
      throw new Error(`Job ${id} could not be loaded: ${error.message}`);
    }
    let job;
    try {
      job = JSON.parse(text);
    } catch (error) {
      throw new Error(`Corrupt job record at ${filePath}: ${error.message}`);
    }
    return validateJob(job);
  }

  async function save(job) {
    validateJob(job);
    return writeAtomic(job);
  }

  // Upsert the checkpoint for a phase and advance the job to the next phase (or
  // `done`, which also marks the job complete). Repeated calls for the same
  // phase replace the previous entry, keeping resume idempotent.
  async function checkpoint(job, phase, summary) {
    if (!PHASES.includes(phase)) {
      throw new Error(`Checkpoint phase must be one of ${PHASES.join(', ')}.`);
    }
    assertNonEmptyString(summary, 'checkpoint summary', job.id);
    validateJob(job);
    const at = new Date().toISOString();
    const index = job.checkpoints.findIndex((entry) => entry.phase === phase);
    const entry = { phase, at, summary };
    if (index >= 0) {
      job.checkpoints[index] = entry;
    } else {
      job.checkpoints.push(entry);
    }
    job.phase = nextPhase(phase);
    if (job.phase === 'done') {
      job.status = 'complete';
    }
    job.updatedAt = at;
    return writeAtomic(job);
  }

  async function list() {
    let names;
    try {
      names = await fs.promises.readdir(jobsDir);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const jobs = [];
    for (const name of names.sort()) {
      if (!name.endsWith('.json')) {
        continue;
      }
      const id = name.slice(0, -'.json'.length);
      jobs.push(await load(id));
    }
    return jobs;
  }

  return { pathFor, load, save, checkpoint, list };
}

module.exports = { PHASES, STATUSES, createJobStore, validateJob, nextPhase };

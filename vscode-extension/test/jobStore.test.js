'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createJobStore, validateJob, nextPhase } = require('../jobStore');

function baseDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ycda-jobs-'));
}

function sampleJob(overrides = {}) {
  const now = new Date().toISOString();
  return {
    id: 'job-1',
    createdAt: now,
    updatedAt: now,
    status: 'running',
    role: 'FOCWARE Engineer',
    skills: ['security-review'],
    goal: 'Add a feature',
    phase: 'plan',
    turns: 0,
    checkpoints: [],
    blocked: null,
    ...overrides,
  };
}

test('save and load round-trip a validated job record atomically', async () => {
  const store = createJobStore(baseDir());
  const job = sampleJob();
  await store.save(job);
  assert.deepEqual(await store.load('job-1'), job);

  const jobsDir = path.dirname(store.pathFor('job-1'));
  const leftovers = fs.readdirSync(jobsDir).filter((name) => name.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});

test('checkpoint upserts by phase, advances to the next phase, and completes after verify', async () => {
  const store = createJobStore(baseDir());
  const job = sampleJob();
  await store.save(job);

  await store.checkpoint(job, 'plan', 'Planned');
  assert.equal(job.phase, 'test');
  assert.equal(job.checkpoints.length, 1);

  await store.checkpoint(job, 'plan', 'Replanned');
  assert.equal(job.checkpoints.length, 1);
  assert.equal(job.checkpoints[0].summary, 'Replanned');

  for (const phase of ['test', 'implement', 'review', 'verify']) {
    await store.checkpoint(job, phase, `${phase} summary`);
  }
  assert.equal(job.phase, 'done');
  assert.equal(job.status, 'complete');
  assert.equal(job.checkpoints.length, 5);
  assert.equal((await store.load('job-1')).status, 'complete');
});

test('load fails closed on corrupt JSON', async () => {
  const store = createJobStore(baseDir());
  fs.mkdirSync(path.dirname(store.pathFor('job-1')), { recursive: true });
  fs.writeFileSync(store.pathFor('job-1'), '{not valid json', 'utf8');
  await assert.rejects(store.load('job-1'), /Corrupt job record/);
});

test('list returns persisted jobs and fails closed on any corrupt record', async () => {
  const store = createJobStore(baseDir());
  await store.save(sampleJob({ id: 'job-b' }));
  await store.save(sampleJob({ id: 'job-a' }));
  const jobs = await store.list();
  assert.deepEqual(jobs.map((job) => job.id), ['job-a', 'job-b']);

  fs.writeFileSync(store.pathFor('job-c'), '{broken', 'utf8');
  await assert.rejects(store.list(), /Corrupt job record/);
});

test('save and checkpoint reject invalid job records', async () => {
  const store = createJobStore(baseDir());
  await assert.rejects(store.save(sampleJob({ role: '' })), /role must be a non-empty string/);
  const job = sampleJob({ status: 'wrong' });
  await assert.rejects(store.save(job), /status must be one of/);
  await assert.rejects(store.checkpoint(job, 'unknown-phase', 'x'), /Checkpoint phase must be/);
});

test('rejects job ids that could traverse outside the jobs directory', async () => {
  const store = createJobStore(baseDir());
  await assert.rejects(store.save(sampleJob({ id: '../escape' })), /Invalid job id/);
  await assert.rejects(store.load('..%2fescape'), /Invalid job id/);
  assert.throws(() => store.pathFor('a/b'), /Invalid job id/);
});

test('validateJob and nextPhase enforce the phase state machine', () => {
  assert.equal(nextPhase('plan'), 'test');
  assert.equal(nextPhase('verify'), 'done');
  assert.equal(nextPhase('done'), 'done');
  assert.throws(() => validateJob(null), /expected an object/);
  assert.equal(validateJob(sampleJob()).id, 'job-1');
});

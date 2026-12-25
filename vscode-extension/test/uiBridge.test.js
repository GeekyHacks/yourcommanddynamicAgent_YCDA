'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { PROTOCOL_VERSION, parsePanelMessage, parseHostMessage, compose } = require('../uiBridge');

test('compose emits a versioned host message with a validated payload', () => {
  const raw = compose('jobsUpdated', { jobs: [], notice: null });
  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed, {
    v: PROTOCOL_VERSION,
    type: 'jobsUpdated',
    payload: { jobs: [], notice: null },
  });
});

test('compose rejects unknown or malformed host messages', () => {
  assert.throws(() => compose('mystery', {}), /Unknown host message type/);
  assert.throws(() => compose('error', {}), /"message" must be a non-empty string/);
  assert.throws(() => compose('jobsUpdated', { jobs: 'nope' }), /"jobs" must be an array/);
  assert.throws(() => compose('jobDetail', {}), /"id" must be a non-empty string/);
});

test('parsePanelMessage accepts listJobs and getJob with an id', () => {
  assert.deepEqual(parsePanelMessage('{"v":1,"type":"listJobs","payload":{}}'), {
    type: 'listJobs',
    payload: {},
  });
  assert.deepEqual(parsePanelMessage({ v: 1, type: 'listJobs' }), {
    type: 'listJobs',
    payload: {},
  });
  assert.deepEqual(parsePanelMessage({ v: 1, type: 'getJob', payload: { id: 'job-1' } }), {
    type: 'getJob',
    payload: { id: 'job-1' },
  });
});

test('parsePanelMessage rejects unknown types, bad versions, and invalid payloads', () => {
  assert.throws(
    () => parsePanelMessage({ v: 1, type: 'jobsUpdated', payload: {} }),
    /Unknown panel message type/,
  );
  assert.throws(
    () => parsePanelMessage({ v: 2, type: 'listJobs' }),
    /Unsupported protocol version/,
  );
  assert.throws(
    () => parsePanelMessage({ v: 1, type: 'getJob', payload: {} }),
    /"id" must be a non-empty string/,
  );
  assert.throws(
    () => parsePanelMessage({ v: 1, type: 'getJob', payload: { id: '' } }),
    /"id" must be a non-empty string/,
  );
  assert.throws(() => parsePanelMessage('not json'), /not valid JSON/);
  assert.throws(() => parsePanelMessage(null), /must be a JSON object/);
  assert.throws(() => parsePanelMessage([]), /must be a JSON object/);
});

test('parseHostMessage accepts jobsUpdated, jobDetail, and error payloads', () => {
  assert.deepEqual(
    parseHostMessage({ v: 1, type: 'jobsUpdated', payload: { jobs: [], notice: 'hi' } }),
    { type: 'jobsUpdated', payload: { jobs: [], notice: 'hi' } },
  );
  assert.deepEqual(
    parseHostMessage({ v: 1, type: 'jobDetail', payload: { id: 'job-1', phase: 'plan' } }),
    { type: 'jobDetail', payload: { id: 'job-1', phase: 'plan' } },
  );
  assert.deepEqual(parseHostMessage({ v: 1, type: 'error', payload: { message: 'Boom' } }), {
    type: 'error',
    payload: { message: 'Boom' },
  });
});

test('parseHostMessage rejects unknown types and malformed payloads', () => {
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'listJobs', payload: {} }),
    /Unknown host message type/,
  );
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'jobsUpdated', payload: {} }),
    /"jobs" must be an array/,
  );
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'jobsUpdated', payload: { jobs: [], notice: 4 } }),
    /"notice" must be a string or null/,
  );
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'error', payload: {} }),
    /"message" must be a non-empty string/,
  );
});

test('parsePanelMessage accepts listPresets and startJob messages', () => {
  assert.deepEqual(parsePanelMessage({ v: 1, type: 'listPresets' }), {
    type: 'listPresets',
    payload: {},
  });
  assert.deepEqual(
    parsePanelMessage({
      v: 1,
      type: 'startJob',
      payload: { preset: 'implement', goal: 'Build X' },
    }),
    { type: 'startJob', payload: { preset: 'implement', goal: 'Build X' } },
  );
});

test('parsePanelMessage rejects startJob messages missing a preset or goal', () => {
  assert.throws(
    () => parsePanelMessage({ v: 1, type: 'startJob', payload: { goal: 'x' } }),
    /"preset" must be a non-empty string/,
  );
  assert.throws(
    () => parsePanelMessage({ v: 1, type: 'startJob', payload: { preset: 'x' } }),
    /"goal" must be a non-empty string/,
  );
});

test('parseHostMessage accepts presets and jobStarted payloads', () => {
  assert.deepEqual(
    parseHostMessage({ v: 1, type: 'presets', payload: { presets: [{ id: 'implement' }] } }),
    { type: 'presets', payload: { presets: [{ id: 'implement' }] } },
  );
  assert.deepEqual(parseHostMessage({ v: 1, type: 'jobStarted', payload: { id: 'job-1' } }), {
    type: 'jobStarted',
    payload: { id: 'job-1' },
  });
});

test('parseHostMessage rejects malformed presets and jobStarted payloads', () => {
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'presets', payload: {} }),
    /"presets" must be an array/,
  );
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'jobStarted', payload: {} }),
    /"id" must be a non-empty string/,
  );
});

test('parsePanelMessage accepts copyJobDetails and dismissOnboarding messages', () => {
  assert.deepEqual(parsePanelMessage({ v: 1, type: 'copyJobDetails', payload: { id: 'job-1' } }), {
    type: 'copyJobDetails',
    payload: { id: 'job-1' },
  });
  assert.deepEqual(parsePanelMessage({ v: 1, type: 'dismissOnboarding', payload: {} }), {
    type: 'dismissOnboarding',
    payload: {},
  });
});

test('parsePanelMessage rejects copyJobDetails without an id', () => {
  assert.throws(
    () => parsePanelMessage({ v: 1, type: 'copyJobDetails', payload: {} }),
    /"id" must be a non-empty string/,
  );
});

test('parseHostMessage accepts notice and onboarding payloads', () => {
  assert.deepEqual(parseHostMessage({ v: 1, type: 'notice', payload: { message: 'Copied.' } }), {
    type: 'notice',
    payload: { message: 'Copied.' },
  });
  assert.deepEqual(parseHostMessage({ v: 1, type: 'onboarding', payload: { text: ['a', 'b'] } }), {
    type: 'onboarding',
    payload: { text: ['a', 'b'] },
  });
});

test('parseHostMessage rejects malformed notice and onboarding payloads', () => {
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'notice', payload: {} }),
    /"message" must be a non-empty string/,
  );
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'onboarding', payload: {} }),
    /"text" must be an array of strings/,
  );
  assert.throws(
    () => parseHostMessage({ v: 1, type: 'onboarding', payload: { text: ['a', 3] } }),
    /"text" must be an array of strings/,
  );
});

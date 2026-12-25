'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { listPresets, buildJobSpec, PRESETS } = require('../presets');

test('listPresets exposes only the fields the console needs', () => {
  const presets = listPresets();
  assert.equal(presets.length, PRESETS.length);
  for (const preset of presets) {
    assert.deepEqual(Object.keys(preset).sort(), ['description', 'id', 'title']);
  }
});

test('buildJobSpec resolves a known preset to an authoritative role and skills', () => {
  const result = buildJobSpec('fix', '  The test fails  ');
  assert.deepEqual(result.spec, {
    role: 'FOCWARE Engineer',
    skills: ['build-fix'],
    goal: 'The test fails',
  });
});

test('buildJobSpec rejects unknown presets, empty goals, and oversized goals', () => {
  assert.deepEqual(buildJobSpec('nope', 'x'), { error: 'Unknown preset.' });
  assert.deepEqual(buildJobSpec('implement', '   '), {
    error: 'Describe what you want the job to do.',
  });
  assert.deepEqual(buildJobSpec('implement', 'x'.repeat(1001)), {
    error: 'Keep the job description under 1000 characters.',
  });
});

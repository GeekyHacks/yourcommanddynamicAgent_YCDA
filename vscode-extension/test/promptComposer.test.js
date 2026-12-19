'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { composeGuidance, composeTaskPrompt } = require('../promptComposer');

function registry(entries) {
  const agents = entries.filter((entry) => entry.kind === 'agent');
  const skills = entries.filter((entry) => entry.kind === 'skill');
  return {
    agents,
    skills,
    find(kind, name) {
      return (kind === 'agent' ? agents : skills).find((entry) => entry.name === name);
    },
  };
}

const fixture = registry([
  { name: 'FOCWARE Engineer', kind: 'agent', description: 'Primary working agent.' },
  { name: 'Commander', kind: 'agent', description: 'Approval-gated prompt rewriting.' },
  { name: 'security-review', kind: 'skill', description: 'Security checklist.' },
  { name: 'task-patterns', kind: 'skill', description: 'Recurring task checklists.' },
]);

test('composes role and sorted matched skill guidance without leaking unmatched skills', () => {
  const text = composeGuidance({
    role: 'FOCWARE Engineer',
    skills: ['task-patterns', 'security-review', 'ghost-skill'],
    registry: fixture,
  });
  assert.match(text, /Selected role: FOCWARE Engineer/);
  assert.match(text, /Primary working agent\./);
  assert.match(text, /- security-review: Security checklist\./);
  assert.match(text, /- task-patterns: Recurring task checklists\./);
  assert.doesNotMatch(text, /ghost-skill/);
  assert.ok(text.indexOf('security-review') < text.indexOf('task-patterns'));
});

test('is deterministic regardless of skill input order', () => {
  const first = composeGuidance({
    role: 'Commander',
    skills: ['task-patterns', 'security-review'],
    registry: fixture,
  });
  const second = composeGuidance({
    role: 'Commander',
    skills: ['security-review', 'task-patterns'],
    registry: fixture,
  });
  assert.equal(first, second);
});

test('returns empty guidance when nothing matches', () => {
  assert.equal(
    composeGuidance({ role: 'Ghost', skills: ['ghost-skill'], registry: fixture }),
    '',
  );
});

test('merges guidance into the task prompt only when a role is supplied', () => {
  const withRole = composeTaskPrompt('Ship the feature', {
    role: 'FOCWARE Engineer',
    skills: ['security-review'],
    registry: fixture,
  });
  assert.match(withRole, /Selected role: FOCWARE Engineer/);
  assert.match(withRole, /Active skills:/);
  assert.match(withRole, /User task:\nShip the feature/);

  const withoutRole = composeTaskPrompt('Ship the feature', {});
  assert.doesNotMatch(withoutRole, /Selected role:|Active skills:/);
  assert.match(withoutRole, /User task:\nShip the feature/);
  assert.ok(withRole.length > withoutRole.length);
});

test('plan and analysis modes keep their distinct instructions when composed', () => {
  const plan = composeTaskPrompt('Read only', { planOnly: true });
  assert.match(plan, /Plan mode is read-only/);
  assert.doesNotMatch(plan, /Analysis mode/);

  const analysis = composeTaskPrompt('Analyze', { analysisMode: true });
  assert.match(analysis, /Analysis mode: inspect approved sources/);
  assert.match(analysis, /project-summary\.md/);
});

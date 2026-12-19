'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { discoverRegistry, parseFrontmatter, extractTriggers } = require('../agentRegistry');

function makeBase(entries) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ycda-registry-'));
  for (const [relative, content] of Object.entries(entries)) {
    const full = path.join(base, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return base;
}

const ENGINEER = [
  '---',
  'name: FOCWARE Engineer',
  'description: "Primary working agent. Trigger phrases: focware, build feature."',
  '---',
  'body',
].join('\n');

const COMMANDER = [
  '---',
  'description: "Approval-gated prompt rewriting."',
  'name: "Commander"',
  '---',
  'body',
].join('\n');

const SECURITY_SKILL = [
  '---',
  'name: security-review',
  'description: "Laravel + tenancy security checklist. Triggers on \'security review\', \'injection\'."',
  '---',
  '# Security review',
].join('\n');

const DB_SKILL = [
  '---',
  'name: database-design',
  'description: Relational database design. Triggers on "design a schema", "add an index".',
  '---',
  '# Database design',
].join('\n');

test('discovers agents and skills with name, description, and skill triggers', () => {
  const base = makeBase({
    '.github/agents/focware-engineer.agent.md': ENGINEER,
    '.github/agents/Commander.agent.md': COMMANDER,
    '.github/skills/security-review/SKILL.md': SECURITY_SKILL,
    '.github/skills/database-design/SKILL.md': DB_SKILL,
  });
  const registry = discoverRegistry([base]);

  assert.equal(registry.agents.length, 2);
  assert.equal(registry.skills.length, 2);
  assert.deepEqual(registry.find('agent', 'FOCWARE Engineer'), {
    name: 'FOCWARE Engineer',
    source: path.join(base, '.github', 'agents', 'focware-engineer.agent.md'),
    kind: 'agent',
    description: 'Primary working agent. Trigger phrases: focware, build feature.',
    triggers: [],
  });
  assert.equal(registry.find('agent', 'Commander').name, 'Commander');
  assert.deepEqual(registry.find('skill', 'security-review').triggers, [
    'security review',
    'injection',
  ]);
  assert.deepEqual(registry.find('skill', 'database-design').triggers, [
    'design a schema',
    'add an index',
  ]);
  assert.equal(registry.find('skill', 'missing'), undefined);
});

test('a target project entry with the same name overrides the YCDA base while others merge', () => {
  const ycda = makeBase({
    '.github/agents/focware-engineer.agent.md': ENGINEER,
    '.github/skills/security-review/SKILL.md': SECURITY_SKILL,
  });
  const override = [
    '---',
    'name: FOCWARE Engineer',
    'description: "Target-specific primary agent."',
    '---',
    'body',
  ].join('\n');
  const target = makeBase({
    '.github/agents/focware-engineer.agent.md': override,
    '.github/skills/database-design/SKILL.md': DB_SKILL,
  });
  const registry = discoverRegistry([ycda, target]);

  assert.equal(registry.agents.length, 1);
  assert.equal(registry.find('agent', 'FOCWARE Engineer').description, 'Target-specific primary agent.');
  assert.equal(registry.skills.length, 2);
  assert.equal(registry.find('skill', 'security-review').name, 'security-review');
  assert.equal(registry.find('skill', 'database-design').name, 'database-design');
});

test('malformed definition files fail closed instead of being skipped', () => {
  const cases = {
    'missing-frontmatter': 'no frontmatter here',
    'unterminated': '---\nname: X\n',
    'missing-name': '---\ndescription: "d"\n---\n',
    'missing-description': '---\nname: X\n---\n',
    'unbalanced-quote': '---\nname: X\ndescription: "unterminated\n---\n',
  };
  for (const [label, content] of Object.entries(cases)) {
    const base = makeBase({ '.github/agents/broken.agent.md': content });
    assert.throws(
      () => discoverRegistry([base]),
      new RegExp('broken\\.agent\\.md'),
      `expected fail-closed rejection for ${label}`,
    );
  }
});

test('duplicate definitions within one base directory fail closed', () => {
  const base = makeBase({
    '.github/agents/one.agent.md': ENGINEER,
    '.github/agents/two.agent.md': COMMANDER.replace('Commander', 'FOCWARE Engineer'),
  });
  assert.throws(
    () => discoverRegistry([base]),
    /Duplicate agent definition for "FOCWARE Engineer"/,
  );
});

test('skips generated and dependency directories during discovery', () => {
  const base = makeBase({
    '.github/agents/focware-engineer.agent.md': ENGINEER,
    'node_modules/.github/agents/hidden.agent.md': ENGINEER,
    'vendor/.github/skills/hidden/SKILL.md': SECURITY_SKILL,
  });
  const registry = discoverRegistry([base]);
  assert.equal(registry.agents.length, 1);
  assert.equal(registry.skills.length, 0);
});

test('parseFrontmatter reads name and description from either order', () => {
  assert.deepEqual(parseFrontmatter(ENGINEER, 'engineer.md'), {
    name: 'FOCWARE Engineer',
    description: 'Primary working agent. Trigger phrases: focware, build feature.',
  });
  assert.deepEqual(parseFrontmatter(COMMANDER, 'commander.md'), {
    name: 'Commander',
    description: 'Approval-gated prompt rewriting.',
  });
});

test('extractTriggers returns deduplicated phrases or an empty list', () => {
  assert.deepEqual(
    extractTriggers('Checks. Triggers on \'security review\', \'security review\'.'),
    ['security review'],
  );
  assert.deepEqual(extractTriggers('No trigger marker here.'), []);
});

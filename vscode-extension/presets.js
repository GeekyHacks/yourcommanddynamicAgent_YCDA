'use strict';

// Curated start presets for the Operator Console. A preset is a plain-language
// starting point that maps to one role and an optional skill set from the
// repository's `.github/agents` and `.github/skills` definitions. The console
// sends only the preset id and a goal; the host resolves the authoritative
// role and skills here so operators never type role or skill names.

const PRESETS = [
  {
    id: 'implement',
    title: 'Implement a change',
    description: 'Plan, build, test, and verify a code change.',
    role: 'FOCWARE Engineer',
    skills: [],
  },
  {
    id: 'fix',
    title: 'Fix a bug',
    description: 'Diagnose a failing test or runtime error, then fix it.',
    role: 'FOCWARE Engineer',
    skills: ['build-fix'],
  },
  {
    id: 'secure',
    title: 'Security review',
    description: 'Review recent changes for security issues and fix the critical ones.',
    role: 'FOCWARE Engineer',
    skills: ['security-review'],
  },
  {
    id: 'database',
    title: 'Database change',
    description: 'Design or change a schema with a migration and rollback.',
    role: 'Laravel Developer',
    skills: ['database-design'],
  },
];

function listPresets() {
  return PRESETS.map(({ id, title, description }) => ({ id, title, description }));
}

function buildJobSpec(presetId, goal) {
  const preset = PRESETS.find((entry) => entry.id === presetId);
  if (!preset) {
    return { error: 'Unknown preset.' };
  }
  const trimmed = typeof goal === 'string' ? goal.trim() : '';
  if (!trimmed) {
    return { error: 'Describe what you want the job to do.' };
  }
  if (trimmed.length > 1000) {
    return { error: 'Keep the job description under 1000 characters.' };
  }
  return {
    spec: {
      role: preset.role,
      skills: [...preset.skills],
      goal: trimmed,
    },
  };
}

module.exports = { PRESETS, listPresets, buildJobSpec };

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  categoryForPath,
  categoryForPattern,
  isRootManifest,
  manifestNamesInPattern,
  validateAnalysisEvidence,
} = require('../analysisEvidence');

test('manifest names are recognized from listing patterns and root paths', () => {
  assert.deepEqual(manifestNamesInPattern('{composer.json,package.json}').sort(), [
    'composer.json',
    'package.json',
  ]);
  assert.equal(isRootManifest('package.json'), true);
  assert.equal(isRootManifest('packages/package.json'), false);
});

test('listing patterns map to discovery categories', () => {
  assert.equal(categoryForPattern('{package.json,requirements.txt}'), 'manifest');
  assert.equal(categoryForPattern('docs/architecture/**/*.md'), 'architecture');
  assert.equal(categoryForPattern('docs/how-to/**/*.md'), 'workflow');
  assert.equal(categoryForPattern('src/**/*.js'), 'code');
  assert.equal(categoryForPattern('assets/**/*.png'), undefined);
});

test('file paths map to discovery categories', () => {
  assert.equal(categoryForPath('package.json'), 'manifest');
  assert.equal(categoryForPath('docs/architecture/system.md'), 'architecture');
  assert.equal(categoryForPath('docs/how-to/deploy.md'), 'workflow');
  assert.equal(categoryForPath('src/app.js'), 'code');
  assert.equal(categoryForPath('test/app.test.js'), undefined);
});

function evidence(overrides = {}) {
  return {
    reads: new Set(['README.md', 'composer.json']),
    searches: new Set(['architecture', 'workflow', 'code']),
    listed: new Set(['README.md']),
    manifestSearches: new Set([
      'composer.json',
      'package.json',
      'pyproject.toml',
      'requirements.txt',
      'cargo.toml',
      'go.mod',
      'pom.xml',
      'build.gradle',
      'build.gradle.kts',
      'gemfile',
      'mix.exs',
      'pubspec.yaml',
    ]),
    ...overrides,
  };
}

function report(links) {
  return [
    '# Project summary',
    '',
    '## Purpose',
    'Documented by the README.',
    '',
    '## Technology stack',
    'PHP and JavaScript.',
    '',
    '## Core workflows',
    'Verified in inspected code.',
    '',
    '## Evidence status',
    'Some claims are not verified.',
    '',
    '## Sources inspected',
    ...links.map((link) => `- [${link}](../${link})`),
    '',
    '## Limitations',
    'Only inspected files were considered.',
  ].join('\n');
}

test('accepts an analysis that lists no candidates for a category', () => {
  const result = validateAnalysisEvidence(
    evidence({ listed: new Set(['README.md', 'composer.json']) }),
    report(['README.md', 'composer.json']),
  );
  assert.equal(result, undefined);
});

test('requires reading at least one listed source in a category', () => {
  const result = validateAnalysisEvidence(
    evidence({ listed: new Set(['README.md', 'composer.json', 'src/app.js']) }),
    report(['README.md', 'composer.json']),
  );
  assert.match(result, /Read at least one listed code source/);
});

test('requires the root manifest search pattern before the report', () => {
  const result = validateAnalysisEvidence(
    evidence({ manifestSearches: new Set() }),
    report(['README.md']),
  );
  assert.match(result, /manifest/);
});

test('rejects a report that omits required sections', () => {
  const result = validateAnalysisEvidence(evidence(), 'no headings here');
  assert.match(result, /Purpose/);
});

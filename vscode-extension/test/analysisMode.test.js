const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { fixture } = require('../vscodeFixture');
const { createAgentHandler } = require('../agent');

const SOURCES = {
  'README.md': '# Project',
  'composer.json': '{}',
  'package.json': '{}',
  'docs/architecture/system.md': '# Architecture',
  'docs/how-to/deploy.md': '# Deployment',
  'src/app.js': 'module.exports = true;',
};
const LISTINGS = [
  '{composer.json,package.json,pyproject.toml,requirements.txt,Cargo.toml,go.mod,pom.xml,Gemfile}',
  '{build.gradle,build.gradle.kts,mix.exs,pubspec.yaml}',
  'docs/architecture/**/*.md',
  'docs/how-to/**/*.md',
  'src/**/*.js',
];
const REPORT_PATH = 'ycda-analysis/project-summary.md';

async function prepareEvidence(tools, folder) {
  const approval = await tools.authorizeAnalysis(folder, { name: 'Test model' });
  assert.equal(approval.ok, true);
  for (const filePath of Object.keys(SOURCES)) {
    await tools.execute({ action: 'read_file', path: filePath }, folder, undefined, 'analyze');
  }
  for (const pattern of LISTINGS) {
    await tools.execute({ action: 'list_files', pattern }, folder, undefined, 'analyze');
  }
}

function report() {
  return [
    '# Project summary',
    '## Purpose',
    '## Technology stack',
    '## Core workflows',
    '## Evidence status',
    '## Documented',
    '## Verified in inspected code',
    '## Not verified',
    '## Sources inspected',
    '[README](../README.md)',
    '[Composer](../composer.json)',
    '[Package](../package.json)',
    '[Architecture](../docs/architecture/system.md)',
    '[Deployment](../docs/how-to/deploy.md)',
    '[Implementation](../src/app.js)',
    '## Limitations',
  ].join('\n');
}

test('analysis mode creates only the designated project report', async () => {
  const { calls, files, folder, tools, root } = fixture(SOURCES, ['Approve analysis']);
  await prepareEvidence(tools, folder);
  const content = report();
  const result = await tools.execute(
    {
      action: 'create_file',
      path: REPORT_PATH,
      content,
    },
    folder,
    { isCancellationRequested: false },
    'analyze',
  );

  assert.equal(result.ok, true);
  assert.equal(files.get(path.join(root, REPORT_PATH)), content);
  const rejected = await tools.execute(
    {
      action: 'create_file',
      path: 'src/app.js',
      content: 'must not modify source',
    },
    folder,
    { isCancellationRequested: false },
    'analyze',
  );
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /only create the designated project analysis report/i);
  const confirmations = calls.filter(([kind]) => kind === 'confirm');
  assert.equal(confirmations.length, 1);
  assert.ok(confirmations[0][2].detail.includes(root));
  assert.match(confirmations[0][2].detail, /Test model/);
  assert.ok(confirmations[0][2].detail.includes(REPORT_PATH));
});

test('analysis mode refuses a report until discovered architecture docs are read', async () => {
  const { files, folder, tools, root } = fixture(SOURCES, ['Approve analysis']);
  assert.equal((await tools.authorizeAnalysis(folder, { name: 'Test model' })).ok, true);
  for (const filePath of ['README.md', 'composer.json', 'package.json']) {
    await tools.execute({ action: 'read_file', path: filePath }, folder, undefined, 'analyze');
  }
  for (const pattern of LISTINGS) {
    await tools.execute({ action: 'list_files', pattern }, folder, undefined, 'analyze');
  }
  const result = await tools.execute(
    {
      action: 'create_file',
      path: REPORT_PATH,
      content: report(),
    },
    folder,
    undefined,
    'analyze',
  );

  assert.equal(result.ok, false);
  assert.match(result.message, /read at least one listed architecture source/i);
  assert.equal(files.has(path.join(root, REPORT_PATH)), false);
});

test('analysis mode may update only its existing report after sharing it', async () => {
  const oldReport = '# Old report';
  const { calls, documents, folder, tools, root } = fixture(
    {
      ...SOURCES,
      [REPORT_PATH]: oldReport,
    },
    ['Approve analysis'],
  );
  await prepareEvidence(tools, folder);
  await tools.execute({ action: 'read_file', path: REPORT_PATH }, folder, undefined, 'analyze');
  const updatedReport = report();
  const result = await tools.execute(
    {
      action: 'edit_file',
      path: REPORT_PATH,
      content: updatedReport,
    },
    folder,
    undefined,
    'analyze',
  );

  assert.equal(result.ok, true);
  assert.equal(documents.get(path.join(root, REPORT_PATH)).getText(), updatedReport);
  const rejected = await tools.execute(
    {
      action: 'edit_file',
      path: 'src/app.js',
      content: 'should not change source',
    },
    folder,
    undefined,
    'analyze',
  );
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /does not edit project files/i);
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 1);
});

test('denied analysis cannot read, list, or write anything', async () => {
  const { calls, folder, tools } = fixture(SOURCES, ['Cancel']);
  assert.equal((await tools.authorizeAnalysis(folder, { name: 'Test model' })).ok, false);
  for (const action of [
    { action: 'read_file', path: 'README.md' },
    { action: 'list_files', pattern: '**/*' },
    { action: 'create_file', path: REPORT_PATH, content: report() },
  ]) {
    assert.equal((await tools.execute(action, folder, undefined, 'analyze')).ok, false);
  }
  assert.deepEqual(
    calls.map(([kind]) => kind),
    ['confirm'],
  );
});

test('analysis consent stays in its workspace and preserves security boundaries', async () => {
  const { calls, folder, tools } = fixture(
    {
      ...SOURCES,
      '.env': 'private',
      'linked.txt': 'external',
    },
    ['Approve analysis'],
    { symlinks: ['linked.txt'] },
  );
  const token = { isCancellationRequested: false };
  assert.equal((await tools.authorizeAnalysis(folder, { name: 'Test model' }, token)).ok, true);
  for (const action of [
    { action: 'read_file', path: '.env' },
    { action: 'read_file', path: '../outside.txt' },
    { action: 'read_file', path: 'linked.txt' },
    { action: 'run_command', command: ['node', '--version'] },
  ]) {
    assert.equal((await tools.execute(action, folder, token, 'analyze')).ok, false);
  }
  const otherFolder = { uri: { ...folder.uri, fsPath: path.resolve('other-workspace') } };
  const read = { action: 'read_file', path: 'README.md' };
  assert.equal((await tools.execute(read, otherFolder, token, 'analyze')).ok, false);
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 1);
  assert.equal((await tools.execute(read, folder, token, 'normal')).ok, false);
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 2);
  token.isCancellationRequested = true;
  assert.equal((await tools.execute(read, folder, undefined, 'analyze')).ok, false);
  assert.equal(
    calls.some(([kind]) => kind === 'openTextDocument'),
    false,
  );
});

test('analysis refuses untrusted workspaces and revokes completed request consent', async () => {
  const untrusted = fixture(SOURCES, ['Approve analysis'], { isTrusted: false });
  assert.equal((await untrusted.tools.authorizeAnalysis(untrusted.folder, {})).ok, false);
  assert.equal(untrusted.calls.length, 0);
  const { tools, folder } = fixture(SOURCES, ['Approve analysis']);
  assert.equal((await tools.authorizeAnalysis(folder, {})).ok, true);
  tools.endAnalysis();
  assert.equal(
    (await tools.execute({ action: 'read_file', path: 'README.md' }, folder, undefined, 'analyze'))
      .ok,
    false,
  );
});

test('cancelling the initial approval cannot grant analysis access', async () => {
  const { calls, folder, tools, vscode } = fixture(SOURCES);
  const token = { isCancellationRequested: false };
  vscode.window.showWarningMessage = async () => {
    token.isCancellationRequested = true;
    return 'Approve analysis';
  };
  assert.equal((await tools.authorizeAnalysis(folder, {}, token)).ok, false);
  assert.equal(
    (await tools.execute({ action: 'read_file', path: 'README.md' }, folder, token, 'analyze')).ok,
    false,
  );
  assert.equal(calls.length, 0);
});

test('a full analysis asks once before the model starts and expires its authorization', async () => {
  const { calls, files, folder, tools, root, vscode } = fixture(SOURCES, ['Approve analysis']);
  vscode.workspace.workspaceFolders = [folder];
  vscode.LanguageModelChatMessage = {
    User: (content) => ({ role: 'user', content }),
    Assistant: (content) => ({ role: 'assistant', content }),
  };
  const actions = [
    ...Object.keys(SOURCES).map((filePath) => ({ action: 'read_file', path: filePath })),
    ...LISTINGS.map((pattern) => ({ action: 'list_files', pattern })),
    { action: 'create_file', path: REPORT_PATH, content: report() },
    { action: 'answer', message: 'Report created.' },
  ];
  let modelCalls = 0;
  const progress = [];
  const model = {
    name: 'Test model',
    async sendRequest() {
      if (modelCalls++ === 0) {
        assert.deepEqual(
          calls.map(([kind]) => kind),
          ['confirm'],
        );
        assert.match(
          calls[0][2].detail,
          /rough analysis estimate: \d+-\d+ minutes after approval/i,
        );
      }
      assert.equal(progress.length, 0, 'Progress must not be emitted during analysis');
      const action = actions.shift();
      assert.ok(action, 'Analysis must complete within the scripted actions');
      return {
        text: (async function* () {
          yield JSON.stringify(action);
        })(),
      };
    },
  };
  const output = [];
  await createAgentHandler(vscode, () => tools)(
    { command: 'analyze', model, prompt: 'Summarize this project' },
    { history: [] },
    { markdown: (text) => output.push(text), progress: (text) => progress.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(files.get(path.join(root, REPORT_PATH)), report());
  assert.equal(output[0], 'Report created.');
  assert.match(output.at(-1), /model request 1 of up to 48; \d+s elapsed/i);
  assert.match(output.at(-1), /Shared README\.md/);
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 1);
  assert.equal(
    (await tools.execute({ action: 'read_file', path: 'README.md' }, folder, undefined, 'analyze'))
      .ok,
    false,
  );
});

test('analysis can finish after a longer discovery without repeated approval messages', async () => {
  const { calls, files, folder, tools, root, vscode } = fixture(SOURCES, ['Approve analysis']);
  vscode.workspace.workspaceFolders = [folder];
  vscode.LanguageModelChatMessage = {
    User: (content) => ({ role: 'user', content }),
    Assistant: (content) => ({ role: 'assistant', content }),
  };
  const actions = [
    ...Array.from({ length: 20 }, () => ({ action: 'list_files', pattern: 'src/**/*.js' })),
    ...Object.keys(SOURCES).map((filePath) => ({ action: 'read_file', path: filePath })),
    ...LISTINGS.map((pattern) => ({ action: 'list_files', pattern })),
    { action: 'create_file', path: REPORT_PATH, content: report() },
    { action: 'answer', message: 'Report created.' },
  ];
  const output = [];
  const progress = [];
  await createAgentHandler(vscode, () => tools)(
    {
      command: 'analyze',
      model: {
        name: 'Test model',
        async sendRequest() {
          assert.ok(actions.length, 'Analysis should finish within its model request limit');
          return {
            text: (async function* () {
              yield JSON.stringify(actions.shift());
            })(),
          };
        },
      },
      prompt: 'Summarize this project',
    },
    { history: [] },
    { markdown: (text) => output.push(text), progress: (text) => progress.push(text) },
    { isCancellationRequested: false },
  );
  assert.equal(files.get(path.join(root, REPORT_PATH)), report());
  assert.equal(calls.filter(([kind]) => kind === 'confirm').length, 1);
  assert.equal(progress.length, 0);
  assert.equal(output[0], 'Report created.');
  assert.match(output.at(-1), /Shared .*matching file paths/);
});

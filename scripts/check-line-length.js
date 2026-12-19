#!/usr/bin/env node
'use strict';

// Enforce the repository's 400-line source file limit for files that can be
// checked cheaply. The limit is configurable with LINE_LIMIT.
//
// A small set of pre-existing files was already over the limit when the hook was
// introduced. They are grandfathered at their recorded length so this check can
// still catch new growth without failing the whole repository.
const fs = require('node:fs');
const path = require('node:path');

const limit = Number.parseInt(process.env.LINE_LIMIT || '400', 10);
const roots = ['vscode-extension', 'scripts'];
const rootFiles = ['ycda.py', 'test_ycda.py'];
const GRANDFATHERED = {
  'vscode-extension/workspaceTools.js': 560,
  'vscode-extension/test/agent.test.js': 660,
  'vscode-extension/test/extension.test.js': 501,
  'vscode-extension/test/pilotLifecycle.test.js': 402,
  'vscode-extension/test/pilotSafety.test.js': 485,
};
let failed = false;

function check(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).length;

  const allowed = GRANDFATHERED[file.replace(/\\/g, '/')] ?? limit;
  if (lines > allowed) {
    console.error(
      `${file} has ${lines} lines; limit is ${allowed}. Refactor it instead of growing it.`,
    );
    failed = true;
  }
}

for (const file of rootFiles) {
  if (fs.existsSync(file)) {
    check(file);
  }
}

for (const root of roots) {
  if (!fs.existsSync(root)) {
    continue;
  }
  for (const entry of fs.readdirSync(root)) {
    const fullPath = path.join(root, entry);
    if (fs.statSync(fullPath).isFile() && /\.(?:js|py|md)$/.test(entry)) {
      check(fullPath);
    }
  }
}

if (failed) {
  process.exit(1);
}
console.log(`Line-length check passed (limit ${limit}).`);

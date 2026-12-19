#!/usr/bin/env node
'use strict';

// Dependency-free documentation check used by the Documentation Governance workflow.
// It verifies that documented entry points exist and that relative links resolve
// relative to the file that contains them.
const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_FILES = ['README.md', 'docs/agent-execution-guide.md', 'vscode-extension/README.md'];
const DOC_FILES = ['README.md', 'docs/agent-execution-guide.md', 'vscode-extension/README.md'];

let failed = false;

for (const file of REQUIRED_FILES) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    console.error(`Missing documented file: ${file}`);
    failed = true;
  }
}

for (const file of DOC_FILES) {
  if (!fs.existsSync(file)) {
    continue;
  }
  const directory = path.dirname(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/\]\(([^)#]+)/g)) {
    const link = match[1].trim();
    if (!link || /^(?:https?:|mailto:)/i.test(link)) {
      continue;
    }
    if (!fs.existsSync(path.join(directory, link))) {
      console.error(`Broken documentation link in ${file}: ${link}`);
      failed = true;
    }
  }
}

if (failed) {
  process.exit(1);
}
console.log('Documentation checks passed.');

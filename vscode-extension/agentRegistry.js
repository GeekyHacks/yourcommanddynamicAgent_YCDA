'use strict';

// Discovers and validates the reusable best-practice definitions YCDA loads as
// active guidance: `**/.github/agents/*.agent.md` (agents) and
// `**/.github/skills/*/SKILL.md` (skills). Discovery walks each supplied base
// directory (YCDA's own repository first, then the target project) so a target
// project definition with the same `kind` + `name` overrides the YCDA base,
// while non-conflicting entries from both remain available (resolved decision
// 3). Malformed definitions fail closed: the whole discovery throws instead of
// silently skipping a file.

const fs = require('node:fs');
const path = require('node:path');

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'vendor',
  'dist',
  'build',
  '.ycda',
  '__pycache__',
]);

// Parse a double- or single-quoted scalar or an unquoted plain scalar. Plain
// scalars are taken verbatim (they may contain quotes, as in some skill
// descriptions); quoted scalars must be balanced and only support the two
// escapes used by the shipped definitions (\" and \\, plus '' in single quotes).
function parseScalar(raw, label) {
  const value = raw.trim();
  if (value.startsWith('"')) {
    return parseQuoted(value, '"', label);
  }
  if (value.startsWith("'")) {
    return parseQuoted(value, "'", label);
  }
  return value;
}

function parseQuoted(value, quote, label) {
  if (value.length < 2 || !value.endsWith(quote)) {
    throw new Error(`${label}: unterminated quoted string`);
  }
  const inner = value.slice(1, -1);
  let output = '';
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index];
    if (quote === '"' && character === '\\') {
      const next = inner[index + 1];
      if (next === '"' || next === '\\') {
        output += next;
        index += 1;
      } else {
        output += character;
      }
    } else if (quote === "'" && character === "'" && inner[index + 1] === "'") {
      output += "'";
      index += 1;
    } else if (character === quote) {
      throw new Error(`${label}: unexpected quote inside quoted string`);
    } else {
      output += character;
    }
  }
  return output;
}

// Extract trigger phrases from a skill `description` value. Skills follow two
// conventions: "Triggers on 'a', 'b'" or "Trigger phrases: ...". Only quoted
// phrases after the marker are returned, deduplicated in first-seen order.
function extractTriggers(description) {
  const marker = description.search(/\bTriggers on\b|\bTrigger phrases:/i);
  if (marker < 0) {
    return [];
  }
  const remainder = description.slice(marker);
  const triggers = [];
  const pattern = /"([^"]+)"|'([^']+)'/g;
  let match;
  while ((match = pattern.exec(remainder)) !== null) {
    const value = (match[1] ?? match[2]).trim();
    if (value && !triggers.includes(value)) {
      triggers.push(value);
    }
  }
  return triggers;
}

// Parse the leading YAML-ish frontmatter block and return only the fields YCDA
// consumes: `name` and `description`. Unknown keys (tools, agents, metadata,
// license, ...) are ignored; malformed required fields throw.
function parseFrontmatter(text, filePath) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trim() !== '---') {
    throw new Error(`${filePath}: missing YAML frontmatter (expected a leading --- line)`);
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      end = index;
      break;
    }
  }
  if (end < 0) {
    throw new Error(`${filePath}: unterminated YAML frontmatter (no closing --- line)`);
  }
  const values = new Map();
  for (let index = 1; index < end; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!match) {
      // Multiline list bodies (for example `agents:` followed by an indented
      // `[ ... ]` line) are not consumed fields; skip them.
      continue;
    }
    values.set(match[1], match[2]);
  }
  if (!values.has('name')) {
    throw new Error(`${filePath}: frontmatter missing "name"`);
  }
  if (!values.has('description')) {
    throw new Error(`${filePath}: frontmatter missing "description"`);
  }
  const name = parseScalar(values.get('name'), `${filePath}: name`).trim();
  const description = parseScalar(values.get('description'), `${filePath}: description`).trim();
  if (!name) {
    throw new Error(`${filePath}: "name" must be a non-empty string`);
  }
  if (!description) {
    throw new Error(`${filePath}: "description" must be a non-empty string`);
  }
  return { name, description };
}

function decodeUtf8(filePath) {
  let text;
  try {
    const buffer = fs.readFileSync(filePath);
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch (error) {
    throw new Error(`${filePath}: ${error.message || 'could not be read as UTF-8 text'}`);
  }
  return text;
}

function readDefinitionFile(filePath, kind) {
  const { name, description } = parseFrontmatter(decodeUtf8(filePath), filePath);
  return {
    name,
    source: filePath,
    kind,
    description,
    triggers: kind === 'skill' ? extractTriggers(description) : [],
  };
}

function isRegularFile(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function listFiles(directory) {
  let entries;
  try {
    entries = fs.readdirSync(directory);
  } catch {
    return [];
  }
  return entries
    .filter((name) => !name.startsWith('.'))
    .map((name) => path.join(directory, name))
    .filter(isRegularFile);
}

function listSkills(directory) {
  const files = [];
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name.startsWith('.')) {
      continue;
    }
    const skillFile = path.join(directory, entry.name, 'SKILL.md');
    if (isRegularFile(skillFile)) {
      files.push(skillFile);
    }
  }
  return files;
}

function collectGithubDirectories(baseDir) {
  const found = [];
  const stack = [baseDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory() || SKIP_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.name === '.github') {
        found.push(fullPath);
      } else {
        stack.push(fullPath);
      }
    }
  }
  return found;
}

function collectDefinitionFiles(baseDir) {
  const files = [];
  for (const githubDir of collectGithubDirectories(baseDir)) {
    const agentsDir = path.join(githubDir, 'agents');
    for (const file of listFiles(agentsDir)) {
      if (file.toLowerCase().endsWith('.agent.md')) {
        files.push({ file, kind: 'agent' });
      }
    }
    const skillsDir = path.join(githubDir, 'skills');
    for (const file of listSkills(skillsDir)) {
      files.push({ file, kind: 'skill' });
    }
  }
  return files;
}

function discoverRegistry(baseDirs) {
  const agents = new Map();
  const skills = new Map();
  for (const base of baseDirs) {
    const resolved = path.resolve(base);
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) {
      continue;
    }
    const seen = new Set();
    for (const { file, kind } of collectDefinitionFiles(resolved)) {
      const entry = readDefinitionFile(file, kind);
      const key = `${kind}\u0000${entry.name}`;
      if (seen.has(key)) {
        throw new Error(
          `Duplicate ${kind} definition for "${entry.name}" within ${resolved}: ${file}`,
        );
      }
      seen.add(key);
      (kind === 'agent' ? agents : skills).set(entry.name, entry);
    }
  }
  const sortedAgents = [...agents.values()].sort((a, b) => a.name.localeCompare(b.name));
  const sortedSkills = [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    agents: sortedAgents,
    skills: sortedSkills,
    find(kind, name) {
      const list = kind === 'agent' ? sortedAgents : sortedSkills;
      return list.find((entry) => entry.name === name);
    },
  };
}

module.exports = { discoverRegistry, parseFrontmatter, extractTriggers };

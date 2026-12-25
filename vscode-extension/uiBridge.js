'use strict';

// Strict typed IPC between the operator console webview and the extension host.
// Every message is `{ v: 1, type, payload }`. Unknown or malformed messages are
// rejected before any handler runs, and outbound host messages are validated
// before they are serialized. The webview is sandboxed (no Node access); this
// bridge is the only surface it can reach.

const PROTOCOL_VERSION = 1;
const PANEL_MESSAGES = new Set([
  'listJobs',
  'getJob',
  'listPresets',
  'startJob',
  'copyJobDetails',
  'dismissOnboarding',
]);
const HOST_MESSAGES = new Set([
  'jobsUpdated',
  'jobDetail',
  'presets',
  'jobStarted',
  'notice',
  'onboarding',
  'error',
]);

function fail(message) {
  throw new Error(message);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail(`"${label}" must be a non-empty string.`);
  }
  return value;
}

function parse(raw) {
  let message = raw;
  if (typeof raw === 'string') {
    try {
      message = JSON.parse(raw);
    } catch {
      fail('Message is not valid JSON.');
    }
  }
  if (!isObject(message)) {
    fail('Message must be a JSON object.');
  }
  if (message.v !== PROTOCOL_VERSION) {
    fail(`Unsupported protocol version "${message.v}"; expected ${PROTOCOL_VERSION}.`);
  }
  nonEmptyString(message.type, 'type');
  return message;
}

function payloadObject(message) {
  if (message.payload === undefined || message.payload === null) {
    return {};
  }
  if (!isObject(message.payload)) {
    fail(`Payload for "${message.type}" must be an object.`);
  }
  return message.payload;
}

function parsePanelMessage(raw) {
  const message = parse(raw);
  if (!PANEL_MESSAGES.has(message.type)) {
    fail(`Unknown panel message type "${message.type}".`);
  }
  const payload = payloadObject(message);
  if (message.type === 'getJob' || message.type === 'copyJobDetails') {
    nonEmptyString(payload.id, 'id');
  }
  if (message.type === 'startJob') {
    nonEmptyString(payload.preset, 'preset');
    nonEmptyString(payload.goal, 'goal');
  }
  return { type: message.type, payload };
}

function parseHostMessage(raw) {
  const message = parse(raw);
  if (!HOST_MESSAGES.has(message.type)) {
    fail(`Unknown host message type "${message.type}".`);
  }
  const payload = payloadObject(message);
  if (message.type === 'jobsUpdated') {
    if (!Array.isArray(payload.jobs)) {
      fail('"jobs" must be an array.');
    }
    if (
      payload.notice !== undefined &&
      payload.notice !== null &&
      typeof payload.notice !== 'string'
    ) {
      fail('"notice" must be a string or null.');
    }
  } else if (message.type === 'jobDetail') {
    nonEmptyString(payload.id, 'id');
  } else if (message.type === 'presets') {
    if (!Array.isArray(payload.presets)) {
      fail('"presets" must be an array.');
    }
  } else if (message.type === 'jobStarted') {
    nonEmptyString(payload.id, 'id');
  } else if (message.type === 'notice') {
    nonEmptyString(payload.message, 'message');
  } else if (message.type === 'onboarding') {
    if (!Array.isArray(payload.text) || payload.text.some((line) => typeof line !== 'string')) {
      fail('"text" must be an array of strings.');
    }
  } else if (message.type === 'error') {
    nonEmptyString(payload.message, 'message');
  }
  return { type: message.type, payload };
}

function compose(type, payload) {
  const message = parseHostMessage({ v: PROTOCOL_VERSION, type, payload });
  return JSON.stringify({ v: PROTOCOL_VERSION, type: message.type, payload: message.payload });
}

module.exports = {
  PROTOCOL_VERSION,
  PANEL_MESSAGES,
  HOST_MESSAGES,
  parsePanelMessage,
  parseHostMessage,
  compose,
};

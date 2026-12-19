const ACTION_EXAMPLES = {
  answer: { action: 'answer', message: 'Markdown response or one clarifying question' },
  list_files: { action: 'list_files', pattern: 'workspace-relative glob' },
  read_file: { action: 'read_file', path: 'workspace-relative path' },
  edit_file: { action: 'edit_file', path: 'previously shared path', content: 'complete replacement text' },
  create_file: { action: 'create_file', path: 'new workspace-relative path', content: 'complete file text' },
  run_command: { action: 'run_command', command: ['executable', 'argument'] },
  checkpoint: { action: 'checkpoint', message: 'short progress note' },
};

const REJECTION_MESSAGES = {
  'empty-response': 'The model returned no text containing an action.',
  'invalid-json': 'The response was not valid JSON.',
  'invalid-shape': 'The response was not one JSON object with a string action field.',
  'unsupported-action': 'The response named an unsupported action.',
  'invalid-fields': 'The action had missing or extra fields.',
  'invalid-types': 'One or more action fields had the wrong value type.',
  'output-limit': 'The response exceeded the 65,536 UTF-16 code-unit limit and was truncated.',
};

function reject(reason, example) {
  let correction;
  if (reason === 'invalid-fields') {
    correction = `Use exactly these fields: ${Object.keys(example).join(', ')}. No extra or missing fields.`;
  } else if (reason === 'invalid-types') {
    correction = Object.entries(example)
      .filter(([field]) => field !== 'action')
      .map(([field, value]) => `${field} must be ${Array.isArray(value) ? 'an array of strings' : 'a string'}.`)
      .join(' ');
  } else if (reason === 'unsupported-action') {
    correction = 'Choose a supported action from the examples below.';
  } else if (reason === 'output-limit') {
    correction = 'Return a shorter complete action; keep report text concise without omitting required evidence or sections.';
  } else {
    correction = 'Return exactly one valid JSON object with no prose before or after it. Escape quotes and newlines inside strings.';
  }
  return { reason, correction: `${REJECTION_MESSAGES[reason]} ${correction}` };
}

function inspectAction(text, truncated = false) {
  if (truncated) return reject('output-limit');
  const normalized = text.trim();
  if (!normalized) return reject('empty-response');
  let value;
  try {
    const fenced = normalized.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    value = JSON.parse(fenced ? fenced[1] : normalized);
  } catch (error) {
    if (error instanceof SyntaxError) return reject('invalid-json');
    throw error;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.action !== 'string') {
    return reject('invalid-shape');
  }
  if (!Object.hasOwn(ACTION_EXAMPLES, value.action)) return reject('unsupported-action');
  const example = ACTION_EXAMPLES[value.action];
  const fields = Object.keys(example);
  if (Object.keys(value).length !== fields.length || !fields.every((field) => Object.hasOwn(value, field))) {
    return reject('invalid-fields', example);
  }
  if (!fields.every((field) => Array.isArray(example[field])
    ? Array.isArray(value[field]) && value[field].every((part) => typeof part === 'string')
    : typeof value[field] === 'string')) {
    return reject('invalid-types', example);
  }
  return { action: value };
}

function parseAction(text) {
  return inspectAction(text).action;
}

function analysisCorrection(rejection, reportCreated) {
  const examples = Object.values(ACTION_EXAMPLES).filter((example) =>
    example.action !== 'run_command' && example.action !== 'checkpoint' &&
    (reportCreated || example.action !== 'answer'));
  return [
    `YCDA rejected the response (${rejection.reason}); no action from it was executed.`,
    rejection.correction,
    'Choose the next necessary analysis action. Do not repeat completed actions or invent evidence.',
    'Example shapes only; replace placeholders with actual arguments:',
    ...examples.map((example) => JSON.stringify(example)),
    'Analysis may only list/read permitted sources and create/update ycda-analysis/project-summary.md.',
    reportCreated
      ? 'The report was created or updated; answer when analysis is complete.'
      : 'A successfully created or updated project report is required before answering.',
  ].join('\n');
}

module.exports = { ACTION_EXAMPLES, REJECTION_MESSAGES, inspectAction, parseAction, analysisCorrection };

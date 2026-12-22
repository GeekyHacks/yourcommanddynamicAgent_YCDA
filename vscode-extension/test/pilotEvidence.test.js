const assert = require('node:assert/strict');
const test = require('node:test');
const { createPilotEvidence } = require('../pilotEvidence');

const chat = 'ahp-chat:/owned';
const turnId = 'owned-turn';
const envelope = (action, channel = chat) => ({ channel, action });
const usage = (model = 'deepseek/deepseek-v4-pro') =>
  envelope({ type: 'chat/usage', turnId, usage: { model } });
const completed = () => envelope({ type: 'chat/turnComplete', turnId, duration: 1 });

test('requires correlated host model usage and terminal completion, not reply text', () => {
  const evidence = createPilotEvidence(chat, turnId);
  evidence.observe(envelope({ type: 'chat/delta', turnId, content: 'YCDA-PILOT: 42' }));
  assert.equal(evidence.result().status, 'pending');
  evidence.observe(usage());
  assert.equal(evidence.result().status, 'pending');
  evidence.observe(completed());
  assert.equal(evidence.result().status, 'complete');
  assert.equal(evidence.result().actualModel, 'deepseek/deepseek-v4-pro');
});

test('accepts the host usage-form model id without the provider prefix', () => {
  const evidence = createPilotEvidence(chat, turnId);
  evidence.observe(usage('deepseek-v4-pro'));
  evidence.observe(completed());
  assert.equal(evidence.result().status, 'complete');
  assert.equal(evidence.result().actualModel, 'deepseek-v4-pro');
});

test('rejects wrong model or missing model evidence even after completion', () => {
  const missing = createPilotEvidence(chat, turnId);
  missing.observe(completed());
  assert.equal(missing.result().status, 'missing-model');
  const wrong = createPilotEvidence(chat, turnId);
  wrong.observe(usage('other-model'));
  wrong.observe(usage());
  wrong.observe(completed());
  assert.equal(wrong.result().status, 'wrong-model');
});

test('ignores events belonging to another chat or another turn', () => {
  const evidence = createPilotEvidence(chat, turnId);
  evidence.observe(envelope(completed().action, 'ahp-chat:/other'));
  evidence.observe(envelope({ ...completed().action, turnId: 'other-turn' }));
  assert.equal(evidence.result().status, 'pending');
});

test('cancellation and tool calls can never become a passing pilot', () => {
  const cancelled = createPilotEvidence(chat, turnId);
  cancelled.observe(envelope({ type: 'chat/turnCancelled', turnId, duration: 1 }));
  cancelled.observe(completed());
  assert.equal(cancelled.result().status, 'cancelled');
  const tool = createPilotEvidence(chat, turnId);
  tool.observe(envelope({ type: 'chat/toolCallStart', turnId, toolName: 'ycda_pilot_echo' }));
  tool.observe(usage());
  tool.observe(completed());
  assert.equal(tool.result().status, 'unexpected-tool');
});

test('host errors fail closed and keep raw error details out of evidence', () => {
  const evidence = createPilotEvidence(chat, turnId);
  evidence.observe(envelope({ type: 'chat/error', turnId, error: { message: 'private secret' } }));
  evidence.observe(usage());
  evidence.observe(completed());
  assert.equal(evidence.result().status, 'failed');
  assert.doesNotMatch(JSON.stringify(evidence.result()), /private secret/);
});

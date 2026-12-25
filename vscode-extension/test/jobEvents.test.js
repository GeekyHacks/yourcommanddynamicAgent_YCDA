'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createJobEvents } = require('../jobEvents');

test('emitChange notifies matching listeners with the workspace root', () => {
  const events = createJobEvents();
  const seen = [];
  const unsubscribe = events.onChange((root) => seen.push(root));
  events.emitChange('C:\\Work\\project');
  events.emitChange('C:\\Work\\project');
  assert.deepEqual(seen, ['C:\\Work\\project', 'C:\\Work\\project']);
  unsubscribe();
  events.emitChange('C:\\Work\\project');
  assert.equal(seen.length, 2);
});

test('onChange returns an unsubscribe that removes only its listener', () => {
  const events = createJobEvents();
  const first = [];
  const second = [];
  const offFirst = events.onChange((root) => first.push(root));
  events.onChange((root) => second.push(root));
  events.emitChange('root');
  offFirst();
  events.emitChange('root');
  assert.deepEqual(first, ['root']);
  assert.deepEqual(second, ['root', 'root']);
});

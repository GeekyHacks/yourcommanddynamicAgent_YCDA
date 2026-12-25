'use strict';

// In-process change feed for job persistence. The job runner and the operator
// console live in the same extension host, so the runner emits `change` with
// the workspace root after every persisted write, and the console refreshes
// only when the changed root matches the one it is watching. Polling remains a
// fallback for anything that writes job files outside this process.

const { EventEmitter } = require('node:events');

function createJobEvents() {
  const emitter = new EventEmitter();
  return {
    emitChange(root) {
      emitter.emit('change', root);
    },
    onChange(listener) {
      emitter.on('change', listener);
      return () => emitter.off('change', listener);
    },
  };
}

module.exports = { createJobEvents };

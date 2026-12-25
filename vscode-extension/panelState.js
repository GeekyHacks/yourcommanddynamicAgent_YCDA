'use strict';

// Read-only, polling status feed over the existing job store. Slice 1 is
// polling only; Slice 2 adds an in-memory emitter on top and keeps the same
// start/stop contract. A load failure emits `{ ok: false, error }` so callers
// can fail closed instead of receiving a half-valid job list.

function createPanelState({ load, intervalMs = 1500 }) {
  let timer = null;
  const listeners = new Set();

  async function refresh() {
    try {
      const jobs = await load();
      for (const listener of listeners) {
        listener({ ok: true, jobs });
      }
      return { ok: true, jobs };
    } catch (error) {
      for (const listener of listeners) {
        listener({ ok: false, error });
      }
      return { ok: false, error };
    }
  }

  function start() {
    if (timer) {
      return refresh();
    }
    timer = setInterval(refresh, intervalMs);
    if (timer.unref) {
      timer.unref();
    }
    return refresh();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function onUpdate(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { refresh, start, stop, onUpdate };
}

module.exports = { createPanelState };

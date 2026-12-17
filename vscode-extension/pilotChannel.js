const { EventEmitter } = require('node:events');

async function watchChannel(client, channel, reducer, observe = () => {}) {
  const { result, subscription } = await client.subscribe(channel);
  let state = result.snapshot?.state;
  if (!state) {
    await client.unsubscribe(channel);
    throw new Error('Missing channel snapshot.');
  }
  const events = new EventEmitter();
  let fault;
  let closed = false;
  const loop = (async () => {
    try {
      for await (const event of subscription) {
        if (event.type !== 'action' || event.params.channel !== channel) continue;
        observe(event.params);
        state = reducer(state, event.params.action, () => {
          throw new Error('Unsupported host state transition.');
        });
        events.emit('change');
      }
    } catch {
      fault = new Error('Host event stream failed.');
    } finally {
      closed = true;
      events.emit('change');
    }
  })();
  return {
    state: () => state,
    wait(predicate, timeoutMs, token) {
      return new Promise((resolve, reject) => {
        let cancellation;
        const finish = (error) => {
          clearTimeout(timer);
          cancellation?.dispose();
          events.removeListener('change', check);
          if (error) reject(error);
          else resolve(state);
        };
        const check = () => {
          if (fault || closed) return finish(fault || new Error('Host event stream closed.'));
          if (token?.isCancellationRequested) return finish(new Error('Pilot cancelled.'));
          try {
            if (predicate(state)) finish();
          } catch (error) {
            finish(error);
          }
        };
        const timer = setTimeout(() => {
          const error = new Error('Host evidence timed out.');
          error.code = 'ETIMEDOUT';
          finish(error);
        }, timeoutMs);
        events.on('change', check);
        cancellation = token?.onCancellationRequested(check);
        check();
      });
    },
    async close() {
      await client.unsubscribe(channel);
      await loop;
    },
  };
}

module.exports = { watchChannel };

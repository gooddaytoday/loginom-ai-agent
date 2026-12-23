import { randomUUID } from 'node:crypto';

// Tells the chat that the window carries out an action it must not leave half done.
export function createProtectedOperation() {
  const windowId = randomUUID();
  const listeners = new Set();
  let current;
  let owner;
  const publish = snapshot => {
    current = snapshot;
    for (const listener of listeners) listener(snapshot);
  };
  return {
    snapshot: () => current,
    snapshotForWork: () => current && owner ? { ...current, invocation: owner } : current,
    subscribe(listener) {
      if (current?.active) listener(current);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async begin(operationId, invocation) {
      if (current?.active) throw Error('A protected Loginom operation is already active');
      owner = invocation;
      const started = { version: 1, windowId, operationId, active: true };
      publish(started);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        publish({ ...started, active: false });
      };
    },
  };
}

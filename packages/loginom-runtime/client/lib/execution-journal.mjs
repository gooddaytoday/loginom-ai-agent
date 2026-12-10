import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { createRedactor } from './redact.mjs';

const acknowledgementRedactors = new WeakMap();

// Match the redaction state at the time of this write while retaining live refs.
// Pass the exact object returned by the journal. A clone silently falls back
// to a fresh redactor without the secrets learned by the journal.
export function journalCopy(event, acknowledgement){
  const redact=acknowledgementRedactors.get(acknowledgement)??createRedactor().redact;
  const cleaned=redact(event,{preserveJsonText:true});
  if(cleaned?.type==='redaction_failure')throw Error('Execution evidence could not be redacted');
  return cleaned;
}

// The caller awaits this record before applying a mutation. This is independent
// of native transcript capture, which may arrive after the browser response.
export function createExecutionJournal({ directory, metadata, knownSecrets = [], redactor = createRedactor(knownSecrets) }) {
  const path = join(directory, 'execution-events.jsonl');
  let pending = Promise.resolve();
  return async record => {
    const write = async () => {
      const cleaned = redactor.redact({
        recorded_at: new Date().toISOString(), session_id: metadata.sessionId,
        runtime_revision: metadata.clientRevision,
        manifest_sha256: metadata.actionManifestDigest,
        target: metadata.targetIdentity ?? null, ...record,
      }, {preserveJsonText:true});
      const snapshot = redactor.snapshot();
      const handle = await open(path,
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        await handle.writeFile(JSON.stringify(cleaned) + '\n');
        await handle.sync();
      } finally { await handle.close(); }
      if (cleaned.type === 'redaction_failure') throw new Error('Execution evidence could not be redacted');
      acknowledgementRedactors.set(cleaned, snapshot);
      return cleaned;
    };
    const next = pending.then(write);
    pending = next.catch(() => {});
    return next;
  };
}

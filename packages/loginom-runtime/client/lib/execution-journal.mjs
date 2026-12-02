import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { createRedactor } from './redact.mjs';

const journalRedaction = {sanitizeNativeErrors: true};
const redactJournalEvent=(redactor,event)=>redactor.redact(event,{preserveJsonText:true,omitWorkspaceUiText:true});

// Match the journal representation while retaining the original live refs.
export function journalCopy(event){
  const cleaned=redactJournalEvent(createRedactor([],journalRedaction),event);
  if(cleaned?.type==='redaction_failure')throw Error('Node target evidence could not be redacted');
  return cleaned;
}

// The caller awaits this record before applying a mutation. This is independent
// of native transcript capture, which may arrive after the browser response.
export function createExecutionJournal({ directory, metadata, knownSecrets = [], redactor = createRedactor(knownSecrets,journalRedaction) }) {
  const path = join(directory, 'execution-events.jsonl');
  let pending = Promise.resolve();
  return async record => {
    const write = async () => {
      const cleaned = redactJournalEvent(redactor,{
        recorded_at: new Date().toISOString(), session_id: metadata.sessionId,
        runtime_revision: metadata.clientRevision,
        manifest_sha256: metadata.actionManifestDigest,
        target: metadata.targetIdentity ?? null, ...record,
      });
      const handle = await open(path,
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        await handle.writeFile(JSON.stringify(cleaned) + '\n');
        await handle.sync();
      } finally { await handle.close(); }
      if (cleaned.type === 'redaction_failure') throw new Error('Execution evidence could not be redacted');
      return cleaned;
    };
    const next = pending.then(write);
    pending = next.catch(() => {});
    return next;
  };
}

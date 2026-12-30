import { lstat, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createRedactor } from './redact.mjs';
import { discardAuditFiles, writeAuditFile } from './audit-file-writer.mjs';

function redactJournalEvent(redactor,event) {
  const preparationErrorOwner = event?.event === 'workspace_prepared' ? event
    : event?.phase === 'cold_package_opened' ? event.prepared
    : event?.phase === 'cold_open_refused_native' ? event.open_failure : undefined;
  return redactor.redact(event,{
    preserveJsonText:true,omitWorkspaceUiText:true,sanitizeNativeErrors:true,preparationErrorOwner,
  });
}

const acknowledgementRedactors = new WeakMap();

// Match the redaction state at the time of this write while retaining live refs.
// Pass the exact object returned by the journal. A clone silently falls back
// to a fresh redactor without the secrets learned by the journal.
export function journalCopy(event, acknowledgement){
  const cleaned=redactJournalEvent(acknowledgementRedactors.get(acknowledgement)??createRedactor(),event);
  if(cleaned?.type==='redaction_failure')throw Error('Execution evidence could not be redacted');
  return cleaned;
}

// Readers may see an append before fsync. Seal the terminal row in a private
// copy so a failed or still-pending sync leaves the published journal intact.
async function sealJournal(path, line, { signal, publish }) {
  const draft = path + '.' + randomUUID() + '.tmp';
  const candidate = draft + '.ready';
  const previous = draft + '.previous';
  let projecting = false;
  try {
    const { identity, hadJournal } = await writeAuditFile({
      operation: 'stage-journal', paths: publish ? [path, draft, previous] : [path, draft], data: line, signal,
    });
    signal?.throwIfAborted();
    if (!publish) {
      await rename(draft, path);
      return;
    }
    const owns = async file => {
      const destination = await lstat(file, { bigint: true });
      if (identity.ino !== 0n && destination.dev === identity.dev && destination.ino === identity.ino) return true;
      throw Error('Terminal journal publication is unconfirmed');
    };
    // Confirm the private candidate before attempting either public audit write.
    await publish(() => rename(draft, candidate), () => {
      return Promise.any([
        owns(candidate),
        unlink(draft).then(() => false, error => {
          if (error.code === 'ENOENT') return true; // Only the rename can consume the exclusive draft.
          throw error;
        }),
      ]);
    }, finalize => {
      projecting = true;
      return finalize(candidate, path, {
        observe: () => owns(path),
        restore: () => hadJournal ? rename(previous, path) : unlink(path),
        release: () => discardAuditFiles(previous),
      });
    });
  } catch (error) {
    discardAuditFiles(draft);
    throw error;
  } finally {
    if (publish && !projecting) discardAuditFiles(candidate, previous);
  }
}

// The caller awaits this record before applying a mutation. This is independent
// of native transcript capture, which may arrive after the browser response.
export function createExecutionJournal({ directory, metadata, knownSecrets = [], redactor = createRedactor(knownSecrets) }) {
  const path = join(directory, 'execution-events.jsonl');
  let pending = Promise.resolve();
  return async (record, { terminal = false, signal, publish } = {}) => {
    const write = async () => {
      const cleaned = redactJournalEvent(redactor,{
        recorded_at: new Date().toISOString(), session_id: metadata.sessionId,
        runtime_revision: metadata.clientRevision,
        manifest_sha256: metadata.actionManifestDigest,
        target: metadata.targetIdentity ?? null, ...record,
      });
      const snapshot = redactor.snapshot();
      const line = JSON.stringify(cleaned) + '\n';
      if (terminal) {
        if (cleaned.type !== 'redaction_failure') await sealJournal(path, line, { signal, publish });
      } else await writeAuditFile({ operation: 'append', paths: [path], data: line, signal });
      if (cleaned.type === 'redaction_failure') throw new Error('Execution evidence could not be redacted');
      acknowledgementRedactors.set(cleaned, snapshot);
      return cleaned;
    };
    const next = pending.then(write);
    pending = next.catch(() => {});
    return next;
  };
}

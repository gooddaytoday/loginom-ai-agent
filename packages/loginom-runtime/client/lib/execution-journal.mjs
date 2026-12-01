import { open, rename, rm, truncate, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { createRedactor } from './redact.mjs';

// Match the journal representation while retaining the original live refs.
export function journalCopy(event){
  const cleaned=createRedactor().redact(event,{preserveJsonText:true});
  if(cleaned?.type==='redaction_failure')throw Error('Node target evidence could not be redacted');
  return cleaned;
}

// Readers may see an append before fsync. Seal the terminal row in a private
// copy so a failed or still-pending sync leaves the published journal intact.
async function sealJournal(path, line, { signal, publish = commit => commit() }) {
  const draft = path + '.' + randomUUID() + '.tmp';
  const discard = () => { void rm(draft, { force: true }).catch(() => {}); };
  let originalBytes = null;
  signal?.addEventListener('abort', discard, { once: true });
  try {
    signal?.throwIfAborted();
    const handle = await open(draft, 'wx', 0o600);
    try {
      const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        .catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (source) {
        try {
          if (!(await source.stat()).isFile()) throw Error('Execution journal is not a regular file');
          originalBytes = 0;
          for await (const chunk of source.createReadStream({ autoClose: false })) {
            signal?.throwIfAborted();
            await handle.writeFile(chunk);
            originalBytes += chunk.length;
          }
        } finally { await source.close(); }
      }
      signal?.throwIfAborted();
      await handle.writeFile(line);
      signal?.throwIfAborted();
      await handle.sync();
    } finally { await handle.close(); }
    signal?.throwIfAborted();
    signal?.removeEventListener('abort', discard);
    await publish(() => rename(draft, path), async () => {
      // Revoking the draft fences a pending rename. If it already moved, the
      // published file is our sealed copy, with the original journal as prefix.
      try {
        await unlink(draft);
        return;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (originalBytes === null) await unlink(path);
      else await truncate(path, originalBytes);
    });
  } catch (error) {
    discard();
    throw error;
  } finally { signal?.removeEventListener('abort', discard); }
}

// The caller awaits this record before applying a mutation. This is independent
// of native transcript capture, which may arrive after the browser response.
export function createExecutionJournal({ directory, metadata, knownSecrets = [], redactor = createRedactor(knownSecrets) }) {
  const path = join(directory, 'execution-events.jsonl');
  let pending = Promise.resolve();
  return async (record, { terminal = false, signal, publish } = {}) => {
    const write = async () => {
      const cleaned = redactor.redact({
        recorded_at: new Date().toISOString(), session_id: metadata.sessionId,
        runtime_revision: metadata.clientRevision,
        manifest_sha256: metadata.actionManifestDigest,
        target: metadata.targetIdentity ?? null, ...record,
      }, {preserveJsonText:true});
      const line = JSON.stringify(cleaned) + '\n';
      if (terminal) {
        if (cleaned.type !== 'redaction_failure') await sealJournal(path, line, { signal, publish });
      } else {
        const handle = await open(path,
          constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
        try {
          await handle.writeFile(line);
          await handle.sync();
        } finally { await handle.close(); }
      }
      if (cleaned.type === 'redaction_failure') throw new Error('Execution evidence could not be redacted');
      return cleaned;
    };
    const next = pending.then(write);
    pending = next.catch(() => {});
    return next;
  };
}

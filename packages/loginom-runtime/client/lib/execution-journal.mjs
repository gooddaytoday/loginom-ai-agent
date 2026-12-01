import { copyFile, lstat, open, rename, rm, unlink } from 'node:fs/promises';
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
async function sealJournal(path, line, { signal, publish }) {
  const draft = path + '.' + randomUUID() + '.tmp';
  const candidate = draft + '.ready';
  const previous = draft + '.previous';
  const discard = file => { void rm(file, { force: true }).catch(() => {}); };
  const discardDraft = () => discard(draft);
  let projecting = false;
  let identity, hadJournal = false;
  signal?.addEventListener('abort', discardDraft, { once: true });
  try {
    signal?.throwIfAborted();
    const handle = await open(draft, 'wx', 0o600);
    try {
      const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        .catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (source) {
        try {
          if (!(await source.stat()).isFile()) throw Error('Execution journal is not a regular file');
          if (publish) {
            await copyFile(path, previous, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
            hadJournal = true;
          }
          for await (const chunk of source.createReadStream({ autoClose: false })) {
            signal?.throwIfAborted();
            await handle.writeFile(chunk);
          }
        } finally { await source.close(); }
      }
      signal?.throwIfAborted();
      await handle.writeFile(line);
      signal?.throwIfAborted();
      await handle.sync();
      if (publish) identity = await handle.stat({ bigint: true });
    } finally { await handle.close(); }
    signal?.throwIfAborted();
    signal?.removeEventListener('abort', discardDraft);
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
        release: () => discard(previous),
      });
    });
  } catch (error) {
    discardDraft();
    throw error;
  } finally {
    signal?.removeEventListener('abort', discardDraft);
    if (publish && !projecting) {
      discard(candidate);
      discard(previous);
    }
  }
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

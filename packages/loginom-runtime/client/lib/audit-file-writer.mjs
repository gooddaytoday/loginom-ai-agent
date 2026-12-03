import { fork } from 'node:child_process';
import { on } from 'node:events';
import { constants } from 'node:fs';
import { copyFile, lstat, open, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const noFollow = constants.O_NOFOLLOW ?? 0;
const appendFlags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | noFollow;
let idleWriter;

process.on('beforeExit', () => {
  const writer = idleWriter;
  idleWriter = undefined;
  if (!writer?.connected) return;
  writer.ref();
  writer.disconnect();
});

function startWriter() {
  const writer = fork(fileURLToPath(import.meta.url), [], {
    execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced', windowsHide: true,
  });
  writer.on('error', () => {});
  return writer;
}

export async function writeAuditFile({ operation, paths, data, signal = AbortSignal.timeout(30_000), unref = false }) {
  signal.throwIfAborted();
  const writer = !unref && idleWriter?.connected ? idleWriter : startWriter();
  if (writer === idleWriter) idleWriter = undefined;
  const replies = on(writer, 'message', { signal, close: ['disconnect', 'exit'] });
  if (unref) {
    writer.unref();
    writer.channel.unref();
  } else {
    writer.ref();
    writer.channel.ref();
  }
  const kill = () => {
    writer.kill('SIGKILL');
    writer.channel?.unref();
    writer.unref();
  };
  signal.addEventListener('abort', kill, { once: true });
  let reusable = false;
  try {
    writer.send({ operation, paths, data }, error => { if (error) kill(); });
    const reply = await replies.next();
    signal.throwIfAborted();
    if (reply.done) throw Error('Audit file write failed');
    reusable = !unref;
    return reply.value[0];
  } finally {
    signal.removeEventListener('abort', kill);
    await replies.return();
    // A busy writer belongs to one request so its deadline cannot cancel another write.
    if (reusable && writer.connected && !idleWriter?.connected) {
      idleWriter = writer;
      writer.channel.unref();
      writer.unref();
    } else kill();
  }
}

export function discardAuditFiles(...paths) {
  void writeAuditFile({ operation: 'remove', paths, signal: AbortSignal.timeout(1000), unref: true }).catch(() => {});
}

async function stageJournal(path, draft, previous, line) {
  const handle = await open(draft, 'wx', 0o600);
  let hadJournal = false;
  try {
    const source = await open(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0))
      .catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (source) {
      try {
        if (!(await source.stat()).isFile()) throw Error('Execution journal is not a regular file');
        if (previous) {
          await copyFile(path, previous, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
          hadJournal = true;
        }
        for await (const chunk of source.createReadStream({ autoClose: false })) await handle.writeFile(chunk);
      } finally { await source.close(); }
    }
    await handle.writeFile(line);
    await handle.sync();
    const { dev, ino } = await handle.stat({ bigint: true });
    return { identity: { dev, ino }, hadJournal };
  } finally { await handle.close(); }
}

async function write(operation, paths, data) {
  const [path, draft, previous] = paths;
  switch (operation) {
    case 'append': {
      const handle = await open(path, appendFlags, 0o600);
      try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
      break;
    }
    case 'stage-journal':
      return stageJournal(path, draft, previous, data);
    case 'stage-receipt': {
      const destination = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (destination && !destination.isFile()) throw Error('Cleanup receipt destination is not a regular file');
      await writeFile(draft, data, { mode: 0o600, flag: 'wx', flush: true });
      break;
    }
    case 'remove':
      await Promise.all(paths.map(file => rm(file, { force: true })));
      break;
    default:
      throw Error('Unknown audit file write');
  }
  return true;
}

if (import.meta.main) {
  // Normal Node exit can join a libuv worker stalled in the filesystem.
  const ownerGone = () => process.kill(process.pid, 'SIGKILL');
  process.once('disconnect', ownerGone);
  if (!process.connected) ownerGone();
  for await (const [{ operation, paths, data }] of on(process, 'message')) {
    const result = await write(operation, paths, data);
    await new Promise((resolve, reject) => process.send(result, error => error ? reject(error) : resolve()));
  }
}

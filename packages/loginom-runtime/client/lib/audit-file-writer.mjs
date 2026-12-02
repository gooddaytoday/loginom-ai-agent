import { fork } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { copyFile, lstat, open, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const noFollow = constants.O_NOFOLLOW ?? 0;
const appendFlags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | noFollow;

export async function writeAuditFile({ operation, paths, data, signal = AbortSignal.timeout(30_000), unref = false }) {
  signal.throwIfAborted();
  const writer = fork(fileURLToPath(import.meta.url), [operation, ...paths], {
    execArgv: [], stdio: [data === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced', windowsHide: true,
  });
  if (unref) {
    writer.unref();
    writer.channel.unref();
  }
  let result;
  writer.once('message', value => { result = value; });
  const kill = () => {
    writer.kill('SIGKILL');
    writer.stdin?.destroy();
    writer.channel?.unref();
    writer.unref();
  };
  signal.addEventListener('abort', kill, { once: true });
  try {
    const exited = once(writer, 'close', { signal });
    writer.stdin?.on('error', () => {});
    writer.stdin?.end(data);
    const [code] = await exited;
    signal.throwIfAborted();
    if (code !== 0 || result === undefined) throw Error('Audit file write failed');
    return result;
  } finally { signal.removeEventListener('abort', kill); }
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

async function write(operation, [path, draft, previous], data) {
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
  try {
    const [operation, ...paths] = process.argv.slice(2);
    let result;
    if (operation === 'remove') {
      await Promise.all(paths.map(path => rm(path, { force: true })));
      result = true;
    } else {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      result = await write(operation, paths, Buffer.concat(chunks));
    }
    await new Promise((resolve, reject) => process.send(result, error => error ? reject(error) : resolve()));
  } finally {
    process.removeListener('disconnect', ownerGone);
    if (process.connected) process.disconnect();
  }
}

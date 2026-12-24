import { execFileSync } from 'node:child_process';

export function parseIsqlKeyValueRows(stdout) {
  const entries = String(stdout ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.includes('|'))
    .map(line => {
      const idx = line.indexOf('|');
      return [line.slice(0, idx).trim(), line.slice(idx + 1).trim()];
    })
    .filter(([key]) => key.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

export function buildExternalAuditReport({ before, after, writeCount, coldExportsExecuted = 0 }) {
  return {
    before: structuredClone(before),
    after: structuredClone(after),
    write_count: writeCount,
    cold_exports_executed: coldExportsExecuted,
  };
}

function firebirdEnv(user, password, baseEnv = process.env) {
  const env = { ...baseEnv };
  if (typeof user === 'string' && user) env.ISC_USER = user;
  if (typeof password === 'string' && password) env.ISC_PASSWORD = password;
  return env;
}

export function resetFirebirdDatabase({
  gbakBin = 'gbak',
  backupFile,
  dbFile,
  user,
  password,
  execFileSyncFn = execFileSync,
}) {
  if (!backupFile || !dbFile) throw Error('FIREBIRD_RESET_ARGS_REQUIRED');
  return execFileSyncFn(gbakBin, ['-c', '-rep', backupFile, dbFile], {
    env: firebirdEnv(user, password),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function queryFirebirdIsql({
  isqlBin = 'isql',
  dbSpec,
  sql,
  user,
  password,
  execFileSyncFn = execFileSync,
}) {
  if (!dbSpec || typeof sql !== 'string' || !sql.trim()) throw Error('FIREBIRD_ISQL_ARGS_REQUIRED');
  return execFileSyncFn(isqlBin, ['-q', dbSpec], {
    env: firebirdEnv(user, password),
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ISOLATED_DB_SPEC_RE = /^(?:127\.0\.0\.1|localhost)\/(185[3-9][0-9]):(.+\.fdb)$/i;

export function validateIsolatedFirebirdTarget({ dbSpec, dbFile, backupFile } = {}) {
  if (typeof dbSpec !== 'string' || typeof dbFile !== 'string' || !dbSpec.trim() || !dbFile.trim()) {
    throw Error('FIREBIRD_TARGET_NOT_ISOLATED');
  }
  const match = ISOLATED_DB_SPEC_RE.exec(dbSpec.trim());
  if (!match) throw Error('FIREBIRD_TARGET_NOT_ISOLATED');
  const specPath = match[2];
  if (specPath.split(/[\\/]/).includes('..') || dbFile.split(/[\\/]/).includes('..')) {
    throw Error('FIREBIRD_TARGET_NOT_ISOLATED');
  }
  const resolvedDb = resolve(dbFile);
  if (resolve(specPath) !== resolvedDb) throw Error('FIREBIRD_TARGET_NOT_ISOLATED');
  if (backupFile !== undefined) {
    if (
      typeof backupFile !== 'string'
      || !backupFile.trim()
      || !/\.fbk$/i.test(backupFile.trim())
      || backupFile.split(/[\\/]/).includes('..')
      || resolve(backupFile) === resolvedDb
    ) {
      throw Error('FIREBIRD_TARGET_NOT_ISOLATED');
    }
  }
  return { port: Number(match[1]), dbFile: resolvedDb };
}

export function parseIsqlKeyValueRows(stdout, { allowEmpty = false } = {}) {
  const lines = String(stdout ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);
  if (lines.length === 0) {
    if (allowEmpty) return Object.create(null);
    throw Error('ISQL_EMPTY_OUTPUT');
  }
  const rows = new Map();
  for (const line of lines) {
    const idx = line.indexOf('|');
    if (idx <= 0) throw Error(`ISQL_UNEXPECTED_LINE:${line}`);
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!key) throw Error(`ISQL_UNEXPECTED_LINE:${line}`);
    if (rows.has(key)) throw Error(`ISQL_DUPLICATE_KEY:${key}`);
    rows.set(key, value);
  }
  const out = Object.create(null);
  for (const [key, value] of [...rows.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return out;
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
  dbSpec,
  backupFile,
  dbFile,
  user,
  password,
  execFileSyncFn = execFileSync,
}) {
  if (!backupFile || !dbFile || !dbSpec) throw Error('FIREBIRD_RESET_ARGS_REQUIRED');
  validateIsolatedFirebirdTarget({ dbSpec, dbFile, backupFile });
  return execFileSyncFn(gbakBin, ['-c', '-rep', backupFile, dbSpec.trim()], {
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

function runCli(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'db-file': { type: 'string' },
      'backup-file': { type: 'string' },
      'gbak-bin': { type: 'string' },
      'db-spec': { type: 'string' },
      'sql-file': { type: 'string' },
      output: { type: 'string' },
      'isql-bin': { type: 'string' },
      'allow-empty': { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  const user = process.env.ISC_USER;
  const password = process.env.ISC_PASSWORD;
  if (command === 'reset') {
    resetFirebirdDatabase({
      gbakBin: values['gbak-bin'] || 'gbak',
      dbSpec: values['db-spec'],
      backupFile: values['backup-file'],
      dbFile: values['db-file'],
      user,
      password,
    });
    return;
  }
  if (command === 'snapshot') {
    if (!values['sql-file'] || !values.output) throw Error('FIREBIRD_SNAPSHOT_ARGS_REQUIRED');
    const sql = readFileSync(resolve(values['sql-file']), 'utf8');
    const stdout = queryFirebirdIsql({
      isqlBin: values['isql-bin'] || 'isql',
      dbSpec: values['db-spec'],
      sql,
      user,
      password,
    });
    const rows = parseIsqlKeyValueRows(stdout, { allowEmpty: values['allow-empty'] });
    writeFileSync(resolve(values.output), JSON.stringify(rows, null, 2) + '\n', 'utf8');
    return;
  }
  throw Error(`FIREBIRD_AUDIT_UNKNOWN_COMMAND:${command ?? ''}`);
}

if (process.argv[1] && import.meta.url === new URL('file://' + resolve(process.argv[1])).href) {
  runCli(process.argv.slice(2));
}

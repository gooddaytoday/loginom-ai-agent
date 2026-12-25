import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseExpectedOutputs,
  parseExpectedExternalEffects,
  verifyExternalWriteAudit,
} from '../expected-outputs.mjs';
import {
  parseIsqlKeyValueRows,
  buildExternalAuditReport,
  resetFirebirdDatabase,
  queryFirebirdIsql,
  validateIsolatedFirebirdTarget,
} from '../dw-firebird-audit.mjs';

const sampleExpected = () => ({
  package_path: '/own/dw-export.lgp',
  nodes: [{ type: 'exports.warehouse' }],
  outputs: [],
  external_effects: {
    kind: 'dw_write',
    target_node_type: 'exports.warehouse',
    cold_execute_forbidden: true,
    expected_write_count: 1,
    before: { A: '10', B: '20' },
    after: { A: '5', B: '20', C: '7' },
  },
});

test('parseExpectedOutputs allows empty outputs with valid external_effects', () => {
  const expected = sampleExpected();
  const parsed = parseExpectedOutputs(expected);
  assert.deepEqual(parsed.outputs, []);
  assert.deepEqual(parseExpectedExternalEffects(expected), expected.external_effects);
  assert.equal(parseExpectedExternalEffects({ package_path: '/x.lgp', nodes: [] }), null);
});

test('parseExpectedExternalEffects rejects invalid contracts', () => {
  for (const mutate of [
    e => { e.external_effects.kind = 'other'; },
    e => { e.external_effects.target_node_type = 'exports.text'; },
    e => { e.external_effects.cold_execute_forbidden = false; },
    e => { e.external_effects.expected_write_count = 0; },
    e => { e.external_effects.before = []; },
    e => { e.external_effects.after = null; },
  ]) {
    const bad = sampleExpected();
    mutate(bad);
    assert.throws(() => parseExpectedExternalEffects(bad), /EXPECTED_EXTERNAL_EFFECTS_INVALID/);
  }
});

test('verifyExternalWriteAudit accepts exact match and catches double-write or cold rerun', () => {
  const contract = parseExpectedExternalEffects(sampleExpected());
  const pass = buildExternalAuditReport({
    before: { A: '10', B: '20' },
    after: { A: '5', B: '20', C: '7' },
    writeCount: 1,
    coldExportsExecuted: 0,
  });
  assert.deepEqual(verifyExternalWriteAudit(pass, contract), {
    status: 'PASS',
    cold_exports_executed: 0,
    write_count: 1,
  });

  assert.throws(() => verifyExternalWriteAudit(null, contract), /EXTERNAL_AUDIT_INVALID/);
  assert.throws(
    () => verifyExternalWriteAudit({ ...pass, cold_exports_executed: 1 }, contract),
    /COLD_EXPORT_REEXECUTION_FORBIDDEN/,
  );
  assert.throws(
    () => verifyExternalWriteAudit({ ...pass, write_count: 2 }, contract),
    /EXTERNAL_WRITE_COUNT_MISMATCH/,
  );
  assert.throws(
    () => verifyExternalWriteAudit({ ...pass, before: { A: '11', B: '20' } }, contract),
    /EXTERNAL_BEFORE_MISMATCH/,
  );
  assert.throws(
    () => verifyExternalWriteAudit({ ...pass, after: { A: '15', B: '20', C: '7' } }, contract),
    /EXTERNAL_AFTER_MISMATCH/,
  );
});

test('dw-firebird-audit parses isql rows and passes passwords strictly via env', () => {
  const rows = parseIsqlKeyValueRows('  B|20  \n\nA|10\nC|7\n');
  assert.equal(Object.getPrototypeOf(rows), null);
  assert.deepEqual({ ...rows }, { A: '10', B: '20', C: '7' });

  const calls = [];
  const fakeExec = (bin, argv, options) => {
    calls.push({ bin, argv, options });
    return 'A|5\nB|20\nC|7\n';
  };
  resetFirebirdDatabase({
    gbakBin: 'gbak',
    dbSpec: '127.0.0.1/18530:/tmp/dw.fdb',
    backupFile: '/tmp/dw.fbk',
    dbFile: '/tmp/dw.fdb',
    user: 'SYSDBA',
    password: 'secret-test-password',
    execFileSyncFn: fakeExec,
  });
  queryFirebirdIsql({
    isqlBin: 'isql',
    dbSpec: '127.0.0.1/18530:/tmp/dw.fdb',
    sql: 'SELECT k, v FROM t;\n',
    user: 'SYSDBA',
    password: 'secret-test-password',
    execFileSyncFn: fakeExec,
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].argv, ['-c', '-rep', '/tmp/dw.fbk', '127.0.0.1/18530:/tmp/dw.fdb']);
  assert.equal(calls[0].options.env.ISC_USER, 'SYSDBA');
  assert.equal(calls[0].options.env.ISC_PASSWORD, 'secret-test-password');
  assert.ok(!calls[0].argv.join(' ').includes('secret-test-password'));

  assert.deepEqual(calls[1].argv, ['-q', '127.0.0.1/18530:/tmp/dw.fdb']);
  assert.equal(calls[1].options.input, 'SELECT k, v FROM t;\n');
  assert.equal(calls[1].options.env.ISC_PASSWORD, 'secret-test-password');
  assert.ok(!calls[1].argv.join(' ').includes('secret-test-password'));
});

test('parseIsqlKeyValueRows rejects duplicate keys, non-delimited lines, and empty output', () => {
  assert.throws(() => parseIsqlKeyValueRows('A|15\nA|5\n'), /ISQL_DUPLICATE_KEY:A/);
  assert.throws(() => parseIsqlKeyValueRows('KEY VALUE\n---\nA|5\n'), /ISQL_UNEXPECTED_LINE/);
  assert.throws(() => parseIsqlKeyValueRows('  \n\t\n'), /ISQL_EMPTY_OUTPUT/);
  const empty = parseIsqlKeyValueRows('', { allowEmpty: true });
  assert.equal(Object.getPrototypeOf(empty), null);
  assert.deepEqual({ ...empty }, {});
});

test('cold-check handles empty outputs with externalEffects without TypeError and preserves nonzero cold_exports_executed', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../cold-check.mjs', import.meta.url), 'utf8');
  assert.match(source, /Boolean\(variableInventory&&state\.variableInventory&&/);
  assert.match(source, /auditPayload\?\.cold_exports_executed/);
  assert.match(source, /forbiddenColdTypes\.has\(nodeType\)/);

  const body = source.slice(source.indexOf('  const reads='), source.indexOf('  if(expected.tree_outputs)'));
  const computeReads = new Function('f', `const {expectedOutputs,expected,state,variableInventory,externalEffects,selectColdOutputReads,graph,exportInput,multiple,saved}=f;\n${body}\nreturn reads;`);
  const reads = computeReads({
    expectedOutputs: [],
    expected: {},
    state: {},
    variableInventory: null,
    externalEffects: parseExpectedExternalEffects(sampleExpected()),
    selectColdOutputReads: () => { throw Error('should not be called'); },
    graph: { nodes: [] },
    exportInput: null,
    multiple: true,
    saved: { path: '/own/dw.lgp' },
  });
  assert.deepEqual(reads, []);
});

test('dw-firebird-audit CLI reset and snapshot read credentials strictly from env', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');

  const dir = mkdtempSync(join(tmpdir(), 'dw-audit-cli-'));
  try {
    const cli = fileURLToPath(new URL('../dw-firebird-audit.mjs', import.meta.url));
    const logFile = join(dir, 'calls.jsonl');
    const fakeGbak = join(dir, 'fake-gbak');
    const fakeIsql = join(dir, 'fake-isql');
    const sqlFile = join(dir, 'query.sql');
    const outFile = join(dir, 'snap.json');
    const helper = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
const isIsql = process.argv[2] === '-q';
const stdin = isIsql ? readFileSync(0, 'utf8') : '';
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: isIsql ? 'isql' : 'gbak', argv: process.argv.slice(2), user: process.env.ISC_USER, password: process.env.ISC_PASSWORD, stdin }) + '\\n');
if (isIsql) process.stdout.write('B|20\\nA|5\\n');
`;
    writeFileSync(fakeGbak, helper, 'utf8');
    writeFileSync(fakeIsql, helper, 'utf8');
    chmodSync(fakeGbak, 0o755);
    chmodSync(fakeIsql, 0o755);
    writeFileSync(sqlFile, 'SELECT k, v FROM t;\n', 'utf8');

    const env = { ...process.env, ISC_USER: 'SYSDBA', ISC_PASSWORD: 'isolated-cli-secret' };
    const r1 = spawnSync(process.execPath, [cli, 'reset', '--db-spec', `127.0.0.1/18530:${join(dir, 'dw.fdb')}`, '--db-file', join(dir, 'dw.fdb'), '--backup-file', join(dir, 'dw.fbk'), '--gbak-bin', fakeGbak], { env, encoding: 'utf8' });
    assert.equal(r1.status, 0, r1.stderr);
    const r2 = spawnSync(process.execPath, [cli, 'snapshot', '--db-spec', `127.0.0.1/18530:${join(dir, 'dw.fdb')}`, '--sql-file', sqlFile, '--output', outFile, '--isql-bin', fakeIsql], { env, encoding: 'utf8' });
    assert.equal(r2.status, 0, r2.stderr);

    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), { A: '5', B: '20' });
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].user, 'SYSDBA');
    assert.equal(calls[0].password, 'isolated-cli-secret');
    assert.ok(!calls[0].argv.join(' ').includes('isolated-cli-secret'));
    assert.equal(calls[1].user, 'SYSDBA');
    assert.equal(calls[1].password, 'isolated-cli-secret');
    assert.equal(calls[1].stdin, 'SELECT k, v FROM t;\n');
    assert.ok(!calls[1].argv.join(' ').includes('isolated-cli-secret'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateIsolatedFirebirdTarget rejects non-isolated targets and mismatches', () => {
  assert.deepEqual(
    validateIsolatedFirebirdTarget({ dbSpec: '127.0.0.1/18530:/srv/dw.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.fbk' }),
    { port: 18530, dbFile: '/srv/dw.fdb' },
  );
  for (const bad of [
    { dbSpec: '10.0.0.5/18530:/srv/dw.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.fbk' },
    { dbSpec: '127.0.0.1/3050:/srv/dw.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.fbk' },
    { dbSpec: '127.0.0.1/18530:/srv/other.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.fbk' },
    { dbSpec: '127.0.0.1/18530:/srv/../dw.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.fbk' },
    { dbSpec: '127.0.0.1/18530:/srv/dw.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.fdb' },
    { dbSpec: '127.0.0.1/18530:/srv/dw.fdb', dbFile: '/srv/dw.fdb', backupFile: '/srv/dw.sql' },
  ]) {
    assert.throws(() => validateIsolatedFirebirdTarget(bad), /FIREBIRD_TARGET_NOT_ISOLATED/);
  }
});

test('parseIsqlKeyValueRows preserves __proto__ and rejects duplicate __proto__', () => {
  const parsed = parseIsqlKeyValueRows('A|1\n__proto__|2\n');
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(parsed.A, '1');
  assert.equal(parsed['__proto__'], '2');
  assert.throws(() => parseIsqlKeyValueRows('__proto__|1\n__proto__|2\n'), /ISQL_DUPLICATE_KEY:__proto__/);
});

test('parseExpectedExternalEffects rejects untrusted SQL queries in expected.json', () => {
  for (const key of ['audit_query', 'write_count_query']) {
    const bad = sampleExpected();
    bad.external_effects[key] = 'SELECT 1;';
    assert.throws(() => parseExpectedExternalEffects(bad), /EXPECTED_EXTERNAL_EFFECTS_INVALID/);
  }
});

test('cold-check enforces strict integer cold_exports_executed, export graph link, and redacted rethrow', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../cold-check.mjs', import.meta.url), 'utf8');
  assert.match(source, /!Number\.isSafeInteger\(auditPayload\?\.cold_exports_executed\)/);
  assert.match(source, /COLD_EXTERNAL_EXPORT_NODE_COUNT/);
  assert.match(source, /COLD_EXTERNAL_EXPORT_LINK_MISSING/);
  assert.match(source, /knownSecretVariants/);
  assert.match(source, /throw Error\(state\.failure\)/);
});

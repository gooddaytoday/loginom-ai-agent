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
    /COLD_EXPORT_REEXECUTED/,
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
  assert.deepEqual(rows, { A: '10', B: '20', C: '7' });

  const calls = [];
  const fakeExec = (bin, argv, options) => {
    calls.push({ bin, argv, options });
    return 'A|5\nB|20\nC|7\n';
  };
  resetFirebirdDatabase({
    gbakBin: 'gbak',
    backupFile: '/tmp/dw.fbk',
    dbFile: '/tmp/dw.fdb',
    user: 'SYSDBA',
    password: 'secret-test-password',
    execFileSyncFn: fakeExec,
  });
  queryFirebirdIsql({
    isqlBin: 'isql',
    dbSpec: '127.0.0.1/3050:/tmp/dw.fdb',
    sql: 'SELECT k, v FROM t;\n',
    user: 'SYSDBA',
    password: 'secret-test-password',
    execFileSyncFn: fakeExec,
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].argv, ['-c', '-rep', '/tmp/dw.fbk', '/tmp/dw.fdb']);
  assert.equal(calls[0].options.env.ISC_USER, 'SYSDBA');
  assert.equal(calls[0].options.env.ISC_PASSWORD, 'secret-test-password');
  assert.ok(!calls[0].argv.join(' ').includes('secret-test-password'));

  assert.deepEqual(calls[1].argv, ['-q', '127.0.0.1/3050:/tmp/dw.fdb']);
  assert.equal(calls[1].options.input, 'SELECT k, v FROM t;\n');
  assert.equal(calls[1].options.env.ISC_PASSWORD, 'secret-test-password');
  assert.ok(!calls[1].argv.join(' ').includes('secret-test-password'));
});

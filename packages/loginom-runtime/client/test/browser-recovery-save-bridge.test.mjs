import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

// The nested suite took up to 99 seconds with 22 CPU stressors on mas3.
const saveRecoveryBudgetMs = 150_000;

test('the managed bridge preserves Save recovery, diagnostics and close targets', async () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = ['--experimental-test-module-mocks', '--test', '--test-reporter=tap',
    fileURLToPath(new URL('./support/browser-recovery-save-bridge.mjs', import.meta.url))];
  const result = await promisify(execFile)(process.execPath, args, { env, timeout: saveRecoveryBudgetMs })
    .catch(error => {
      const failure = error.killed ? `timed out after ${saveRecoveryBudgetMs} ms` : `failed (${error.signal ?? error.code ?? 'unknown'})`;
      assert.fail(`Save recovery subprocess ${failure}.\nstdout:\n${error.stdout ?? ''}\nstderr:\n${error.stderr ?? ''}`);
    });
  assert.match(result.stdout, /^# pass 34$/m, result.stdout + result.stderr);
  assert.match(result.stdout, /^# fail 0$/m);
});

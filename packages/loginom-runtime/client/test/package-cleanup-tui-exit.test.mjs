import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

test('interactive TUI exit preserves bridge and read-only preflight contract', async () => {
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  let result;
  try {
    result = await promisify(execFile)(
      process.execPath,
      ['--experimental-test-module-mocks', '--test', fileURLToPath(new URL('./support/package-cleanup-tui-exit.mjs', import.meta.url))],
      {env, timeout: 60000},
    );
  } catch (error) {
    assert.fail(String(error.stdout) + '\n' + String(error.stderr));
  }
  assert.match(result.stdout, /pass 3\b/);
  assert.match(result.stdout, /fail 0/);
});

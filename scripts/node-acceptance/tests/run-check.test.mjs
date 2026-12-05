import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

for (const [name, modules] of [
  ['run-check Python regression suite', ['test_run_check', 'test_run_check_build', 'test_catalog_delta']],
  ['Desktop read evidence Python regression suite', ['test_read_desktop_evidence']],
]) {
  test(name, () => {
    const result = spawnSync('python3', ['-B', '-m', 'unittest', ...modules, '-v'], {
      cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8', timeout: 60000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const run=promisify(execFile);
test('package cleanup preserves the bridge shutdown contract',async t=>{
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  const file=fileURLToPath(new URL('./support/package-cleanup-bridge.mjs',import.meta.url));
  // Real renderer stalls can overlap the mocked cases in a separate process.
  const groups=env.LOGINOM_DOCK_TEST_BROWSER
    ? [['--test-skip-pattern=^Chromium '],['--test-name-pattern=^Chromium ']]
    : [[]];
  const results=await Promise.allSettled(groups.map(options=>run(process.execPath,
    ['--experimental-test-module-mocks','--test','--test-reporter=tap',...options,file],{env,timeout:240000})));
  let passed=0;
  const stdout=results.map(result=>{
    if(result.status==='rejected'){
      const {message,stdout,stderr}=result.reason;
      assert.fail(`${message}\n${stdout}\n${stderr}`);
    }
    const output=result.value.stdout;
    const total=/^# tests ([1-9]\d*)$/m.exec(output)?.[1];
    assert.ok(total,'nested bridge test count is missing');
    assert.equal(/^# pass (\d+)$/m.exec(output)?.[1],total,'every nested bridge test must pass');
    assert.match(output,/^# fail 0$/m);
    passed+=Number(total);
    return output;
  }).join('\n');
  assert.match(stdout,/^ok \d+ - user-v1 Save inspection keeps its pending receipt through both delivery routes$/m);
  assert.match(stdout,/^ok \d+ - Desktop Save step distinguishes release pending, known preflight rejection and a lost document$/m);
  assert.match(stdout,/^ok \d+ - Save retains its receipt after a browser refusal before the read: package\.save_checkpoint$/m);
  assert.match(stdout,/^ok \d+ - normal shutdown leaves no stalled journal append behind after the audit deadline(?: # SKIP .*)?$/m);
  assert.equal(/^ok \d+ - Chromium managed cleanup with lazy menu:/m.test(stdout),Boolean(env.LOGINOM_DOCK_TEST_BROWSER));
  assert.equal(/^ok \d+ - Chromium conversation Close after confirmed Logout$/m.test(stdout),Boolean(env.LOGINOM_DOCK_TEST_BROWSER));
  t.diagnostic(`Nested bridge tests passed: ${passed}`);
});

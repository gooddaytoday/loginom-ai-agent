import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
test('package cleanup preserves the bridge shutdown contract',async t=>{
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  let result;
  try{result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--test','--test-reporter=tap',fileURLToPath(new URL('./support/package-cleanup-bridge.mjs',import.meta.url))],{env,timeout:240000});}
  catch(error){assert.fail(String(error.stdout)+'\n'+String(error.stderr));}
  const {stdout}=result;
  assert.match(stdout,/^ok \d+ - user-v1 Save inspection keeps its pending receipt through both delivery routes$/m);
  assert.match(stdout,/^ok \d+ - Desktop Save step distinguishes release pending, known preflight rejection and a lost document$/m);
  assert.match(stdout,/^ok \d+ - Save retains its receipt after a browser refusal before the read: package\.save_checkpoint$/m);
  assert.match(stdout,/^ok \d+ - normal shutdown leaves no stalled journal append behind after the audit deadline(?: # SKIP .*)?$/m);
  assert.equal(/^ok \d+ - Chromium managed cleanup with lazy menu:/m.test(stdout),Boolean(env.LOGINOM_DOCK_TEST_BROWSER));
  assert.equal(/^ok \d+ - Chromium conversation Close after confirmed Logout$/m.test(stdout),Boolean(env.LOGINOM_DOCK_TEST_BROWSER));
  const total=/^# tests ([1-9]\d*)$/m.exec(stdout)?.[1];
  const passed=/^# pass (\d+)$/m.exec(stdout)?.[1];
  assert.ok(total,'nested bridge test count is missing');
  assert.equal(passed,total,'every nested bridge test must pass');
  assert.match(stdout,/^# fail 0$/m);
  t.diagnostic(`Nested bridge tests passed ${passed}/${total}`);
});

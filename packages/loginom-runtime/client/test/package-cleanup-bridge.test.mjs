import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
test('package cleanup preserves the bridge shutdown contract',async()=>{
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  let result;
  try{result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--test',fileURLToPath(new URL('./support/package-cleanup-bridge.mjs',import.meta.url))],{env,timeout:300000});}
  catch(error){assert.fail(String(error.stdout)+'\n'+String(error.stderr));}
  const expectedPasses=env.LOGINOM_DOCK_TEST_BROWSER?267:237;
  assert.match(result.stdout,new RegExp('^(?:#|ℹ) pass '+expectedPasses+'$','m'));
  assert.match(result.stdout,/^(?:#|ℹ) fail 0$/m);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

test('an existing join takes another input although a column of its old key is gone',async()=>{
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const {stdout}=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--test','--test-reporter=tap',
  fileURLToPath(new URL('./support/join-lost-key.mjs',import.meta.url))],{env,timeout:30000});
 assert.match(stdout,/^# pass 15$/m);assert.match(stdout,/^# fail 0$/m);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

test('a submodel configured by a step is read with the columns its own run shows',async()=>{
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const {stdout}=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--test','--test-reporter=tap',
  fileURLToPath(new URL('./support/supernode-output-read.mjs',import.meta.url))],{env,timeout:30000});
 assert.match(stdout,/^# pass 4$/m);assert.match(stdout,/^# fail 0$/m);
});

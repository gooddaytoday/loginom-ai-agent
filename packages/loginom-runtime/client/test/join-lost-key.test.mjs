import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

for(const [type,count] of [['join',18],['enrich',5]])
test('an existing '+type+' takes another input although a column of its old key is gone',async()=>{
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const {stdout}=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--test','--test-reporter=tap',
  fileURLToPath(new URL('./support/'+type+'-lost-key.mjs',import.meta.url))],{env,timeout:30000});
 assert.match(stdout,new RegExp('^# pass '+count+'$','m'));assert.match(stdout,/^# fail 0$/m);
});

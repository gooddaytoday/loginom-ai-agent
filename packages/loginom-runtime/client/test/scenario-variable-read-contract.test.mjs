import test from 'node:test';
import assert from 'node:assert/strict';
import * as contract from '../lib/node-read-contract.mjs';

test('scenario variable reads admit exact names and use only package and local ports',()=>{
 assert.equal(typeof contract.scenarioVariableReadPlan,'function');
 const plan=contract.scenarioVariableReadPlan;
 assert.deepEqual(plan(0,['AreaTag']),{ports:[4,3],names:['areatag']});
 assert.deepEqual(plan(3,['PackageName']),{ports:[3],names:['packagename']});
 assert.deepEqual(plan(4,['AreaTag']),{ports:[4],names:['areatag']});
 assert.deepEqual(plan(0,['UserName','SessionGuid','RequestId','ProductVersion','ProductEdition']),
  {ports:[4,3],names:['username','sessionguid','requestid','productversion','productedition']});
 for(const [port,names] of [[0,undefined],[0,[]],[1,['AreaTag']],[2,['AreaTag']],[3,[]],[4,[]],
  [0,['*']],[4,['a','A']]])
  assert.equal(plan(port,names),null);
});

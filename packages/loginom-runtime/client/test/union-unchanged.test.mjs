import test from 'node:test';
import assert from 'node:assert/strict';
import {nodeApplyInputSchema} from '../lib/node-api.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';

const handlers=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'}).nodeApplyHandlers;
const wf={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const unchanged=()=>({operation_id:'union-unchanged',contract_revision:'1.0.0',document_id:'doc',workflow_ref:wf,
 target:{kind:'existing',type:'transform.union_data',ref:{document_id:'doc',workflow_id:'wf',node_id:'union'}},
 inputs:[],mode:'append_all',parameters:{},mappings:[],finish:'execute',read:{ports:[0],sample_rows:10,require_exact_numbers:true},
 budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
const accepted=r=>{validateActionParameters(nodeApplyInputSchema,r);validateNodeApplyRequest(r,handlers);};
const full=()=>({prefixes:{enabled:false,name:'Union',label:'Объединение'},tables:[{port:1,fields:[{source:'A',main:'A'}]}]});

test('existing Union with parameters:{} is admitted and takes the unchanged-transform path',()=>{
 const r=unchanged();assert.doesNotThrow(()=>accepted(r));assert.equal(isUnchangedTransformExecution(r),true);
 assert.equal(isUnchangedTransformExecution({...r,read:{...r.read,ports:[0]}}),true);
});
test('Union parameters:{} guards: only existing + execute + no inputs/mappings/variable_inputs/bindings',()=>{
 for(const [name,change] of Object.entries({
  new_target:r=>{r.target={kind:'new',type:'transform.union_data',label:'U',position:{x:1,y:1}};r.inputs=[0,1].map(input=>({input,output:0,source:{document_id:'doc',workflow_id:'wf',node_id:'s'+input}}));},
  inputs:r=>{r.inputs=[{input:1,output:0,source:{document_id:'doc',workflow_id:'wf',node_id:'s'}}];},
  mappings:r=>{r.mappings=[{direction:'output',port:0,autosync:false}];},
  done:r=>{r.finish='done';r.read.ports=[];},
  close:r=>{r.finish='close';r.read.ports=[];},
  variable_inputs:r=>{r.variable_inputs=[{}];},
  bindings:r=>{r.bindings=[{}];},
  partial_auto_match:r=>{r.parameters={auto_match:'name_type'};},
  partial_tables:r=>{r.parameters={tables:full().tables};},
  partial_prefixes:r=>{r.parameters={prefixes:full().prefixes};},
 })){
  const r=unchanged();change(r);
  assert.equal(isUnchangedTransformExecution(r),false,name+' predicate');
  assert.throws(()=>accepted(r),undefined,name+' validation');
 }
});
test('Union parameters:{} is refused for other modes and empty read',()=>{
 for(const change of [r=>r.mode='distinct',r=>r.read.ports=[],r=>r.read.ports=[0,1]]){
  const r=unchanged();change(r);assert.throws(()=>accepted(r));
 }
});
test('full Union reconfiguration of an existing node still validates and is not an unchanged run',()=>{
 const r=unchanged();r.parameters=full();
 r.inputs=[0,1].map(input=>({input,output:0,source:{document_id:'doc',workflow_id:'wf',node_id:'s'+input}}));
 assert.doesNotThrow(()=>accepted(r));assert.equal(isUnchangedTransformExecution(r),false);
 const e=unchanged();e.parameters=full();assert.doesNotThrow(()=>accepted(e));assert.equal(isUnchangedTransformExecution(e),false);
});

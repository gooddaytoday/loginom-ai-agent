import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateApplyActivationMode} from '../lib/node-activation-mode.mjs';
import {buildNodeReadRequest,nodeReadHandler} from '../lib/node-read-contract.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'sonn'};

test('evaluateApplyActivationMode guards SONN apply against retraining',()=>{
 assert.equal(evaluateApplyActivationMode({verified:true,own_mode:'always_run',is_submodel:true},{navigation_path:[{},{}]}).safe_for_apply,true);
 assert.equal(evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:false},{navigation_path:[{}]}).safe_for_apply,true);
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'always_teach',is_submodel:false},{navigation_path:[{}]}),e=>e.code==='NODE_APPLY_ALWAYS_TEACH');
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:true},{navigation_path:[{}]}),e=>e.code==='NODE_APPLY_ACTIVATION_MODE_UNSAFE');
});

test('released SONN read preserves ports 0 and 1 without Execute',()=>{
 const phases=['configure','node_finish','output_mapping','finish'];
 const req={contract_revision:'1.0.0',document_id:'doc',finish:'execute',
  target:{kind:'existing',type:'datamining.sonn',ref:node},
  workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'s',label:'Scenario'}]},
  read:{ports:[0,1],sample_rows:10,require_exact_numbers:true}};
 const released={parameters:req,outcome:{status:'FAILED',cleanup_complete:true,output:{
  operation_id:'sonn-op',pending_phase:null,checkpoint_kind:'local_node_released',released_phase:'read',
  node,cleanup_complete:true,execution:{status:'completed',execution_id:'exec'},
  configuration:{status:'applied',readback:{
   kind:'sonn',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node,
   receipt_ids:phases.map(p=>'sonn-op:'+p),
  }},
  phases:[...phases,'execute'].map(p=>({phase:p,status:'verified',receipt_id:'sonn-op:'+p})),
 }}};
 const read=buildNodeReadRequest({operation_id:'reread',source_operation_id:'sonn-op'},released);
 assert.equal(read.parameters.source_execution_id,'exec');
 assert.equal(read.parameters.observed_schema,true);
 assert.deepEqual(read.read.ports,[0,1]);
 nodeReadHandler({}).validate(read.parameters,read.mode,read);
 assert.throws(()=>buildNodeReadRequest({operation_id:'br',source_operation_id:'op:br1'},{
  kind:'browser_recovery',status:'continuable',facts:['node_released_on_quiet_graph'],
  node,execution:{status:'completed'},request:req,
 }),/original released SONN operation/);
});

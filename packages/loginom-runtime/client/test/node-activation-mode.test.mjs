import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateApplyActivationMode,verifyApplyActivationMode} from '../lib/node-activation-mode.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'clope'};

test('evaluateApplyActivationMode enforces own and inherited safety rules',()=>{
 assert.deepEqual(evaluateApplyActivationMode({verified:true,own_mode:'always_run',is_submodel:true},{navigation_path:[{},{ }]}),
  {verified:true,own_mode:'always_run',is_submodel:true,safe_for_apply:true});
 assert.deepEqual(evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:false},{navigation_path:[{}]}),
  {verified:true,own_mode:'command_line',is_submodel:false,safe_for_apply:true});
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'always_teach',is_submodel:false},{navigation_path:[{}]}),
  error=>error.code==='NODE_APPLY_ALWAYS_TEACH');
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:true},{navigation_path:[{}]}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNSAFE');
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:null},{navigation_path:[{}]}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNSAFE');
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:'command_line',is_submodel:false},{navigation_path:[{},{}]}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNSAFE');
 assert.throws(()=>evaluateApplyActivationMode({verified:false,reason:'missing'},{navigation_path:[{}]}),
  error=>error.code==='NODE_APPLY_ACTIVATION_MODE_UNVERIFIED');
});

function fakeChannel({own_mode='command_line',is_submodel=false,menuPresent=true}={}){
 let stage='graph';
 const actions=[];
 const snapshot=({readActivationMode}={})=>({
  prepared_node_context:{verified:true,surface:'graph',tid:'n1',...node},
  wizard:{status:'absent'},
  ...(readActivationMode&&stage==='dialog'?{node_activation_mode:{verified:true,own_mode,is_submodel}}:{}),
  ui:{
   dialogs:stage==='dialog'?[{tid:'ConfigureBatchProcModesForm'}]:[],
   elements:stage==='graph'
    ?[{tid:'n1',ref:'body',graph_node:{part:'body'},allowed_actions:['right_click']}]
    :stage==='menu'
     ?(menuPresent?[{tid:'mn;mniNodeBatchMode',ref:'batch',allowed_actions:['click']}]:[])
     :[{tid:'ConfigureBatchProcModesForm;btnCancel',ref:'cancel',allowed_actions:['click']}],
  },
 });
 return {
  actions,
  async observe(options){
   const s=snapshot(options);
   assert.equal(options.ready(s),true,'unexpected unready state in '+options.condition);
   return s;
  },
  async perform(options){
   const s=snapshot(options);
   const action=options.resolve(s);
   actions.push(action);
   if(action.verb==='right_click')stage='menu';
   else if(action.ref==='batch')stage='dialog';
   else if(action.ref==='cancel')stage='graph';
  },
 };
}

test('verifyApplyActivationMode cancels the modal before returning or refusing',async()=>{
 const ok=fakeChannel({own_mode:'always_run',is_submodel:true});
 const proof=await verifyApplyActivationMode(ok,node,{navigation_path:[{},{}]});
 assert.equal(proof.safe_for_apply,true);
 assert.deepEqual(ok.actions.map(a=>a.verb==='right_click'?'right_click':a.ref),['right_click','batch','cancel']);

 const teach=fakeChannel({own_mode:'always_teach',is_submodel:false});
 await assert.rejects(()=>verifyApplyActivationMode(teach,node,{navigation_path:[{}]}),
  error=>error.code==='NODE_APPLY_ALWAYS_TEACH');
 assert.deepEqual(teach.actions.map(a=>a.verb==='right_click'?'right_click':a.ref),['right_click','batch','cancel']);
});

test('inspectNodeTarget keeps interrupted CLOPE settings inspection incomplete and unresumable',async()=>{
 const {inspectNodeTarget}=await import('../lib/node-target.mjs');
 const graph={complete:true,document_id:'doc',workflow_ref:{workflow_id:'wf'},nodes:[{ref:node,type:'datamining.clope',locked:false,inputs:[0],outputs:[0,1]}],links:[],variable_links:[],foreign_links:[],rest_connection_links:[]};
 const operation={id:'op',targetPhase:{targetId:'clope',last_graph:graph,clope_inspection_pending:true,receipts:[],pending:null,completed:false}};
 const result=await inspectNodeTarget({
  request:{document_id:'doc',workflow_ref:{workflow_id:'wf'},target:{kind:'existing',type:'datamining.clope',ref:node},inputs:[]},
  operation,
  adapter:{observe:async()=>structuredClone(graph)},
  record:async event=>event,
  deadline:Date.now()+5000,
 });
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.resume_available,false);
 assert.equal(result.phase,'target_incomplete');
});

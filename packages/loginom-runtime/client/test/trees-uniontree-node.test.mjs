import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {nodeApplyInputSchema} from '../lib/node-api.mjs';
import {configureUnionTree} from '../lib/trees-uniontree-node.mjs';
import {buildNodeReadRequest,nodeReadHandler} from '../lib/node-read-contract.mjs';

const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const workflow_ref={workflow_id:'wf',prefix:'MF;TF',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',
 navigation_path:[{tid:'root',label:'Scenario'}]};
const request={
 operation_id:'union',contract_revision:'1.0.0',document_id:'doc',workflow_ref,
 target:{kind:'new',type:'trees.union'},mode:'concatenate',parameters:{},mappings:[],
 inputs:[{source:ref('user'),output:0,input:0},{source:ref('client'),output:0,input:1}],
 finish:'execute',read:{ports:[0],sample_rows:0,require_exact_numbers:true},
 budgets:{configure_ms:10000,execute_ms:10000,total_ms:20000},
};

test('UnionTree is published as the concatenate-only native handler',()=>{
 const support=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
 const handler=support.nodeApplyHandlers.get('trees.union');
 assert.deepEqual(handler?.modes,['concatenate']);
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyInputSchema);
 assert.equal(validate(request).valid,true);
 handler.validate(request.parameters,request.mode,request);
 for(const change of [
  {mode:'first_active'},{parameters:{autosync:false}},{inputs:request.inputs.slice(0,1)},
  {mappings:[{direction:'output',port:0,autosync:false}]},{read:{ports:[1]}},
 ])assert.throws(()=>handler.validate(change.parameters??request.parameters,change.mode??request.mode,{...request,...change}),/UnionTree/);
});

function unionTreeWizard(inputCount,changeRadios=radios=>radios){
 const owner={...ref('union'),verified:true,surface:'wizard',tid:'MF;TF;WizrdMCF'};
 const transitions=['tree_input_mapping','tree_union_joined',...(inputCount===3?['tree_union_extra']:[]),'tree_union','tree_output_mapping','done'];
 const actions=[];
 let stage=0,concat=inputCount===2;
 const snapshot=()=>{
  const radios=[['rbConcatAllActive',concat],['rbSelectFirstActive',!concat]].flatMap(([name,checked])=>{
   const tid=owner.tid+';UnionTreeWizard;'+name;
   return [
    {tid:tid+';InputEl',ref:name+'-input',check_state:{kind:'radio',checked:false,indeterminate:false,source:'native'},allowed_actions:['set_checked']},
    {tid:tid+';DisplayEl',ref:name+'-display',
     check_state:{kind:'radio',checked,indeterminate:false,source:'loginom_ext',owner_ref:name+'-owner'},allowed_actions:['set_checked']},
   ];
  });
  const [concatInput,concatDisplay,,firstDisplay]=radios;
  return {prepared_node_context:owner,wizard:{stage:transitions[stage],root_tid:owner.tid},
   ui:{elements:[{tid:owner.tid+';btnNext',ref:'next',allowed_actions:['wizard_step']},
    ...(transitions[stage]==='tree_union'?changeRadios(radios,{concatInput,concatDisplay,firstDisplay}):[])]}};
 };
 const channel={async observe(options){const state=snapshot();assert.ok(options.ready(state));return state;},
  async perform(options){const state=snapshot();assert.ok(options.ready(state));assert.deepEqual(options.identity(state),owner);
   const action=options.resolve(state);actions.push(action);
   if(action.verb==='set_checked'){assert.equal(action.ref,'rbConcatAllActive-display');concat=action.checked;}
   else{assert.equal(action.expected_stage,transitions[++stage]);}
  }};
 return {actions,channel,transitions};
}

for(const inputCount of [2,3])test('UnionTree follows its native wizard cards with '+inputCount+' bound inputs',async()=>{
 const {actions,channel,transitions}=unionTreeWizard(inputCount);
 const result=await configureUnionTree(channel,inputCount);
 assert.equal(result.configuration.mode,'concatenate');
 assert.equal(result.validation.status,'accepted_by_loginom_next');
 assert.deepEqual(actions.filter(a=>a.verb==='wizard_step').map(a=>a.expected_stage),transitions.slice(1));
 assert.equal(actions.filter(a=>a.verb==='set_checked').length,inputCount===2?0:1);
});

test('UnionTree refuses ambiguous or unverified mode controls before acting on the mode card',async()=>{
 for(const [fault,change] of [
  ['native input alone',(radios,{concatDisplay})=>radios.filter(e=>e!==concatDisplay)],
  ['duplicate display',(radios,{concatDisplay})=>[...radios,{...concatDisplay,ref:'duplicate-display',check_state:undefined}]],
  ['duplicate native input',(radios,{concatInput})=>[...radios,{...concatInput,ref:'duplicate-input'}]],
  ['unverified display',(radios,{concatDisplay})=>{concatDisplay.check_state.source='aria';return radios;}],
  ['unverified owner',(radios,{concatDisplay})=>{delete concatDisplay.check_state.owner_ref;return radios;}],
  ['mixed display',(radios,{concatDisplay})=>{concatDisplay.check_state.indeterminate=true;return radios;}],
  ['same owner for both options',(radios,{concatDisplay,firstDisplay})=>{
   firstDisplay.check_state.owner_ref=concatDisplay.check_state.owner_ref;return radios;
  }],
  ['both selected',(radios,{firstDisplay})=>{firstDisplay.check_state.checked=true;return radios;}],
  ['neither selected',(radios,{concatDisplay})=>{concatDisplay.check_state.checked=false;return radios;}],
 ]){
  const {actions,channel}=unionTreeWizard(2,change);
  await assert.rejects(configureUnionTree(channel,2),/UnionTree mode (?:cannot be verified|is ambiguous)/,fault);
  assert.deepEqual(actions.map(action=>action.expected_stage),['tree_union_joined','tree_union'],fault);
 }
});

test('UnionTree refuses Next if both modes appear selected after the concat action',async()=>{
 const {actions,channel}=unionTreeWizard(3,(radios,{concatDisplay,firstDisplay})=>{
  if(concatDisplay.check_state.checked)firstDisplay.check_state.checked=true;
  return radios;
 });
 await assert.rejects(configureUnionTree(channel,3),/UnionTree mode is ambiguous/);
 assert.deepEqual(actions.map(action=>action.verb),['wizard_step','wizard_step','wizard_step','set_checked']);
});

test('UnionTree reread is scoped to the verified root array, port and completed execution',()=>{
 const node=ref('union');
 const schema=[
  {path:'',name:'user',label:'User',type:'object',is_container:true,is_array:true},
  {path:'/a/name',name:'name',label:'Name',type:'string'},
  {path:'/b/name',name:'name',label:'Name',type:'string'},
 ];
 const configuration={status:'applied',readback:{kind:'union_tree',output_port_guid:'union-result',node,
  scope:'observed_before_verified_finish',values_are:'observed_ui_values',receipt_ids:['union:finish','union:output_mapping']}};
 const port={port:0,port_kind:'tree',port_guid:'union-result',execution_id:'exec',sample_complete:true,tree:{schema,complete:true}};
 const source={parameters:request,outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{node,configuration,cleanup_complete:true,
  execution:{status:'completed',execution_id:'exec'},output:{ports:[port]},
  phases:configuration.readback.receipt_ids.map(receipt_id=>({receipt_id,phase:receipt_id.split(':')[1],status:'verified'}))}}};
 const read=buildNodeReadRequest({operation_id:'read',source_operation_id:'union'},source);
 assert.deepEqual(read.parameters.schemas,[{port:0,schema,port_guid:'union-result',source_execution_id:'exec'}]);
 nodeReadHandler({}).validate(read.parameters,read.mode,read);
 assert.throws(()=>buildNodeReadRequest({operation_id:'read',source_operation_id:'union',execution:'execute'},source),/UnionTree rereads/);

 const released={
  parameters:{...request,mode:'concatenate',finish:'execute',target:{kind:'existing',type:'trees.union',ref:node}},
  outcome:{status:'FAILED',cleanup_complete:true,output:{
   operation_id:'union',pending_phase:null,checkpoint_kind:'local_node_released',released_phase:'read',
   node,cleanup_complete:true,execution:{status:'completed',execution_id:'exec'},
   configuration:{status:'applied',readback:{
    kind:'union_tree',mode:'concatenate',output_port_guid:'union-result',node,
    scope:'observed_before_verified_finish',values_are:'observed_ui_values',
    receipt_ids:['configure','node_finish','output_mapping','finish'].map(phase=>'union:'+phase),
   }},
   phases:['configure','node_finish','output_mapping','finish','execute'].map(phase=>({
    phase,status:'verified',receipt_id:'union:'+phase,
   })),
  }},
 };
 const releasedRead=buildNodeReadRequest({operation_id:'reread',source_operation_id:'union'},released);
 assert.equal(releasedRead.parameters.source_execution_id,'exec');
 assert.equal(releasedRead.parameters.observed_schema,true);
 assert.equal(releasedRead.read.require_exact_numbers,true);
 assert.deepEqual(releasedRead.parameters.schemas,[{port:0,schema:null,port_guid:'union-result',source_execution_id:'exec'}]);
 nodeReadHandler({}).validate(releasedRead.parameters,releasedRead.mode,releasedRead);

 assert.equal(read.read.require_exact_numbers,true);
 assert.throws(()=>buildNodeReadRequest({operation_id:'recover',source_operation_id:'browser'},{
  kind:'browser_recovery',status:'continuable',facts:['node_released_on_quiet_graph'],
  node,execution:{status:'completed'},request:released.parameters,
 }),/original released UnionTree operation/);
 const recovered=buildNodeReadRequest({operation_id:'recover',source_operation_id:'browser'},{
  kind:'browser_recovery',status:'continuable',facts:['node_released_on_quiet_graph'],
  node,request:released.parameters,
 });
 assert.equal(recovered.read.require_exact_numbers,true);
 nodeReadHandler({}).validate(recovered.parameters,recovered.mode,recovered);
});

test('UnionTree existing_read_refusal points to dock_node_apply concatenate instead of dock_node_read execute',async()=>{
 const {applyNode}=await import('../lib/node-apply.mjs');
 const {nodeReadHandler}=await import('../lib/node-read-contract.mjs');
 const node=ref('union');
 const readReq={operation_id:'stale-read',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:request.workflow_ref,target:{kind:'existing',type:'trees.union',ref:node},
  inputs:[],mode:'read_existing_output',parameters:{source_operation_id:'union',execution_policy:'existing',
   schemas:[{port:0,port_guid:'union-result',source_execution_id:'old-exec',
    schema:[{path:'',name:'user',label:'User',type:'object',is_container:true,is_array:true}]}]},
  mappings:[],finish:'done',read:{ports:[0],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const handlers=new Map([['trees.union',nodeReadHandler({revision:'union-tree-concatenate-v1'})]]);
 const error=Object.assign(Error('The UnionTree execution is no longer the current completed execution.'),{code:'NODE_OUTPUT_NOT_FRESH'});
 error.nodePhaseRefusal={phase:'source',status:'FAILED',effect_possible:false,cleanup_complete:true,
  verification:'existing_output_read_only',node};
 const res=await applyNode({request:readReq,operation:{id:'stale-read',parameters:readReq},handlers,
  record:async e=>e,drivers:{
   prepareTarget:async()=>({verified:true,cleanup_complete:true,effect_possible:false,node}),
   verifySource:async()=>{throw error;},
  }});
 assert.equal(res.next_step?.tool,'dock_node_apply');
 assert.match(res.next_step?.instruction??'',/mode:"concatenate"/);
 assert.match(res.next_step?.instruction??'',/Do not pass execution:"execute" to dock_node_read/);

 const readError=Object.assign(Error('The UnionTree execution is no longer the current completed execution.'),{code:'NODE_OUTPUT_NOT_FRESH'});
 readError.nodePhaseRefusal={phase:'read',status:'FAILED',effect_possible:false,cleanup_complete:true,
  verification:'existing_output_read_only',node};
 const readRes=await applyNode({request:{...readReq,operation_id:'stale-read-2'},operation:{id:'stale-read-2',parameters:readReq},handlers,
  record:async e=>e,drivers:{
   verifySource:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   prepareTarget:async()=>({verified:true,cleanup_complete:true,effect_possible:false,node}),
   finishGraph:async()=>({verified:true,cleanup_complete:true,effect_possible:false,mode:'done',settings_applied:false,execution_started:false,execution_id:'old-exec'}),
   waitExecution:async()=>({verified:true,cleanup_complete:true,status:'completed',execution_id:'old-exec'}),
   readOutput:async()=>{throw readError;},
  }});
 assert.equal(readRes.next_step?.tool,'dock_node_apply');
 assert.match(readRes.next_step?.instruction??'',/mode:"concatenate"/);
 assert.match(readRes.next_step?.instruction??'',/Do not pass execution:"execute" to dock_node_read/);
});

test('UnionTree browserRecoveryBasis omits manual execute on repeated finish failure',async()=>{
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const node=ref('union');
 const baseReq={contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:request.workflow_ref,target:{kind:'existing',type:'trees.union',ref:node},
  inputs:[],mode:'concatenate',parameters:{},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const events=[];
 const ok=value=>({verified:true,cleanup_complete:true,...value});
 const proved=ok({node_context:{verified:true,surface:'graph',locked:false,...node},cleanup:{}});
 const handler={revision:'union-tree-concatenate-v1',modes:['concatenate'],validate(){},configure:async()=>ok({})};
 const runtime=createActionRuntime({
  pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,browserRecovery:true,
  execute:async()=>({}),
  nodeTargetAdapterFactory:()=>({observe:async()=>({complete:true,interaction_ready:true,document_id:'doc',workflow_ref:request.workflow_ref,
   nodes:[{ref:node,type:'trees.union',locked:false,inputs:[0,1],input_kinds:['tree','tree'],outputs:[0],output_kinds:['tree'],
    tree_input_ports:[{port:0,native_index:0,port_guid:'in-0'},{port:1,native_index:1,port_guid:'in-1'}],
    tree_output_ports:[{port:0,native_index:0,port_guid:'out-0'}]}],
   links:[],variable_links:[],foreign_links:[],rest_connection_links:[]}),
   preflight:async()=>{},verifyWorkflow:async()=>ok({status:'SUCCEEDED',effect_possible:false,document_id:'doc',workflow_ref:request.workflow_ref})}),
  nodeApplyHandlers:new Map([['trees.union',handler]]),
  nodeApplyDriverFactory:()=>({
   verifySource:async()=>ok({}),
   prepareTarget:async()=>ok({node}),
   mapPorts:async()=>ok({}),
   openWizard:async()=>ok({}),
   configureCalculator:async()=>ok({configuration:{verified:true,kind:'union_tree',mode:'concatenate',node_context:node},validation:{status:'accepted_by_loginom_next'}}),
   finish:async()=>{throw Error('finish boom');},
   finishGraph:async()=>{throw Error('finish boom');},
   waitExecution:async()=>ok({status:'completed',execution_id:'e'}),
   readOutput:async()=>ok({status:'complete',execution_id:'e',evidence_ref:'r',ports:[]}),
   releasePendingPhases:[],
   releasePending:async()=>proved,
   recoveryReleasePending:async()=>proved,
   verifyContinuation:async()=>false,
  }),
  onRecord:async e=>{events.push(e);return structuredClone(e);},
 });
 // First op fails in finish and is released through browser recovery (populates recoveredSteps).
 runtime.startNodeApply({...baseReq,operation_id:'union-br-1'});
 await runtime.waitNodeApply('union-br-1',{timeoutMs:5000});
 const basis1=runtime.browserRecoveryBasis('union-br-1');
 assert.equal((await runtime.browserRecoveryHandoff('union-br-1')).stopped,true);
 const v1=await runtime.verifyBrowserRecovery({operationId:'union-br-1',step:basis1.step,attested:{actions_performed:['Returned to the scenario graph']}});
 assert.equal(v1.status,'continuable',JSON.stringify(v1));
 // Second op hits the same finish failure -> REPEATED_PHASE_FAILURE.
 runtime.startNodeApply({...baseReq,operation_id:'union-br-2'});
 await runtime.waitNodeApply('union-br-2',{timeoutMs:5000});
 const basis2=runtime.browserRecoveryBasis('union-br-2');
 assert.equal(basis2.reason,'REPEATED_PHASE_FAILURE');
 assert.doesNotMatch(basis2.goal.required_result,/and the node executed/);
 await runtime.closeNodeOperations();
});

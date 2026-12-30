import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {readVariableRecords} from '../../lib/node-output-context.mjs';
import {decodePortCell} from '../../lib/node-port-output.mjs';

const type='datamining.neural_net_class';
const profile=process.argv[2];
const summaryProfiles={
 'summary-only':{input:['X','Y'],output:['X','Y']},
 'summary-native-request-order':{input:['Y','X'],output:['Y','X']},
 'summary-wrong-order':{input:['X','Y'],output:['Y','X'],refused:true},
};
const summaryProfile=summaryProfiles[profile];
const nativePredictors=summaryProfile?.input??['X','Y'];
const refusals={'hidden-layer':/saved.*hidden layers/i,normalization:/saved.*normalization/i,roles:/saved roles/i,tuning:/saved.*automatic tuning/i};
const node={document_id:'doc',workflow_id:'wf',node_id:'neural'};
const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
 navigation_path:[{tid:'scenario',label:'Scenario'}]};
const request={operation_id:'neural-apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
 target:{kind:'existing',type,ref:node},inputs:[],mode:'apply',
 parameters:{neural_net:{input_fields:summaryProfile?['Y','X']:['X','Y'],target_field:'Class'}},mappings:[],finish:'execute',
 read:{ports:[],...(summaryProfile?{variable_ports:[0]}:{}),sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:60000}};
const tid='MF;TF-1;Graph;Neural',root='MF;TF-1;WizrdMCF';
const opening={node:{node_label:'Neural'},workflow_path:workflow.navigation_path};
const owner={status:'observed',node:{tid:'scenario>Neural',label:'Neural'},path:[...workflow.navigation_path,{},{}]};
const roles=[
 ...nativePredictors.map((name,index)=>({index,name,label:name,type:'real',data_kind:'Непрерывный',usage_type:3})),
 {index:2,name:'Class',label:'Class',type:'string',data_kind:'Дискретный',usage_type:4},
];
if(profile==='roles')roles[0].usage_type=0;
const processReceipt={verified:true,cleanup_complete:true,owner_verified:true,status:'completed',execution_id:'doc:root:execution',
 process_id:'execution.child',process_record_id:'child'};
const predictorStatistics={
 X:['GTest_X','GTestDF_X','GTestPValue_X','MutualInf_X'],
 Y:['GTest_Y','GTestDF_Y','GTestPValue_Y','MutualInf_Y'],
};
const summaryNames=['TotalSamples','TotalSelectedSamples','TrainSamples','TrainRMSError','TrainClsErrorPercentage','TrainAvgCE',
 ...(summaryProfile?.output??[]).flatMap(name=>predictorStatistics[name])];

const receipt={status:'SUCCEEDED',cleanup_complete:true,action_key:'ui.act',action_revision:'1',
 operation_id:'graph-execute',output:{gesture_applied:true}};
const closeText='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет';
let stage=null,confirmation=false;
const actions=[];
const element=(tid,verb,info={})=>({tid,ref:tid,allowed_actions:[verb],...info});
const nativeFields=values=>({verified:true,fields:Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{value}]))});

function snapshot(){
 const graph=[element(tid,'click',{graph_node:{part:'body'},interaction:{state:'point_observed'}}),
  element(tid+';Setting','begin_wizard',{wizard_open:opening})];
 const controls=confirmation?[
  element('msgbox;tlb;yes','click',{label:'Да',signature:{dialog_ref:'confirm'}}),
  element('msgbox;tlb;no','click',{label:'Нет',signature:{dialog_ref:'confirm'}}),
 ]:[element(root+';btnNext','wizard_step'),element(root+';btnClose','click')];
 const logistic={
  input_mapping:{fields:roles},
  normalization:{fields:roles.map(field=>({...field,norm_type:field.type==='real'?(profile==='normalization'?5:0):2}))},
  learn_partition:{values:{sampling:0,train:100,test:0,validation:0},switches:{train:false,test:false}},
 }[stage];
 const neural={
  learn_partition:{seed:2026},
  neural_class_training:{layers:profile==='hidden-layer'?'1 скрытый слой':'Без скрытых слоёв',restarts:1,regularization:0.001,max_epochs:500,continue_training:false},
  neural_class_tuning:{tune_structure:false,tune_regularization:profile==='tuning'},
 }[stage];
 return {prepared_node_context:{...node,tid,verified:true,locked:false,surface:stage?'wizard':'graph'},
  wizard:stage?{status:'observed',root_tid:root,root_ref:'wizard',owner_context:owner,stage}:{status:'absent'},
  ui:{elements:stage?controls:graph,dialogs:confirmation?[{ref:'confirm',title:'Подтвердить',text:closeText}]:[],masks:[]},
  node_outputs:{verified:true,node_selected:true},node_processes:{verified:true},
  ...(logistic?{node_logregression:{verified:true,...logistic}}:{}),
  ...(neural?{node_neural_class:nativeFields(neural)}:{})};
}

const procedure=await import('../../lib/node-procedure.mjs');
mock.module(new URL('../../lib/node-procedure.mjs',import.meta.url),{namedExports:{...procedure,
 createNodeProcedure:()=>({
  async readVariablePort({port,execution}){
   assert.equal(stage,null);
   assert.equal(port,0);
   assert.deepEqual(execution,processReceipt);
   const items=summaryNames.map((Name,Index)=>{
    const integer=Index<3||Name.startsWith('GTestDF_');
    return {isModel:true,data:{ID:Index,Index,Name,DisplayName:Name,DataType:integer?4:3,ValueVariant:integer?36:0.1}};
   });
   const store={complete:true,loadCount:1,isLoading:()=>false,getData:()=>({items}),
    getCount:()=>items.length,getTotalCount:()=>items.length};
   return {verified:true,cleanup_complete:true,output:{...readVariableRecords(store,'preview',decodePortCell),
    port,kind:'variables',native_source:'VariablesForm',source:'execution',fresh:true,execution_id:execution.execution_id,
    port_guid:'summary',read_id:'summary-read',freshness_basis:'completed_execution_variables_preview'}};
  },
  async observe({condition,ready}){
   const state=snapshot();
   assert.ok(ready(state),condition);
   return state;
  },
  async perform({condition,ready,resolve}){
   const state=snapshot();
   assert.ok(ready(state),condition);
   const action=resolve(state);
   if(action.verb==='begin_wizard'){
    actions.push('Open');stage='input_mapping';
   }else if(action.verb==='wizard_step'){
    assert.equal(action.ref,root+';btnNext');stage=action.expected_stage;
   }else if(action.verb==='click'&&action.ref===root+';btnClose'){
    actions.push('Close');confirmation=true;
   }else if(action.verb==='confirm_wizard_close'){
    actions.push('Confirm Cancel');
    if(profile==='unconfirmed-cancel')throw Error('Cancellation receipt lost');
    stage=null;confirmation=false;
   }else{
    assert.deepEqual(action,{verb:'click',ref:tid});
   }
   return receipt;
  },
 })}});
const execution=await import('../../lib/node-execution-procedure.mjs');
mock.module(new URL('../../lib/node-execution-procedure.mjs',import.meta.url),{namedExports:{...execution,
 createNodeExecutionProcedure:()=>({
  async prepare(){},
  async launchGraph(){
   assert.equal(stage,null);
   actions.push('Execute');
   return {verified:true,launch_gesture_verified:true,receipt};
  },
  async identify(){return {node,execution_id:processReceipt.execution_id};},
  async waitCompleted(){return processReceipt;},
 }),
 trainConfiguredNode(){assert.fail('Apply requested native training');},
}});

const {applyNode}=await import('../../lib/node-apply.mjs');
const {createCandidateNodeSupport}=await import('../../lib/node-support.mjs');
const support=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
const record=async event=>structuredClone(event);
const operation={id:request.operation_id,parameters:request};
const drivers=support.nodeApplyDriverFactory({operation,onRecord:record,now:Date.now,receiptOptions:()=>({})});
const result=await applyNode({request,operation,handlers:support.nodeApplyHandlers,record,drivers:{
 ...drivers,prepareTarget:async()=>({verified:true,cleanup_complete:true,effect_possible:false,node}),
}});
if(profile==='unconfirmed-cancel'){
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.pending_phase,'output_mapping');
 assert.deepEqual(actions,['Open','Close','Confirm Cancel']);
}else if(refusals[profile]){
 assert.equal(result.status,'FAILED',JSON.stringify({error:result.error,actions}));
 assert.match(result.error.message,refusals[profile]);
 assert.equal(result.cleanup_complete,true);
 assert.equal(result.pending_phase,null);
 assert.deepEqual(actions,['Open','Close','Confirm Cancel']);
}else if(summaryProfile?.refused){
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.execution.status,'completed');
 assert.equal(result.pending_phase,'read');
 assert.match(result.error.message,/Summary schema/);
 assert.deepEqual(result.output.variable_ports??[],[]);
}else{
 assert.equal(result.status,'SUCCEEDED',JSON.stringify({error:result.error,actions}));
 assert.equal(result.cleanup_complete,true);
 assert.equal(result.execution.status,'completed');
 assert.deepEqual(actions,['Open','Close','Confirm Cancel','Execute']);
 const readback=result.configuration.readback;
 assert.equal(readback.mode,'apply');
 assert.equal(readback.settings.layers,0);
 assert.deepEqual(readback.training,{status:'not_requested'});
 assert.equal(readback.model_identity_verified,false);
 if(summaryProfile){
  assert.deepEqual(readback.input_fields,nativePredictors);
  assert.deepEqual(result.output.ports,[]);
  assert.equal(result.output.variable_ports.length,1);
  const summary=result.output.variable_ports[0];
  assert.equal(summary.port,0);
  assert.deepEqual(summary.variables.map(variable=>variable.name),summaryNames);
  assert.equal(summary.execution_id,result.execution.execution_id);
 }

 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {nodeApplyResultSchema}=await import('../../lib/node-result-schema.mjs');
 const validation=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)(result);
 assert.equal(validation.valid,true,validation.errorMessage);
}

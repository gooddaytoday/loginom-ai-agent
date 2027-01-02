import assert from 'node:assert/strict';
import {mock} from 'node:test';
import vm from 'node:vm';
import {readNeuralNetClassBrowser} from '../../lib/neural-net-class-context.mjs';
import {readVariableRecords} from '../../lib/node-output-context.mjs';
import {decodePortCell} from '../../lib/node-port-output.mjs';

const type='datamining.neural_net_class';
const profile=process.argv[2];
const manual=profile==='manual-seed';
const summaryProfiles={
 'summary-only':{input:['X','Y'],output:['X','Y']},
 'summary-native-request-order':{input:['Y','X'],output:['Y','X']},
 'summary-wrong-order':{input:['X','Y'],output:['Y','X'],refused:true},
};
const summaryProfile=summaryProfiles[profile];
const nativePredictors=summaryProfile?.input??['X','Y'];
const refusals={'hidden-layer':/saved.*hidden layers/i,normalization:/saved.*normalization/i,roles:/saved roles/i,
 tuning:/saved.*automatic tuning/i,partition:/saved partition must be 100\/0/i,'zero-seed':/saved partition must be 100\/0/i,
 'invalid-seed':/saved partition seed could not be verified/i};
const node={document_id:'doc',workflow_id:'wf',node_id:'neural'};
const source={...node,node_id:'source'};
const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
 navigation_path:[{tid:'scenario',label:'Scenario'}]};
const request={operation_id:'neural-apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
 target:{kind:'existing',type,ref:node},inputs:[],mode:manual?'manual':'apply',
 parameters:{neural_net:{input_fields:summaryProfile?['Y','X']:['X','Y'],target_field:'Class',
  ...(manual?{seed:42,restarts:1,regularization:0.001,max_epochs:500}:{})}},mappings:[],finish:'execute',
 read:{ports:[],...(summaryProfile?{variable_ports:[0]}:{}),sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:60000}};
const tid='MF;TF-1;Graph;Neural',root='MF;TF-1;WizrdMCF';
const seedWrapperTid=root+';LearnPartitionWizard;RandSeedEdit;edtRandSeed';
const seedTid=seedWrapperTid+';ValueControl';
const opening={node:{node_label:'Neural'},workflow_path:workflow.navigation_path};
const owner={status:'observed',node:{tid:'scenario>Neural',label:'Neural'},path:[...workflow.navigation_path,{},{}]};
const roles=[
 ...nativePredictors.map((name,index)=>({index,name,label:name,type:'real',data_kind:'Непрерывный',usage_type:3})),
 {index:2,name:'Class',label:'Class',type:'string',data_kind:'Дискретный',usage_type:4},
];
if(profile==='roles')roles[0].usage_type=0;
const sourceFields=roles.map(field=>({...field,field_id:String(field.index+1),record_id:'source-'+field.index}));
const inputMapping={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'TuneDataSourceMappingWizard',
 node_context:{...node,verified:true,input_port:{port:0}},source_fields:sourceFields,
 target_fields:sourceFields.map(field=>({...field,record_id:'target-'+field.index,source:field}))};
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
let currentSeed=manual||profile==='zero-seed'?0:2026,filledSeed;
const actions=[];
const element=(tid,verb,info={})=>({tid,ref:tid,allowed_actions:[verb],...info});
const nativeFields=values=>({verified:true,fields:Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{value}]))});

function readPartitionSeed(seed){
 const wrapper={id:'seed-wrapper',checkVisibility:()=>true,matches:()=>false};
 const input={id:'seed-input',checkVisibility:()=>true,matches:selector=>selector==='input',value:String(seed??2026)};
 const title={textContent:'Разбиение на множества',checkVisibility:()=>true};
 const wizard={checkVisibility:()=>true,contains:element=>[wrapper,input,title].includes(element)};
 const elements=new Map([[root,wizard],[root+';cardWizardPanel;p.h;p.t',title],[seedWrapperTid,wrapper],[seedTid,input]]);
 const components=new Map([[wrapper.id,{el:{dom:wrapper}}],[input.id,{el:{dom:input},getValue:()=>seed}]]);
 const document={querySelectorAll:selector=>{
  const element=elements.get(JSON.parse(selector.slice('[data-tid='.length,-1)));
  return element?[element]:[];
 }};
 const Ext={getCmp:id=>components.get(id)};
 return vm.runInNewContext('('+readNeuralNetClassBrowser.toString()+')(prefix)',{document,Ext,prefix:workflow.prefix});
}

let activationStage='graph';
function snapshot({readActivationMode}={}){
 const graph=activationStage==='menu'
  ?[element('mn;mniNodeBatchMode','click')]
  :activationStage==='dialog'
   ?[element('ConfigureBatchProcModesForm;btnCancel','click')]
   :[element(tid,'click',{allowed_actions:['click','right_click'],graph_node:{part:'body'},interaction:{state:'point_observed'}}),
    element(tid+';Setting','begin_wizard',{wizard_open:opening})];
 const controls=confirmation?[
  element('msgbox;tlb;yes','click',{label:'Да',signature:{dialog_ref:'confirm'}}),
  element('msgbox;tlb;no','click',{label:'Нет',signature:{dialog_ref:'confirm'}}),
 ]:[element(root+';btnNext','wizard_step'),element(root+';btnClose','click')];
 if(stage==='learn_partition')controls.push(element(seedTid,'fill',{allowed_actions:['fill','press']}));
 if(stage==='done')controls.push(element(root+';btnDone','finish_wizard'));
 const logistic={
  input_mapping:manual?{fields:sourceFields,inventory_complete:true,node_context:{...node,verified:true}}:{fields:roles},
  normalization:{kind:'normalization',fields:sourceFields.map(field=>({...field,norm_type:field.type==='real'?(profile==='normalization'?5:0):2}))},
  learn_partition:{values:{sampling:0,train:profile==='partition'?80:100,test:profile==='partition'?20:0,validation:0},
   switches:{train:false,test:false}},
 }[stage];
 const neural={
  neural_class_training:{layers:profile==='hidden-layer'?'1 скрытый слой':'Без скрытых слоёв',restarts:1,regularization:0.001,max_epochs:500,continue_training:false},
  neural_class_tuning:{tune_structure:false,tune_regularization:profile==='tuning'},
 }[stage];
 return {prepared_node_context:{...node,tid,verified:true,locked:false,surface:stage?'wizard':'graph'},
  wizard:stage?{status:'observed',root_tid:root,root_ref:'wizard',owner_context:owner,stage}:{status:'absent'},
  ui:{elements:stage?controls:graph,dialogs:confirmation?[{ref:'confirm',title:'Подтвердить',text:closeText}]:activationStage==='dialog'?[{identity:{anchor_tid:'ConfigureBatchProcModesForm',path:[]}}]:[],masks:[]},
  node_outputs:{verified:true,node_selected:true},node_processes:{verified:true},
  ...(readActivationMode&&activationStage==='dialog'?{node_activation_mode:{verified:true,own_mode:'command_line',is_submodel:false}}:{}),
  ...(logistic?{node_logregression:{verified:true,...logistic}}:{}),
  ...(stage==='learn_partition'?{node_neural_class:readPartitionSeed(profile==='invalid-seed'?null:currentSeed)}:
   neural?{node_neural_class:nativeFields(neural)}:{})};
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
  async observe({condition,ready,readActivationMode}){
   const state=snapshot({readActivationMode});
   assert.ok(ready(state),condition);
   return state;
  },
  async perform({condition,ready,resolve}){
   const state=snapshot();
   assert.ok(ready(state),condition);
   const action=resolve(state);
   if(action.verb==='right_click'&&action.ref===tid){
    activationStage='menu';
   }else if(action.verb==='click'&&action.ref==='mn;mniNodeBatchMode'){
    activationStage='dialog';
   }else if(action.verb==='click'&&action.ref==='ConfigureBatchProcModesForm;btnCancel'){
    activationStage='graph';
   }else if(action.verb==='begin_wizard'){
    actions.push('Open');stage='input_mapping';
   }else if(action.verb==='wizard_step'){
    assert.equal(action.ref,root+';btnNext');
    stage=Array.isArray(action.expected_stage)?action.expected_stage[0]:action.expected_stage;
   }else if(action.verb==='fill'||action.verb==='press'){
    assert.equal(manual,true);
    assert.equal(stage,'learn_partition');
    assert.equal(action.ref,seedTid);
    if(action.verb==='fill'){
     actions.push('Fill seed');filledSeed=action.text;
    }else{
     assert.equal(action.key,'Tab');
     actions.push('Commit seed');currentSeed=Number(filledSeed);
    }
   }else if(action.verb==='finish_wizard'){
    assert.equal(manual,true);
    assert.equal(action.ref,root+';btnDone');
    actions.push('Done');stage=null;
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
 trainConfiguredNode(){
  assert.equal(manual,true,'Apply requested native training');
  assert.equal(stage,null);
  actions.push('Train');
  return {status:'trained',node,execution_id:'doc:root:training'};
 },
}});

const {applyNode}=await import('../../lib/node-apply.mjs');
const {createCandidateNodeSupport}=await import('../../lib/node-support.mjs');
const support=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
const record=async event=>structuredClone(event);
const operation={id:request.operation_id,parameters:request,
 nodeTargetAdapter:{observe:async()=>({complete:true,nodes:[{ref:source}],links:[{source:source.node_id,target:node.node_id,input:0,output:0}]})}};
const drivers=support.nodeApplyDriverFactory({operation,onRecord:record,now:Date.now,receiptOptions:()=>({})});
const result=await applyNode({request,operation,handlers:support.nodeApplyHandlers,record,drivers:{
 ...drivers,prepareTarget:async()=>({verified:true,cleanup_complete:true,effect_possible:false,node}),
 async mapPorts(mappings,ctx){
  if(manual&&ctx.receipt_id===operation.id+':input_mapping')return {verified:true,cleanup_complete:true,native_mapping:inputMapping};
  return drivers.mapPorts(mappings,ctx);
 },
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
 assert.deepEqual(actions,manual?['Open','Fill seed','Commit seed','Done','Train','Execute']:['Open','Close','Confirm Cancel','Execute']);
 const readback=result.configuration.readback;
 assert.equal(readback.mode,request.mode);
 assert.equal(readback.settings.seed,manual?42:2026);
 assert.equal(readback.settings.layers,0);
 if(manual)assert.deepEqual(readback.training,{status:'trained',node,execution_id:'doc:root:training',source:[{node:source,input:0,output:0}]});
 else assert.deepEqual(readback.training,{status:'not_requested'});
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

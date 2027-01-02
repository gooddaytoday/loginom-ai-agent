import test from 'node:test';
import assert from 'node:assert/strict';
import {createClopeNodeSupport} from '../lib/clope-node.mjs';
import {configureClope} from '../lib/clope-procedure.mjs';
import {createActionRuntime} from '../lib/executor.mjs';

const owner={verified:true,document_id:'doc',workflow_id:'wf',node_id:'clope'};
const fields=['Transaction','Item'].map((name,index)=>({
 name,label:name,type:'string',data_kind:'Дискретный',record_id:'role'+index,field_id:String(index),index,usage_type:8+index,
}));
const source_fields=fields.map((field,index)=>({...field,record_id:'source'+index}));
const inputMapping={
 verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'TuneDataSourceMappingWizard',
 node_context:{...owner,input_port:{port:0}},source_fields,
 target_fields:fields.map((field,index)=>({...field,source:source_fields[index]})),
};

function wizard({limits=false,rolesAssigned=true,initialStage='input_mapping'}={}){
 const actions=[];
 const root_tid='MF;TF-1;WizrdMCF';
 const nativeFields=fields.map(field=>({...field,usage_type:rolesAssigned?field.usage_type:0}));
 const byLabel={'Не задано':0,'Транзакция':8,'Элемент':9};
 let stage=initialStage,repulsion=2.6,draft,selected,usage,optionsOpen=false;
 function observe(){
  const wizard=stage==='closed'?{status:'absent'}:{status:'observed',owner_context:{status:'observed'},stage,root_tid,root_ref:'wizard'};
  const common={verified:true,node_context:owner};
  const node_clope=stage==='input_mapping'?{...common,kind:'roles',inventory_complete:true,fields:structuredClone(nativeFields),roles:{transaction:8,item:9}}
   :stage==='assn_rules_auxiliary'?{...common,kind:'auxiliary',field_count:0}
   :stage==='clope'?{...common,kind:'parameters',repulsion,cluster_limit:limits,iteration_limit:false,variable_driven:false}
   :undefined;
  const elements=[{tid:root_tid+';btnNext',ref:'next',allowed_actions:['wizard_step']}];
  if(stage==='clope')elements.push({tid:root_tid+';ClopeWizard;pedRepulsion;ValueControl',ref:'repulsion',allowed_actions:['fill','press']});
  if(stage==='input_mapping'){
   const rows=nativeFields.map(field=>({...field,status:'observed',name_ref:'field:'+field.index}));
   wizard.output_columns={fields:rows,page:{status:'complete_definition_page',schema_id:'schema',offset:0,
    limit:8,total_columns:rows.length,returned:rows.length,next_offset:null}};
   elements.push(...rows.map(row=>({ref:row.name_ref,allowed_actions:['double_click']})));
   if(selected!==undefined){
    const field={scope:'output_column',name:'usage'};
    wizard.column_parameters={status:'observed',portal_bound:true,selected_column:nativeFields[selected],fields:{usage:{value:usage}}};
    elements.push({ref:'picker',wizard_combo:{kind:'picker',field},allowed_actions:['click']},
     {ref:'commit',column_close:{scope:'output'},allowed_actions:['apply_output_column']});
    if(optionsOpen)elements.push(...Object.keys(byLabel).map(label=>({
     ref:label,wizard_combo:{kind:'option',label,field},allowed_actions:['select_wizard_option'],
    })));
   }
  }
  elements.push({tid:root_tid+';btnClose',ref:'close',allowed_actions:['click']});
  return {wizard,node_clope,prepared_node_context:{...owner,surface:stage==='closed'?'graph':'wizard',locked:false},ui:{elements,dialogs:[],masks:[]}};
 }
 function act(action){
  actions.push(action);
  if(action.verb==='begin_wizard'||action.verb==='open_input_port')stage='input_mapping';
  if(action.verb==='finish_wizard')stage='closed';
  if(action.verb==='wizard_step')stage=action.expected_stage;
  if(action.verb==='fill')draft=Number(action.text);
  if(action.verb==='press'&&action.ref==='repulsion')repulsion=draft;
  if(action.ref==='close')stage='closed';
  if(action.verb==='double_click'){
   selected=Number(action.ref.split(':')[1]);
   usage=Object.keys(byLabel).find(label=>byLabel[label]===nativeFields[selected].usage_type);
  }
  if(action.ref==='picker')optionsOpen=true;
  if(action.verb==='select_wizard_option'){
   usage=action.ref;
   optionsOpen=false;
  }
  if(action.verb==='apply_output_column'){
   assert.ok(byLabel[usage]===0||nativeFields.every(field=>field.usage_type!==byLabel[usage]),
    'role must be free before assigning it');
   nativeFields[selected].usage_type=byLabel[usage];
   selected=undefined;
  }
 }
 return {actions,act,observe,channel:{
  async observe({ready}){const state=observe();assert.ok(ready(state),stage);return state;},
  async perform({ready,resolve}){
   const state=observe();assert.ok(ready(state),stage);act(resolve(state));
  },
 }};
}

async function applyExistingClope({limits,uncertainty,replace,inputFault,auxiliaryLink=false,editTarget=false,
 savedApply=false,stopAfterClose=false}={}){
 const {act,actions,observe}=wizard({limits,initialStage:'closed'});
 const targetOrigin='https://loginom.test',targetBuild='7.4.2';
 const workflow_ref={workflow_id:owner.workflow_id,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'path',label:'Scenario'}]};
 const {verified,...node}=owner;
 const source={...node,node_id:'transactions'};
 const replacement={...node,node_id:'replacement'};
 const request={operation_id:savedApply?'clope-apply':'clope-edit',contract_revision:'1.0.0',document_id:node.document_id,workflow_ref,
  target:{kind:'existing',type:'datamining.clope',ref:node,...(editTarget?{label:'Edited CLOPE',position:{x:400,y:400}}:{})},mode:savedApply?'apply':'clope',
  inputs:replace===undefined?[]:[{input:0,source:inputFault==='source'?{...replacement,node_id:'missing'}:replacement,
   output:inputFault==='port'?1:0,...(replace?{replace_existing:true}:{})}],mappings:[],
  parameters:savedApply?{}:{transaction_field:'Item',item_field:'Transaction'},finish:savedApply?'execute':'done',
  read:{ports:[],sample_rows:0,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const graph={complete:true,interaction_ready:true,document_id:node.document_id,workflow_ref,
  links:[{source:source.node_id,target:node.node_id,input:0,output:0},
   ...(auxiliaryLink?[{source:source.node_id,target:node.node_id,input:1,output:0}]:[])],
  nodes:[
   {ref:node,type:'datamining.clope',locked:false,label:'CLOPE',position:{x:240,y:80},inputs:[0,1],outputs:[0,1]},
   {ref:source,type:'imports.text',label:'Transactions',position:{x:80,y:80},inputs:[],outputs:[0]},
   {ref:replacement,type:'imports.text',label:'Replacement',position:{x:80,y:240},inputs:[],outputs:[0]},
  ]};
 if(inputFault==='kind')graph.nodes[2].output_kinds=['tree'];
 if(inputFault==='ambiguous')graph.links.push({...graph.links[0],source:replacement.node_id});
 const initialGraph=structuredClone(graph);
 let operation;
 const adapter={
  async observe(){
   if(actions.at(-1)?.ref==='close'){
    if(uncertainty==='transport state')operation.transportUncertain=true;
    if(uncertainty==='cleanup state')operation.cleanupConfirmed=false;
   }
   return structuredClone(graph);
  },
  verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:node.document_id,workflow_ref}),
  async preflight(){if(inputFault==='adapter')throw Error('Adapter refused target');},
  positionMatches:(node,position)=>node.position.x===position.x&&node.position.y===position.y,
  async mutate(effect){
   actions.push({verb:effect.kind});
   const {edge,position,label}=effect.parameters;
   if(effect.kind==='remove_link')graph.links=graph.links.filter(link=>!['source','target','input','output'].every(key=>link[key]===edge[key]));
   if(effect.kind==='connect')graph.links.push(edge);
   if(effect.kind==='rename')graph.nodes[0].label=label;
   if(effect.kind==='move')graph.nodes[0].position=position;
   return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
  },
 };
 const support=createClopeNodeSupport({targetOrigin,targetBuild});
 let step,inputPort,refusal,intermediateClose,consoleOpen=false,menuOpen=false;
 const uiRef=ref=>'ui-'+Buffer.from(ref).toString('hex');
 const record=async entry=>{
  if(entry.phase==='node_step_prepared')step=entry;
  if(entry.phase==='node_phase_refused')refusal=entry.receipt;
  if(entry.phase==='node_phase_completed'&&entry.receipt.phase==='node_finish')intermediateClose=entry.receipt;
  if(stopAfterClose&&entry.phase==='node_phase_prepared'&&entry.receipt.phase==='output_mapping')
   throw Error('Stop probe after node_finish');
  return entry;
 };
 function state(){
  const s=observe(),context=s.prepared_node_context;
  const elements=s.ui.elements;
  context.tid=context.surface==='graph'?'MF;TF-1;Graph;CLOPE':s.wizard.root_tid;
  if(inputPort)context.input_port=inputPort;
  if(context.surface==='graph'){
   if(uncertainty==='graph ownership'&&actions.at(-1)?.ref==='close')context.node_id='other-node';
   elements.push({tid:context.tid,ref:'body',graph_node:{part:'body'},interaction:{state:'point_observed'},allowed_actions:['click']},
    {tid:context.tid+';Setting',ref:'settings',wizard_open:{node:{node_label:'CLOPE'},workflow_path:workflow_ref.navigation_path},
     allowed_actions:['begin_wizard']});
   if(consoleOpen)elements.push({tid:'ConsoleForm;ProgressForm;trpProgress;grd;tbl',ref:'process-grid',allowed_actions:['right_click']},
    {tid:'ConsoleForm;btnClose',ref:'process-close',allowed_actions:['click']});
   else elements.push({tid:'MF;cntMain;tlbMainToolbar;btnProgress',ref:'process-open',allowed_actions:['click']});
   if(menuOpen)elements.push({tid:'mnContextMenu;mniShowCompletedProcesses',ref:'process-filter',allowed_actions:['press','click']});
  }else{
   s.wizard.owner_context={status:'observed',node:{tid:'path>CLOPE',label:'CLOPE'},
    path:[...workflow_ref.navigation_path,{tid:'path>CLOPE',label:'CLOPE'},{tid:'settings',label:'Settings'}]};
   elements.push({tid:s.wizard.root_tid+';btnDone',ref:inputPort?'input-done':'node-done',allowed_actions:['finish_wizard']});
  }
  for(const element of elements)element.ref=uiRef(element.ref);
  for(const row of s.wizard.output_columns?.fields??[])row.name_ref=uiRef(row.name_ref);
  return {...s,origin:targetOrigin,loginom_build:targetBuild,workflow_ref,dom_epoch:{document:'dom',revision:actions.length},
   scan:{complete:true},ui:{...s.ui,truncated:{dialogs:false,masks:false}}};
 }
 const execute=async code=>{
  if(step){
   const {action:prepared,internal_operation_id}=step;
   step=undefined;
   const action=prepared.ref?{...prepared,ref:Buffer.from(prepared.ref.slice(3),'hex').toString()}:prepared;
   act(action);
   if(action.ref==='process-open')consoleOpen=true;
   if(action.ref==='process-close')consoleOpen=false;
   if(action.ref==='process-grid')menuOpen=true;
   if(action.ref==='process-filter')menuOpen=false;
   const opening=action.verb==='open_input_port';
   if(opening)inputPort={...owner,direction:'input',port:0,native_index:0,port_guid:'00000000-0000-0000-0000-000000000001',
    opening_operation_id:internal_operation_id};
   if(action.ref==='input-done')inputPort=undefined;
   if(action.ref==='close'&&uncertainty==='close reply')throw Error('CLOPE Close reply lost');
   if(action.ref==='close'&&uncertainty==='graph link')graph.links[0].source=replacement.node_id;
   if(action.ref==='close'&&uncertainty==='graph node')graph.nodes[0].ref={...node,node_id:'other-clope'};
   return {status:'SUCCEEDED',operation_id:internal_operation_id,
    action_key:opening?'node.input_port.open.internal':'ui.act',effect_possible:true,
    cleanup_complete:!(action.ref==='close'&&uncertainty==='close cleanup'),output:opening?inputPort:state()};
  }
  const s=state();
  if(code.includes('async page=>(\n  async function readClopeContext')){
   if(s.wizard.stage==='clope'&&uncertainty==='parameter read')throw Error('CLOPE parameter read lost');
   return {...s.node_clope,node_context:s.prepared_node_context};
  }
  if(code.includes('async page=>(async function readNodeMapping'))return {...inputMapping,node_context:s.prepared_node_context};
  if(code.includes('return (async function readNodeProcesses'))return {
   verified:true,inventory_complete:true,show_completed:true,root_id:'process-root',processes:[],node_context:s.prepared_node_context};
  if(code.includes('return (async function readOutputContext'))return {verified:true,ports:[],node_context:s.prepared_node_context};
  return {status:'SUCCEEDED',output:s};
 };
 const runtime=createActionRuntime({
  pinned:{actions:new Map(),selectors:new Map(),pins:{}},targetOrigin,targetBuild,onRecord:record,
  execute:async code=>({status:'SUCCEEDED',output:{value:await execute(code)}}),
  nodeTargetAdapterFactory:()=>adapter,nodeApplyHandlers:support.nodeApplyHandlers,
  nodeApplyDriverFactory(options){
   operation=options.operation;
   return support.nodeApplyDriverFactory(options);
  },
 });
 runtime.startNodeApply(request);
 const {outcome}=await runtime.waitNodeApply(request.operation_id,{timeoutMs:1000});
 return {result:outcome.output,actions,refusal,intermediateClose,graph,initialGraph,unsettled:runtime.hasUnsettledWork()};
}

test('existing CLOPE refuses an unapproved input replacement before opening settings',async()=>{
 const {result,actions,graph,initialGraph,unsettled}=await applyExistingClope({replace:false});
 assert.match(result.error?.message??'',/Requested input is occupied by an unowned link/);
 assert.deepEqual(graph,initialGraph);
 assert.deepEqual({
  actions:actions.map(action=>action.ref??action.verb),status:result.status,effect_possible:result.effect_possible,
  cleanup_complete:result.cleanup_complete,pending_phase:result.pending_phase,unsettled,
 },{actions:[],status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,pending_phase:null,unsettled:false});
});

for(const [inputFault,message] of [
 ['source',/Node identity is absent or ambiguous/],
 ['port',/Source tabular output does not exist/],
 ['kind',/Incompatible source and target port kinds/],
 ['ambiguous',/Requested input has ambiguous incoming links/],
 ['adapter',/Adapter refused target/],
])test('existing CLOPE validates '+inputFault+' before opening settings',async()=>{
 const {result,actions,graph,initialGraph,unsettled}=await applyExistingClope({replace:true,inputFault});
 assert.match(result.error?.message??'',message);
 assert.equal(result.status,'NOT_APPLIED');
 assert.equal(result.effect_possible,false);
 assert.equal(result.cleanup_complete,true);
 assert.equal(unsettled,false);
 assert.deepEqual(actions,[]);
 assert.deepEqual(graph,initialGraph);
});

test('existing CLOPE keeps its old source when a cluster cap blocks a requested replacement',async()=>{
 const {result,actions,refusal,graph,initialGraph,unsettled}=await applyExistingClope({limits:true,replace:true});
 assert.match(result.error?.message??'',/disable native cluster and iteration limits/);
 assert.deepEqual(graph,initialGraph);
 assert.equal(result.status,'FAILED');
 assert.equal(result.cleanup_complete,true);
 assert.equal(result.effect_possible,true);
 assert.equal(result.pending_phase,null);
 assert.equal(unsettled,false);
 assert.equal(result.execution.status,'not_requested');
 assert.deepEqual(actions.map(action=>action.ref??action.verb),['settings','next','next','close']);
 assert.equal(refusal?.proof.closed.draft_discarded,true);
});

test('an auxiliary link blocks replacing, moving or renaming existing CLOPE even with an empty auxiliary schema',async()=>{
 const {result,actions,graph,initialGraph}=await applyExistingClope({auxiliaryLink:true,replace:true,editTarget:true});
 assert.match(result.error?.message??'',/auxiliary input must remain empty/);
 assert.deepEqual(graph,initialGraph);
 assert.deepEqual(actions,[]);
});

test('existing CLOPE with a cluster cap refuses before saving its input or editing roles',async()=>{
 const {result,actions,refusal}=await applyExistingClope({limits:true});
 assert.match(result.error?.message??'',/disable native cluster and iteration limits/);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),['settings','next','next','close']);
 assert.equal(refusal?.settings_unchanged,true);
 const closed=refusal.proof.closed;
 assert.equal(closed.cleanup_complete,true);
 assert.equal(closed.draft_discarded,true);
 assert.equal(closed.settings_applied,false);
 assert.deepEqual(closed.node_context,{...owner,surface:'graph',locked:false,tid:'MF;TF-1;Graph;CLOPE'});
});

for(const [uncertainty,message] of [
 ['parameter read',/parameter read lost/],
 ['close reply',/Close reply lost/],
 ['close cleanup',/did not confirm completion/],
 ['graph ownership',/node binding is missing or changed/],
])test('CLOPE replacement retains uncertainty with unverified '+uncertainty,async()=>{
 const {result,actions,refusal,graph,initialGraph}=await applyExistingClope({limits:true,replace:true,uncertainty});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.pending_phase,'target');
 assert.equal(refusal,undefined);
 assert.match(result.error.message,message);
 assert.deepEqual(graph,initialGraph);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),
  ['settings','next','next',...(uncertainty==='parameter read'?[]:['close'])]);
});

for(const uncertainty of ['graph link','graph node'])test('CLOPE rejects a substituted '+uncertainty+' after Close',async()=>{
 const {result,actions,refusal,graph,initialGraph,unsettled}=await applyExistingClope({limits:true,replace:true,uncertainty});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.pending_phase,'target');
 assert.equal(result.cleanup_complete,false);
 assert.equal(unsettled,true);
 assert.equal(refusal,undefined);
 assert.match(result.error.message,/CLOPE graph changed during settings inspection/);
 assert.notDeepEqual(graph,initialGraph);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),['settings','next','next','close']);
});

for(const uncertainty of ['transport state','cleanup state'])test('CLOPE cannot settle Close with unconfirmed '+uncertainty,async()=>{
 const {result,actions,refusal,graph,initialGraph,unsettled}=await applyExistingClope({limits:true,replace:true,uncertainty});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.pending_phase,'target');
 assert.equal(result.cleanup_complete,false);
 assert.equal(unsettled,true);
 assert.equal(refusal,undefined);
 assert.match(result.error.message,/disable native cluster and iteration limits/);
 assert.deepEqual(graph,initialGraph);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),['settings','next','next','close']);
});

test('public saved CLOPE Apply accepts owned Close in node_finish before output mapping',async()=>{
 const {result,actions,intermediateClose,graph,initialGraph}=await applyExistingClope({savedApply:true,stopAfterClose:true});
 assert.match(result.error?.message??'',/Stop probe after node_finish/);
 assert.equal(intermediateClose.receipt_id,'clope-apply:node_finish');
 const close=intermediateClose.value;
 assert.equal(close.mode,'close');
 assert.equal(close.settings_applied,false);
 assert.equal(close.draft_discarded,true);
 assert.equal(close.execution_started,false);
 assert.equal(close.execution_id??null,null);
 assert.deepEqual(close.node_context,{...owner,surface:'graph',locked:false,tid:'MF;TF-1;Graph;CLOPE'});
 assert.deepEqual(graph,initialGraph);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),
  ['process-open','process-grid','process-filter','process-close','settings','next','next','next','close']);
});

test('public saved CLOPE Apply retains node_finish uncertainty when the Close reply is lost',async()=>{
 const {result,actions,intermediateClose,graph,initialGraph,unsettled}=await applyExistingClope({savedApply:true,uncertainty:'close reply'});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.pending_phase,'node_finish');
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.execution.status,'not_requested');
 assert.equal(unsettled,true);
 assert.equal(intermediateClose,undefined);
 assert.match(result.error.message,/CLOPE Close reply lost/);
 assert.deepEqual(graph,initialGraph);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),
  ['process-open','process-grid','process-filter','process-close','settings','next','next','next','close']);
});

test('existing CLOPE replaces its source and saves swapped roles after one settings inspection',async()=>{
 const {result,actions,graph}=await applyExistingClope({replace:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(graph.links,[{source:'replacement',target:'clope',input:0,output:0}]);
 assert.deepEqual(actions.slice(0,8).map(action=>action.ref??action.verb),
  ['settings','next','next','close','remove_link','connect','open_input_port','input-done']);
 assert.equal(actions.filter(action=>action.ref==='close').length,1);
 assert.equal(result.configuration.readback.transaction_field,'Item');
 assert.equal(result.configuration.readback.item_field,'Transaction');
 assert.equal(actions.filter(action=>action.verb==='apply_output_column').length,4);
 assert.equal(actions.filter(action=>action.ref==='node-done').length,1);
});

test('editing repulsion preserves saved roles and observes the committed control before accepting Next',async()=>{
 const {channel,actions}=wizard();
 const result=await configureClope(channel,{repulsion:2.7},{request:{mode:'clope',finish:'execute'},inputMapping});
 assert.deepEqual(result.configuration.fields.map(field=>[field.name,field.usage_type]),[['Transaction',8],['Item',9]]);
 assert.equal(result.configuration.repulsion,2.7);
 assert.equal(result.validation.status,'accepted_by_loginom_next');
 assert.deepEqual(actions.map(action=>action.verb),['wizard_step','wizard_step','fill','press','wizard_step']);
});

test('saved apply with an active cluster cap discards the inspection without changing its settings',async()=>{
 const {channel,actions}=wizard({limits:true});
 await assert.rejects(configureClope(channel,{}, {request:{mode:'apply',finish:'execute'}}),error=>{
  assert.match(error.message,/limits/);
  assert.equal(error.nodePhaseRefusal?.proof.closed.draft_discarded,true);
  return true;
 });
 assert.deepEqual(actions.map(action=>action.ref),['next','next','close']);
});

test('native role edits assign new roles and can swap the saved roles on the same input',async()=>{
 for(const rolesAssigned of [false,true]){
  const {channel,actions}=wizard({rolesAssigned});
  const result=await configureClope(channel,{transaction_field:'Item',item_field:'Transaction'},
   {request:{mode:'clope',finish:'execute'},inputMapping});
  assert.deepEqual(result.configuration.fields.map(field=>[field.name,field.usage_type]),[['Transaction',9],['Item',8]]);
  assert.deepEqual(actions.filter(action=>action.verb==='select_wizard_option').map(action=>action.ref),
   [...(rolesAssigned?['Не задано','Не задано']:[]),'Элемент','Транзакция']);
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {applyNode} from '../lib/node-apply.mjs';
import {createClopeNodeSupport} from '../lib/clope-node.mjs';
import {configureClope} from '../lib/clope-procedure.mjs';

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

async function applyExistingClope({limits,uncertainty}={}){
 const {act,actions,observe}=wizard({limits,initialStage:'closed'});
 const targetOrigin='https://loginom.test',targetBuild='7.4.2';
 const workflow_ref={workflow_id:owner.workflow_id,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'path',label:'Scenario'}]};
 const {verified,...node}=owner;
 const source={...node,node_id:'transactions'};
 const request={operation_id:'clope-edit',contract_revision:'1.0.0',document_id:node.document_id,workflow_ref,
  target:{kind:'existing',type:'datamining.clope',ref:node},mode:'clope',inputs:[],mappings:[],
  parameters:{transaction_field:'Item',item_field:'Transaction'},finish:'done',
  read:{ports:[],sample_rows:0,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const graph={complete:true,links:[{source:source.node_id,target:node.node_id,input:0,output:0}],nodes:[{ref:node},{ref:source}]};
 const operation={id:request.operation_id,action:{action_key:'node.apply',revision:'1'},parameters:request,
  nodeTargetAdapter:{observe:async()=>graph}};
 const support=createClopeNodeSupport({targetOrigin,targetBuild});
 let step,inputPort,refusal,consoleOpen=false,menuOpen=false;
 const uiRef=ref=>'ui-'+Buffer.from(ref).toString('hex');
 const record=async entry=>{
  if(entry.phase==='node_step_prepared')step=entry;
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
   return {status:'SUCCEEDED',operation_id:internal_operation_id,
    action_key:opening?'node.input_port.open.internal':'ui.act',effect_possible:true,cleanup_complete:true,output:opening?inputPort:state()};
  }
  const s=state();
  if(code.startsWith('async page=>(\n  async function readClopeContext')){
   if(s.wizard.stage==='clope'&&uncertainty==='parameter read')throw Error('CLOPE parameter read lost');
   return {...s.node_clope,node_context:s.prepared_node_context};
  }
  if(code.startsWith('async page=>(async function readNodeMapping'))return {...inputMapping,node_context:s.prepared_node_context};
  if(code.includes('return (async function readNodeProcesses'))return {
   verified:true,inventory_complete:true,show_completed:true,root_id:'process-root',processes:[],node_context:s.prepared_node_context};
  if(code.includes('return (async function readOutputContext'))return {verified:true,ports:[],node_context:s.prepared_node_context};
  return {status:'SUCCEEDED',output:s};
 };
 const realDrivers=support.nodeApplyDriverFactory({operation,execute,onRecord:record,now:Date.now,receiptOptions:()=>({})});
 const drivers={...realDrivers,prepareTarget:async()=>({verified:true,cleanup_complete:true,node}),
  async mapPorts(...args){
   try{return await realDrivers.mapPorts(...args);}
   catch(error){refusal=error.nodePhaseRefusal;throw error;}
  }};
 const result=await applyNode({request,operation,handlers:support.nodeApplyHandlers,drivers,record});
 return {result,actions,refusal};
}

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

for(const uncertainty of ['parameter read','close reply','graph ownership'])test('existing CLOPE retains uncertainty with unverified '+uncertainty,async()=>{
 const {result,actions,refusal}=await applyExistingClope({limits:true,uncertainty});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.pending_phase,'input_mapping');
 assert.equal(refusal,undefined);
 assert.match(result.error.message,uncertainty==='graph ownership'?/node binding is missing or changed/:/lost/);
 assert.deepEqual(actions.map(action=>action.ref??action.verb),
  ['settings','next','next',...(uncertainty==='parameter read'?[]:['close'])]);
});

test('existing CLOPE saves the input and swapped roles after inspecting supported settings',async()=>{
 const {result,actions}=await applyExistingClope();
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(actions.slice(0,6).map(action=>action.ref??action.verb),['settings','next','next','close','open_input_port','input-done']);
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

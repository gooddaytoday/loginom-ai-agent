import test from 'node:test';
import assert from 'node:assert/strict';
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

function wizard({limits=false,rolesAssigned=true}={}){
 const actions=[];
 const root_tid='MF;TF-1;WizrdMCF';
 const nativeFields=fields.map(field=>({...field,usage_type:rolesAssigned?field.usage_type:0}));
 const byLabel={'Не задано':0,'Транзакция':8,'Элемент':9};
 let stage='input_mapping',repulsion=2.6,draft,selected,usage,optionsOpen=false;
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
 return {actions,channel:{
  async observe({ready}){const state=observe();assert.ok(ready(state),stage);return state;},
  async perform({ready,resolve}){
   const state=observe();assert.ok(ready(state),stage);const action=resolve(state);actions.push(action);
   if(action.verb==='wizard_step')stage=action.expected_stage;
   if(action.verb==='fill')draft=Number(action.text);
   if(action.verb==='press')repulsion=draft;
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
  },
 }};
}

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

import {bindReformInput} from './reform-input.mjs';
import {readOutputDefinitionPages,observeOutputDefinitionPage} from './import-definition-pages.mjs';
import {validateClopeFields} from './clope-parameters.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';

const need=(value,message)=>{if(!value)throw Error('CLOPE: '+message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fieldSettings=fields=>fields.map(({selected,origin_type,...field})=>field);
const rolePage='input_mapping',auxiliaryPage='assn_rules_auxiliary',parameterPage='clope';

export const clopeRoleObservation={
 condition:'complete CLOPE role inventory',readClope:true,
 ready:s=>s.wizard?.stage===rolePage&&s.node_clope?.verified===true&&s.node_clope.kind==='roles',
};

function control(state,predicate,message){
 const matches=state.ui.elements.filter(predicate);
 need(matches.length===1,message);
 return matches[0].ref;
}

function next(channel,stage,destination,initialObservation){
 return channel.perform({condition:'advance CLOPE wizard to '+destination,initialObservation,
  ready:s=>s.wizard?.stage===stage&&(!initialObservation||same(s.node_clope,initialObservation.node_clope)),
  identity:s=>({node:s.prepared_node_context,settings:s.node_clope}),
  resolve:s=>({verb:'wizard_step',expected_stage:destination,ref:control(s,e=>e.tid===s.wizard.root_tid+';btnNext'
   &&e.allowed_actions.includes('wizard_step'),'Next unavailable')})});
}

const parametersReady=s=>s.wizard?.stage===parameterPage&&s.node_clope?.verified===true&&s.node_clope.kind==='parameters';
const limitsEnabled=p=>p.cluster_limit||p.iteration_limit||p.variable_driven;
const limitMessage='disable native cluster and iteration limits and variable bindings first';

async function observeAuxiliary(channel,initialObservation){
 await next(channel,rolePage,auxiliaryPage,initialObservation);
 return channel.observe({condition:'empty CLOPE auxiliary input',readClope:true,
  ready:s=>s.wizard?.stage===auxiliaryPage&&s.node_clope?.verified===true&&s.node_clope.kind==='auxiliary'});
}

async function observeParameters(channel,auxiliary){
 await next(channel,auxiliaryPage,parameterPage,auxiliary);
 return channel.observe({condition:'CLOPE parameters',readClope:true,ready:parametersReady});
}

export async function preflightClopeSettings(channel){
 await openPreparedWizard(channel);
 const roles=await channel.observe(clopeRoleObservation);
 const auxiliary=await observeAuxiliary(channel,roles);
 const hasAuxiliary=auxiliary.node_clope.field_count!==0;
 const inspected=hasAuxiliary?auxiliary:await observeParameters(channel,auxiliary);
 // Close only the draft reached by this inspection. Unknown reads or
 // gestures throw before we can assert that the saved settings were kept.
 const closed=await closePreparedWizard(channel,{initialObservation:inspected});
 if(hasAuxiliary||limitsEnabled(inspected.node_clope)){
  const error=Error('CLOPE: '+(hasAuxiliary?'auxiliary input must remain empty':limitMessage));
  error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
   verification:'clope_input_preflight_refused',proof:{closed}};
  throw error;
 }
 return {verified:true,cleanup_complete:true,effect_possible:true,settings_changed:false};
}

async function editRole(channel,field,label,fieldCount){
 const definition=await readOutputDefinitionPages(channel,{expectedCount:fieldCount});
 const initial=await observeOutputDefinitionPage(channel,{offset:Math.floor(field.index/8)*8,schemaId:definition.schema_id,
  total:definition.total_columns,field,fieldAction:'double_click'});
 const root=initial.wizard.root_ref;
 const row=s=>s.wizard?.output_columns?.fields.find(candidate=>candidate.name===field.name);
 await channel.perform({condition:'open exact CLOPE role editor',initialObservation:initial,
  ready:s=>s.wizard?.root_ref===root&&!!row(s),identity:()=>field,
  resolve:s=>({verb:'double_click',ref:row(s).name_ref})});
 const editor=s=>s.wizard?.root_ref===root&&s.wizard.column_parameters?.status==='observed'
  &&s.wizard.column_parameters.portal_bound===true&&s.wizard.column_parameters.selected_column?.name===field.name;
 const usage=(e,kind)=>e.wizard_combo?.kind===kind&&e.wizard_combo.field.scope==='output_column'&&e.wizard_combo.field.name==='usage';
 const picker=e=>usage(e,'picker')&&e.allowed_actions.includes('click');
 const option=e=>usage(e,'option')&&e.wizard_combo.label===label;
 const commit=e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column');
 for(const [condition,predicate,verb,verified] of [
  ['open CLOPE role options',picker,'click',editor],
  ['select exact CLOPE role',option,'select_wizard_option',editor],
  ['commit CLOPE role',commit,'apply_output_column',s=>editor(s)&&s.wizard.column_parameters.fields.usage.value===label],
 ]){
  const ready=s=>verified(s)&&s.ui.elements.filter(predicate).length===1;
  const observed=await channel.observe({condition,ready});
  await channel.perform({condition,initialObservation:observed,ready,identity:()=>field,
   resolve:s=>({verb,ref:control(s,predicate,'exact role control unavailable')})});
 }
}

export async function configureClope(channel,parameters,{request,inputMapping}){
 const initial=(await channel.observe(clopeRoleObservation)).node_clope;
 if(request.finish==='close')return {verified:true,cleanup_complete:true,effect_possible:false,configuration:initial,draft_edits_skipped:true};
 const applying=request.mode==='apply';
 const refuse=async message=>{
  const error=Error('CLOPE: '+message);
  if(applying){
   const closed=await closePreparedWizard(channel);
   error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
    verification:'clope_apply_preserved',proof:{closed}};
  }
  throw error;
 };
 const baseline=applying?initial:bindReformInput(initial,inputMapping);
 if(!applying)need(baseline.fields.every((field,i)=>['name','label','type','data_kind'].every(key=>field[key]===inputMapping.target_fields[i][key])),
  'native roles do not match the main input schema');
 const savedTransaction=baseline.fields.filter(field=>field.usage_type===baseline.roles.transaction);
 const savedItem=baseline.fields.filter(field=>field.usage_type===baseline.roles.item);
 const transaction=parameters.transaction_field??(savedTransaction.length===1?savedTransaction[0].name:undefined);
 const item=parameters.item_field??(savedItem.length===1?savedItem[0].name:undefined);
 if(!transaction||!item||transaction===item)await refuse('one transaction and one item field are required');
 try{validateClopeFields({transaction_field:transaction,item_field:item},baseline.fields);}
 catch(error){
  if(applying)await refuse('saved transaction and item roles must use discrete string fields');
  throw error;
 }
 const wanted=baseline.fields.map(field=>({...field,usage_type:field.name===transaction?baseline.roles.transaction:field.name===item?baseline.roles.item:0}));
 const cleared=baseline.fields.filter((field,i)=>field.usage_type!==0&&field.usage_type!==wanted[i].usage_type)
  .map(field=>({...field,usage_type:0}));
 let configuration=baseline;
 for(const field of [...cleared,...wanted.filter(field=>field.usage_type!==0)]){
  const current=configuration.fields[field.index];
  if(current.usage_type===field.usage_type)continue;
  if(applying)await refuse('saved role assignment is outside this slice');
  const label=field.usage_type===0?'Не задано':field.name===transaction?'Транзакция':'Элемент';
  await editRole(channel,current,label,wanted.length);
  const updated=bindReformInput((await channel.observe(clopeRoleObservation)).node_clope,inputMapping);
  const expected=configuration.fields.map((previous,index)=>index===field.index?field:previous);
  need(same(fieldSettings(updated.fields),fieldSettings(expected)),'role edit changed the input inventory or another role');
  configuration=updated;
 }
 const auxiliary=await observeAuxiliary(channel);
 if(auxiliary.node_clope.field_count!==0)await refuse('auxiliary input must remain empty');
 let current=await observeParameters(channel,auxiliary);
 const old=current.node_clope;
 if(limitsEnabled(old))await refuse(limitMessage);
 const repulsion=parameters.repulsion??old.repulsion;
 if(!Number.isFinite(repulsion)||repulsion<1||repulsion>4)await refuse('repulsion outside 1..4');
 if(repulsion!==old.repulsion){
  for(const action of [{verb:'fill',text:String(repulsion)},{verb:'press',key:'Tab'}]){
   await channel.perform({condition:'set CLOPE repulsion',initialObservation:current,ready:parametersReady,
    identity:s=>({node:s.prepared_node_context,parameters:s.node_clope}),
    resolve:s=>{
     const tid=s.wizard.root_tid+';ClopeWizard;pedRepulsion;ValueControl';
     return {...action,ref:control(s,e=>(e.tid===tid||e.identity?.anchor_tid===tid)&&e.allowed_actions.includes(action.verb),'repulsion control unavailable')};
    }});
   current=await channel.observe({condition:'CLOPE repulsion readback',readClope:true,ready:parametersReady});
  }
 }
 need(same(current.node_clope,{...old,repulsion}),'repulsion or an unrequested setting changed');
 await next(channel,parameterPage,'done',current);
 const done=await channel.observe({condition:'CLOPE settings accepted',ready:s=>s.wizard?.stage==='done'});
 return {verified:true,cleanup_complete:true,effect_possible:!applying,settings_applied:false,
  configuration:{...configuration,mode:request.mode,repulsion:current.node_clope.repulsion,node_context:done.prepared_node_context},
  validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

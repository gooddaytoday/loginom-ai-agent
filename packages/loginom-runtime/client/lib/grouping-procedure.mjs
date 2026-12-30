import {resolveGroupingParameters,supportedGroupingMeasure} from './grouping-parameters.mjs';
import {stepPhase} from './step-progress.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const control=(s,suffix,verb='click')=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+suffix&&e.allowed_actions.includes(verb));need(es.length===1,'Unique grouping control required: '+suffix);return es[0];};
// An existing Grouping with inline input mapping opens on «Настройка входных столбцов», like Sorting and Reform.
export async function advanceGroupingInputColumns(channel,request){
 const inline=s=>request.target.kind==='existing'&&s.prepared_node_context?.verified===true
  &&s.prepared_node_context.surface==='wizard'&&!s.prepared_node_context.input_port&&!s.prepared_node_context.output_port
  &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===request.target.ref[k])
  &&s.wizard?.status==='observed'&&s.wizard.stage==='input_mapping'&&s.wizard.title_status==='observed'
  &&s.wizard.title==='Настройка входных столбцов'&&s.wizard.owner_context?.status==='observed'
  &&s.wizard.input_port_context?.status!=='observed'&&s.wizard.port_context?.status!=='observed'
  &&s.wizard.controls.btnNext?.status==='observed'&&s.wizard.controls.btnNext.enabled===true
  &&s.wizard.controls.btnPrev?.status==='observed'&&s.wizard.controls.btnPrev.enabled===false
  &&s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';TuneDataSourceInputPortWizard;btnAddMappingColumn').length===1;
 const ready=s=>s.wizard?.stage==='grouping'&&s.node_grouping?.verified===true||inline(s);
 const initial=await channel.observe({condition:'grouping configuration or owned initial input columns',readGrouping:true,ready});
 if(initial.wizard.stage==='grouping')return;
 await channel.perform({condition:'advance existing Grouping input columns once',initialObservation:initial,ready:inline,
  identity:s=>({node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref}),
  resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
   need(es.length===1,'Owned Grouping input-columns Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:'grouping'};}});
}
export async function configureGrouping(channel,p){
 const ready=s=>s.wizard?.stage==='grouping'&&s.node_grouping?.verified===true;
 const observe=condition=>channel.observe({condition,readGrouping:true,ready});
 const before=await observe('complete grouping inventory'),baseline=before.node_grouping;
 if(p.group_by===undefined)need(baseline.keys.length&&Array.isArray(baseline.measures)&&baseline.measures.every(supportedGroupingMeasure),'Existing grouping contains unsupported or incomplete aggregation');
 const optionNames={cache_groups:'pedDimCache',sort_result:'pedSortResult'};
 const requested=Object.entries(optionNames).filter(([key])=>p[key]!==undefined);
 const expectedOptions=structuredClone(baseline.options);
 for(const [key,native] of requested){
  need(typeof p[key]==='boolean'&&typeof baseline.options?.[native]?.value==='boolean'&&baseline.options[native].switch_pressed===false,'Grouping option requires a literal boolean: '+key);
  expectedOptions[native].value=p[key];
 }
 let configured=baseline;
 for(const [key,native] of requested){
  const s=await observe('bound grouping option '+key);
  need(same(s.node_grouping.options,configured.options),'Grouping options changed before gesture');
  if(s.node_grouping.options[native].value===p[key])continue;
  await channel.perform({condition:'set grouping option '+key,initialObservation:s,ready,
   identity:()=>({option:native,value:p[key]}),resolve:state=>{
    const e=control(state,';GroupDataWizard;'+native+';ValueControl;DisplayEl','set_checked');
    need(e.check_state?.checked===s.node_grouping.options[native].value,'Grouping option checkbox differs from native value');
    return {verb:'set_checked',ref:e.ref,checked:p[key]};}});
  const after=(await observe('verify grouping option '+key)).node_grouping;
  const expected=structuredClone(configured.options);expected[native].value=p[key];
  need(same(after.options,expected),'Grouping option did not apply or another option changed');
  configured=after;
 }
 if(p.group_by===undefined){
  need(same(configured.input_fields,baseline.input_fields),'Grouping option changed input fields');
  return {verified:true,cleanup_complete:true,effect_possible:!same(configured.options,baseline.options),configuration:configured,preservation:{unchanged:same(configured.options,baseline.options)}};
 }
 const plan=resolveGroupingParameters(p,baseline.input_fields),wanted=new Map([...plan.keys.map(f=>[f.name,6]),...plan.functions.map(f=>[f.name,7])]);
 const select=async(name,role)=>{
  let s=await observe('grouping field ready for selection');
  for(let attempt=0;attempt<130;attempt++){
   const record=s.node_grouping.input_fields.find(f=>f.name===name);need(record,'Grouping field disappeared');
   const elements=s.ui.elements.filter(e=>e.grouping_field?.role===role&&e.allowed_actions.includes('click'));
   const e=elements.find(e=>e.grouping_field.field_key===name);
   if(e){if(s.node_grouping.selected_records.length===1&&s.node_grouping.selected_records[0]===record.record_id&&role!=='available')return s;
    await channel.perform({condition:'select exact grouping '+role+' field',initialObservation:s,ready,identity:()=>({name,record_id:record.record_id,role}),resolve:()=>({verb:'click',ref:e.ref})});
    return observe('grouping field selected');}
   const visible=elements.filter(e=>e.allowed_actions.includes('scroll')&&e.scroll);
   need(visible.length&&attempt<129,'Grouping field cannot be revealed');
   const order=f=>role==='available'?baseline.input_fields.findIndex(x=>x.name===f):s.node_grouping.input_fields.find(x=>x.name===f)?.order;
   visible.sort((a,b)=>order(a.grouping_field.field_key)-order(b.grouping_field.field_key));
   const target=order(name),direction=target<order(visible[0].grouping_field.field_key)?-1:target>order(visible.at(-1).grouping_field.field_key)?1:0;
   need(direction!==0,'Grouping field obscured inside visible rows');const anchor=visible[Math.floor(visible.length/2)],scroll=anchor.scroll;
   await channel.perform({condition:'reveal grouping field in its grid',initialObservation:s,ready,identity:()=>({name,role,scroll:scroll.ref}),resolve:()=>({verb:'scroll',ref:anchor.ref,delta_y:direction*400})});
   s=await observe('grouping grid scrolled');const next=s.ui.elements.find(e=>e.scroll?.ref===scroll.ref)?.scroll;need(next&&direction*(next.top-scroll.top)>0,'Grouping grid did not scroll');
  }
 };
 // Loginom's list takes the number of a field for its place: over a gap «Вверх» stands still or doubles a number, and a new
 // field gets a number in use. Such a role is emptied from its end, where nothing is renumbered, and set up again below.
 const sparse=baseline.sparse_roles??[],used=[...baseline.keys,...baseline.measures];
 const leaving=[...used.filter(f=>!sparse.includes(f.disposition)&&wanted.get(f.name)!==f.disposition),...used.filter(f=>sparse.includes(f.disposition)).reverse()];
 for(const f of leaving){
  const role=f.disposition===6?'group':'measure',s=await select(f.name,role);
  await channel.perform({condition:'remove unrequested grouping field',initialObservation:s,ready,identity:()=>({name:f.name,record_id:f.record_id}),resolve:s=>{
   const e=s.ui.elements.find(e=>e.grouping_field?.field_key===f.name&&e.grouping_field.role===role&&e.allowed_actions.includes('press'));need(e,'Selected grouping field absent');return {verb:'press',ref:e.ref,key:'Delete'};}});
  const after=await observe('grouping field returned to available list');need(after.node_grouping.input_fields.find(x=>x.name===f.name)?.disposition===0,'Grouping removal not applied');
 }
 const total=plan.keys.length+plan.field_order.length+plan.functions.length;
 let fieldStep=0;
 const reportField=()=>stepPhase('configuring','transform.group_data',{kind:'fields',index:++fieldStep,total});
 for(const [names,disposition,role] of [[plan.keys.map(f=>f.name),6,'group'],[plan.field_order,7,'measure']])for(const [index,name] of names.entries()){
  reportField();
  let s=await observe('requested grouping membership');let f=s.node_grouping.input_fields.find(f=>f.name===name);
  if(f.disposition!==disposition){need(f.disposition===0,'Unexpected grouping role');s=await select(name,'available');
   await channel.perform({condition:'move field into grouping '+role,initialObservation:s,ready,identity:()=>({name,record_id:f.record_id,role}),resolve:s=>({verb:'click',ref:control(s,';GroupDataWizard;frmMoveButtons;btnMove'+(disposition===6?'0':'1')).ref})});
   s=await observe('requested grouping membership applied');f=s.node_grouping.input_fields.find(f=>f.name===name);need(f.disposition===disposition,'Grouping role did not apply');
  }
  s=await select(name,role);f=s.node_grouping.input_fields.find(f=>f.name===name);
  while(f.order>index){const old=f.order;
   await channel.perform({condition:'order grouping '+role+' field',initialObservation:s,ready,identity:()=>({name,record_id:f.record_id,order:old}),resolve:s=>({verb:'click',ref:control(s,';GroupDataWizard;btnUp').ref})});
   s=await observe('grouping order moved once');f=s.node_grouping.input_fields.find(f=>f.name===name);need(f.order===old-1,'Grouping order did not move by one');
  }
  need(f.order===index,'Grouping order mismatch');
 }
 for(const desired of plan.functions){
  reportField();
  let s=await select(desired.name,'measure'),field=s.node_grouping.input_fields.find(f=>f.name===desired.name);
  const concat=plan.measures.find(m=>m.input.name===desired.name&&m.function==='concat')?.concat;
  const concatMatches=f=>!concat||f.concat.separator===concat.separator&&f.concat.wrapper===concat.wrapper&&f.concat.unique===concat.unique
   &&f.concat.sort===(concat.order!=='none')&&(concat.order==='none'||f.concat.direction===(concat.order==='ASC'?0:1));
  if(field.functions===desired.mask&&concatMatches(field))continue;
  await channel.perform({condition:'open exact grouping factor editor',initialObservation:s,ready,identity:()=>({name:field.name,record_id:field.record_id}),resolve:s=>{
   const e=s.ui.elements.find(e=>e.grouping_field?.role==='measure'&&e.grouping_field.field_key===field.name&&e.allowed_actions.includes('double_click'));need(e,'Measure editor unavailable');return {verb:'double_click',ref:e.ref};}});
  const editorReady=s=>ready(s)&&s.wizard.factor_editor?.status==='rendered_factor_options'&&s.wizard.factor_editor.selected_field?.field_key===field.name
   &&same(s.node_grouping.selected_records,[field.record_id]);
  const options=['sum','count','min','max','average','median','mode','standard_deviation','unique_count','null_count','first','last','only','concat'];
  for(const enabled of [true,false])for(const [i,aggregation] of options.entries()){
   const wanted=(desired.mask&(1<<i))!==0;if(wanted!==enabled)continue;
   s=await channel.observe({condition:'factor options bound to requested input',readGrouping:true,ready:editorReady});
   const option=s.wizard.factor_editor.options.find(o=>o.aggregation===aggregation);need(option,'Aggregation option missing');
   if(option.checked===wanted)continue;need(option.enabled,'Requested aggregation is disabled');
   await channel.perform({condition:'set exact aggregation '+aggregation,initialObservation:s,ready:editorReady,identity:()=>({record_id:field.record_id,aggregation,value:wanted}),resolve:()=>({verb:'set_checked',ref:option.display_ref,checked:wanted})});
  }
  if(concat){
   for(const [key,value] of [['separator',concat.separator],['wrapper',concat.wrapper],['order',concat.order]]){
    s=await channel.observe({condition:'bound native concat '+key,readGrouping:true,ready:editorReady});
    const c=s.node_grouping.factor_concat?.[key];need(c,'Native concat control is unavailable: '+key);
    const choices=key==='order'?c.choices.filter(o=>({none:/без сортиров|не сортир/i,ASC:/возрастан/i,DESC:/убыван/i})[value].test(o.label)):c.choices.filter(o=>o.value===value);
    need(choices.length===1||key==='separator'&&choices.length===0&&c.editable,'Requested concat option is unavailable: '+key);
    const wanted=choices[0]?.value??value;if(c.value===wanted)continue;
    const element=state=>{const es=state.ui.elements.filter(e=>(e.tid===c.tid||e.identity?.anchor_tid===c.tid)&&e.role==='combobox');need(es.length===1,'Unique concat input required');return es[0];};
    if(key==='separator'&&c.editable){
     await channel.perform({condition:'set concat separator',initialObservation:s,ready:editorReady,identity:()=>({record_id:field.record_id,key,value}),resolve:state=>{
      const e=element(state);need(e.allowed_actions.includes('fill'),'Concat separator is not editable');return {verb:'fill',ref:e.ref,text:value};}});
     s=await channel.observe({condition:'concat separator edited',readGrouping:true,ready:editorReady});
     await channel.perform({condition:'commit concat separator',initialObservation:s,ready:editorReady,identity:()=>({record_id:field.record_id,key,value}),resolve:state=>({verb:'press',ref:element(state).ref,key:'Tab'})});
    }else{
     const index=c.choices.findIndex(o=>o.value===wanted),current=c.choices.findIndex(o=>o.value===c.value);
     need(current>=0,'Current concat option is unavailable: '+key);
     await channel.perform({condition:'open concat '+key,initialObservation:s,ready:editorReady,identity:()=>({record_id:field.record_id,key,value}),resolve:state=>({verb:'press',ref:element(state).ref,key:'ArrowDown'})});
     for(const keypress of [...Array(Math.abs(index-current)).fill(index>current?'ArrowDown':'ArrowUp'),'Enter']){
      s=await channel.observe({condition:'select native concat '+key,readGrouping:true,ready:editorReady});
      await channel.perform({condition:'choose concat '+key,initialObservation:s,ready:editorReady,identity:()=>({record_id:field.record_id,key,value}),resolve:state=>({verb:'press',ref:element(state).ref,key:keypress})});
     }
    }
    s=await channel.observe({condition:'verify native concat '+key,readGrouping:true,ready:editorReady});
    need(s.node_grouping.factor_concat?.[key]?.value===wanted,'Concat option did not apply: '+key);
   }
   s=await channel.observe({condition:'bound concat uniqueness',readGrouping:true,ready:editorReady});
   const tid=s.wizard.root_tid+';FactorEditDialog;cntCheckboxes;fs;fc;chkConcatUniqueOnly;DisplayEl';
   const es=s.ui.elements.filter(e=>e.tid===tid);need(es.length===1&&typeof es[0].check_state?.checked==='boolean','Concat uniqueness is unavailable');
   if(es[0].check_state.checked!==concat.unique)await channel.perform({condition:'set concat uniqueness',initialObservation:s,ready:editorReady,
    identity:()=>({record_id:field.record_id,unique:concat.unique}),resolve:()=>({verb:'set_checked',ref:es[0].ref,checked:concat.unique})});
  }
  s=await channel.observe({condition:'complete requested factor set',readGrouping:true,ready:editorReady});
  need(s.wizard.factor_editor.options.every((o,i)=>o.checked===((desired.mask&(1<<i))!==0)),'Factor set differs before Apply');
  await channel.perform({condition:'apply grouping factor to bound measure',initialObservation:s,ready:editorReady,identity:()=>({record_id:field.record_id,mask:desired.mask}),resolve:s=>({verb:'click',ref:control(s,';FactorEditDialog;btnApply').ref})});
  s=await observe('grouping factor applied');need(s.node_grouping.measures.find(f=>f.name===field.name)?.functions===desired.mask,'Applied aggregation bitset differs');
  need(concatMatches(s.node_grouping.measures.find(f=>f.name===field.name)),'Applied concat settings differ');
 }
 const after=(await observe('complete final grouping configuration')).node_grouping;
 need(same(after.keys.map(f=>f.name),plan.keys.map(f=>f.name))&&same(after.measures.map(f=>({name:f.name,mask:f.functions})),plan.functions),'Final grouping lists differ');
 need(same(after.options,expectedOptions),'Unrequested grouping options changed');
 const untouched=f=>({record_id:f.record_id,name:f.name,label:f.label,type:f.type,
  concat:plan.measures.some(m=>m.input.name===f.name&&m.function==='concat')?undefined:f.concat});
 need(same(after.input_fields.map(untouched),baseline.input_fields.map(untouched)),'Grouping changed input identity or unrelated options');
 return {verified:true,cleanup_complete:true,effect_possible:true,configuration:after,preservation:{input_identity:true,concat_options:!plan.measures.some(m=>m.function==='concat'),node_options:requested.length===0},requested_output:plan.measures.map(m=>({field:m.input.name,function:m.function,name:m.name,label:m.label}))};
}

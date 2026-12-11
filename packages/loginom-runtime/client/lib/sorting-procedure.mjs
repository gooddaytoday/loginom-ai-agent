import { isStudio75 } from './studio-version.mjs';
import {resolveSortingParameters} from './sorting-parameters.mjs';
const need=(v,m)=>{if(!v)throw Error(m);},same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export async function advanceSortingInputColumns(channel,request){
 const inline=s=>request.target.kind==='existing'&&s.prepared_node_context?.verified===true
  &&s.prepared_node_context.surface==='wizard'&&!s.prepared_node_context.input_port&&!s.prepared_node_context.output_port
  &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===request.target.ref[k])
  &&s.wizard?.status==='observed'&&s.wizard.stage==='input_mapping'&&s.wizard.title_status==='observed'
  &&s.wizard.title==='Настройка входных столбцов'&&s.wizard.owner_context?.status==='observed'
  &&s.wizard.input_port_context?.status!=='observed'&&s.wizard.port_context?.status!=='observed'
  &&s.wizard.controls.btnNext?.status==='observed'&&s.wizard.controls.btnNext.enabled===true
  &&s.wizard.controls.btnPrev?.status==='observed'&&s.wizard.controls.btnPrev.enabled===false
  &&s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';TuneDataSourceInputPortWizard;btnAddMappingColumn').length===1;
 const ready=s=>s.wizard?.stage==='sorting'&&s.node_sorting?.verified===true||inline(s);
 const initial=await channel.observe({condition:'sorting configuration or owned initial input columns',readSorting:true,ready});
 if(initial.wizard.stage==='sorting')return;
 await channel.perform({condition:'advance existing Sorting input columns once',initialObservation:initial,ready:inline,
  identity:s=>({node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref}),
  resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
   need(es.length===1,'Owned Sorting input-columns Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:'sorting'};}});
}
export async function configureSorting(channel,p,{newNode=false,bound=false}={}){
 const ready=s=>s.wizard?.stage==='sorting'&&s.node_sorting?.verified===true;
 const observe=condition=>channel.observe({condition,readSorting:true,ready});
 const initial=await observe('complete sorting configuration'),baseline=initial.node_sorting;
 need(!baseline.options.chkLocaleAware.switch_pressed||p.compare_with_locale===undefined,'Variable-driven sorting locale requires omission of the literal');
 bound=bound||(baseline.options.chkLocaleAware.switch_pressed&&p.compare_with_locale===undefined);
 need(p.max_threads===undefined||baseline.options.cbxMaxThreadCount.switch_pressed===false,'Variable-driven sorting maximum unsupported');
 need(p.keys!==undefined||baseline.keys.every(k=>!k.missing_input),'Existing sorting contains missing input keys; provide complete replacement keys');
 const plan=p.keys===undefined?baseline.keys:resolveSortingParameters(p,baseline.input_fields);
 need(plan.length>0,'Existing sorting requires nonempty keys');
 const element=(s,name,role,part)=>{const es=s.ui.elements.filter(e=>e.sorting_field?.field_key===name&&e.sorting_field.role===role&&e.sorting_field.part===part&&e.allowed_actions.includes('click'));need(es.length===1,'Sorting field control unavailable: '+name+'/'+part);return es[0];};
 const reveal=async(name,role,part='field')=>{
  let s=await observe('sorting field readiness');
  for(let attempt=0;attempt<130;attempt++){
   if(s.ui.elements.some(e=>e.sorting_field?.field_key===name&&e.sorting_field.role===role&&e.sorting_field.part===part&&e.allowed_actions.includes('click')))return s;
   const fields=role==='available'?s.node_sorting.input_fields.filter(f=>!s.node_sorting.keys.some(k=>k.name===f.name)):s.node_sorting.keys;
   const order=n=>fields.findIndex(f=>f.name===n),target=order(name);need(target>=0,'Sorting field disappeared');
   const visible=s.ui.elements.filter(e=>e.sorting_field?.role===role&&e.sorting_field.part==='field'&&e.scroll&&e.allowed_actions.includes('scroll')).sort((a,b)=>order(a.sorting_field.field_key)-order(b.sorting_field.field_key));
   need(visible.length&&attempt<129,'Sorting field cannot be revealed');const direction=target<order(visible[0].sorting_field.field_key)?-1:target>order(visible.at(-1).sorting_field.field_key)?1:0;
   need(direction!==0,'Sorting field is obscured');const anchor=visible[Math.floor(visible.length/2)],before=anchor.scroll;
   await channel.perform({condition:'reveal sorting field',initialObservation:s,ready,identity:()=>({name,role,scroll:before.ref}),resolve:()=>({verb:'scroll',ref:anchor.ref,delta_y:direction*400})});
   s=await observe('sorting scroll applied');const after=s.ui.elements.find(e=>e.scroll?.ref===before.ref)?.scroll;need(after&&direction*(after.top-before.top)>0,'Sorting grid did not scroll');
  }
 };
 const click=async(s,name,role,part,verb='click')=>channel.perform({condition:'sorting '+part+' '+name,initialObservation:s,ready,identity:()=>({name,role,part,record:element(s,name,role,part).sorting_field.record_id}),resolve:s=>({verb,ref:element(s,name,role,part).ref})});
 if(p.keys!==undefined){
  for(const f of baseline.keys)if(!plan.some(k=>k.name===f.name)){
   const s=await reveal(f.name,'selected','delete');await click(s,f.name,'selected','delete');need(!(await observe('unrequested sorting key removed')).node_sorting.keys.some(k=>k.name===f.name),'Sorting removal not applied');
  }
  for(const [index,wanted] of plan.entries()){
   let s=await observe('sorting membership');if(!s.node_sorting.keys.some(k=>k.name===wanted.name)){
    s=await reveal(wanted.name,'available');await click(s,wanted.name,'available','field','double_click');s=await observe('sorting key added');need(s.node_sorting.keys.some(k=>k.name===wanted.name),'Sorting addition not applied');
   }
   s=await reveal(wanted.name,'selected');await click(s,wanted.name,'selected','field');s=await observe('sorting key selected');
   let f=s.node_sorting.keys.find(k=>k.name===wanted.name);need(same(s.node_sorting.selections.selected,[f.record_id]),'Sorting selection differs');
   while(f.order>index){const old=f.order;
    await channel.perform({condition:'move sorting key up once',initialObservation:s,ready,identity:()=>({name:f.name,record_id:f.record_id,order:old}),resolve:s=>{
     const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';SortingWizard;SortingColumnCollection;btnMoveUp'&&e.allowed_actions.includes('click'));need(es.length===1,'Sorting Up unavailable');return {verb:'click',ref:es[0].ref};}});
    s=await observe('sorting key order changed');f=s.node_sorting.keys.find(k=>k.name===wanted.name);need(f.order===old-1,'Sorting priority did not move once');
   }
   need(f.order===index,'Sorting priority differs');
   for(const [property,part] of [['direction','direction'],['case_sensitive','case']])if(wanted[property]!==undefined&&f[property]!==wanted[property]){
    s=await reveal(wanted.name,'selected',part);await click(s,wanted.name,'selected',part);
    s=await observe('sorting '+property+' applied');f=s.node_sorting.keys.find(k=>k.name===wanted.name);need(f[property]===wanted[property],'Sorting '+property+' differs');
   }
  }
 }
 const optionBase=s=>s.wizard.root_tid+';SortingWizard;'+(isStudio75(s.loginom_build)?'':'SortingColumnCollection;');
 const locale=p.compare_with_locale??(newNode?true:baseline.options.chkLocaleAware.value);
 let s=await observe('sorting locale before change');need(bound||!s.node_sorting.options.chkLocaleAware.switch_pressed,'Variable-driven sorting locale unsupported');
 if(!bound&&s.node_sorting.options.chkLocaleAware.value!==locale){
  const localeTid=optionBase(s)+'chkLocaleAware;ValueControl;DisplayEl',rootTid=s.wizard.root_tid,rootRef=s.wizard.root_ref;
  need(typeof rootRef==='string','Sorting wizard owner unavailable');
  const localeControls=s.ui.elements.filter(e=>e.tid===localeTid&&e.signature?.check_state?.source==='loginom_ext'&&typeof e.signature.check_state.owner_ref==='string'&&e.allowed_actions.includes('set_checked'));
  need(localeControls.length===1,'Sorting locale control unavailable');
  const localeOwnerRef=localeControls[0].signature.check_state.owner_ref;
  const sameLocale=x=>x.wizard?.root_tid===rootTid&&x.wizard?.root_ref===rootRef;
  await channel.perform({condition:'set sorting locale explicitly',initialObservation:s,ready:x=>ready(x)&&sameLocale(x),
   identity:x=>({locale,root_tid:x.wizard?.root_tid,root_ref:x.wizard?.root_ref,owner_ref:x.ui.elements.find(e=>e.tid===localeTid&&e.signature?.check_state?.source==='loginom_ext')?.signature?.check_state?.owner_ref??null}),
   resolve:x=>{const es=x.ui.elements.filter(e=>e.tid===localeTid&&e.signature?.check_state?.source==='loginom_ext'&&e.signature.check_state.owner_ref===localeOwnerRef&&e.allowed_actions.includes('set_checked'));need(es.length===1,'Sorting locale control unavailable');return {verb:'set_checked',ref:es[0].ref,checked:locale};}});
 }
 if(p.max_threads!==undefined){
  s=await observe('sorting maximum before change');
  need(s.node_sorting.options.cbxMaxThreadCount.switch_pressed===false,'Variable-driven sorting maximum unsupported');
  if(s.node_sorting.options.cbxMaxThreadCount.value!==p.max_threads){
   const rootTid=s.wizard.root_tid,rootRef=s.wizard.root_ref,initialField=s.wizard?.settings?.fields?.max_threads;
   need(typeof rootRef==='string'&&initialField?.status==='observed'&&typeof initialField.owner_ref==='string'&&typeof initialField.input_ref==='string','Sorting maximum field owner unavailable');
   const tid=optionBase(s)+'cbxMaxThreadCount;ValueControl';
   const sameField=x=>x.wizard?.stage==='sorting'&&x.wizard.root_tid===rootTid&&x.wizard.root_ref===rootRef
    &&x.wizard?.settings?.fields?.max_threads?.status==='observed'
    &&x.wizard.settings.fields.max_threads.owner_ref===initialField.owner_ref
    &&x.wizard.settings.fields.max_threads.input_ref===initialField.input_ref;
   await channel.perform({condition:'open sorting maximum choices',initialObservation:s,ready:x=>ready(x)&&sameField(x),
    identity:x=>({node:x.prepared_node_context,root_tid:x.wizard?.root_tid,root_ref:x.wizard?.root_ref,owner_ref:x.wizard?.settings?.fields?.max_threads?.owner_ref,input_ref:x.wizard?.settings?.fields?.max_threads?.input_ref}),
    resolve:x=>{need(sameField(x),'Sorting maximum field owner changed');
     const es=x.ui.elements.filter(e=>e.tid===tid+';trg_picker'&&e.wizard_combo?.kind==='picker'&&e.wizard_combo.field.scope==='sorting'&&e.wizard_combo.field.name==='max_threads'&&e.wizard_combo.field.owner_ref===initialField.owner_ref&&e.wizard_combo.field.input_ref===initialField.input_ref&&e.allowed_actions.includes('click'));
     need(es.length===1,'Sorting maximum picker unavailable');return {verb:'click',ref:es[0].ref};}});
   const label=p.max_threads===0?'Автоопределение':String(p.max_threads);
   const choice=s=>s.ui.elements.filter(e=>e.tid===tid+';boundlist;'+label&&e.wizard_combo?.kind==='option'
    &&e.wizard_combo.field.scope==='sorting'&&e.wizard_combo.field.name==='max_threads'&&e.wizard_combo.label===label
    &&e.wizard_combo.field.owner_ref===initialField.owner_ref&&e.wizard_combo.field.input_ref===initialField.input_ref
    &&e.allowed_actions.includes('select_wizard_option'));
   // An expanded native combo can temporarily return null; keep the scalar reader strict.
   // The option still needs the same verified wizard/node and exact combo owner.
   const owned=s=>s.wizard?.stage==='sorting'&&s.wizard.root_tid===rootTid&&s.wizard.root_ref===rootRef
    &&s.prepared_node_context?.verified===true
    &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===baseline.node_context[k]);
   const pickerReady=s=>owned(s)&&choice(s).length===1;
   const opened=await channel.observe({condition:'sorting maximum choices',readSorting:true,ready:pickerReady});
   await channel.perform({condition:'select sorting literal maximum',initialObservation:opened,ready:pickerReady,
    identity:()=>({max_threads:p.max_threads}),resolve:s=>({verb:'select_wizard_option',ref:choice(s)[0].ref})});
   if(p.max_threads===0){
    // The native editable combo exposes string "0" until blur; Tab commits
    // numeric 0 and its Auto display. Do not relax the strict scalar reader.
    const field=choice(opened)[0].wizard_combo.field;
    const editor=s=>s.ui.elements.filter(e=>e.ref===s.wizard?.settings?.fields?.max_threads?.input_ref&&e.allowed_actions.includes('press'));
    const editorReady=s=>{const f=s.wizard?.settings?.fields?.max_threads;return owned(s)&&f?.status==='observed'&&!f.truncated
     &&[label,'0'].includes(f.value)&&f.owner_ref===field.owner_ref&&f.input_ref===field.input_ref&&editor(s).length===1;};
    const draft=await channel.observe({condition:'sorting automatic maximum editor',readSorting:false,ready:editorReady});
    await channel.perform({condition:'commit sorting automatic maximum',initialObservation:draft,ready:editorReady,
     identity:s=>({node:s.prepared_node_context,owner_ref:field.owner_ref,input_ref:field.input_ref,max_threads:0}),
     resolve:s=>({verb:'press',ref:editor(s)[0].ref,key:'Tab'})});
   }
   s=await observe('sorting maximum applied');
   need(s.node_sorting.options.cbxMaxThreadCount.value===p.max_threads&&s.node_sorting.options.cbxMaxThreadCount.switch_pressed===false,'Sorting maximum threads differs');
  }
 }
 const after=(await observe('complete final sorting configuration')).node_sorting;
 need(same(after.keys.map(k=>k.name),plan.map(k=>k.name))&&after.keys.every((k,i)=>!k.missing_input&&k.direction===plan[i].direction&&(plan[i].case_sensitive===undefined||k.case_sensitive===plan[i].case_sensitive)),'Final sorting keys differ');
 need(same(after.input_fields,baseline.input_fields)&&same(after.options.chkBufferWhole,baseline.options.chkBufferWhole)&&(p.max_threads===undefined?same(after.options.cbxMaxThreadCount,baseline.options.cbxMaxThreadCount):after.options.cbxMaxThreadCount.value===p.max_threads&&after.options.cbxMaxThreadCount.switch_pressed===false),'Unrequested sorting settings changed');
 need(bound?same(after.options.chkLocaleAware,baseline.options.chkLocaleAware):after.options.chkLocaleAware.value===locale,'Sorting locale differs');
 return {verified:true,cleanup_complete:true,effect_possible:true,configuration:after,preservation:{input_identity:true,cache:true,threads:p.max_threads===undefined}};
}

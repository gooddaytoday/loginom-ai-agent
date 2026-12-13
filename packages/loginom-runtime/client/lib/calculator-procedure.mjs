import {resolveCalculatorPatch,planCalculatorEdits} from './calculator-parameters.mjs';
import {rejectUnchangedCalculatorDraft} from './calculator-request-refusal.mjs';

const requireValue=(ok,message)=>{if(!ok)throw Error(message);};
const types={integer:'Целый',real:'Вещественный',string:'Строковый',boolean:'Логический',datetime:'Дата/Время'};
const semantic=e=>Object.fromEntries(['name','label','type','formula','replace','intermediate','cached','description'].map(k=>[k,e[k]]));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const control=(s,suffix,verb)=>{
 const matches=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+suffix&&e.allowed_actions.includes(verb));
 requireValue(matches.length===1,'Unique calculator control unavailable: '+suffix);return matches[0];
};
// An existing Calculator with inline input mapping can open on «Настройка входных столбцов», like Grouping,
// Sorting and Reform (live r03 after its lost links were deleted). Advance that owned page once.
export async function advanceCalculatorInputColumns(channel,request){
 const inline=s=>request.target.kind==='existing'&&s.prepared_node_context?.verified===true
  &&s.prepared_node_context.surface==='wizard'&&!s.prepared_node_context.input_port&&!s.prepared_node_context.output_port
  &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===request.target.ref[k])
  &&s.wizard?.status==='observed'&&s.wizard.stage==='input_mapping'&&s.wizard.title_status==='observed'
  &&s.wizard.title==='Настройка входных столбцов'&&s.wizard.owner_context?.status==='observed'
  &&s.wizard.input_port_context?.status!=='observed'&&s.wizard.port_context?.status!=='observed'
  &&s.wizard.controls.btnNext?.status==='observed'&&s.wizard.controls.btnNext.enabled===true
  &&s.wizard.controls.btnPrev?.status==='observed'&&s.wizard.controls.btnPrev.enabled===false
  &&s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';TuneDataSourceInputPortWizard;btnAddMappingColumn').length===1;
 const ready=s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true||inline(s);
 const initial=await channel.observe({condition:'calculator expression page or owned initial input columns',readCalculator:true,ready});
 if(initial.wizard.stage==='calculator')return;
 await channel.perform({condition:'advance existing Calculator input columns once',initialObservation:initial,ready:inline,
  identity:s=>({node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref}),
  resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
   requireValue(es.length===1,'Owned Calculator input-columns Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:'calculator'};}});
}

export async function previewCalculator(channel) {
 const ready=s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true;
 const before=await channel.observe({condition:'calculator preview available',readCalculator:true,ready});
 await channel.perform({condition:'preview calculator formulas before completion',initialObservation:before,ready,
  identity:s=>s.prepared_node_context,resolve:s=>({verb:'click',ref:control(s,';CalcDataWizard;btnPreview','click').ref})});
 const preview=await channel.observe({condition:'owned calculator preview result',ready:s=>s.wizard?.calculator_preview?.status==='observed'});
 await channel.perform({condition:'close owned calculator preview',initialObservation:preview,
  ready:s=>s.wizard?.calculator_preview?.status==='observed',identity:s=>s.wizard.calculator_preview,
  resolve:s=>({verb:'click',ref:control(s,';CalcPreviewForm;p.h;close','click').ref})});
 const after=await channel.observe({condition:'calculator returned from preview',readCalculator:true,ready:s=>ready(s)&&s.ui.dialogs.length===0});
 requireValue(same(before.node_calculator.expressions.map(semantic),after.node_calculator.expressions.map(semantic)),
  'Calculator expressions changed during preview');
 requireValue(preview.wizard.calculator_preview.errors.length===0,
  'CALCULATOR_PREVIEW_FORMULA_ERROR: '+preview.wizard.calculator_preview.errors.join('\n'));
 return {status:'accepted_by_loginom_preview',settings_applied:false};
}

// The language is one native setting for the whole node. Its button is a split
// button: the arrow opens the menu, whose portal items are the two choices.
async function selectCalculatorSyntax(channel,syntax) {
 const ready=s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true;
 let s=await channel.observe({condition:'calculator language before change',readCalculator:true,ready});
 if(s.node_calculator.syntax===syntax)return s;
 await channel.perform({condition:'open calculator language menu',initialObservation:s,ready,identity:s=>s.prepared_node_context,
  resolve:s=>({verb:'press',ref:control(s,';CalcDataWizard;btnCalcMode','press').ref,key:'ArrowDown'})});
 const item=';CalcDataWizard;btnCalcMode;mn;'+(syntax==='javascript'?'cmJavaScript':'cmExpression');
 s=await channel.observe({condition:'calculator language choices',readCalculator:true,ready:s=>ready(s)&&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+item&&e.allowed_actions.includes('click'))});
 await channel.perform({condition:'choose calculator language',initialObservation:s,ready,identity:s=>s.prepared_node_context,
  resolve:s=>({verb:'click',ref:control(s,item,'click').ref})});
 s=await channel.observe({condition:'calculator language changed',readCalculator:true,ready:s=>ready(s)&&s.ui.dialogs.length===0&&s.node_calculator.syntax===syntax});
 return s;
}

export async function configureCalculator(channel,parameters,{newNode=false,createdByOperation=false,recoverRejectedRequest=false,captureBaseline}={}) {
 const ready=s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true;
 const observe=condition=>channel.observe({condition,readCalculator:true,ready});
 const baseline=await observe('complete calculator configuration before patch');
 captureBaseline?.(structuredClone(baseline));
 let plan;
 try {plan=resolveCalculatorPatch(parameters,baseline.node_calculator,baseline.node_calculator.input_fields,{newNode,removeDefault:newNode&&createdByOperation});}
 catch(error){
  if(recoverRejectedRequest&&!newNode)await rejectUnchangedCalculatorDraft(channel,baseline,error);
  throw error;
 }
 if(parameters.syntax!==undefined)await selectCalculatorSyntax(channel,parameters.syntax);
 const identities=new Map(baseline.node_calculator.expressions.map(e=>[e.name,e.record_id]));
 const row=(s,id)=>s.node_calculator?.expressions.find(e=>e.record_id===id);
 const select=async id=>{
  let s=await observe('select calculator expression by retained record');
  // A complete native store does not imply that every rendered row can be
  // clicked. Scroll through visible rows of this grid with the existing guard.
  for(let attempt=0;attempt<=128;attempt++) {
   const e=row(s,id);requireValue(e,'Expression identity disappeared');
   const prefix=s.wizard.root_tid+';CalcDataWizard;colExpressionName_';
   const target=s.ui.elements.find(c=>c.tid===prefix+e.name&&c.allowed_actions.includes('click'));
   if(target?.interaction?.state==='point_observed')break;
   const visible=s.ui.elements.filter(c=>c.tid?.startsWith(prefix)&&c.interaction?.state==='point_observed'
    &&c.allowed_actions.includes('scroll')&&c.scroll).map(c=>({control:c,
     expression:s.node_calculator.expressions.find(r=>prefix+r.name===c.tid)})).filter(c=>c.expression);
   requireValue(attempt<128&&visible.length>0&&new Set(visible.map(c=>c.control.scroll.ref)).size===1,'Calculator expression cannot be revealed in its grid');
   visible.sort((a,b)=>a.expression.index-b.expression.index);
   const direction=e.index<visible[0].expression.index?-1:e.index>visible.at(-1).expression.index?1:0;
   requireValue(direction!==0,'Calculator expression is obscured within the visible rows');
   const anchor=visible[Math.floor(visible.length/2)].control,previous=anchor.scroll;
   const distance=Math.max(24,Math.min(1000,Math.floor(visible.at(-1).control.bounding_box.y-visible[0].control.bounding_box.y)));
   await channel.perform({condition:'reveal retained calculator expression',initialObservation:s,ready,
    identity:()=>({record_id:id,scroll_owner:previous.ref}),resolve:()=>({verb:'scroll',ref:anchor.ref,delta_y:direction*distance})});
   s=await observe('calculator expression grid scrolled');
   const next=s.ui.elements.find(c=>c.tid?.startsWith(prefix)&&c.scroll?.ref===previous.ref)?.scroll;
   requireValue(next&&direction*(next.top-previous.top)>0,'Calculator expression scroll made no progress');
  }
  if(row(s,id).selected)return s;
  await channel.perform({condition:'select retained expression',initialObservation:s,ready:s=>ready(s)&&!!row(s,id),identity:()=>({record_id:id}),
   resolve:s=>({verb:'click',ref:control(s,';CalcDataWizard;colExpressionName_'+row(s,id).name,'click').ref})});
  return observe('selected calculator expression');
 };
 for(const change of planCalculatorEdits(plan,baseline.node_calculator.input_fields)) {
  let s,recordId=change.before?.record_id,addedTo=null;
  if(recordId)s=await select(recordId);
  else {
   s=await observe('calculator before adding one expression');const beforeIds=s.node_calculator.expressions.map(e=>e.record_id);addedTo=beforeIds;
   await channel.perform({condition:'add one calculator expression',initialObservation:s,ready,
    identity:s=>({node:s.prepared_node_context,record_ids:beforeIds}),
    resolve:s=>({verb:'click',ref:control(s,';CalcDataWizard;btnAddExpr','click').ref})});
   // Adding opens the parameter editor. Its selected row is the newly added
   // expression; the full native store is read again only after Apply.
   s=await channel.observe({condition:'new calculator expression editor',ready:s=>s.wizard?.stage==='calculator'&&s.wizard.expression_parameters?.status==='observed'});
   recordId=null;
  }
  const patch=change.after;
  if(change.before) {
   requireValue(same(semantic(row(s,recordId)),semantic(change.before)),'Expression changed since patch planning');
   if(['name','label','type','intermediate','cached'].some(k=>patch[k]!==change.before[k])) {
    await channel.perform({condition:'edit retained calculator parameters',initialObservation:s,ready,
     identity:()=>({record_id:recordId}),resolve:s=>({verb:'double_click',ref:control(s,';CalcDataWizard;colExpressionName_'+row(s,recordId).name,'double_click').ref})});
   }
  }
  if(!change.before||['name','label','type','intermediate','cached'].some(k=>patch[k]!==change.before[k])) {
   for(const [key,value] of Object.entries({name:patch.name,label:patch.label,type_label:types[patch.type]})) {
    s=await channel.observe({condition:'calculator parameter '+key,ready:s=>s.wizard?.stage==='calculator'&&s.wizard.expression_parameters?.fields[key]?.status==='observed'});
    const field=s.wizard.expression_parameters.fields[key];if(field.value===value)continue;
    if(key==='type_label') {
     const combo=s.ui.elements.find(e=>e.wizard_combo?.kind==='picker'&&e.wizard_combo.field?.name==='type_label'&&e.allowed_actions.includes('click'));
     requireValue(combo,'Calculator type dropdown unavailable');
     await channel.perform({condition:'open calculator type choices',initialObservation:s,ready:s=>s.wizard.expression_parameters?.status==='observed',
      identity:s=>s.wizard.expression_parameters.selected_expression,resolve:()=>({verb:'click',ref:combo.ref})});
     s=await channel.observe({condition:'calculator type choice '+value,ready:s=>s.ui.elements.some(e=>e.wizard_combo?.kind==='option'&&e.wizard_combo.label===value&&e.wizard_combo.field?.name==='type_label'&&e.allowed_actions.includes('select_wizard_option'))});
     await channel.perform({condition:'select calculator type '+value,initialObservation:s,ready:s=>s.ui.elements.some(e=>e.wizard_combo?.kind==='option'&&e.wizard_combo.label===value&&e.wizard_combo.field?.name==='type_label'),
      identity:()=>({type:value}),resolve:s=>({verb:'select_wizard_option',ref:s.ui.elements.find(e=>e.wizard_combo?.kind==='option'&&e.wizard_combo.label===value&&e.wizard_combo.field?.name==='type_label').ref})});
    } else await channel.perform({condition:'set calculator '+key,initialObservation:s,ready:s=>s.wizard.expression_parameters?.fields[key]?.status==='observed',
     identity:s=>({editor:s.wizard.expression_parameters.root_ref,expression:s.wizard.expression_parameters.selected_expression,key}),
     resolve:s=>({verb:'set_wizard_field',ref:s.wizard.expression_parameters.fields[key].input_ref,text:value})});
   }
   // A new expression opens unchecked (default-expression check in the patch plan).
   for(const key of ['intermediate','cached'].filter(k=>patch[k]!==(change.before?change.before[k]:false))) {
    const option=state=>state.wizard?.expression_parameters?.options?.[key];
    s=await channel.observe({condition:'calculator option '+key,ready:s=>s.wizard?.stage==='calculator'&&option(s)?.status==='observed'});
    requireValue(option(s).enabled===true,'Calculator option unavailable: '+key);
    if(option(s).value!==patch[key]) {
     await channel.perform({condition:'set calculator '+key,initialObservation:s,ready:s=>option(s)?.status==='observed',
      identity:s=>({editor:s.wizard.expression_parameters.root_ref,expression:s.wizard.expression_parameters.selected_expression,key}),
      resolve:s=>{const refs=[option(s).input_ref,option(s).display_ref];
       const box=s.ui.elements.find(e=>refs.includes(e.ref)&&e.allowed_actions.includes('set_checked')&&e.interaction?.state==='point_observed');
       requireValue(box,'Calculator option checkbox is not painted: '+key);return {verb:'set_checked',checked:patch[key],ref:box.ref};}});
     s=await channel.observe({condition:'calculator option '+key+' read back',ready:s=>option(s)?.status==='observed'});
    }
    requireValue(option(s).value===patch[key],'Calculator option '+key+' was not set');
   }
   s=await channel.observe({condition:'calculator parameters ready to apply',ready:s=>s.wizard.expression_parameters?.status==='observed'});
   await channel.perform({condition:'apply calculator expression parameters',initialObservation:s,ready:s=>s.wizard.expression_parameters?.status==='observed',
    identity:s=>s.wizard.expression_parameters.selected_expression,
    resolve:s=>({verb:'apply_expression_parameters',ref:control(s,';ExprDataEditForm;btnApply','apply_expression_parameters').ref})});
  }
  s=await observe('applied calculator expression identity');
  const found=s.node_calculator.expressions.filter(e=>e.name===patch.name);
  requireValue(found.length===1&&(!recordId||found[0].record_id===recordId),'Applied expression identity differs');recordId=found[0].record_id;
  if(addedTo)requireValue(!addedTo.includes(recordId)&&s.node_calculator.expressions.length===addedTo.length+1
   &&addedTo.every(id=>s.node_calculator.expressions.some(e=>e.record_id===id)), 'Adding an expression replaced or duplicated another record');
  requireValue(found[0].label===patch.label&&found[0].type===patch.type,'Applied expression parameters differ');
  if(found[0].replace!==patch.replace) {
   await channel.perform({condition:'calculator replacement mode',initialObservation:s,ready:s=>ready(s)&&row(s,recordId)?.selected===true,
    identity:()=>({record_id:recordId,replace:patch.replace}),resolve:s=>({verb:'click',ref:control(s,';CalcDataWizard;btnReplaceField','click').ref})});
   s=await observe('calculator replacement applied');requireValue(row(s,recordId)?.replace===patch.replace,'Replacement mode differs');
  }
  if(row(s,recordId).formula!==patch.formula) {
   await channel.perform({condition:'replace selected calculator formula',initialObservation:s,ready:s=>ready(s)&&row(s,recordId)?.selected===true,
    identity:()=>({record_id:recordId}),resolve:s=>({verb:'replace_expression',ref:control(s,';CalcDataWizard;cmpExpression','replace_expression').ref,text:patch.formula})});
  }
  s=await observe('calculator formula and untouched options read back');
  requireValue(same(semantic(row(s,recordId)),semantic(patch)),'Calculator expression readback differs');identities.set(patch.name,recordId);
 }
 if(plan.discard_default){
  const original=plan.discard_default,s=await select(original.record_id);
  requireValue(same(semantic(row(s,original.record_id)),semantic(original)), 'New Calculator template changed before deletion');
  const retained=s.node_calculator.expressions.filter(e=>e.record_id!==original.record_id);
  requireValue(retained.length===plan.expressions.length&&retained.length>0,'Requested expressions must exist before template deletion');
  await channel.perform({condition:'delete only this new Calculator untouched template',initialObservation:s,
   ready:s=>ready(s)&&row(s,original.record_id)?.selected===true&&same(semantic(row(s,original.record_id)),semantic(original)),
   identity:()=>({record_id:original.record_id,template:semantic(original)}),
   resolve:s=>{
    const button=control(s,';CalcDataWizard;btnDelExpr','click');
    // At 1024px the editor toolbar covers Delete. Loginom documents Delete
    // on the expression list; retain the exact selected template and readback.
    return button.interaction?.state==='point_observed'?{verb:'click',ref:button.ref}
     :{verb:'press',ref:control(s,';CalcDataWizard;colExpressionName_'+original.name,'press').ref,key:'Delete'};
   }});
  const after=await observe('new Calculator template deleted');
  requireValue(!row(after,original.record_id)&&after.node_calculator.expressions.length===retained.length
   &&retained.every(e=>same(semantic(row(after,e.record_id)),semantic(e))),'Template deletion changed another expression');
  identities.delete(original.name);
 }
 // Move existing records with Loginom controls. Never delete/recreate expressions
 // to obtain an order: dependent references and unrequested options survive.
 for(const [index,name] of (parameters.order===undefined?[]:plan.order).entries()) {
  const id=identities.get(name);let s=await observe('calculator expression position');
  if(row(s,id)?.index===index)continue;
  s=await select(id);
  while(row(s,id).index>index) {
   const before=row(s,id).index;
   await channel.perform({condition:'move calculator expression up one row',initialObservation:s,ready,
    identity:()=>({record_id:id,index:before}),resolve:s=>({verb:'click',ref:control(s,';CalcDataWizard;btnExprUp','click').ref})});
   s=await observe('calculator expression order changed');requireValue(row(s,id).index===before-1,'Expression order did not change exactly once');
  }
 }
 const final=await observe('complete configured calculator readback');
 requireValue(same(final.node_calculator.expressions.map(semantic),plan.expressions.map(semantic)),'Complete calculator differs from requested patch');
 return {verified:true,cleanup_complete:true,effect_possible:plan.changes.length>0||parameters.order!==undefined||(parameters.syntax!==undefined&&parameters.syntax!==(baseline.node_calculator.syntax??'expression')),
  before:baseline.node_calculator,configuration:final.node_calculator,settings_applied:false};
}

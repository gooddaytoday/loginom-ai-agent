import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makeNeuralNetClassContextCode(binding){
 validatePreparedNodeContext(binding);
 return `async page=>{
  const binding=${JSON.stringify(binding)}, readNode=${readPreparedNodeContext.toString()};
  const before=await readNode(page,binding);
  if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port)
   return {verified:false,reason:'neural_class_wizard_owner'};
  const result=await page.evaluate(${readNeuralNetClassBrowser.toString()},binding.workflow_ref.prefix);
  const after=await readNode(page,binding);
  return JSON.stringify(before)===JSON.stringify(after)?{...result,node_context:after}:{verified:false,reason:'neural_class_wizard_changed'};
 }`;
}

export function readNeuralNetClassBrowser(prefix){
 const base=prefix+';WizrdMCF',exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const visible=element=>element?.checkVisibility({checkVisibilityCSS:true});
 const unique=tid=>{const es=exact(tid).filter(visible);return es.length===1?es[0]:null;};
 const root=unique(base),title=unique(base+';cardWizardPanel;p.h;p.t');
 if(!root||!title||!root.contains(title))return {verified:false,reason:'neural_class_wizard_root'};
 const normalize=value=>String(value??'').trim().toLowerCase().replaceAll('ё','е').replace(/:\s*$/,'').replace(/\s+/g,' ');
 const component=element=>{const value=globalThis.Ext?.getCmp?.(element.id);return value?.el?.dom===element&&typeof value.getValue==='function'?value:null;};
 const number=value=>{
  if(typeof value==='number')return Number.isFinite(value)?value:null;
  if(typeof value!=='string'||!/^\d+(?:[.,]\d+)?$/.test(value.trim()))return null;
  const parsed=Number(value.trim().replace(',','.'));return Number.isFinite(parsed)?parsed:null;
 };
 const page=normalize(title.textContent);
 if(page==='разбиение на множества'){
  const tid=base+';LearnPartitionWizard;RandSeedEdit;edtRandSeed;ValueControl',input=unique(tid);
  if(!input||!root.contains(input))return {verified:false,reason:'neural_class_seed'};
  const control=component(input);
  if(!control)return {verified:false,reason:'neural_class_seed'};
  const raw=control.getValue();
  const value=typeof raw==='string'&&/^\d+$/.test(raw)?Number(raw):raw;
  if(!Number.isSafeInteger(value))return {verified:false,reason:'neural_class_seed_value'};
  return {verified:true,fields:{seed:{tid,value}}};
 }
 const expected=page==='настройка параметров нейросети'?[
  ['layers',['количество скрытых слоев'],'choice'],
  ['restarts',['количество рестартов'],'number'],
  ['regularization',['коэффициент регуляризации'],'number'],
  ['max_epochs',['максимальное количество эпох'],'number'],
  ['continue_training',['продолжить обучение'],'boolean'],
 ]:page==='настройка автоматического подбора параметров нейросети'?[
  ['tune_structure',['подобрать структуру'],'boolean'],
  ['tune_regularization',['подобрать коэффициент регуляризации','подобрать коэффицент регуляризации'],'boolean'],
 ]:null;
 if(!expected)return {verified:false,reason:'neural_class_wizard_page'};
 const controls=[...root.querySelectorAll('[data-tid$=";ValueControl"]')].filter(visible).flatMap(element=>{
  const control=component(element),tid=element.getAttribute('data-tid');
  if(!control||!tid.startsWith(base+';'))return [];
  let label=control.getFieldLabel?.()||control.fieldLabel||control.boxLabel;
  for(let parent=element.parentElement;!label&&parent&&parent!==root;parent=parent.parentElement){
   // Stop at the first enclosing form item carrying a label. A card or
   // fieldset containing several editors cannot identify a single control.
   const labels=[...parent.querySelectorAll('label')].filter(visible);
   if(labels.length>1)break;
   if(labels.length===1)label=labels[0].textContent;
  }
  return [{tid,control,label:normalize(label)}];
 });
 const fields={};
 for(const [key,labels,kind] of expected){
  const matches=controls.filter(item=>labels.includes(item.label)
   ||key==='continue_training'&&item.tid.endsWith(';pedContinueTraining;ValueControl'));
  if(matches.length!==1)return {verified:false,reason:'neural_class_control_'+key};
  const {tid,control}=matches[0];
  const value=kind==='choice'?control.getRawValue?.():kind==='number'?number(control.getValue()):control.getValue();
  if(kind==='choice'?(typeof value!=='string'||!value.trim()):kind==='number'?value===null:typeof value!=='boolean')
   return {verified:false,reason:'neural_class_value_'+key};
  fields[key]={tid,value};
 }
 return {verified:true,fields};
}

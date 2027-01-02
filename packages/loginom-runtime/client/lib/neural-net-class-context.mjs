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
 const visible=element=>element?.checkVisibility?.({checkVisibilityCSS:true})===true
  &&!element.closest?.('.x-hidden-offsets,.x-hide-display,.x-hide-visibility');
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
 if(!expected)return {verified:false,reason:'neural_class_wizard_page',page};
 const cardTid=page==='настройка параметров нейросети'?base+';NeuralNetParamsWizard':base+';NeuralNetAutofitWizard';
 const scope=unique(cardTid)??root;
 const readLabels=container=>[...new Set(
  [...(container?.querySelectorAll?.('label,.x-form-item-label-text,.x-form-cb-label')??[])]
   .filter(visible).map(node=>normalize(node.textContent)).filter(Boolean)
 )];
 const extractLabels=(element,control,tid)=>{
  const own=[...new Set([control.getFieldLabel?.(),control.fieldLabel,control.getBoxLabel?.(),control.boxLabel]
   .map(normalize).filter(Boolean))];
  if(own.length)return own;
  const self=readLabels(element);
  if(self.length===1)return self;
  if(tid.endsWith(';ValueControl')){
   const owner=unique(tid.slice(0,-';ValueControl'.length));
   if(owner&&scope.contains(owner)){const ownerLabels=readLabels(owner);if(ownerLabels.length===1)return ownerLabels;}
  }
  const legend=element.closest?.('legend');
  if(legend&&scope.contains(legend)){
   const header=[...new Set([...(legend.querySelectorAll?.('.x-fieldset-header-text')??[])]
    .filter(visible).map(node=>normalize(node.textContent)).filter(Boolean))];
   if(header.length===1)return header;
  }
  for(let parent=element.parentElement;parent&&parent!==scope&&parent!==root;parent=parent.parentElement){
   // Stop at the first enclosing form item carrying a label. A card or
   // fieldset containing several editors cannot identify a single control.
   const labels=readLabels(parent);
   if(labels.length>1)break;
   if(labels.length===1)return labels;
  }
  return [];
 };
 const controls=[...scope.querySelectorAll('[data-tid$=";ValueControl"],.x-form-type-checkbox,.x-fieldset-header-checkbox')].filter(visible).flatMap(element=>{
  const ownTid=element.getAttribute('data-tid');
  if(!ownTid&&element.parentElement?.closest?.('[data-tid$=";ValueControl"]')){
   const wrapper=element.parentElement.closest('[data-tid$=";ValueControl"]');
   if(scope.contains(wrapper)&&visible(wrapper)&&component(wrapper))return [];
  }
  const control=component(element),tid=ownTid||element.closest?.('[data-tid]')?.getAttribute('data-tid');
  if(!control||!tid?.startsWith(base+';'))return [];
  return [{tid,control,labels:extractLabels(element,control,tid)}];
 });
 const observed=()=>controls.slice(0,20).map(({tid,labels,control})=>({
  tid:tid.slice(base.length),xtype:control.xtype??null,labels,value_type:typeof control.getValue?.(),
 }));
 const fields={};
 for(const [key,labels,kind] of expected){
  const matches=controls.filter(item=>item.labels.some(label=>labels.includes(label))
   ||key==='continue_training'&&item.tid.endsWith(';pedContinueTraining;ValueControl'));
  if(matches.length!==1)return {verified:false,reason:'neural_class_control_'+key,page,observed:observed()};
  const {tid,control}=matches[0];
  const value=kind==='choice'?control.getRawValue?.():kind==='number'?number(control.getValue()):control.getValue();
  if(kind==='choice'?(typeof value!=='string'||!value.trim()):kind==='number'?value===null:typeof value!=='boolean')
   return {verified:false,reason:'neural_class_value_'+key,page,observed:observed()};
  fields[key]={tid,value};
 }
 return {verified:true,fields};
}

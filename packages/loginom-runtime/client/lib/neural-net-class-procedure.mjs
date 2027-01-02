import {bindReformInput} from './reform-input.mjs';
import {observeOutputDefinitionPage,readOutputDefinitionPages} from './import-definition-pages.mjs';
import {configureLogRegressionNormalization} from './log-regression-normalization.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {resolveNeuralNetClassRoles} from './neural-net-class-parameters.mjs';
import {NodeReadinessTimeout} from './node-procedure.mjs';

const need=(valid,message)=>{if(!valid)throw Error('NeuralnetClass: '+message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const normalized=text=>String(text).trim().toLowerCase().replaceAll('ё','е');
const zeroLayers='Без скрытых слоев';
const unique=(state,filter,message)=>{
 const controls=state.ui.elements.filter(filter);
 need(controls.length===1,message);
 return controls[0];
};
const controlAt=(state,tid,verb)=>unique(state,e=>e.allowed_actions.includes(verb)
 &&(e.tid===tid||e.tid==null&&e.identity?.anchor_tid===tid&&e.signature?.tag==='input'),
 'one owned control is required: '+tid);
const actionAt=(state,tid,verb)=>controlAt(state,tid,verb).ref;
const centerOffscreen=(el,viewport)=>{
 const b=el?.bounding_box;
 if(!b||!viewport||![b.x,b.y,b.width,b.height,viewport.width,viewport.height].every(Number.isFinite))return false;
 const x=b.x+b.width/2,y=b.y+b.height/2;
 return x<0||y<0||x>=viewport.width||y>=viewport.height;
};
const needsReveal=(el,state)=>['outside_viewport','point_not_observed'].includes(el?.interaction?.state)
 ||centerOffscreen(el,state.geometry?.viewport);

async function revealControl(channel,state,observe,ready,find,label){
 const pickAnchor=(s,scrollRef)=>{
  const prefix=s.wizard.root_tid+';';
  return s.ui.elements.find(e=>e.scroll?.ref===scrollRef&&e.enabled===true
   &&e.interaction?.state==='point_observed'&&e.allowed_actions.includes('scroll')
   &&(e.tid?.startsWith(prefix)||e.identity?.anchor_tid?.startsWith(prefix)));
 };
 for(let attempt=0;attempt<8;attempt++){
  const target=find(state);
  if(!needsReveal(target,state))return state;
  const scroll=target.scroll;
  need(scroll&&Number.isFinite(scroll.top)&&Number.isFinite(scroll.max_top)&&scroll.max_top>0,
   'control cannot be revealed in its pane: '+label);
  const anchor=pickAnchor(state,scroll.ref);
  need(anchor,'visible scroll anchor unavailable for '+label);
  const raw=Number.isFinite(target.bounding_box?.y)&&Number.isFinite(anchor.bounding_box?.y)
   ?Math.round(target.bounding_box.y-anchor.bounding_box.y):0;
  const direction=raw<0?-1:raw>0?1:scroll.top<scroll.max_top?1:-1;
  const remaining=direction>0?Math.ceil(scroll.max_top-scroll.top):Math.ceil(scroll.top);
  const step=raw?Math.min(1000,remaining,Math.abs(raw)):Math.min(1000,remaining);
  need(step>0,'scroll boundary reached before revealing '+label);
  const delta=direction*step;
  await channel.perform({condition:'reveal NeuralnetClass control '+label,initialObservation:state,ready,
   identity:s=>({node:s.prepared_node_context,scroll:find(s).scroll?.ref}),
   resolve:s=>{
    const currentScroll=find(s).scroll,currentAnchor=pickAnchor(s,currentScroll?.ref);
    need(currentScroll?.ref===scroll.ref&&currentAnchor,'visible scroll anchor unavailable for '+label);
    return {verb:'scroll',ref:currentAnchor.ref,delta_y:delta};
   }});
  state=await observe('revealed NeuralnetClass control '+label);
  const moved=find(state).scroll;
  need(moved?.ref===scroll.ref&&direction*(moved.top-scroll.top)>0,'pane did not scroll for '+label);
 }
 need(!needsReveal(find(state),state),'control remains outside viewport after scrolling: '+label);
 return state;
}
const advance=(channel,from,to)=>channel.perform({condition:'advance NeuralnetClass wizard from '+from,
 ready:s=>s.wizard?.stage===from,identity:s=>s.prepared_node_context,
 resolve:s=>({verb:'wizard_step',ref:actionAt(s,s.wizard.root_tid+';btnNext','wizard_step'),expected_stage:to})});

async function selectOption(channel,state,observe,ready,tid,label){
 const option=e=>e.tid?.startsWith(tid+';boundlist;')&&normalized(e.label)===normalized(label)&&e.allowed_actions.includes('click');
 state=await revealControl(channel,state,observe,ready,s=>controlAt(s,tid+';trg_picker','click'),tid+';trg_picker');
 await channel.perform({condition:'open NeuralnetClass option '+label,initialObservation:state,ready,identity:s=>s.prepared_node_context,
  resolve:s=>({verb:'click',ref:actionAt(s,tid+';trg_picker','click')})});
 state=await observe('observed NeuralnetClass option '+label,s=>s.ui.elements.filter(option).length===1);
 await channel.perform({condition:'select NeuralnetClass option '+label,initialObservation:state,ready,identity:s=>s.prepared_node_context,
  resolve:s=>({verb:'click',ref:unique(s,option,'one owned option is required: '+label).ref})});
 return observe('committed NeuralnetClass option '+label);
}

async function setNumber(channel,state,observe,ready,tid,value){
 for(const action of [{verb:'fill',text:value.toLocaleString('en-US',{useGrouping:false,maximumSignificantDigits:21})},{verb:'press',key:'Tab'}]){
  state=await revealControl(channel,state,observe,ready,s=>controlAt(s,tid,action.verb),tid);
  await channel.perform({condition:'edit NeuralnetClass number '+tid,initialObservation:state,ready,identity:s=>s.prepared_node_context,
   resolve:s=>({...action,ref:actionAt(s,tid,action.verb)})});
  state=await observe('observe NeuralnetClass number '+tid);
 }
 return state;
}

export async function configureNeuralNetClassTraining(channel,parameters){
 const observePage=stage=>{
  const ready=s=>s.wizard?.stage===stage&&s.node_neural_class?.verified===true;
  const observe=async(condition,extra=()=>true)=>{
   let lastDetail=null;
   try{
    return await channel.observe({condition,readNeuralNetClass:true,ready:s=>{
     if(ready(s)&&extra(s))return true;
     lastDetail={stage:s.wizard?.stage??null,title:s.wizard?.title??null,
      reason:s.node_neural_class?.reason??null,observed:s.node_neural_class?.observed??null};
     return false;
    }});
   }catch(error){
    if(error instanceof NodeReadinessTimeout&&lastDetail)
     throw new NodeReadinessTimeout(condition+' ('+JSON.stringify(lastDetail).slice(0,800)+')');
    throw error;
   }
  };
  const disable=async(state,key)=>{
   const {tid,value}=state.node_neural_class.fields[key];
   if(value===false)return state;
   need(value===true,'Boolean setting required: '+key);
   const findBox=s=>{
    const control=[tid+';DisplayEl',tid+';InputEl',tid].find(candidate=>s.ui.elements.some(e=>e.tid===candidate&&e.allowed_actions.includes('set_checked')));
    if(control)return controlAt(s,control,'set_checked');
    return unique(s,e=>e.tid==null&&e.identity?.anchor_tid===tid&&e.allowed_actions.includes('set_checked'),'owned Boolean setting required: '+key);
   };
   state=await revealControl(channel,state,observe,ready,findBox,key);
   await channel.perform({condition:'disable NeuralnetClass '+key,initialObservation:state,ready,identity:s=>s.prepared_node_context,
    resolve:s=>({verb:'set_checked',ref:findBox(s).ref,checked:false})});
   const observed=await observe('verified disabled NeuralnetClass '+key);
   need(observed.node_neural_class.fields[key].value===false,'Boolean setting differs: '+key);
   return observed;
  };
  return {observe,ready,disable};
 };

 const training=observePage('neural_class_training');
 let state=await training.observe('owned NeuralnetClass training settings');
 const layers=state.node_neural_class.fields.layers;
 if(normalized(layers.value)!==normalized(zeroLayers)){
  state=await selectOption(channel,state,training.observe,training.ready,layers.tid,zeroLayers);
  need(normalized(state.node_neural_class.fields.layers.value)===normalized(zeroLayers),'zero hidden layers were not observed');
 }
 for(const key of ['restarts','regularization','max_epochs']){
  const field=state.node_neural_class.fields[key];
  if(field.value!==parameters[key])state=await setNumber(channel,state,training.observe,training.ready,field.tid,parameters[key]);
  need(state.node_neural_class.fields[key].value===parameters[key],'numeric setting differs: '+key);
 }
 state=await training.disable(state,'continue_training');
 const observed=state.node_neural_class.fields;
 need(normalized(observed.layers.value)===normalized(zeroLayers)
  &&['restarts','regularization','max_epochs'].every(key=>observed[key].value===parameters[key]),
  'training settings changed during editing');
 await advance(channel,'neural_class_training','neural_class_tuning');
 const tuning=observePage('neural_class_tuning');
 state=await tuning.observe('owned NeuralnetClass tuning settings');
 state=await tuning.disable(state,'tune_structure');
 state=await tuning.disable(state,'tune_regularization');
 const options=state.node_neural_class.fields;
 need(options.tune_structure.value===false&&options.tune_regularization.value===false,'native automatic tuning must be disabled');
 return {layers:0,restarts:observed.restarts.value,regularization:observed.regularization.value,max_epochs:observed.max_epochs.value,
  continue_training:observed.continue_training.value,tune_structure:options.tune_structure.value,tune_regularization:options.tune_regularization.value};
}

async function configureRoles(channel,parameters,inputMapping){
 const ready=s=>s.wizard?.stage==='input_mapping'&&s.node_logregression?.verified===true;
 const observe=async()=>bindReformInput((await channel.observe({condition:'owned NeuralnetClass roles',readLogRegression:true,ready})).node_logregression,inputMapping).fields;
 let current=await observe();
 const expected=resolveNeuralNetClassRoles(parameters,current),semantic=fields=>fields.map(({selected,origin_type,...field})=>field);
 for(const wanted of expected){
  const before=current[wanted.index];
  if(before.usage_type===wanted.usage_type)continue;
  need(same(semantic(await observe()),semantic(current)),'input roles changed before edit');
  const definition=await readOutputDefinitionPages(channel,{expectedCount:current.length});
  let state=await observeOutputDefinitionPage(channel,{offset:Math.floor(before.index/8)*8,schemaId:definition.schema_id,
   total:definition.total_columns,field:before,fieldAction:'double_click'});
  const root=state.wizard.root_ref,row=s=>s.wizard.output_columns?.fields.find(f=>f.index===before.index&&f.name===before.name);
  await channel.perform({condition:'open NeuralnetClass role editor',initialObservation:state,ready:s=>s.wizard.root_ref===root&&!!row(s),
   identity:()=>before,resolve:s=>({verb:'double_click',ref:row(s).name_ref})});
  const editor=s=>s.wizard?.root_ref===root&&s.wizard.column_parameters?.portal_bound===true
   &&s.wizard.column_parameters.selected_column?.name===before.name;
  const usage=(e,kind)=>e.wizard_combo?.kind===kind&&e.wizard_combo.field.scope==='output_column'&&e.wizard_combo.field.name==='usage';
  const inspect=(condition,extra)=>channel.observe({condition,ready:s=>editor(s)&&extra(s)});
  const picker=e=>usage(e,'picker')&&e.allowed_actions.includes('click');
  state=await inspect('bound NeuralnetClass role editor',s=>s.ui.elements.some(picker));
  await channel.perform({condition:'open NeuralnetClass roles',initialObservation:state,ready:editor,identity:()=>before,
   resolve:s=>({verb:'click',ref:unique(s,picker,'one role picker required').ref})});
  const label={0:'Не задано',3:'Входное',4:'Выходное'}[wanted.usage_type];
  const option=e=>usage(e,'option')&&e.wizard_combo.label===label&&e.allowed_actions.includes('select_wizard_option');
  state=await inspect('observed NeuralnetClass role',s=>s.ui.elements.some(option));
  await channel.perform({condition:'select NeuralnetClass role',initialObservation:state,ready:editor,identity:()=>before,
   resolve:s=>({verb:'select_wizard_option',ref:unique(s,option,'one native role required').ref})});
  const commit=e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column');
  state=await inspect('selected NeuralnetClass role',s=>s.wizard.column_parameters.fields.usage.value===label&&s.ui.elements.some(commit));
  await channel.perform({condition:'commit NeuralnetClass role once',initialObservation:state,ready:editor,identity:()=>before,
   resolve:s=>({verb:'apply_output_column',ref:unique(s,commit,'one role Apply control required').ref})});
  const updated=await observe();
  current=current.map(field=>field.record_id===before.record_id?{...field,usage_type:wanted.usage_type}:field);
  need(same(semantic(updated),semantic(current)),'role change affected another field');
 }
 return current;
}

async function inspectSavedNeuralNetClass(channel,p){
 const observe=async(stage,{roles=false,settings=false}={})=>{
  const condition='inspect saved NeuralnetClass '+stage;
  let lastDetail=null;
  try{
   return await channel.observe({
    condition,readLogRegression:roles,readNeuralNetClass:settings,
    ready:s=>{
     if(s.wizard?.stage===stage&&(!roles||s.node_logregression?.verified===true)
      &&(!settings||s.node_neural_class?.verified===true
       ||stage==='learn_partition'&&s.node_neural_class?.reason==='neural_class_seed_value'))return true;
     lastDetail={stage:s.wizard?.stage??null,title:s.wizard?.title??null,
      reason:s.node_neural_class?.reason??null,observed:s.node_neural_class?.observed??null};
     return false;
    },
   });
  }catch(error){
   if(error instanceof NodeReadinessTimeout&&lastDetail)
    throw new NodeReadinessTimeout(condition+' ('+JSON.stringify(lastDetail).slice(0,800)+')');
   throw error;
  }
 };
 const reject=async message=>{
  const closed=await closePreparedWizard(channel);
  const error=Error('NeuralnetClass Apply: saved '+message+'; model was not executed');
  error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
   verification:'neural_net_class_apply_preserved',proof:{closed}};
  throw error;
 };
 const rolePage=await observe('input_mapping',{roles:true});
 const fields=rolePage.node_logregression.fields;
 let expected;
 try{expected=resolveNeuralNetClassRoles(p,fields);}
 catch(error){await reject('roles do not match the request ('+error.message+')');}
 if(!fields.every((field,index)=>field.usage_type===expected[index].usage_type))await reject('roles do not match the request');

 await advance(channel,'input_mapping','normalization');
 const normalization=(await observe('normalization',{roles:true})).node_logregression.fields;
 const used=fields.filter(field=>field.usage_type!==0);
 if(!(normalization.length===used.length&&new Set(normalization.map(field=>field.name)).size===used.length
  &&used.every(role=>normalization.some(field=>['index','name','label','type'].every(key=>role[key]===field[key])
   &&(role.usage_type!==3||field.norm_type===0)))))await reject('predictors must use normalization None');

 await advance(channel,'normalization','learn_partition');
 const partitionPage=await observe('learn_partition',{roles:true,settings:true});
 if(partitionPage.node_neural_class.verified!==true)await reject('partition seed could not be verified');
 const {values,switches}=partitionPage.node_logregression;
 const seed=partitionPage.node_neural_class.fields.seed.value;
 const positive=value=>Number.isSafeInteger(value)&&value>=1&&value<=2147483647;
 if(!([0,1].includes(values.sampling)&&values.train===100&&values.test===0&&values.validation===0
  &&Object.values(switches).every(value=>value===false)&&positive(seed)))await reject('partition must be 100/0 without validation');

 await advance(channel,'learn_partition','neural_class_training');
 const {layers,restarts,regularization,max_epochs,continue_training}=
  (await observe('neural_class_training',{settings:true})).node_neural_class.fields;
 if(normalized(layers.value)!==normalized(zeroLayers))await reject('model must have zero hidden layers');
 if(!(positive(restarts.value)&&positive(max_epochs.value)&&Number.isFinite(regularization.value)
  &&regularization.value>=0&&regularization.value<=100&&continue_training.value===false)){
  await reject('training settings are outside the supported profile');
 }

 await advance(channel,'neural_class_training','neural_class_tuning');
 const tuning=await observe('neural_class_tuning',{settings:true});
 const {tune_structure,tune_regularization}=tuning.node_neural_class.fields;
 if(tune_structure.value!==false||tune_regularization.value!==false)await reject('automatic tuning must be disabled');
 return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false,
  configuration:{mode:'apply',fields,normalization,partition:{seed,train_percent:values.train,test_percent:values.test,validation:'none'},
   training:{layers:0,restarts:restarts.value,regularization:regularization.value,max_epochs:max_epochs.value,
    continue_training:continue_training.value,tune_structure:tune_structure.value,tune_regularization:tune_regularization.value},
   node_context:tuning.prepared_node_context},
  validation:{status:'observed_saved_profile',node_context:tuning.prepared_node_context}};
}

export async function configureNeuralNetClass(channel,parameters,{request,inputMapping}){
 const p=parameters.neural_net;
 if(request.mode==='apply')return inspectSavedNeuralNetClass(channel,p);
 if(request.finish==='close')return {verified:true,cleanup_complete:true,effect_possible:false,draft_edits_skipped:true};
 const fields=await configureRoles(channel,p,inputMapping);
 await advance(channel,'input_mapping','normalization');
 const normalization=(await channel.observe({condition:'owned NeuralnetClass normalizers',readLogRegression:true,
  ready:s=>s.wizard?.stage==='normalization'&&s.node_logregression?.verified===true})).node_logregression;
 const used=fields.filter(f=>f.usage_type!==0);
 need(normalization.fields.length===used.length&&normalization.fields.every(f=>used.some(role=>
  ['index','name','label','type'].every(key=>role[key]===f[key]))),'normalizers differ from the bound fields');
 const normalizedInput=await configureLogRegressionNormalization(channel,{...p,normalization:'none'},{request,baseline:normalization});
 await advance(channel,'normalization','learn_partition');
 const ready=s=>s.wizard?.stage==='learn_partition'&&s.node_neural_class?.verified===true&&s.node_logregression?.verified===true;
 const observe=(condition,extra=()=>true)=>channel.observe({condition,readNeuralNetClass:true,readLogRegression:true,ready:s=>ready(s)&&extra(s)});
 let state=await observe('owned NeuralnetClass partition');
 const partitionBase=state.wizard.root_tid+';LearnPartitionWizard;';
 const partition=()=>state.node_logregression;
 need(Object.values(partition().switches).every(value=>value===false),'variable-driven partition is unsupported');
 if(partition().values.sampling===2)state=await selectOption(channel,state,observe,ready,partitionBase+'pedSamplingMethod;ValueControl','Случайный');
 if(partition().values.validation!==0)state=await selectOption(channel,state,observe,ready,
  partitionBase+'ValidationSettings;pedLearnValidationMethod;ValueControl','Без валидации');
 for(const [key,suffix,value] of [['test','-1',0],['train','',100]]){
  if(partition().values[key]===value)continue;
  state=await setNumber(channel,state,observe,ready,
   partitionBase+'SizeGridForm;colRelativeSize;FloatPropEdit'+suffix+';PropContainer;ValueContainer;ValueControl',value);
 }
 const seedControl=state.node_neural_class.fields.seed;
 if(seedControl.value!==p.seed)state=await setNumber(channel,state,observe,ready,seedControl.tid,p.seed);
 const {value:seed}=state.node_neural_class.fields.seed;
 const values=partition().values;
 need([0,1].includes(values.sampling)&&values.validation===0&&values.train===100&&values.test===0
  &&Object.values(partition().switches).every(value=>value===false)
  &&seed===p.seed,'readback requires all rows for training, no validation and the requested seed');
 const partitionSettings={seed,train_percent:values.train,test_percent:values.test,validation:'none'};
 await advance(channel,'learn_partition','neural_class_training');
 const training=await configureNeuralNetClassTraining(channel,p);
 await advance(channel,'neural_class_tuning',['output_mapping','done']);
 const last=await channel.observe({condition:'NeuralnetClass reaches its output mapping or completion',
  ready:s=>['output_mapping','done'].includes(s.wizard?.stage)});
 if(last.wizard.stage==='output_mapping')await advance(channel,'output_mapping','done');
 const done=await channel.observe({condition:'NeuralnetClass configuration reached completion',ready:s=>s.wizard?.stage==='done'});
 return {verified:true,cleanup_complete:true,effect_possible:true,
  configuration:{fields,normalization:normalizedInput.fields,partition:partitionSettings,training,node_context:done.prepared_node_context},
  validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

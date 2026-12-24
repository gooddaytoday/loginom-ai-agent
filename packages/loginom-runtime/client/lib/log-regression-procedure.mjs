import {configureLogRegressionNormalization} from './log-regression-normalization.mjs';
import {resolveLogRegressionRoles} from './log-regression-parameters.mjs';
import {keptNormType} from './saved-normalization.mjs';
import {bindReformInput} from './reform-input.mjs';
import {readOutputDefinitionPages,observeOutputDefinitionPage} from './import-definition-pages.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
const need=(v,m)=>{if(!v)throw Error('Logistic regression: '+m);};
const semantic=fs=>fs.map(({selected,origin_type,...f})=>f);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export async function configureLogRegressionRoles(channel,p,inputMapping,beforeEdits){
 const ready=s=>s.wizard?.stage==='input_mapping'&&s.node_logregression?.verified===true;
 const observe=condition=>channel.observe({condition,readLogRegression:true,ready});
 const bind=s=>bindReformInput(s.node_logregression,inputMapping);
 let baseline=bind(await observe('complete regression roles'));
 need(baseline.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===inputMapping.target_fields[i][k])),'role schema differs from incoming fields');
 let expected=resolveLogRegressionRoles({logistic:p},baseline.fields);
 if(beforeEdits&&await beforeEdits(baseline.fields,expected)){
  // Returning to the roles page rematerializes its records.
  baseline=bind(await observe('regression roles after saved settings inspection'));expected=resolveLogRegressionRoles({logistic:p},baseline.fields);
 }
 let current=baseline.fields,edits=0;
 for(const wanted of expected){
  const original=current.find(f=>f.record_id===wanted.record_id);if(original.usage_type===wanted.usage_type)continue;
  const check=bind(await observe('roles before edit'));need(same(semantic(check.fields),semantic(current)),'roles changed before editor');
  const definition=await readOutputDefinitionPages(channel,{expectedCount:current.length});
  let s=await observeOutputDefinitionPage(channel,{offset:Math.floor(original.index/8)*8,schemaId:definition.schema_id,total:definition.total_columns,field:original,fieldAction:'double_click'});
  const root=s.wizard.root_ref,row=s=>s.wizard.output_columns.fields.find(f=>f.name===original.name);
  await channel.perform({condition:'edit exact regression role',initialObservation:s,ready:s=>s.wizard.root_ref===root&&!!row(s),identity:()=>original,
   resolve:s=>({verb:'double_click',ref:row(s).name_ref})});
  const editor=s=>s.wizard?.root_ref===root&&s.wizard.column_parameters?.status==='observed'&&s.wizard.column_parameters.portal_bound===true&&s.wizard.column_parameters.selected_column?.name===original.name;
  const choice=(e,kind)=>e.wizard_combo?.kind===kind&&e.wizard_combo.field.scope==='output_column'&&e.wizard_combo.field.name==='usage';
  const unique=(s,p)=>{const es=s.ui.elements.filter(p);need(es.length===1,'exact role control unavailable');return es[0];};
  const pickerReady=s=>editor(s)&&s.ui.elements.filter(e=>choice(e,'picker')&&e.allowed_actions.includes('click')).length===1;
  s=await channel.observe({condition:'bound regression role editor',ready:pickerReady});
  await channel.perform({condition:'open regression role choices',initialObservation:s,ready:editor,identity:()=>original,
   resolve:s=>({verb:'click',ref:unique(s,e=>choice(e,'picker')&&e.allowed_actions.includes('click')).ref})});
  const label={0:'Не задано',3:'Входное',4:'Выходное',7:'Вес'}[wanted.usage_type];
  s=await channel.observe({condition:'regression role option',ready:s=>editor(s)&&s.ui.elements.some(e=>choice(e,'option')&&e.wizard_combo.label===label)});
  await channel.perform({condition:'select regression role',initialObservation:s,ready:editor,identity:()=>original,
   resolve:s=>({verb:'select_wizard_option',ref:unique(s,e=>choice(e,'option')&&e.wizard_combo.label===label).ref})});
  s=await channel.observe({condition:'regression role applied in editor',ready:s=>editor(s)&&s.wizard.column_parameters.fields.usage.value===label
   &&s.ui.elements.filter(e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column')).length===1});
  await channel.perform({condition:'commit regression role once',initialObservation:s,ready:editor,identity:()=>original,
   resolve:s=>({verb:'apply_output_column',ref:unique(s,e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column')).ref})});
  current=current.map(f=>f.record_id===wanted.record_id?{...f,usage_type:wanted.usage_type}:f);
  const actual=bind(await observe('complete role edit readback'));
  need(same(semantic(actual.fields),semantic(current)),'role edit changed unrelated fields');edits++;
 }
 const configuration=bind(await observe('complete final regression roles'));
 need(same(semantic(configuration.fields),semantic(expected)),'final roles differ');
 return {verified:true,cleanup_complete:true,effect_possible:edits>0,baseline_configuration:baseline,configuration,applied_editors:edits,settings_applied:false};
}

export async function configureLogRegression(channel,parameters,{inputMapping,request}){
 if(request?.mode==='apply')return configureLogRegressionApply(channel,parameters.logistic);
 const mode=request?.mode??'enter',p=parameters.logistic;
 const one=(s,predicate,message)=>{const es=s.ui.elements.filter(predicate);need(es.length===1,message);return es[0];};
 const ready=kind=>s=>s.node_logregression?.verified===true&&s.node_logregression.kind===kind;
 const observe=(kind,condition)=>channel.observe({condition,readLogRegression:true,ready:ready(kind)});
 const step=(button,stage,destination)=>channel.perform({condition:'logistic '+stage+' accepted',ready:s=>s.wizard?.stage===stage,identity:s=>s.prepared_node_context,
  resolve:s=>({verb:'wizard_step',ref:one(s,e=>e.tid===s.wizard.root_tid+';'+button&&e.allowed_actions.includes('wizard_step'),button+' unavailable').ref,expected_stage:destination})});
 const next=(stage,destination)=>step('btnNext',stage,destination);
 // Saved settings of an existing node are read before role edits: the edits
 // change which fields the later pages list.
 let kept;
 const readSaved=async(before,after)=>{
  const predictors=fields=>fields.filter(f=>f.usage_type===3).map(f=>f.name);
  const changed=after.some((f,i)=>f.usage_type!==before[i].usage_type);
  if(!predictors(before).length)return;
  const refuse=async message=>{await closePreparedWizard(channel);need(false,message+'; nothing was changed');};
  await next('input_mapping','normalization');
  const rows=(await observe('normalization','saved normalizers before role edits')).node_logregression.fields;
  if(p.normalization===undefined&&changed){
   kept=keptNormType(rows,predictors(before),predictors(after));
   if(![0,5].includes(kept))await refuse('existing mixed normalization requires explicit none or standardize');
  }
  await next('normalization','learn_partition');
  const page=(await observe('partition','saved partition before role edits')).node_logregression,saved=page.values;
  // Omitting them asks to turn them off, which this wizard route cannot do.
  if(!p.validation&&saved.validation===1)await refuse('saved model uses K-fold validation; keep it with validation:{method:"kfold",folds:'+saved.folds+',sampling:"sequential"} or create a new node');
  if(!p.partition&&(saved.sampling===2||saved.train!==100||saved.test!==0))await refuse('saved model uses a train/test partition; keep it with partition:'
   +JSON.stringify(saved.sampling===2?{method:'column',field:saved.field}:{method:'sequential',train_percent:saved.train,test_percent:saved.test})+' or create a new node');
  if(!(p.validation?[0,1]:[0]).includes(saved.validation)||!Object.values(page.switches).every(v=>v===false))await refuse('saved partition uses an unsupported validation or variable bindings; create a new node');
  await step('btnPrev','learn_partition','normalization');
  await step('btnPrev','normalization','input_mapping');
  return true;
 };
 const roles=await configureLogRegressionRoles(channel,p,inputMapping,request?.target.kind==='existing'?readSaved:undefined);
 await next('input_mapping','normalization');
 let state=await observe('normalization','complete logistic normalizers');const baseline=state.node_logregression;
 const used=roles.configuration.fields.filter(f=>[3,4].includes(f.usage_type));
 need(baseline.fields.length===used.length&&new Set(baseline.fields.map(f=>f.name)).size===used.length
  &&baseline.fields.every(f=>used.filter(role=>['name','label','type','index'].every(k=>f[k]===role[k])).length===1
   &&(p.input_fields.includes(f.name)?[0,5].includes(f.norm_type)&&(mode==='enter'||f.importance===1&&f.irremovable===false):Number.isInteger(f.norm_type))),
  'only none/standardize continuous predictors and native categorical target encoding are supported');
 const normalization=await configureLogRegressionNormalization(channel,p,{request,baseline,kept});
 state=await observe('normalization','complete logistic normalizers after edit');
 if(normalization.source_status==='Не активировано'&&!p.partition){
  await channel.perform({condition:'activate connected logistic input',initialObservation:state,ready:ready('normalization'),identity:s=>s.prepared_node_context,
   resolve:s=>({verb:'click',ref:one(s,e=>e.tid===s.wizard.root_tid+';NormTuneWizard;btnActivationPort'&&e.allowed_actions.includes('click'),'Input activation unavailable').ref})});
  state=await channel.observe({condition:'logistic input activated',readLogRegression:true,ready:s=>ready('normalization')(s)&&s.node_logregression.source_status!=='Не активировано'});
 }
 await next('normalization','learn_partition');
 state=await observe('partition','complete logistic training partition');
 const partition=await configureLogRegressionPartition(channel,p);
 await next('learn_partition','lin_regression');
 state=await observe('parameters','complete logistic parameters and classes');
 const nativeClasses=state.node_logregression.classes;
 need(nativeClasses.length===2&&new Set(nativeClasses.map(c=>c.index)).size===2,'exactly two binary target classes are required');
 need(Object.values(state.node_logregression.switches).every(v=>v===false),'variable-driven logistic settings are outside stage 1');
 const control=(s,key,verb)=>one(s,e=>{const tid=s.wizard.root_tid+';'+(s.wizard.stage==='lin_regression_details'?'LogRegressionWizard-1':'LogRegressionWizard')+';'+key;return (e.tid===tid||e.tid===null&&e.identity?.anchor_tid===tid&&e.signature?.tag==='input')&&e.allowed_actions.includes(verb);},'Logistic control unavailable: '+key);
 const act=async(kind,condition,key,action)=>channel.perform({condition,initialObservation:state,ready:ready(kind),identity:s=>s.prepared_node_context,resolve:s=>({...action,ref:control(s,key,action.verb).ref})});
 const choose=async(key,label,value,kind='parameters')=>{
  if(state.node_logregression.values[key]===value)return;
  await act(kind,'open logistic '+key,key+';ValueControl;trg_picker',{verb:'click'});
  state=await channel.observe({condition:'observed logistic option '+label,readLogRegression:true,ready:s=>ready(kind)(s)&&s.ui.elements.some(e=>e.label===label&&e.allowed_actions.includes('click'))});
  await channel.perform({condition:'select logistic '+key,initialObservation:state,ready:ready(kind),identity:s=>s.prepared_node_context,
   resolve:s=>({verb:'click',ref:one(s,e=>e.label===label&&e.allowed_actions.includes('click'),'Unique logistic option unavailable').ref})});
  state=await observe(kind,'logistic '+key+' readback');need(state.node_logregression.values[key]===value,'native logistic option differs: '+key);
 };
 await choose('pedEventType','Задано явно',4);
 // The cached EventId store exposes numeric captions until its native picker
 // renders the category labels (LAB-554 run1, execution-events:345–347).
 // Bind each rendered label to its observed native index, never CSV order.
 await act('parameters','open observed logistic categories','pedEventId;ValueControl;trg_picker',{verb:'click'});
 const categoryOptions=s=>s.ui.elements.filter(e=>e.tid?.startsWith(s.wizard.root_tid+';LogRegressionWizard;pedEventId;ValueControl;boundlist;')&&e.allowed_actions.includes('click'));
 state=await channel.observe({condition:'two rendered logistic categories',readLogRegression:true,ready:s=>ready('parameters')(s)&&categoryOptions(s).length===2});
 const classes=categoryOptions(state).map(e=>{const m=e.label.match(/^([0-9]+) \((.+)\)$/s);need(m,'event category caption must contain its observed index and label');return {index:Number(m[1]),label:m[2]};});
 need(new Set(classes.map(c=>c.label)).size===2&&new Set(classes.map(c=>c.index)).size===2&&classes.every(c=>nativeClasses.some(n=>n.index===c.index&&n.label===c.label)),'rendered categories differ from the complete native class inventory');
 const event=classes.find(c=>c.label===p.event);need(event,'event label must match one of the two observed target categories');
 await channel.perform({condition:'select exact observed logistic event',initialObservation:state,ready:s=>ready('parameters')(s)&&categoryOptions(s).length===2,
  identity:s=>({node:s.prepared_node_context,classes:s.node_logregression.classes}),
  resolve:s=>({verb:'click',ref:one(s,e=>categoryOptions(s).includes(e)&&e.label===event.index+' ('+event.label+')','Unique event category unavailable').ref})});
 state=await observe('parameters','explicit logistic category readback');need(state.node_logregression.values.pedEventId===event.index,'event selection differs from the observed category');
 if(state.node_logregression.values.pedAutoMethod){await act('parameters','disable automatic logistic method','pedAutoMethod;ValueControl;DisplayEl',{verb:'set_checked',checked:false});state=await observe('parameters','manual logistic method');}
 const methods={enter:[0,'Enter (Принудительное включение)'],forward:[1,'Forward (Пошаговое включение)'],backward:[2,'Backward (Пошаговое исключение)'],stepwise:[3,'Stepwise (Пошаговое включение/исключение)'],ridge:[4,'Ridge (Гребневая регрессия)']};
 if(mode==='lasso'||mode==='elastic_net'){
  const choices=state.node_logregression.method_choices?.filter(c=>(mode==='lasso'?/^LASSO\b/:/^Elastic-net\b/).test(c.label));
  need(choices?.length===1&&Number.isInteger(choices[0].value),'one observed '+mode+' method is required');
  methods[mode]=[choices[0].value,choices[0].label];
 }
 need(methods[mode],'unsupported regression method');
 await choose('pedRegressionMethod',methods[mode][1],methods[mode][0]);
 if(!state.node_logregression.values.pedUseDetailedSettings){await act('parameters','show logistic details','pedUseDetailedSettings;ValueControl;DisplayEl',{verb:'set_checked',checked:true});state=await observe('parameters','logistic details enabled');}
 need(state.node_logregression.values.pedUseScoring===false&&state.node_logregression.values.pedSetupCalibration===false,'scoring and calibration overrides are outside stage 1');
 need(state.node_logregression.values.pedDenormalize===true&&state.node_logregression.values.pedAutoMethod===false
  &&state.node_logregression.values.pedRegressionMethod===methods[mode][0]&&state.node_logregression.values.pedEventType===4&&state.node_logregression.values.pedEventId===event.index,'manual method and explicit event must be observed');
 const observedMode=Object.keys(methods).find(k=>methods[k][0]===state.node_logregression.values.pedRegressionMethod);
 await next('lin_regression','lin_regression_details');
 state=await observe('details','complete logistic details');
 need(state.node_logregression.values.pedIntercept===true&&Object.values(state.node_logregression.switches).every(v=>v===false),'fixed intercept without variable bindings required');
 let selection,regularization;
 const cutoffs=[];
 if(mode==='ridge'||mode==='elastic_net'){
  need(state.node_logregression.disabled?.pedRidgeSetupMethod===false,'manual Ridge setup must be editable');
  await choose('pedRidgeSetupMethod','Задать вручную',0,'details');
  need(state.node_logregression.disabled?.pedLambdaRidge===false&&state.node_logregression.values.pedRidgeSetupMethod===0,'manual Ridge lambda must be editable');
  cutoffs.push(['pedLambdaRidge',p.regularization.lambda_ridge,'lambda_ridge']);
 }
 if(mode==='lasso'||mode==='elastic_net'){
  need(state.node_logregression.disabled?.pedLassoSetupMethod===false,'manual LASSO setup must be editable');
  await choose('pedLassoSetupMethod','Задать вручную',0,'details');
  need(state.node_logregression.disabled?.pedLambdaLasso===false&&state.node_logregression.values.pedLassoSetupMethod===0,'manual LASSO lambda must be editable');
  cutoffs.push(['pedLambdaLasso',p.regularization.lambda_lasso,'lambda_lasso']);
 }
 if(!['enter','ridge','lasso','elastic_net'].includes(mode)){
  const criteria={deviance:[0,'Deviance'],aic:[1,'Информационный критерий Акаике'],aicc:[2,'Информационный критерий Акаике скорректированный'],bic:[3,'Информационный критерий Байеса'],hqic:[4,'Информационный критерий Ханнана-Куинна']};
  const wanted=p.selection??{criterion:'deviance',...(mode!=='backward'?{entry_significance:0.05}:{}),...(mode!=='forward'?{removal_significance:0.1}:{})};
  await choose('pedRegSelQuality',criteria[wanted.criterion][1],criteria[wanted.criterion][0],'details');
  need(state.node_logregression.disabled?.pedRegSelQuality===false,'selection criterion must be editable');
  for(const [key,name,applies] of [['pedAddSignificance','entry_significance',mode!=='backward'],['pedRemoveSignificance','removal_significance',mode!=='forward']]){
   const applicable=wanted.criterion==='deviance'&&applies;
   need(state.node_logregression.disabled?.[key]===!applicable,'unexpected selection cutoff availability: '+key);
   if(applicable)cutoffs.push([key,wanted[name],name]);
  }
  selection={criterion:Object.keys(criteria).find(k=>criteria[k][0]===state.node_logregression.values.pedRegSelQuality)};
 }
 for(const [key,value] of [['pedEpsilon',1e-10],['pedThreshold',p.threshold],...cutoffs]){
  if(state.node_logregression.values[key]!==value){
   const field=control(state,key+';ValueControl','fill'),scroll=field.scroll;
   if(cutoffs.some(([name])=>name===key)&&scroll&&scroll.top<scroll.max_top){
    // Backward skips the disabled entry field, so focus has not revealed
    // removal below the clipped detail pane (LAB-657 Backward journal:509).
    await channel.perform({condition:'reveal logistic cutoff in its own detail pane',initialObservation:state,ready:ready('details'),
     identity:s=>({node:s.prepared_node_context,scroll:control(s,key+';ValueControl','fill').scroll.ref}),
     resolve:s=>{const target=control(s,key+';ValueControl','fill'),base=s.wizard.root_tid+';LogRegressionWizard-1;';
      const anchor=s.ui.elements.find(e=>e.scroll?.ref===target.scroll.ref&&e.enabled===true&&e.interaction?.state==='point_observed'&&e.allowed_actions.includes('scroll')
       &&(e.tid?.startsWith(base)||e.identity?.anchor_tid?.startsWith(base)));
      need(anchor,'visible logistic detail scroll anchor unavailable');return {verb:'scroll',ref:anchor.ref,delta_y:target.scroll.max_top-target.scroll.top};}});
    state=await observe('details','logistic cutoff revealed');
    const moved=control(state,key+';ValueControl','fill').scroll;need(moved?.ref===scroll.ref&&moved.top>scroll.top,'logistic detail pane did not scroll');
   }
   // Native number fields strip e and minus from scientific notation:
   // 1e-10 became 110 in the owned diagnostic, so enter decimal digits.
   const [coefficient,exponent]=String(value).split('e-');
   const text=exponent?'0.'+'0'.repeat(Number(exponent)-1)+coefficient.replace('.',''):String(value);
   await act('details','fill logistic '+key,key+';ValueControl',{verb:'fill',text});
   state=await observe('details','logistic numeric input');
   await act('details','commit logistic '+key,key+';ValueControl',{verb:'press',key:'Tab'});
   state=await observe('details','logistic numeric readback');
  }
  need(state.node_logregression.values[key]===value,'logistic numeric setting differs: '+key);
 }
 if(['ridge','lasso','elastic_net'].includes(mode))regularization={
  ...(['lasso','elastic_net'].includes(mode)?{lambda_lasso:state.node_logregression.values.pedLambdaLasso}:{}),
  ...(['ridge','elastic_net'].includes(mode)?{lambda_ridge:state.node_logregression.values.pedLambdaRidge}:{})};
 if(selection)for(const [key,,name] of cutoffs)selection[name]=state.node_logregression.values[key];
 await next('lin_regression_details','done');
 const done=await channel.observe({condition:'logistic settings accepted',ready:s=>s.wizard?.stage==='done'});
 return {...roles,configuration:{...roles.configuration,normalization:normalization.fields,partition,classes:classes.map(({index,label})=>({index,label})),
  mode:observedMode,...(selection?{selection}:{}),...(regularization?{regularization}:{}),target_field:p.target_field,event:p.event,threshold:p.threshold,intercept:true,epsilon:1e-10,node_context:done.prepared_node_context},
  validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

// Native apply is ActivateNode, not a new training method. Inspect the saved
// wizard and discard it: even an unchanged Done can invalidate its model.
async function configureLogRegressionApply(channel,p){
 const observe=(stage,condition)=>channel.observe({condition,readLogRegression:true,
  ready:s=>s.wizard?.stage===stage&&s.node_logregression?.verified===true});
 const saved=async(value,message)=>{
  if(value)return;
  const error=Error('Logistic regression apply: saved '+message+' differs; no training requested');
  error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
   verification:'logregression_apply_preserved',proof:{closed:await closePreparedWizard(channel)}};
  throw error;
 };
 const next=async(stage,destination)=>channel.perform({condition:'inspect saved logistic '+stage,
  ready:s=>s.wizard?.stage===stage,identity:s=>s.prepared_node_context,resolve:s=>{
   const buttons=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
   need(buttons.length===1,'Next unavailable');return {verb:'wizard_step',ref:buttons[0].ref,expected_stage:destination};}});
 let state=await observe('input_mapping','saved logistic roles');
 const roles=state.node_logregression;
 const expected=resolveLogRegressionRoles({logistic:p},roles.fields);
 await saved(roles.fields.every((f,i)=>f.usage_type===expected[i].usage_type),'roles');
 await next('input_mapping','normalization');
 state=await observe('normalization','saved logistic normalization');
 const normalization=state.node_logregression.fields,used=roles.fields.filter(f=>[3,4].includes(f.usage_type));
 await saved(normalization.length===used.length&&new Set(normalization.map(f=>f.name)).size===used.length
  &&normalization.every(f=>used.some(role=>['name','label','type','index'].every(k=>role[k]===f[k]))
   &&(p.input_fields.includes(f.name)?[0,5].includes(f.norm_type)&&(p.normalization===undefined||f.norm_type==={none:0,standardize:5}[p.normalization]):Number.isInteger(f.norm_type)))&&new Set(normalization.filter(f=>p.input_fields.includes(f.name)).map(f=>f.norm_type)).size===1,'normalization');
 await next('normalization','learn_partition');
 state=await observe('learn_partition','saved logistic partition');const partition=state.node_logregression.values;
 await saved((p.partition?.method==='column'?partition.sampling===2&&partition.field===p.partition.field:partition.sampling!==2&&partition.train===(p.partition?.train_percent??100)&&partition.test===(p.partition?.test_percent??0))&&partition.validation===(p.validation?1:0)
  &&(!p.validation||partition.folds===p.validation.folds&&partition.fold_sampling===1)
  &&(!p.partition||p.partition.method==='column'||partition.sampling===1&&same(state.node_logregression.sequence,[0,1,2]))&&Object.values(state.node_logregression.switches??{}).every(v=>v===false),'partition');
 await next('learn_partition','lin_regression');
 state=await observe('lin_regression','saved logistic model parameters');
 const {values,classes,switches}=state.node_logregression;
 await saved(values.pedAutoMethod===false&&values.pedRegressionMethod===0&&values.pedDenormalize===true
  &&values.pedUseDetailedSettings===true&&values.pedEventType===4&&values.pedUseScoring===false&&values.pedSetupCalibration===false
  &&Object.values(switches).every(v=>v===false)&&classes.length===2&&new Set(classes.map(c=>c.index)).size===2
  &&new Set(classes.map(c=>c.label)).size===2&&classes.some(c=>c.index===values.pedEventId&&c.label===p.event),'Enter model/event');
 await next('lin_regression','lin_regression_details');
 state=await observe('lin_regression_details','saved logistic threshold');const details=state.node_logregression;
 await saved(details.values.pedIntercept===true&&details.values.pedEpsilon===1e-10&&details.values.pedThreshold===p.threshold
  &&Object.values(details.switches).every(v=>v===false),'intercept/epsilon/threshold');
 await next('lin_regression_details','done');
 const done=await channel.observe({condition:'saved logistic inspection complete',ready:s=>s.wizard?.stage==='done'});
 return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false,
  configuration:{...roles,mode:'apply',normalization,partition,classes:classes.map(({index,label})=>({index,label})),
   target_field:p.target_field,event:p.event,threshold:p.threshold,intercept:true,epsilon:1e-10,node_context:done.prepared_node_context},
  validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

async function configureLogRegressionPartition(channel,p){
 const ready=s=>s.wizard?.stage==='learn_partition'&&s.node_logregression?.verified===true&&s.node_logregression.kind==='partition';
 const observe=condition=>channel.observe({condition,readLogRegression:true,ready});
 let state=await observe('logistic partition before configuration');
 const unchanged=()=>need((p.validation?[0,1].includes(state.node_logregression.values.validation):state.node_logregression.values.validation===0)&&Object.values(state.node_logregression.switches).every(v=>v===false),'partition requires supported validation and no variable bindings');
 unchanged();
 const wanted=p.partition;
 if(!wanted){need(state.node_logregression.values.sampling!==2&&state.node_logregression.values.train===100&&state.node_logregression.values.test===0,'partition omitted requires 100 percent training');if(!p.validation)return state.node_logregression.values;}
 const one=(s,tid,verb)=>{const es=s.ui.elements.filter(e=>(e.tid===tid||e.tid===null&&e.identity?.anchor_tid===tid&&e.signature?.tag==='input')&&e.allowed_actions.includes(verb));need(es.length===1,'partition control unavailable: '+tid);return es[0];};
 const act=async(key,action)=>channel.perform({condition:'configure logistic partition '+key,initialObservation:state,ready,identity:s=>s.prepared_node_context,
  resolve:s=>({...action,ref:one(s,s.wizard.root_tid+';LearnPartitionWizard;'+key,action.verb).ref})});
 if(p.validation){
  const choose=async(key,label,value)=>{
   if(state.node_logregression.values[key]===value)return;
   const control=key==='validation'?'pedLearnValidationMethod':'pedKFoldsSamplingMethod';
   await act('ValidationSettings;'+control+';ValueControl;trg_picker',{verb:'click'});
   const option='ValidationSettings;'+control+';ValueControl;boundlist;'+label.replaceAll(' ','_');
   state=await channel.observe({condition:'observed logistic validation option '+label,readLogRegression:true,
    ready:s=>ready(s)&&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';LearnPartitionWizard;'+option&&e.label===label&&e.allowed_actions.includes('click'))});
   await act(option,{verb:'click'});state=await observe('logistic validation option readback');
   need(state.node_logregression.values[key]===value,'validation sampling/method differs');
  };
  need(state.node_logregression.disabled.validation===false,'validation method must be editable');
  await choose('validation','K-fold кросс-валидация',1);
  need(state.node_logregression.disabled.folds===false&&state.node_logregression.disabled.fold_sampling===false,'K-fold controls must be editable');
  if(state.node_logregression.values.folds!==p.validation.folds){
   const tid='ValidationSettings;pedFolds;ValueControl';
   await act(tid,{verb:'fill',text:String(p.validation.folds)});state=await observe('logistic fold count input');
   await act(tid,{verb:'press',key:'Tab'});state=await observe('logistic fold count committed');
  }
  await choose('fold_sampling','Последовательный',1);unchanged();
  const v=state.node_logregression.values;
  need(v.train===100&&v.test===0&&v.validation===1&&v.folds===p.validation.folds&&v.fold_sampling===1,'K-fold readback differs');
  return v;
 }
 if(state.node_logregression.source_status==='Не активировано'){
  await act('btnActivationPort',{verb:'click'});
  state=await channel.observe({condition:'logistic partition input activated with row count',readLogRegression:true,
   ready:s=>ready(s)&&s.node_logregression.source_status==='Вход активирован'&&Number.isSafeInteger(s.node_logregression.total_count)});
 }
 if(wanted.method==='column'){
  if(state.node_logregression.values.sampling!==2){
   await act('pedSamplingMethod;ValueControl;trg_picker',{verb:'click'});
   state=await channel.observe({condition:'observed column logistic partition',readLogRegression:true,ready:s=>ready(s)&&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';LearnPartitionWizard;pedSamplingMethod;ValueControl;boundlist;По_столбцу'&&e.label==='По столбцу'&&e.allowed_actions.includes('click'))});
   await act('pedSamplingMethod;ValueControl;boundlist;По_столбцу',{verb:'click'});
   state=await observe('column logistic partition selected');
  }
  need(state.node_logregression.values.sampling===2&&state.node_logregression.disabled.field===false,'column partition must be editable');
  const choices=state.node_logregression.column_choices?.filter(c=>c.name===wanted.field);
  need(choices?.length===1,'one observed Boolean partition field is required');
  if(state.node_logregression.values.field!==wanted.field){
   const field='ByColumnMethodForm;pedPartitionColumn;ValueControl';
   await act(field+';trg_picker',{verb:'click'});
   state=await channel.observe({condition:'observed Boolean test flag option',readLogRegression:true,ready:s=>ready(s)&&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';LearnPartitionWizard;'+field+';boundlist;'+wanted.field.replaceAll(' ','_')&&e.allowed_actions.includes('click'))});
   await act(field+';boundlist;'+wanted.field.replaceAll(' ','_'),{verb:'click'});
   state=await observe('Boolean test flag readback');
  }
  unchanged();const r=state.node_logregression;
  need(r.values.sampling===2&&r.values.field===wanted.field&&r.disabled.train===true&&r.disabled.test===true,'column partition readback differs');
  return r.values;
 }
 need(state.node_logregression.disabled.train===false&&state.node_logregression.disabled.test===false,'partition percentages must be editable');
 if(state.node_logregression.values.sampling!==1){
  await act('pedSamplingMethod;ValueControl;trg_picker',{verb:'click'});
  state=await channel.observe({condition:'observed sequential logistic partition',readLogRegression:true,ready:s=>ready(s)&&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';LearnPartitionWizard;pedSamplingMethod;ValueControl;boundlist;Последовательный'&&e.label==='Последовательный'&&e.allowed_actions.includes('click'))});
  await act('pedSamplingMethod;ValueControl;boundlist;Последовательный',{verb:'click'});
  state=await observe('sequential logistic partition selected');need(state.node_logregression.values.sampling===1,'sequential partition selection differs');
 }
 for(const [key,suffix] of [['train',''],['test','-1']]){
  const value=wanted[key+'_percent'];
  if(state.node_logregression.values[key]===value)continue;
  const tid='SizeGridForm;colRelativeSize;FloatPropEdit'+suffix+';PropContainer;ValueContainer;ValueControl';
  await act(tid,{verb:'fill',text:String(value)});state=await observe('logistic partition percentage input');
  await act(tid,{verb:'press',key:'Tab'});state=await observe('logistic partition percentage committed');
  need(state.node_logregression.values[key]===value,'partition percentage differs: '+key);
 }
 unchanged();const r=state.node_logregression;
 need(same(r.sequence,[0,1,2]),'partition order must be training then test then unused');
 need(r.values.sampling===1&&r.values.train===wanted.train_percent&&r.values.test===wanted.test_percent,'partition readback differs');
 need(Number.isSafeInteger(r.train_count)&&r.train_count>0&&Number.isSafeInteger(r.test_count)&&r.test_count>0
  &&r.train_count+r.test_count===r.total_count,'partition row counts unavailable or inconsistent');
 return {...r.values,train_count:r.train_count,test_count:r.test_count,total_count:r.total_count};
}

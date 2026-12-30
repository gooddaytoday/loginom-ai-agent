import {closePreparedWizard} from './node-wizard-close.mjs';
import {resolveClusteringFeatures,clusteringNormalizations} from './clustering-parameters.mjs';
import {keptNormType} from './saved-normalization.mjs';
import {bindReformInput} from './reform-input.mjs';
import {readOutputDefinitionPages,observeOutputDefinitionPage} from './import-definition-pages.mjs';
const need=(v,m)=>{if(!v)throw Error('Clustering: '+m);};
const semantic=fs=>fs.map(({selected,origin_type,...f})=>f);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export async function configureClusteringRoles(channel,p,inputMapping,beforeEdits){
 const ready=s=>s.wizard?.stage==='input_mapping'&&(s.node_clustering?.verified===true||s.node_clustering?.reason==='clustering_record');
 const observe=condition=>channel.observe({condition,readClustering:true,ready});
 const bind=s=>{need(s.node_clustering?.verified===true,'native role record rejected: '+JSON.stringify(s.node_clustering?.invalid_field));return bindReformInput(s.node_clustering,inputMapping);};
 let baseline=bind(await observe('complete clustering roles'));
 need(baseline.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===inputMapping.target_fields[i][k])),'role schema differs from incoming fields');
 resolveClusteringFeatures(p,baseline.fields);
 const expectedRoles=()=>p.features?baseline.fields.map(f=>({...f,usage_type:p.features.some(w=>w.name===f.name)?3:0})):baseline.fields;
 let expected=expectedRoles();
 need(expected.some(f=>f.usage_type===3),'at least one numeric feature is required');
 need(expected.filter(f=>f.usage_type===3).every(f=>['integer','real'].includes(f.type)&&f.data_kind==='Непрерывный'),'continuous numeric features are required');
 if(beforeEdits&&expected.some((f,i)=>f.usage_type!==baseline.fields[i].usage_type)&&await beforeEdits(baseline.fields,expected)){
  // Returning to the roles page rematerializes its records.
  baseline=bind(await observe('clustering roles after saved settings inspection'));expected=expectedRoles();
 }
 let current=baseline.fields,edits=0;
 for(const wanted of expected){
  const original=current.find(f=>f.record_id===wanted.record_id);if(original.usage_type===wanted.usage_type)continue;
  const check=bind(await observe('roles before edit'));need(same(semantic(check.fields),semantic(current)),'roles changed before editor');
  const definition=await readOutputDefinitionPages(channel,{expectedCount:current.length});
  let s=await observeOutputDefinitionPage(channel,{offset:Math.floor(original.index/8)*8,schemaId:definition.schema_id,total:definition.total_columns,field:original,fieldAction:'double_click'});
  const root=s.wizard.root_ref,row=s=>s.wizard.output_columns.fields.find(f=>f.name===original.name);
  await channel.perform({condition:'edit exact clustering role',initialObservation:s,ready:s=>s.wizard.root_ref===root&&!!row(s),identity:()=>original,
   resolve:s=>({verb:'double_click',ref:row(s).name_ref})});
  const editor=s=>s.wizard?.root_ref===root&&s.wizard.column_parameters?.status==='observed'&&s.wizard.column_parameters.portal_bound===true&&s.wizard.column_parameters.selected_column?.name===original.name;
  const choice=(e,kind)=>e.wizard_combo?.kind===kind&&e.wizard_combo.field.scope==='output_column'&&e.wizard_combo.field.name==='usage';
  const unique=(s,p)=>{const es=s.ui.elements.filter(p);need(es.length===1,'exact role control unavailable');return es[0];};
  const pickerReady=s=>editor(s)&&s.ui.elements.filter(e=>choice(e,'picker')&&e.allowed_actions.includes('click')).length===1;
  s=await channel.observe({condition:'bound clustering role editor',ready:pickerReady});
  await channel.perform({condition:'open clustering role choices',initialObservation:s,ready:editor,identity:()=>original,
   resolve:s=>({verb:'click',ref:unique(s,e=>choice(e,'picker')&&e.allowed_actions.includes('click')).ref})});
  const label={0:'Не задано',3:'Используемое'}[wanted.usage_type];
  s=await channel.observe({condition:'clustering role option',ready:s=>editor(s)&&s.ui.elements.some(e=>choice(e,'option')&&e.wizard_combo.label===label)});
  await channel.perform({condition:'select clustering role',initialObservation:s,ready:editor,identity:()=>original,
   resolve:s=>({verb:'select_wizard_option',ref:unique(s,e=>choice(e,'option')&&e.wizard_combo.label===label).ref})});
  s=await channel.observe({condition:'clustering role applied in editor',ready:s=>editor(s)&&s.wizard.column_parameters.fields.usage.value===label
   &&s.ui.elements.filter(e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column')).length===1});
  await channel.perform({condition:'commit clustering role once',initialObservation:s,ready:editor,identity:()=>original,
   resolve:s=>({verb:'apply_output_column',ref:unique(s,e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column')).ref})});
  current=current.map(f=>f.record_id===wanted.record_id?{...f,usage_type:wanted.usage_type}:f);
  const actual=bind(await observe('complete role edit readback'));
  need(same(semantic(actual.fields),semantic(current)),'role edit changed unrelated fields');edits++;
 }
 const configuration=bind(await observe('complete final clustering roles'));
 need(same(semantic(configuration.fields),semantic(expected)),'final roles differ');
 return {verified:true,cleanup_complete:true,effect_possible:edits>0,baseline_configuration:baseline,configuration,applied_editors:edits,settings_applied:false};
}

export async function configureClustering(channel,p,{request,inputMapping}){
 if(request.mode==='apply')return configureClusteringApply(channel);
 const one=(s,predicate,message)=>{const es=s.ui.elements.filter(predicate);need(es.length===1,message);return es[0];};
 const next=async(stage,destination)=>channel.perform({condition:'clustering '+stage+' accepted',ready:s=>s.wizard?.stage===stage,identity:s=>s.prepared_node_context,
  resolve:s=>({verb:'wizard_step',ref:one(s,e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'),'Next unavailable').ref,expected_stage:destination})});
 const automatic=request.mode==='g_means';
 const required=automatic?['min_clusters','max_clusters','threshold']:['clusters'];
 if(request.target.kind==='existing'&&required.some(key=>p[key]===undefined)){
  // Inspect the saved mode before editing roles, normalizers or parameters.
  await next('input_mapping','normalization');
  await next('normalization','clustering');
  const saved=await channel.observe({condition:'saved clustering mode before edits',readClustering:true,
   ready:s=>s.wizard?.stage==='clustering'&&s.node_clustering?.verified===true&&s.node_clustering.kind==='parameters'});
  need(saved.node_clustering.auto===automatic,'mode change requires explicit '+required.join(', '));
  for(const [stage,destination] of [['clustering','normalization'],['normalization','input_mapping']])
   await channel.perform({condition:'return from saved clustering inspection',ready:s=>s.wizard?.stage===stage,identity:s=>s.prepared_node_context,
    resolve:s=>({verb:'wizard_step',ref:one(s,e=>e.tid===s.wizard.root_tid+';btnPrev'&&e.allowed_actions.includes('wizard_step'),'Previous unavailable').ref,expected_stage:destination})});
 }
 const normReady=s=>s.wizard?.stage==='normalization'&&s.node_clustering?.verified===true&&s.node_clustering.kind==='normalization';
 const norm=condition=>channel.observe({condition,readClustering:true,ready:normReady});
 // A saved method must be read before role edits: they change which fields
 // the normalization page lists.
 let kept;
 const readSaved=async(before,after)=>{
  const used=fields=>fields.filter(f=>f.usage_type===3).map(f=>f.name);
  if(!used(before).length)return;
  await next('input_mapping','normalization');
  kept=keptNormType((await norm('saved normalizers before role edits')).node_clustering.fields,used(before),used(after));
  if(!Object.values(clusteringNormalizations).some(n=>n.type===kept)){
   await closePreparedWizard(channel);
   need(false,'existing mixed or unsupported normalization requires an explicit supported normalization choice; nothing was changed');
  }
  await channel.perform({condition:'return from saved normalization inspection',ready:s=>s.wizard?.stage==='normalization',identity:s=>s.prepared_node_context,
   resolve:s=>({verb:'wizard_step',ref:one(s,e=>e.tid===s.wizard.root_tid+';btnPrev'&&e.allowed_actions.includes('wizard_step'),'Previous unavailable').ref,expected_stage:'input_mapping'})});
  return true;
 };
 const roles=await configureClusteringRoles(channel,p,inputMapping,request.target.kind==='existing'&&p.normalization===undefined?readSaved:undefined);
 await next('input_mapping','normalization');
 let state=await norm('complete clustering normalizers');const baseline=state.node_clustering;
 const features=roles.configuration.fields.filter(f=>f.usage_type===3);
 need(same(baseline.fields.map(f=>f.name),features.map(f=>f.name)),'normalizer fields differ from the selected numeric features');
 const wantedNorm=p.normalization===undefined&&request.target.kind==='existing'?kept??baseline.fields[0]?.norm_type:clusteringNormalizations[p.normalization??'none'].type;
 need(Object.values(clusteringNormalizations).some(n=>n.type===wantedNorm)&&(p.normalization!==undefined||request.target.kind==='new'||kept!==undefined||baseline.fields.every(f=>f.norm_type===wantedNorm)),
  'existing mixed or unsupported normalization requires an explicit supported normalization choice');
 const normLabel=Object.values(clusteringNormalizations).find(n=>n.type===wantedNorm).label;
 for(const field of baseline.fields){
  state=await norm('normalizer before change');if(state.node_clustering.fields.find(f=>f.record_id===field.record_id)?.norm_type===wantedNorm)continue;
  const base=state.wizard.root_tid+';NormTuneWizard;',key=field.name.replace(/\s/g,'_').replace(/,/g,'');
  await channel.perform({condition:'select normalizer field '+field.name,initialObservation:state,ready:normReady,identity:()=>field,
   resolve:s=>({verb:'click',ref:one(s,e=>e.tid===base+'colDisplayName_'+key&&e.allowed_actions.includes('click'),'Normalizer field unavailable').ref})});
  state=await norm('normalizer field selected');need(same(state.node_clustering.selected,[field.record_id]),'normalizer selection changed');
  await channel.perform({condition:'edit owned normalizer',initialObservation:state,ready:normReady,identity:()=>field,
   resolve:s=>({verb:'click',ref:one(s,e=>e.tid===base+'btnEdit'&&e.allowed_actions.includes('click'),'Normalizer Edit unavailable').ref})});
  const editor=s=>normReady(s)&&same(s.node_clustering.editor?.record_ids,[field.record_id]);
  state=await channel.observe({condition:'bound normalizer editor',readClustering:true,ready:editor});
  const editorBase=state.node_clustering.editor.root_tid;
  await channel.perform({condition:'open native normalizer choices',initialObservation:state,ready:editor,identity:()=>field,
   resolve:s=>({verb:'click',ref:one(s,e=>e.tid===editorBase+';cbxNormType;trg_picker'&&e.allowed_actions.includes('click'),'Normalizer picker unavailable').ref})});
  state=await channel.observe({condition:'native normalizer option',readClustering:true,ready:s=>editor(s)&&s.ui.elements.some(e=>e.label===normLabel&&e.allowed_actions.includes('click')&&(e.role==='option'||e.tid?.startsWith(editorBase+';cbxNormType;boundlist;')))});
  await channel.perform({condition:'select '+normLabel,initialObservation:state,ready:editor,identity:()=>field,
   resolve:s=>({verb:'click',ref:one(s,e=>e.label===normLabel&&e.allowed_actions.includes('click')&&(e.role==='option'||e.tid?.startsWith(editorBase+';cbxNormType;boundlist;')),'Unique normalizer option required').ref})});
  state=await channel.observe({condition:'normalization in owned editor',readClustering:true,ready:s=>editor(s)&&s.node_clustering.editor.norm_type===wantedNorm});
  await channel.perform({condition:'commit owned normalizer once',initialObservation:state,ready:editor,identity:()=>field,
   resolve:s=>({verb:'click',ref:one(s,e=>e.tid===editorBase+';btnApply'&&e.allowed_actions.includes('click'),'Normalizer OK unavailable').ref})});
  state=await norm('normalizer committed');need(!state.node_clustering.editor&&state.node_clustering.fields.find(f=>f.record_id===field.record_id)?.norm_type===wantedNorm,'normalizer was not committed');
 }
 state=await norm('complete normalization readback');const normalization=state.node_clustering;
 need(normalization.fields.every(f=>f.norm_type===wantedNorm)&&same(normalization.fields.map(({norm_type,...f})=>f),baseline.fields.map(({norm_type,...f})=>f)),'normalization changed other field settings');
 if(normalization.source_status!=='Вход активирован'){
  await channel.perform({condition:'activate current clustering input',initialObservation:state,ready:normReady,identity:s=>({node:s.prepared_node_context,fields:normalization.fields}),
   resolve:s=>({verb:'click',ref:one(s,e=>e.tid===s.wizard.root_tid+';NormTuneWizard;btnActivationPort'&&e.allowed_actions.includes('click'),'Input activation unavailable').ref})});
  state=await channel.observe({condition:'clustering input activated',readClustering:true,ready:s=>normReady(s)&&['Вход активирован','Ошибка'].includes(s.node_clustering.source_status)});
  need(state.node_clustering.source_status==='Вход активирован','normalization input activation failed; missing or invalid feature values must be corrected before Execute');
 }
 await next('normalization','clustering');
 const ready=s=>s.wizard?.stage==='clustering'&&s.node_clustering?.verified===true&&s.node_clustering.kind==='parameters';
 const observe=condition=>channel.observe({condition,readClustering:true,ready});
 state=await observe('complete k-means parameters');const old=state.node_clustering;
 need(Object.values(old.switches).every(v=>v===false),'variable-driven clustering parameters are unsupported');
 const control=(s,key,verb)=>one(s,e=>(e.tid===s.wizard.root_tid+';ClusterizationWizard;'+key||e.identity?.anchor_tid===s.wizard.root_tid+';ClusterizationWizard;'+key)&&e.allowed_actions.includes(verb),'Clustering control unavailable: '+key);
 const act=async(s,condition,key,action)=>channel.perform({condition,initialObservation:s,ready,identity:s=>({node:s.prepared_node_context,parameters:s.node_clustering}),resolve:s=>({...action,ref:control(s,key,action.verb).ref})});
 const wanted=automatic?{min_clusters:p.min_clusters??old.min_clusters,max_clusters:p.max_clusters??old.max_clusters,threshold:p.threshold??old.threshold,seed:p.seed??(request.target.kind==='new'?42:old.seed)}:{clusters:p.clusters??old.clusters,seed:p.seed??(request.target.kind==='new'?42:old.seed)};
 need(!automatic||Number.isSafeInteger(wanted.min_clusters)&&Number.isSafeInteger(wanted.max_clusters)&&wanted.min_clusters>=1&&wanted.min_clusters<=wanted.max_clusters&&wanted.max_clusters<=1000&&Number.isFinite(wanted.threshold)&&wanted.threshold>=0.1&&wanted.threshold<=5,'automatic cluster bounds or threshold are invalid');
 if(old.auto!==automatic){await act(state,'set automatic cluster selection','pedAutoClusters;ValueControl;DisplayEl',{verb:'set_checked',checked:automatic});state=await observe('cluster count mode readback');need(state.node_clustering.auto===automatic,'automatic cluster selection differs');}
 const bounds=automatic?(wanted.min_clusters>old.max_clusters?[['max_clusters','pedClustersMax;ValueControl'],['min_clusters','pedClustersMin;ValueControl']]:[['min_clusters','pedClustersMin;ValueControl'],['max_clusters','pedClustersMax;ValueControl']]):[['clusters','pedClusters;ValueControl']];
 for(const [name,key] of [...bounds,...(automatic?[['threshold','pedThreshold;ValueControl']]:[]),['seed','RandSeedEdit;edtRandSeed;ValueControl']]){
  state=await observe('clustering '+name+' before edit');if(state.node_clustering[name]===wanted[name])continue;
  await act(state,'set clustering '+name,key,{verb:'fill',text:String(wanted[name])});state=await observe('clustering '+name+' before commit');
  await act(state,'commit clustering '+name,key,{verb:'press',key:'Tab'});state=await observe('clustering '+name+' readback');need(state.node_clustering[name]===wanted[name],'clustering '+name+' differs');
 }
 const after=(await observe('complete clustering readback')).node_clustering;
 need(after.auto===automatic&&Object.entries(wanted).every(([key,value])=>after[key]===value)&&(automatic?after.clusters===old.clusters:['pedClustersMin','pedClustersMax','pedThreshold'].every(k=>same(after.values[k],old.values[k]))),'unrequested clustering parameters changed');
 await next('clustering','done');const done=await channel.observe({condition:'clustering settings accepted',ready:s=>s.wizard?.stage==='done'});
 return {...roles,configuration:{...roles.configuration,mode:automatic?'g_means':'k_means',...(automatic?{min_clusters:after.min_clusters,max_clusters:after.max_clusters,threshold:after.threshold}:{clusters:after.clusters}),seed:after.seed,normalization:normalization.fields,node_context:done.prepared_node_context},validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

// Inspect and Cancel: even an unchanged Done can invalidate the saved model.
async function configureClusteringApply(channel){
 const observe=stage=>channel.observe({condition:'inspect saved clustering '+stage,readClustering:true,ready:s=>s.wizard?.stage===stage&&s.node_clustering?.verified===true});
 const saved=async(value,message)=>{
  if(value)return;
  const error=Error('Clustering apply: saved '+message+' is unsupported; no training requested');
  error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
   verification:'clustering_apply_preserved',proof:{closed:await closePreparedWizard(channel)}};throw error;
 };
 const next=(stage,destination)=>channel.perform({condition:'inspect clustering '+stage,ready:s=>s.wizard?.stage===stage,identity:s=>s.prepared_node_context,
  resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));need(es.length===1,'Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:destination};}});
 const roles=(await observe('input_mapping')).node_clustering;
 const features=roles.fields.filter(f=>f.usage_type===3);
 await saved(features.length>0&&roles.fields.every(f=>f.usage_type===0||f.usage_type===3)&&features.every(f=>['integer','real'].includes(f.type)&&f.data_kind==='Непрерывный'),'numeric roles');
 await next('input_mapping','normalization');
 const norm=(await observe('normalization')).node_clustering.fields;
 await saved(same(norm.map(f=>f.name),features.map(f=>f.name))&&norm.every(f=>f.norm_type===0),'normalization (only none is supported for apply)');
 await next('normalization','clustering');
 const params=(await observe('clustering')).node_clustering;
 await saved(params.auto===false&&Object.values(params.switches).every(v=>v===false)&&Number.isSafeInteger(params.clusters)&&params.clusters>=2&&params.clusters<=1000,'fixed count');
 await next('clustering','done');
 const done=await channel.observe({condition:'saved clustering inspected',ready:s=>s.wizard?.stage==='done'});
 return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false,
  configuration:{...roles,mode:'apply',normalization:norm,clusters:params.clusters,seed:params.seed,node_context:done.prepared_node_context},
  validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

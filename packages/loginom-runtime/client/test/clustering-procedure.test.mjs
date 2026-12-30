import test from 'node:test';
import assert from 'node:assert/strict';
import {configureClustering} from '../lib/clustering-procedure.mjs';
import {createClusteringNodeSupport} from '../lib/clustering-node.mjs';
import {roleEditor} from './role-editor.fixture.mjs';

// Native selector observed at lab717-integrated-norm-1/main journal:475.
// The browser transport alone is replaced; production configuration and its
// ownership/readback guards decide every gesture and stage transition.
function fixture(initial=[5,5],kind='existing',parameters={},fieldOverrides=[],names=['X','Y']){
 const node={verified:true,document_id:'doc',workflow_id:'wf',node_id:'cluster'};
 const fields=names.map((name,index)=>({name,label:name,type:'real',data_kind:'Непрерывный',index,field_id:String(index),record_id:'role-'+index,usage_type:3,...fieldOverrides[index]}));
 const source_fields=fields.map(f=>({record_id:'src-'+f.index,field_id:f.field_id,name:f.name,label:f.label,type:f.type}));
 const inputMapping={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'TuneDataSourceMappingWizard',node_context:{...node,input_port:{port:0}},source_fields,target_fields:fields.map((f,i)=>({...f,source:source_fields[i]}))};
 const norms=fields.map((f,i)=>({...f,norm_type:f.usage_type===3?initial[i]:5,importance:1,irremovable:false})),actions=[],cancelActions=[];
 const labels={'Нет':0,'Масштабирование [-1;1]':2,'Масштабирование [0;1]':3,'Абсолютное масштабирование':4,'Стандартизация':5};
 let stage='input_mapping',selected=[],editor=null,picker=false;
 const roles=roleEditor(fields,{0:'Не задано',3:'Используемое'});
 // Loginom lists only the used features; a newly used one gets Standardize.
 const rows=()=>structuredClone(norms.filter((n,i)=>fields[i].usage_type===3));
 const params={auto:false,clusters:3,min_clusters:1,max_clusters:10,threshold:1,seed:42,...parameters};
 const keys={clusters:'pedClusters',min_clusters:'pedClustersMin',max_clusters:'pedClustersMax',threshold:'pedThreshold',seed:'RandSeedEdit;edtRandSeed'};
 const element=(tid,verb='click',label)=>({tid,ref:tid,allowed_actions:[verb],label});
 const state=()=>({prepared_node_context:{...node,surface:stage==='closed'?'graph':'wizard',locked:false},wizard:stage==='closed'?{status:'absent'}:{status:'observed',stage,root_tid:'W',root_ref:'wizard',owner_context:{status:'observed'},...roles.wizard()},
  node_clustering:{verified:true,node_context:node,inventory_complete:true,...(stage==='input_mapping'?{fields}:stage==='normalization'?{kind:'normalization',fields:rows(),selected,editor,source_status:'Вход активирован'}:{kind:'parameters',...params,switches:{},values:{pedClustersMin:params.min_clusters,pedClustersMax:params.max_clusters,pedThreshold:params.threshold}})},
  ui:{dialogs:[],masks:[],elements:[...(stage==='input_mapping'?roles.elements():[]),element('W;btnClose'),element('W;btnNext','wizard_step'),element('W;btnPrev','wizard_step'),element('W;ClusterizationWizard;pedAutoClusters;ValueControl;DisplayEl','set_checked'),...Object.values(keys).flatMap(key=>['fill','press'].map(verb=>element('W;ClusterizationWizard;'+key+';ValueControl',verb))),...fields.map(f=>element('W;NormTuneWizard;colDisplayName_'+f.name)),element('W;NormTuneWizard;btnEdit'),
   ...(editor?[element('W;ColumnsEditForm;cbxNormType;trg_picker'),element('W;ColumnsEditForm;btnApply')]:[]),
   ...(picker?Object.keys(labels).map(label=>element('W;ColumnsEditForm;cbxNormType;boundlist;'+label,'click',label)):[])]}});
 const channel={async observe({ready}){const s=state();assert.equal(ready(s),true);return s;},async perform({ready,resolve}){
  const s=state();assert.equal(ready(s),true);const a=resolve(s);
  // Record cancellation separately from settings gestures; run the real Close
  // procedure and require its same-node graph proof in refusal tests below.
  if(a.ref==='W;btnClose'){cancelActions.push(a);stage='closed';return;}
  actions.push(a);
  if(roles.perform(a))return;
  // Loginom rematerializes the role records when the wizard returns to them.
  if(a.verb==='wizard_step'){if(a.ref==='W;btnPrev'&&a.expected_stage==='input_mapping')for(const f of fields)f.record_id+='-again';stage=a.expected_stage;return;}
  if(a.verb==='set_checked')params.auto=a.checked;
  if(a.verb==='fill'){const key=Object.keys(keys).find(k=>a.ref==='W;ClusterizationWizard;'+keys[k]+';ValueControl');params[key]=Number(a.text);}
  if(a.ref.includes('colDisplayName_'))selected=[norms.find(f=>a.ref.endsWith('_'+f.name)).record_id];
  if(a.ref.endsWith(';btnEdit'))editor={root_tid:'W;ColumnsEditForm',record_ids:selected,norm_type:norms.find(f=>selected.includes(f.record_id)).norm_type};
  if(a.ref.endsWith(';trg_picker'))picker=true;
  if(a.ref.includes(';boundlist;')){editor.norm_type=labels[a.ref.split(';boundlist;')[1]];picker=false;}
  if(a.ref.endsWith(';btnApply')){norms.find(f=>selected.includes(f.record_id)).norm_type=editor.norm_type;editor=null;}
 }};
 return {actions,cancelActions,norms,fields,run:(p,mode='k_means')=>configureClustering(channel,p,{request:{target:{kind},mode},inputMapping})};
}

for(const [method,id,label] of [['scale_minus_one_one',2,'Масштабирование [-1;1]'],['scale_zero_one',3,'Масштабирование [0;1]'],['absolute_scale',4,'Абсолютное масштабирование']]){
 test('production wizard sets each feature to '+method,async()=>{
  const f=fixture(),r=await f.run({normalization:method});
  assert.deepEqual(r.configuration.normalization.map(n=>n.norm_type),[id,id]);
  assert.equal(f.actions.filter(a=>a.ref?.endsWith(';boundlist;'+label)).length,2);
  assert.ok(f.norms.every(n=>n.importance===1&&n.irremovable===false));
 });
 test('existing omission preserves '+method+' without opening editors',async()=>{
  const f=fixture([id,id]);await f.run({});
  assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
 });
}
test('mixed and unsupported methods require explicit choice before normalizer edits',async()=>{
 for(const ids of [[2,3],[1,1],[6,6]]){
  const f=fixture(ids);await assert.rejects(f.run({}),/explicit/);
  assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
 }
 const f=fixture([2,3]);await f.run({normalization:'absolute_scale'});
 assert.deepEqual(f.norms.map(n=>n.norm_type),[4,4]);
});
test('new omission still chooses none; existing standardize still remains',async()=>{
 const fresh=fixture([5,5],'new');await fresh.run({});assert.deepEqual(fresh.norms.map(n=>n.norm_type),[0,0]);
 const saved=fixture();await saved.run({});assert.ok(saved.actions.every(a=>a.verb==='wizard_step'));
});

test('g-means configures native auto, bounds, threshold and seed and retains fixed count',async()=>{
 const f=fixture([0,0],'new'),r=await f.run({min_clusters:2,max_clusters:4,threshold:0.75,seed:7},'g_means');
 assert.equal(r.configuration.mode,'g_means');assert.equal(r.configuration.min_clusters,2);assert.equal(r.configuration.max_clusters,4);assert.equal(r.configuration.threshold,0.75);assert.equal(r.configuration.seed,7);
 assert.equal(Object.hasOwn(r.configuration,'clusters'),false);
 assert.equal(f.actions.filter(a=>a.verb==='set_checked'&&a.checked===true).length,1);
 assert.ok(f.actions.every(a=>!a.ref?.includes(';pedClusters;')));
});
test('g-means partial edits validate combined saved bounds before parameter mutation',async()=>{
 const f=fixture([0,0],'existing',{auto:true,min_clusters:2,max_clusters:4});
 await assert.rejects(f.run({min_clusters:5},'g_means'),/bounds/);
 assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
 const saved=fixture([0,0],'existing',{auto:true,min_clusters:2,max_clusters:4});
 const r=await saved.run({threshold:0.5},'g_means');assert.equal(r.configuration.min_clusters,2);assert.equal(r.configuration.max_clusters,4);
});
test('existing mode switches require explicit active parameters before any settings mutation',async()=>{
 for(const [auto,mode,parameters] of [[true,'k_means',{}],[true,'k_means',{seed:7,normalization:'none'}],[false,'g_means',{}],[false,'g_means',{min_clusters:2,max_clusters:4}],[false,'g_means',{min_clusters:2,threshold:1}],[false,'g_means',{max_clusters:4,threshold:1}]]){
  const f=fixture([5,5],'existing',{auto});
  await assert.rejects(f.run(parameters,mode),/mode change requires explicit/);
  assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
 }
});
test('g-means raises maximum before minimum and can return to fixed k on the same node',async()=>{
 const f=fixture([0,0],'existing',{auto:true,min_clusters:2,max_clusters:4});
 await f.run({min_clusters:5,max_clusters:8},'g_means');
 assert.deepEqual(f.actions.filter(a=>a.verb==='fill').map(a=>a.ref.split(';')[2]),['pedClustersMax','pedClustersMin']);
 const k=fixture([0,0],'existing',{auto:true,min_clusters:2,max_clusters:4});await k.run({clusters:3});
 assert.equal(k.actions.find(a=>a.verb==='set_checked').checked,false);
});

test('apply inspects fixed saved parameters without editing roles or normalization',async()=>{
 const f=fixture([0,0],'existing'),r=await f.run({},'apply');
 assert.equal(r.configuration.mode,'apply');assert.equal(r.settings_applied,false);
 assert.equal(r.configuration.clusters,3);assert.deepEqual(r.configuration.normalization.map(n=>n.norm_type),[0,0]);
 assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
});

for(const [name,normalization,parameters,fields,stages] of [
 ['automatic count',[0,0],{auto:true},[],['normalization','clustering']],
 ['standardized features',[5,5],{},[],['normalization']],
 ['string feature',[0,0],{},[{type:'string',data_kind:'Дискретный'}],[]],
])test('apply preserves and closes unsupported saved '+name,async()=>{
 const f=fixture(normalization,'existing',parameters,fields);
 await assert.rejects(f.run({},'apply'),error=>{
  assert.equal(error.nodePhaseRefusal?.verification,'clustering_apply_preserved');
  assert.equal(error.nodePhaseRefusal.settings_unchanged,true);
  assert.equal(error.nodePhaseRefusal.proof.closed.verified,true);
  assert.equal(error.nodePhaseRefusal.proof.closed.mode,'close');
  assert.equal(error.nodePhaseRefusal.proof.closed.settings_applied,false);
  return true;
 });
 assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
 assert.deepEqual(f.actions.map(a=>a.expected_stage),stages);
 assert.deepEqual(f.cancelActions,[{verb:'click',ref:'W;btnClose'}]);
});

test('apply beforeGraphExecute skips graph inspection and native training',async()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'cluster'};
 const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
 const deadline=Date.now()+10000,continued=Error('graph continuation reached without training');
 const tid='MF;TF-1;Graph;Cluster';
 const state={origin:'https://loginom.test',loginom_build:'7.4.2',workflow_ref:workflow,
  dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
  prepared_node_context:{...node,verified:true,surface:'graph',locked:false,tid},
  ui:{dialogs:[],masks:[],truncated:{dialogs:false,masks:false},elements:[{tid,ref:'body',scope:'graph',graph_node:{part:'body'},signature:{tag:'g'},
   bounding_box:{x:100,y:100,width:56,height:104},allowed_actions:['click'],interaction:{state:'point_observed'}}]}};
 const support=createClusteringNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'});
 const driver=support.nodeApplyDriverFactory({now:Date.now,receiptOptions:()=>({}),
  operation:{id:'apply',deadline,action:{action_key:'node.apply',revision:'1'},parameters:{mode:'apply'},nodeApply:{request:{mode:'apply'},node},
   nodeTargetAdapter:{async observe(){assert.fail('apply must not inspect the training graph');}}},
  execute:async()=>({status:'SUCCEEDED',output:state}),
  onRecord:async row=>{
   if(row.phase==='node_observation_sample'){
    // Training starts with process-console observations. Only the first graph
    // continuation after the production hook may reach this test boundary.
    assert.equal(row.readiness.condition,'calculator graph ready after port commit','apply must not enter native training');
    assert.equal(row.readiness.satisfied,true);
    throw continued;
   }
   return structuredClone(row);
  }});
 await assert.rejects(driver.finishGraph('execute',{document_id:node.document_id,workflow_ref:workflow,node,deadline}),error=>error===continued);
});

test('a feature added to a saved clustering takes the saved method, not its own default',async()=>{
 for(const [saved,method] of [[0,0],[3,3]]){
  const f=fixture([saved],'existing',{},[{},{usage_type:0}]),r=await f.run({features:[{kind:'input_field',name:'X'},{kind:'input_field',name:'Y'}]});
  assert.deepEqual(r.configuration.normalization.map(n=>[n.name,n.norm_type]),[['X',method],['Y',method]]);
 }
});
test('a feature that replaces every saved one still takes the saved method',async()=>{
 const f=fixture([0],'existing',{},[{},{usage_type:0}]),r=await f.run({features:[{kind:'input_field',name:'Y'}]});
 assert.deepEqual(r.configuration.normalization.map(n=>[n.name,n.norm_type]),[['Y',0]]);
});
test('mixed saved features refuse an added feature before any role edit and close the wizard',async()=>{
 const f=fixture([2,3],'existing',{},[{},{},{usage_type:0}],['X','Y','Z']);
 await assert.rejects(f.run({features:[{kind:'input_field',name:'X'},{kind:'input_field',name:'Y'},{kind:'input_field',name:'Z'}]}),/explicit supported normalization.*nothing was changed/);
 assert.deepEqual(f.fields.map(f=>f.usage_type),[3,3,0]);
 assert.ok(f.actions.every(a=>a.verb==='wizard_step'));
 assert.deepEqual(f.cancelActions,[{verb:'click',ref:'W;btnClose'}]);
});

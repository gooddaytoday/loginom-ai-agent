import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFactorAnalysisParameters} from '../lib/factor-analysis-parameters.mjs';
import {configureFactorAnalysis} from '../lib/factor-analysis-procedure.mjs';
import {factorAnalysisOutputColumns,configureFactorAnalysisOutputs} from '../lib/factor-analysis-output.mjs';
import {factorAnalysisConfigurationReadback} from '../lib/factor-analysis-readback.mjs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {factorAnalysisParametersSchema} from '../lib/node-api.mjs';

const request={target:{kind:'new'},inputs:[{input:0}],mappings:[],read:{ports:[0,1]}};
const features=['X','Y','Z'];
const fields=features.map((name,index)=>({name,label:name,type:'real',data_kind:'Непрерывный',usage_type:3,index,field_id:String(index),record_id:'role'+index}));

test('automatic PCA criteria validate thresholds before UI and cap is independent of trained count',()=>{
 for(const [mode,selection] of [['pca_eigenvalue',{eigenvalue:1.1}],['pca_variance',{variance_percent:90}]]){
  const p={factor_analysis:{features,rotation:'none',...selection}};
  validateFactorAnalysisParameters(p,mode,request);
  validateFactorAnalysisParameters({},mode,{...request,target:{kind:'existing'}});
  for(const bad of [{...p.factor_analysis,factors:2},{...p.factor_analysis,output_factors:0},{...p.factor_analysis,eigenvalue:NaN},{...p.factor_analysis,variance_percent:101}])
   assert.throws(()=>validateFactorAnalysisParameters({factor_analysis:bad},mode,request));
 }
 validateFactorAnalysisParameters({factor_analysis:{features,factors:2,rotation:'none',output_factors:1}},'pca_fixed',request);
 for(const value of [0,129,1.5,'1',null])assert.throws(()=>validateFactorAnalysisParameters({factor_analysis:{features,factors:2,rotation:'none',output_factors:value}},'pca_fixed',request));
 validateFactorAnalysisParameters({factor_analysis:{output_factors:false}},'pca_fixed',{...request,target:{kind:'existing'}});
});

function fixture(initial={},faults={}){
 const node={verified:true,document_id:'doc',workflow_id:'wf',node_id:'pca'};
 const source_fields=fields.map((f,index)=>({...f,record_id:'source'+index}));
 const inputMapping={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'TuneDataSourceMappingWizard',node_context:{...node,input_port:{port:0}},source_fields,
  target_fields:fields.map((f,index)=>({...f,source:source_fields[index]}))};
 const native={criterion:2,rotation:0,factors:2,output_cap:false,values:{pedEigenValuesThreshold:1,pedCumDispersion:85,pedNFactors:2,pedNOutFactorsMax:1},switches:{},...initial};
 let stage='input_mapping',inlinePort=0,selected=null;const actions=[],mappings=[];
 const inline=()=>{
  if(mappings[inlinePort])return mappings[inlinePort];
  const source_fields=factorAnalysisOutputColumns({fields,output_cap:native.output_cap,output_factors:native.values.pedNOutFactorsMax},inlinePort).map((f,index)=>({...f,index,record_id:'s'+inlinePort+'-'+index,field_id:String(index),required:false}));
  return mappings[inlinePort]={verified:true,inventory_complete:true,source_identity_verified:true,node_context:node,autosync:initial.inline_autosync??false,mapping_wizard:'DerivedDataSourceMappingEngineOutputPortWizard'+(inlinePort?'-1':''),source_fields,
   target_fields:factorAnalysisOutputColumns({fields},inlinePort).map((f,index)=>({...f,index,record_id:'t'+inlinePort+'-'+index,group_index:index,required:false,excluded:false,inherited:false,source:source_fields.find(s=>s.name===f.name)??null,exclusion_source:null}))};};
 const columns=()=>({auto_sync:{status:'observed',value:inline().autosync,ref:'auto'},fields:inline().target_fields.map(f=>({...f,status:'observed',selected:selected===f.record_id,name_ref:f.record_id,label_ref:f.record_id+'-label'})),
  page:{status:'complete_definition_page',schema_id:JSON.stringify(inline().target_fields),offset:0,limit:8,total_columns:inline().target_fields.length,returned:inline().target_fields.length,next_offset:null}});
 const state=()=>({prepared_node_context:node,wizard:{status:'observed',stage,root_tid:'wizard',root_ref:'root',...(['output_mapping','binning_ranges_mapping'].includes(stage)?{output_columns:columns()}: {})},...(['output_mapping','binning_ranges_mapping'].includes(stage)?{node_mapping:structuredClone(inline())}:{}),ui:{elements:[{tid:'wizard;btnNext',ref:'next',allowed_actions:['wizard_step']},
  ...(['output_mapping','binning_ranges_mapping'].includes(stage)?inline().target_fields.map(f=>({ref:f.record_id,allowed_actions:['click','press']})):[]),
  ...(['output_mapping','binning_ranges_mapping'].includes(stage)?[
   {tid:'wizard;'+inline().mapping_wizard+';btnAutoSyncThroughColumns',ref:'auto',allowed_actions:['click']},
   {tid:'wizard;'+inline().mapping_wizard+';btnSyncThroughColumns',ref:'sync',allowed_actions:['click']},
   {tid:'wizard;'+inline().mapping_wizard+';btnMoveMappingColumnUp',ref:'up',allowed_actions:['click']},
  ]:[]),
  ...['pedSignificanceCriterion;ValueControl;radiofield;DisplayEl','pedSignificanceCriterion;ValueControl;radiofield-1;DisplayEl','pedSignificanceCriterion;ValueControl;radiofield-2;DisplayEl','pedRotationType;ValueControl;radiofield;DisplayEl','pedRotationType;ValueControl;radiofield-1;DisplayEl','pedRotationType;ValueControl;radiofield-2;DisplayEl','cntOutFactorsMax;cnt;chb;InputEl',
   'pedNFactors;ValueControl','pedEigenValuesThreshold;ValueControl','pedCumDispersion;ValueControl','pedNOutFactorsMax;ValueControl'].map(key=>({tid:'wizard;FactorAnalysisWizard;'+key,ref:key,allowed_actions:['set_checked','fill','press']}))]},
  node_factor_analysis:stage==='input_mapping'?{verified:true,inventory_complete:true,node_context:node,fields}:{verified:true,kind:'parameters',...structuredClone(native)}});
 const channel={
  async openOutputPort(port){inlinePort=port;stage='output_mapping';selected=null;},
  async observe({ready,condition}){const s=state();assert.ok(ready(s),condition);return s;},
  async perform(task){const s=state();assert.ok(task.ready(s),task.condition);const a=task.resolve(s);actions.push(a);
  if(a.verb==='wizard_step'){
   if(['output_mapping','binning_ranges_mapping'].includes(stage))assert.ok(inline().target_fields.every(f=>f.source),'native Next rejects unbound factors on port '+inlinePort);
   const destination=stage==='factor_analysis'&&initial.inline_page?'output_mapping':['output_mapping','binning_ranges_mapping'].includes(stage)&&initial.inline_page&&inlinePort++===0?'binning_ranges_mapping':Array.isArray(a.expected_stage)?'done':a.expected_stage;
   assert.ok(Array.isArray(a.expected_stage)?a.expected_stage.includes(destination):a.expected_stage===destination,'WIZARD_STEP_NOT_CONFIRMED: native entered '+destination);
   stage=destination;
  }
  if(['output_mapping','binning_ranges_mapping'].includes(stage)&&a.verb==='click'){
   const mapping=inline();
   if(a.ref==='auto')mapping.autosync=!mapping.autosync;
   else if(a.ref==='sync'){
    for(const source of mapping.source_fields.filter(s=>!mapping.target_fields.some(t=>t.source?.record_id===s.record_id))){
     const index=mapping.target_fields.length;
     mapping.target_fields.push({...source,source,index,group_index:index,record_id:'restored-'+source.record_id,excluded:false,inherited:false,exclusion_source:null});
    }
   }else if(a.ref==='up'){
    const index=mapping.target_fields.findIndex(f=>f.record_id===selected);
    assert.ok(index>0);
    const [field]=mapping.target_fields.splice(index,1);
    mapping.target_fields.splice(index-1,0,field);
    mapping.target_fields=mapping.target_fields.map((f,i)=>({...f,index:i,group_index:i}));
   }else selected=a.ref;
  }
  if(['output_mapping','binning_ranges_mapping'].includes(stage)&&a.verb==='press'&&a.key==='Delete'){
   const m=inline();m.autosync=false;m.target_fields=m.target_fields.filter(f=>f.record_id!==selected).map((f,index)=>({...f,index,group_index:index}));selected=null;
  }
  if(a.verb==='fill'){const key=a.ref.split(';')[0];native.values[key]=Number(a.text);if(key==='pedNFactors')native.factors=Number(a.text);if(faults.resetRotationOnFill)native.rotation=0;}
  if(a.verb==='set_checked'){
   if(a.ref.startsWith('pedSignificanceCriterion'))native.criterion=a.ref.includes('radiofield-2')?2:a.ref.includes('radiofield-1')?1:0;
   if(a.ref.startsWith('pedRotationType')&&!faults.ignoreRotationChange)native.rotation=a.ref.includes('radiofield-2')?2:a.ref.includes('radiofield-1')?1:0;
   if(a.ref.startsWith('cntOutFactorsMax'))native.output_cap=a.checked;
  }
  return {verified:true};}};
 return {channel,inputMapping,actions,native,node,mappings};
}

test('Kaiser rotations validate for every PCA criterion and reject unsupported normalization',()=>{
 assert.deepEqual(factorAnalysisParametersSchema.properties.factor_analysis.properties.rotation.enum,['none','varimax','quartimax']);
 for(const rotation of ['none','varimax','quartimax'])for(const [mode,selection] of [['pca_fixed',{factors:2}],['pca_eigenvalue',{eigenvalue:1.1}],['pca_variance',{variance_percent:90}]]){
  const p={factor_analysis:{features,rotation,...selection}};
  validateFactorAnalysisParameters(p,mode,request);
  assert.throws(()=>validateFactorAnalysisParameters({factor_analysis:{...p.factor_analysis,normalization:'none'}},mode,request));
  const missing=structuredClone(p);delete missing.factor_analysis.rotation;
  assert.throws(()=>validateFactorAnalysisParameters(missing,mode,request));
 }
 for(const rotation of ['promax','Varimax',null,1])assert.throws(()=>validateFactorAnalysisParameters({factor_analysis:{features,factors:2,rotation}},'pca_fixed',request));
});

test('native rotation radio edits and omission preserve all unrelated PCA settings',async()=>{
 const rotations=['none','varimax','quartimax'];
 for(const old of [0,1,2])for(const wanted of [undefined,0,1,2]){
  const f=fixture({rotation:old,output_cap:true});
  const before=structuredClone(f.native);
  const result=await configureFactorAnalysis(f.channel,wanted===undefined?{}:{factor_analysis:{rotation:rotations[wanted]}},
   {inputMapping:f.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}});
  assert.equal(result.configuration.rotation,rotations[wanted??old]);
  assert.deepEqual(f.native,{...before,rotation:wanted??old});
  const edits=f.actions.filter(a=>a.verb==='set_checked');
  assert.deepEqual(edits.map(a=>a.ref),wanted===undefined||wanted===old?[]:['pedRotationType;ValueControl;radiofield'+(wanted?'-'+wanted:'')+';DisplayEl']);
  assert.equal(result.configuration.node_context.node_id,'pca');
 }
 const invalid=fixture({rotation:3});
 await assert.rejects(()=>configureFactorAnalysis(invalid.channel,{}, {inputMapping:invalid.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}}));
});

test('rotation readback rejects when native set_checked leaves rotation unchanged',async()=>{
 const f=fixture({}, {ignoreRotationChange:true});
 await assert.rejects(()=>configureFactorAnalysis(f.channel,{factor_analysis:{rotation:'varimax'}},
  {inputMapping:f.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}}),/PCA rotation differs/);
 assert.equal(f.native.rotation,0);
 assert.deepEqual(f.actions.filter(a=>a.verb==='set_checked').map(a=>a.ref),['pedRotationType;ValueControl;radiofield-1;DisplayEl']);
 assert.equal(f.actions.some(a=>a.verb==='wizard_step'&&Array.isArray(a.expected_stage)),false);
});

test('final PCA readback rejects when a numeric fill resets native rotation',async()=>{
 const f=fixture({rotation:1}, {resetRotationOnFill:true});
 await assert.rejects(()=>configureFactorAnalysis(f.channel,{factor_analysis:{rotation:'quartimax',factors:3}},
  {inputMapping:f.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}}),/PCA settings differ/);
 assert.equal(f.native.rotation,0);
 assert.equal(f.native.factors,3);
 assert.deepEqual(f.actions.filter(a=>a.verb==='set_checked'||a.verb==='fill').map(a=>a.ref),[
  'pedRotationType;ValueControl;radiofield-2;DisplayEl','pedNFactors;ValueControl']);
 assert.equal(f.actions.some(a=>a.verb==='wizard_step'&&Array.isArray(a.expected_stage)),false);
});

test('native criterion switching writes only the selected threshold and preserves output cap on omission',async()=>{
 for(const [mode,selection,key,criterion] of [['pca_eigenvalue',{eigenvalue:1.1},'pedEigenValuesThreshold',0],['pca_variance',{variance_percent:90},'pedCumDispersion',1]]){
  const f=fixture({output_cap:true});
  const result=await configureFactorAnalysis(f.channel,{factor_analysis:selection},{inputMapping:f.inputMapping,request:{...request,target:{kind:'existing'},mode}});
  assert.equal(f.native.criterion,criterion);assert.equal(f.native.values[key],Object.values(selection)[0]);
  assert.equal(f.native.factors,2);assert.equal(f.native.output_cap,true);
  assert.deepEqual(f.actions.filter(a=>a.verb==='fill').map(a=>a.ref),[key+';ValueControl']);
  assert.equal(result.configuration.output_cap,true);assert.equal(result.configuration.mode,mode);
 }
});

test('cap patch preserves two trained factors and physically limits both output schemas',async()=>{
 const f=fixture();
 const result=await configureFactorAnalysis(f.channel,{factor_analysis:{output_factors:1}},{inputMapping:f.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}});
 assert.equal(result.configuration.factors,2);assert.equal(result.configuration.output_cap,true);assert.equal(result.configuration.output_factors,1);
 assert.deepEqual(factorAnalysisOutputColumns(result.configuration,0).map(f=>f.name),['Factor1','X','Y','Z']);
 assert.deepEqual(factorAnalysisOutputColumns(result.configuration,1).map(f=>f.name),['ColumnName','ColumnDisplayName','Factor1']);
 const preserved=fixture({output_cap:true});
 const next=await configureFactorAnalysis(preserved.channel,{}, {inputMapping:preserved.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}});
 assert.equal(next.configuration.output_cap,true);assert.equal(preserved.actions.some(a=>a.ref?.startsWith('cntOutFactorsMax')),false);
 const disabled=fixture({output_cap:true});
 const off=await configureFactorAnalysis(disabled.channel,{factor_analysis:{output_factors:false}},{inputMapping:disabled.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}});
 assert.equal(off.configuration.output_cap,false);assert.equal(factorAnalysisOutputColumns(off.configuration,0).length,6);
});

test('cap accepts the native conditional output page before reaching Done',async()=>{
 for(const inline_autosync of [false,true]){
 const f=fixture({inline_page:true,inline_autosync});
 const result=await configureFactorAnalysis(f.channel,{factor_analysis:{output_factors:1}},{inputMapping:f.inputMapping,request:{...request,target:{kind:'existing'},mode:'pca_fixed'}});
 assert.equal(result.configuration.output_cap,true);
 assert.deepEqual(f.actions.filter(a=>a.verb==='wizard_step').map(a=>a.expected_stage),['factor_analysis',['output_mapping','done'],'binning_ranges_mapping','done']);
 assert.deepEqual(f.actions.filter(a=>a.key==='Delete').map(a=>a.ref),['t0-1','t0-2','t1-3','t1-4']);
 assert.deepEqual(f.mappings.map(m=>m.target_fields.map(f=>f.name)),[['Factor1','X','Y','Z'],['ColumnName','ColumnDisplayName','Factor1']]);
 assert.ok(f.mappings.every(m=>m.autosync===inline_autosync));
 }
});

test('conditional PCA transition is admitted only for its observed wizard stage',async()=>{
 const {validateUiAction}=await import('../lib/workspace-ui.mjs');
 const action={verb:'wizard_step',ref:'ui-next',expected_stage:['output_mapping','done']};
 const snapshot={wizard:{status:'observed',stage:'factor_analysis'},ui:{elements:[{ref:'ui-next',allowed_actions:['wizard_step']}]}};
 assert.doesNotThrow(()=>validateUiAction(action,snapshot));
 assert.throws(()=>validateUiAction(action,{...snapshot,wizard:{status:'observed',stage:'unknown'}}));
});

test('PCA inline reconciliation removes only obsolete unbound intrinsic factor fields',async()=>{
 const {factorAnalysisInlineSources}=await import('../lib/factor-analysis-output.mjs');
 assert.equal(typeof factorAnalysisInlineSources,'function');
 const config={fields,output_cap:true,output_factors:1};
 for(const port of [0,1]){
 const source_fields=factorAnalysisOutputColumns(config,port).map((f,index)=>({...f,record_id:'s'+index}));
 const target_fields=factorAnalysisOutputColumns({fields},port).map(f=>({...f,required:false,inherited:false,excluded:false,source:source_fields.find(s=>s.name===f.name)??null}));
 const native={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceMappingEngineOutputPortWizard'+(port?'-1':''),source_fields,target_fields};
 assert.deepEqual(factorAnalysisInlineSources(config,native,port).map(f=>f.name),['Factor2','Factor3']);
 for(const patch of [f=>f.name='Extra',f=>f.source=source_fields[0],f=>f.required=true,f=>f.excluded=true]){
  const bad=structuredClone(native);patch(bad.target_fields.find(f=>f.name==='Factor2'));assert.throws(()=>factorAnalysisInlineSources(config,bad,port));
 }
 const wrong=structuredClone(native);wrong.source_fields[0].type='variant';assert.throws(()=>factorAnalysisInlineSources(config,wrong,port));
 const unlinked=structuredClone(native);unlinked.target_fields.find(f=>!f.name.startsWith('Factor')).source=null;
 assert.throws(()=>factorAnalysisInlineSources(config,unlinked,port));
 assert.throws(()=>factorAnalysisInlineSources(config,native,1-port));
 }
});

test('changing and removing the cap preserves original fields and restores the exact scores order',async()=>{
 const initial={fields,output_cap:true,output_factors:2};
 const {channel,mappings,node}=fixture({output_cap:true});
 const sources=(config,port)=>factorAnalysisOutputColumns(config,port).map((f,index)=>({...f,index,record_id:'s-'+f.name,field_id:f.name,required:false}));
 for(const port of [0,1]){
  const source_fields=sources(initial,port);
  mappings[port]={verified:true,inventory_complete:true,source_identity_verified:true,node_context:{...node,output_port:{port}},
   autosync:port===1,mapping_wizard:'DerivedDataSourceOutputSocketWizard',source_fields,
   target_fields:source_fields.map((source,index)=>({...source,source,record_id:'t-'+source.field_id,group_index:index,excluded:false,inherited:false,exclusion_source:null}))};
 }
 const originalFields=mappings[0].target_fields.filter(f=>features.includes(f.name));
 const applyCap=async limit=>{
  const config={fields,output_cap:limit!==false,output_factors:limit,output_schema_changed:true};
  for(const [port,mapping] of mappings.entries()){
   mapping.source_fields=sources(config,port);
   mapping.target_fields=mapping.target_fields.map(f=>({...f,source:mapping.source_fields.find(s=>s.name===f.name)??null}));
  }
  return (await configureFactorAnalysisOutputs(channel,config,{},[],async()=>{})).ports;
 };
 const check=([scores,loadings],scoresNames,loadingsNames)=>{
  assert.deepEqual(scores.schema.map(f=>f.name),scoresNames);
  assert.equal(scores.mapping.autosync,false);
  for(const field of originalFields){
   const retained=scores.mapping.target_fields.find(f=>f.name===field.name);
   assert.equal(retained.record_id,field.record_id);
   assert.equal(retained.field_id,field.field_id);
   assert.equal(retained.source?.record_id,field.source.record_id);
  }
  assert.deepEqual(loadings.schema.map(f=>f.name),loadingsNames);
  assert.equal(loadings.mapping.autosync,true);
 };
 check(await applyCap(1),['Factor1','X','Y','Z'],['ColumnName','ColumnDisplayName','Factor1']);
 check(await applyCap(false),['Factor1','Factor2','Factor3','X','Y','Z'],['ColumnName','ColumnDisplayName','Factor1','Factor2','Factor3']);

 mappings[1].target_fields[0].name='Foreign';
 await assert.rejects(()=>applyCap(1),/only intrinsic PCA factor width/);
});

test('automatic readback includes the observed criterion, threshold and output limit',()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'pca'},operation_id='pca';
 const configuration={verified:true,node_context:node,fields,mode:'pca_variance',criterion:'variance',variance_percent:90,factors:2,rotation:'none',output_cap:true,output_factors:1};
 const phases=['input_mapping','configure','node_finish','output_mapping','finish'].map(phase=>({phase,status:'verified',receipt_id:operation_id+':'+phase,value:{verified:true,cleanup_complete:true,
  ...(phase==='configure'?{configuration,validation:{status:'accepted_by_loginom_next'}}:{}),...(phase==='node_finish'?{settings_applied:true}:{}),
  ...(phase==='output_mapping'?{ports:[0,1].map(port=>({port,mapping:{target_fields:factorAnalysisOutputColumns(configuration,port)}}))}:{}),
  ...(phase==='finish'?{mode:'done',settings_applied:true}:{})}}));
 const actual=factorAnalysisConfigurationReadback({node,phases,operation_id});
 assert.equal(actual.mode,'pca_variance');assert.equal(actual.variance_percent,90);assert.equal(actual.output_factors,1);
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 const result={operation_id,status:'SUCCEEDED',effect_possible:true,phases:[],node,execution:{status:'not_requested',execution_id:null},
  output:{status:'not_refreshed',evidence_ref:null,ports:[]},configuration:{status:'applied',readback:actual},package_saved:false,cleanup_complete:true,warnings:[]};
 assert.equal(validate(result).valid,true);
 for(const rotation of ['none','varimax','quartimax'])for(const mode of ['pca_fixed','pca_variance']){
  const rotated=structuredClone(phases);
  Object.assign(rotated[1].value.configuration,{rotation,mode,criterion:mode==='pca_fixed'?'fixed':'variance',output_cap:mode!=='pca_fixed'});
  const readback=factorAnalysisConfigurationReadback({node,phases:rotated,operation_id});
  assert.equal(readback.rotation,rotation);
  assert.equal(validate({...result,configuration:{status:'applied',readback}}).valid,true);
 }
 const invalid=structuredClone(result);invalid.configuration.readback.output_factors=0;
 assert.equal(validate(invalid).valid,false);
 const bad=structuredClone(phases);bad[1].value.configuration.variance_percent=101;
 assert.throws(()=>factorAnalysisConfigurationReadback({node,phases:bad,operation_id}));
});

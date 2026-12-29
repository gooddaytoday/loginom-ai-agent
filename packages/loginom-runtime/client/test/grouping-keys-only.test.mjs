import test from 'node:test';
import assert from 'node:assert/strict';
import {validateGroupingParameters,resolveGroupingParameters} from '../lib/grouping-parameters.mjs';
import {configureGrouping} from '../lib/grouping-procedure.mjs';
import {groupingOutputDefinitions,resolveGroupingOutput} from '../lib/grouping-output.mjs';
import {groupingConfigurationReadback} from '../lib/grouping-readback.mjs';
import {groupingParametersSchema,nodeApplyInputSchema} from '../lib/node-api.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';

const parameters={group_by:[{kind:'input_field',name:'Key'},{kind:'input_field',name:'Text'}],measures:[]};
const fields=[{name:'Key',label:'Key',type:'integer'},{name:'Text',label:'Text',type:'string'}];
const request={target:{kind:'new'},inputs:[{input:0}],read:{ports:[0]},mappings:[],finish:'execute'};
const configuration={verified:true,inventory_complete:true,input_fields:fields,keys:fields.map((f,order)=>({...f,order})),measures:[],options:{pedDimCache:{value:true,switch_pressed:false},pedSortResult:{value:true,switch_pressed:false}}};

test('keys-only request passes both advertised schemas and production validation',()=>{
 for(const schema of [groupingParametersSchema,nodeApplyInputSchema.properties.parameters])assert.doesNotThrow(()=>validateActionParameters(schema,parameters));
 assert.doesNotThrow(()=>validateGroupingParameters(parameters,'aggregate',request));
 assert.deepEqual(resolveGroupingParameters(parameters,fields),{keys:fields,measures:[],field_order:[],functions:[]});
 for(const bad of [undefined,null,{},''])assert.throws(()=>validateGroupingParameters({...parameters,measures:bad},'aggregate',request));
 assert.throws(()=>validateGroupingParameters({...parameters,group_by:[]},'aggregate',request));
});

test('saved keys-only grouping is preserved without any gesture',async()=>{
 const channel={observe:async options=>{const state={wizard:{stage:'grouping'},node_grouping:configuration};assert.ok(options.ready(state));return state;},perform:()=>assert.fail('preservation must not mutate')};
 const result=await configureGrouping(channel,{});
 assert.equal(result.preservation.unchanged,true);
 assert.deepEqual(result.configuration.measures,[]);
});

test('keys-only output retains native order unless a mapping requests order',()=>{
 const sources=fields.map((f,index)=>({...f,record_id:'s'+index}));
 const native={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',source_fields:sources,
  target_fields:sources.map((source,index)=>({...source,index,record_id:'t'+index,source,inherited:false,excluded:false}))};
 assert.deepEqual(groupingOutputDefinitions(configuration).map(f=>f.name),['Key','Text']);
 assert.deepEqual(resolveGroupingOutput(configuration,parameters,native),{fields:null});
 const mapping={direction:'output',fields:configuration.keys.map(k=>({source:{kind:'configured_field',name:k.name}}))};
 assert.deepEqual(resolveGroupingOutput(configuration,parameters,native,mapping).fields.map(f=>f.source.record_id),['s0','s1']);
 assert.deepEqual(resolveGroupingOutput(configuration,{},native),{fields:null});
 native.target_fields[1].source=sources[0];
 assert.throws(()=>resolveGroupingOutput(configuration,parameters,native),/identity differs/);
});

function readbackFixture(){
 const node={document_id:'d',workflow_id:'w',node_id:'n'},owner={...node,verified:true};
 const sources=fields.map((f,index)=>({...f,index,record_id:'s'+index}));
 const mapping={verified:true,inventory_complete:true,source_identity_verified:true,autosync:true,source_fields:sources,
  target_fields:sources.map((source,index)=>({...source,index,record_id:'t'+index,source,inherited:false,excluded:false,data_kind:index?'Дискретный':'Непрерывный'}))};
 const values={input_mapping:{native_mapping:{...mapping,node_context:{...owner,input_port:{port:0}}},finish:{settings_applied:true}},
  configure:{configuration:{...configuration,node_context:owner},validation:{status:'accepted_by_loginom_next',node_context:owner}},
  node_finish:{settings_applied:true,mode:'done',node_context:owner},
  output_mapping:{native_mapping:{...mapping,mapping_wizard:'DerivedDataSourceOutputSocketWizard',node_context:{...owner,output_port:{port:0}}},finish:{settings_applied:true}},
  finish:{settings_applied:true,mode:'execute',node_context:owner}};
 return {node,operation_id:'op',phases:Object.entries(values).map(([phase,value])=>({phase,status:'verified',receipt_id:'op:'+phase,value:{verified:true,cleanup_complete:true,...value}}))};
}

test('keys-only readback passes public result schema with complete key output evidence',()=>{
 const fixture=readbackFixture(),result=groupingConfigurationReadback(fixture);
 assert.deepEqual(result.measures,[]);
 assert.deepEqual(result.output_mapping.fields.map(f=>f.source_name),['Key','Text']);
 assert.doesNotThrow(()=>validateActionParameters(nodeApplyResultSchema.properties.configuration.properties.readback,result));
 for(const mutate of [f=>f.phases[1].value.configuration.keys=[],f=>f.phases[1].value.configuration.measures=null,
  f=>f.phases[1].value.configuration.node_context.node_id='foreign',f=>f.phases[3].value.native_mapping.source_fields=[]]){
  const bad=structuredClone(fixture);mutate(bad);assert.throws(()=>groupingConfigurationReadback(bad));
 }
});

// Hunt run 05c, 27.12.2026: with autosync off a field that came to the source later has no column, and that is how the node is set.
test('Grouping readback names the source fields without a column when autosync is off',()=>{
 for(const autosync of [false,true]){
  const f=JSON.parse(JSON.stringify(readbackFixture())),m=f.phases.find(p=>p.phase==='output_mapping').value.native_mapping,left=m.target_fields.pop(),source=left.source??left.exclusion_source;m.autosync=autosync;
  if(autosync)assert.throws(()=>groupingConfigurationReadback(f));
  else assert.deepEqual(groupingConfigurationReadback(f).output_mapping.sources_without_column,[{name:source.name,label:source.label,type:source.type}]);
 }
});

// Hunt finding 110: the input keeps a field that is gone above until the run after the new settings, which do not use it.
test('Grouping readback leaves out an input field that is gone and not used, and refuses one that a key still uses',()=>{
 const lost=used=>{const f=JSON.parse(JSON.stringify(readbackFixture())),input=f.phases[0].value.native_mapping,c=f.phases[1].value.configuration,name=used?'Text':'Old';
  if(used)Object.assign(input.target_fields[1],{source:null});
  else{input.target_fields.splice(1,0,{...input.target_fields[0],index:1,record_id:'old',name,label:name,source:null});input.target_fields[2].index=2;c.input_fields.splice(1,0,{name,label:name,type:'integer'});}
  if(used)input.source_fields.pop();return f;};
 const result=groupingConfigurationReadback(lost(false));
 assert.deepEqual(result.input_mapping.fields.map(f=>[f.index,f.name]),[[0,'Key'],[2,'Text']]);
 assert.doesNotThrow(()=>validateActionParameters(nodeApplyResultSchema.properties.configuration.properties.readback,result));
 assert.throws(()=>groupingConfigurationReadback(lost(true)),/input source/);
});

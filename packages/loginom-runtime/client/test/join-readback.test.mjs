import test from 'node:test';import assert from 'node:assert/strict';
import {joinConfigurationReadback} from '../lib/join-readback.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
import {assertNoticesAddOneColumn} from './support/column-notice.mjs';
function fixture(mode='left'){
 const node={document_id:'document',workflow_id:'workflow',node_id:'join'},owner={...node,verified:true};
 const input_fields=[['Key','Left'],['Id','Right']].map(ns=>ns.map((name,i)=>({name,label:name,type:'string',record_id:name,field_id:String(i),index:i})));
 const mapping=(source_fields,direction,port)=>({verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,node_context:{...owner,[direction+'_port']:{port}},source_fields,
  target_fields:source_fields.map((f,i)=>({...f,index:i,record_id:'t'+f.record_id,data_kind:'Дискретный',excluded:false,source:f}))});
 const finish={settings_applied:true,mode:'done',node_context:owner};
 const c={verified:true,inventory_complete:true,node_context:owner,input_fields,keys:[{left:'Key',right:'Id'}],mode,case_sensitive:true,include_joined_keys:false};
 const values={input_mapping:{ports:input_fields.map((fs,port)=>({port,native_mapping:mapping(fs,'input',port),finish}))},configure:{configuration:c,keys:[{left:'Key',right:'Id'}],validation:{status:'accepted_by_loginom_next',node_context:owner}},node_finish:finish,
 output_mapping:{native_mapping:mapping(mode==='difference'?[...input_fields[0]]:[...input_fields[0],input_fields[1][1]],'output',0),finish},finish};
 const phases=Object.entries(values).map(([phase,value])=>({phase,receipt_id:'op:'+phase,status:'verified',value:{...value,verified:true,cleanup_complete:true}}));
 return {node,phases,operation_id:'op'};
}
test('Join readback accepts empty keys only for full and validates the complete Cartesian schema',()=>{
 const f=fixture('full');
 f.phases[1].value.configuration.keys=[];f.phases[1].value.keys=[];
 const m=f.phases[3].value.native_mapping,source=f.phases[0].value.ports[1].native_mapping.source_fields[0];
 m.source_fields.splice(2,0,source);
 m.target_fields.splice(2,0,{...source,record_id:'t'+source.record_id,data_kind:'Дискретный',excluded:false,source});
 m.target_fields.forEach((field,index)=>field.index=index);
 const r=joinConfigurationReadback(f);
 assert.deepEqual(r.keys,[]);assert.deepEqual(r.output_mapping.fields.map(field=>field.name),['Key','Left','Id','Right']);
 const result=readback=>validate({operation_id:'op',status:'SUCCEEDED',effect_possible:true,phases:[],node:f.node,
  execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},
  package_saved:false,cleanup_complete:true,warnings:[],configuration:{status:'applied',readback}});
 assert.equal(result(r).valid,true,JSON.stringify(result(r)));
 for(const mode of ['inner','left','right','difference']){
  assert.equal(result({...r,mode}).valid,false,mode);
  f.phases[1].value.configuration.mode=mode;
  assert.throws(()=>joinConfigurationReadback(f),/configuration owner/);
 }
});
test('Join readback binds two inputs, complete output and exact receipts',()=>{const r=joinConfigurationReadback(fixture());assert.equal(r.kind,'join');assert.equal(r.input_mappings.length,2);assert.deepEqual(r.output_mapping.fields.map(f=>f.name),['Key','Left','Right']);assert.equal(r.package_persistence_verified,false);});
test('Join readback rejects foreign or partial inputs, incomplete output and invented flags',()=>{
 for(const change of [f=>f.phases[0].value.ports[1].port=0,f=>f.phases[0].value.ports[1].native_mapping.node_context.node_id='foreign',f=>f.phases[0].value.ports[1].native_mapping.source_identity_verified=false,f=>f.phases[0].value.ports.pop(),f=>delete f.phases[1].value.configuration.case_sensitive,f=>Object.assign(f.phases[3].value.native_mapping,{autosync:true}).target_fields.pop(),f=>f.phases[3].value.finish={settings_applied:true,mode:'done',node_context:{}},f=>f.phases[4].receipt_id='other']){
  const f=fixture();change(f);assert.throws(()=>joinConfigurationReadback(f));
 }
});
for(const mode of ['inner','left','right','full','difference'])test('Join readback verifies '+mode+' with exactly its generated fields',()=>{
 const f=fixture(mode),r=joinConfigurationReadback(f);
 const result=validate({operation_id:'op',status:'SUCCEEDED',effect_possible:true,phases:[],node:f.node,
  execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},
  package_saved:false,cleanup_complete:true,warnings:[],configuration:{status:'applied',readback:r}});
 assert.equal(result.valid,true,JSON.stringify(result));
 assert.equal(r.mode,mode);assert.deepEqual(r.output_mapping.fields.map(f=>f.name),mode==='difference'?['Key','Left']:['Key','Left','Right']);
 if(mode==='difference'){
  f.phases[3].value.native_mapping.source_fields.push({name:'Right',label:'Right',type:'string'});
  assert.throws(()=>joinConfigurationReadback(f),/generated output schema/);
 }
});

// Hunt run 05c, 27.12.2026: with autosync off a field that came to the source later has no column, and that is how the node is set.
test('Join readback names the source fields without a column when autosync is off',()=>{
 for(const autosync of [false,true]){
  const f=fixture(),m=f.phases.find(p=>p.phase==='output_mapping').value.native_mapping,left=m.target_fields.pop(),source=left.source??left.exclusion_source;m.autosync=autosync;
  if(autosync)assert.throws(()=>joinConfigurationReadback(f));
  else assert.deepEqual(joinConfigurationReadback(f).output_mapping.sources_without_column,[{name:source.name,label:source.label,type:source.type}]);
 }
});
test('the notices of a Join give mappings that add one column to its input and to its output',()=>{
 const f=fixture(),input=f.phases[0].value.ports[1].native_mapping,output=f.phases[3].value.native_mapping;
 input.source_fields=[...input.source_fields,{...input.source_fields[1],name:'Late',label:'Поздний',record_id:'Late',field_id:'2',index:2}];
 // A renamed column keeps its name although the mapping lists the source.
 output.target_fields[1]={...output.target_fields[1],name:'Renamed',label:'Другое'};output.target_fields.pop();
 assertNoticesAddOneColumn(joinConfigurationReadback(f),[input,output],['Late','Right']);
});

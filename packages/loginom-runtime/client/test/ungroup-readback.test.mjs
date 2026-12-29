import test from 'node:test';import assert from 'node:assert/strict';
import {ungroupConfigurationReadback} from '../lib/ungroup-readback.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
function fixture(){
 const node={document_id:'document',workflow_id:'workflow',node_id:'join'},owner={...node,verified:true};
 const input_fields=[['Group','Total'],['Group','Item','Share']].map(ns=>ns.map((name,i)=>({name,label:name,type:['Total','Share'].includes(name)?'real':'string',record_id:name,field_id:String(i),index:i})));
 const mapping=(source_fields,direction,port)=>({verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,node_context:{...owner,[direction+'_port']:{port}},source_fields,
  target_fields:source_fields.map((f,i)=>({...f,index:i,record_id:'t'+f.record_id,data_kind:'Дискретный',excluded:false,source:f}))});
 const finish={settings_applied:true,mode:'done',node_context:owner};
 const c={verified:true,inventory_complete:true,node_context:owner,input_fields,method:'shares',ungroup:{keys:[{total:'Group',support:'Group'}],value_fields:['Total'],item_fields:['Item'],share_fields:['Share'],rounding:{format:'none'},balance:'none'}};
 const values={input_mapping:{ports:input_fields.map((fs,port)=>({port,native_mapping:mapping(fs,'input',port),finish}))},configure:{configuration:c,keys:[{left:'Key',right:'Id'}],validation:{status:'accepted_by_loginom_next',node_context:owner}},node_finish:finish,
 output_mapping:{native_mapping:mapping([...input_fields[0],{name:'Total_Rounded',label:'Rounded',type:'real',record_id:'rounded'},input_fields[1][1],{name:'OutputValue',label:'Result',type:'real',record_id:'result'}],'output',0),finish},finish};
 const phases=Object.entries(values).map(([phase,value])=>({phase,receipt_id:'op:'+phase,status:'verified',value:{...value,verified:true,cleanup_complete:true}}));
 return {node,phases,operation_id:'op'};
}
test('Ungroup readback binds two inputs, complete output and exact receipts',()=>{const r=ungroupConfigurationReadback(fixture());assert.equal(r.kind,'ungroup');assert.equal(r.input_mappings.length,2);assert.deepEqual(r.output_mapping.fields.map(f=>f.name),['Group','Total','Total_Rounded','Item','OutputValue']);assert.equal(r.package_persistence_verified,false);});
test('Ungroup readback rejects foreign or partial inputs, incomplete output and invented flags',()=>{
 for(const change of [f=>f.phases[0].value.ports[1].port=0,f=>f.phases[0].value.ports[1].native_mapping.node_context.node_id='foreign',f=>f.phases[0].value.ports[1].native_mapping.source_identity_verified=false,f=>f.phases[0].value.ports.pop(),f=>f.phases[1].value.configuration.method='seasonal',f=>Object.assign(f.phases[3].value.native_mapping,{autosync:true}).target_fields.pop(),f=>f.phases[3].value.finish={settings_applied:true,mode:'done',node_context:{}},f=>f.phases[4].receipt_id='other']){
  const f=fixture();change(f);assert.throws(()=>ungroupConfigurationReadback(f));
 }
});
test('Ungroup readback fits the registered result schema',()=>{
 const f=fixture(),r=ungroupConfigurationReadback(f);
 const result=validate({operation_id:'op',status:'SUCCEEDED',effect_possible:true,phases:[],node:f.node,
 execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},
 package_saved:false,cleanup_complete:true,warnings:[],configuration:{status:'applied',readback:r}});
 assert.equal(result.valid,true,JSON.stringify(result));
});

test('computed readback requires independently owned secondary output and native integer values',()=>{
 const make=()=>{
  const f=fixture(),c=f.phases[1].value.configuration;c.method='computed';
  for(const fs of c.input_fields)for(const field of fs)if(field.type==='real')field.type='integer';
  for(const p of f.phases[0].value.ports)for(const field of [...p.native_mapping.source_fields,...p.native_mapping.target_fields])if(field.type==='real')field.type='integer';
  const mapped=f.phases[3].value;
  for(const field of [...mapped.native_mapping.source_fields,...mapped.native_mapping.target_fields])if(field.type==='real')field.type='integer';
  mapped.ports=[{port:0},{port:1,native_mapping:{verified:true,inventory_complete:true,node_context:{...c.node_context,output_port:{port:1}},target_fields:[c.input_fields[1][1],c.input_fields[1][0]].map(field=>({...field,excluded:false}))},closed:{cleanup_complete:true}}];
  return f;
 };
 const result=ungroupConfigurationReadback(make());assert.equal(result.mode,'computed');
 assert.equal(result.output_mapping.fields.find(f=>f.name==='OutputValue').type,'integer');
 for(const change of [f=>f.phases[3].value.ports.pop(),f=>f.phases[3].value.ports[1].native_mapping.node_context.node_id='foreign',f=>f.phases[3].value.ports[1].native_mapping.target_fields.reverse(),f=>f.phases[3].value.ports[1].closed.cleanup_complete=false]){
  const f=make();change(f);assert.throws(()=>ungroupConfigurationReadback(f));
 }
});

test('seasonal readback binds order fields, seasonality, excluded bands and the quality/index output',()=>{
 const make=()=>{
  const f=fixture(),c=f.phases[1].value.configuration,ports=f.phases[0].value.ports;c.method='seasonal';
  const period=port=>({name:'Period',label:'Period',type:'datetime',record_id:'Period'+port,field_id:'9',index:9});
  for(const field of c.input_fields.flat())if(field.type==='real')field.type='integer';
  for(const [port,fs] of c.input_fields.entries()){fs.push(period(port));const m=ports[port].native_mapping;m.source_fields=fs;m.target_fields=fs.map((s,i)=>({...s,index:i,record_id:'t'+s.record_id,data_kind:'Дискретный',excluded:false,source:s}));}
  c.ungroup.order_fields=[['Period'],['Period']];c.seasonality={period:'year',multiplier:1,index_count:12,rare_density:0.25,absent_periods:1,novelty_periods:1,max_history_periods:0};
  const int=n=>({name:n,label:n,type:'integer',record_id:n}),sources=[...c.input_fields[0],int('Total_Rounded'),c.input_fields[1][1],int('OutputValue'),int('ConfidenceBandUpper'),int('ConfidenceBandLower'),int('OutputTrend'),
   {name:'OutputSI',label:'OutputSI',type:'real',record_id:'si'},int('OutputVT'),{name:'OutputVTDesc',label:'OutputVTDesc',type:'string',record_id:'desc'}];
  const m=f.phases[3].value.native_mapping;m.source_fields=sources;m.target_fields=sources.map((s,i)=>({...s,index:i,record_id:'t'+s.record_id,data_kind:'Дискретный',excluded:s.name.startsWith('ConfidenceBand'),source:s}));
  const second=[c.input_fields[1][1],c.input_fields[1][0],...['UngroupQuality',...Array.from({length:12},(_,i)=>'SeasonalIndex'+(i+1))].map(name=>({name,type:'real'}))];
  f.phases[3].value.ports=[{port:0},{port:1,native_mapping:{verified:true,inventory_complete:true,node_context:{...c.node_context,output_port:{port:1}},target_fields:second.map(field=>({...field,excluded:false}))},closed:{cleanup_complete:true}}];
  return f;
 };
 const f=make(),r=ungroupConfigurationReadback(f);
 assert.equal(r.mode,'seasonal');assert.deepEqual([r.ungroup.total_order_field,r.ungroup.support_order_field],['Period','Period']);assert.equal(r.seasonality.index_count,12);
 assert.deepEqual(r.output_mapping.fields.filter(x=>x.excluded).map(x=>x.name),['ConfidenceBandUpper','ConfidenceBandLower']);
 const result=validate({operation_id:'op',status:'SUCCEEDED',effect_possible:true,phases:[],node:f.node,execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},
  package_saved:false,cleanup_complete:true,warnings:[],configuration:{status:'applied',readback:r}});
 assert.equal(result.valid,true,JSON.stringify(result));
 for(const change of [f=>delete f.phases[1].value.configuration.seasonality,f=>f.phases[1].value.configuration.ungroup.order_fields=[['Period'],[]],f=>f.phases[3].value.ports[1].native_mapping.target_fields.pop(),f=>Object.assign(f.phases[3].value.native_mapping,{autosync:true}).target_fields.pop()]){
  const g=make();change(g);assert.throws(()=>ungroupConfigurationReadback(g));
 }
});

// Hunt run 05c, 27.12.2026: with autosync off a field that came to the source later has no column, and that is how the node is set.
test('Ungroup readback names the source fields without a column when autosync is off',()=>{
 for(const autosync of [false,true]){
  const f=fixture(),m=f.phases.find(p=>p.phase==='output_mapping').value.native_mapping,left=m.target_fields.pop(),source=left.source??left.exclusion_source;m.autosync=autosync;
  if(autosync)assert.throws(()=>ungroupConfigurationReadback(f));
  else assert.deepEqual(ungroupConfigurationReadback(f).output_mapping.sources_without_column,[{name:source.name,label:source.label,type:source.type}]);
 }
});

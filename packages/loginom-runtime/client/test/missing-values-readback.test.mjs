import test from 'node:test';import assert from 'node:assert/strict';
import {missingValuesConfigurationReadback as readback} from '../lib/missing-values-readback.mjs';
function fixture(){
 const node={document_id:'d',workflow_id:'w',node_id:'n'},owner={...node,verified:true};
 const source={record_id:'s',name:'Amount',label:'Amount',type:'real'},field={index:0,name:'Amount',label:'Amount',type:'real',data_kind:'Непрерывный'};
 const input={autosync:true,verified:true,inventory_complete:true,node_context:{...owner,input_port:{port:0}},source_fields:[source],target_fields:[{...field,source}]};
 const output={...input,source_identity_verified:true,node_context:{...owner,output_port:{port:0}},target_fields:[{...field,excluded:false,source}]};
 const configuration={verified:true,inventory_complete:true,node_context:owner,input_fields:[field],fields:[{...field,used:true,method:'mean',method_code:3}],ordered:false,max_nulls_percent:100,options:{'RandSeedEdit;edtRandSeed':{value:'1234',switch_pressed:false},pedUseQuality:{value:false,switch_pressed:false},pedOrderedSample:{value:false,switch_pressed:false},pedMaxNullsPercent:{value:100,switch_pressed:false}}};
 const value={input_mapping:{native_mapping:input,finish:{settings_applied:true}},configure:{configuration,validation:{status:'accepted_by_loginom_next',node_context:owner}},node_finish:{settings_applied:true,mode:'done',node_context:owner},output_mapping:{native_mapping:output,finish:{settings_applied:true}},finish:{settings_applied:true,mode:'execute',node_context:owner}};
 return {node,operation_id:'op',phases:Object.entries(value).map(([phase,v])=>({phase,receipt_id:'op:'+phase,status:'verified',value:{verified:true,cleanup_complete:true,...v}}))};
}
test('missing values readback reports observed threshold and method without persistence or mean claims',()=>{const r=readback(fixture());assert.equal(r.max_nulls_percent,100);assert.equal(r.fields[0].method,'mean');assert.equal(r.package_persistence_verified,false);assert.equal(Object.hasOwn(r,'mean'),false);});
test('zero readback requires native enum 11 and omits constant value',()=>{
 const f=fixture(),field=f.phases[1].value.configuration.fields[0];field.method='zero';field.method_code=11;
 const r=readback(f);assert.equal(r.fields[0].method,'zero');assert.equal(Object.hasOwn(r.fields[0],'value'),false);
 for(const code of [1,2,3,4,5,6,7,8,12]){field.method_code=code;assert.throws(()=>readback(f),/enum differs/);}
});
test('v0.4.0 readback binds each mode to its native enum and ordered flag',()=>{
 for(const [method,code,type,kind,ordered] of [['median',4,'real','Непрерывный',false],['most_probable',5,'string','Дискретный',false],['delete',2,'real','Непрерывный',false],['previous',12,'real','Непрерывный',true],['random',7,'real','Непрерывный',false],['linear',8,'real','Непрерывный',true]]){
  const f=fixture(),c=f.phases[1].value.configuration,field=c.fields[0];Object.assign(field,{type,data_kind:kind,method,method_code:code});c.input_fields[0]={...c.input_fields[0],type,data_kind:kind};
  c.ordered=ordered;c.options.pedOrderedSample.value=ordered;f.phases[0].value.native_mapping.target_fields[0]={...f.phases[0].value.native_mapping.target_fields[0],type,data_kind:kind};
  const r=readback(f);assert.equal(r.fields[0].method,method);assert.equal(r.ordered,ordered);assert.equal(Object.hasOwn(r.fields[0],'value'),false);
  field.method_code=code===12?4:12;assert.throws(()=>readback(f),/enum differs/);field.method_code=code;
  c.ordered=!ordered;c.options.pedOrderedSample.value=!ordered;assert.throws(()=>readback(f),/ordered|incompatible/);
 }
});
test('missing values refuses mismatched owners, receipts, methods and incomplete processing coverage',()=>{
 for(const mutate of [f=>f.phases[1].value.configuration.node_context={verified:true,node_id:'foreign'},f=>f.phases[1].receipt_id='old:configure',f=>f.phases[1].value.configuration.fields[0].method_code=6,f=>f.phases[1].value.configuration.fields[0].method='linear',f=>f.phases[1].value.configuration.fields=[],f=>f.phases[1].value.configuration.max_nulls_percent=101,f=>f.phases[1].value.configuration.options.pedMaxNullsPercent.value=99,f=>f.phases[1].value.configuration.options.pedMaxNullsPercent.switch_pressed=true,f=>f.phases[2].value.settings_applied=false,f=>f.phases.push(f.phases[1])]){const f=fixture();mutate(f);assert.throws(()=>readback(f));}
});

test('published diagnostic job schema admits completed Missing Values readback and rejects malformed policies',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {nodeApiTools}=await import('../lib/node-api.mjs');
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApiTools.find(t=>t.name==='dock_node_status').outputSchema);
 for(const method of ['mean','zero','median','most_probable','previous','delete','random','linear'])for(const finish of ['done','execute']){
  const f=fixture();f.phases.at(-1).value.mode=finish;
  const code={mean:3,zero:11,median:4,most_probable:5,previous:12,delete:2,random:7,linear:8}[method],c0=f.phases[1].value.configuration,ordered=method==='previous'||method==='linear';
  Object.assign(c0.fields[0],{method,method_code:code,...(method==='most_probable'?{type:'string',data_kind:'Дискретный'}:{})});
  if(method==='most_probable')Object.assign(c0.input_fields[0],{type:'string',data_kind:'Дискретный'}),Object.assign(f.phases[0].value.native_mapping.target_fields[0],{type:'string',data_kind:'Дискретный'});
  c0.ordered=ordered;c0.options.pedOrderedSample.value=ordered;
  const output={operation_id:'op',status:'SUCCEEDED',effect_possible:true,phases:[],node:f.node,
   execution:{status:finish==='done'?'not_requested':'completed',execution_id:finish==='done'?null:'execution'},
   output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,cleanup_complete:true,warnings:[],
   configuration:{status:'applied',readback:readback(f)}};
  const job={operation_id:'op',attempt:1,state:'settled',cancel_requested:false,server_stop_requested:false,progress:null,error:null,
   outcome:{status:'SUCCEEDED',action_key:'node.apply',action_revision:'1.0.0',operation_id:'op',phase:'node_ready',effect_possible:true,cleanup_complete:true,output,error:null,trace:[]}};
  assert.equal(validate(job).valid,true,validate(job).errorMessage);
  for(const change of [r=>r.node={},r=>r.fields[0].method='cubic',r=>r.max_nulls_percent=101,r=>r.options.pedMaxNullsPercent.value=1.5,
   r=>r.options.pedUseQuality.switch_pressed=true,r=>r.fields[0].value='unexpected',r=>r.fields[0].used=false,r=>r.extra=true]){
   const bad=structuredClone(job);change(bad.outcome.output.configuration.readback);assert.equal(validate(bad).valid,false);
  }
 }
});

// Hunt run 05c, 27.12.2026: with autosync off a field that came to the source later has no column, and that is how the node is set.
test('Missing values readback names the source fields without a column when autosync is off',()=>{
 for(const autosync of [false,true]){
  const f=fixture(),m=f.phases.find(p=>p.phase==='output_mapping').value.native_mapping,left=m.target_fields.pop(),source=left.source??left.exclusion_source;m.autosync=autosync;
  if(autosync)assert.throws(()=>readback(f));
  else assert.deepEqual(readback(f).output_mapping.sources_without_column,[{name:source.name,label:source.label,type:source.type}]);
 }
});

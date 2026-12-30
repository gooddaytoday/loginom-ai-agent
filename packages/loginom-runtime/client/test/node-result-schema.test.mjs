import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {nodeApplyResultSchema,deliveryJobResultSchema} from '../lib/node-result-schema.mjs';
const provider=new AjvJsonSchemaValidator(),validate=provider.getValidator(nodeApplyResultSchema);
const result=()=>({operation_id:'op',status:'AMBIGUOUS',effect_possible:true,phases:[],node:null,
 execution:{status:'pending',execution_id:'process'},output:{status:'not_refreshed',evidence_ref:null,ports:[]},
 package_saved:false,cleanup_complete:false,warnings:[],pending_phase:'execute',error:{code:'UNKNOWN',message:'Await original receipt'}});
test('logistic results admit K-fold readback and native execution evidence additively',()=>{
 const r=result(),node={document_id:'d',workflow_id:'w',node_id:'n'};
 const c={kind:'log_regression',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node,receipt_ids:['i','c','s','m','f'],mode:'enter',input_fields:['X'],target_field:'Target',classes:[{index:0,label:'no'},{index:1,label:'yes'}],event:'yes',threshold:0.8,intercept:true,epsilon:1e-10,normalization:'none',train_percent:100,validation:'none',calibration:'train',training:{status:'trained',node,execution_id:'teach',source:[{node,output:0,input:0}]},package_persistence_verified:false};
 r.configuration={status:'applied',readback:c};assert.equal(validate(r).valid,true);
 c.validation={method:'kfold',folds:3,sampling:'sequential'};
 c.training.validation={status:'completed',source:'native_validation_summary',execution_id:'teach',read_id:'read',folds:3,samples_per_fold:32};
 assert.equal(validate(r).valid,true);
 c.training.validation.samples_per_fold=0;assert.equal(validate(r).valid,false);
 c.training.validation.samples_per_fold=32;c.validation.sampling='random';assert.equal(validate(r).valid,false);
});
test('binding result admits real and civil datetime thresholds and real NULL additively',()=>{
 const node={document_id:'d',workflow_id:'w',node_id:'n'};
 for(const [type,is_null] of [['integer',false],['string',false],['boolean',false],['real',false],['real',true],['datetime',false]]){
  const r=result();r.configuration={status:'applied',bindings:[{parameter:'/groups/0/0/value',mode:'variable',row_id:'row',
   variable:{kind:'control',input:0,id:1,name:'Threshold',type,is_null},source:{ref:node,type:'variables.user',output:4,variable_id:1},
   input_port_guid:'port',connected:true,verified:true}]};
  assert.equal(validate(r).valid,true,type+' '+is_null);
  if(type!=='real'){r.configuration.bindings[0].variable.is_null=true;assert.equal(validate(r).valid,false);}
 }
});
test('uniform readback publishes observed group sizes and native test priority',()=>{
 const r=result();r.configuration={status:'applied',readback:{kind:'data_partition',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:{document_id:'d',workflow_id:'w',node_id:'n'},receipt_ids:['i','c','s','m','f'],mode:'uniform',counts:[6,4],groups:[],seed:42,group_size_rows:[1,1],strata_fields:[],bias_field:null,bias_factors:[],test_priority:true,test_priority_position:'beginning',output_mappings:[],package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const change of [v=>v.mode='unsupported',v=>delete v.group_size_rows,v=>v.test_priority='true',v=>v.test_priority_position='middle']){
  const invalid=structuredClone(r);change(invalid.configuration.readback);assert.equal(validate(invalid).valid,false);
 }
});
test('Grouping readback admits concat settings while retaining legacy measures',()=>{
 const r=result(),node={document_id:'d',workflow_id:'w',node_id:'n'};
 const field={index:0,name:'Region',label:'Region',type:'string',data_kind:'Дискретный',source_name:'Region'};
 const readback={kind:'grouping',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node,
  receipt_ids:['i','c','s','m','f'],mode:'aggregate',group_by:[{name:'Region',label:'Region',type:'string',order:0}],
  measures:[{name:'Amount',label:'Amount',type:'integer',order:0,functions:8192,concat:{separator:'|',wrapper:'',unique:true,sort:true,direction:1}}],
  options:{pedDimCache:{value:true,switch_pressed:false},pedSortResult:{value:false,switch_pressed:false}},
  input_mapping:{port:0,autosync:true,fields:[field]},output_mapping:{port:0,autosync:true,fields:[{...field,excluded:false}]},package_persistence_verified:false};
 r.configuration={status:'applied',readback};assert.equal(validate(r).valid,true);
 readback.measures[0].concat.unique=1;assert.equal(validate(r).valid,false);
 delete readback.measures[0].concat;readback.measures[0].functions=1024;assert.equal(validate(r).valid,true);
});
test('REST readback admits optional observed response Content-Type without changing legacy results',()=>{
 const r=result(),node={document_id:'d',workflow_id:'w',node_id:'n'};
 const connection={name:'Status',base_url:'https://httpbin.org/status/200',method:'GET',url_mode:'query',authentication:'none',verify_server_certificate:true,query_parameters:['RequestId'],reference_node_id:'connection'};
 r.configuration={status:'applied',readback:{kind:'rest_request',scope:'observed_before_verified_finish',node,values_are:'observed_ui_values',method:'GET',connection,
  query_parameters:[{name:'RequestId',field:'RequestId'}],receipt_ids:['op:configure','op:node_finish'],package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const response_content_type of ['application/json','text/html','text/plain','*/*']){
  connection.response_content_type=response_content_type;assert.equal(validate(r).valid,true);
 }
 for(const response_content_type of [null,true,'application/xml','text/*']){
  connection.response_content_type=response_content_type;assert.equal(validate(r).valid,false);
 }
 delete connection.response_content_type;
 for(const method of ['POST','PUT','PATCH','DELETE']){
  r.configuration.readback.method=method;connection.method=method;
  if(method!=='DELETE'){
   connection.request_content_type='application/json';r.configuration.readback.body_field='Body';
  }else{delete connection.request_content_type;delete r.configuration.readback.body_field;}
  assert.equal(validate(r).valid,true,method);
 }
});
test('C4 result retains variable identity separately from a literal header value',()=>{
 const r=result();
 r.configuration={status:'applied',readback:{kind:'rest_request',scope:'observed_before_verified_finish',
  node:{document_id:'d',workflow_id:'w',node_id:'n'},values_are:'observed_ui_values',method:'POST',body_field:'Body',connection:null,
  query_parameters:[],headers:[{name:'X-Lab-Cycle',value:{variable:'Cycle'}},{name:'X-Literal',value:'fixed'}],
  receipt_ids:['op:configure','op:node_finish'],package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 r.configuration.readback.notes=['The saved connection «Echo» was changed in place.'];assert.equal(validate(r).valid,true,'what the agent still has to tell or delete');
 r.configuration.readback.headers[0].value={variable:'Cycle',value:'first'};
 assert.equal(validate(r).valid,false);
});
test('result schema preserves uncertainty and forbids claiming node-level package persistence',()=>{
 assert.equal(validate(result()).valid,true);
 for(const patch of [{package_saved:true},{persisted_package_verified:true},{pending_phase:'retry'},
  {execution:{status:'cancelled'}},{cleanup_complete:'yes'}])assert.equal(validate({...result(),...patch}).valid,false);
});
test('explicit workflow activation survives public result validation',()=>{
 const r=result();r.pending_phase='workflow';r.phases=[{phase:'workflow',receipt_id:'op:workflow',status:'verified',effect_possible:true}];
 assert.equal(validate(r).valid,true);
});
test('JavaScript Done readback keeps internal execution unknown and output unrefreshed',()=>{
 const r=result();r.status='SUCCEEDED';r.node={document_id:'d',workflow_id:'w',node_id:'n'};
 r.execution={status:'not_requested',execution_id:null};r.output={status:'not_refreshed',evidence_ref:null,ports:[]};
 r.configuration={status:'applied',readback:{kind:'javascript',scope:'observed_after_verified_finish',node:r.node,
  receipt_ids:['source','target','input_mapping','open','configure','output_mapping','finish'],
  values_are:'independent_owned_source_readback',schema_mode:'code',
  source:{sha256:'a'.repeat(64),utf8_bytes:420,lf_lines:9},settings_preserved:true,wizard_commit_verified:true,
  execution_effects:{explicit_execute_requested:false,internal_execution_started:null},package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const change of [v=>v.execution_effects.internal_execution_started=false,
  v=>v.execution_effects.explicit_execute_requested=true,v=>v.package_persistence_verified=true,
  v=>v.source.sha256='bad',v=>v.source.raw_text='hidden']){
  const bad=structuredClone(r);change(bad.configuration.readback);assert.equal(validate(bad).valid,false);
 }
});
test('table output requires typed values, precision and bounded samples',()=>{
 const r=result();r.output={status:'complete',evidence_ref:'read',ports:[{port:0,port_guid:'p',fresh:true,execution_id:'e',
  schema:[{index:0,name:'Id',label:'Id',type:'integer'}],row_count:1,
  sample:[[{type:'integer',is_null:false,value:'9007199254740993',precision:'exact_integer',representation:'decimal_integer'}]],
  sample_rows:1,sample_complete:true,precision:{numbers_verified:true,limitations:[],strings:'UI text'}}]};
 assert.equal(validate(r).valid,true);
 const bad=structuredClone(r);delete bad.output.ports[0].sample[0][0].precision;assert.equal(validate(bad).valid,false);
 const hundred=structuredClone(r);hundred.output.ports[0].sample=Array(100).fill(r.output.ports[0].sample[0]);hundred.output.ports[0].sample_rows=100;hundred.output.ports[0].row_count=100;assert.equal(validate(hundred).valid,true);
 const long=structuredClone(r);long.output.ports[0].sample=Array(101).fill(r.output.ports[0].sample[0]);assert.equal(validate(long).valid,false);
});
test('delivery result distinguishes unresolved transfer from a worker or successful node',()=>{
 const check=provider.getValidator(deliveryJobResultSchema),r={operation_id:'delivery',state:'settled',phase:'verify',upload_operation_id:'delivery:upload',
  outcome:{status:'AMBIGUOUS',effect_possible:true},error:{code:'ARTIFACT_DELIVERY_INCOMPLETE',message:'Inspect original upload'}};
 assert.equal(check(r).valid,true);assert.equal(check({...r,state:'completed'}).valid,false);assert.equal(check(result()).valid,false);
});
test('calculator readback has its own public shape and cannot masquerade as text import or persistence',()=>{
 const r=result();r.configuration={status:'applied',readback:{kind:'calculator',input_mapping:{port:0,autosync:false,fields:[]},scope:'observed_before_verified_finish',node:{document_id:'d',workflow_id:'w',node_id:'n'},
 receipt_ids:['op:input_mapping','op:configure','op:node_finish','op:output_mapping','op:finish'],values_are:'observed_ui_values',mode:'expression',
 expressions:[{index:0,name:'R',label:'R',type:'real',formula:'A * 2',replace:false,intermediate:false,cached:false,description:''}],
 input_fields:[{name:'A',label:'A',type:'real'}],syntax_validation:'accepted_by_loginom_next',output_mapping:{port:0,autosync:true,fields:[{index:0,name:'R',label:'R',type:'real',data_kind:'Непрерывный',source_name:'R',excluded:false}]},package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const change of [v=>v.kind='text_import',v=>v.mode='javascript',v=>v.package_persistence_verified=true,v=>v.receipt_ids.pop(),v=>delete v.expressions[0].formula,v=>v.syntax='python']){
  const invalid=structuredClone(r);change(invalid.configuration.readback);assert.equal(validate(invalid).valid,false);
 }
 for(const syntax of ['expression','javascript']){const ok=structuredClone(r);ok.configuration.readback.syntax=syntax;assert.equal(validate(ok).valid,true,syntax);}
});

test('reform readback has a registered shape with input identities and preservation evidence',()=>{
 const r=result(),field={index:0,field_id:'0',name:'Amount',label:'Same',type:'real',data_kind:'Непрерывный',usage_type:7,caching_method:0,excluded:false,
  input_field:{index:0,field_id:'0',name:'Raw',label:'Same',type:'string',source_name:'Raw',source_field_id:'0'}};
 r.configuration={status:'applied',readback:{kind:'field_parameters',scope:'observed_before_verified_finish',node:{document_id:'d',workflow_id:'w',node_id:'n'},
 receipt_ids:['op:input_mapping','op:configure','op:node_finish','op:output_mapping','op:finish'],values_are:'observed_ui_values',fields:[field],
 caching:{value:0,display:'Отключено',variable:false},preservation:{unrequested_fields:true,unrequested_properties:true,caching:true},
 input_mapping:{port:0,autosync:true,fields:[{index:0,field_id:'0',name:'Raw',label:'Same',type:'string',data_kind:'Дискретный',source_name:'Raw'}]},
 output_mapping:{port:0,autosync:true,fields:[{index:0,name:'Amount',label:'Same',type:'real',data_kind:'Непрерывный',excluded:false,source_name:'Amount'}]},package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const change of [v=>v.kind='calculator',v=>delete v.fields[0].input_field,v=>v.fields[0].usage_type=1,v=>v.caching.value=4,
  v=>v.receipt_ids.pop(),v=>v.package_persistence_verified=true,v=>delete v.preservation]){
  const bad=structuredClone(r);change(bad.configuration.readback);assert.equal(validate(bad).valid,false);
 }
});
test('replacement public readback admits typed Null and exact Int64 without claiming package persistence',()=>{
 const r=result(),field={index:0,name:'Code',label:'Code',type:'integer',data_kind:'Дискретный',source_name:'Code'};
 r.configuration={status:'applied',readback:{kind:'replacement',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:{document_id:'d',workflow_id:'w',node_id:'n'},receipt_ids:['i','c','s','m','f'],mode:'exact',output_mode:'add',rules:[{field:{kind:'input_field',name:'Code'},type:'integer',precision:0,pairs:[{from:{type:'integer',value:null},to:{type:'integer',value:'9223372036854775807'}}],other:{mode:'keep'}}],input_mapping:{port:0,autosync:true,fields:[field]},output_mapping:{port:0,autosync:true,fields:[{...field,excluded:false}]},package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const precision of [0.07,0.25,0.29,1]){const nearest=structuredClone(r);nearest.configuration.readback.rules[0].precision=precision;assert.equal(validate(nearest).valid,true);}
 for(const patch of [{output_mode:'external'},{package_persistence_verified:true},{mode:'regex'}]){const bad=structuredClone(r);Object.assign(bad.configuration.readback,patch);assert.equal(validate(bad).valid,false);}
 for(const [result_type,value] of [['integer','12'],['real',1.25],['datetime','2026-11-01T00:00:00'],['boolean',false],['boolean',true],['boolean',null]]){
  const converted=structuredClone(r),rule=converted.configuration.readback.rules[0];
  delete rule.precision;Object.assign(rule,{type:'string',result_type,case_sensitive:true,pairs:[{from:{type:'string',value:'12'},to:{type:result_type,value}}],other:{mode:'null'}});
  converted.configuration.readback.input_mapping.fields[0].type='string';
  converted.configuration.readback.output_mapping.fields[0].type=result_type;
  assert.equal(validate(converted).valid,true,result_type);
  rule.result_type='variant';assert.equal(validate(converted).valid,false);
 }
 const kept=structuredClone(r),keptRule=kept.configuration.readback.rules[0];
 delete keptRule.precision;Object.assign(keptRule,{type:'string',result_type:'boolean',case_sensitive:true,pairs:[{from:{type:'string',value:'yes'},to:{type:'boolean',value:true}}],other:{mode:'keep'}});
 kept.configuration.readback.input_mapping.fields[0].type='string';kept.configuration.readback.output_mapping.fields[0].type='variant';
 assert.equal(validate(kept).valid,true,'Boolean keep readback');
});

test('regex readback admits only string constants, ordered patterns and keep/null policy',()=>{
 const r=result(),field={index:0,name:'Code',label:'Code',type:'string',data_kind:'Дискретный',source_name:'Code'};
 r.configuration={status:'applied',readback:{kind:'replacement',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:{document_id:'d',workflow_id:'w',node_id:'n'},receipt_ids:['i','c','s','m','f'],mode:'regex',output_mode:'add',rules:[{field:{kind:'input_field',name:'Code'},type:'string',pairs:[{from:{type:'string',value:'(?i)AB-([0-9]{2})'},to:{type:'string',value:'SKU-$1'}}],other:{mode:'keep'}}],input_mapping:{port:0,autosync:true,fields:[field]},output_mapping:{port:0,autosync:true,fields:[{...field,excluded:false}]},package_persistence_verified:false}};
 const mixed=structuredClone(r);mixed.configuration.readback.mode='mixed';const mr=mixed.configuration.readback.rules[0];mr.regex_pairs=structuredClone(mr.pairs);mr.pairs=[{from:{type:'string',value:'AB-12'},to:{type:'string',value:'EXACT-FIRST'}}];mr.case_sensitive=true;assert.equal(validate(mixed).valid,true);
 assert.equal(validate(r).valid,true);
 for(const change of [v=>v.rules[0].case_sensitive=true,v=>v.rules[0].pairs[0].to.value=null,v=>v.rules[0].pairs=[],v=>v.rules[0].type='integer',v=>v.rules[0].other.mode='value']){const bad=structuredClone(r);change(bad.configuration.readback);assert.equal(validate(bad).valid,false);}
});

test('date/time readback crosses the public schema with complete matrices and source mappings',()=>{
 const r=result(),mapping={port:0,autosync:true,fields:[{index:0,name:'A',label:'Дата',type:'datetime',data_kind:'Дискретный',source_name:'A'}]};
 const rows=[...Array.from({length:19},(_,func)=>({func,iso:false})),...[0,1,2,4,5,6,7,8,10,18].map(func=>({func,iso:true}))];
 r.configuration={status:'applied',readback:{kind:'date_time',scope:'observed_before_verified_finish',node:{document_id:'d',workflow_id:'w',node_id:'n'},
 receipt_ids:['op:input_mapping','op:configure','op:node_finish','op:output_mapping','op:finish'],values_are:'observed_ui_values',mode:'calendar',
 fields:[{name:'A',matrix:rows.map((row,index)=>({...row,index,record_id:String(index),first:false,last:false,number:row.func===4&&!row.iso,string:false,string_format:''}))}],
 input_mapping:mapping,output_mapping:{...mapping,fields:mapping.fields.map(f=>({...f,excluded:false}))},package_persistence_verified:false}};
 assert.equal(validate(r).valid,true);
 for(const change of [v=>v.kind='calculator',v=>v.mode='iso',v=>v.fields[0].matrix.pop(),v=>delete v.fields[0].matrix[0].record_id,
  v=>v.fields[0].matrix[0].func=19,v=>v.receipt_ids.pop(),v=>v.package_persistence_verified=true,v=>delete v.output_mapping.fields[0].source_name]){
  const bad=structuredClone(r);change(bad.configuration.readback);assert.equal(validate(bad).valid,false);
 }
});

test('ordinary port source needs no Table fields and retains the 100-row bound',()=>{
 const r=result();r.output={status:'complete',evidence_ref:'read',ports:[{port:0,port_guid:'p',fresh:true,execution_id:'e',
  freshness_basis:'completed_execution_port_source',schema:[{index:0,name:'Text',label:'Text',type:'string'}],row_count:1,
  sample:[[{type:'string',is_null:false,value:'full text',precision:'source_text',representation:'data_source_string'}]],
  sample_rows:1,sample_complete:true,precision:{numbers_verified:true,limitations:[],strings:'data source text'}}]};
 assert.equal(validate(r).valid,true);
 r.output.ports[0].sample=Array.from({length:101},()=>r.output.ports[0].sample[0]);
 r.output.ports[0].sample_rows=101;r.output.ports[0].row_count=101;assert.equal(validate(r).valid,false);
});

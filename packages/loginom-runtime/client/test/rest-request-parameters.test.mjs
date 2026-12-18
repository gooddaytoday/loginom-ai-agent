import test from 'node:test';
import assert from 'node:assert/strict';
import {validateRestRequestParameters,restRequestParametersSchema} from '../lib/rest-request-parameters.mjs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {restRequestReadback} from '../lib/rest-request-node.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
const request={target:{kind:'new'},inputs:[{input:0}],read:{ports:[0,1]},mappings:[],finish:'execute'};
const parameters=()=>({connection:{name:'Echo',base_url:'https://httpbin.org/anything'},query_parameters:[{name:'RequestId',field:'RequestId'},{name:'Key',field:'Key'}]});
test('C10 validates the optional error descriptions flag and attests its observed value',()=>{
 const validate=new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema);
 const node={document_id:'d',workflow_id:'w',node_id:'n'};
 const readbackValidator=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema.properties.configuration.properties.readback);
 for(const produce_error_descriptions of [false,true]){
  const p={...parameters(),produce_error_descriptions};
  assert.equal(validate(p).valid,true);
  assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
  const phases=[{phase:'configure',status:'verified',receipt_id:'c10:configure',value:{configuration:{verified:true,node_context:node,query_parameters:[],produce_error_descriptions}}},
   {phase:'node_finish',status:'verified',receipt_id:'c10:node_finish',value:{settings_applied:true,mode:'done',node_context:node}}];
  const readback=restRequestReadback({node,phases,operation_id:'c10'});
  assert.equal(readback.produce_error_descriptions,produce_error_descriptions);
  assert.equal(readbackValidator(readback).valid,true);
 }
 for(const produce_error_descriptions of [null,0,1,'false',{},[]]){
  const p={...parameters(),produce_error_descriptions};
  assert.equal(validate(p).valid,false);
  assert.throws(()=>validateRestRequestParameters(p,'request',request),/produce_error_descriptions/);
 }
});
test('C8 validates simulation paths and disabling before mutation',()=>{
 const validate=new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema);
 for(const simulation of [{enabled:true,file_path:'/own/response.json'},{enabled:false}]){
  const p={connection:{name:'Offline'},query_parameters:[],simulation};
  assert.equal(validate(p).valid,true);
  assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',{...request,inputs:[]}));
 }
 for(const simulation of [{},{enabled:'true'},{enabled:true},{enabled:true,file_path:'relative.json'},
  {enabled:true,file_path:'/own/../other.json'},{enabled:true,file_path:'/own/a\n.json'},
  {enabled:true,file_path:'/own/a.json',extra:true}])
  assert.throws(()=>validateRestRequestParameters({connection:{name:'Offline'},query_parameters:[],simulation},'request',{...request,inputs:[]}),/simulation/);
});
test('C8 readback retains the observed simulation on the same committed node',()=>{
 const node={document_id:'d',workflow_id:'w',node_id:'n'},simulation={enabled:true,file_path:'/own/response.json'};
 const phases=[{phase:'configure',status:'verified',receipt_id:'c8:configure',value:{configuration:{verified:true,node_context:node,query_parameters:[],simulation}}},
  {phase:'node_finish',status:'verified',receipt_id:'c8:node_finish',value:{settings_applied:true,mode:'done',node_context:node}}];
 assert.deepEqual(restRequestReadback({node,phases,operation_id:'c8'}).simulation,simulation);
});
test('C4 accepts a header bound to a string variable through native variables input 0',()=>{
 const p={...parameters(),headers:[{name:'X-Lab-Cycle',value:{variable:'Cycle'}}]};
 const r={...request,variable_inputs:[{kind:'variables',input:0}]};
 assert.equal(new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema)(p).valid,true);
 assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',r));
 for(const value of [{variable:''},{variable:'Cycle',value:'first'},{variable:12}])
  assert.throws(()=>validateRestRequestParameters({...p,headers:[{name:'X-Test',value}]},'request',r));
 assert.throws(()=>validateRestRequestParameters(p,'request',request),/variable input/);
 assert.throws(()=>validateRestRequestParameters(p,'request',{...r,variable_inputs:[{kind:'control',input:0}]}),/variable input/);
 assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',{...request,target:{kind:'existing'}}));
});
for(const method of ['POST','PUT','PATCH','DELETE'])test('C1 validates '+method+' and its body before mutation',()=>{
 const p={...parameters(),connection:{...parameters().connection,method,...(method==='DELETE'?{}:{request_content_type:'application/json'})},...(method==='DELETE'?{}:{body_field:'Body'})};
 const validate=new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema);
 assert.equal(validate(p).valid,true);
 assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
 assert.throws(()=>validateRestRequestParameters(p,'request',{...request,inputs:[]}),/table input/);
 for(const body_field of [null,'',42])assert.throws(()=>validateRestRequestParameters({...p,body_field},'request',request));
 if(method!=='DELETE'){
  const missing=structuredClone(p);delete missing.body_field;
  assert.throws(()=>validateRestRequestParameters(missing,'request',request),/body_field/);
  assert.throws(()=>validateRestRequestParameters({...p,body_field:'Key'},'request',request),/body.*query|query.*body/);
 }
 if(method==='DELETE')assert.throws(()=>validateRestRequestParameters({...p,body_field:'Body'},'request',request),/body/);
});
test('plain GET accepts an empty query list and no table input through schema and runtime validation',()=>{
 const p={connection:{name:'Plain',base_url:'https://httpbin.org/status/200',response_content_type:'text/html'},query_parameters:[]};
 const validate=new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema);
 assert.equal(validate(p).valid,true);
 for(const inputs of [[],request.inputs])assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',{...request,inputs}));
 for(const finish of ['done','close'])assert.throws(()=>validateRestRequestParameters(p,'request',{...request,inputs:[],finish}),/finish=execute/);
 for(const query_parameters of [undefined,null,{},Array(33).fill({name:'a',field:'a'})])
  assert.throws(()=>validateRestRequestParameters({...p,query_parameters},'request',{...request,inputs:[]}));
 assert.throws(()=>validateRestRequestParameters(parameters(),'request',{...request,inputs:[]}),/one table input/);
});
test('REST response Content-Type is an explicit optional connection setting',()=>{
 for(const response_content_type of ['application/json','text/html','text/plain','*/*','application/xml','text/html; charset=utf-8']){
  const p=parameters();p.connection.response_content_type=response_content_type;
  assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
  delete p.connection.base_url;
  assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
 }
 for(const response_content_type of [null,true,1,'','text/*','*/json']){
  const p=parameters();p.connection.response_content_type=response_content_type;
  assert.throws(()=>validateRestRequestParameters(p,'request',request),/response_content_type/);
 }
});
test('REST stage 1 accepts a new GET/query connection and preserves existing settings',()=>{
 assert.doesNotThrow(()=>validateRestRequestParameters(parameters(),'request',request));
 assert.doesNotThrow(()=>validateRestRequestParameters({},'request',{...request,target:{kind:'existing'},inputs:[]}));
 const reused=parameters();delete reused.connection.base_url;
 assert.doesNotThrow(()=>validateRestRequestParameters(reused,'request',request));
 for(const finish of ['done','close']){
  assert.throws(()=>validateRestRequestParameters(parameters(),'request',{...request,finish}),/finish=execute/);
  assert.doesNotThrow(()=>validateRestRequestParameters({},'request',{...request,target:{kind:'existing'},inputs:[],finish}));
 }
});
test('REST readback requires the same node and a verified Done receipt',()=>{
 const node={document_id:'d',workflow_id:'w',node_id:'n'},operation_id='rest1';
 const phases=[
  {phase:'configure',status:'verified',receipt_id:'rest1:configure',value:{configuration:{verified:true,node_context:node,query_parameters:parameters().query_parameters}}},
  {phase:'node_finish',status:'verified',receipt_id:'rest1:node_finish',value:{settings_applied:true,mode:'done',node_context:node}},
 ];
 const result=restRequestReadback({node,phases,operation_id});
 assert.equal(result.package_persistence_verified,false);
 assert.deepEqual(result.query_parameters,parameters().query_parameters);
 for(const alter of [p=>{p[0].value.configuration.node_context={...node,node_id:'other'};},p=>{p[1].value.mode='close';},p=>{p[1].receipt_id='other:node_finish';}]){
  const changed=structuredClone(phases);alter(changed);assert.throws(()=>restRequestReadback({node,phases:changed,operation_id}));
 }
});
test('REST refuses credentials, unsupported settings and invalid bindings before graph mutation',()=>{
 for(const url of ['file:///tmp/request','https://user:secret@example.org/','https://example.org/?token=secret','https://example.org/#fragment','not a URL']){
  const p=parameters();p.connection.base_url=url;assert.throws(()=>validateRestRequestParameters(p,'request',request),/base_url/);
 }
 for(const patch of [{method:'POST'},{authentication:'Basic'},{verify_certificate:false},{body:'data'}])
  assert.throws(()=>validateRestRequestParameters({...parameters(),...patch},'request',request),/stage 1/);
 const duplicate=parameters();duplicate.query_parameters.push({name:'Key',field:'Other'});
 assert.throws(()=>validateRestRequestParameters(duplicate,'request',request),/unique/);
 assert.throws(()=>validateRestRequestParameters(parameters(),'request',{...request,inputs:[{input:2}]}),/input 0/);
 assert.throws(()=>validateRestRequestParameters({},'request',request),/requires/);
});
test('C2 literal headers replace explicitly, preserve on omission and validate before mutation',()=>{
 const validate=new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema);
 for(const headers of [[],[{name:'X-Lab-Cycle',value:'first'}],[{name:'X-Empty',value:''}]]){
  const p={...parameters(),headers};
  assert.equal(validate(p).valid,true);
  assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
 }
 for(const headers of [null,{},Array(33).fill({name:'X-Test',value:'a'}),
  [{name:'Bad Name',value:'x'}],[{name:'X-Test',value:'a\r\nb'}],
  [{name:'X-Test',value:{variable:'Cycle'}}],[{name:'Authorization',value:'secret'}],
  [{name:'X-Test',value:'a'},{name:'x-test',value:'b'}],
  [{name:'X-Test',value:'a',extra:true}]]){
  assert.throws(()=>validateRestRequestParameters({...parameters(),headers},'request',request),/header/i);
 }
});
for(const name of ['X-Api-Key','api-key','X-Auth-Token','x-access-token','X-CSRF-Token','Token','X-Secret','X-Password','X-Auth','Service-ApiKey-Id','AUTHORIZATION','Cookie','proxy-authorization','Set-Cookie'])
test('C2 refuses credential header before mutation: '+name,()=>{
 assert.throws(()=>validateRestRequestParameters({...parameters(),headers:[{name,value:'private'}]},'request',request),/credential headers/);
});
test('C2 refuses credential literals under otherwise permitted names',()=>{
 for(const value of ['Bearer fixture~label','prefix Basic dGVzdC1sYWJlbA==']){
  const headers=[{name:'X-Custom',value}];
  assert.throws(()=>validateRestRequestParameters({...parameters(),headers},'request',request),/credential header values/);
 }
});
for(const name of ['Content-Type','content-length','HOST'])test('C2 refuses native transport header before mutation: '+name,()=>{
 assert.throws(()=>validateRestRequestParameters({...parameters(),headers:[{name,value:'override'}]},'request',request),/transport headers/);
});
test('C2 accepts harmless header names containing partial credential words',()=>{
 for(const name of ['X-Lab-Cycle','X-Author','X-Tokenizer','X-Secretariat'])assert.doesNotThrow(()=>validateRestRequestParameters({...parameters(),headers:[{name,value:'public'}]},'request',request));
});

for(const method of ['POST','PUT','PATCH'])test('C5 validates raw XML bodies for '+method,()=>{
 const p={connection:{name:'XML',method,request_content_type:'application/xml'},query_parameters:[],body_field:'Body'};
 assert.equal(new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema)(p).valid,true);
 assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
 for(const request_content_type of ['text/xml','application/xml; charset=UTF-8'])
  assert.doesNotThrow(()=>validateRestRequestParameters({...p,connection:{...p.connection,request_content_type}},'request',request));
 for(const request_content_type of ['*/*','text/*','application/xml;\ncharset=UTF-8'])
  assert.throws(()=>validateRestRequestParameters({...p,connection:{...p.connection,request_content_type}},'request',request),/request_content_type/);
});
test('C5 public readback accepts observed MIME values with simulation and variable headers',()=>{
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema.properties.configuration.properties.readback);
 const legacy={url_mode:'query',authentication:'none',verify_server_certificate:true,request_content_type:'application/xml'};
 const reused={verify_server_certificate:false,request_content_type:'application/vnd.lab+json',response_content_type:'application/xml'};
 const cases=['application/json','text/html','text/plain','*/*'].map(response_content_type=>({...legacy,response_content_type}));
 for(const [authentication,timeout_ms] of ['none','user_password','basic','oauth','client_cert_files'].map((mode,i)=>[mode,i===4?2147483647:i])){
  for(const url_mode of ['segments','replace'])cases.push({...reused,authentication,timeout_ms,url_mode});
 }
 for(const settings of cases){
  const node={document_id:'d',workflow_id:'w',node_id:'n'};
  const connection={name:'XML',base_url:'https://example.invalid/anything',method:'POST',
   query_parameters:['id'],reference_node_id:'ref',...settings};
  const phases=[{phase:'configure',status:'verified',receipt_id:'c5:configure',value:{configuration:{verified:true,node_context:node,method:'POST',body_field:'Body',query_parameters:[{name:'id',field:'ItemID'}],connection,produce_error_descriptions:true,simulation:{enabled:false,file_path:''},headers:[{name:'X-Cycle',value:{variable:'Cycle'}}]}}},
   {phase:'node_finish',status:'verified',receipt_id:'c5:node_finish',value:{settings_applied:true,mode:'done',node_context:node}}];
  const readback=restRequestReadback({node,phases,operation_id:'c5'});
  assert.deepEqual(readback.connection,connection);
  assert.equal(validate(readback).valid,true,`readback for ${settings.url_mode}/${settings.authentication}`);
  for(const invalid of [{authentication:'client_cert_store'},{verify_server_certificate:0},
   {timeout_ms:-1},{timeout_ms:1.5},{timeout_ms:2147483648},{request_content_type:'*/*'},
   {response_content_type:'application/xml;\ncharset=UTF-8'},{password:'example'}]){
   assert.equal(validate({...readback,connection:{...connection,...invalid}}).valid,false);
  }
 }
});

test('REST reuses the saved method with a body, custom MIME types and timeout',()=>{
 const validate=new AjvJsonSchemaValidator().getValidator(restRequestParametersSchema);
 const p={connection:{name:'Echo',request_content_type:'application/vnd.lab+json',response_content_type:'application/xml',timeout_ms:2147483647},query_parameters:[],body_field:'Body'};
 assert.equal(validate(p).valid,true);
 assert.doesNotThrow(()=>validateRestRequestParameters(p,'request',request));
 assert.doesNotThrow(()=>validateRestRequestParameters({...p,connection:{name:'Echo'}},'request',request));
 assert.throws(()=>validateRestRequestParameters(p,'request',{...request,inputs:[]}),/table input/);
 for(const method of ['GET','DELETE'])
  assert.throws(()=>validateRestRequestParameters({...p,connection:{...p.connection,method}},'request',request),/request_content_type/);
 for(const patch of [{request_content_type:'*/*'},{response_content_type:'application/json;\u0001x'},
  {timeout_ms:-1},{timeout_ms:1.5},{timeout_ms:2147483648},{auth:{mode:'basic'}}]){
  const rejected={...p,connection:{...p.connection,...patch}};
  assert.equal(validate(rejected).valid,false);
  assert.throws(()=>validateRestRequestParameters(rejected,'request',request));
 }
});

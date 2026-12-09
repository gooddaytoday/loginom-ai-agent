import test from 'node:test';
import assert from 'node:assert/strict';
import {describeNodeTypes,NODE_TYPES} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {dispatchNodeApi,nodeApiTools,validateNodeApplyEnvelope} from '../lib/node-api.mjs';

const type='integration.soap_request';
const ref={document_id:'document',workflow_id:'flow',node_id:'soap'};
const call=()=>({operation_id:'soap-test',contract_revision:'1.0.0',document_id:'document',
 workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Сценарий'}]},
 target:{kind:'new',type},inputs:[],mode:'operation',mappings:[],finish:'execute',
 parameters:{soap:{connection:{name:'Example',wsdl_url:'https://example.com/service?wsdl'},
  operation:{service:'Example',port:'ExampleSoap',binding:'ExampleSoap',name:'List'},request:{kind:'no_input'},
  input_mapping:[],output_fields:['Response>Item>Name'],fault_fields:['Fault>faultstring']}},
 read:{ports:[0,1,2],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:1000,execute_ms:1000,total_ms:2000}});
const admit=request=>validateNodeApplyRequest(request,createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyHandlers);

test('admits a native SOAP operation without a table and all three outputs',()=>{
 assert.equal(NODE_TYPES[type]?.tabular_outputs,3);
 assert.equal(NODE_TYPES[type]?.palette_group,'Интеграция');
 assert.doesNotThrow(()=>admit(call()));
});

test('dock_node_apply dispatches explicit SOAP ports 0, 1 and 2',async()=>{
 const request=call(),requests=[];
 const runtime={tools:nodeApiTools,startNodeApply(args){requests.push(args);return {state:'running'};}};
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const toolSchema=nodeApiTools.find(tool=>tool.name==='dock_node_apply').inputSchema;
 const validate=new AjvJsonSchemaValidator().getValidator(toolSchema);
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 assert.deepEqual(requests,[request]);
 assert.equal(validate(request).valid,true);
 const rest={...request,target:{...request.target,type:'integration.rest_request'}};
 assert.throws(()=>validateNodeApplyEnvelope(rest),/Invalid parameters.read.ports/);
 assert.equal(validate(rest).valid,false);
});

test('admits grouped and per-row requests only with a data input and consistent ID setting',()=>{
 const r=call();
 r.inputs=[{source:{...ref,node_id:'input'},input:0,output:0}];
 r.parameters.soap.input_mapping=[{path:'Request>Item>Value',field:'Value'}];
 r.parameters.soap.request={kind:'group_by_id',group_field:'ID'};
 assert.doesNotThrow(()=>admit(r));
 assert.throws(()=>admit({...r,inputs:[]}),/table input/);
 r.parameters.soap.request.kind='per_row';
 assert.throws(()=>admit(r),/group_field/);
 delete r.parameters.soap.request.group_field;
 assert.doesNotThrow(()=>admit(r));
});

test('describes a String or Integer group column and accepts its technical name',()=>{
 const {nodeApplyHandlers}=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const [card]=describeNodeTypes([type],{},new Map(),nodeApplyHandlers,'7.4.2');
 const field=card.parameter_schema.properties.soap.properties.request.properties.group_field;
 assert.equal(field.type,'string');
 assert.match(field.description,/String or Integer/);
 const request=call();
 request.inputs=[{source:{...ref,node_id:'input'},input:0,output:0}];
 request.parameters.soap.request={kind:'group_by_id',group_field:'OrderId'};
 assert.doesNotThrow(()=>admit(request));
});

test('rejects later-stage configuration before a driver is invoked',()=>{
 for(const [group,key,value] of [['soap','simulation',true],['soap','timeout_ms',1000],['soap','parse_response',true],
  ['soap','save_requests',true],['connection','backup_wsdl_url','https://example.org'],['connection','credentials',{}],
  ['operation','soap_version','1.2'],['request','xslt','sheet.xslt']]){
  const r=call(),soap=r.parameters.soap;
  (group==='soap'?soap:soap[group])[key]=value;
  assert.throws(()=>admit(r),new RegExp(key+'.*stage 1','i'));
 }
 const r=call();
 r.parameters.soap.operation.binding='ExampleSoap12';
 assert.throws(()=>admit(r),/SOAP 1\.2/);
});

const advancedSettings=()=>({
 response:{default_time_zone:{mode:'named',zone_id:'Europe/Moscow'},repeat_parent_values:false,
  xsd_validation:'strict',composite_names:false,composite_labels:true,label_separator:'hyphen'},
 diagnostics:{produce_error_descriptions:false,produce_raw_output:true,overall_timeout:{mode:'seconds',seconds:10},
  simulation:{mode:'file',file_path:'/shared/example.xml'},
  request_dump:{mode:'directory',directory_path:'/shared/example-requests'}},
});

test('admits SOAP response parsing and diagnostics settings through node apply',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {soapRequestParametersSchema}=await import('../lib/soap-request-parameters.mjs');
 const validate=new AjvJsonSchemaValidator().getValidator(soapRequestParametersSchema);
 const r=call();
 Object.assign(r.parameters.soap,advancedSettings());
 assert.doesNotThrow(()=>admit(r));
 assert.equal(validate(r.parameters).valid,true);
 r.target={kind:'existing',type,ref};
 r.parameters.soap.response={default_time_zone:{mode:'unset'},composite_labels:false};
 r.parameters.soap.diagnostics={overall_timeout:{mode:'default'},simulation:{mode:'live'},request_dump:{mode:'disabled'}};
 assert.doesNotThrow(()=>admit(r));
 assert.equal(validate(r.parameters).valid,true);
});

test('rejects invalid SOAP parsing and diagnostics settings before browser work',()=>{
 for(const [group,settings,path] of [
  ['response',{default_time_zone:{mode:'named'}},'default_time_zone.zone_id'],
  ['response',{default_time_zone:{mode:'unset',zone_id:'UTC'}},'default_time_zone.zone_id'],
  ['response',{xsd_validation:true},'xsd_validation'],
  ['response',{composite_labels:false,label_separator:'dot'},'label_separator'],
  ['response',{unrecognized:true},'unrecognized'],
  ['diagnostics',{produce_raw_output:'true'},'produce_raw_output'],
  ['diagnostics',{overall_timeout:{mode:'seconds',seconds:0}},'overall_timeout.seconds'],
  ['diagnostics',{overall_timeout:{mode:'seconds',seconds:1.5}},'overall_timeout.seconds'],
  ['diagnostics',{overall_timeout:{mode:'default',seconds:10}},'overall_timeout.seconds'],
  ['diagnostics',{simulation:{mode:'file',file_path:'/shared/../example.xml'}},'simulation.file_path'],
  ['diagnostics',{simulation:{mode:'live',file_path:'/shared/example.xml'}},'simulation.file_path'],
  ['diagnostics',{request_dump:{mode:'directory',directory_path:'relative'}},'request_dump.directory_path'],
 ]){
  const r=call();
  r.parameters.soap[group]=settings;
  assert.throws(()=>admit(r),error=>error.message.includes(`parameters.soap.${group}.${path}`));
 }
});

test('an empty existing SOAP patch executes the retained configuration',()=>{
 const r={...call(),target:{kind:'existing',type,ref},parameters:{}};
 assert.doesNotThrow(()=>admit(r));
 assert.equal(isUnchangedTransformExecution(r),true);
});

test('SOAP route and reference fit the model-visible skill budgets',async()=>{
 const {readFile}=await import('node:fs/promises');
 const root=new URL('../../../product/skills/loginom-automation/',import.meta.url);
 const skill=await readFile(new URL('SKILL.md',root));
 const node=await readFile(new URL('references/nodes/integration.soap_request.md',root));
 assert.ok(skill.length<=40000,skill.length);
 assert.ok(node.length<=6000,node.length);
 assert.match(skill.toString(),/SOAP\/WSDL.*integration\.soap_request/);
 assert.doesNotMatch(node.toString(),/\$(?:[1-9]\d*|ARGUMENTS)\b/);
 assert.match(node.toString(),/строковый или целочисленный ID/);
 assert.match(node.toString(),/ORD-A/);
});

test('publishes the three request timezone policies and rejects credential and transport headers',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {soapRequestParametersSchema}=await import('../lib/soap-request-parameters.mjs');
 const validate=new AjvJsonSchemaValidator().getValidator(soapRequestParametersSchema);
 for(const timezone of ['omit','omit_date','always']){
  const r=call();
  r.parameters.soap.request.timezone=timezone;
  r.parameters.soap.headers=[{name:'X-Request-Source',value:'Example'}];
  assert.equal(validate(r.parameters).valid,true);
  assert.doesNotThrow(()=>admit(r));
 }
 for(const name of ['Authorization','SOAPACTION','x-api-key','Content-Type']){
  const r=call();r.parameters.soap.headers=[{name,value:'Example'}];
  assert.throws(()=>admit(r),/headers are unsupported in stage 1/);
 }
});

test('SOAP readback requires owned configure and Done receipts',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const {soapRequestReadback}=await import('../lib/soap-request-node.mjs');
 const {soap}=call().parameters;
 const configuration={verified:true,node_context:ref,...soap,connection:{...soap.connection,reference_node_id:'wsdl-ref'}};
 const phases=[{phase:'configure',receipt_id:'soap-test:configure',status:'verified',value:{configuration}},
  {phase:'node_finish',receipt_id:'soap-test:node_finish',status:'verified',value:{settings_applied:true,mode:'done',node_context:ref}}];
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema.properties.configuration.properties.readback);
 assert.equal(validate(soapRequestReadback({node:ref,phases,operation_id:'soap-test'})).valid,true);
 const advanced=advancedSettings();
 Object.assign(configuration,advanced);
 const readback=soapRequestReadback({node:ref,phases,operation_id:'soap-test'});
 assert.deepEqual(readback.response,advanced.response);
 assert.deepEqual(readback.diagnostics,advanced.diagnostics);
 assert.equal(validate(readback).valid,true);
 assert.throws(()=>soapRequestReadback({node:ref,phases,operation_id:'other'}),/receipt differs/);
 configuration.node_context={...ref,node_id:'another'};
 assert.throws(()=>soapRequestReadback({node:ref,phases,operation_id:'soap-test'}),/owner differs/);
});

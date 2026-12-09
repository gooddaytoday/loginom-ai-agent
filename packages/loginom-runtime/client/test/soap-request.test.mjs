import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {describeNodeTypes,NODE_TYPES} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {dispatchNodeApi,nodeApiTools,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {soapWizardCapability} from '../lib/soap-request.mjs';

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

function observedMethodPage({connected=false,pointerEvents='none',requestLink}={}){
 const root='MF;TF-1;WizrdMCF',method=root+';RequestMethodWizard',request=root+';WSDLRequestWizard',mouse=[];
 const connect=method+';btnConnect',operation=method+';colChecker_0>Countries>CountriesSoap>CountriesSoap>ListCountries(inputoutput)';
 const clear=request+';btnLinksDel',parameter=request+';colRequestLink_0>Сообщение:_input>Часть:_parameters>ListCountries';
 const element=tid=>({id:tid,getAttribute:key=>key==='data-tid'?tid:null,contains:()=>true});
 const wizard=element(root),view=element(method),tree=element(method+';trpServices');
 const row={querySelectorAll:()=>[]};
 let selected=false,connecting=false,now=0;
 const cell=tid=>Object.assign(element(tid),{checkVisibility:()=>true,closest:selector=>selector==='[data-recordid]'?row:null,
  matches:()=>false,querySelector:()=>tid===operation&&selected,textContent:''});
 const services=[cell(operation),cell(operation.replaceAll('CountriesSoap','CountriesSoap12'))];
 view.querySelectorAll=()=>connected?services:[];
 const requestView=element(request),mappingCell=cell(parameter);
 mappingCell.querySelector=selector=>selector==='.bg-cell-null-value'&&requestLink?.unbound?{}:null;
 Object.defineProperty(mappingCell,'textContent',{get:()=>requestLink?.text});
 requestView.querySelectorAll=()=>[mappingCell];
 let activeView=view;
 const controller={FView:{el:{dom:wizard}},FCardLayout:{getActiveItem:()=>({el:{dom:activeView}})}};
 const evaluate=(fn,args)=>vm.runInNewContext('('+fn.toString()+')',{
  getComputedStyle:()=>({pointerEvents}),
  Ext:{getCmp:()=>({el:{dom:tree},disabled:!connected,getXType:()=> 'treepanel'})},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:controller}})}}}}}}}
 })(...args);
 const page={
  evaluate:async()=>true,
  waitForTimeout:async ms=>{now+=ms;if(connecting&&now>=160)connected=true;},
  locator(selector){
   if(selector.startsWith('.x-mask'))return {evaluateAll:async(fn,arg)=>evaluate(fn,[connected?[]:[{parentElement:tree,matches:s=>s==='.x-mask'}],arg])};
   const tid=JSON.parse(selector.slice('[data-tid='.length,-1));
   return {
    count:async()=>1,isVisible:async()=>true,isEnabled:async()=>!connected,
    innerText:async()=>connected?'Подключено':connecting?'Подключение...':'Подключить',scrollIntoViewIfNeeded:async()=>{},
    evaluate:async(fn,arg)=>{
     const owner={[root]:wizard,[method]:view,[request]:requestView}[tid];
     return owner?evaluate(fn,[owner,arg]):{x:tid,y:0};
    }
   };
  },
  mouse:{click:async tid=>{
   mouse.push(tid);
   if(tid===connect){connecting=true;return;}
   if(tid===operation){assert.equal(connected,true);selected=true;return;}
   if(tid===clear){requestLink={text:'не связано',unbound:true};return;}
   assert.equal(tid,root+';btnNext');assert.equal(selected,true);
   if(activeView===requestView)throw Error('reached response settings');
   if(requestLink){activeView=requestView;return;}
   throw Error('reached request settings');
  }}
 };
 const binding={document_id:'document',workflow_ref:{prefix:'MF;TF-1',workflow_id:'flow'},node:{node_id:'soap'}};
 const task={...binding,deadline:560,operation:{service:'Countries',port:'CountriesSoap',binding:'CountriesSoap',name:'ListCountries'},request:{kind:'no_input'},input_mapping:[]};
 const readContext=async()=>({verified:true,surface:'wizard',document_id:'document',workflow_id:'flow',node_id:'soap'});
 const run=vm.runInNewContext('('+soapWizardCapability.toString()+')',{Date:{now:()=>now}});
 return {run:()=>run(page,task,readContext),mouse,connect,operation,clear,next:root+';btnNext'};
}

test('SOAP enables the observed disabled service tree and selects the exact Countries binding',async()=>{
 const {run,mouse,connect,operation,next}=observedMethodPage();
 assert.match((await run()).error,/reached request settings/);
 assert.deepEqual(mouse,[connect,operation,next]);
});

test('SOAP recognizes the WSDL operation suffix on an already connected method page',async()=>{
 const {run,mouse,operation,next}=observedMethodPage({connected:true});
 assert.match((await run()).error,/reached request settings/);
 assert.deepEqual(mouse,[operation,next]);
});

test('SOAP leaves a service mask that can intercept clicks in place',async()=>{
 const {run,mouse}=observedMethodPage({pointerEvents:'auto'});
 assert.match((await run()).error,/operation deadline exceeded.*active SOAP wizard idle/);
 assert.deepEqual(mouse,[]);
});

test('SOAP accepts the native unbound marker as an empty no-input mapping',async()=>{
 const {run,mouse,operation,next}=observedMethodPage({connected:true,requestLink:{text:'не связано',unbound:true}});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,next]);
});

test('SOAP clears and rereads a saved binding in no-input mode',async()=>{
 const {run,mouse,operation,clear,next}=observedMethodPage({connected:true,requestLink:{text:'не связано',unbound:false}});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,clear,next]);
});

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

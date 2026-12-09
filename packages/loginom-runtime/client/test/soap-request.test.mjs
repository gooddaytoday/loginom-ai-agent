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

function observedMethodPage({connected=false,pointerEvents='none',requestLink,inputField,pickerInitiallyOpen=false}={}){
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
 const editor=element(request+';celleditor;combo'), trigger=editor.id+';trg_picker';
 const option=element(editor.id+';boundlist;item-17');
 let editing=false,expanded=false;
 const source={data:{Name:'OrderId',DisplayName:'Код заказа'},get(key){return this.data[key];}};
 const store={isLoaded:()=>true,isLoading:()=>false,getRange:()=>[source]};
 const combo={el:{dom:editor},getStore:()=>store,displayField:'DisplayName',valueField:'Name',getSelection:()=>null,
  get isExpanded(){return expanded;},
  picker:{el:{dom:element('boundlist')},getNode:record=>record===source&&expanded?option:null,getRecord:()=>source}};
 for(const e of [editor,option])e.checkVisibility=()=>true;
 combo.picker.el.dom.checkVisibility=()=>expanded;
 editor.querySelector=()=>({});
 mappingCell.querySelector=selector=>selector==='.bg-cell-null-value'&&requestLink?.unbound?{}:null;
 Object.defineProperty(mappingCell,'textContent',{get:()=>requestLink?.text});
 requestView.querySelectorAll=selector=>selector==='[data-tid*=";celleditor;"]'?(editing?[editor]:[]):[mappingCell];
 let activeView=view;
 const controller={FView:{el:{dom:wizard}},FCardLayout:{getActiveItem:()=>({el:{dom:activeView}})}};
 const evaluate=(fn,args)=>vm.runInNewContext('('+fn.toString()+')',{
  getComputedStyle:()=>({pointerEvents}),
  Ext:{getCmp:id=>id===editor.id?combo:{el:{dom:tree},disabled:!connected,getXType:()=> 'treepanel'}},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:controller}})}}}}}}}
 })(...args);
 const page={
  evaluate:async()=>true,
  waitForTimeout:async ms=>{now+=ms;if(connecting&&now>=160)connected=true;},
  locator(selector){
   if(selector.startsWith('.x-mask'))return {evaluateAll:async(fn,arg)=>evaluate(fn,[connected?[]:[{parentElement:tree,matches:s=>s==='.x-mask'}],arg])};
   const tid=JSON.parse(selector.slice('[data-tid='.length,-1));
   return {
    count:async()=>tid.includes(';boundlist;')?Number(tid===option.id&&expanded):1,isVisible:async()=>tid!==editor.id||editing,isEnabled:async()=>!connected,
    innerText:async()=>connected?'Подключено':connecting?'Подключение...':'Подключить',scrollIntoViewIfNeeded:async()=>{},
    locator(){return {inputValue:async()=>'',press:async()=>{}};},
    evaluate:async(fn,arg)=>{
     const owner={[root]:wizard,[method]:view,[request]:requestView}[tid];
     if(tid===editor.id&&arg)return evaluate(fn,[editor,arg]);
     return owner?evaluate(fn,[owner,arg]):{x:tid,y:0};
    }
   };
  },
  mouse:{dblclick:async tid=>{assert.equal(tid,parameter);mouse.push(tid);editing=true;expanded=pickerInitiallyOpen;},click:async tid=>{
   mouse.push(tid);
   if(tid===connect){connecting=true;return;}
   if(tid===operation){assert.equal(connected,true);selected=true;return;}
   if(tid===clear){requestLink={text:'не связано',unbound:true};return;}
   if(tid===trigger){expanded=!expanded;return;}
   if(tid===option.id){requestLink={text:source.data.DisplayName,unbound:false};editing=false;expanded=false;return;}
   assert.equal(tid,root+';btnNext');assert.equal(selected,true);
   if(activeView===requestView)throw Error('reached response settings');
   if(requestLink){activeView=requestView;return;}
   throw Error('reached request settings');
  }}
 };
 const binding={document_id:'document',workflow_ref:{prefix:'MF;TF-1',workflow_id:'flow'},node:{node_id:'soap'}};
 const task={...binding,deadline:560,operation:{service:'Countries',port:'CountriesSoap',binding:'CountriesSoap',name:'ListCountries'},request:{kind:'no_input'},input_mapping:[]};
 if(inputField){task.request={kind:'per_row'};task.input_mapping=[{path:'ListCountries',field:inputField}];}
 const readContext=async()=>({verified:true,surface:'wizard',document_id:'document',workflow_id:'flow',node_id:'soap'});
 const run=vm.runInNewContext('('+soapWizardCapability.toString()+')',{Date:{now:()=>now}});
 return {run:()=>run(page,task,readContext),mouse,connect,operation,clear,parameter,trigger,option:option.id,next:root+';btnNext'};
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

test('SOAP maps a technical name through the active picker record with a different caption and data-tid',async()=>{
 const {run,mouse,operation,next,parameter,trigger,option}=observedMethodPage({
  connected:true,requestLink:{text:'не связано',unbound:true},inputField:'OrderId'});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,parameter,trigger,option,next]);
});

test('SOAP selects the native field without toggling a picker opened by the cell editor',async()=>{
 const {run,mouse,operation,next,parameter,option}=observedMethodPage({
  connected:true,requestLink:{text:'не связано',unbound:true},inputField:'OrderId',pickerInitiallyOpen:true});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,parameter,option,next]);
});

test('SOAP rejects an unknown field with available technical names before opening the picker',async()=>{
 const {run,mouse,operation,next,parameter}=observedMethodPage({
  connected:true,requestLink:{text:'не связано',unbound:true},inputField:'BadId'});
 assert.match((await run()).error,/unknown SOAP input field BadId; available fields: OrderId/);
 assert.deepEqual(mouse,[operation,next,parameter]);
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
  ['request','xslt','sheet.xslt']]){
  const r=call(),soap=r.parameters.soap;
  (group==='soap'?soap:soap[group])[key]=value;
  assert.throws(()=>admit(r),new RegExp(key+'.*stage 1','i'));
 }
});

test('admits stage 3 sources, labels, comments and SOAP versions alongside the stage 1 contract',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {soapRequestParametersSchema}=await import('../lib/soap-request-parameters.mjs');
 const validate=new AjvJsonSchemaValidator().getValidator(soapRequestParametersSchema);
 const r=call(),{soap}=r.parameters;
 const file={kind:'file',source:{kind:'storage',server_source_ref:'storage-wsdl'}};
 delete soap.connection.wsdl_url;
 Object.assign(soap.connection,{wsdl:file,reserve_wsdl:{mode:'on',source:{kind:'url',url:'http://example.org/reserve?wsdl'}},
  wsdl_xslt:{mode:'on',source:{kind:'file',source:{kind:'verified_delivery',artifact_id:'sheet',upload_operation_id:'upload:1'}}},
  label:{mode:'custom',text:'Sum service'},comment:'Service note\nSecond line'});
 Object.assign(soap,{comment:'**Sum**\nOne request per row',log_row_count:true});
 r.target.label='Sum';
 soap.operation.soap_version='soap_1_2';
 assert.equal(validate(r.parameters).valid,true);
 const published=nodeApiTools.find(tool=>tool.name==='dock_node_apply').inputSchema;
 assert.equal(new AjvJsonSchemaValidator().getValidator(published)(r).valid,true);
 assert.doesNotThrow(()=>admit(r));
 soap.operation.soap_version='soap_1_1';
 assert.doesNotThrow(()=>admit(r));
 soap.connection.reserve_wsdl={mode:'off'};
 assert.doesNotThrow(()=>admit(r));
 for(const [field,value,reason] of [
  ['wsdl_url','https://example.com/other?wsdl',/choose/],
  ['wsdl',{kind:'file',path:'sample.wsdl'},/unsupported/],
  ['wsdl',{kind:'url',url:'https://test:secret@example.com/'},/without credentials/],
  ['reserve_wsdl',{mode:'on'},/requires a source/],
  ['reserve_wsdl',{mode:'off',source:file},/must omit/],
  ['wsdl_xslt',{mode:'on',source:{kind:'url',url:'https://example.org/sheet.xslt'}},/\.kind.*file/],
  ['label',{mode:'custom',text:' '},/bounded/],
 ]){
  const invalid=structuredClone(r);
  invalid.parameters.soap.connection[field]=value;
  assert.throws(()=>admit(invalid),reason);
 }
 soap.log_row_count='true';
 assert.throws(()=>admit(r),/boolean/);
});

for(const {soap_version,binding,hint,refusal} of [
 {soap_version:'soap_1_2',binding:'Sum12',hint:'SOAP 1.2'},
 {soap_version:'soap_1_1',binding:'Sum11',hint:''},
 {soap_version:'soap_1_2',binding:'Sum12',hint:'',refusal:/version differs or is unavailable/},
 {soap_version:'soap_1_1',binding:'Sum12',hint:'SOAP 1.2',refusal:/observed soap_1_2/},
])test(soap_version+(refusal?' rejects '+(hint||'missing binding metadata'):' selects the native binding and returns the complete wizard refusal'),async t=>{
 const executablePath=process.env.LOGINOM_DOCK_TEST_BROWSER;
 if(!executablePath)return t.skip('Requires pinned Chromium');
 const {chromium}=await import('playwright');
 const {soapWizardCapability}=await import('../lib/soap-request.mjs');
 const browser=await chromium.launch({executablePath,headless:true});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const root='MF;TF-1;WizrdMCF',method=root+';RequestMethodWizard';
 const error="Ошибка libxml2 (код 3004): Element '{http://www.w3.org/2001/XMLSchema}attribute', attribute 'ref': References from this schema to components in the namespace 'http://www.w3.org/XML/1998/namespace' are not allowed, since not indicated by an import statement.";
 await page.setContent(`<section id="wizard" data-tid="${root}">
  <div id="method" data-tid="${method}">
   <div data-recordid="binding"><span data-tid="${method};colInfo_0>SumService>${binding}>${binding}">${hint}</span></div>
   <div data-recordid="operation"><button id="operation" data-tid="${method};colChecker_0>SumService>${binding}>${binding}>Sum(inputoutput)" aria-checked="false">Sum</button></div>
  </div>
  <button id="next" data-tid="${root};btnNext">Далее</button>
  <button id="show-error" data-tid="${root};btnError" hidden>Ошибка</button>
 </section>
 <div class="x-window" id="msgbox" data-tid="msgbox" hidden>
  <div data-tid="msgbox;cnt;cnt;MessagesView">${error}</div><button id="ok" data-tid="msgbox;tlb;ok">OK</button>
 </div>`);
 await page.evaluate(()=>{
  const get=id=>document.getElementById(id);
  const method=get('method'),operation=get('operation'),message=get('msgbox'),ok=get('ok');
  const components={msgbox:{el:{dom:message}},ok:{el:{dom:ok}}};
  globalThis.Ext={getCmp:id=>components[id]};
  const FController={FView:{el:{dom:get('wizard')}},FCardLayout:{getActiveItem:()=>({el:{dom:method}})}};
  globalThis.bg={app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController}})}}}}}}};
  operation.onclick=()=>operation.setAttribute('aria-checked','true');
  get('next').onclick=()=>{if(operation.getAttribute('aria-checked')==='true')get('show-error').hidden=false;};
  get('show-error').onclick=()=>{message.hidden=false;};
  ok.onclick=()=>{message.hidden=true;};
 });
 const request=call(),context={verified:true,surface:'wizard',...ref};
 const task={document_id:ref.document_id,workflow_ref:request.workflow_ref,node:ref,origin:'null',build:'7.4.2',deadline:Date.now()+5000,
  operation:{service:'SumService',port:binding,binding,name:'Sum',soap_version}};
 const result=await soapWizardCapability(page,task,async()=>context);
 assert.equal(result.verified,false);
 if(refusal){
  assert.match(result.error,refusal);
  assert.equal(await page.locator('#operation').getAttribute('aria-checked'),'false');
  return;
 }
 assert.equal(result.error,error);
 assert.equal(await page.locator('#operation').getAttribute('aria-checked'),'true');
 assert.equal(await page.locator('#msgbox').isVisible(),false);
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
 const configuration={verified:true,node_context:ref,...soap,
  operation:{...soap.operation,soap_version:'soap_1_1'},comment:'**Sum**',log_row_count:true,
  connection:{...soap.connection,reference_node_id:'wsdl-ref',wsdl:{kind:'file',path:'/test-2/sum.wsdl'},
   reserve_wsdl:{mode:'on',source:{kind:'url',url:'https://example.org/reserve?wsdl'}},
   wsdl_xslt:{mode:'off'},label:{mode:'custom',text:'Example'},comment:'Service note'}};
 const phases=[{phase:'configure',receipt_id:'soap-test:configure',status:'verified',value:{configuration}},
  {phase:'node_finish',receipt_id:'soap-test:node_finish',status:'verified',value:{settings_applied:true,mode:'done',node_context:ref}}];
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema.properties.configuration.properties.readback);
 const readback=soapRequestReadback({node:ref,phases,operation_id:'soap-test'});
 assert.equal(validate(readback).valid,true);
 assert.equal(readback.comment,'**Sum**');
 assert.equal(readback.log_row_count,true);
 assert.throws(()=>soapRequestReadback({node:ref,phases,operation_id:'other'}),/receipt differs/);
 configuration.node_context={...ref,node_id:'another'};
 assert.throws(()=>soapRequestReadback({node:ref,phases,operation_id:'soap-test'}),/owner differs/);
});

test('admits SOAP access settings and refuses incomplete or unavailable modes before mutation',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const published=new AjvJsonSchemaValidator().getValidator(nodeApiTools.find(tool=>tool.name==='dock_node_apply').inputSchema);
 const r=call(),{connection}=r.parameters.soap;
 Object.assign(connection,{wsdl_auth:{mode:'basic',username:'user',secret:'wsdl-secret'},operation_auth:{mode:'oauth_token',secret:'operation-token'},
  verify_server_certificate:false,connect_timeout_ms:30000});
 assert.equal(published(r).valid,true);
 assert.doesNotThrow(()=>admit(r));
 for(const access of [{mode:'none'},{mode:'username_password',username:'user',secret:'x'},
  {mode:'client_certificate_files',certificate_path:'/user/client.pem',key_path:'/user/client.key'},
  {mode:'client_certificate_files',certificate_path:'/user/client.p12',key_path:'/user/client.pem',secret:'key-password'}]){
  const valid=structuredClone(r);valid.parameters.soap.connection.wsdl_auth=access;
  assert.doesNotThrow(()=>admit(valid),JSON.stringify(access));
 }
 for(const [key,access,reason] of [
  ['wsdl_auth',{mode:'client_certificate_store'},/client_certificate_store is unavailable.*client_certificate_files/],
  ['operation_auth',{mode:'client_certificate_store'},/client_certificate_store is unavailable/],
  ['wsdl_auth',{mode:'same_as_wsdl'},/must be one of/],
  ['wsdl_auth',{mode:'basic',secret:'x'},/wsdl_auth\.username is required by mode basic/],
  ['wsdl_auth',{mode:'username_password',username:'user'},/secret is required/],
  ['operation_auth',{mode:'oauth_token'},/operation_auth\.secret is required by mode oauth_token/],
  ['operation_auth',{mode:'oauth_token',secret:'x',username:'user'},/username is not used by mode oauth_token/],
  ['operation_auth',{mode:'same_as_wsdl',secret:'x'},/secret is not used by mode same_as_wsdl/],
  ['wsdl_auth',{mode:'client_certificate_files',certificate_path:'/user/client.pem'},/key_path is required/],
  ['wsdl_auth',{mode:'client_certificate_files',certificate_path:'/user/../client.pem',key_path:'/user/client.key'},/certificate_path must be an absolute Loginom storage path/],
  ['wsdl_auth',{mode:'client_certificate_files',certificate_path:'/user/client.pem',key_path:'client.key'},/key_path must be an absolute/],
  ['wsdl_auth',{mode:'client_certificate_files',certificate_path:'/user/client.txt',key_path:'/user/client.key'},/certificate or key extension/],
  ['wsdl_auth',{mode:'basic',username:' ',secret:'x'},/username must be a non-empty bounded string/],
  ['wsdl_auth',{mode:'none',password:'x'},/password is unsupported/],
 ]){
  const invalid=structuredClone(r);invalid.parameters.soap.connection[key]=access;
  assert.throws(()=>admit(invalid),reason,JSON.stringify(access));
 }
 for(const value of [0,3600001,1.5,'30000']){
  const invalid=structuredClone(r);invalid.parameters.soap.connection.connect_timeout_ms=value;
  assert.throws(()=>admit(invalid),/connect_timeout_ms must be an integer from 1 to 3600000/);
 }
 const invalid=structuredClone(r);invalid.parameters.soap.connection.verify_server_certificate='false';
 assert.throws(()=>admit(invalid),/verify_server_certificate must be a boolean/);
});

test('SOAP connection secrets reach the browser code but not the journal or the readback',async t=>{
 const {mkdtemp,readFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {createExecutionJournal,journalCopy}=await import('../lib/execution-journal.mjs');
 const {runRestStep}=await import('../lib/rest-step.mjs');
 const {splitSoapSecrets,soapRequestReadback}=await import('../lib/soap-request-node.mjs');
 const {makeSoapConnectionCode}=await import('../lib/soap-connection.mjs');
 const directory=await mkdtemp(join(tmpdir(),'soap-secrets-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{sessionId:'session'}});
 const request=call(),{soap}=request.parameters;
 Object.assign(soap.connection,{wsdl_auth:{mode:'basic',username:'lab-user',secret:'Wsdl-Pass-4c1d'},
  operation_auth:{mode:'oauth_token',secret:'Operation-Token-9e7f'}});
 // The node operation journal masks the request before the browser runs.
 const prepared=await record({operation_id:'soap-test',phase:'node_apply_prepared',request});
 assert.deepEqual(prepared,journalCopy({...prepared}));
 const {connection,secrets}=splitSoapSecrets(soap.connection);
 assert.deepEqual(secrets,{wsdl_auth:'Wsdl-Pass-4c1d',operation_auth:'Operation-Token-9e7f'});
 assert.deepEqual(connection.wsdl_auth,{mode:'basic',username:'lab-user'});
 assert.equal(soap.connection.wsdl_auth.secret,'Wsdl-Pass-4c1d','the request itself is not mutated');
 const readback={name:'Example',wsdl_auth:{mode:'basic',username:'lab-user'},operation_auth:{mode:'oauth_token'},
  verify_server_certificate:true,connect_timeout_ms:60000,reference_node_id:'wsdl-ref'};
 let code;
 const operation={id:'soap-test'};
 const result=await runRestStep({operation,onRecord:record,receiptOptions:()=>({}),
  execute:async(wrapped)=>{code=wrapped;return {operation_id:'soap-test:n1',action_key:'node.soap.connection.internal',status:'SUCCEEDED',
   cleanup_complete:true,effect_possible:true,output:{verified:true,cleanup_complete:true,effect_possible:true,connection:readback}};}},
  {document_id:'document',workflow_ref:request.workflow_ref,deadline:Date.now()+5000},'connection',
  task=>makeSoapConnectionCode({...task,secrets}),{connection},{targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'},'soap');
 assert.ok(code.includes('Wsdl-Pass-4c1d')&&code.includes('Operation-Token-9e7f'),'the browser procedure receives the secrets');
 assert.deepEqual(result.connection,readback);
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 assert.equal(journal.trim().split('\n').length,3);
 assert.doesNotMatch(journal,/Wsdl-Pass-4c1d|Operation-Token-9e7f/);
 assert.match(journal,/lab-user/);
 const configuration={verified:true,node_context:ref,...soap,operation:{...soap.operation,soap_version:'soap_1_1'},connection:readback};
 const phases=[{phase:'configure',receipt_id:'soap-test:configure',status:'verified',value:{configuration}},
  {phase:'node_finish',receipt_id:'soap-test:node_finish',status:'verified',value:{settings_applied:true,mode:'done',node_context:ref}}];
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema.properties.configuration.properties.readback);
 const reply=soapRequestReadback({node:ref,phases,operation_id:'soap-test'});
 assert.equal(validate(reply).valid,true);
 assert.deepEqual(reply.connection,readback);
 assert.equal(validate({...reply,connection:{...readback,wsdl_auth:{mode:'basic',username:'lab-user',secret:'x'}}}).valid,false);
});

test('the journaled SOAP configure step carries no connection secret',async t=>{
 const {mkdtemp,readFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {createExecutionJournal}=await import('../lib/execution-journal.mjs');
 const {runRestStep}=await import('../lib/rest-step.mjs');
 const {soapConfigureSettings}=await import('../lib/soap-request-node.mjs');
 const {makeSoapWizardCode}=await import('../lib/soap-request.mjs');
 const directory=await mkdtemp(join(tmpdir(),'soap-configure-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{sessionId:'session'}});
 const request=call(),{soap}=request.parameters;
 soap.connection.operation_auth={mode:'basic',username:'lab-user',secret:'Configure-Pass-51ab'};
 const run=(operation,parameters)=>runRestStep({operation,onRecord:record,receiptOptions:()=>({}),
  execute:async()=>({operation_id:operation.id+':n1',action_key:'node.soap.configure.internal',status:'SUCCEEDED',
   cleanup_complete:true,effect_possible:true,output:{verified:true,cleanup_complete:true,effect_possible:true,configuration:{verified:true}}})},
  {document_id:'document',workflow_ref:request.workflow_ref,node:ref,deadline:Date.now()+5000},'configure',makeSoapWizardCode,parameters,
  {targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'},'soap');
 // Observed in the stage-3 access kit: the raw settings fail the durable prepare check.
 await assert.rejects(run({id:'raw'},soap),/REST step was not durably prepared/);
 const settings=soapConfigureSettings(soap);
 assert.deepEqual(settings.connection.operation_auth,{mode:'basic',username:'lab-user'});
 assert.equal(soap.connection.operation_auth.secret,'Configure-Pass-51ab');
 assert.equal((await run({id:'clean'},settings)).verified,true);
 assert.doesNotMatch(await readFile(join(directory,'execution-events.jsonl'),'utf8'),/Configure-Pass-51ab/);
});

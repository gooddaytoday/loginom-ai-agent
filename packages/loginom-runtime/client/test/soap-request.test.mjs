import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {describeNodeTypes,NODE_TYPES} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {dispatchNodeApi,nodeApiTools,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {soapWizardCapability} from '../lib/soap-request.mjs';
import {createSoapRequestNodeSupport,validateSoapInputFields} from '../lib/soap-request-node.mjs';

const type='integration.soap_request';
const ref={document_id:'document',workflow_id:'flow',node_id:'soap'};
const call=()=>({operation_id:'soap-test',contract_revision:'1.0.0',document_id:'document',
 workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Сценарий'}]},
 target:{kind:'new',type},inputs:[],mode:'operation',mappings:[],finish:'execute',
 parameters:{soap:{connection:{name:'Example',wsdl_url:'https://example.com/service?wsdl'},
  operation:{service:'Example',port:'ExampleSoap',binding:'ExampleSoap',name:'List'},request:{kind:'no_input'},
  input_mapping:[],output_fields:['Response>Item>Name'],fault_fields:['Fault>faultstring']}},
 read:{ports:[0,1,2],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:1000,execute_ms:1000,total_ms:2000}});
const admit=request=>validateNodeApplyRequest(request,createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2',
 storageDirectories:{packages:'/test/packages',inputs:'/test/inputs',exports:'/shared'}}).nodeApplyHandlers);

function observedMethodPage({connected=false,pointerEvents='none',requestLink,indexColumn,inputField,pickerInitiallyOpen=false,settings,advanced={},bindings,inputSchema,stickyIndex=false}={}){
 const root='MF;TF-1;WizrdMCF',method=root+';RequestMethodWizard',request=root+';WSDLRequestWizard',mouse=[];
 const connect=method+';btnConnect',operation=method+';colChecker_0>Countries>CountriesSoap>CountriesSoap>ListCountries(inputoutput)';
 const clear=request+';btnLinksDel',parameter=request+';colRequestLink_0>Сообщение:_input>Часть:_parameters>ListCountries';
 const element=tid=>({id:tid,getAttribute:key=>key==='data-tid'?tid:null,contains:()=>true});
 const wizard=element(root),view=element(method),tree=element(method+';trpServices');
 const row={querySelectorAll:()=>[]};
 let selected,connecting=false,now=0;
 const cell=tid=>Object.assign(element(tid),{checkVisibility:()=>true,closest:selector=>selector==='[data-recordid]'?row:null,
  matches:()=>false,querySelector:()=>tid===selected,textContent:''});
 const methodOptions=bindings?.map(({name,info,operation:methodName='ListCountries'})=>{
  const path='0>Countries>CountriesSoap>'+name;
  const methodCell=cell(method+';colChecker_'+path+'>'+methodName+'(inputoutput)');
  const infoCell=cell(method+';colInfo_'+path);
  infoCell.textContent=info??'';
  return {methodCell,infoCell};
 });
 const services=methodOptions?.map(option=>option.methodCell)??[cell(operation),cell(operation.replaceAll('CountriesSoap','CountriesSoap12'))];
 view.querySelectorAll=selector=>connected?(bindings&&selector.includes('colInfo_')
  ?[...new Map(methodOptions.map(({infoCell})=>[infoCell.id,infoCell])).values()]:services):[];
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
 const methodPages=['OperationOutputWizard','OperationFaultsWizard','WSDLCustomHeadersWizard','AdditionalParamsWizard','DoneWizard'];
 const [outputView,faultView,headersView,extraView,doneView]=methodPages.map(k=>element(root+';'+k));
 const zone=element(request+';timezone'),components=new Map();let zoneValue='Не указывать',zoneOpen=false,grouped=false,groupOpen=false,groupSelection=null;
 const inputCells=[mappingCell];
 if(indexColumn!==undefined){
  const indexCell=cell(request+';colRequestLink_0>Сообщение:_input>Часть:_parameters>Sum>Индекс_(Item)');
  const grid=element(request+';indexGrid');
  components.set(grid.id,{el:{dom:grid},getHeaderByCell:()=>({dataIndex:'ColumnIndex'}),
   getRecord:()=>({data:{leaf:true,NodeType:3,ColumnIndex:indexColumn}})});
  indexCell.closest=selector=>selector==='[data-recordid]'?row:grid;
  Object.defineProperty(indexCell,'textContent',{get:()=>indexColumn===-1?'не связано':'Номер строки'});
  inputCells.unshift(indexCell);
 }
 if(requestLink){
  const grid=element(request+';grid');
  components.set(grid.id,{el:{dom:grid},getHeaderByCell:()=>({dataIndex:'RequestLink'}),
   getRecord:()=>({data:{RequestLink:requestLink?.nativeBinding}})});
  mappingCell.closest=selector=>selector==='[data-recordid]'?row:grid;
 }
 zone.checkVisibility=()=>true;
 const inputEl={get value(){return zoneValue;}};
 const zoneChoices=['Не указывать','Не указывать для Даты','Указывать всегда'].map(label=>({get:()=>label}));
 const zoneRows=zoneChoices.map(record=>element(zone.id+';boundlist;'+record.get()));
 components.set(zone.id,{el:{dom:zone},inputEl:{dom:inputEl},fieldLabel:'Наличие временной зоны',
  getStore:()=>({...store,getRange:()=>zoneChoices}),get isExpanded(){return zoneOpen;},
  picker:{el:{dom:{checkVisibility:()=>zoneOpen,contains:()=>true}},
   getNode:record=>zoneOpen?zoneRows[zoneChoices.indexOf(record)]:null,getRecord:row=>zoneChoices[zoneRows.indexOf(row)]}});
 requestView.querySelectorAll=selector=>{
  if(selector==='[data-tid*=";celleditor;"]')return editing?[editor]:[];
  return selector==='[data-tid]'&&settings?[zone]:inputCells;
 };
 const leaf=(owner,path)=>{
  const field=cell(owner.id+';colTreeNode_0>'+path),check=element(field.id+';TreeCheckbox');let selected=false;
  check.matches=()=>selected;check.querySelector=()=>null;
  field.closest=selector=>selector==='[data-recordid]'?{querySelectorAll:()=>[check]}:null;
  owner.querySelectorAll=()=>[field];
  return {tid:check.id,select:()=>{selected=!selected;}};
 };
 const code=leaf(outputView,'Result>Code'),fault=leaf(faultView,'Fault>faultstring');
 const group=element(extraView.id+';cbxField'),groupOption=element(group.id+';boundlist;item-17');
 groupOption.checkVisibility=()=>true;
 components.set(group.id,{...combo,el:{dom:group},getSelection:()=>groupSelection,
  get isExpanded(){return groupOpen;},picker:{...combo.picker,el:{dom:{checkVisibility:()=>groupOpen,contains:()=>true}},
   getNode:record=>record===source&&groupOpen?groupOption:null}});
 for(const [radio,checked] of [['rbSimple',()=>!grouped],['rbComplex',()=>grouped]]){
  const button=element(extraView.id+';'+radio);
  components.set(button.id,{el:{dom:button},get checked(){return checked();}});
 }
 const advancedClicks=new Map();
 for(const [key,initial] of Object.entries(advanced)){
  const e=element(extraView.id+';'+key+';ValueControl'),input={value:initial};
  const options=key==='pedTimeZone'?[{id:'00:00',label:'UTC'},{id:'03:00',label:'Moscow'}]:[];
  const records=options.map(option=>({get:key=>option[key]}));
  let selection=records.find(record=>record.get('id')===initial),open=false;
  const rows=records.map(record=>element(e.id+';boundlist;'+record.get('id')));
  const picker={el:{dom:element(e.id+';boundlist')},getNode:record=>rows[records.indexOf(record)],
   getRecord:row=>records[rows.indexOf(row)]};
  components.set(e.id,{el:{dom:e},inputEl:{dom:input},getValue:()=>input.value,getSelection:()=>selection,
   displayField:'label',valueField:'id',get isExpanded(){return open;},getStore:()=>({...store,getRange:()=>records}),getPicker:()=>picker});
  advancedClicks.set(e.id+';DisplayEl',()=>{input.value=!input.value;});
  advancedClicks.set(e.id+';trg_picker',()=>{open=!open;});
  rows.forEach((row,index)=>advancedClicks.set(row.id,()=>{selection=records[index];input.value=selection.get('id');open=false;}));
 }
 let header;
 const addHeader=(name='',value='')=>{
  const field=(part,text)=>{
   const e=element(headersView.id+';'+part+'_0;ValueControl');
   const input={value:text,checkVisibility:()=>true};e.querySelector=()=>input;
   components.set(e.id,{el:{dom:e},inputEl:{dom:input},getValue:()=>input.value});
   return e;
  };
  header=[field('colName',name),field('colHeaderValue',value),element(headersView.id+';colDelete_0')];
 };
 if(settings?.headers) addHeader('X-Old','old');
 headersView.querySelector=()=>headersView;
 headersView.querySelectorAll=()=>header??[];
 let activeView=view;
 const controller={FView:{el:{dom:wizard}},FCardLayout:{getActiveItem:()=>({el:{dom:activeView}})}};
 const evaluate=(fn,args)=>vm.runInNewContext('('+fn.toString()+')',{
  getComputedStyle:()=>({pointerEvents}),
  Ext:{getCmp:id=>id===editor.id?combo:(components.get(id)??{el:{dom:tree},disabled:!connected,getXType:()=> 'treepanel'})},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:controller}})}}}}}}}
 })(...args);
 const page={
  evaluate:async()=>true,
  waitForTimeout:async ms=>{now+=ms;if(connecting&&now>=160)connected=true;},
  locator(selector){
   if(selector.startsWith('.x-mask'))return {evaluateAll:async(fn,arg)=>evaluate(fn,[connected?[]:[{parentElement:tree,matches:s=>s==='.x-mask'}],arg])};
   const tid=JSON.parse(selector.slice('[data-tid='.length,-1));
   return {
    count:async()=>tid.includes(';boundlist;')?Number(advancedClicks.has(tid)||tid===option.id&&expanded||tid===groupOption.id&&groupOpen||zoneOpen&&tid.startsWith(zone.id+';boundlist;')):1,
    isVisible:async()=>tid!==editor.id||editing,isEnabled:async()=>!connected,
    innerText:async()=>connected?'Подключено':connecting?'Подключение...':'Подключить',scrollIntoViewIfNeeded:async()=>{},
    locator(){return {count:async()=>1,isEditable:async()=>true,inputValue:async()=>tid===zone.id?zoneValue:'',
     fill:async text=>{components.get(tid).inputEl.dom.value=text;},press:async()=>{}};},
    evaluate:async(fn,arg)=>{
     const owner=[wizard,view,requestView,outputView,faultView,headersView,extraView,doneView].find(e=>e.id===tid);
     if(tid===editor.id&&arg)return evaluate(fn,[editor,arg]);
     if(components.has(tid)&&tid.startsWith(extraView.id+';ped')&&arg)return evaluate(fn,[components.get(tid).el.dom,arg]);
     if((tid===group.id||tid===zone.id)&&arg||components.get(tid)?.checked!==undefined)return evaluate(fn,[components.get(tid).el.dom,arg]);
     return owner?evaluate(fn,[owner,arg]):{x:tid,y:0};
    }
   };
  },
  mouse:{dblclick:async tid=>{assert.equal(tid,parameter);mouse.push(tid);editing=true;expanded=pickerInitiallyOpen;},click:async tid=>{
   mouse.push(tid);
   if(advancedClicks.has(tid)){advancedClicks.get(tid)();return;}
   if(tid===connect){connecting=true;return;}
   if(services.some(cell=>cell.id===tid)){assert.equal(connected,true);selected=tid;return;}
   // btnLinksDel drops every saved link, the repeat index included.
   if(tid===clear){requestLink={text:'не связано',unbound:true};if(indexColumn!==undefined&&!stickyIndex)indexColumn=-1;return;}
   if(tid===trigger){expanded=!expanded;return;}
   if(tid===option.id){requestLink={text:source.data.DisplayName,unbound:false,nativeBinding:source.data.Name};editing=false;expanded=false;return;}
   if(tid===zone.id+';trg_picker'){zoneOpen=true;return;}
   if(tid.startsWith(zone.id+';boundlist;')){zoneValue=tid.split(';').at(-1);zoneOpen=false;return;}
   if(tid===code.tid){code.select();return;}
   if(tid===fault.tid){fault.select();return;}
   if(tid===headersView.id+';btnAddHeader'){addHeader();return;}
   if(tid===headersView.id+';colDelete_0'){header=null;return;}
   if(tid===extraView.id+';rbComplex;DisplayEl'){grouped=true;return;}
   if(tid===group.id+';trg_picker'){groupOpen=true;return;}
   if(tid===groupOption.id){groupSelection=source;groupOpen=false;return;}
   assert.equal(tid,root+';btnNext');assert.ok(selected);
   if(settings){const pages=[view,requestView,outputView,faultView,headersView,extraView,doneView];activeView=pages[pages.indexOf(activeView)+1];return;}
   if(activeView===requestView)throw Error('reached response settings');
   if(requestLink){activeView=requestView;return;}
   throw Error('reached request settings');
  }}
 };
 const binding={document_id:'document',workflow_ref:{prefix:'MF;TF-1',workflow_id:'flow'},node:{node_id:'soap'}};
 const task={...binding,deadline:560,operation:{service:'Countries',port:'CountriesSoap',binding:'CountriesSoap',name:'ListCountries'},request:{kind:'no_input'},input_mapping:[]};
 if(inputField){task.request={kind:'per_row'};task.input_mapping=[{path:'ListCountries',field:inputField}];}
 Object.assign(task,settings);if(inputSchema)task.input_schema=inputSchema;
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

test('SOAP treats a native null marker as unbound even when the record carries its rendered placeholder',async()=>{
 const {run,mouse,operation,next}=observedMethodPage({connected:true,
  requestLink:{text:'не связано',unbound:true,nativeBinding:'не связано'}});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,next]);
});

test('SOAP ignores an operation caption with no native input binding',async()=>{
 const {run,mouse,operation,next}=observedMethodPage({connected:true,requestLink:{text:'ListCountries',unbound:false}});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,next]);
});

test('SOAP clears and rereads a saved binding in no-input mode',async()=>{
 const {run,mouse,operation,clear,next}=observedMethodPage({connected:true,requestLink:{text:'Код заказа',unbound:false,nativeBinding:'OrderId'}});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,clear,next]);
});

test('SOAP maps a technical name through the active picker record with a different caption and data-tid',async()=>{
 const {run,mouse,operation,next,parameter,trigger,option}=observedMethodPage({
  connected:true,requestLink:{text:'не связано',unbound:true},inputField:'OrderId'});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,parameter,trigger,option,next]);
});

test('SOAP reads an omitted repeat index with native ColumnIndex -1 as unbound',async()=>{
 const {run,mouse,operation,next,parameter,trigger,option}=observedMethodPage({
  connected:true,requestLink:{text:'не связано',unbound:true},indexColumn:-1,inputField:'OrderId'});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,parameter,trigger,option,next]);
});

test('SOAP deletes the saved links when a linked parameter is omitted and binds the requested ones again',async()=>{
 const {run,mouse,operation,clear,next,parameter,trigger,option}=observedMethodPage({
  connected:true,requestLink:{text:'не связано',unbound:true},indexColumn:0,inputField:'OrderId'});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,clear,parameter,trigger,option,next]);
});

test('SOAP leaves an unchanged saved mapping alone',async()=>{
 const {run,mouse,operation,next}=observedMethodPage({connected:true,requestLink:{text:'Код заказа',unbound:false,nativeBinding:'OrderId'},
  indexColumn:-1,inputField:'OrderId',inputSchema:[{name:'OrderId',label:'Код заказа'}]});
 assert.match((await run()).error,/reached response settings/);
 assert.deepEqual(mouse,[operation,next,next]);
});

test('SOAP refuses with advice when the delete button leaves a repeat index link',async()=>{
 const {run,mouse,clear}=observedMethodPage({connected:true,requestLink:{text:'не связано',unbound:true},indexColumn:0,inputField:'OrderId',stickyIndex:true});
 assert.match((await run()).error,/a saved link remains on .*Индекс_\(Item\).*replace this node/);
 assert.equal(mouse.filter(tid=>tid===clear).length,1);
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

test('SOAP observes an empty input mapping, timezone, output, faults and headers through Done',async()=>{
 const {run}=observedMethodPage({connected:true,requestLink:{text:'не связано',unbound:true},settings:{
  request:{kind:'no_input',timezone:'omit_date'},output_fields:['Result>Code'],fault_fields:['Fault>faultstring'],
  headers:[{name:'X-Case-Id',value:'stage-one'}]}});
 const result=structuredClone(await run());
 assert.equal(result.verified,true,result.error);
 assert.deepEqual(result.configuration.input_mapping,[]);
 assert.deepEqual(result.configuration.request,{kind:'no_input',timezone:'omit_date'});
 assert.deepEqual(result.configuration.output_fields,['Result>Code']);
 assert.deepEqual(result.configuration.fault_fields,['Fault>faultstring']);
 assert.deepEqual(result.configuration.headers,[{name:'X-Case-Id',value:'stage-one'}]);
});

test('SOAP groups by the technical name selected in the native store and reports mapped source names',async()=>{
 const {run}=observedMethodPage({connected:true,requestLink:{text:'не связано',unbound:true},inputField:'OrderId',settings:{
  request:{kind:'group_by_id',group_field:'OrderId'},output_fields:['Result>Code']}});
 const result=structuredClone(await run());
 assert.equal(result.verified,true,result.error);
 assert.equal(result.configuration.request.group_field,'OrderId');
 assert.equal(result.configuration.request.kind,'group_by_id');
 assert.deepEqual(result.configuration.input_mapping,[{path:'Сообщение:_input>Часть:_parameters>ListCountries',field:'OrderId'}]);
 assert.deepEqual(result.configuration.operation,{service:'Countries',port:'CountriesSoap',binding:'CountriesSoap',name:'ListCountries'});
});

test('SOAP lists observed methods when the requested WSDL operation is unknown',async()=>{
 const {run,mouse}=observedMethodPage({connected:true,settings:{operation:{service:'Countries',port:'CountriesSoap',binding:'CountriesSoap',name:'Unknown'}}});
 assert.match((await run()).error,/Unknown; visible paths: .*ListCountries/);
 assert.deepEqual(mouse,[]);
});

for(const [title,requested,bindings,selected] of [
 ['normalizes a WSDL Binding suffix', 'CountriesSoapBinding', [{name:'CountriesSoap'}], 'CountriesSoap'],
 ['retains a numeric suffix in the native binding name', 'CountriesSoap-5Binding', [{name:'CountriesSoap-5'}], 'CountriesSoap-5'],
 ['omits binding for a sole native default', undefined, [{name:'CountriesSoap'}], 'CountriesSoap'],
 ['omits binding when only one variant supports SOAP 1.1', undefined,
  [{name:'OtherSoap',info:'SOAP 1.2'},{name:'CountriesSoap',info:'SOAP 1.1'}], 'CountriesSoap'],
 ['counts a binding once when it exposes multiple methods', undefined,
  [{name:'CountriesSoap',info:'SOAP 1.1'},{name:'CountriesSoap',info:'SOAP 1.1',operation:'ListCurrencies'}], 'CountriesSoap'],
 ['rejects multiple supported bindings before choosing the method', undefined,
  [{name:'CountriesSoap'},{name:'SecondSoap',operation:'ListCurrencies'}]],
 ['rejects ambiguous normalized aliases', 'CountriesSoapBinding', [{name:'CountriesSoap'},{name:'CountriesSoap-1'}]],
 ['rejects an unrelated binding name', 'UnknownBinding', [{name:'CountriesSoap'}]],
 ['rejects an omitted binding when all variants are SOAP 1.2', undefined, [{name:'CountriesSoap',info:'SOAP 1.2'}]],
])test('SOAP '+title,async()=>{
 const operation={service:'Countries',port:'CountriesSoap',name:'ListCountries',...(requested===undefined?{}:{binding:requested})};
 const {run,mouse}=observedMethodPage({connected:true,bindings,settings:{operation,output_fields:[]}});
 const result=await run();
 if(selected){
  assert.equal(result.verified,true,result.error);
  assert.equal(result.configuration.operation.binding,selected);
 }else{
  assert.match(result.error,/binding is missing or ambiguous: .*available bindings: .*CountriesSoap/);
  assert.deepEqual(mouse,[]);
 }
});

test('SOAP operation binding is optional at admission',()=>{
 const r=call();
 delete r.parameters.soap.operation.binding;
 assert.doesNotThrow(()=>admit(r));
});

test('SOAP reads existing advanced options, skips equal flags and reports the native zone ID',async()=>{
 const {run,mouse}=observedMethodPage({connected:true,
  settings:{output_fields:[],response:{default_time_zone:{mode:'named',zone_id:'Moscow'},repeat_parent_values:false}},
  advanced:{pedTimeZone:'03:00',pedRepeatUniqueValues:false}});
 const result=structuredClone(await run());
 assert.equal(result.verified,true,result.error);
 assert.deepEqual(result.configuration.response,{repeat_parent_values:false,default_time_zone:{mode:'named',zone_id:'03:00'}});
 assert.equal(mouse.some(tid=>tid.includes(';ped')),false);
});

test('SOAP refuses a separator with disabled native labels before editing advanced settings',async()=>{
 const {run,mouse}=observedMethodPage({connected:true,settings:{output_fields:[],response:{label_separator:'dot',composite_names:true}},
  advanced:{pedCompositeColumnDisplayNames:false,pedCompositeColumnNames:false}});
 assert.match((await run()).error,/label_separator requires enabled composite labels/);
 assert.equal(mouse.some(tid=>tid.includes(';ped')),false);
});

test('SOAP lists options immediately when a named timezone is missing',async()=>{
 const {run}=observedMethodPage({connected:true,settings:{output_fields:[],response:{default_time_zone:{mode:'named',zone_id:'Unavailable'}}},
  advanced:{pedTimeZone:'03:00'}});
 assert.match((await run()).error,/Unknown SOAP option Unavailable; available options: UTC, Moscow/);
});

test('SOAP file proof verifies the exact extension and upload ID before the connection step',async()=>{
 const support=createSoapRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const file={kind:'file',source:{kind:'storage',server_source_ref:'storage-file'}};
 for(const [connection,destination,error] of [
  [{wsdl:file},'/shared/service.wsdl',/reached connection/],
  [{wsdl:file},'/shared/style.xslt',/wsdl has the wrong extension/],
  [{wsdl_xslt:{mode:'on',source:file}},'/shared/service.wsdl',/wsdl_xslt has the wrong extension/],
  [{wsdl:{kind:'file',source:{kind:'verified_delivery',artifact_id:'artifact',upload_operation_id:'bad-id'}}},
   '/shared/service.wsdl',/Verified upload operation is missing/],
 ]){
  const parameters=call();
  parameters.parameters.soap.connection={name:'Example',...connection};
  let steps=0;
  const drivers=support.nodeApplyDriverFactory({operation:{parameters},
   resolveStorageSource:async ref=>({verified:true,kind:'storage',server_source_ref:ref,destination}),
   verifiedUploads:()=>[],onRecord:async()=>{steps++;throw Error('reached connection');}});
  await assert.rejects(drivers.beforeTarget({deadline:Date.now()+1000}),error);
  assert.equal(steps,Number(error.source==='reached connection'));
 }
});

test('SOAP preflight rejects a missing group field with the available input names',()=>{
 const {soap}=call().parameters;
 soap.request={kind:'group_by_id',group_field:'Missing'};
 assert.throws(()=>validateSoapInputFields({soap},[{name:'OrderId',type:'string'}]),/unknown SOAP input field Missing; available fields: OrderId/);
 soap.request.group_field='OrderId';
 assert.doesNotThrow(()=>validateSoapInputFields({soap},[{name:'OrderId',type:'string'}]));
});

test('SOAP rejects group_by_id without group_field before dispatching the wizard',()=>{
 const r=call();
 r.inputs=[{source:{...ref,node_id:'input'},input:0,output:0}];
 r.parameters.soap.request={kind:'group_by_id'};
 assert.throws(()=>admit(r),/group_by_id requires request.group_field/);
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
  assert.throws(()=>admit(r),new RegExp(key+'.*unsupported','i'));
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
 assert.throws(()=>admit(r),/SOAP 1\.2.*libxml2 3004/);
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
 assert.ok(result.error.includes(error),result.error);
 assert.equal(await page.locator('#operation').getAttribute('aria-checked'),'true');
 assert.equal(await page.locator('#msgbox').isVisible(),false);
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
 assert.match(node.toString(),/String\/Integer ID и смежные строки/);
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
  assert.throws(()=>admit(r),/headers are unsupported/);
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
 assert.equal(validate(soapRequestReadback({node:ref,phases,operation_id:'soap-test'})).valid,true);
 const advanced=advancedSettings();
 Object.assign(configuration,advanced);
 const readback=soapRequestReadback({node:ref,phases,operation_id:'soap-test'});
 assert.deepEqual(readback.response,advanced.response);
 assert.deepEqual(readback.diagnostics,advanced.diagnostics);
 assert.equal(validate(readback).valid,true);
 assert.equal(readback.comment,'**Sum**');
 assert.equal(readback.log_row_count,true);
 assert.throws(()=>soapRequestReadback({node:ref,phases,operation_id:'other'}),/receipt differs/);
 configuration.node_context={...ref,node_id:'another'};
 assert.throws(()=>soapRequestReadback({node:ref,phases,operation_id:'soap-test'}),/owner differs/);
});

test('SOAP admits HTTP WSDL URLs through the legacy spelling',()=>{
 const r=call();
 r.parameters.soap.connection.wsdl_url='http://example.com/service?wsdl';
 assert.doesNotThrow(()=>admit(r));
});

test('SOAP dump destination is confined to the selected exports directory',()=>{
 for(const path of ['/elsewhere/dump','/shared/dump/','/shared/%encoded','/shared/ space']){
  const r=call();
  r.parameters.soap.diagnostics={request_dump:{mode:'directory',directory_path:path}};
  assert.throws(()=>admit(r),/request_dump\.directory_path/);
 }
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
 await assert.rejects(run({id:'raw'},soap),{message:'SOAP step action must not contain connection secrets'});
 await assert.rejects(readFile(join(directory,'execution-events.jsonl'),'utf8'),{code:'ENOENT'});
 const settings=soapConfigureSettings(soap);
 assert.deepEqual(settings.connection.operation_auth,{mode:'basic',username:'lab-user'});
 assert.equal(soap.connection.operation_auth.secret,'Configure-Pass-51ab');
 assert.equal((await run({id:'clean'},settings)).verified,true);
 assert.doesNotMatch(await readFile(join(directory,'execution-events.jsonl'),'utf8'),/Configure-Pass-51ab/);
});

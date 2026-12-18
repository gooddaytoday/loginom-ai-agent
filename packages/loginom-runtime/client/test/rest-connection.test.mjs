import test from 'node:test';
import assert from 'node:assert/strict';
import {restConnectionCapability,makeRestConnectionCode} from '../lib/rest-connection.mjs';
import vm from 'node:vm';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,samePlacementGraph} from '../lib/node-placement.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {journalCopy} from '../lib/execution-journal.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {runRestStep} from '../lib/rest-step.mjs';
import {createRestRequestNodeSupport} from '../lib/rest-request-node.mjs';

test('REST journals redacted headers and outcomes while preserving live values',async t=>{
 const referer='https://example.invalid/catalog?code=EUR';
 const headers=[{name:'Referer',value:referer}];
 const output={verified:true,referer};
 const masked='https://example.invalid/catalog?code=%5Bredacted%5D';
 const prepareError='REST step was not durably prepared';
 const outcomeError='REST step outcome was not durably preserved';
 for(const [name,phase,error] of [
  ['default journal'],
  ['session redactor'],
  ['altered action','node_step_prepared',prepareError],
  ['altered outcome','node_step_completed',outcomeError],
 ])await t.test(name,async()=>{
  const redactor=name==='session redactor'?createRedactor(['catalog']):undefined;
  const events=[];
  let browserCalls=0;
  const run=runRestStep({
   operation:{id:'referer'},receiptOptions:()=>({}),
   onRecord:async event=>{
    if(phase===event.phase){
     if(event.action)event.action.headers[0].value='changed';
     if(event.outcome)event.outcome.output.verified=false;
    }
    const recorded=redactor?redactor.redact(event,{preserveJsonText:true}):journalCopy(event);
    events.push(recorded);
    return recorded;
   },
   execute:async()=>{
    browserCalls++;
    return {status:'SUCCEEDED',operation_id:'referer:n1',action_key:'node.rest.configure.internal',
     cleanup_complete:true,output};
   },
  },{document_id:'doc',workflow_ref:{workflow_id:'flow'},deadline:Date.now()+1000},'configure',parameters=>{
   assert.equal(parameters.headers[0].value,referer);
   return 'async()=>({})';
  },{headers},{redactor});
  if(error)await assert.rejects(run,{message:error});
  else assert.equal(await run,output);
  assert.equal(browserCalls,phase==='node_step_prepared'?0:1);
  if(!error){
   assert.deepEqual(events.map(event=>event.phase),['node_step_prepared','node_step_completed']);
   const expected=redactor?masked.replace('catalog','[redacted]'):masked;
   assert.equal(events[0].action.headers[0].value,expected);
   assert.equal(events[1].outcome.output.referer,expected);
   assert.doesNotMatch(JSON.stringify(events),/EUR/);
  }
 });
});

const cases={reuse:'D88 reuses the confirmed existing REST service reference without another palette drag',render_wait:'REST waits for the created connection port to render without repeating the drag',wrongref:'REST rejects a rendered port belonging to another node type',refresh:'REST refreshes its loaded empty palette once, then waits for rows before one drag',refresh_foreign:'REST refuses refreshing a palette after its workflow owner changes',refresh_populated:'REST does not refresh a palette that already contains tree rows',mime:'REST explicitly writes and rereads the saved allowed response Content-Type',mime_stale:'REST refuses an allowed response Content-Type that did not persist',input:'a retained visible REST container cannot authorize filling its zero-sized input',parameter:'REST waits for the added parameter type before checking string bindings',palette:'REST waits for the newly expanded palette item before its single drag',animation:'REST does not start a drag from a hit-testable row inside its native tree animation',expander:'REST expands the moving connection tree with one stable locator click',confirm:'REST confirms one owned active-connection deactivation',foreign:'REST refuses a deactivation question belonging to another connection tree'};
Object.assign(cases,{reuse_hidden_controls:'D88 reveals a reference through its rendered body when its hover controls are absent',reuse_foreign:'D88 refuses a different requested service before changing its settings',reuse_module:'D88 refuses a reference whose source belongs to another module',reuse_changed:'D88 refuses a service edge changed during persisted readback',reuse_ambiguous:'D88 refuses ambiguous existing service edges',reuse_incomplete:'D88 refuses an incomplete graph before reference navigation',placement_below:'REST finds a free visible drop when its preferred row is below the canvas',placement_scrolled:'REST places one connection inside a zoomed translated and scrolled canvas',placement_full:'REST refuses an unconfirmed crowded-canvas reveal without starting a drag'});
Object.assign(cases,{placement_native:'serialized REST capability reveals real free space using bounded native outline zoom',placement_crowded:'REST reveals bounded model space on a crowded canvas before its sole connection drag',placement_changed:'REST refuses a changed graph after connection placement navigation',placement_unknown:'REST retains uncertainty after an unconfirmed viewport gesture',placement_still_full:'REST bounds settled viewport passes and never drags onto a still crowded canvas',placement_late_changed:'REST rechecks the graph after waiting for its connection palette item',placement_hidden:'REST refuses a connection drop when navigation cannot reveal model space'});
Object.assign(cases,{placement_reselect:'D28 J2 reselects a free visible connection point after zoom with overflow y843 and zero native scroll'});
Object.assign(cases,{placement_dense:'D28 connection searches a narrow visible gap before unreachable overflow'});
cases['placement_still_full:sensitive']='REST checkpoints a saved connection without exposing credentials';
cases['placement_still_full:code']='REST node apply journals a connection URL without its authorization code';
Object.assign(cases,{placement_before_drag:'REST checkpoints its unchanged graph when free space disappears before drag'});
Object.assign(cases,{plain_label:'plain GET waits for buffered native URL and label changes before saving without parameter edits'});
for(const stage of ['placement_still_full','placement_before_drag'])for(const fault of ['changed','incomplete','busy','owner'])
 cases[stage+':'+fault]='REST refuses '+stage+' checkpoint with '+fault+' graph or owner';
for(const method of ['POST','PUT','PATCH','DELETE'])cases['c1_'+method]='C1 saves and independently rereads native '+method+' and request Content-Type';
for(const mime of ['text/plain','application/xml'])cases['c5_request_'+mime]='C5 persists request MIME '+mime;
for(const mime of ['text/plain','*/*'])cases['c5_response_'+mime]='C5 persists response MIME '+mime;
const authModes={
 basic:'Basic',user_password:'Имя пользователя и пароль',oauth:'Токен OAuth',
 client_cert_files:'Файлы сертификата клиента',cert_store:'Сертификат клиента из хранилища',unknown:'Неизвестный режим'
};
for(const auth of Object.keys(authModes))cases['reuse_exchange_'+auth]='REST reuses an existing connection with '+auth;
for(const method of ['POST','PUT','PATCH'])
 cases['reuse_exchange_user_password:'+method]='REST closes an inactive '+method+' without a body before editing settings';
cases['reuse_exchange_basic:POST']='REST closes an active connection on early refusal and reports deactivation';
cases['reuse_exchange_oauth:PUT']='REST keeps uncertainty when closing the unedited wizard fails';
cases['reuse_exchange_user_password:foreign_owner']='REST leaves a foreign connection wizard open on early refusal';
cases.missing_card='REST returns to the workflow when a saved card is missing';
for(const [scenario,title]of Object.entries(cases))test(title,async()=>{
 const [stage,variant]=scenario.split(':');
 const missingBody=['POST','PUT','PATCH'].includes(variant);
 const missingCard=stage==='missing_card',closeFailed=missingBody&&stage==='reuse_exchange_oauth';
 const foreignOwner=variant==='foreign_owner';
 const codeInName=variant==='code';
 const sensitiveCheckpoint=variant==='sensitive'||codeInName,fault=sensitiveCheckpoint?undefined:variant;
 const reusing=stage.startsWith('reuse'),c1=stage.startsWith('c1_');
 const tracksWizard=reusing||missingCard||stage==='foreign';
 const auth=stage.startsWith('reuse_exchange_')?stage.slice('reuse_exchange_'.length):null;
 const extended=auth!==null,numberedDialog=auth==='basic';
 const mode=numberedDialog?'segments':'replace';
 let timeout='3000',method=missingBody?variant:extended?'POST':'GET',requestType='text/plain';
 const prefix='MF;TF-1',fields=prefix+';WizardModelConnectionForm;ConnectionWizard;';
 const checkpointName=codeInName?'Echo https://example.invalid/callback?code=fixture-code':'Echo Bearer ~fixture-label';
 const item=prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль>'+(sensitiveCheckpoint?checkpointName:'Echo')+';TreeText';
 let urlPoints=0,tileReads=0,fills=0,visibleChecks=0,parameterReads=0,queryFills=0,palettePoints=0,added=false,label='REST-сервис',url='',paramName='param0',lastSelector='';
 let nativeUrl='',nativeLabel='REST-сервис',pendingUrl=false,pendingLabel=false;
 const settleFields=()=>{if(pendingUrl){nativeUrl=url;label='REST: '+url;pendingUrl=false;}if(pendingLabel){nativeLabel=label;pendingLabel=false;}};
 if(reusing||stage==='foreign'){label='Echo';url='https://httpbin.org/anything';paramName='Key';added=true;}
 if(sensitiveCheckpoint){
  label=checkpointName;url='https://demo:fake-pass@example.invalid/service?code=fake-code#fake-fragment';
  paramName='Key';added=true;
 }
 if(extended){
  label='Echo '+({user_password:'Basic dGVzdC1sYWJlbA==',oauth:'token=fake-label'}[auth]??'Bearer mock~label');
  if(numberedDialog)paramName='api_key';
  url='https://demo:fake-pass@example.invalid/'+(numberedDialog?'service':':Key')+'?code=fake-code&token=fake-token&apikey=fake-api&keep=ok#fake-fragment';
 }
 let held=false,dragMoves=0,downCount=0,upCount=0,expanded=stage!=='expander',expansions=0;
 let opening=false,confirmations=0,rejectedDialogWaits=0,responseType='application/json',responseFills=0,wizardCloses=0,referenceReads=0;
 let screen='workflow',wizardOpen=false,closePending=false,discardClicks=0,closeConfirmations=0,ownerDisposals=0;
 const askToClose=variant!=='PATCH';
 const closeYes='msgbox-2;tlb;yes';
 const listTid=prefix+';ConnectionsViewWizard;cntTile;ListView;tbl';
 const closeWizard=()=>{wizardOpen=false;closePending=false;screen='connections';};
 let refreshes=0,paletteReads=0,navigationCalls=0,navigated=false,nativeScale=stage==='placement_reselect'?0.4240976183724846:1,outline=false,zoomClicks=0,vendorRestores=0;
 let checkpointPending=false,checkpointReads=0;
 const workflow={workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix,navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Сценарий'}]};
 const placementGraph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,
  nodes:[{ref:{document_id:'doc',workflow_id:'flow',node_id:'existing'},type:'programming.javascript',locked:false,position:{x:64,y:1500},dom_epoch:1}],links:[]};
 const serviceModel={__ObjectId:{Module:'native-module',Instance:17}},connectionsTree={};
 const sourceTree={constructor:{name:'ConnectionTreeNode'},ParentNode:stage==='reuse_module'?{}:connectionsTree,FConnectionNode:serviceModel};
 const sourceDiagram={FNodes:{FCollection:[{FGuid:'saved-reference',FIconCls:'bg-vendor-icon-restclientconnection',FCell:{}}]},FmxGraph:{view:{getState:()=>({shape:{node:{getAttribute:()=>prefix+';Graph;↶Echo'}}})}}};
 const sourceController={FController:{constructor:{name:'ModelForm'},FDiagram:sourceDiagram},Node:{data:{node:sourceTree}}};
 const sourceScope=vm.createContext({bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:sourceController})}}}}}}}});
 const sourceRead=(fn,arg)=>vm.runInContext('('+fn.toString()+')',sourceScope)(arg);
 const serviceEdge={tid:prefix+';Graph;↶Echo|Output_Connection-0|REST|Input_Connection-0',source:'saved-reference',target:'rest',output:'connection:0',input:'connection:0'};
 let serviceGraphReads=0,referenceMoves=0;
 if(reusing){placementGraph.nodes=[{ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'},type:'integration.rest_request'},{ref:{document_id:'doc',workflow_id:'flow',node_id:'saved-reference'},type:'bg-vendor-icon-restclientconnection'}];placementGraph.rest_connection_links=[serviceEdge,...(stage==='reuse_ambiguous'?[{...serviceEdge,source:'other'}]:[])];if(stage==='reuse_incomplete')placementGraph.complete=false;}
 const recoveryWorkflow={},recoveryTree={id:'palette',isConnected:true,getBoundingClientRect:()=>({width:270,height:597}),querySelector:()=>stage==='refresh_populated'?{}:null};
 const recoveryForm={contains:e=>e===recoveryTree};
 const recoveryDocument={querySelectorAll:selector=>selector==='[data-tid='+JSON.stringify(prefix+';ModelForm')+']'?[recoveryForm]:selector==='[data-tid='+JSON.stringify(prefix+';ModelForm;pnlConnections;tree')+']'?[recoveryTree]:[]};
 const recoveryPreparation={document:recoveryDocument,id:'doc'};
 class ModelForm{}
 const recoveryScope={document:recoveryDocument,__loginomDockPreparationV1:recoveryPreparation,
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:{data:{node:stage==='refresh_foreign'?{}:recoveryWorkflow}},FController:new ModelForm()}})}}}}}}},
  Ext:{getCmp:()=>({el:{dom:recoveryTree},getStore:()=>({getRoot:()=>({data:{loaded:true,expanded:true},childNodes:[{}]})}),refresh:()=>{refreshes++;}})}};
 const form=prefix+';ConnectionsViewWizard',root={isConnected:true},tree={},connection={ParentNode:stage==='foreign'?{}:tree},wizardNode={ParentNode:connection};
 const message='msgbox'+(numberedDialog?'-1':'')+';tlb;';
 const confirmation=numberedDialog||['confirm','foreign'].includes(stage);
 const controls=Object.fromEntries(Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'}).map(([key,textContent])=>[message+key,{id:key,textContent,checkVisibility:()=>true,isConnected:true,getAttribute:()=>message+key}]));
 const nodeElement={id:'connection',textContent:extended?label:'Echo'},wizardElement={id:'wizard',textContent:'Настройка'};
 const dialog={id:'question',isConnected:true,checkVisibility:()=>true,innerText:'Loginom 7.4.2 Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет',contains:e=>Object.values(controls).includes(e),querySelectorAll:()=>Object.values(controls)};
 class ConnectionsViewWizard{constructor(){this.FView={el:{dom:root}};}}
 const controller={FController:new ConnectionsViewWizard(),Node:{data:{node:tree}}};
 const native=new Map([[dialog.id,{el:{dom:dialog}}],[nodeElement.id,{el:{dom:nodeElement},_node:{data:{node:connection}}}],[wizardElement.id,{el:{dom:wizardElement},_node:{data:{node:wizardNode}}}],...Object.values(controls).map(e=>[e.id,{el:{dom:e},disabled:false}])]);
 const scope=vm.createContext({bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}},Ext:{getCmp:id=>native.get(id)},document:{querySelectorAll:s=>s==='.x-window'?[dialog]:s.startsWith('[data-tid^=')?[nodeElement,wizardElement]:s==='[data-tid='+JSON.stringify(form)+']'?[root]:Object.entries(controls).filter(([tid])=>s==='[data-tid='+JSON.stringify(tid)+']').map(([,e])=>e)}});
 const nativeRead=(fn,arg)=>vm.runInContext('('+fn.toString()+')',scope)(arg);
 const previous={document:globalThis.document,innerWidth:globalThis.innerWidth,innerHeight:globalThis.innerHeight};
 globalThis.innerWidth=1280;globalThis.innerHeight=800;
 const locator=(selector,input=false)=>({
  count:async()=>{
   if(selector.startsWith('.x-mask'))return closePending||stage==='foreign'&&opening?1:0;
   return selector.includes('pedTimeOut')?(extended?1:0):stage==='reuse_hidden_controls'&&selector.includes(';ReferenceInfo')&&!referenceMoves?0:selector==='.x-window:visible'?(closePending||opening&&!confirmations?1:0):selector.includes('pnlConnections;headercontainer;text_Root>Текущий_модуль>')&&!expanded?0:1;
  },
  hover:async()=>{assert.ok(selector.includes(';NodesControls'));if(stage==='reuse_hidden_controls'&&!referenceMoves)throw Error('NodesControls is not rendered before body hover');},
  click:async()=>{if(selector.includes('btnShowOutline')){outline=!outline;return;}if(selector.includes('bg-workflow-outline-toolbar')){nativeScale=stage==='placement_reselect'?Math.max(0.3855432894295314,nativeScale/1.1):nativeScale/1.1;zoomClicks++;if(stage==='placement_reselect')navigated=true;return;}assert.ok(selector.includes(';TreeExpander'));expanded=true;expansions++;},
  getAttribute:async()=> 'Уменьшить масштаб',waitFor:async()=>{},
  locator:child=>child==='input'?locator(selector,true):locator(selector+' '+child),
  // This is the observed Ext failure: its container claims visibility before
  // the actual input has a usable rectangle. Neither may cause a fill.
  isVisible:async()=>{visibleChecks++;
   if(tracksWizard){
    if(selector.includes(listTid))return screen==='connections'&&!wizardOpen;
    if(selector.includes(';ModelForm;cmpDiagram'))return screen==='workflow';
    if(input&&selector.includes('pedURL'))return wizardOpen;
   }
   if(selector.includes('bg-workflow-outline-toolbar'))return outline;if(stage.startsWith('refresh')&&selector==='[data-tid='+JSON.stringify(prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль;TreeText')+']')return refreshes>0&&++paletteReads>=3;return !(input&&selector.includes('pedURL')&&opening&&!confirmations);},
  inputValue:async()=>{
   if(selector.includes('fldLabel'))return label;
   if(selector.includes('pedURL'))return url;
   if(selector.includes('pedVerb'))return method;
   if(selector.includes('pedRequestContentType'))return requestType;
   if(selector.includes('pedResponseContentType'))return stage==='mime_stale'&&wizardCloses>0?'application/json':responseType;
   if(selector.includes('pedTimeOut'))return timeout;
   if(selector.includes('pedFieldType'))return extended?(mode==='segments'?'Добавление сегментов':'Замена'):'Строка запроса';
   if(selector.includes('txtAuth'))return authModes[auth]??'Не требуется';
   assert.ok(!selector.includes('AuthModalWindow'));
   throw Error('Unexpected input value read');
  },
  evaluateAll:async(fn,workflowLabel)=>{
   if(selector==='.x-window:visible'){
    const yes={textContent:'Да',getAttribute:()=>closeYes};
    return fn(closePending?[{innerText:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет',querySelectorAll:()=>[yes]}]:[]);
   }
   if(selector.includes('ListViewForm'))return [prefix+';ListViewForm;cntTile;ListView;headercontainer;title_'+(workflowLabel?'workflow':'connections')];
   if(selector.includes('ConnectionsViewWizard')&&selector.includes('title_'))return missingCard?[]:++tileReads===1&&!tracksWizard&&!sensitiveCheckpoint?[]:[{tid:prefix+';ConnectionsViewWizard;cntTile;ListView;headercontainer;title_0',name:label}];
   if(selector.includes('pnlConnections'))return expanded?[item]:[];
   if(selector.includes('colName_')){
    if(!added)return [];
    assert.ok(selector.includes('grdParams;tbl'));
    return ++parameterReads===1?[{name:'1',tid:fields+'colName_1',type:'not materialized'}]:[{name:paramName,tid:fields+'colName_'+paramName,type:extended?'Целый':'Строковый'}];
   }
   throw Error('Unexpected inventory');
  },
  evaluate:async(fn,arg)=>{
   lastSelector=selector;
   if(selector.includes('pedIgnoreCertificateErrors'))return extended;
   if(fn.toString().includes('control.value')){
    const element={id:'field'},value=selector.includes('pedURL')?(stage==='plain_label'?nativeUrl:url):(stage==='plain_label'?nativeLabel:label);
    return vm.runInNewContext('('+fn.toString()+')',{Ext:{getCmp:()=>({el:{dom:element},value,lastValue:value})}})(element,arg);
   }
   if(stage==='placement_late_changed'&&navigated&&selector.includes(item))placementGraph.nodes[0].position.x++;
   if(selector.includes('cmpDiagram')){
    if(!stage.startsWith('placement_'))return {x:500,y:400};
    const box=['placement_reselect','placement_dense'].includes(stage)?{x:324,y:100,right:1274,bottom:794,width:950,height:694}:{x:300,y:100,right:850,bottom:400,width:550,height:300};
    const occupied=stage==='placement_reselect'?[{left:324,right:navigated?940:1082,top:100,bottom:100+1928*nativeScale-128-.01,width:navigated?616:758,height:694}]:stage==='placement_native'?[{left:300,right:300+550*nativeScale,top:100,bottom:100+300*nativeScale,width:550*nativeScale,height:300*nativeScale}]:(['placement_full','placement_still_full','placement_hidden'].includes(stage)||stage==='placement_before_drag'&&palettePoints>0||['placement_crowded','placement_changed','placement_unknown','placement_late_changed','placement_before_drag'].includes(stage)&&!navigated)?[{left:300,right:850,top:100,bottom:400,width:550,height:300}]:[];
    if(reusing){assert.equal(downCount,0);assert.equal(upCount,0);assert.equal(queryFills,0);if(['reuse','reuse_hidden_controls'].includes(stage)){assert.equal(result.verified,true,result.error);assert.equal(result.connection.reference_node_id,'saved-reference');assert.equal(serviceGraphReads,2);}else{assert.equal(result.verified,false);assert.match(result.error,/requested connection differs|source owner differs|connection changed|connection is ambiguous|complete owned graph/);}return;}
  if(stage==='placement_dense')occupied.push({left:324,right:700,top:100,bottom:794,width:376,height:694},{left:950,right:1274,top:100,bottom:794,width:324,height:694});
    const element={scrollLeft:stage==='placement_scrolled'?180:0,scrollTop:stage==='placement_scrolled'?350:0,getBoundingClientRect:()=>box,querySelectorAll:()=>occupied.map(r=>({getBoundingClientRect:()=>r})),contains:()=>false};
    if(stage==='placement_reselect')for(const key of ['scrollLeft','scrollTop'])Object.defineProperty(element,key,{get:()=>0,set:()=>{}});
    const graph={container:element,view:{scale:stage==='placement_reselect'?(navigated?0.3855432894295314:0.4240976183724846):stage==='placement_native'?nativeScale:stage==='placement_scrolled'?0.75:1,translate:stage==='placement_reselect'?{x:0,y:0}:{x:-40,y:-20}}};
    const result=vm.runInNewContext('('+fn.toString()+')',{innerWidth:1280,innerHeight:800,document:{elementFromPoint:()=>element},bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FmxGraph:graph}}}})}}}}}}}})(element,arg);
    if(fn.toString().includes('const free=')&&result===null&&navigated
     &&(stage==='placement_still_full'&&navigationCalls===3||stage==='placement_before_drag'&&palettePoints>0))checkpointPending=true;
    if(result&&!Array.isArray(result)&&result.viewportWidth===undefined)assert.ok(result.x>=box.x+8&&result.x<box.right-8&&result.y>=box.y+8&&result.y<box.bottom-8);
    return result;
   }
   const zero=input&&selector.includes('pedURL')&&++urlPoints%2===1||selector.includes(item)&&++palettePoints===1&&stage!=='animation';
   const element={getBoundingClientRect:()=>({x:100,y:100,width:zero?0:100,height:zero?0:24}),
    getAttribute:()=>JSON.parse(selector.slice(10,-1)),closest:selector=>selector==='[data-tid]'?element:selector==='.x-tree-animator-wrap'&&stage==='animation'&&lastSelector.includes(item)&&palettePoints===1?{}:null,contains:()=>false,classList:{contains:()=>false}};
   globalThis.document={elementFromPoint:()=>element};
   return fn(element);
  },
  fill:async value=>{
   if(selector.includes('pedTimeOut')){timeout=value;return;}
   if(selector.includes('pedRequestContentType')){requestType=value;return;}
   if(selector.includes('pedResponseContentType')){responseFills++;responseType=value;return;}
   if(selector.includes('pedURL')){assert.equal(urlPoints,4);url=value;pendingUrl=stage==='plain_label';fills++;if(stage==='input')throw Error('fixture stopped after the sole reachable fill');return;}
   if(selector.includes('fldLabel')){label=value;pendingLabel=stage==='plain_label';return;}
   assert.ok(selector.includes('celleditor'));queryFills++;if(stage==='parameter')throw Error('fixture stopped after the typed parameter editor');paramName=value;
  },
  press:async()=>{},
 });
 const page={locator,mouse:{click:async()=>{
   if(tracksWizard){
    if(lastSelector.includes('"module"'))screen='module';
    if(lastSelector.includes('btnConfigConnection')&&(!confirmation||confirmations)){wizardOpen=true;screen='wizard';}
    if(lastSelector.includes(message+'yes')){wizardOpen=true;screen='wizard';}
    if(lastSelector.includes(';WizardModelConnectionForm;btnClose')){
     discardClicks++;
     if(closeFailed)throw Error('fixture lost the close click');
     if(askToClose)closePending=true;
     else closeWizard();
    }
    if(lastSelector.includes(closeYes)){closeConfirmations++;closeWizard();}
    if(lastSelector.includes(';WizardModelConnectionForm;btnDone'))closeWizard();
   }
   if(lastSelector.includes('pedVerb;ValueControl;boundlist;'))method=stage.startsWith('c5_request_')?'POST':stage.slice(3);if(lastSelector.includes(';ReferenceInfo'))sourceController.FController.constructor.name='ConnectionsViewWizard';if(lastSelector.includes('pnlVendorsContainer;p.h;p.t'))vendorRestores++;if(lastSelector.includes(';WizardModelConnectionForm;btnDone')){if(stage==='plain_label')settleFields();wizardCloses++;}if(lastSelector.includes('btnAdd'))added=true;if(lastSelector.includes('btnConfigConnection')&&confirmation&&!confirmations)opening=true;if(lastSelector.includes(message+'yes')){confirmations++;assert.equal(confirmations,1);}},dblclick:async()=>{
   if(lastSelector.includes('title_connections'))screen='connections';
   if(lastSelector.includes('title_workflow'))screen='workflow';
  },
  move:async()=>{if(!held&&reusing)referenceMoves++;if(held){dragMoves++;}},
  down:async()=>{assert.equal(palettePoints,2);if(stage==='palette')throw Error('fixture stopped before the sole palette drag');held=true;downCount++;},
  up:async()=>{held=false;upCount++;}},waitForTimeout:async()=>{
   if(stage==='plain_label')settleFields();
   if(stage==='refresh_populated')throw Error('fixture stopped while waiting for existing rows');
   if(stage==='foreign'&&opening){rejectedDialogWaits++;throw Error('fixture stopped while waiting on the rejected dialog');}
  },
  evaluate:async(fn,arg)=>{
   const code=fn.toString();if(reusing&&(code.includes('REST connection reference changed')||code.includes('REST reference source owner differs')||code.includes('actual=b.node.FConnectionNode')))return sourceRead(fn,arg);if(code.includes('packageNode=false')&&checkpointPending&&fault==='owner')return false;
   if(foreignOwner&&code.includes('b.wizard'))return sourceRead(fn,arg);
   if(code.includes('Prepared graph document changed'))return structuredClone(placementGraph);if(code.includes('FNodes.FCollection.map'))return [{id:'existing',y:stage.startsWith('placement_')?1500:100}];
   if(code.includes('connection palette owner changed'))return vm.runInNewContext('('+code+')',recoveryScope)(arg);
   if(code.includes('q.dialog.isConnected')||code.includes('q.yes.getAttribute'))return nativeRead(fn,arg);
   if(typeof fn==='string')return vm.runInNewContext(fn,{URL,URLSearchParams});
   if(code.includes('Unexpected graph additions')){assert.equal(dragMoves,1);assert.equal(downCount,1);assert.equal(upCount,1);if(['render_wait','wrongref'].includes(stage)){
    const graph={FNodes:{FCollection:[{FGuid:'existing'},{FGuid:'rest-reference',FPorts:[{FCollection:[{FCell:{}}]}]}]},FmxGraph:{view:{getState:()=>++referenceReads<3?null:{shape:{node:{getAttribute:()=>stage==='wrongref'?'node;Output_Table-0':'node;Output_Connection-0'}}}}}};
    return vm.runInNewContext('('+code+')',{bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:graph}}})}}}}}}}})(arg);
   }return {node_id:'rest-reference'};}
   return true;
  },evaluateHandle:async(fn,arg)=>{
   if(reusing&&fn.toString().includes('Prepared workflow is unavailable'))return {module:{FConnectionsNode:connectionsTree},dispose:async()=>{}};
   if(foreignOwner&&fn.toString().includes('return {wizard:c.FController,node:')){
    sourceController.FController={FModelNode:serviceModel};
    sourceController.Node.data.node={ParentNode:sourceTree};
    const handle=sourceRead(fn,arg);
    sourceController.FController={FModelNode:serviceModel};
    return {...handle,dispose:async()=>{ownerDisposals++;}};
   }
   if(reusing&&fn.toString().includes('return {wizard:c.FController,node:'))return {node:{FConnectionNode:stage==='reuse_foreign'?{__ObjectId:{Module:'native-module',Instance:18}}:serviceModel},dispose:async()=>{ownerDisposals++;}};
   if(stage.startsWith('refresh')&&fn.toString().includes('Prepared workflow is unavailable'))return {p:recoveryPreparation,workflow:recoveryWorkflow,dispose:async()=>{}};
   if(!confirmation||!fn.toString().includes('Connection list owner differs')&&!fn.toString().includes('Connection deactivation question differs'))return {dispose:async()=>{}};
   return Object.assign(nativeRead(fn,arg),{dispose:async()=>{}});
  }};
 try{
  const task={deadline:Date.now()+10000,document_id:'doc',origin:'http://example.test',build:'7.4.2',
   workflow_ref:workflow,...(reusing?{existing_target:{document_id:'doc',workflow_id:'flow',node_id:'rest'}}:{}),
   connection:{...(stage.startsWith('c5_request_')?{method:'POST',request_content_type:stage.slice(11)}:{}),...(stage.startsWith('c5_response_')?{response_content_type:stage.slice(12)}:{}),name:'Echo',base_url:'https://httpbin.org/anything',...(c1?{method:stage.slice(3),...(stage==='c1_DELETE'?{}:{request_content_type:'application/json'})}:{}),...(['mime','mime_stale'].includes(stage)?{response_content_type:'text/html'}:{})},query_parameters:stage==='plain_label'?[]:[{name:'Key',field:'Key'}]};
  if(extended){
   task.origin='https://example.invalid';
   task.connection={name:label,...(numberedDialog&&!missingBody?{request_content_type:'application/vnd.lab+json',response_content_type:'application/xml',timeout_ms:7500}:{})};
   task.query_parameters=[{name:paramName,field:'Key'}];
   if(missingBody)task.connection.timeout_ms=7500;
   else task.body_field='Body';
  }
  if((c1&&stage!=='c1_DELETE')||stage.startsWith('c5_request_'))task.body_field='Body';
  if(sensitiveCheckpoint)task.connection={name:checkpointName};
  if(missingCard)task.connection={name:'Missing'};
  const result=['placement_native','placement_reselect'].includes(stage)?await vm.runInNewContext('('+makeRestConnectionCode(task)+')',{get document(){return globalThis.document;},innerWidth:1280,innerHeight:800})(page):await restConnectionCapability(page,task,async()=>{
   const graph=structuredClone(placementGraph);
   if(reusing&&++serviceGraphReads===2&&stage==='reuse_changed')graph.rest_connection_links=[];
   if(checkpointPending&&++checkpointReads===2){
    if(fault==='changed')graph.nodes[0].position.x++;
    if(fault==='incomplete')graph.complete=false;
    if(fault==='busy')graph.interaction_ready=false;
   }
   return graph;
  },async args=>{
   navigationCalls++;assert.ok(args.position.x>=64&&args.position.y>=64&&args.position.x<=10000&&args.position.y<=10000);
   assert.equal(downCount,0);await args.guard();
   if(stage==='placement_full')throw Error('REST connection: no free visible connection position');
   if(stage==='placement_unknown'){const e=Error('Lost viewport reply');e.placement_navigation_unverified=true;throw e;}
   navigated=true;placementGraph.nodes[0].dom_epoch++;
   if(stage==='placement_changed')placementGraph.nodes[0].position.x++;
   await args.guard();return {fully_visible:!['placement_hidden','placement_reselect'].includes(stage),zoom_steps:3,navigation_steps:[]};
  },nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,samePlacementGraph,{});
  if(stage.startsWith('c5_')){assert.equal(result.verified,true,result.error);assert.equal(wizardCloses,2);if(stage.startsWith('c5_request_'))assert.equal(result.connection.request_content_type,stage.slice(11));else assert.equal(result.connection.response_content_type,stage.slice(12));return;}
  if(c1){assert.equal(result.verified,true,result.error);assert.equal(result.connection.method,stage.slice(3));if(stage!=='c1_DELETE')assert.equal(result.connection.request_content_type,'application/json');return;}
  if(foreignOwner){
   assert.match(result.error,/connection wizard owner changed/);
   assert.equal(discardClicks,0);
   assert.equal(screen,'wizard');
   assert.equal(result.verified,false);
   assert.equal(result.cleanup_complete,false);
   assert.equal(result.effect_possible,true);
   assert.equal(ownerDisposals,1);
   return;
  }
  if(missingBody){
   assert.equal(result.verified,false);
   assert.match(result.error,/POST\/PUT\/PATCH requires body_field/);
   assert.equal(result.cleanup_complete,!closeFailed);
   assert.equal(result.effect_possible,closeFailed||confirmation);
   assert.equal(discardClicks,1);
   assert.equal(closeConfirmations,askToClose&&!closeFailed?1:0);
   assert.equal(wizardOpen,closeFailed);
   assert.equal(screen,closeFailed?'wizard':'workflow');
   assert.equal(ownerDisposals,1);
   assert.equal(timeout,'3000');
   assert.equal(requestType,'text/plain');
   assert.equal(responseFills,0);
   assert.equal(wizardCloses,0);
   assert.equal(downCount,0);
   if(variant==='POST')await verifyPublicConnectionRefusal(result,placementGraph,task);
   return;
  }
  if(missingCard){
   assert.match(result.error,/new connection requires base_url/);
   assert.equal(result.verified,false);
   assert.equal(result.cleanup_complete,true);
   assert.equal(result.effect_possible,false);
   assert.equal(discardClicks,0);
   assert.equal(screen,'workflow');
   return;
  }
  if(extended){
   if(['cert_store','unknown'].includes(auth)){
    assert.equal(result.verified,false);
    assert.match(result.error,/unsupported REST authentication mode/);
    assert.equal(wizardCloses,0);
    return;
   }
   assert.equal(result.verified,true,result.error);
   assert.equal(result.connection.reference_node_id,'saved-reference');
   assert.deepEqual(result.connection.query_parameters,[paramName]);
   assert.deepEqual(result.parameter_types,[{name:paramName,type:4}]);
   assert.equal(Object.hasOwn(result.connection,'parameter_types'),false);
   assert.equal(result.connection.url_mode,mode);
   assert.equal(result.connection.authentication,auth);
   assert.equal(result.connection.verify_server_certificate,false);
   assert.equal(result.connection.timeout_ms,numberedDialog?7500:3000);
   assert.match(result.connection.base_url,/example\.invalid\/(?:service|:Key)\?/);
   assert.match(result.connection.base_url,/keep=ok/);
   const events=[];
   const step=await runRestStep({operation:{id:'reuse'},receiptOptions:()=>({}),
    onRecord:async event=>{const recorded=journalCopy(event);events.push(recorded);return recorded;},
    execute:async()=>({status:'SUCCEEDED',operation_id:'reuse:n1',action_key:'node.rest.connection.internal',
     cleanup_complete:true,output:result})},task,'connection',makeRestConnectionCode,{connection:task.connection},{});
   assert.equal(step,result);
   for(const evidence of [result,...events])
    assert.doesNotMatch(JSON.stringify(evidence),/demo:|fake-|mock~label|dGVzdC1sYWJlbA==/);
   if(numberedDialog){
    assert.equal(confirmations,1);
    assert.equal(result.connection.request_content_type,'application/vnd.lab+json');
    assert.equal(result.connection.response_content_type,'application/xml');
   }
   return;
  }
  if(reusing){assert.equal(downCount,0);assert.equal(upCount,0);assert.equal(queryFills,0);if(['reuse','reuse_hidden_controls'].includes(stage)){assert.equal(result.verified,true,result.error);assert.equal(result.connection.reference_node_id,'saved-reference');assert.equal(serviceGraphReads,2);}else{assert.equal(result.verified,false);assert.match(result.error,/requested connection differs|source owner differs|connection changed|connection is ambiguous|complete owned graph/);}return;}
  if(stage==='placement_dense'){assert.equal(result.verified,true,result.error);assert.equal(navigationCalls,0);assert.equal(downCount,1);assert.equal(upCount,1);return;}
  if(stage==='placement_reselect'){
   assert.equal(result.verified,true,result.error);assert.equal(zoomClicks,2);assert.equal(outline,false);
   assert.equal(downCount,1);assert.equal(upCount,1);assert.equal(vendorRestores,1);
   assert.equal(result.placement_navigation.fully_visible,false,'the old overflow hint is still outside');
   assert.ok(Math.abs(result.placement_navigation.point.y-843.3274620201366)<.001);
   assert.equal(result.placement_navigation.view.scroll.y,0);return;
  }
  if(stage==='plain_label'){assert.equal(result.verified,true,result.error);assert.deepEqual(result.connection.query_parameters,[]);assert.equal(queryFills,0);return;}
  assert.equal(result.verified,['animation','expander','confirm','mime','refresh','render_wait','placement_below','placement_scrolled','placement_crowded','placement_native'].includes(stage),result.error);
  if(['animation','expander','confirm','mime','refresh','render_wait','placement_below','placement_scrolled','placement_crowded','placement_native'].includes(stage)){assert.equal(result.connection.reference_node_id,'rest-reference');assert.equal(result.cleanup_complete,true);}
  else if(['placement_changed','placement_unknown','placement_hidden','placement_late_changed'].includes(stage)){
   assert.match(result.error,['placement_changed','placement_late_changed'].includes(stage)?/Graph changed/:stage==='placement_unknown'?/Lost viewport reply/:/not fully visible/);
   assert.equal(navigationCalls,1);assert.equal(downCount,0);assert.equal(upCount,0);assert.equal(result.effect_possible,true);
   assert.equal(result.cleanup_complete,stage==='placement_hidden');
   if(stage==='placement_hidden'){
    assert.equal(vendorRestores,1,'settled placement refusal restores Components for the next encoder');
    assert.deepEqual(result.pre_target_checkpoint.graph,placementGraph);
    assert.equal(result.pre_target_checkpoint.connection.name,'Echo');
    assert.equal(result.pre_target_checkpoint.connection.base_url,'https://httpbin.org/anything');
   }else assert.equal(result.pre_target_checkpoint,undefined);
   return;
  }
  else if(['placement_still_full','placement_before_drag'].includes(stage)){
   if(fault){
    assert.match(result.error,fault==='owner'?/package, module or active tab changed/:/complete unchanged idle graph required/);
    assert.equal(result.cleanup_complete,false);assert.equal(result.pre_target_checkpoint,undefined);
    assert.equal(result.effect_possible,true);assert.equal(downCount,0);assert.equal(upCount,0);return;
   }
   assert.match(result.error,stage==='placement_still_full'?/no free visible connection position after navigation/:/no free visible connection position before drag/);
   assert.equal(navigationCalls,stage==='placement_still_full'?3:1);assert.equal(downCount,0);assert.equal(upCount,0);
   assert.equal(result.effect_possible,true);assert.equal(result.cleanup_complete,true);
   assert.deepEqual(result.pre_target_checkpoint.graph,placementGraph);
   const safeName=codeInName?'Echo https://example.invalid/callback?code=%5Bredacted%5D'
    :sensitiveCheckpoint?'Echo [redacted]':'Echo';
   assert.equal(result.pre_target_checkpoint.connection.name,safeName);
   assert.equal(result.pre_target_checkpoint.connection.base_url,sensitiveCheckpoint
    ? 'https://example.invalid/service?code=%5Bredacted%5D':'https://httpbin.org/anything');
   if(sensitiveCheckpoint)assert.doesNotMatch(JSON.stringify(result),/demo:|fake-|~fixture-label/);
   await verifyPublicConnectionRefusal(result,placementGraph,task);
   return;
  }
  else if(stage==='placement_full'){assert.match(result.error,/no free visible connection position/);assert.equal(downCount,0);assert.equal(upCount,0);return;}
  else if(stage==='wrongref'){assert.match(result.error,/New node is not a connection reference/);assert.equal(referenceReads,3);return;}
  else if(stage==='mime_stale'){assert.match(result.error,/saved connection readback differs/);assert.equal(responseFills,1);assert.equal(wizardCloses,1);assert.equal(result.cleanup_complete,false);assert.equal(result.effect_possible,true);return;}
  else if(stage==='refresh_foreign'){assert.match(result.error,/connection palette owner changed/);assert.equal(refreshes,0);assert.equal(downCount,0);return;}
  else if(stage==='refresh_populated'){assert.match(result.error,/fixture stopped while waiting for existing rows/);assert.equal(refreshes,0);assert.equal(downCount,0);return;}
  else if(stage==='foreign'){
   assert.match(result.error,/Pending connection wizard owner differs/);
   assert.equal(confirmations,0);
   assert.equal(rejectedDialogWaits,0);
   assert.equal(result.cleanup_complete,false);
   assert.equal(result.effect_possible,true);
   return;
  }
  else assert.equal(result.error,stage==='input'?'fixture stopped after the sole reachable fill':stage==='parameter'?'fixture stopped after the typed parameter editor':'fixture stopped before the sole palette drag');
  if(stage==='placement_native'){assert.ok(zoomClicks>0&&zoomClicks<=12);assert.equal(outline,false);assert.equal(downCount,1);assert.equal(upCount,1);}
  if(stage==='placement_crowded'){assert.equal(navigationCalls,1);assert.equal(downCount,1);assert.equal(upCount,1);}
  if(stage==='render_wait')assert.equal(referenceReads,3);
  if(stage==='expander')assert.equal(expansions,1);
  assert.equal(fills,1);assert.equal(urlPoints,['palette','animation','expander','confirm','mime','refresh','render_wait','placement_below','placement_scrolled','placement_crowded','placement_native'].includes(stage)?6:4);assert.ok(visibleChecks>0);
  if(stage==='refresh'){assert.equal(refreshes,1);assert.equal(paletteReads,3);assert.equal(downCount,1);assert.equal(upCount,1);}
  if(stage==='confirm')assert.equal(confirmations,1);
  if(stage==='mime'){assert.equal(responseFills,1);assert.equal(wizardCloses,2);assert.equal(result.connection.response_content_type,'text/html');}
  if(!['mime','mime_stale'].includes(stage)){assert.equal(responseFills,0);assert.equal(Object.hasOwn(result.connection??{},'response_content_type'),false);}
  if(stage==='parameter'){assert.equal(parameterReads,2);assert.equal(queryFills,1);}
  if(['palette','animation','expander'].includes(stage)){assert.equal(palettePoints,2);assert.equal(queryFills,1);}
 }finally{
  for(const [key,value]of Object.entries(previous))if(value===undefined)delete globalThis[key];else globalThis[key]=value;
 }
});

async function verifyPublicConnectionRefusal(connection,graph,task){
 const request={operation_id:'rest-no-space',contract_revision:'1.0.0',document_id:task.document_id,workflow_ref:task.workflow_ref,
  target:{kind:'new',type:'integration.rest_request',label:'Echo'},inputs:[{source:graph.nodes[0].ref,input:0,output:0}],mode:'request',
  parameters:{connection:task.connection,query_parameters:task.query_parameters},mappings:[],finish:'execute',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:60000,execute_ms:60000,total_ms:60000}};
 const checkpoint=connection.pre_target_checkpoint;
 const outcome={status:connection.effect_possible?'AMBIGUOUS':'NOT_APPLIED',action_key:'node.rest.connection.internal',action_revision:'1',operation_id:request.operation_id+':n1',
  phase:'connection',effect_possible:connection.effect_possible,cleanup_complete:connection.cleanup_complete,output:connection,
  error:{code:'REST_STEP_UNCONFIRMED',message:connection.error},trace:[]};
 const ok={verified:true,cleanup_complete:true,effect_possible:false},events=[];let calls=0;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},
  nodeApplyHandlers:createRestRequestNodeSupport({}).nodeApplyHandlers,
  onRecord:async e=>{const recorded=journalCopy(e);events.push(recorded);return recorded;},
  execute:async code=>{
   if(code.includes('"receipt_read":true'))return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',
    operation_id:request.operation_id,phase:'observed',effect_possible:false,error:null,trace:[],output:{state:'completed',receipt:outcome}};
   assert.ok(code.includes(JSON.stringify(task.connection.name)),'browser receives the original connection name');
   calls++;return checkpoint?{status:'SUCCEEDED',output:{value:outcome}}:vm.runInNewContext('('+code+')')({});
  },nodeTargetAdapterFactory:()=>({observe:async()=>structuredClone(graph),activateWorkflow:async()=>ok,
   verifyWorkflow:async()=>({...ok,status:'SUCCEEDED',document_id:task.document_id,workflow_ref:task.workflow_ref})}),
  nodeApplyDriverFactory:options=>({verifySource:async()=>ok,mapPorts:async()=>ok,verifyContinuation:async()=>true,
   openWizard:async()=>assert.fail('REST target must not be created'),finish:async()=>ok,finishGraph:async()=>ok,
   configureOutputs:async()=>ok,waitExecution:async()=>ok,readOutput:async()=>ok,
   beforeTarget:ctx=>runRestStep(options,{...ctx,document_id:task.document_id,workflow_ref:task.workflow_ref},'connection',
    checkpoint?makeRestConnectionCode:parameters=>'async()=>('+JSON.stringify({...connection,name:parameters.connection.name})+')',request.parameters,{})})});
 runtime.startNodeApply(request);
 const job=await runtime.waitNodeApply(request.operation_id,{timeoutMs:1000});
 const expectedStatus=!checkpoint&&connection.effect_possible?'FAILED':outcome.status;
 assert.equal(job.outcome?.status,expectedStatus,JSON.stringify(job));assert.equal(job.outcome.cleanup_complete,true);
 if(!checkpoint){
  assert.equal(job.outcome.effect_possible,connection.effect_possible);
  assert.equal(job.outcome.output.pending_phase,null);
  assert.equal(events.find(e=>e.phase==='node_step_completed').outcome.status,outcome.status);
  assert.equal(events.find(e=>e.phase==='node_phase_refused')?.receipt.status,expectedStatus);
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.doesNotThrow(()=>runtime.assertPreparationAllowed());
  assert.equal(calls,1);
  return;
 }
 const prepared=events.find(e=>e.phase==='node_apply_prepared');
 const stepPrepared=events.find(e=>e.phase==='node_step_prepared');
 assert.equal(prepared.request.parameters.connection.name,connection.pre_target_checkpoint.connection.name);
 assert.equal(stepPrepared.action.connection.name,connection.pre_target_checkpoint.connection.name);
 const completed=events.find(e=>e.phase==='node_step_completed');
 assert.equal(JSON.stringify(completed.outcome.output.pre_target_checkpoint),JSON.stringify(connection.pre_target_checkpoint));
 const release=await runtime.recover(request.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release-no-space'});
 assert.equal(release.status,'SUCCEEDED',JSON.stringify(release));assert.equal(release.output.original_outcome.output.node,null);
 const warning=release.output.original_outcome.output.warnings[0];
 assert.match(warning,/saved REST connection.*Echo.*remains/);
 assert.equal(/demo:|fake-|~fixture-label/.test(JSON.stringify([events,warning])),false,
  'neither the journal nor the release warning should contain saved credentials');
 assert.equal(runtime.hasUnsettledWork(),false);runtime.assertPreparationAllowed();assert.equal(calls,1);
}

// LAB-1611: a saved REST connection is labelled by its name or URL. A long
// label renders a palette TreeText wider than the clipping panel (x=108…715.81,
// panel ends at x=318); its full-element centre lies over the graph SVG and
// only the visible part hits, so the drag source must come from that part.
const wideLabel=async({visible=true}={})=>{
 const tid='module',root={},svg={},panel={},wrap={},calls=[];
 const el={getBoundingClientRect:()=>({x:108,y:226,left:108,top:226,right:715.81,bottom:244,width:607.81,height:18}),parentElement:wrap,
  closest:s=>s==='[data-tid]'?el:null,getAttribute:()=>tid,contains:n=>n===el};
 wrap.parentElement=panel;panel.parentElement=svg.parentElement=root;
 panel.getBoundingClientRect=()=>({x:0,y:100,left:0,top:100,right:318,bottom:700,width:318,height:600});
 const styles=new Map([[wrap,{overflowX:'visible',overflowY:'visible'}],[panel,{overflowX:'hidden',overflowY:'auto'}]]);
 const saved={document:globalThis.document,innerWidth:globalThis.innerWidth,innerHeight:globalThis.innerHeight,getComputedStyle:globalThis.getComputedStyle};
 Object.assign(globalThis,{document:{documentElement:root,elementFromPoint:(x,y)=>visible&&x>=108&&x<318&&y>=226&&y<244?el:svg},innerWidth:1280,innerHeight:800,getComputedStyle:a=>styles.get(a)});
 const locator=sel=>({count:async()=>sel.includes('x-mask')?0:1,evaluate:async fn=>fn(el),evaluateAll:async()=>[],isVisible:async()=>false,locator});
 const page={evaluateHandle:async()=>({dispose(){}}),evaluate:async()=>true,locator,waitForTimeout:ms=>new Promise(r=>setTimeout(r,Math.min(ms,5))),
  mouse:{click:async(x,y)=>{calls.push({x,y});throw Error('stop after first click');}}};
 const flow={workflow_id:'flow',tab_tid:'tab',prefix:'MF;TF-1',navigation_path:[{tid,label:'Module'},{tid:'flow',label:'Flow'}]};
 try{return {calls,result:await restConnectionCapability(page,{deadline:Date.now()+300,document_id:'doc',workflow_ref:flow,connection:{name:'https://example.test/a/very/long/rest/service/name',base_url:'https://example.test/'}})};}
 finally{for(const [key,value]of Object.entries(saved))if(value===undefined)delete globalThis[key];else globalThis[key]=value;}
};
test('REST clicks a control wider than its clipping panel inside its visible part',async()=>{
 const {calls,result}=await wideLabel();
 assert.equal(calls.length,1,JSON.stringify(result));
 assert.ok(calls[0].x>=108&&calls[0].x<318&&calls[0].y===235,JSON.stringify(calls[0]));
 assert.match(result.error,/stop after first click/);
});

test('REST times out on an unreachable control naming the wait it was in, without a click',async()=>{
 const {calls,result}=await wideLabel({visible:false});
 assert.deepEqual(calls,[]);
 assert.equal(result.verified,false);
 assert.match(result.error,/^REST connection: operation deadline exceeded while waiting for reachable module$/);
});

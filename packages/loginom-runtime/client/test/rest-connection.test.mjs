import test from 'node:test';
import assert from 'node:assert/strict';
import {restConnectionCapability,makeRestConnectionCode} from '../lib/rest-connection.mjs';
import vm from 'node:vm';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,samePlacementGraph} from '../lib/node-placement.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {runRestStep} from '../lib/rest-step.mjs';
import {createRestRequestNodeSupport} from '../lib/rest-request-node.mjs';

// D4c: the palette row slides with the accordion; only its settled centre may be pressed.
const cases={slide:'REST presses the connection palette row only after it stops sliding',reuse_outline:'REST reuses the linked service when the closed map of the scenario retains a copy of its controls',reuse:'D88 reuses the confirmed existing REST service reference without another palette drag',render_wait:'REST waits for the created connection port to render without repeating the drag',wrongref:'REST rejects a rendered port belonging to another node type',refresh:'REST refreshes its loaded empty palette once, then waits for rows before one drag',refresh_foreign:'REST refuses refreshing a palette after its workflow owner changes',refresh_populated:'REST does not refresh a palette that already contains tree rows',mime:'REST explicitly writes and rereads the saved allowed response Content-Type',mime_stale:'REST refuses an allowed response Content-Type that did not persist',input:'a retained visible REST container cannot authorize filling its zero-sized input',parameter:'REST waits for the added parameter type before checking string bindings',palette:'REST waits for the newly expanded palette item before its single drag',animation:'REST does not start a drag from a hit-testable row inside its native tree animation',expander:'REST expands the moving connection tree with one stable locator click',confirm:'REST confirms one owned active-connection deactivation',foreign:'REST refuses a deactivation question belonging to another connection tree'};
Object.assign(cases,{reuse_hidden_controls:'D88 reveals a reference through its rendered body when its hover controls are absent',reuse_foreign:'D88 refuses a different requested service before changing its settings',reuse_module:'D88 refuses a reference whose source belongs to another module',reuse_changed:'D88 refuses a service edge changed during persisted readback',reuse_ambiguous:'D88 refuses ambiguous existing service edges',reuse_incomplete:'D88 refuses an incomplete graph before reference navigation',placement_below:'REST finds a free visible drop when its preferred row is below the canvas',placement_scrolled:'REST places one connection inside a zoomed translated and scrolled canvas',placement_full:'REST refuses an unconfirmed crowded-canvas reveal without starting a drag'});
Object.assign(cases,{
 reuse_soap_alias:'SOAP reuses the linked service via its saved custom label',
 reuse_soap_outline:'SOAP reuses the linked service when the outline retains a copy of its graph controls',
 reuse_soap_alias_foreign:'SOAP refuses an identically labelled tile with a different native connection ID',
 reuse_soap_alias_missing:'SOAP does not create connections when the saved label is absent on a linked node',
});
Object.assign(cases,{placement_native:'serialized REST capability reveals real free space using bounded native outline zoom',placement_crowded:'REST reveals bounded model space on a crowded canvas before its sole connection drag',placement_changed:'REST refuses a changed graph after connection placement navigation',placement_unknown:'REST retains uncertainty after an unconfirmed viewport gesture',placement_still_full:'REST bounds settled viewport passes and never drags onto a still crowded canvas',placement_late_changed:'REST rechecks the graph after waiting for its connection palette item',placement_hidden:'REST refuses a connection drop when navigation cannot reveal model space'});
Object.assign(cases,{placement_reselect:'D28 J2 reselects a free visible connection point after zoom with overflow y843 and zero native scroll'});
// Owner, 2026-12-24: the URL, method and query list of a ready REST change on its own connection, as a person changes them.
Object.assign(cases,{reuse_params:'a changed query list of a saved connection is edited in place and read back',reuse_url:'a changed URL of a saved connection is edited in place and keeps its label',
 reuse_method:'a changed method of a saved connection is edited in place',reuse_shared:'a saved connection of another REST is refused before any edit with a settled workflow checkpoint',
 reuse_name:'another connection name on a saved REST names its own connection and opens nothing',reuse_broken:'a draft whose control does not answer is discarded and the connection stays as it was'});
Object.assign(cases,{placement_dense:'D28 connection searches a narrow visible gap before unreachable overflow'});
Object.assign(cases,{placement_before_drag:'REST checkpoints its unchanged graph when free space disappears before drag'});
Object.assign(cases,{plain_label:'plain GET waits for buffered native URL and label changes before saving without parameter edits'});
for(const stage of ['placement_still_full','placement_before_drag'])for(const fault of ['changed','incomplete','busy','owner'])
 cases[stage+':'+fault]='REST refuses '+stage+' checkpoint with '+fault+' graph or owner';
for(const method of ['POST','PUT','PATCH','DELETE'])cases['c1_'+method]='C1 saves and independently rereads native '+method+' and request Content-Type';
for(const mime of ['text/plain','application/xml'])cases['c5_request_'+mime]='C5 persists request MIME '+mime;
for(const mime of ['text/plain','*/*'])cases['c5_response_'+mime]='C5 persists response MIME '+mime;
Object.assign(cases,{confirm_numbered:'D48b REST confirms its deactivation question numbered msgbox-1',confirm_numbered_wronglabel:'D48b REST refuses a numbered deactivation question whose Yes label differs',confirm_wronglabel:'D48b REST refuses an unnumbered deactivation question whose Yes label differs'});
for(const [scenario,title]of Object.entries(cases))test(title,async()=>{
 const [rawStage,fault]=scenario.split(':');
 // D48b: after a native error box the shared question is msgbox-1 (numbered); _wronglabel gives its Yes a foreign label.
 const box=rawStage.includes('_numbered')?'msgbox-1':'msgbox',wrongLabel=rawStage.endsWith('_wronglabel'),stage=rawStage.replace(/_numbered|_wronglabel/g,'');
 const reusing=stage.startsWith('reuse'),c1=stage.startsWith('c1_'),soap=stage.startsWith('reuse_soap');
 const referenceIcon=soap?'bg-vendor-icon-wsdlclientconnection':'bg-vendor-icon-restclientconnection';
 let soapReads=0,soapCreations=0;
 let method='GET',requestType='text/plain';
 const prefix='MF;TF-1',fields=prefix+';WizardModelConnectionForm;ConnectionWizard;';
 const item=prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль>Echo;TreeText';
 let urlPoints=0,tileReads=0,fills=0,visibleChecks=0,parameterReads=0,queryFills=0,palettePoints=0,added=false,label='REST-сервис',url='',paramName='param0',lastSelector='';
 let nativeUrl='',nativeLabel='REST-сервис',pendingUrl=false,pendingLabel=false;
 const settleFields=()=>{if(pendingUrl){nativeUrl=url;label='REST: '+url;pendingUrl=false;}if(pendingLabel){nativeLabel=label;pendingLabel=false;}};
 if(reusing){label='Echo';url='https://httpbin.org/anything';paramName='Key';added=true;}
 let pointer=null,held=false,dragMoves=0,downCount=0,upCount=0,expanded=stage!=='expander',expansions=0;
 let opening=false,confirmations=0,responseType='application/json',responseFills=0,wizardCloses=0,referenceReads=0;
 let refreshes=0,paletteReads=0,navigationCalls=0,navigated=false,nativeScale=stage==='placement_reselect'?0.4240976183724846:1,outline=false,zoomClicks=0,vendorRestores=0;
 let checkpointPending=false,checkpointReads=0;
 const workflow={workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix,navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Сценарий'}]};
 const placementGraph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,
  nodes:[{ref:{document_id:'doc',workflow_id:'flow',node_id:'existing'},type:'programming.javascript',locked:false,position:{x:64,y:1500},dom_epoch:1}],links:[]};
 const serviceModel={__ObjectId:{Module:'native-module',Instance:17}},connectionsTree={};
 const sourceTree={constructor:{name:'ConnectionTreeNode'},...(soap?{}:{FDisplayName:'Echo'}),ParentNode:stage==='reuse_module'?{}:connectionsTree,FConnectionNode:serviceModel};
 const sourceDiagram={FNodes:{FCollection:[{FGuid:'saved-reference',FIconCls:referenceIcon,FCell:{}}]},FmxGraph:{view:{getState:()=>({shape:{node:{getAttribute:()=>prefix+';Graph;↶Echo'}}})}}};
 const sourceController={FController:{constructor:{name:'ModelForm'},FDiagram:sourceDiagram},Node:{data:{node:sourceTree}}};
 const sourceScope=vm.createContext({bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:sourceController})}}}}}}}});
 const sourceRead=(fn,arg)=>vm.runInContext('('+fn.toString()+')',sourceScope)(arg);
 const serviceEdge={tid:prefix+';Graph;↶Echo|Output_Connection-0|REST|Input_Connection-0',source:'saved-reference',target:'rest',output:'connection:0',input:'connection:0'};
 let serviceGraphReads=0,referenceMoves=0;const gestures=[];
 if(reusing){placementGraph.nodes=[{ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'},type:soap?'integration.soap_request':'integration.rest_request'},{ref:{document_id:'doc',workflow_id:'flow',node_id:'saved-reference'},type:referenceIcon}];placementGraph.rest_connection_links=[serviceEdge,...(stage==='reuse_ambiguous'?[{...serviceEdge,source:'other'}]:stage==='reuse_shared'?[{...serviceEdge,target:'second'}]:[])];if(stage==='reuse_incomplete')placementGraph.complete=false;}
 const recoveryWorkflow={},recoveryTree={id:'palette',isConnected:true,getBoundingClientRect:()=>({width:270,height:597}),querySelector:()=>stage==='refresh_populated'?{}:null};
 const recoveryForm={contains:e=>e===recoveryTree};
 const recoveryDocument={querySelectorAll:selector=>selector==='[data-tid='+JSON.stringify(prefix+';ModelForm')+']'?[recoveryForm]:selector==='[data-tid='+JSON.stringify(prefix+';ModelForm;pnlConnections;tree')+']'?[recoveryTree]:[]};
 const recoveryPreparation={document:recoveryDocument,id:'doc'};
 class ModelForm{}
 const recoveryScope={document:recoveryDocument,__loginomDockPreparationV1:recoveryPreparation,
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{Node:{data:{node:stage==='refresh_foreign'?{}:recoveryWorkflow}},FController:new ModelForm()}})}}}}}}},
  Ext:{getCmp:()=>({el:{dom:recoveryTree},getStore:()=>({getRoot:()=>({data:{loaded:true,expanded:true},childNodes:[{}]})}),refresh:()=>{refreshes++;}})}};
 const form=prefix+';ConnectionsViewWizard',root={isConnected:true},tree={},connection={ParentNode:stage==='foreign'?{}:tree},wizardNode={ParentNode:connection};
 const controls=Object.fromEntries(Object.entries({yes:wrongLabel?'Продолжить':'Да',no:'Да, больше не спрашивать',cancel:'Нет'}).map(([key,textContent])=>[box+';tlb;'+key,{id:key,textContent,getAttribute:()=>box+';tlb;'+key,checkVisibility:()=>true,isConnected:true}]));
 const nodeElement={id:'connection',textContent:'Echo'},wizardElement={id:'wizard',textContent:'Настройка'};
 const dialog={id:'question',isConnected:true,checkVisibility:()=>true,innerText:'Loginom 7.4.2 Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет',contains:e=>Object.values(controls).includes(e)};
 class ConnectionsViewWizard{constructor(){this.FView={el:{dom:root}};}}
 const controller={FController:new ConnectionsViewWizard(),Node:{data:{node:tree}}};
 const native=new Map([[dialog.id,{el:{dom:dialog}}],[nodeElement.id,{el:{dom:nodeElement},_node:{data:{node:connection}}}],[wizardElement.id,{el:{dom:wizardElement},_node:{data:{node:wizardNode}}}],...Object.values(controls).map(e=>[e.id,{el:{dom:e},disabled:false}])]);
 const scope=vm.createContext({bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}},Ext:{getCmp:id=>native.get(id)},document:{querySelectorAll:s=>s==='.x-window'?[dialog]:s==='[data-tid^="msgbox"]'?Object.values(controls):s.startsWith('[data-tid^=')?[nodeElement,wizardElement]:s==='[data-tid='+JSON.stringify(form)+']'?[root]:Object.entries(controls).filter(([tid])=>s==='[data-tid='+JSON.stringify(tid)+']').map(([,e])=>e)}});
 const nativeRead=(fn,arg)=>vm.runInContext('('+fn.toString()+')',scope)(arg);
 const previous={document:globalThis.document,innerWidth:globalThis.innerWidth,innerHeight:globalThis.innerHeight};
 globalThis.innerWidth=1280;globalThis.innerHeight=800;
 const diagramSelector='[data-tid='+JSON.stringify(prefix+';ModelForm;cmpDiagram')+']';
 const locator=(selector,input=false,inCanvas=false)=>({
  count:async()=>{
   if(['reuse_soap_outline','reuse_outline'].includes(stage)&&!inCanvas&&selector.includes(';Graph;↶Echo'))return 2;
   return stage==='reuse_hidden_controls'&&selector.includes(';ReferenceInfo')&&!referenceMoves?0:selector.startsWith('.x-mask')?0:selector==='.x-window:visible'?(opening&&!confirmations?1:0):selector.includes('pnlConnections;headercontainer;text_Root>Текущий_модуль>')&&!expanded?0:1;
  },
  hover:async()=>{assert.ok(selector.includes(';NodesControls'));if(stage==='reuse_hidden_controls'&&!referenceMoves)throw Error('NodesControls is not rendered before body hover');},
  click:async()=>{if(selector.includes('btnShowOutline')){outline=!outline;return;}if(selector.includes('bg-workflow-outline-toolbar')){nativeScale=stage==='placement_reselect'?Math.max(0.3855432894295314,nativeScale/1.1):nativeScale/1.1;zoomClicks++;if(stage==='placement_reselect')navigated=true;return;}assert.ok(selector.includes(';TreeExpander'));expanded=true;expansions++;},
  getAttribute:async()=> 'Уменьшить масштаб',waitFor:async()=>{},
  locator:child=>child==='input'?locator(selector,true,inCanvas):selector===diagramSelector?locator(child,false,true):locator(selector+' '+child),
  // This is the observed Ext failure: its container claims visibility before
  // the actual input has a usable rectangle. Neither may cause a fill.
  isVisible:async()=>{visibleChecks++;if(selector.includes('bg-workflow-outline-toolbar'))return outline;if(stage.startsWith('refresh')&&selector==='[data-tid='+JSON.stringify(prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль;TreeText')+']')return refreshes>0&&++paletteReads>=3;return !(input&&selector.includes('pedURL')&&opening&&!confirmations);},
  inputValue:async()=>{
   if(selector.includes('fldLabel'))return label;
   if(selector.includes('pedURL'))return url;
   if(selector.includes('pedVerb'))return method;
   if(selector.includes('pedRequestContentType'))return requestType;
   if(selector.includes('pedResponseContentType'))return stage==='mime_stale'&&wizardCloses>0?'application/json':responseType;
   if(selector.includes('pedFieldType'))return 'Строка запроса';
   if(selector.includes('txtAuth'))return 'Не требуется';
   throw Error('Unexpected input value read');
  },
  evaluateAll:async()=>{
   if(selector.includes('ListViewForm'))return [prefix+';ListViewForm;cntTile;ListView;headercontainer;title_1'];
   if(selector.includes('ConnectionsViewWizard')&&selector.includes('title_'))return ++tileReads===1&&!reusing?[]:[{tid:prefix+';ConnectionsViewWizard;cntTile;ListView;headercontainer;title_0',name:label}];
   if(selector.includes('pnlConnections'))return expanded?[item]:[];
   if(selector.includes('colName_')){
    if(!added)return [];
    assert.ok(selector.includes('grdParams;tbl'));
    return ++parameterReads===1?[{name:'1',tid:fields+'colName_1',type:'not materialized'}]:[{name:paramName,tid:fields+'colName_'+paramName,type:'Строковый'}];
   }
   if(selector==='.x-window:visible')return stage==='reuse_broken'&&gestures.at(-1)==='btnClose'?[{text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет',yes:[box+';tlb;yes']}]:[];
   throw Error('Unexpected inventory');
  },
  evaluate:async(fn,arg)=>{
   lastSelector=selector;
   if(fn.toString().includes('control.value')){
    const element={id:'field'},value=selector.includes('pedURL')?(stage==='plain_label'?nativeUrl:url):(stage==='plain_label'?nativeLabel:label);
    return vm.runInNewContext('('+fn.toString()+')',{Ext:{getCmp:()=>({el:{dom:element},value,lastValue:value})}})(element,arg);
   }
   if(stage==='placement_late_changed'&&navigated&&selector.includes(item))placementGraph.nodes[0].position.x++;
   if(selector.includes('cmpDiagram')){
    if(!stage.startsWith('placement_'))return {x:500,y:400};
    const box=['placement_reselect','placement_dense'].includes(stage)?{x:324,y:100,right:1274,bottom:794,width:950,height:694}:{x:300,y:100,right:850,bottom:400,width:550,height:300};
    const occupied=stage==='placement_reselect'?[{left:324,right:navigated?940:1082,top:100,bottom:100+1928*nativeScale-128-.01,width:navigated?616:758,height:694}]:stage==='placement_native'?[{left:300,right:300+550*nativeScale,top:100,bottom:100+300*nativeScale,width:550*nativeScale,height:300*nativeScale}]:(['placement_full','placement_still_full','placement_hidden'].includes(stage)||stage==='placement_before_drag'&&palettePoints>0||['placement_crowded','placement_changed','placement_unknown','placement_late_changed','placement_before_drag'].includes(stage)&&!navigated)?[{left:300,right:850,top:100,bottom:400,width:550,height:300}]:[];
    if(reusing){assert.equal(downCount,0);assert.equal(upCount,0);assert.equal(queryFills,0);if(['reuse','reuse_outline','reuse_hidden_controls'].includes(stage)){assert.equal(result.verified,true,result.error);assert.equal(result.connection.reference_node_id,'saved-reference');assert.equal(serviceGraphReads,2);}else{assert.equal(result.verified,false);assert.match(result.error,/requested connection differs|source owner differs|connection changed|connection is ambiguous|complete owned graph/);}return;}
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
   // slide: reads 2-4 see the row moving up 30 px each; it rests at y=100 from read 5.
   const rowY=stage==='slide'&&selector.includes(item)&&palettePoints<5?100+(5-palettePoints)*30:100;
   const element={getBoundingClientRect:()=>({x:100,y:rowY,width:zero?0:100,height:zero?0:24}),
    getAttribute:()=>JSON.parse(selector.slice(10,-1)),closest:selector=>selector==='[data-tid]'?element:selector==='.x-tree-animator-wrap'&&stage==='animation'&&lastSelector.includes(item)&&palettePoints===1?{}:null,contains:()=>false,classList:{contains:()=>false}};
   globalThis.document={elementFromPoint:()=>element};
   return fn(element);
  },
  fill:async value=>{
   if(selector.includes('pedRequestContentType')){requestType=value;return;}
   if(selector.includes('pedResponseContentType')){responseFills++;responseType=value;return;}
   if(selector.includes('pedURL')){if(!reusing)assert.equal(urlPoints,4);url=value;if(stage==='reuse_url')label='REST: '+value;pendingUrl=stage==='plain_label';fills++;if(stage==='input')throw Error('fixture stopped after the sole reachable fill');return;}
   if(selector.includes('fldLabel')){label=value;pendingLabel=stage==='plain_label';return;}
   assert.ok(selector.includes('celleditor'));queryFills++;if(stage==='parameter')throw Error('fixture stopped after the typed parameter editor');paramName=value;
  },
  press:async()=>{},
 });
 const page={locator,mouse:{click:async()=>{if(lastSelector.includes('pedVerb;ValueControl;boundlist;'))method=stage.startsWith('c5_request_')||stage==='reuse_method'?'POST':stage.slice(3);if(lastSelector.includes(';ReferenceInfo'))sourceController.FController.constructor.name='ConnectionsViewWizard';if(lastSelector.includes('pnlVendorsContainer;p.h;p.t'))vendorRestores++;if(lastSelector.includes(';WizardModelConnectionForm;btnDone')){if(stage==='plain_label')settleFields();wizardCloses++;}if(lastSelector.includes('btnAdd')){added=true;if(reusing)paramName='param0';}if(lastSelector.includes('colDelete_')&&stage!=='reuse_broken')added=false;if(reusing)gestures.push(JSON.parse(lastSelector.slice(10,-1)).split(';').pop());if(lastSelector.includes('btnConfigConnection')&&['confirm','foreign'].includes(stage))opening=true;if(lastSelector.includes(box+';tlb;yes')){confirmations++;assert.equal(confirmations,1);}},dblclick:async()=>{if(soap&&lastSelector.includes('SOAP-сервис')){soapCreations++;throw Error('fixture saw an unexpected SOAP connection creation');}},
  move:async(x,y)=>{pointer={x,y};if(!held&&reusing)referenceMoves++;if(held){dragMoves++;}},
  // Two equal hit-tested reads after the zero-size one, plus the check just before the press.
  down:async()=>{assert.equal(pointer.y,112,'press at the settled row centre');assert.equal(palettePoints,stage==='slide'?7:4);if(stage==='palette')throw Error('fixture stopped before the sole palette drag');held=true;downCount++;},
  up:async()=>{held=false;upCount++;}},waitForTimeout:async()=>{if(stage==='plain_label')settleFields();if(stage==='refresh_populated')throw Error('fixture stopped while waiting for existing rows');},
  evaluate:async(fn,arg)=>{
   const code=fn.toString();if(reusing&&(code.includes('REST connection reference changed')||code.includes('REST reference source owner differs')||code.includes('actual=b.node.FConnectionNode')))return sourceRead(fn,arg);if(code.includes('packageNode=false')&&checkpointPending&&fault==='owner')return false;
   if(code.includes('Prepared graph document changed'))return structuredClone(placementGraph);if(code.includes('FNodes.FCollection.map'))return [{id:'existing',y:stage.startsWith('placement_')?1500:100}];
   if(code.includes('connection palette owner changed'))return vm.runInNewContext('('+code+')',recoveryScope)(arg);
   if(code.includes('q.yesTid'))return arg.yesTid;
   if(code.includes('q.dialog.isConnected'))return nativeRead(fn,arg);
   if(code.includes('Unexpected graph additions')){assert.equal(dragMoves,1);assert.equal(downCount,1);assert.equal(upCount,1);if(['render_wait','wrongref'].includes(stage)){
    const graph={FNodes:{FCollection:[{FGuid:'existing'},{FGuid:'rest-reference',FPorts:[{FCollection:[{FCell:{}}]}]}]},FmxGraph:{view:{getState:()=>++referenceReads<3?null:{shape:{node:{getAttribute:()=>stage==='wrongref'?'node;Output_Table-0':'node;Output_Connection-0'}}}}}};
    return vm.runInNewContext('('+code+')',{bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:graph}}})}}}}}}}})(arg);
   }return {node_id:'rest-reference'};}
   return true;
  },evaluateHandle:async(fn,arg)=>{
   if(reusing&&fn.toString().includes('Prepared workflow is unavailable'))return {module:{FConnectionsNode:connectionsTree},dispose:async()=>{}};
   if(reusing&&fn.toString().includes('return {wizard:c.FController,node:'))return {node:{FConnectionNode:['reuse_foreign','reuse_soap_alias_foreign'].includes(stage)?{__ObjectId:{Module:'native-module',Instance:18}}:serviceModel},dispose:async()=>{}};
   if(stage.startsWith('refresh')&&fn.toString().includes('Prepared workflow is unavailable'))return {p:recoveryPreparation,workflow:recoveryWorkflow,dispose:async()=>{}};
   if(!['confirm','foreign'].includes(stage)||!fn.toString().includes('Connection list owner differs')&&!fn.toString().includes('Connection deactivation question differs'))return {dispose:async()=>{}};
   return Object.assign(nativeRead(fn,arg),{dispose:async()=>{}});
  }};
 try{
  const task={deadline:Date.now()+10000,edit_step_ms:150,document_id:'doc',origin:'http://example.test',build:'7.4.2',
   workflow_ref:workflow,...(reusing?{existing_target:{document_id:'doc',workflow_id:'flow',node_id:'rest'}}:{}),
   connection:soap?{name:'SumService',wsdl_url:url,label:{mode:'custom',text:stage==='reuse_soap_alias_missing'?'Missing':'Echo'}}:{...(stage.startsWith('c5_request_')?{method:'POST',request_content_type:stage.slice(11)}:{}),...(stage.startsWith('c5_response_')?{response_content_type:stage.slice(12)}:{}),name:stage==='reuse_name'?'Other':'Echo',base_url:stage==='reuse_url'?'https://httpbin.org/get':'https://httpbin.org/anything',...(stage==='reuse_method'?{method:'POST',request_content_type:'text/plain'}:{}),...(c1?{method:stage.slice(3),...(stage==='c1_DELETE'?{}:{request_content_type:'application/json'})}:{}),...(['mime','mime_stale'].includes(stage)?{response_content_type:'text/html'}:{})},query_parameters:stage==='plain_label'?[]:['reuse_params','reuse_shared','reuse_broken'].includes(stage)?[{name:'limit',field:'limit'}]:[{name:'Key',field:'Key'}]};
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
  },nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,samePlacementGraph,{},soap?async({task,existing})=>{
   assert.equal(existing,true);
   assert.equal(task.connection.name,'Echo');
   soapReads++;
   return {name:'Echo',wsdl_url:url};
  }:undefined);
  if(soap){
   if(['reuse_soap_alias','reuse_soap_outline'].includes(stage)){
    assert.equal(result.verified,true,result.error);
    assert.equal(result.connection.reference_node_id,'saved-reference');
    assert.equal(serviceGraphReads,2);
    assert.equal(soapReads,2);
   }else{
    assert.equal(result.verified,false);
    assert.match(result.error,/requested connection differs/);
    assert.equal(soapReads,0);
   }
   assert.equal(soapCreations,0);
   assert.equal(downCount,0);
   return;
  }
  if(stage.startsWith('c5_')){assert.equal(result.verified,true,result.error);assert.equal(wizardCloses,2);if(stage.startsWith('c5_request_'))assert.equal(result.connection.request_content_type,stage.slice(11));else assert.equal(result.connection.response_content_type,stage.slice(12));return;}
  if(c1){assert.equal(result.verified,true,result.error);assert.equal(result.connection.method,stage.slice(3));if(stage!=='c1_DELETE')assert.equal(result.connection.request_content_type,'application/json');return;}
  if(['reuse_params','reuse_url','reuse_method'].includes(stage)){
   assert.equal(result.verified,true,result.error);assert.equal(result.cleanup_complete,true);assert.equal(result.connection.name,'Echo');
   assert.equal(result.connection.reference_node_id,'saved-reference');assert.equal(downCount,0);assert.equal(wizardCloses,2,'committed once and reread');
   assert.deepEqual(result.connection_edited,{before:{method:'GET',base_url:'https://httpbin.org/anything',query_parameters:['Key']}});
   assert.deepEqual([result.connection.method,result.connection.base_url,result.connection.query_parameters],
    [stage==='reuse_method'?'POST':'GET',stage==='reuse_url'?'https://httpbin.org/get':'https://httpbin.org/anything',[stage==='reuse_params'?'limit':'Key']]);
   assert.equal(gestures.includes('colDelete_Key'),stage==='reuse_params');assert.equal(label,'Echo');return;
  }
  if(['reuse_shared','reuse_name','reuse_broken'].includes(stage)){
   assert.equal(result.verified,false);assert.equal(result.cleanup_complete,true,result.error);assert.equal(result.effect_possible,true);
   assert.match(result.error,{reuse_shared:/saved query parameters differ.*REST second works through «Echo» too/,reuse_name:/uses the saved connection «Echo», not «Other».*connection\.name «Echo»/,reuse_broken:/the saved connection was left unchanged/}[stage]);
   assert.deepEqual(result.pre_target_checkpoint.graph,placementGraph);assert.equal(result.pre_target_checkpoint.connection.name,'Echo');
   assert.equal(fills,0);assert.equal(queryFills,0);assert.equal(downCount,0);assert.equal(wizardCloses,stage==='reuse_shared'?1:0);
   assert.equal(gestures.includes('btnConfigConnection'),stage!=='reuse_name');assert.equal(gestures.includes('btnClose'),stage==='reuse_broken');return;
  }
  if(reusing){assert.equal(downCount,0);assert.equal(upCount,0);assert.equal(queryFills,0);if(['reuse','reuse_outline','reuse_hidden_controls'].includes(stage)){assert.equal(result.verified,true,result.error);assert.equal(result.connection.reference_node_id,'saved-reference');assert.equal(serviceGraphReads,2);}else{assert.equal(result.verified,false);assert.match(result.error,/requested connection differs|source owner differs|connection changed|connection is ambiguous|complete owned graph/);}return;}
  if(stage==='placement_dense'){assert.equal(result.verified,true,result.error);assert.equal(navigationCalls,0);assert.equal(downCount,1);assert.equal(upCount,1);return;}
  if(stage==='placement_reselect'){
   assert.equal(result.verified,true,result.error);assert.equal(zoomClicks,2);assert.equal(outline,false);
   assert.equal(downCount,1);assert.equal(upCount,1);assert.equal(vendorRestores,1);
   assert.equal(result.placement_navigation.fully_visible,false,'the old overflow hint is still outside');
   assert.ok(Math.abs(result.placement_navigation.point.y-843.3274620201366)<.001);
   assert.equal(result.placement_navigation.view.scroll.y,0);return;
  }
  if(wrongLabel){assert.equal(result.verified,false);assert.match(result.error,/Connection confirmation controls differ/);assert.equal(confirmations,0);return;}
  if(stage==='plain_label'){assert.equal(result.verified,true,result.error);assert.deepEqual(result.connection.query_parameters,[]);assert.equal(queryFills,0);return;}
  assert.equal(result.verified,['slide','animation','expander','confirm','mime','refresh','render_wait','placement_below','placement_scrolled','placement_crowded','placement_native'].includes(stage),result.error);
  if(['slide','animation','expander','confirm','mime','refresh','render_wait','placement_below','placement_scrolled','placement_crowded','placement_native'].includes(stage)){assert.equal(result.connection.reference_node_id,'rest-reference');assert.equal(result.cleanup_complete,true);}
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
   assert.equal(result.pre_target_checkpoint.connection.name,'Echo');
   assert.equal(result.pre_target_checkpoint.connection.base_url,'https://httpbin.org/anything');
   await verifyPublicRelease(result,placementGraph,task);
   return;
  }
  else if(stage==='placement_full'){assert.match(result.error,/no free visible connection position/);assert.equal(downCount,0);assert.equal(upCount,0);return;}
  else if(stage==='wrongref'){assert.match(result.error,/New node is not a connection reference/);assert.equal(referenceReads,3);return;}
  else if(stage==='mime_stale'){assert.match(result.error,/saved connection readback differs/);assert.equal(responseFills,1);assert.equal(wizardCloses,1);return;}
  else if(stage==='refresh_foreign'){assert.match(result.error,/connection palette owner changed/);assert.equal(refreshes,0);assert.equal(downCount,0);return;}
  else if(stage==='refresh_populated'){assert.match(result.error,/fixture stopped while waiting for existing rows/);assert.equal(refreshes,0);assert.equal(downCount,0);return;}
  else if(stage==='foreign'){assert.match(result.error,/Pending connection wizard owner differs/);assert.equal(confirmations,0);return;}
  else assert.equal(result.error,stage==='input'?'fixture stopped after the sole reachable fill':stage==='parameter'?'fixture stopped after the typed parameter editor':'fixture stopped before the sole palette drag');
  if(stage==='placement_native'){assert.ok(zoomClicks>0&&zoomClicks<=12);assert.equal(outline,false);assert.equal(downCount,1);assert.equal(upCount,1);}
  if(stage==='placement_crowded'){assert.equal(navigationCalls,1);assert.equal(downCount,1);assert.equal(upCount,1);}
  if(stage==='render_wait')assert.equal(referenceReads,3);
  if(stage==='expander')assert.equal(expansions,1);
  assert.equal(fills,1);assert.equal(urlPoints,['slide','palette','animation','expander','confirm','mime','refresh','render_wait','placement_below','placement_scrolled','placement_crowded','placement_native'].includes(stage)?6:4);assert.ok(visibleChecks>0);
  if(stage==='refresh'){assert.equal(refreshes,1);assert.equal(paletteReads,3);assert.equal(downCount,1);assert.equal(upCount,1);}
  if(stage==='confirm')assert.equal(confirmations,1);
  if(stage==='mime'){assert.equal(responseFills,1);assert.equal(wizardCloses,2);assert.equal(result.connection.response_content_type,'text/html');}
  if(!['mime','mime_stale'].includes(stage)){assert.equal(responseFills,0);assert.equal(Object.hasOwn(result.connection??{},'response_content_type'),false);}
  if(stage==='parameter'){assert.equal(parameterReads,2);assert.equal(queryFills,1);}
  if(['palette','animation','expander'].includes(stage)){assert.equal(palettePoints,4);assert.equal(queryFills,1);}
 }finally{
  for(const [key,value]of Object.entries(previous))if(value===undefined)delete globalThis[key];else globalThis[key]=value;
 }
});

async function verifyPublicRelease(connection,graph,task){
 const request={operation_id:'rest-no-space',contract_revision:'1.0.0',document_id:task.document_id,workflow_ref:task.workflow_ref,
  target:{kind:'new',type:'integration.rest_request',label:'Echo'},inputs:[{source:graph.nodes[0].ref,input:0,output:0}],mode:'request',
  parameters:{connection:task.connection,query_parameters:task.query_parameters},mappings:[],finish:'execute',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:60000,execute_ms:60000,total_ms:60000}};
 const outcome={status:'AMBIGUOUS',action_key:'node.rest.connection.internal',action_revision:'1',operation_id:request.operation_id+':n1',
  phase:'connection',effect_possible:true,cleanup_complete:connection.cleanup_complete,output:connection,
  error:{code:'REST_STEP_UNCONFIRMED',message:connection.error},trace:[]};
 const ok={verified:true,cleanup_complete:true,effect_possible:false},events=[];let calls=0;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},
  nodeApplyHandlers:createRestRequestNodeSupport({}).nodeApplyHandlers,onRecord:async e=>{events.push(e);return e;},
  execute:async code=>{
   if(code.includes('function closeClientErrorWindow'))throw Error('No window is open');
   if(code.includes('"receipt_read":true'))return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',
    operation_id:request.operation_id,phase:'observed',effect_possible:false,error:null,trace:[],output:{state:'completed',receipt:outcome}};
   calls++;return {status:'SUCCEEDED',output:{value:outcome}};
  },nodeTargetAdapterFactory:()=>({observe:async()=>structuredClone(graph),activateWorkflow:async()=>ok,
   verifyWorkflow:async()=>({...ok,status:'SUCCEEDED',document_id:task.document_id,workflow_ref:task.workflow_ref})}),
  nodeApplyDriverFactory:options=>({verifySource:async()=>ok,mapPorts:async()=>ok,verifyContinuation:async()=>true,
   openWizard:async()=>assert.fail('REST target must not be created'),finish:async()=>ok,finishGraph:async()=>ok,
   configureOutputs:async()=>ok,waitExecution:async()=>ok,readOutput:async()=>ok,
   beforeTarget:ctx=>runRestStep(options,{...ctx,document_id:task.document_id,workflow_ref:task.workflow_ref},'connection',()=> 'async()=>({})',request.parameters,{})})});
 runtime.startNodeApply(request);
 const job=await runtime.waitNodeApply(request.operation_id,{timeoutMs:1000});
 assert.equal(job.outcome?.status,'AMBIGUOUS',JSON.stringify(job));assert.equal(job.outcome.cleanup_complete,true);
 assert.deepEqual(events.find(e=>e.phase==='node_step_completed').outcome.output.pre_target_checkpoint,connection.pre_target_checkpoint);
 const release=await runtime.recover(request.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release-no-space'});
 assert.equal(release.status,'SUCCEEDED',JSON.stringify(release));assert.equal(release.output.original_outcome.output.node,null);
 assert.match(release.output.original_outcome.output.warnings[0],/saved REST connection.*Echo.*remains/);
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

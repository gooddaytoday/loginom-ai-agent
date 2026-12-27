import {decodePortCell,variantCapability} from '../node-port-output.mjs';
import {scenarioVariableReadPlan} from '../node-read-contract.mjs';

const actionKey='scenario.variable.read';
const id={type:'string',minLength:1,maxLength:2048};
const name={type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_]{0,127}$'};
const object=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});
const cell=object({
 type:{enum:['boolean','datetime','real','integer','string','variant']},is_null:{type:'boolean'},
 value:{oneOf:[{type:'boolean'},{type:'number'},{type:'string'},{const:null}]},precision:{type:'string'},
 cell_type:{type:'string'},representation:{type:'string'},decimal:{type:'string'},timezone:{type:'string'},non_finite:{type:'string'},
},['type','is_null','value','precision']);
const variable=object({name,source_port:{enum:[3,4]},cell,metadata:object({
 display_name:{type:'string',maxLength:5000},description:{type:'string',maxLength:5000},
},[])},['name','source_port','cell']);
const output=object({
 document_id:id,workflow_id:id,port:{enum:[0,3,4]},package_saved:{const:false},
 variables:{type:'array',minItems:1,maxItems:16,items:variable},
});

export const scenarioVariableReadOp={
 tool:{
  name:'dock_scenario_variable_read',
  description:'Read exact variable names in the prepared module scenario. Port 0 resolves local first and package second. Port 3 is package variables and package metadata. Port 4 is local variables. Pass document_id, workflow_id, port and 1–16 names. Use include_metadata for available row labels and descriptions. System and session variables are unavailable. May activate the built-in scenario variables node. Never saves.',
  inputSchema:object({
   operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'},document_id:id,workflow_id:id,
   port:{type:'integer',minimum:0,maximum:4},names:{type:'array',maxItems:16,items:name},
   include_metadata:{type:'boolean'},
  },['operation_id','document_id','workflow_id','port']),
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
 },
 action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,output_schema:output},
 enabled:({userProfile})=>userProfile,
 connectionGuard:'in-receipt',
 mutates_package:false,
 prepare(request,{studioWorkspace}){
  const {metadata,loginomUrl}=studioWorkspace,source=metadata.workspacePreparation,state=source?.state;
  const workflowRef=state?.workflow_ref;
  if(!metadata.workspaceReady||state?.status!=='READY'||state.document_id!==request.document_id
   ||workflowRef?.workflow_id!==request.workflow_id||metadata.workflowRef?.workflow_id!==request.workflow_id
   ||!state.loginom_account||state.target?.loginom_build!=='7.4.2'||typeof state.package_ref?.read_only!=='boolean')
   throw Error('A matching prepared Studio 7.4.2 scenario is required');
  const url=new URL(loginomUrl);
  const checkpoint={sourceOperation:source.operation_id,documentId:state.document_id,workflowRef,sessionId:metadata.sessionId,
   account:state.loginom_account,readOnly:state.package_ref.read_only,origin:url.origin,pathname:url.pathname};
  const {port,names,include_metadata=false}=request,plan=scenarioVariableReadPlan(port,names);
  return {parameters:{port,plan,include_metadata},checkpoint,browserTask:{...checkpoint,port,plan,include_metadata,actionKey}};
 },
 browserCode:task=>`(${readScenarioVariables.toString()})(page,${JSON.stringify(task)},${bindScenarioVariables.toString()},${JSON.stringify({decode:decodePortCell.toString(),variant:variantCapability})})`,
 validateReceipt({parameters,checkpoint},outcome){
  if(outcome.status!=='SUCCEEDED')return;
  const {port,plan}=parameters,actual=outcome.output;
  if(!plan||actual.port!==port||actual.document_id!==checkpoint.documentId||actual.workflow_id!==checkpoint.workflowRef.workflow_id
   ||actual.variables.length!==plan.names.length
   ||actual.variables.some((row,i)=>row.name.toLowerCase()!==plan.names[i]||!plan.ports.includes(row.source_port)
    ||(!parameters.include_metadata && row.metadata!==undefined)))
   throw Error('Scenario variable receipt differs from the admitted read');
 },
 redactForLog(outcome){
  if(!outcome.status)return outcome;
  if(outcome.status!=='SUCCEEDED')return {...outcome,output:{}};
  const {document_id,workflow_id,port,package_saved,variables,variable_count}=outcome.output;
  return {...outcome,output:{document_id,workflow_id,port,package_saved,variable_count:variables?.length??variable_count}};
 },
 uncertainCode:'SCENARIO_VARIABLE_READ_UNCONFIRMED',
 inspectInstruction:'Inspect the original scenario variable read for confirmed cleanup.',
};

async function readScenarioVariables(page,task,bind,codecs){
 const result=(status,output={},code,message)=>({
  action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,status,
  phase:status==='SUCCEEDED'?'verified':status==='NOT_APPLIED'?'preconditions':'verification',
  effect_possible:status==='AMBIGUOUS',cleanup_complete:status!=='AMBIGUOUS',trace:[],output,
  error:code?{code,message}:null,
 });
 if(!task.plan)return result('NOT_APPLIED',{},'SCENARIO_VARIABLE_SCOPE_REFUSED','Choose exact variable names in port 0, 3 or 4.');
 let owner,baseline,surface,activePort,activationPending=false,nativePending=false;
 let stage='bind',reason='unexpected',pendingReason;
 const fail=tag=>{reason=tag;throw Error('Scenario variable read refused');};
 const inspect=async(mode,extra={})=>{
  stage=mode;
  const observation=await owner.evaluate((bound,args)=>bound.inspect(args),{mode,...extra});
  if(observation.reason)fail(observation.reason);
  pendingReason=observation.pendingReason;
  return observation.value;
 };
 const wait=async(mode,extra,deadline=task.deadline)=>{
  stage=mode;
  pendingReason=undefined;
  while(Date.now()<deadline){
   const state=await inspect(mode,extra);
   if(state!==null)return state;
   await page.waitForTimeout(Math.min(80,Math.max(0,deadline-Date.now())));
  }
  fail(pendingReason??'deadline');
 };
 // Leave time for the Close gesture, idle verification and package readback.
 const readDeadline=task.deadline-2000;
 const closePreview=async()=>{
  const {x,y}=await inspect('close');
  surface='closing';
  stage='close_click';
  await page.mouse.click(x,y);
  await wait('closed');
  surface=null;
 };
 try{
  owner=await page.evaluateHandle(bind,{...task,readDeadline});
  baseline=await inspect('package');
  const ready=async port=>(await inspect('ready',{port}))===true;
  const found=new Map();
  for(const port of task.plan.ports){
   const names=task.plan.names.filter(name=>!found.has(name));
   if(!names.length)break;
   if(!await ready(port)){
    if(await wait('native_available',{port},readDeadline)){
     activationPending=true;
     await inspect('native_activate',{port});
    }else{
     let body=await inspect('node',{port});
     if(!body.selected){
      stage='node_select';
      await page.mouse.click(body.x,body.y);
      body=await inspect('node',{port});
      if(!body.selected)fail('node_selection');
     }
     surface='node_menu';
     stage='node_menu_click';
     await page.mouse.click(body.x,body.y,{button:'right'});
     const command=await wait('activate',{port});
     activationPending=true;
     stage='activate_click';
     await page.mouse.click(command.x,command.y);
     surface=null;
    }
    await wait('ready',{port});
    activationPending=false;
    const afterActivation=await inspect('package');
    if(afterActivation!==baseline){
     if(!task.readOnly&&baseline===false&&afterActivation===true){
      // Studio 7.4.2 marks a saved writable package modified when its built-in variables node activates.
      baseline=true;
     }else fail('package_changed');
    }
   }
   const point=await inspect('port',{port});
   activePort=port;surface='port_menu';
   stage='port_menu_click';
   await page.mouse.click(point.x,point.y,{button:'right'});
   const command=await wait('preview',{port});
   surface='preview';
   stage='preview_click';
   await page.mouse.click(command.x,command.y);
   const rows=await wait('read',{port,names,codecs},readDeadline);
   nativePending=rows.pending===true;
   if(rows.failed)fail('native_read');
   await closePreview();
   for(const row of rows.variables)found.set(row.name.toLowerCase(),row);
  }
  if(await inspect('package')!==baseline)fail('package_changed');
  if(found.size!==task.plan.names.length)
   return result('NOT_APPLIED',{},'SCENARIO_VARIABLE_UNAVAILABLE','A requested variable is unavailable in this scope.');
  const variables=task.plan.names.map(name=>found.get(name));
  const outcome=result('SUCCEEDED',{document_id:task.documentId,workflow_id:task.workflowRef.workflow_id,port:task.port,package_saved:false,variables});
  // The Playwright MCP sandbox has no TextEncoder.
  let bytes=0;
  for(const character of JSON.stringify(outcome)){
   const point=character.codePointAt(0);
   bytes+=point<=0x7f?1:point<=0x7ff?2:point<=0xffff?3:4;
  }
  // MCP delivers both the structured receipt and its escaped text copy.
  if(bytes>14000)
   return result('NOT_APPLIED',{},'SCENARIO_VARIABLE_BYTE_LIMIT','The requested values exceed the read limit.');
  return outcome;
 }catch{
  const diagnostic='stage='+stage+', reason='+reason;
  let clean=!surface&&!activationPending&&!nativePending&&baseline===undefined;
  if(owner&&!activationPending&&!nativePending&&baseline!==undefined)try{
   if(surface==='preview')await closePreview();
   if(surface==='closing')await wait('closed');
   if(surface==='node_menu'||surface==='port_menu'){
    if(await inspect('own_menu',{surface,port:activePort}))await page.keyboard.press('Escape');
    await wait('closed');
   }
   clean=await inspect('package')===baseline;
  }catch{clean=false;}
  return result(clean?'NOT_APPLIED':'AMBIGUOUS',{},'SCENARIO_VARIABLE_READ_REFUSED',
   'The original scenario and variable read could not be verified ('+diagnostic+').');
 }finally{
  await owner?.dispose().catch(()=>{});
 }
}

function bindScenarioVariables(task){
 class Refusal extends Error {}
 const fail=reason=>{throw new Refusal(reason);};
 const app=globalThis.bg?.app,prep=globalThis.__loginomDockPreparationV1,ref=task.workflowRef;
 const receipt=prep?.receipts?.get(task.sourceOperation),session=receipt?.stepSession,pack=receipt?.packageNode;
 const workflow=receipt?.nodeTargetWorkflowNode??receipt?.stepWorkflowNode,packageData=pack?.Package,nativeSession=session?.nativeSession;
 const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
 const card=main?.Items.Workspace.getActiveTab(),model=card?.Controller?.FController;
 const diagram=model?.FDiagram,graph=diagram?.FmxGraph;
 const nodes=diagram?.FNodes?.FCollection?.filter(n=>n.FIconCls==='bg-vendor-icon-modelvariables')??[];
 const [node]=nodes,nodeCell=node?.FCell,nodeData=node?.data,nodeGuid=node?.FGuid;
 const outputPorts=()=>node?.FPorts?.flatMap(group=>group.FCollection).filter(port=>port.FType===1&&port.FSubType===3);
 const collection=outputPorts();
 const ports=new Map([3,4].map(i=>[i,{port:collection?.[i],guid:collection?.[i]?.FGuid,cell:collection?.[i]?.FCell}]));
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
 const one=(tid,reason,shown=false)=>{
  const es=shown?exact(tid).filter(visible):exact(tid);
  if(es.length!==1)fail(reason);
  return es[0];
 };
 const root=ref.prefix+';ModelForm;PreviewWindow',formTid=root+';PreviewForm;VariablesForm',gridTid=formTid+';grdValuePreview';
 const menu=()=>exact('mn').filter(visible);
 const previews=()=>exact(root).filter(visible);
 const blocked=allowed=>[...document.querySelectorAll('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg')]
  .some(e=>visible(e)&&!(allowed?.contains(e)));
 const check=()=>{
  if(Date.now()>=task.deadline)fail('deadline');
  if(location.origin!==task.origin||location.pathname!==task.pathname||app?.Version!=='7.4.2'||globalThis.bg?.app!==app
   ||prep!==globalThis.__loginomDockPreparationV1||prep.document!==document||prep.id!==task.documentId||prep.stepActivation
   ||prep.connectionGuard?.get(task.sessionId)?.pending||receipt!==prep.receipts.get(task.sourceOperation)
   ||receipt?.phase!=='verified'||receipt.workflowId!==ref.workflow_id||JSON.parse(receipt.request).session!==task.sessionId)fail('preparation_owner');
  if(!conn||!nativeSession||receipt.stepSession!==session||session.connection!==conn||session.nativeSession!==nativeSession
   ||conn.Session!==nativeSession||session.remote!==conn.FRemoteSession
   ||session.local!==conn.FSession||session.account!==task.account||conn.Connected!==true||conn.UserName!==task.account||main.FReconnecting===true
   ||app.Application.FInstance.FMainForm!==main||main.FMapTree.FServerConnection!==conn)fail('session_owner');
  if(!packageData||receipt.packageNode!==pack||pack.Package!==packageData||pack.ReadOnly!==task.readOnly)fail('package_owner');
  const tab=one(ref.tab_tid,'workflow_owner',true);
  if(!card||main.Items.Workspace.getActiveTab()!==card
   ||card.Controller.FController!==model||!workflow||card.Controller.Node.data.node!==workflow
   ||(receipt.nodeTargetWorkflowNode??receipt.stepWorkflowNode)!==workflow
   ||tab!==receipt.tab||!tab.classList.contains('x-tab-active'))fail('workflow_owner');
  const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')];
  if(crumbs.length!==ref.navigation_path.length||crumbs.some((el,i)=>el.getAttribute('data-tid')!==ref.navigation_path[i].tid
   ||el.textContent.trim()!==ref.navigation_path[i].label))fail('crumb_mismatch');
  if(!(model instanceof app.ModelForm)||!graph||model.FDiagram!==diagram||diagram.FmxGraph!==graph
   ||graph.container!==one(ref.prefix+';ModelForm;cmpDiagram','graph_owner',true))fail('graph_owner');
  if(nodes.length!==1||!nodeGuid||!nodeCell||!nodeData||node.FGuid!==nodeGuid||node.FCell!==nodeCell||node.data!==nodeData
   ||diagram.FNodes.FCollection.filter(n=>n.FIconCls==='bg-vendor-icon-modelvariables').some(n=>n!==node)
   ||!diagram.FNodes.FCollection.includes(node)||node.FIconCls!=='bg-vendor-icon-modelvariables')fail('node_owner');
 };
 const bindPort=i=>{
  const entry=ports.get(i),port=entry?.port,group=outputPorts();
  if(group?.length!==5)fail('ports_group');
  if(!port||!entry.guid||!entry.cell||group[i]!==port||port.FGuid!==entry.guid
   ||port.FCell!==entry.cell||port.parent!==node||port.FCell.parent!==nodeCell||!port.data
   ||port.FType!==1||port.FSubType!==3||(port.FPortIndex??i)!==i
   ||node.FPorts.flatMap(g=>g.FCollection).filter(p=>p.FGuid===entry.guid).length!==1)fail('port_owner');
  return port;
 };
 const idle=allowed=>pack.HasRunningNodes()===false&&!node.FRunning&&!blocked(allowed);
 const locked=port=>node.FLocked===true||port.FLocked===true;
 const visibleIn=(tid,root)=>exact(tid).filter(el=>root.contains(el)&&visible(el));
 const cachedForms=pf=>{
  const cache=pf?.FFormCache;
  return cache instanceof Map?[...cache.values()]:Object.values(cache??{});
 };
 const storeBusy=store=>store.isLoading()!==false||store.hasPendingLoad?.()===true;
 const point=(el,reason,cell)=>{
  if(!el||!visible(el))fail(reason);
  const b=el.getBoundingClientRect(),g=graph.container.getBoundingClientRect();
  for(const [dx,dy] of [[.5,.5],[.25,.25],[.75,.75]]){
   const x=b.x+b.width*dx,y=b.y+b.height*dy,hit=document.elementFromPoint(x,y);
   const sameSvg=cell&&el.ownerSVGElement&&hit?.ownerSVGElement===el.ownerSVGElement&&graph.container.contains(hit);
   if(hit&&(el===hit||el.contains(hit)||sameSvg)&&(!cell||graph.getCellAt(x-g.x+graph.container.scrollLeft,y-g.y+graph.container.scrollTop)===cell))
    return {x,y};
  }
  fail(reason);
 };
 const nodeMenuOwned=()=>{
  const selected=graph.getSelectionCells();
  return selected.length===1&&(selected[0]===nodeCell||selected[0]===node.FLabel?.FCell);
 };
 const menuOwned=(component,owned)=>{
  const [el,...others]=menu();
  if(!el)return false;
  if(others.length||el!==component?.el?.dom||Ext.getCmp(el.id)!==component||!owned)fail('menu_owner');
  return true;
 };
 const command=(name,component,owned,reason)=>{
  if(!menuOwned(component,owned))return null;
  const el=one('mn;'+name,reason,true);
  if(!component.el.dom.contains(el)||el.closest('.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"],:disabled'))fail(reason);
  return point(el,reason);
 };
 const snapshotRows=items=>items.map(record=>({record,data:record?.data,generation:record?.generation}));
 const sameRows=(records,items)=>records.length===items.length&&records.every(({record,data,generation},index)=>
  record===items[index]&&record?.data===data&&record?.generation===generation);
 const portBindings=new Map(),priorStores=new Map(),priorRecords=new Set(),priorForms=new Map();
 let priorShowCall;
 const previewOwner=i=>{
  const port=bindPort(i),manager=model.FPreviewManager,pf=manager?.FPreviewForm,[window,...others]=previews();
  const showCall=manager?.FShowDataLastCall;
  if(!window||others.length)return {pendingReason:'preview_visibility'};
  if(manager?.FPreviewWindow?.FView?.el?.dom!==window)return {pendingReason:'preview_window_mismatch'};
  if(pf?.FCurrentPreviewNode!==node)return {pendingReason:'preview_node_switching'};
  if(pf.FCurrentPreviewPort!==port||port.FStatus!==1||port.data!==portBindings.get(i)
   ||showCall&&(showCall.Node!==node||showCall.Port!==port))return {pendingReason:'preview_port_switching'};
  if(!idle(window))return {pendingReason:'preview_busy'};
  return {port,pf,window,showCall};
 };
 const verifyCachedOutput=async(portData,source,count,stable,pf)=>{
  const iface=globalThis.bg?.IBGVariables,session=nativeSession.$S;
  if(!iface||!session||portData.$S!==session||source.$S!==session
   ||typeof portData.get_Output!=='function'||typeof source.get_Active!=='function'
   ||typeof source.get_Count!=='function')return false;
  const owned=new Set(),borrowed=new Set([portData,nodeData,nativeSession,session,source,
   ...cachedForms(pf).map(form=>form?.FVariables),...Array.from(priorForms.values(),entry=>entry.source)]);
  const acquire=proxy=>{if(proxy&&!borrowed.has(proxy))owned.add(proxy);return proxy;};
  let timedOut=false,timer;
  const guard=()=>{
   if(timedOut||Date.now()>=task.readDeadline)fail('deadline');
   stable();
  };
  const probe=async()=>{
   let verified=false,pending=false;
   try{
    guard();
    const output=acquire(await portData.get_Output());
    guard();
    if(output?.$S!==session)fail('output_session');
    const variables=acquire(await output.QueryInterface?.(iface));
    guard();
    if(variables===source&&await variables.get_Active()===true){
     guard();
     verified=await variables.get_Count()===count;
    }
   }catch{verified=false;}
   finally{
    // A timed-out native call can still hold these references.
    for(const proxy of [...owned].reverse()){
     if(timedOut)break;
     if(cachedForms(model.FPreviewManager?.FPreviewForm).some(form=>form?.FVariables===proxy))continue;
     try{await proxy.dispose();}catch{pending=true;}
    }
   }
   if(pending)return {failed:true,pending:true};
   if(!verified||timedOut)return false;
   guard();
   return true;
  };
  const timeout=new Promise(resolve=>{
   timer=setTimeout(()=>{
    timedOut=true;
    resolve({failed:true,pending:true});
   },Math.max(0,task.readDeadline-Date.now()));
  });
  try{return await Promise.race([probe(),timeout]);}
  finally{clearTimeout(timer);}
 };
 const inspect=async({mode,port:i,names,codecs,surface})=>{
  check();
  if(mode==='closed')return !menu().length&&!previews().length&&idle()?true:null;
  if(mode==='close'){
   const window=one(root,'preview_close',true),[close,...others]=visibleIn(root+';p.h;close',window);
   const manager=model.FPreviewManager,previewNode=manager?.FPreviewForm?.FCurrentPreviewNode;
   if(manager?.FPreviewWindow?.FView?.el?.dom!==window||previewNode&&previewNode!==node||!close||others.length)
    fail('preview_close');
   return point(close,'preview_close');
  }
  if(mode==='ready'){
   if(previews().length||menu().length)fail('surface_open');
   return idle()&&bindPort(i).FStatus===1?true:null;
  }
  if(mode==='package'){
   if(!idle()||previews().length||menu().length)fail('surface_busy');
   if(typeof nativeSession.IsPackageModified!=='function')fail('package_modified_unavailable');
   let dirty;
   try{dirty=await nativeSession.IsPackageModified(packageData);}
   catch{fail('package_modified_rejected');}
   check();
   if(typeof dirty!=='boolean')fail('package_modified_type');
   if(!idle()||previews().length||menu().length)fail('surface_busy');
   return dirty;
  }
  if(mode==='own_menu')return surface==='node_menu'?menuOwned(model.FNodeContextMenu,nodeMenuOwned())
   :menuOwned(model.FPortContextMenu,model.FCurrentPortMenu===bindPort(i));
  // The built-in Variables node need not be selectable. Activate its bound
  // model node through the same asynchronous call as the Dashboard adapter.
  if(mode==='native_available'||mode==='native_activate'){
   if(!idle()||previews().length||menu().length)fail('surface_busy');
   const port=bindPort(i);
   if(locked(port)){
    // Closing the Variables wizard can leave the inactive node locked.
    if(mode==='native_available')return {pendingReason:'node_locked'};
    fail('node_locked');
   }
   const bg=globalThis.bg,{Out,ReleaseObject}=globalThis;
   const execute=bg.TBGProcessingMode?.pmExecute,asynchronous=bg.TBGNodeActivateMode?.namAsynchronous;
   const available=!!conn.Session.$S&&nodeData.$S===conn.Session.$S&&execute!=null&&asynchronous!=null
    &&[bg.AsyncInvoker,nodeData.ActivateCancellable,Out,ReleaseObject].every(fn=>typeof fn==='function');
   if(mode==='native_available')return available;
   if(!available)fail('activation_unavailable');
   if(port.FStatus===1)return true;
   const cancellation=new Out();
   try{await bg.AsyncInvoker(nodeData,nodeData.ActivateCancellable,null)(execute,cancellation,asynchronous);}
   finally{ReleaseObject(cancellation.value);}
   return true;
  }
  const nodeDom=graph.view.getState(nodeCell)?.shape?.node;
  if(!graph.container.contains(nodeDom))fail('node_drawing');
  if(mode==='node'||mode==='port'){
   if(!idle()||previews().length||menu().length)fail('surface_busy');
   const port=bindPort(i);
   if(mode==='node'){
    if(locked(port))fail('node_locked');
    return {...point(nodeDom,'node_hit_test',nodeCell),selected:nodeMenuOwned()};
   }
   const el=graph.view.getState(port.FCell)?.shape?.node;
   if(port.FStatus!==1||!graph.container.contains(el))fail('port_drawing');
   portBindings.set(i,port.data);
   return point(el,'port_hit_test',port.FCell);
  }
  if(mode==='activate'){
   if(!idle()||previews().length)fail('surface_busy');
   if(locked(bindPort(i)))fail('node_locked');
   return command('mniActivateNode',model.FNodeContextMenu,nodeMenuOwned(),'menu_activate_missing');
  }
  if(mode==='preview'){
   if(!idle()||previews().length)fail('surface_busy');
   const port=bindPort(i);
   if(port.FStatus!==1||port.data!==portBindings.get(i))fail('port_owner');
   const target=command('mniShowDataPreview',model.FPortContextMenu,model.FCurrentPortMenu===port,'menu_preview_missing');
   if(target){
    const manager=model.FPreviewManager;
    const forms=cachedForms(manager?.FPreviewForm).filter(form=>form?.FVariablesStore);
    if(forms.some(form=>storeBusy(form.FVariablesStore)))return {pendingReason:'previous_store_loading'};
    priorShowCall=manager?.FShowDataLastCall;
    priorStores.clear();
    priorRecords.clear();
    priorForms.clear();
    for(const form of forms){
     const store=form.FVariablesStore;
     priorStores.set(store,store.loadCount??0);
     const items=store.getData()?.items;
     if(items===undefined&&priorStores.get(store)===0)continue;
     if(!Array.isArray(items))fail('store_snapshot');
     for(const record of items)priorRecords.add(record);
     if(form.FVariables&&form.IsNodeDeactivated!==true&&store.complete===true)
      priorForms.set(form,{store,source:form.FVariables,records:items.slice()});
    }
   }
   return target;
  }
  if(mode!=='read')fail('inspect_mode');
  const {port,pf,window,showCall,pendingReason}=previewOwner(i);
  if(pendingReason)return {pendingReason};
  const [formEl,...otherForms]=visibleIn(formTid,window),[gridEl,...otherGrids]=visibleIn(gridTid,window);
  if(!formEl||otherForms.length)return {pendingReason:'form_visibility'};
  if(!gridEl||otherGrids.length||!formEl.contains(gridEl))return {pendingReason:'grid_visibility'};
  const form=Ext.getCmp(formEl.id)?.Controller,grid=Ext.getCmp(gridEl.id);
  if(form?.constructor?.name!=='VariablesForm'||form.FView?.el?.dom!==formEl)return {pendingReason:'form_controller'};
  if(form.IsNodeDeactivated===true)return {pendingReason:'form_deactivated'};
  const formNode=form.FModelNode;
  if(formNode!==nodeData&&(!formNode||globalThis.bg?.ObjectEqualsCached?.(formNode,nodeData)!==true))
   return {pendingReason:'form_node_mismatch'};
  if(cachedForms(pf).filter(v=>v===form).length!==1)return {pendingReason:'form_cache_mismatch'};
  const store=grid?.getStore?.();
  if(grid?.el?.dom!==gridEl||!store||store!==form.FVariablesStore)return {pendingReason:'grid_store_mismatch'};
  const loadCount=store.loadCount;
  if(storeBusy(store)||store.complete!==true||!Number.isSafeInteger(loadCount)||loadCount<1)return {pendingReason:'store_loading'};
  const items=store.getData().items,count=store.getCount(),previousLoad=priorStores.get(store)??0;
  if(!Array.isArray(items)||!Number.isInteger(count)||count<0||count>128||count!==items.length||store.getTotalCount()!==count)fail('store_count');
  if(loadCount<previousLoad)return {pendingReason:'store_refresh_pending'};
  const reuse=items.some(record=>priorRecords.has(record))
   ||loadCount===previousLoad&&(count===0||!showCall||showCall===priorShowCall);
  const source=reuse?form.FVariables:null,sourceSession=source?.$S,records=snapshotRows(items);
  const stable=()=>{
   check();
   const current=previewOwner(i),currentForms=visibleIn(formTid,window),currentGrids=visibleIn(gridTid,window);
   if(current.window!==window||current.pf!==pf||current.showCall!==showCall
    ||cachedForms(pf).filter(v=>v===form).length!==1||currentForms.length!==1||currentForms[0]!==formEl
    ||currentGrids.length!==1||currentGrids[0]!==gridEl||!formEl.contains(gridEl)
    ||Ext.getCmp(formEl.id)?.Controller!==form||form.FView?.el?.dom!==formEl||form.FModelNode!==formNode||form.IsNodeDeactivated===true
    ||Ext.getCmp(gridEl.id)!==grid||grid.el?.dom!==gridEl||form.FVariablesStore!==store||grid.getStore()!==store
    ||source&&(form.FVariables!==source||store.getProxy?.()?.getCollection?.()!==source||store.hasPendingLoad?.()!==false
     ||nativeSession.$S!==sourceSession||port.data.$S!==sourceSession||source.$S!==sourceSession)
    ||store.getData().items!==items||storeBusy(store)||store.complete!==true||store.loadCount!==loadCount
    ||store.getCount()!==count||store.getTotalCount()!==count||!sameRows(records,items))fail('store_changed');
  };
  // Studio can reopen a ready cached form without refreshing its store.
  if(reuse){
   const prior=priorForms.get(form);
   if(!showCall||!source||prior?.store!==store||prior.source!==source||loadCount!==previousLoad
    ||prior.records.length!==count||prior.records.some((record,index)=>record!==items[index])
    ||store.getProxy?.()?.getCollection?.()!==source)
    return {pendingReason:'store_refresh_pending'};
   const verified=await verifyCachedOutput(port.data,source,count,stable,pf);
   if(!verified)return {pendingReason:'store_refresh_pending'};
   if(verified.pending)return verified;
   stable();
  }
  const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'},wanted=new Set(names),seen=new Set(),selected=[];
  for(const [index,record] of items.entries()){
   const d=record?.data;
   if(record?.isModel!==true||typeof d?.Name!=='string'||d.Index!==index)fail('record_index');
   const key=d.Name.toLowerCase();
   if(!wanted.has(key))continue;
   const type=types[d.DataType];
   if(!type||seen.has(key))fail('record_type_or_duplicate');
   seen.add(key);selected.push({id:d.ID,index,name:d.Name,type,label:d.DisplayName});
  }
  const decode=eval('('+codecs.decode+')'),variant=codecs.variant;
  let variantCells=[];
  if(selected.some(row=>row.type==='variant')){
   const readNative=eval('('+variant.variables+')');
   const stableSelection=()=>{
    stable();
    if(selected.some(row=>items[row.index]?.data.Name!==row.name||items[row.index].data.ID!==row.id))fail('store_changed');
   };
   const native=await readNative(port,{count,complete:true,variables:selected},{deadline:task.readDeadline,stable:stableSelection},variant);
   if(native.error)return {failed:true,pending:native.pending};
   variantCells=native.cells;
  }
  return {variables:selected.map(row=>{
   const data=items[row.index].data;
   const raw=row.type==='variant'||data.ValueIsNull===true?null:data.ValueVariant;
   if(raw===undefined)fail('value_undefined');
   let decoded;
   try{decoded=row.type==='variant'?{cell:variantCells[row.index],limitations:[]}:decode(raw,row.type);}
   catch{fail('value_decode');}
   if(!decoded.cell||decoded.limitations.length)fail('value_decode');
   const {native, ...cell}=decoded.cell;
   const variable={name:row.name,source_port:i,cell};
   if(task.include_metadata){
    const metadata={};
    for(const [key,value] of [['display_name',data.DisplayName],['description',data.Description]]){
     if(typeof value==='string' && value.length<=5000)metadata[key]=value;
    }
    if(Object.keys(metadata).length)variable.metadata=metadata;
   }
   return variable;
  })};
 };
 return {inspect:async args=>{
  try{
   const value=await inspect(args);
   return value?.pendingReason?{value:null,pendingReason:value.pendingReason}:{value};
  }
  catch(error){return {reason:error instanceof Refusal?error.message:'unexpected'};}
 }};
}

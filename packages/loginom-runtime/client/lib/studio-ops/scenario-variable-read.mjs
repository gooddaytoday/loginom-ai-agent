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
const variable=object({name,source_port:{enum:[3,4]},cell});
const output=object({
 document_id:id,workflow_id:id,port:{enum:[0,3,4]},package_saved:{const:false},
 variables:{type:'array',minItems:1,maxItems:16,items:variable},
});

export const scenarioVariableReadOp={
 tool:{
  name:'dock_scenario_variable_read',
  description:'Read exact variable names in the prepared module scenario. Port 0 resolves local first and package second. Port 3 is package variables and package metadata. Port 4 is local variables. Pass document_id, workflow_id, port and 1–16 names. System and session variables are unavailable. May activate the built-in scenario variables node. Never saves.',
  inputSchema:object({
   operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'},document_id:id,workflow_id:id,
   port:{type:'integer',minimum:0,maximum:4},names:{type:'array',maxItems:16,items:name},
  },['operation_id','document_id','workflow_id','port']),
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
 },
 action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,output_schema:output},
 enabled:({userProfile})=>userProfile,
 connectionGuard:'in-receipt',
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
  const {port,names}=request,plan=scenarioVariableReadPlan(port,names);
  return {parameters:{port,plan},checkpoint,browserTask:{...checkpoint,port,plan,actionKey}};
 },
 browserCode:task=>`(${readScenarioVariables.toString()})(page,${JSON.stringify(task)},${bindScenarioVariables.toString()},${JSON.stringify({decode:decodePortCell.toString(),variant:variantCapability})})`,
 validateReceipt({parameters,checkpoint},outcome){
  if(outcome.status!=='SUCCEEDED')return;
  const {port,plan}=parameters,actual=outcome.output;
  if(!plan||actual.port!==port||actual.document_id!==checkpoint.documentId||actual.workflow_id!==checkpoint.workflowRef.workflow_id
   ||actual.variables.length!==plan.names.length
   ||actual.variables.some((row,i)=>row.name.toLowerCase()!==plan.names[i]||!plan.ports.includes(row.source_port)))
   throw Error('Scenario variable receipt differs from the admitted read');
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
 const inspect=(mode,extra={})=>owner.evaluate((bound,args)=>bound.inspect(args),{mode,...extra});
 const wait=async(mode,extra)=>{
  while(Date.now()<task.deadline){
   const state=await inspect(mode,extra);
   if(state!==null)return state;
   await page.waitForTimeout(80);
  }
  throw Error('Scenario variable read deadline');
 };
 const closePreview=async()=>{
  const {x,y}=await inspect('close',{port:activePort});
  surface='closing';
  await page.mouse.click(x,y);
  await wait('closed');
  surface=null;
 };
 try{
  owner=await page.evaluateHandle(bind,task);
  baseline=await inspect('package');
  const ready=async port=>(await inspect('ready',{port}))===true;
  const found=new Map();
  for(const port of task.plan.ports){
   const names=task.plan.names.filter(name=>!found.has(name));
   if(!names.length)break;
   if(!await ready(port)){
    const body=await inspect('node');
    surface='node_menu';
    await page.mouse.click(body.x,body.y,{button:'right'});
    const command=await wait('activate',{port});
    activationPending=true;
    await page.mouse.click(command.x,command.y);
    surface=null;
    await wait('ready',{port});
    activationPending=false;
   }
   const point=await inspect('port',{port});
   activePort=port;surface='port_menu';
   await page.mouse.click(point.x,point.y,{button:'right'});
   const command=await wait('preview',{port});
   surface='preview';
   await page.mouse.click(command.x,command.y);
   const rows=await wait('read',{port,names,codecs});
   nativePending=rows.pending===true;
   if(rows.failed)throw Error('Scenario variable preview unavailable');
   await closePreview();
   for(const row of rows.variables)found.set(row.name.toLowerCase(),row);
  }
  if(await inspect('package')!==baseline)throw Error('Scenario package changed');
  if(found.size!==task.plan.names.length)
   return result('NOT_APPLIED',{},'SCENARIO_VARIABLE_UNAVAILABLE','A requested variable is unavailable in this scope.');
  const variables=task.plan.names.map(name=>found.get(name));
  const outcome=result('SUCCEEDED',{document_id:task.documentId,workflow_id:task.workflowRef.workflow_id,port:task.port,package_saved:false,variables});
  // MCP delivers both the structured receipt and its escaped text copy.
  if(new TextEncoder().encode(JSON.stringify(outcome)).length>14000)
   return result('NOT_APPLIED',{},'SCENARIO_VARIABLE_BYTE_LIMIT','The requested values exceed the read limit.');
  return outcome;
 }catch{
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
  return result(clean?'NOT_APPLIED':'AMBIGUOUS',{},'SCENARIO_VARIABLE_READ_REFUSED','The original scenario and variable read could not be verified.');
 }finally{
  await owner?.dispose().catch(()=>{});
 }
}

function bindScenarioVariables(task){
 const fail=()=>{throw Error('Scenario variable owner or preview changed');};
 const app=globalThis.bg?.app,prep=globalThis.__loginomDockPreparationV1,ref=task.workflowRef;
 const receipt=prep?.receipts?.get(task.sourceOperation),session=receipt?.stepSession,pack=receipt?.packageNode;
 const workflow=receipt?.nodeTargetWorkflowNode??receipt?.stepWorkflowNode,packageData=pack?.Package;
 const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
 const card=main?.Items.Workspace.getActiveTab(),model=card?.Controller?.FController;
 const diagram=model?.FDiagram,graph=diagram?.FmxGraph;
 const nodes=diagram?.FNodes?.FCollection?.filter(n=>n.FIconCls==='bg-vendor-icon-modelvariables')??[];
 const [node]=nodes,nodeCell=node?.FCell,nodeData=node?.data,nodeGuid=node?.FGuid;
 const collection=node?.FPorts?.[1]?.FCollection;
 const ports=new Map([3,4].map(i=>[i,{port:collection?.[i],guid:collection?.[i]?.FGuid,cell:collection?.[i]?.FCell}]));
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
 const one=(tid,shown=false)=>{
  const es=shown?exact(tid).filter(visible):exact(tid);
  if(es.length!==1)fail();
  return es[0];
 };
 const root=ref.prefix+';ModelForm;PreviewWindow',formTid=root+';PreviewForm;VariablesForm',gridTid=formTid+';grdValuePreview';
 const menu=()=>exact('mn').filter(visible);
 const previews=()=>exact(root).filter(visible);
 const blocked=allowed=>[...document.querySelectorAll('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg')]
  .some(e=>visible(e)&&!(allowed?.contains(e)));
 const check=()=>{
  const tab=one(ref.tab_tid,true),crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')];
  if(Date.now()>=task.deadline||location.origin!==task.origin||location.pathname!==task.pathname||app?.Version!=='7.4.2'
   ||prep!==globalThis.__loginomDockPreparationV1||prep.document!==document||prep.id!==task.documentId||prep.stepActivation
   ||prep.connectionGuard?.get(task.sessionId)?.pending||receipt!==prep.receipts.get(task.sourceOperation)
   ||receipt?.phase!=='verified'||receipt.workflowId!==ref.workflow_id||JSON.parse(receipt.request).session!==task.sessionId
   ||!session||session.connection!==conn||session.nativeSession!==conn?.Session||session.remote!==conn.FRemoteSession
   ||session.local!==conn.FSession||session.account!==task.account||conn.Connected!==true||conn.UserName!==task.account||main.FReconnecting===true
   ||!packageData||pack.Package!==packageData||pack.ReadOnly!==task.readOnly
   ||main.FMapTree.FServerConnection!==conn||main.Items.Workspace.getActiveTab()!==card
   ||card.Controller.FController!==model||!workflow||card.Controller.Node.data.node!==workflow
   ||tab!==receipt.tab||!tab.classList.contains('x-tab-active')
   ||crumbs.length!==ref.navigation_path.length||crumbs.some((el,i)=>el.dataset.tid!==ref.navigation_path[i].tid||el.textContent.trim()!==ref.navigation_path[i].label)
   ||!(model instanceof app.ModelForm)||model.FDiagram!==diagram||diagram.FmxGraph!==graph
   ||graph?.container!==one(ref.prefix+';ModelForm;cmpDiagram',true)
   ||nodes.length!==1||!nodeGuid||!nodeCell||!nodeData||node.FGuid!==nodeGuid||node.FCell!==nodeCell||node.data!==nodeData
   ||diagram.FNodes.FCollection.filter(n=>n.FIconCls==='bg-vendor-icon-modelvariables').some(n=>n!==node)
   ||!diagram.FNodes.FCollection.includes(node)||node.FIconCls!=='bg-vendor-icon-modelvariables')fail();
 };
 const bindPort=i=>{
  const entry=ports.get(i),port=entry?.port,group=node.FPorts[1]?.FCollection;
  if(!port||!entry.guid||!entry.cell||group?.length!==5||group[i]!==port||port.FGuid!==entry.guid
   ||port.FCell!==entry.cell||port.parent!==node||port.FCell.parent!==nodeCell||!port.data
   ||port.FType!==1||port.FSubType!==3||(port.FPortIndex??i)!==i
   ||node.FPorts.flatMap(g=>g.FCollection).filter(p=>p.FGuid===entry.guid).length!==1)fail();
  return port;
 };
 const idle=allowed=>pack.HasRunningNodes()===false&&!node.FRunning&&!blocked(allowed);
 const point=(el,cell)=>{
  if(!el||!visible(el))fail();
  const b=el.getBoundingClientRect(),g=graph.container.getBoundingClientRect();
  for(const [dx,dy] of [[.5,.5],[.25,.25],[.75,.75]]){
   const x=b.x+b.width*dx,y=b.y+b.height*dy,hit=document.elementFromPoint(x,y);
   if(hit&&(el===hit||el.contains(hit))&&(!cell||graph.getCellAt(x-g.x+graph.container.scrollLeft,y-g.y+graph.container.scrollTop)===cell))
    return {x,y};
  }
  fail();
 };
 const nodeMenuOwned=()=>{
  const selected=graph.getSelectionCells();
  return selected.length===1&&(selected[0]===nodeCell||selected[0]===node.FLabel?.FCell);
 };
 const menuOwned=(component,owned)=>{
  const [el,...others]=menu();
  if(!el)return false;
  if(others.length||el!==component?.el.dom||Ext.getCmp(el.id)!==component||!owned)fail();
  return true;
 };
 const command=(name,component,owned)=>{
  if(!menuOwned(component,owned))return null;
  const el=one('mn;'+name,true);
  if(!component.el.dom.contains(el)||el.closest('.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"],:disabled'))fail();
  return point(el);
 };
 const portBindings=new Map(),priorStores=new Map();
 const previewOwner=i=>{
  const port=bindPort(i),manager=model.FPreviewManager,pf=manager?.FPreviewForm,window=one(root,true);
  if(port.FStatus!==1||port.data!==portBindings.get(i)||manager.FPreviewWindow?.FView.el.dom!==window
   ||pf?.FCurrentPreviewNode!==node||pf.FCurrentPreviewPort!==port||!idle(window))fail();
  return {port,pf,window};
 };
 const inspect=async({mode,port:i,names,codecs,surface})=>{
  check();
  if(mode==='closed')return !menu().length&&!previews().length&&idle()?true:null;
  if(mode==='ready'){
   if(previews().length||menu().length)fail();
   return idle()&&bindPort(i).FStatus===1?true:null;
  }
  if(mode==='package'){
   if(!idle()||previews().length||menu().length)fail();
   const dirty=await conn.Session.IsPackageModified(packageData);
   check();if(!idle()||typeof dirty!=='boolean'||previews().length||menu().length)fail();
   return dirty;
  }
  if(mode==='own_menu')return surface==='node_menu'?menuOwned(model.FNodeContextMenu,nodeMenuOwned())
   :menuOwned(model.FPortContextMenu,model.FCurrentPortMenu===bindPort(i));
  const nodeDom=graph.view.getState(nodeCell)?.shape?.node;
  if(!graph.container.contains(nodeDom))fail();
  if(mode==='node'||mode==='port'){
   if(!idle()||previews().length||menu().length)fail();
   if(mode==='node')return point(nodeDom,nodeCell);
   const port=bindPort(i),el=graph.view.getState(port.FCell)?.shape?.node;
   const tid=el?.getAttribute('data-tid'),nodeTid=nodeDom.getAttribute('data-tid');
   if(port.FStatus!==1||!nodeTid||!graph.container.contains(el)||tid!==null&&tid!==nodeTid+';Output_Var-'+i)fail();
   portBindings.set(i,port.data);
   return point(el,port.FCell);
  }
  if(mode==='activate'){
   if(!idle()||previews().length)fail();
   bindPort(i);
   return command('mniActivateNode',model.FNodeContextMenu,nodeMenuOwned());
  }
  if(mode==='preview'){
   if(!idle()||previews().length)fail();
   const port=bindPort(i);
   if(port.FStatus!==1||port.data!==portBindings.get(i))fail();
   const target=command('mniShowDataPreview',model.FPortContextMenu,model.FCurrentPortMenu===port);
   if(target){
    priorStores.clear();
    for(const form of Object.values(model.FPreviewManager?.FPreviewForm?.FFormCache??{})){
     const store=form?.FVariablesStore;
     if(store)priorStores.set(store,store.loadCount??0);
    }
   }
   return target;
  }
  if(mode==='close'){
   const {window}=previewOwner(i),close=one(root+';p.h;close',true);
   if(!window.contains(close))fail();
   return point(close);
  }
  if(mode!=='read')fail();
  if(!previews().length||!exact(formTid).length||!exact(gridTid).length)return null;
  const {port,pf,window}=previewOwner(i),formEl=one(formTid,true),gridEl=one(gridTid),form=Ext.getCmp(formEl.id)?.Controller,grid=Ext.getCmp(gridEl.id);
  const store=grid?.getStore();
  if(!window.contains(formEl)||form?.constructor?.name!=='VariablesForm'||form.FView.el.dom!==formEl
   ||form.FModelNode!==nodeData||Object.values(pf.FFormCache).filter(v=>v===form).length!==1
   ||grid?.el.dom!==gridEl||!formEl.contains(gridEl)||store!==form.FVariablesStore)fail();
  // Studio may rebind the shared VariablesForm while it still shows a previous port's rows.
  const loadCount=store.loadCount;
  if(store.isLoading()!==false||store.complete!==true||!Number.isSafeInteger(loadCount)||loadCount<1
   ||loadCount<=(priorStores.get(store)??0))return null;
  const items=store.getData().items,count=store.getCount();
  if(!Array.isArray(items)||!Number.isInteger(count)||count<0||count>128||count!==items.length||store.getTotalCount()!==count)fail();
  const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'},wanted=new Set(names),seen=new Set(),selected=[];
  for(const [index,record] of items.entries()){
   const d=record?.data;
   if(record?.isModel!==true||typeof d?.Name!=='string'||d.Index!==index)fail();
   const key=d.Name.toLowerCase();
   if(!wanted.has(key))continue;
   const type=types[d.DataType];
   if(!type||seen.has(key))fail();
   seen.add(key);selected.push({id:d.ID,index,name:d.Name,type,label:d.DisplayName});
  }
  const decode=eval('('+codecs.decode+')'),variant=codecs.variant;
  let variantCells=[];
  if(selected.some(row=>row.type==='variant')){
   const readNative=eval('('+variant.variables+')');
   const stable=()=>{
    check();
    if(previewOwner(i).port!==port||grid.getStore()!==store||store.getData().items!==items
     ||store.isLoading()!==false||store.complete!==true||store.loadCount!==loadCount||store.getCount()!==count||store.getTotalCount()!==count
     ||selected.some(row=>items[row.index]?.data.Name!==row.name||items[row.index].data.ID!==row.id))fail();
   };
   const native=await readNative(port,{count,complete:true,variables:selected},{deadline:task.deadline,stable},variant);
   if(native.error)return {failed:true,pending:native.pending};
   variantCells=native.cells;
  }
  return {variables:selected.map(row=>{
   const raw=row.type==='variant'?null:items[row.index].data.ValueVariant;
   if(raw===undefined)fail();
   const decoded=row.type==='variant'?{cell:variantCells[row.index],limitations:[]}:decode(raw,row.type);
   if(!decoded.cell||decoded.limitations.length)fail();
   const {native, ...cell}=decoded.cell;
   return {name:row.name,source_port:i,cell};
  })};
 };
 check();
 return {inspect};
}

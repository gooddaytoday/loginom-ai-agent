import {captureManagedJavascriptSelection,makeJavascriptManagedSelectionReadCode} from './javascript-managed-selection.mjs';
import {captureJavascriptSelection} from './javascript-owned-selection.mjs';
import {inspectJavascriptVisualizers} from './javascript-output-context.mjs';
import {buildNodeReadRequest,NODE_READ_MODE,nodeReadHandler,alignReadSchema} from './node-read-contract.mjs';
import {JAVASCRIPT_MODULE_POLICY} from './javascript-module-policy.mjs';
const need=(value,message)=>{if(!value)throw Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Retained mappings admit the owner only. The caller must still read a newly
// opened, complete native preview; retained configuration is not fresh data.
export function managedJavascriptPreviewAdmission(history,binding,port,scriptsRun=[]){
 const owner=node=>['document_id','workflow_id','node_id'].every(k=>node?.[k]===binding.node[k]);
 need(binding.document_id===binding.node.document_id&&binding.workflow_ref.workflow_id===binding.node.workflow_id,
  'Managed JavaScript preview owner differs');
 // The runtime itself ran this script as the source of the edit: that run is the latest, and its fresh output names the fields.
 const run=scriptsRun.findLast(r=>owner(r.node));
 if(run){
  need(run.output.port===0&&run.output.fresh===true&&run.output.execution_id===run.execution_id&&run.output.port_guid===port.port_guid
   &&port.index===0&&port.native_index===0&&port.active===true,'Managed JavaScript preview requires the same freshly executed native output zero');
  return {source_operation_id:run.operation_id,execution_id:run.execution_id,schema:run.output.schema};
 }
 need(Array.isArray(history),'Managed JavaScript history unavailable');
 const matches=history.filter(item=>owner(item.request?.target?.ref)||owner(item.outcome?.output?.node));
 need(matches.length>0,'The JavaScript node that feeds this one has not been run in this session, so its fields are not confirmed. '
  +'Run it first with its saved settings: dock_node_apply on it with mode:"script", parameters:{}, inputs:[], finish:"execute", read.ports:[0] and a NEW operation_id');
 need(matches.every(item=>Number.isSafeInteger(item.sequence))
  &&new Set(matches.map(item=>item.sequence)).size===matches.length,'Managed JavaScript history is ambiguous');
 // Existing output reads prove data freshness, not a new source admission.
 // Opening the source wizard can deactivate that output even on discard.
 const observational=item=>item.request?.target?.type==='programming.javascript'
  &&item.request.mode===NODE_READ_MODE&&item.request.parameters?.execution_policy==='existing';
 const candidates=matches.filter(item=>!observational(item));
 need(candidates.length>0,'Managed JavaScript source operation unavailable');
 const latest=candidates.reduce((a,b)=>a.sequence>b.sequence?a:b),request=latest.request,node=latest.outcome?.output;
 let data=node;
 // A settled readonly failure can be followed by a successful retry. Neither
 // may conceal a pending operation, foreign owner or changed native execution.
 const trailing=matches.filter(item=>observational(item)&&item.sequence>latest.sequence);
 need(trailing.every(item=>item.cleanup_confirmed===true&&item.outcome?.cleanup_complete===true
  &&['SUCCEEDED','FAILED'].includes(item.outcome.status)), 'Later existing JavaScript output read is unsettled');
 if(trailing.length){
  const item=trailing.reduce((a,b)=>a.sequence>b.sequence?a:b),read=item.outcome.output;
  need(item.outcome.status==='SUCCEEDED'&&read?.status==='SUCCEEDED'&&read.cleanup_complete===true&&owner(read.node)
   &&read.configuration?.status==='not_requested'&&read.execution?.status==='completed'
   &&read.execution.execution_id===node?.execution?.execution_id&&read.output?.verified===true
   &&read.output.execution_id===read.execution.execution_id,
   'Latest existing JavaScript output read owner or native execution differs');
  // Data evidence may come from that read even if the source operation had
  // no preview; it never supplies a replacement source-code admission.
  if(read.output.ports?.some(p=>p.port===0))data=read;
 }
 need(request?.target?.type==='programming.javascript'&&latest.cleanup_confirmed===true
  &&latest.outcome?.status==='SUCCEEDED'&&latest.outcome.action_key==='node.apply'
  &&latest.outcome.operation_id===request.operation_id&&node?.operation_id===request.operation_id
  &&node.status==='SUCCEEDED'&&latest.outcome.cleanup_complete===true&&node.cleanup_complete===true
  &&node.execution?.status==='completed'&&owner(node.node)&&request.document_id===binding.document_id
  &&request.workflow_ref?.workflow_id===binding.workflow_ref.workflow_id,
  'Latest managed JavaScript operation is not settled for this owner');
 const reread=request.mode===NODE_READ_MODE;
 if(reread){
  nodeReadHandler({revision:'preview'}).validate(request.parameters,NODE_READ_MODE,request);
  const source=node.output?.javascript_source;
  need(owner(request.target.ref)&&node.configuration?.status==='not_requested'
   &&['source_sha256','source_utf8_bytes','source_lf_lines'].every(key=>source?.[key]===request.parameters.javascript_source[key])
   &&source.source_operation_id===request.parameters.source_operation_id&&source.policy===JAVASCRIPT_MODULE_POLICY
   &&typeof source.settings_sha256==='string'&&/^[a-f0-9]{64}$/.test(source.settings_sha256)
   &&node.phases?.length===6&&['source','workflow','target','finish','execute','read'].every(phase=>
    node.phases.filter(p=>p.phase===phase&&p.receipt_id===request.operation_id+':'+phase&&p.status==='verified').length===1),
   'Managed JavaScript reread source or verified phases differ');
 }
 const read=reread?request:buildNodeReadRequest({operation_id:'preview-admission',source_operation_id:request.operation_id,read:{ports:[0]}},
  {parameters:request,outcome:latest.outcome});
 const outputs=data.output?.ports?.filter(p=>p.port===0),output=outputs?.[0],execution=data.execution?.execution_id;
 need(typeof execution==='string'&&execution.length>0&&data.output?.verified===true&&data.output.cleanup_complete===true
  &&data.output.execution_id===execution&&outputs?.length===1&&output.fresh===true&&output.execution_id===execution
  &&port.index===0&&port.native_index===0&&port.active===true&&output.port_guid===port.port_guid,
  'Managed JavaScript preview requires the same freshly executed native output zero');
 return {source_operation_id:request.operation_id,execution_id:execution,
  schema:reread?alignReadSchema(output.schema,read.parameters.schemas[0].schema):read.parameters.schemas[0].schema};
}

// Browser-only, fixed output-port observer. Visualizers contributes native
// ownership checks only; neither its control nor Setting is used or opened.
export function inspectJavascriptPreviewPort({held,task,ticket=null,capture=false,allowPortRedraw=false},inspectOutput){
 const preparation=globalThis.__loginomDockPreparationV1,form=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
 const tabs=exact(task.workflow_ref.tab_tid),roots=exact(task.workflow_ref.prefix+';ModelForm;cmpDiagram');
 if(preparation!==held.preparation||preparation?.id!==task.owner.document_id
  ||form?.FMapTree?.FServerConnection?.UserName!==held.account
  ||![...(preparation?.receipts?.values()??[])].includes(held.receipt)
  ||held.receipt.phase!=='verified'||held.receipt.workflowId!==task.owner.workflow_id
  ||held.receipt.nodeTargetWorkflowNode!==held.binding.workflow
  ||tabs.length!==1||tabs[0]!==held.tabElement||!tabs[0].classList.contains('x-tab-active')
  ||roots.length!==1||roots[0]!==held.graphRoot)throw Error('Managed preview account or preparation changed');
 inspectOutput({binding:{...held.binding,...held.retained},node:held.node,output:task.output,
  requireSelected:false,targetOrigin:task.targetOrigin,targetBuild:task.targetBuild});
 const graph=held.retained.graph,native=held.retained.native;
 if(native.FLocked===true)throw Error('Managed preview producer is locked');
 const port=native.FPorts.flatMap(list=>list.FCollection).find(p=>p.FGuid===task.output.port_guid);
 const shape=graph.view.getState(native.FCell)?.shape?.node,portElement=graph.view.getState(port.FCell)?.shape?.node;
 const selected=graph.getSelectionCells();
 const portRedrawn=ticket&&ticket.portElement!==portElement;
 const nodeRedrawn=ticket&&ticket.shape!==shape;
 const selectionRedraw=ticket&&allowPortRedraw&&ticket.portElementReplacements===0
  &&Array.isArray(selected)&&selected.length===1&&selected[0]===port.FCell
  &&ticket.portElement?.isConnected===false&&portElement?.isConnected===true;
 if(port.FType!==1||port.FSubType!==1||task.output.native_index!==0
  ||port.FPortIndex!==undefined&&port.FPortIndex!==0
  ||!Array.isArray(selected)||selected.length>1||selected.length===1&&![native.FCell,port.FCell].includes(selected[0])
  ||ticket&&(ticket.port!==port||ticket.portData!==port.data
   ||ticket.portCell!==port.FCell)
  ||portRedrawn&&!selectionRedraw
  ||nodeRedrawn&&!(portRedrawn&&selectionRedraw&&ticket.shape?.isConnected===false&&shape?.isConnected===true
   &&ticket.shape.getAttribute('data-tid')===held.node.tid&&shape.getAttribute('data-tid')===held.node.tid
   &&graph.container.contains(shape)))throw Error('Managed preview native port changed');
 const box=portElement.getBoundingClientRect(),point={x:box.x+box.width/2,y:box.y+box.height/2};
 const hit=document.elementFromPoint(point.x,point.y),interactive=hit?.closest('button,a,input,select,textarea,[role="button"],[role="menuitem"]');
 if(!Object.values(box).every(Number.isFinite)||box.width<=0||box.height<=0
  ||point.x<0||point.y<0||point.x>=innerWidth||point.y>=innerHeight
  ||getComputedStyle(portElement).display==='none'||portElement.closest('.x-item-disabled,.x-grid-row-disabled')
  ||portElement.getAttribute('aria-disabled')==='true'||!hit||!portElement.contains(hit)
  ||hit.closest('[data-tid]')!==portElement||interactive&&interactive!==portElement)
  throw Error('Managed preview port hit point unavailable');
 if(capture)return {shape,port,portData:port.data,portCell:port.FCell,portElement,portElementReplacements:0};
 // Selection redraws the port in Loginom 7.4.2. Rebind only our private ticket,
 // after the unchanged native owner and the current DOM/hit point are verified.
 if(portRedrawn){ticket.portElement=portElement;ticket.portElementReplacements++;}
 // The same confirmed port selection can remount its producer body as well.
 // Rebind only that detached same-tid body during the single port redraw.
 if(nodeRedrawn)ticket.shape=shape;
 return {verified:true,node_id:task.owner.node_id,port_guid:port.FGuid,native_index:0,
  selected:selected.length===1&&selected[0]===port.FCell,point,execution_started:false,
  port_element_replacements:ticket?.portElementReplacements??0};
}

export async function runJavascriptOutputPreview(page,task,capture,inspect){
 const key=Symbol.for('loginom-dock.javascript-output-preview-v1'),leases=page[key]??=new Map();
 const identity=JSON.stringify([task.owner,task.workflow_ref,task.output,task.targetOrigin,task.targetBuild,task.deadline]);
 if(task.mode==='capture'){
  if(leases.has(task.operation_id)||leases.size>=8||Date.now()>=task.deadline)throw Error('Managed preview lease unavailable');
  const handle=await page.evaluateHandle(capture,task),lease={handle,identity};leases.set(task.operation_id,lease);
  try{
   lease.ticket=await page.evaluateHandle(inspect,{held:handle,task,capture:true});
   return await page.evaluate(inspect,{held:handle,ticket:lease.ticket,task});
  }catch(error){
   leases.delete(task.operation_id);try{await lease.ticket?.dispose();}finally{await handle.dispose();}
   // Capture only reads native ownership. Preserve its completed refusal so
   // release can prove that neither selection nor F3 was ever dispatched.
   return {status:'NOT_APPLIED',action_key:'node.javascript.preview.capture.internal',action_revision:'1',
    operation_id:task.operation_id,phase:'capture',effect_possible:false,cleanup_complete:true,
    output:{node_context:task.owner,port_guid:task.output.port_guid,lease_disposed:true,execution_started:false},
    error:{code:'PREVIEW_CAPTURE_REFUSED',message:String(error.message)},trace:[]};
  }
 }
 const lease=leases.get(task.operation_id);
 if(!lease||lease.identity!==identity)throw Error('Managed preview lease changed');
 if(task.mode==='dispose'){
  leases.delete(task.operation_id);try{await lease.ticket.dispose();}finally{await lease.handle.dispose();}return {disposed:true};
 }
 if(Date.now()>=task.deadline)throw Error('Managed preview deadline expired');
 const args={held:lease.handle,ticket:lease.ticket,task};
 if(task.mode==='inspect')return page.evaluate(inspect,{...args,allowPortRedraw:lease.selectReturned===true&&!lease.openAttempted});
 if(!['select','open'].includes(task.mode)||lease[task.mode+'Attempted']||task.mode==='open'&&!lease.selectReturned)
  throw Error('Managed preview gesture already used or lease unavailable');
 const current=await page.evaluate(inspect,args);
 if(JSON.stringify(current)!==JSON.stringify(task.expected)||current.verified!==true
  ||task.mode==='open'&&current.selected!==true||Date.now()>=task.deadline)
  throw Error('Managed preview gesture snapshot changed');
 lease[task.mode+'Attempted']=true;
 if(task.mode==='select')await page.mouse.click(current.point.x,current.point.y);
 if(task.mode==='open'){
  const handle=await lease.ticket.getProperty('portElement'),element=handle.asElement();
  try{
   if(!element)throw Error('Managed preview native port element unavailable');
   await element.press('F3',{timeout:Math.max(1,task.deadline-Date.now())});
  }finally{await handle.dispose();}
 }
 lease[task.mode+'Returned']=true;
 return {status:'SUCCEEDED',action_key:'node.javascript.preview.'+task.mode+'.internal',action_revision:'1',
  operation_id:task.gesture_id,phase:'gesture_returned',effect_possible:true,cleanup_complete:task.mode==='select',
  output:{verified:true,node_context:task.owner,port_guid:task.output.port_guid,execution_started:false},error:null,trace:[]};
}

export function makeJavascriptOutputPreviewCode(task){
 const {mode,output,expected,gesture_id,...base}=task??{};
 makeJavascriptManagedSelectionReadCode({...base,mode:'inspect'});
 need(['capture','inspect','dispose','select','open'].includes(mode)
  &&same(Object.keys(output??{}).sort(),['active','index','native_index','port_guid'])
  &&output.index===0&&output.native_index===0&&output.active===true
  &&typeof output.port_guid==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(output.port_guid),
  'Invalid managed JavaScript preview task');
 if(['select','open'].includes(mode))need(typeof gesture_id==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(gesture_id)
  &&expected?.verified===true&&expected.node_id===base.owner.node_id&&expected.port_guid===output.port_guid
  &&expected.native_index===0&&Number.isFinite(expected.point?.x)&&Number.isFinite(expected.point?.y)
  &&(mode==='select'||expected.selected===true)&&JSON.stringify(expected).length<32768,
  'Invalid managed JavaScript preview gesture');
 else need(expected===undefined&&gesture_id===undefined,'Preview read cannot carry a gesture');
 const capture=`function capture(task){return (${captureManagedJavascriptSelection.toString()})(task,${captureJavascriptSelection.toString()});}`;
 const inspect=`function inspect(args){return (${inspectJavascriptPreviewPort.toString()})(args,${inspectJavascriptVisualizers.toString()});}`;
 return `async page=>(${runJavascriptOutputPreview.toString()})(page,${JSON.stringify(task)},${capture},${inspect})`;
}

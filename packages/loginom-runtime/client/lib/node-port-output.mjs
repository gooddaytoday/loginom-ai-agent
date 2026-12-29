import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';
import {readOutputContext,readVariableRecords} from './node-output-context.mjs';
import {createNativeVariantReader} from './variant-native-read.mjs';
import {decodeVariantFrame} from './variant-native-decode.mjs';
import {adaptCell} from './variant-native-values.mjs';
import {collectNativeRuntime} from './collapse-native-runtime.mjs';
import {nativeRuntimeProfiles,nativeVariablePins,nativeTreePins,nativeDataSourcePins} from './collapse-native-runtime-pins.mjs';
import {nodeOutputCleanupProbeTimeout} from '../../src/call-timeout.mjs';
export const variantCapability={read:createNativeVariantReader.toString(),decode:decodeVariantFrame.toString(),adapt:adaptCell.toString(),collect:collectNativeRuntime.toString(),pins:nativeRuntimeProfiles,treePins:nativeTreePins,
 variables:readNativeVariableCells.toString(),variablePins:nativeVariablePins,sourcePins:nativeDataSourcePins};

export function makeNodeVariableOutputCode(binding,options){
 validatePreparedNodeContext(binding);
 if(!Number.isInteger(options?.port)||options.port<0||options.port>99||!Number.isSafeInteger(options.deadline)
  ||typeof options.operation_id!=='string'||options.execution?.verified!==true||options.execution.owner_verified!==true
  ||options.execution.status!=='completed'||['execution_id','process_id','process_record_id'].some(k=>typeof options.execution[k]!=='string'))throw Error('Variable read requires a completed owned execution');
 return `async page=>(${readNodeVariableOutput.toString()})(page,${JSON.stringify({binding,...options,builtin_snapshot:false})},${readPreparedNodeContext.toString()},${readOutputContext.toString()},${readVariableRecords.toString()},${decodePortCell.toString()},${JSON.stringify(variantCapability)})`;
}

// Private preflight snapshot: it never fabricates an execution receipt.
export function makeBuiltinVariablesPreviewCode(binding,options){
 validatePreparedNodeContext(binding);
 if(options?.port!==4||typeof options.port_guid!=='string'||!Number.isSafeInteger(options.deadline)||typeof options.operation_id!=='string')throw Error('Exact builtin source preview required');
 return `async page=>(${readNodeVariableOutput.toString()})(page,${JSON.stringify({binding,...options,builtin_snapshot:true})},${readPreparedNodeContext.toString()},${readOutputContext.toString()},${readVariableRecords.toString()},${decodePortCell.toString()})`;
}

// Executable variable sources use the native VariablesForm after a real Execute.
// Scalar previews retain their original path. Variant values use the pinned
// native getter, bound to this complete preview and completed execution.
export async function readNodeVariableOutput(page,task,readNode,readOutputs,readRecords,decode,variant){
 const b=task.binding,root=b.workflow_ref.prefix+';ModelForm;PreviewWindow';let effect=false,opened=false,output,error,pending=false,nativeRead=false;
 const remaining=()=>{const n=task.deadline-Date.now();if(n<=0)throw Error('Variable output deadline');return n;};
 // The call stack of a page error would crowd the reason out of the bounded text.
 const said=cause=>String(cause.message).split('\n')[0].slice(0,250);
 const at=t=>page.locator('[data-tid='+JSON.stringify(t)+']:visible');
 const inspect=mode=>page.evaluate(async({task,mode,recordsCode,decoderCode,variant})=>{
  const snapshot=()=>{
  const b=task.binding,a=bg.app,p=globalThis.__loginomDockPreparationV1,exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')],visible=e=>e.checkVisibility({checkVisibilityCSS:true});
  const rs=[...(p?.receipts?.values()??[])].filter(r=>r.phase==='verified'&&r.workflowId===b.workflow_ref.workflow_id&&r.nodeTargetWorkflowNode),r=rs[0];
  if(location.origin!==task.origin||a.Version!==task.build||p?.document!==document||p.id!==b.document_id||!rs.length
   ||rs.some(v=>v.tab!==r.tab||v.packageNode!==r.packageNode||v.nodeTargetWorkflowNode!==r.nodeTargetWorkflowNode))throw Error('Variable output document/workflow changed');
  const tabs=exact(b.workflow_ref.tab_tid),card=a.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),m=card.Controller.FController;
  if(tabs.length!==1||tabs[0]!==r.tab||!tabs[0].classList.contains('x-tab-active')||!(m instanceof a.ModelForm)||card.Controller.Node.data.node!==r.nodeTargetWorkflowNode)throw Error('Variable output graph owner changed');
  const d=m.FDiagram,g=d.FmxGraph,ns=d.FNodes.FCollection.filter(n=>n.FGuid===b.node.node_id),n=ns[0];
  if(ns.length!==1||n.FRunning||(task.builtin_snapshot?n.FIconCls!=='bg-vendor-icon-modelvariables':n.FIconCls==='bg-vendor-icon-modelvariables'||n.FStatus!==1))throw Error('Active executable variable node required');
  const ports=n.FPorts.flatMap(list=>list.FCollection).filter(p=>p.FGuid===task.port_guid),port=ports[0];
  if(ports.length!==1||port.parent!==n||port.FCell.parent!==n.FCell||port.FType!==1||port.FSubType!==3||(!task.builtin_snapshot&&port.FStatus!==1)||!port.data)throw Error('Active variable output owner changed');
  let cached,processIdentity=[];
  if(task.builtin_snapshot){
   const ordered=n.FPorts.flatMap(list=>list.FCollection).filter(p=>p.FType===1&&p.FSubType===3);
   cached=r.nodeTargetPortIdentities?.get(port);
   if(task.port!==4||ordered.length!==5||ordered[4]!==port||!cached||cached.graph!==g||cached.node!==n||cached.cell!==port.FCell||cached.guid!==port.FGuid
    ||cached.data!==port.data||cached.type!==1||cached.subtype!==3||cached.nodeTid!==g.view.getState(n.FCell)?.shape?.node?.getAttribute('data-tid')
    ||cached.tid!==cached.nodeTid+';Output_Var-4')throw Error('Builtin source output identity changed');
   if(mode==='availability')return {source_active:port.FStatus===1};
   if(port.FStatus!==1)throw Error('Builtin source deactivated during preview');
  }else{
  const trees=['ConsoleForm','MF;ConsoleForm'].flatMap(t=>exact(t+';ProgressForm;trpProgress;treepanel;tree'));
  if(trees.length!==1)throw Error('Variable execution tree required');
  const store=Ext.getCmp(trees[0].id)?.getStore(),nativeRoot=store?.getRoot(),prefix=b.document_id+':',id=task.execution.execution_id;
  if(store?.isLoading()!==false||nativeRoot?.data.loaded!==true||!id.startsWith(prefix))throw Error('Variable execution store unavailable');
  const parts=id.slice(prefix.length).split(':'),records=[],parents=new Map(),seen=new Set();
  if(parts.length!==2||String(nativeRoot.internalId)!==parts[0]||!/^[1-9][0-9]*$/.test(parts[1]))throw Error('Variable execution root changed');
  const walk=parent=>{if(!Array.isArray(parent.childNodes))throw Error('Variable process children');for(const record of parent.childNodes){if(seen.has(record)||records.length>=2000||record.data.loading)throw Error('Variable process bound');seen.add(record);records.push(record);parents.set(record,parent);walk(record);}};walk(nativeRoot);
  const groups=records.filter(v=>String(v.data.id)===parts[1]),own=records.filter(v=>v.data.ModelNode===n.data),matches=own.filter(v=>String(v.data.id)===task.execution.process_id&&String(v.internalId)===task.execution.process_record_id);
  if(groups.length!==1||parents.get(groups[0])!==nativeRoot||groups[0].data.Status!==3||groups[0].data.ErrorDetails!==''||groups[0].data.loaded!==true
   ||matches.length!==1||matches[0].data.Status!==3||matches[0].data.ErrorDetails!==''||!String(matches[0].data.id).startsWith(parts[1]+'.')
   ||own.some(v=>BigInt(String(v.data.id).split('.')[0])>BigInt(parts[1])))throw Error('Variable execution is stale or incomplete');
  let ancestor=parents.get(matches[0]);while(ancestor&&ancestor!==groups[0])ancestor=parents.get(ancestor);if(ancestor!==groups[0])throw Error('Variable execution process owner differs');
  processIdentity=[store,nativeRoot,groups[0],matches[0],...own];
  }
  const point=e=>{const box=e.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2,hit=document.elementFromPoint(x,y);if(!visible(e)||x<0||y<0||x>=innerWidth||y>=innerHeight||!(hit===e||e.contains(hit)))throw Error('Variable read target covered');return {x,y};};
  const root=b.workflow_ref.prefix+';ModelForm;PreviewWindow',pf=m.FPreviewManager?.FPreviewForm,windows=exact(root).filter(visible);
  if(mode==='port'){
   if(windows.length||exact('mn').some(visible))throw Error('A previous preview or menu is open');
   const drawings=exact(task.builtin_snapshot?cached.tid:task.port_tid).filter(e=>g.container.contains(e));
   // Inside a submodel Loginom draws the graph 3 px away from its own coordinates: at a small scale the centre of a port is a
   // link or nothing there. Another node at that place still refuses, and the opened menu is checked to be of this port.
   const gb=g.container.getBoundingClientRect(),nativeHit=e=>{const box=e.getBoundingClientRect(),hit=g.getCellAt(box.x-gb.x+g.container.scrollLeft+box.width/2,box.y-gb.y+g.container.scrollTop+box.height/2);return !hit||hit.edge===true||hit===port.FCell;};
   const native=task.builtin_snapshot?g.view.getState(port.FCell)?.shape?.node:undefined;
   if(task.builtin_snapshot){
    const tid=native?.getAttribute('data-tid');
    if(!native||!g.container.contains(native)||drawings.length>1||tid!==null&&(tid!==cached.tid||drawings[0]!==native))throw Error('Unique variable port drawing required');
   }else if(drawings.length!==1)throw Error('Unique variable port drawing required');
   // The SVG retaining the port data-tid can cover the unlabelled native <g>.
   const drawing=drawings[0]??native;
   if((native&&native!==drawing&&!nativeHit(native))||!nativeHit(drawing))throw Error('Variable output native hit changed');
   return point(drawing);
  }
  if(mode==='menu'){
   const menus=exact('mn').filter(visible),es=exact('mn;mniShowDataPreview').filter(visible);
   if(menus.length!==1||m.FPortContextMenu?.el.dom!==menus[0]||Ext.getCmp(menus[0].id)!==m.FPortContextMenu||m.FCurrentPortMenu!==port
    ||es.length!==1||!menus[0].contains(es[0])||es[0].closest('.x-item-disabled,.x-menu-item-disabled'))throw Error('Owned variable preview command required');return point(es[0]);
  }
  if(windows.length!==1||m.FPreviewManager.FPreviewWindow.FView.el.dom!==windows[0]||pf?.FCurrentPreviewNode!==n||pf.FCurrentPreviewPort!==port)throw Error('Variable preview native owner changed');
  if(mode==='close'){
   const es=exact(root+';p.h;close').filter(visible);if(es.length!==1||!windows[0].contains(es[0]))throw Error('Owned variable preview Close required');return point(es[0]);
  }
  const forms=exact(root+';PreviewForm;VariablesForm').filter(visible),es=exact(root+';PreviewForm;VariablesForm;grdValuePreview'),grid=es.length===1&&Ext.getCmp(es[0].id),form=forms.length===1&&Ext.getCmp(forms[0].id)?.Controller;
  if(forms.length!==1||!windows[0].contains(forms[0])||form?.constructor?.name!=='VariablesForm'||form.FView.el.dom!==forms[0]||form.FModelNode!==n.data
   ||Object.values(pf.FFormCache).filter(v=>v===form).length!==1||!grid||grid.el.dom!==es[0]||!forms[0].contains(es[0])||grid.getStore()!==form.FVariablesStore)throw Error('Bound native VariablesForm required');
  const store=grid.getStore(),records=eval('('+recordsCode+')'),decode=eval('('+decoderCode+')');
  if(!task.builtin_snapshot&&store.getData().items.some(r=>r.data.DataType===6))return {native:true,port,store,
   metadata:records(store,'preview',decode,false,{metadataOnly:true}),
   identities:[p,r,card,m,n,n.data,n.data.$,n.data.$?.$I,n.data.$?.$OW,n.data.$?.$O,n.data.$S,
    port,port.data,port.data.$,port.data.$?.$I,port.data.$?.$OW,port.data.$?.$O,port.data.$S,form,grid,store,...processIdentity,...store.getData().items],
   fingerprint:JSON.stringify(store.getData().items.map(r=>r.data.ValueVariant))};
  return records(store,'preview',decode);
  };
  const initial=snapshot();if(!initial.native)return initial;
  const stable=()=>{const current=snapshot();if(!current.native||current.identities.length!==initial.identities.length
   ||current.identities.some((v,i)=>v!==initial.identities[i])||current.fingerprint!==initial.fingerprint
   ||JSON.stringify(current.metadata)!==JSON.stringify(initial.metadata))throw Error('Variable native owner/store/execution changed');};
  const result=await eval('('+variant.variables+')')(initial.port,initial.metadata,{deadline:task.deadline,stable},variant);
  if(result.error)return {native_error:result.error,native_pending:result.pending};
  stable();return {...eval('('+recordsCode+')')(initial.store,'preview',eval('('+decoderCode+')'),false,{variantCells:result.cells}),native_read:true};
 },{task,mode,recordsCode:readRecords.toString(),decoderCode:decode.toString(),variant});
 try{
  const before=await readNode(page,b);if(!before.verified||before.surface!=='graph')throw Error('Variable output graph unavailable');
  if(task.builtin_snapshot){
   const state=await inspect('availability');
   if(!state.source_active)return {status:'SUCCEEDED',verified:true,source_active:false,independent_readback:false,effect_possible:false,cleanup_complete:true,node_context:before};
  }else{
  const inventory=await readOutputs(page,b,readNode),ports=inventory.variable_ports?.filter(p=>p.index===task.port);
  if(!inventory.verified||ports?.length!==1||!ports[0].active)throw Error('Requested active variable output absent');
  task={...task,port_guid:ports[0].port_guid,port_tid:ports[0].tid};
  }
  const point=await inspect('port');effect=true;await page.mouse.click(point.x,point.y,{button:'right'});
  await at('mn;mniShowDataPreview').waitFor({state:'visible',timeout:remaining()});const command=await inspect('menu');await page.mouse.click(command.x,command.y);opened=true;
  await page.waitForFunction(t=>{const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')],grid=es.length===1&&Ext.getCmp(es[0].id);return typeof grid?.getStore==='function'&&grid.getStore().isLoading()===false&&grid.getStore().complete===true&&grid.getStore().loadCount>=1;},root+';PreviewForm;VariablesForm;grdValuePreview',{timeout:remaining()});
  const inventory=await inspect('inventory');
  if(inventory.native_error){pending=inventory.native_pending;throw Error(inventory.native_error);}
  nativeRead=inventory.native_read===true;delete inventory.native_read;
  output={...inventory,port:task.port,kind:'variables',port_guid:task.port_guid,read_id:task.operation_id,
   execution_id:task.builtin_snapshot?null:task.execution.execution_id,source:task.builtin_snapshot?'snapshot':'execution',native_source:'VariablesForm',fresh:!task.builtin_snapshot,freshness_basis:task.builtin_snapshot?'active_builtin_variables_preview':'completed_execution_variables_preview'};
 }catch(cause){error=said(cause);}
 // Loginom redraws the scheme while its preview goes away, so one early look proves nothing: the same look is repeated.
 const settled=async look=>{const until=Math.min(task.deadline,Date.now()+15000);for(;;){try{return await look();}catch(cause){if(Date.now()>=until)throw cause;}await page.waitForTimeout(100);}};
 let clean=!effect,nodeContext=null,unclosed;
 if(!effect)nodeContext=await readNode(page,b).catch(()=>null);
 else if(pending)unclosed='its native read is unsettled';
 else try{
  if(opened){const point=await settled(()=>inspect('close'));await page.mouse.click(point.x,point.y);}
  else await page.keyboard.press('Escape');
  // Native preview redraw can retain an unbound hover port until pointer exit.
  if(nativeRead)await page.mouse.move(10,10);
  nodeContext=await settled(async()=>{
   if(await page.evaluate(ts=>ts.some(t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')].some(e=>e.checkVisibility({checkVisibilityCSS:true}))),[root,'mn']))throw Error('the preview or the port menu is still open');
   const after=await readNode(page,b);if(after.verified!==true||after.surface!=='graph')throw Error('the scheme is not back: '+(after.reason??after.surface??'still loading'));
   return after;
  });
  clean=true;
 }catch(cause){unclosed=said(cause);}
 if(!clean)error=((error??'The variables were read')+'; the preview is not confirmed closed: '+unclosed).slice(0,500);
 const read=!!output&&!error;
 return {status:read?'SUCCEEDED':effect?'AMBIGUOUS':'NOT_APPLIED',verified:read,effect_possible:effect,cleanup_complete:clean,node_context:nodeContext,...(pending?{native_pending:true}:{}),...(read?{output,...(task.builtin_snapshot?{source_active:true,independent_readback:true,variables:output.variables}:{})}:{}),...(error?{error}:{})};
}

// Fixed W1 chain and method1141 only. No generic method IDs or inferred tags.
// Timeout/uncertain native release retains all proxies for browser shutdown.
export async function readNativeVariableCells(port,metadata,{deadline,stable},capability){
 const need=(ok,message)=>{if(!ok)throw Error('Variable native read: '+message);};
 const session=port.data.$S,portIdentity=port.data.$,portOwner=portIdentity?.$OW,portObject=portIdentity?.$O,handles=[],methods=[];
 let reader,bytes=0,cells,error,pending=false;
 const check=()=>{
  stable();need(Date.now()<deadline,'deadline');
  need(port.data.$===portIdentity&&portIdentity?.$I===1081&&Number.isInteger(portOwner)&&portOwner>=0&&Number.isInteger(portObject)
   &&portIdentity.$OW===portOwner&&portIdentity.$O===portObject,'port identity');
  need(port.data.$S===session&&session.$FDisposed===false&&session.$FPendingDisconnect===false&&session.$FTransportStatus===0
   &&session.$T?.FFinished===false&&session.$T.FDisconnected===false&&session.$T.$FSocket?.readyState===1,'session');
  for(const h of handles)need(h.proxy.$S===session&&h.proxy.$===h.identity&&h.identity.$I===h.interfaceId
   &&h.identity.$OW===h.owner&&h.identity.$O===h.object,'proxy identity');
  for(const m of methods)need(m.object[m.name]===m.fn,'loaded variable implementation changed');
 };
 const pin=async(object,name,key)=>{check();const fn=object[name];need(typeof fn==='function','method '+key);
  const text=new TextEncoder().encode(Function.prototype.toString.call(fn));
  const hash=Array.from(new Uint8Array(await (crypto.subtle?crypto.subtle.digest('SHA-256',text):globalThis.__loginomDockSha256(text)))).map(n=>n.toString(16).padStart(2,'0')).join('');
  need(hash===capability.variablePins[key],'loaded implementation '+key);methods.push({object,name,fn});check();};
 const call=async fn=>{check();const value=await fn();check();return value;};
 const acquire=async(fn,interfaceId)=>call(async()=>{const proxy=await fn(),identity=proxy?.$;
  handles.push({proxy,identity,interfaceId,owner:identity?.$OW,object:identity?.$O});
  need(proxy&&identity&&identity.$I===interfaceId&&Number.isInteger(identity.$OW)&&identity.$OW>=0&&Number.isInteger(identity.$O),'interface'+interfaceId);return proxy;});
 try{
  need(port.data.$?.$I===1081&&metadata.complete===true&&metadata.count<=128,'variable port/count');
  await pin(port.data,'get_Output','port_output');const output=await acquire(()=>port.data.get_Output(),0);
  await pin(output,'QueryInterface','query');const variables=await acquire(()=>output.QueryInterface(bg.IBGVariables),541);
  await pin(variables,'get_Count','count');await pin(variables,'getItem','item');
  need(await call(()=>variables.get_Count())===metadata.count,'native count differs');
  cells=Array(metadata.count);
  for(const v of metadata.variables.filter(v=>v.type==='variant')){
   const item=await acquire(()=>variables.getItem(v.index),511);
   need(await call(()=>item.get_ID())===v.id&&await call(()=>item.get_Index())===v.index
    &&await call(()=>item.get_Name())===v.name&&await call(()=>item.get_DisplayName())===v.label
    &&await call(()=>item.get_DataType())===6,'native variable metadata differs: '+v.name);
   await pin(item,'get_Value','value');const value=await acquire(()=>item.get_Value(),427);
   await pin(value,'get_AsVariant','as_variant');
   need(bytes<512*1024,'native byte bound');
   reader=await eval('('+capability.read+')')(value,{deadline,stable:check,variableValue:true},eval('('+capability.decode+')'),eval('('+capability.collect+')'),capability.pins);
   const raw=await reader.read(0,0);bytes+=raw.frame_size;need(bytes<=512*1024,'native byte bound');
   cells[v.index]=eval('('+capability.adapt+')')(raw,{type:'variant'},{variableValue:true,dateProfile:'loginom-7.4.2-native-oadate',civilTime:raw.civilTime},eval('('+capability.decode+')'));
  }
  need(await call(()=>variables.get_Count())===metadata.count,'native count changed');check();
 }catch(cause){error=String(cause.message).slice(0,500);}
 finally{
  pending=reader?.unsettled===true;
  if(!pending)for(const h of handles.reverse())try{await h.proxy?.dispose();}catch{pending=true;error='Variable native proxy release failed';}
 }
 if(!error&&!pending)try{stable();}catch(cause){error=String(cause.message).slice(0,500);}
 return error||pending?{error:error??'Variable native request unsettled',pending}:{cells};
}

// The native reader indexes the ordered list passed to GetReader; array row
// ranges are bound to their parent row, rather than inferred from leaf counts.
// countArrays (internal preview reads only): also report each array instance's native item count by path.
export async function readTreePortSource(source,call,track,decode,native,schemaOnly=false,allowPreview=false,countArrays=false) {
 const need=(ok,reason)=>{if(!ok)throw Error(reason);};
 const schema=[],definitions=[];
 const rpc=async(name,fn,parameters={})=>call(async()=>{try{return await fn();}catch(error){
  if(/^(?:tree_|integer_|unsupported_type)/.test(error?.message??''))throw error;
  let message='';try{message=typeof error?.message==='string'?error.message:typeof error?.get_message==='function'?error.get_message():'';}catch{}
  const nameValue=typeof error?.name==='string'?error.name:error?.constructor?.__typeName??error?.constructor?.name??'Error';
  const failure=Error('tree_rpc_'+name);
  failure.treeReadDiagnostic={stage:name,parameters,native_response:{name:String(nameValue).slice(0,128),message:String(message).slice(0,512)}};
  throw failure;
 }});
 const acquire=async(name,fn)=>{let proxy;await rpc(name,async()=>{proxy=track(await fn());return proxy;});return proxy;};
 const pointer=name=>name.replaceAll('~','~0').replaceAll('/','~1');
 const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'};
 const visit=async(def,parent,path,depth)=>{
  need(depth<=16,'tree_depth_limit');need(schema.length<256,'tree_schema_limit');
  const index=schema.length;
  const name=await rpc('schema_name',()=>def.get_Name()),label=await rpc('schema_label',()=>def.get_DisplayName());
  const container=await rpc('schema_container',()=>def.get_IsContainer()),array=await rpc('schema_array',()=>def.get_IsArray());
  need(typeof name==='string'&&name.length<=512&&typeof label==='string'&&label.length<=16384
   &&typeof container==='boolean'&&typeof array==='boolean','tree_schema_metadata');
  const type=container?'object':types[await rpc('schema_type',()=>def.get_DataType())];
  need(type,'tree_scalar_type');
  const item={index,parent,path,name,label,type,is_container:container,is_array:array,children:[]};
  schema.push(item);definitions.push(def);
  if(container){
   const children=await acquire('schema_children',()=>def.get_SubNodes()),count=await rpc('schema_count',()=>children.get_Count());
   need(Number.isInteger(count)&&count>=0&&count<=256-schema.length,'tree_schema_limit');
   const names=new Set();
   for(let i=0;i<count;i++){
    const child=await acquire('schema_child',()=>children.getItem(i)),childName=await rpc('schema_child_name',()=>child.get_Name());
    need(typeof childName==='string'&&childName.length>0&&!names.has(childName),'tree_schema_names');names.add(childName);
    const childIndex=await visit(child,index,path+'/'+pointer(childName),depth+1);
    need(schema[childIndex].name===childName,'tree_schema_changed');item.children.push(childIndex);
   }
  }
  return index;
 };
 const root=await acquire('root',()=>source.get_RootNodeDef());await visit(root,null,'',0);
 if(schemaOnly)return {schema};
 const reader=await acquire('reader',()=>source.GetReader(definitions));
 const variants=schema.some(n=>n.type==='variant');
 need(!variants||typeof native==='function','tree_variant_reader_required');
 const readVariant=variants?await native(reader):null;
 const limits={max_nodes:256,max_depth:16,max_bytes:1024*1024};
 const instances=[];
 const result={schema,instances,complete:true,node_count:0,max_depth:0,limits};
 const encoder=new TextEncoder();
 const bytes=value=>encoder.encode(JSON.stringify(value)).length;
 // Reserve enough space for the largest possible counters and the incomplete flag.
 let used=bytes({...result,complete:false,node_count:limits.max_nodes,max_depth:limits.max_depth});
 need(used<=limits.max_bytes,'tree_response_byte_limit');
 const bounded=reason=>{
  if(!allowPreview)throw Error(reason);
  result.complete=false;
  return false;
 };
 const append=(record,depth)=>{
  const parent=record.parent===null?null:instances[record.parent];
  const cost=bytes(record)+Number(instances.length>0)
   +(parent?String(record.index).length+Number(parent.children.length>0):0);
  if(used+cost>limits.max_bytes){
   need(instances.length>0,'tree_response_byte_limit');
   return bounded('tree_response_byte_limit');
  }
  used+=cost;
  instances.push(record);
  if(parent)parent.children.push(record.index);
  result.max_depth=Math.max(result.max_depth,depth);
  return true;
 };
 const instance=async(index,row,path,depth,parent,arrayItem=false)=>{
  if(instances.length===limits.max_nodes)return bounded('tree_instance_limit');
  need(depth<=limits.max_depth,'tree_depth_limit');
  const def=schema[index],base={index:instances.length,parent,schema_index:index,path};
  if(def.is_array&&!arrayItem){
   // The root has no parent row: GetRowCount is its complete native range.
   const start={$:0},size={$:rows};
   if(index!==0)await rpc('row_range',()=>reader.GetRowRange(index,row,start,size),{schema_index:index,parent_row:row});
   need(Number.isSafeInteger(start.$)&&start.$>=0&&Number.isSafeInteger(size.$)&&size.$>=0
    &&Number.isSafeInteger(start.$+size.$),'tree_instance_limit');
   if(countArrays)(result.array_lengths??={})[path]=size.$;
   if(!append({...base,type:'array',children:[]},depth))return false;
   if(!allowPreview)need(size.$<=limits.max_nodes-instances.length,'tree_instance_limit');
   for(let i=0;i<size.$;i++)
    if(!await instance(index,start.$+i,path+'/'+i,depth+1,base.index,true))return false;
   return true;
  }
  if(def.is_container){
   // Array records exist by GetRowRange. Only ordinary object containers
   // require GetContainerExists.
   if(index!==0&&!def.is_array)need(await rpc('container',()=>reader.GetContainerExists(index,row),{schema_index:index,row})===true,'tree_absent_container');
   if(!append({...base,type:'object',children:[]},depth))return false;
   for(const child of def.children)
    if(!await instance(child,row,path+'/'+pointer(schema[child].name),depth+1,base.index))return false;
   return true;
  }
  const decoded=def.type==='variant'
   ?{cell:await rpc('variant_value',()=>readVariant(row,index),{schema_index:index,row}),limitations:[]}
   :decode(await rpc('value',()=>reader.AsVariant(index,row),{schema_index:index,row}),def.type);
  need(decoded.limitations.length===0,'tree_unverified_precision');
  return append({...base,...decoded.cell},depth);
 };
 const rows=await rpc('row_count',()=>reader.GetRowCount(0),{schema_index:0});
 need(schema[0].is_array?Number.isSafeInteger(rows)&&rows>=0:rows===1,'tree_document_count');
 await instance(0,0,'',0,null);
 result.node_count=instances.length;
 return result;
}

// Serialized into the native callback; keep this decoder independent of module closures.
export function decodePortCell(raw,type) {
 if(raw===null||raw===undefined)return {cell:{type,is_null:true,value:null,precision:'exact_null'},limitations:[]};
 const exact=(value,representation,precision,extra={})=>({cell:{type,is_null:false,value,representation,precision,...extra},limitations:[]});
 if(type==='integer'){
  if(!(typeof raw==='number'?Number.isSafeInteger(raw):['Int64','UInt64'].includes(raw?.constructor?.name)))throw Error('integer_value');
  const text=raw.toString();if(!/^-?(?:0|[1-9][0-9]*)$/.test(text))throw Error('integer_text');
  return exact(text,'decimal_integer','exact_integer');
 }
 if(type==='real'&&typeof raw==='number'&&Number.isFinite(raw))return exact(raw,'binary64','17_significant_digits',{decimal:Object.is(raw,-0)?'-0':String(raw)});
 // Owner decision v040-nan-exact: a native non-finite binary64 is an exact
 // value with an explicit marker, distinct from NULL. JSON cannot carry it.
 if(['real','variant'].includes(type)&&typeof raw==='number'&&!Number.isFinite(raw))
  return {cell:{type,is_null:false,value:null,non_finite:Number.isNaN(raw)?'NaN':raw>0?'Infinity':'-Infinity',representation:'binary64_non_finite',precision:'exact_non_finite'},limitations:[]};
 if(type==='string'&&typeof raw==='string')return exact(raw,'data_source_string','source_text');
 if(type==='boolean'&&typeof raw==='boolean')return exact(raw,'data_source_boolean','exact_boolean');
 if((type==='datetime'||type==='variant')&&raw instanceof Date){
  if(!Number.isFinite(raw.getTime()))throw Error('datetime_value');
  const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const instant=Temporal.Instant.fromEpochMilliseconds(raw.getTime()).toZonedDateTimeISO(timezone);
  const limit=instant.epochNanoseconds-48n*3600n*1000000000n;
  let transition=instant.add({nanoseconds:1}).getTimeZoneTransition('previous'),ambiguous=false;
  while(transition&&transition.epochNanoseconds>limit){
   const delta=transition.offsetNanoseconds-transition.subtract({nanoseconds:1}).offsetNanoseconds;
   if(delta>0&&instant.epochNanoseconds<transition.epochNanoseconds+BigInt(delta)){ambiguous=true;break;}
   transition=transition.getTimeZoneTransition('previous');
  }
  const year=raw.getFullYear(),month=raw.getMonth(),day=raw.getDate();
  // AddBias constructs years 0..99 through 1900+Y before restoring the real year.
  if(year>=0&&year<100){
   const date=Temporal.PlainDate.from({year:1900+year,month:month+1,day}),start=date.toZonedDateTime(timezone),end=date.add({days:1}).toZonedDateTime(timezone);
   if(!start.toPlainDate().equals(date)||start.hour||start.minute||start.second||start.millisecond)ambiguous=true;
   let surrogate=start.subtract({nanoseconds:1}).getTimeZoneTransition('next');
   while(surrogate&&surrogate.epochNanoseconds<=end.epochNanoseconds){
    if(surrogate.offsetNanoseconds>surrogate.subtract({nanoseconds:1}).offsetNanoseconds){ambiguous=true;break;}
    surrogate=surrogate.getTimeZoneTransition('next');
   }
  }
  const civil=new Date(0);civil.setUTCFullYear(year,month,day);civil.setUTCHours(raw.getHours(),raw.getMinutes(),raw.getSeconds(),raw.getMilliseconds());
  const epoch=Date.UTC(1899,11,30),linear=civil.getTime()-epoch;
  const corrected=new Date(epoch+(linear<0?Math.trunc(linear/86400000)*86400000+Math.abs(linear%86400000):linear));
  const pad=(value,width=2)=>String(value).padStart(width,'0');
  const text=pad(corrected.getUTCFullYear(),4)+'-'+pad(corrected.getUTCMonth()+1)+'-'+pad(corrected.getUTCDate())+'T'+pad(corrected.getUTCHours())+':'+pad(corrected.getUTCMinutes())+':'+pad(corrected.getUTCSeconds())+'.'+pad(corrected.getUTCMilliseconds(),3);
  const limitations=[...(type==='variant'?['variant_display_precision']:[]),...(ambiguous?['datetime_display_precision']:[])];
  if(!limitations.length)return exact(text,'local_datetime','millisecond',{timezone:'unspecified'});
  return {cell:{type,is_null:false,display_text:text,representation:'formatted_display',precision:'unverified'},limitations};
 }
 if(type==='variant'||type==='real'&&typeof raw==='number'){
  const text=typeof raw==='number'?Object.is(raw,-0)?'-0':String(raw):['string','boolean'].includes(typeof raw)?String(raw):['Int64','UInt64'].includes(raw?.constructor?.name)?raw.toString():undefined;
  return {cell:{type,is_null:false,...(text===undefined?{}:{display_text:text}),representation:'formatted_display',precision:'unverified'},limitations:[type==='variant'?'variant_display_precision':'numeric_display_precision']};
 }
 throw Error('unsupported_type');
}

export async function cancelNodePortOutput(pages,documentId,cancelId) {
 await Promise.allSettled(pages.map(async page=>page.evaluate(({documentId,cancelId})=>{
  const prep=globalThis.__loginomDockPreparationV1;
  if(prep?.document===document&&prep.id===documentId)
   globalThis.__loginomDockSampleCancelledThroughV1=Math.max(globalThis.__loginomDockSampleCancelledThroughV1??0,cancelId);
 },{documentId,cancelId})));
}

export async function nodePortOutputCleanupConfirmed(pages,receipt) {
 const checks=pages.map(async page=>{
  const confirmed=await page.evaluate(({documentId,cancelId,origin})=>{
   const cleanup=globalThis.__loginomDockSampleCleanupV1;
   return location.origin===origin&&cleanup?.document===document
    &&cleanup.documentId===documentId&&cleanup.cancelId===cancelId;
  },receipt);
  if(!confirmed)throw Error('No matching sample cleanup');
  return true;
 });
 let timer;
 try {
  return await Promise.race([Promise.any(checks).catch(()=>false),
   new Promise(resolve=>{timer=setTimeout(resolve,nodeOutputCleanupProbeTimeout,false);})]);
 }finally{clearTimeout(timer);}
}

export function makeNodePortOutputCode(binding,request,options,quality=null) {
 validatePreparedNodeContext(binding);
 if(!request||!['execution,port,requireExactNumbers,sampleRows','execution,port,requireExactNumbers,rowOffset,sampleRows'].includes(Object.keys(request).filter(k=>!['typedVariants','variantEmptyIsNull','treeSchemaOnly','treePreview','treeArrayLengths','captureInput','expectedPortGuid'].includes(k)).sort().join(','))
  ||Object.hasOwn(request,'captureInput')&&request.captureInput!==true
  ||Object.hasOwn(request,'expectedPortGuid')&&(typeof request.expectedPortGuid!=='string'||!request.expectedPortGuid)
  ||Object.hasOwn(request,'treeSchemaOnly')&&(request.treeSchemaOnly!==true||request.port!==0||request.sampleRows!==0
   ||Object.hasOwn(request,'rowOffset'))
  ||Object.hasOwn(request,'treePreview')&&(request.treePreview!==true||request.port!==0
   ||Object.hasOwn(request,'treeSchemaOnly')||Object.hasOwn(request,'rowOffset'))
  ||Object.hasOwn(request,'treeArrayLengths')&&(request.treeArrayLengths!==true||request.treePreview!==true)
  ||Object.hasOwn(request,'typedVariants')&&typeof request.typedVariants!=='boolean'
  ||Object.hasOwn(request,'variantEmptyIsNull')&&(request.variantEmptyIsNull!==true||request.typedVariants!==true)
  ||!Number.isInteger(request.port)||request.port<0||request.port>99
  ||!Number.isInteger(request.sampleRows)||request.sampleRows<0||request.sampleRows>100
  ||Object.hasOwn(request,'rowOffset')&&(!Number.isSafeInteger(request.rowOffset)||request.rowOffset<0)
  ||typeof request.requireExactNumbers!=='boolean'
  ||request.execution?.verified!==true||request.execution.owner_verified!==true||request.execution.status!=='completed'
  ||typeof request.execution.execution_id!=='string'||typeof request.execution.process_id!=='string'||typeof request.execution.process_record_id!=='string'
  ||!options||Object.keys(options).some(key=>!['build','deadline','origin','cancelId'].includes(key))
  ||Object.hasOwn(options,'cancelId')&&(!Number.isSafeInteger(options.cancelId)||options.cancelId<=0)
  ||typeof options.origin!=='string'||typeof options.build!=='string'||!Number.isSafeInteger(options.deadline))throw Error('Exact bounded completed port read required');
 if(quality&&(request.port!==4||typeof quality.binding_id!=='string'||typeof quality.read!=='function'||typeof quality.decode!=='function'))throw Error('Private Quality Moda capability required');
 return `async page=>(${readNodePortOutput.toString()})(page,${JSON.stringify(binding)},${JSON.stringify(request)},${JSON.stringify(options)},${readPreparedNodeContext.toString()},${readOutputContext.toString()},${decodePortCell.toString()},${readTreePortSource.toString()},${quality?JSON.stringify({binding_id:quality.binding_id,read:quality.read.toString(),decode:quality.decode.toString()}):'null'},${JSON.stringify(variantCapability)},${inspectCompletedPortExecution.toString()})`;
}

function inspectCompletedPortExecution({documentId,execution,nodeData,schemaLaunch},need,expected) {
 const trees=['ConsoleForm','MF;ConsoleForm'].flatMap(prefix=>
  [...document.querySelectorAll('[data-tid="'+prefix+';ProgressForm;trpProgress;treepanel;tree"]')]);
 need(trees.length===1,'execution_tree');
 const store=Ext.getCmp(trees[0].id)?.getStore(),root=store?.getRoot();
 need(store&&!store.isLoading()&&root?.data.loaded===true,'execution_store');
 const prefix=documentId+':';need(execution.execution_id.startsWith(prefix),'foreign_execution');
 const parts=execution.execution_id.slice(prefix.length).split(':');
 need(parts.length===2&&String(root.internalId)===parts[0]&&/^[1-9][0-9]*$/.test(parts[1]),'execution_root_changed');
 if(expected)need(store===expected.store&&root===expected.root,'binding_changed');
 const executionGroup=BigInt(parts[1]);
 const records=[],parents=new Map(),seen=new Set();
 const walk=(parent,group)=>{
  need(Array.isArray(parent.childNodes),'process_children');
  for(const record of parent.childNodes){
   need(!seen.has(record)&&records.length<2000&&!record.data.loading,'process_bound');
   seen.add(record);records.push(record);parents.set(record,parent);
   const ownerGroup=group??record;
   // A native upstream launch can stale the label while the output stays readable.
   if(schemaLaunch?.dependencies.has(record.data.ModelNode)){
    const id=String(ownerGroup.data.id);
    need(/^[1-9][0-9]*$/.test(id),'schema_process_group');
    if(BigInt(id)>executionGroup){
     schemaLaunch.invalidate();
     need(false,'stale_schema_execution');
    }
   }
   walk(record,ownerGroup);
  }
 };
 walk(root);
 const groups=records.filter(r=>String(r.data.id)===parts[1]);
 need(groups.length===1&&parents.get(groups[0])===root&&groups[0].data.Status===3&&groups[0].data.ErrorDetails===''&&groups[0].data.loaded===true,'execution_incomplete');
 const own=records.filter(r=>r.data.ModelNode===nodeData),children=own.filter(r=>String(r.data.id)===execution.process_id&&String(r.internalId)===execution.process_record_id);
 need(children.length===1&&children[0].data.Status===3&&children[0].data.ErrorDetails===''
  &&String(children[0].data.id).startsWith(parts[1]+'.')&&!own.some(r=>BigInt(String(r.data.id).split('.')[0])>executionGroup),'stale_execution');
 let ancestor=parents.get(children[0]);while(ancestor&&ancestor!==groups[0])ancestor=parents.get(ancestor);need(ancestor===groups[0],'execution_owner');
 const relevant=[groups[0],...own];
 const fingerprint=JSON.stringify(relevant.map(r=>[r.internalId,r.data.id,r.data.Status,r.data.ErrorDetails,r.data.loaded,r.data.ModelNode===nodeData]));
 if(expected){
  need(fingerprint===expected.fingerprint
   &&relevant.length===expected.records.length&&relevant.every((record,index)=>record===expected.records[index]),'binding_changed');
  return expected;
 }
 return {store,root,records:relevant,fingerprint};
}

// One dispatch retains native identity and owns only the proxies acquired here.
export async function readNodePortOutput(page,binding,request,options,readNode=readPreparedNodeContext,readOutputs=readOutputContext,decodeCell=decodePortCell,treeReader=readTreePortSource,quality=null,variant=variantCapability,inspectExecution=inspectCompletedPortExecution) {
 const sampling=options.cancelId!==undefined;
 const observe=async probe=>{
  try{return await probe();}
  catch(error){if(!sampling)throw error;}
 };
 const before=await observe(()=>readNode(page,binding));
 if(before?.verified!==true||before.surface!=='graph')return {verified:false,cleanup_complete:sampling,reason:'node_context'};
 const inventory=await observe(()=>readOutputs(page,binding,readNode));
 if(!inventory?.verified||JSON.stringify(inventory.node_context)!==JSON.stringify(before))return {verified:false,cleanup_complete:sampling,reason:'output_context'};
 const target=inventory.ports?.find(p=>p.index===request.port);
 if(!target?.active)return {verified:false,cleanup_complete:true,reason:'inactive_output'};
 if(request.expectedPortGuid&&target.port_guid!==request.expectedPortGuid)return {verified:false,cleanup_complete:true,reason:'port_changed'};
 if(options.cancelId!==undefined&&target.kind==='tree')return {verified:false,cleanup_complete:true,reason:'not_a_table_output'};
 if((request.treeSchemaOnly||request.treePreview)&&target.kind!=='tree')return {verified:false,cleanup_complete:true,reason:'not_a_tree_output'};
 const result=await page.evaluate(async ({binding:b,request:q,options:o,before,target,decoder,treeReader,quality,variant,inspectExecution})=>{
  const decode=eval(' ('+decoder+')'),readTree=eval(' ('+treeReader+')'),inspect=eval(' ('+inspectExecution+')');
  const need=(ok,code)=>{if(!ok){reason=code;throw Error('Port read refused');}},value=(obj,key)=>Object.getOwnPropertyDescriptor(obj??{},key)?.value;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const sampling=o.cancelId!==undefined;
  const live=()=>{
   if(o.cancelId<=globalThis.__loginomDockSampleCancelledThroughV1){
    reason='sample_cancelled';throw Object.assign(Error('Port read cancelled'),{code:'NODE_OUTPUT_SAMPLE_CANCELLED'});
   }
   if(sampling&&Date.now()>=o.deadline){
    reason='deadline';throw Object.assign(Error('Port read deadline'),{code:'NODE_OUTPUT_SAMPLE_DEADLINE'});
   }
   need(Date.now()<o.deadline,'deadline');
  };
  let baseline,sourceBaseline,cacheBaseline,output,dataSource,columns,result,readDiagnostic,nativeReader,reason='read_failed',released=true,qualityNativeUncertain=false;
  let acquiring=false;
  const items=[];
  const snapshot=()=>{
   const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
   need(prep?.document===document&&prep.id===b.document_id&&location.origin===o.origin&&app?.Version===o.build,'document_changed');
   const receipts=[...prep.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===b.workflow_ref.workflow_id),receipt=receipts.find(r=>r.nodeTargetWorkflowNode);
   const tabs=exact(b.workflow_ref.tab_tid);
   need(receipt&&receipts.every(r=>r.tab===receipt.tab&&r.packageNode===receipt.packageNode)&&tabs.length===1&&tabs[0]===receipt.tab&&tabs[0].classList.contains('x-tab-active'),'workflow_changed');
   const card=app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),model=card?.Controller?.FController;
   let tree=card?.Controller?.Node?.data?.node,workflow,packageNode;
   for(let i=0;tree&&i<32;i++,tree=tree.ParentNode){if(!workflow&&tree instanceof app.WorkFlowTreeNode)workflow=tree;if(tree instanceof app.PackageTreeNode){packageNode=tree;break;}}
   need(workflow===receipt.nodeTargetWorkflowNode&&packageNode===receipt.packageNode&&model instanceof app.ModelForm,'graph_context_changed');
   const diagram=model.FDiagram,graph=diagram?.FmxGraph,roots=exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram'),nodes=diagram?.FNodes?.FCollection;
   need(roots.length===1&&graph?.container===roots[0]&&Array.isArray(nodes)&&nodes.length<=200,'graph_changed');
   const matches=nodes.filter(n=>n.FGuid===b.node.node_id);need(matches.length===1,'node_changed');
   const node=matches[0],nodeDom=graph.view.getState(node.FCell)?.shape?.node;
   need(nodeDom?.getAttribute('data-tid')===before.tid&&roots[0].contains(nodeDom)&&node.FStatus===1&&node.FRunning===false,'node_inactive');
   need(Array.isArray(node.FPorts)&&node.FPorts.length<=16,'port_bound');
   const candidates=[];
   for(const list of node.FPorts){need(Array.isArray(list.FCollection)&&list.FCollection.length<=100,'port_bound');candidates.push(...list.FCollection);}
   const ports=candidates.filter(p=>p.FGuid===target.port_guid);need(ports.length===1,'port_changed');
   const port=ports[0],dom=graph.view.getState(port.FCell)?.shape?.node,tid=before.tid+';Output_'+(target.kind==='tree'?'DataTree-':'Data-')+target.native_index;
   need(port.parent===node&&(target.kind!=='tree'||port.FCell.parent===node.FCell)&&port.data&&port.FType===1&&port.FSubType===(target.kind==='tree'?target.native_subtype:1)&&port.FStatus===1
    &&(port.FPortIndex===undefined||port.FPortIndex===target.native_index)&&dom?.getAttribute('data-tid')===tid
    &&roots[0].contains(dom)&&exact(tid).filter(e=>roots[0].contains(e)).length===1,'port_binding_changed');
   const images=[...dom.querySelectorAll('image')],icon=images.length===1?(images[0].getAttribute('href')??images[0].getAttribute('xlink:href'))?.split('/').at(-1):null;
   need(target.kind==='tree'?images.length===1&&typeof icon==='string':['output_table_active.svg','output_table_active_no_automapping.svg'].includes(icon),'inactive_output');
   const process=inspect({documentId:b.document_id,execution:q.execution,nodeData:node.data},need,baseline?.process);
   return {prep,receipt,tab:tabs[0],workflow,packageNode,model,diagram,node,nodeData:node.data,nodeCell:node.FCell,port,portData:port.data,portCell:port.FCell,portGuid:port.FGuid,
    portSubtype:port.FSubType,nodeSession:value(node.data,'$S'),nodeIdentity:value(node.data,'$'),nodeOwner:value(value(node.data,'$'),'$OW'),nodeObject:value(value(node.data,'$'),'$O'),
    portSession:value(port.data,'$S'),portIdentity:value(port.data,'$'),portOwner:value(value(port.data,'$'),'$OW'),portObject:value(value(port.data,'$'),'$O'),
    process};
  };
  const same=(a,b)=>Object.keys(a).every(k=>a[k]===b[k]);
  const inputSource=()=>{
   try{
    const {root}=baseline.process;
    const links=baseline.diagram.FLinks?.FCollection;
    if(!Array.isArray(links)||links.length>400)return;
    const incoming=links.filter(link=>link.FTargetPort?.parent===baseline.node&&link.FTargetPort.FType===0&&link.FTargetPort.FSubType===1);
    if(incoming.length!==1)return;
    const link=incoming[0],input=link.FTargetPort,source=link.FSourcePort,node=source?.parent,edge=link.FCell;
    if(!node||node===baseline.node||!baseline.diagram.FNodes.FCollection.includes(node)||node.FStatus!==1||node.FRunning!==false
     ||!source.FGuid||source.FType!==1||source.FSubType!==1||source.FStatus!==1||!input.FGuid||!link.FGuid
     ||!edge||edge.source!==source.FCell||edge.target!==input.FCell||!source.FCell.edges?.includes(edge)||!input.FCell.edges?.includes(edge))return;
    const seen=new Set(),own=[],parents=new Map();
    const walk=parent=>{for(const record of parent.childNodes){
     if(seen.has(record)||seen.size>=2000||record.data.loading)throw Error('Unstable process inventory');
     seen.add(record);parents.set(record,parent);if(record.data.ModelNode===node.data)own.push(record);walk(record);
    }};
    walk(root);
    const latest=own.reduce((last,record)=>!last||BigInt(String(record.data.id).split('.')[0])>BigInt(String(last.data.id).split('.')[0])?record:last,null);
    const groupId=String(latest?.data.id).split('.')[0];
    const targetGroup=q.execution.process_id.split('.')[0];
    const group=root.childNodes.find(record=>String(record.data.id)===groupId);
    if(!group||!/^[1-9][0-9]*$/.test(groupId)||BigInt(groupId)>BigInt(targetGroup)
     ||group.data.Status!==3||group.data.ErrorDetails!==''||group.data.loaded!==true
     ||own.filter(record=>String(record.data.id).startsWith(groupId+'.')).length!==1
     ||latest.data.Status!==3||latest.data.ErrorDetails!=='')return;
    let ancestor=parents.get(latest);while(ancestor&&ancestor!==group)ancestor=parents.get(ancestor);
    if(ancestor!==group)return;
    return {nodeId:node.FGuid,portGuid:source.FGuid,inputPortGuid:input.FGuid,linkGuid:link.FGuid,
     executionId:b.document_id+':'+String(root.internalId)+':'+groupId};
   }catch{return undefined;}
  };
  const source=()=>{
   const helper=value(dataSource,'$FHelper'),identity=value(dataSource,'$'),outputIdentity=value(output,'$');
   const interfaceId=value(identity,'$I'),treeInterface=target.kind==='tree'?bg.IBGDataTree:null,treeInterfaceId=value(treeInterface,'__riid');
   // RPC interface IDs belong to the loaded Loginom implementation, not the build label.
   need(identity&&(target.kind==='tree'?Number.isInteger(treeInterfaceId)&&treeInterfaceId>0&&interfaceId===treeInterfaceId:interfaceId===116||interfaceId===71)
    &&(target.kind==='tree'||helper&&value(helper,'FBaseProxy')===dataSource),'source_binding');
   need(value(dataSource,'$S')===value(baseline.nodeData,'$S')&&value(output,'$S')===value(dataSource,'$S'),'source_session');
   need(Number.isInteger(value(identity,'$OW'))&&Number.isInteger(value(identity,'$O'))&&outputIdentity,'source_identity');
   const batchProxy=interfaceId===71?bg.rpc?.TIBGDataSourceRpcCachedInternal_Proxy:null;
   const getValueAsString=interfaceId===71?bg.rpc?.TIBGDataSource_Proxy?.prototype?.GetValueAsString:null;
   return {helper,identity,interfaceId,treeInterface,treeInterfaceId,batchProxy,getValues:batchProxy?.GetValues,getValueAsString,session:value(dataSource,'$S'),owner:value(identity,'$OW'),object:value(identity,'$O'),outputIdentity,outputOwner:value(outputIdentity,'$OW'),outputObject:value(outputIdentity,'$O')};
  };
  const stable=()=>{need(same(baseline,snapshot()),'binding_changed');if(sourceBaseline){need(same(sourceBaseline,source()),'source_changed');if(sourceBaseline.interfaceId===116&&!cacheBaseline&&value(sourceBaseline.helper,'$FCacheInitialized')===true)cacheBaseline={data:value(sourceBaseline.helper,'$FData'),initialized:true};}if(cacheBaseline)need(value(sourceBaseline.helper,'$FData')===cacheBaseline.data&&value(sourceBaseline.helper,'$FCacheInitialized')===cacheBaseline.initialized,'cache_changed');};
  let inputBefore,schemaLaunch;
  try {
   live();baseline=snapshot();
   if(q.captureInput&&target.kind!=='tree')inputBefore=inputSource();
   if(!sampling&&target.kind!=='tree'){
    const launch=baseline.prep.schemaLaunches?.get(b.node.node_id), process=baseline.process;
    if(launch?.confirmed&&launch.node===baseline.node&&launch.diagram===baseline.diagram&&launch.workflow===baseline.workflow
     &&launch.rootId===String(process.root.internalId)&&launch.current()
     &&[...launch.outputs.values()].some(connection=>connection.output===baseline.port)){
     const group=process.records[0];
     const newGroups=process.root.childNodes.filter(record=>!launch.previousIds.includes(String(record.data.id)));
     if(launch.group?launch.group===group:newGroups.length===1&&newGroups[0]===group){
      launch.group=group;
      schemaLaunch=launch;
     }
    }
   }
   acquiring=true;output=await baseline.portData.get_Output();acquiring=false;live();stable();
   acquiring=true;dataSource=await output.QueryInterface(target.kind==='tree'?bg.IBGDataTree:bg.IBGDataSource);acquiring=false;live();sourceBaseline=source();stable();
   if(target.kind==='tree'){
    need(q.rowOffset===undefined,'tree_row_offset');
    const call=async read=>{live();stable();const result=await read();live();stable();return result;};
    const tree=await readTree(dataSource,call,proxy=>{items.push(proxy);return proxy;},decode,async reader=>{
     const getter=dataSource.GetReader;
     const text=new TextEncoder().encode(Function.prototype.toString.call(getter));
     const hash=Array.from(new Uint8Array(await (crypto.subtle?crypto.subtle.digest('SHA-256',text):globalThis.__loginomDockSha256(text)))).map(n=>n.toString(16).padStart(2,'0')).join('');
     need(hash===variant.treePins.get_reader&&reader.$S===dataSource.$S,'tree_reader_implementation');
     const nativeDecode=eval('('+variant.decode+')'),adapt=eval('('+variant.adapt+')');
     nativeReader=await eval('('+variant.read+')')(reader,{deadline:o.deadline,treeValue:true,stable:()=>{live();stable();need(dataSource.GetReader===getter,'tree_reader_changed');}},nativeDecode,eval('('+variant.collect+')'),variant.pins,variant.treePins);
     return async(row,index)=>{const raw=await nativeReader.read(row,index);return adapt(raw,{type:'variant'},{dateProfile:'loginom-7.4.2-native-oadate',civilTime:raw.civilTime},nativeDecode);};
    },q.treeSchemaOnly,q.treePreview,q.treeArrayLengths===true);
    result={port:q.port,port_guid:baseline.portGuid,port_kind:'tree',fresh:true,execution_id:q.execution.execution_id,
     freshness_basis:'completed_execution_port_source',tree,sample_complete:tree.complete===true};
   }else{
   const rowCount=await dataSource.get_RowCount();live();stable();
   need(Number.isSafeInteger(rowCount)&&rowCount>=0,'row_count');
   const offset=q.rowOffset??0;
   need(offset<=rowCount,'row_offset');
   acquiring=true;columns=await dataSource.get_Columns();acquiring=false;live();stable();
   const total=await columns.get_Count();live();stable();need(Number.isInteger(total)&&total>0&&total<=10000,'column_count');
   const schema=[],types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'};
   const batchTypes=[];
   for(let index=0;index<total;index++){
    acquiring=true;const column=await columns.getItem(index);acquiring=false;items.push(column);live();stable();
    const name=await column.get_Name();live();stable();
    const label=await column.get_DisplayName();live();stable();
    const typeId=await column.get_DataType();live();stable();
    const type=types[typeId];
    batchTypes.push(typeId);
    need(typeof name==='string'&&typeof label==='string'&&name.length<=16384&&label.length<=16384&&typeof type==='string','column_metadata');
    schema.push({index,name,label,type});
   }
   const sample=[],values=[],limits=new Set(),requested=Math.min(rowCount-offset,q.sampleRows,Math.floor(10000/total));
   // Private opt-in: existing ordinary reads, including Variant NULL and the
   // full Collapse/CrossTable path, keep their previous envelopes and calls.
   const variantFailures=[];
   const exactVariants=q.typedVariants===true&&requested>0&&schema.some(c=>c.type==='variant');
   const baseDecode=exactVariants?eval('('+variant.decode+')'):null;
   // Replacement-only opt-in: a VT_EMPTY frame (tag 0) is the NULL that keep carries over from the source; every other path refuses it.
   const nativeDecode=exactVariants&&q.variantEmptyIsNull===true?(payload,size)=>payload[0]===0&&payload[1]===0?baseDecode([1,...payload.slice(1)],size):baseDecode(payload,size):baseDecode,adaptNative=exactVariants?eval('('+variant.adapt+')'):null;
   if(exactVariants)nativeReader=await eval('('+variant.read+')')(dataSource,{deadline:o.deadline,directSource:sourceBaseline.interfaceId===71,drainPending:sampling,stable:()=>{live();stable();}},(p,s)=>{try{return nativeDecode(p,s);}catch(e){e.variantDecode=true;throw e;}},eval('('+variant.collect+')'),variant.pins,undefined,variant.sourcePins);
   const moda=quality?await eval('('+quality.read+')')({source:dataSource,node:baseline.node,port:baseline.port,portIndex:q.port,rowCount,rows:requested,schema,bindingId:quality.binding_id,deadline:o.deadline,drainPending:sampling,stable:()=>{live();stable();}},eval('('+quality.decode+')')):null;
   const direct=sourceBaseline.interfaceId===71;
   const batch=direct&&requested>0?await (async()=>{
    need(typeof sourceBaseline.getValues==='function','source_batch');
    // This RPC reads the bound server object without the browser's cached blocks.
    const out=Array.from({length:7},()=>new Out());
    live();stable();await sourceBaseline.getValues.call(sourceBaseline.batchProxy,dataSource,offset,requested,...out);live();stable();
    const matrices=out.map(item=>item.value);
    const counts=[total,0,0,0,0,0,0];
    for(const type of batchTypes)counts[type]++;
    need(matrices.every((matrix,type)=>Array.isArray(matrix)&&matrix.length===counts[type]
     &&matrix.every(cells=>Array.isArray(cells)&&cells.length===requested)),'source_batch_shape');
    const indexes=[0,0,0,0,0,0,0];
    return batchTypes.map((type,column)=>{
     const mask=matrices[0][column],cells=matrices[type][indexes[type]++];
     for(const flag of mask)need(typeof flag==='boolean','source_batch_shape');
     return {mask,cells};
    });
   })():null;
   const helper=sourceBaseline.helper;
   let limited=requested<Math.min(rowCount-offset,q.sampleRows);
   for(let row=offset;row<offset+requested;row++){
    const rawValues=[],nativeCells=[];
    for(let column=0;column<total;column++){
     if(exactVariants&&schema[column].type==='variant'){
      let cell;
      try{cell=await nativeReader.read(row,column);}
      catch(error){
       // Only a decoder refusal (positively marked) may continue; guard, transport and deadline failures keep their exact cause and stop at once.
       if(!error?.variantDecode||nativeReader.unsettled||Date.now()>=o.deadline)throw error;
       // Diagnostic only, for decoder refusals: scan the rest so the refusal names every cell and its ordinary value kind.
       let kind;try{live();stable();const raw=await dataSource.AsVariant(row,column);live();stable();kind=raw===null||raw===undefined?'null':typeof raw;}catch(cause){if(reason!=='read_failed')throw cause;kind='unread';}
       variantFailures.push('r'+row+'c'+column+' '+kind+' '+String(error?.message).slice(0,48));rawValues.push(null);continue;
      }
      nativeCells[column]=adaptNative(cell,schema[column],{dateProfile:'loginom-7.4.2-native-oadate',civilTime:cell.civilTime},nativeDecode);
      rawValues.push(null);continue;
     }
     if(batch){
      const values=batch[column],index=row-offset;
      rawValues.push((quality&&column===8)||values.mask[index]?null:values.cells[index]);
      continue;
     }
     live();stable();const raw=quality&&column===8?null:await dataSource.AsVariant(row,column);live();stable();
     need(value(helper,'$FCacheInitialized')===true&&value(helper,'$FData'),'cache_uninitialized');
     // Loginom 7.4.2 can retain a false NULL in its Calculator bulk cache after
     // expression reorder while fixed321 already returns the computed value.
     // Verify absence through the existing guarded native reader; never publish
     // that stale cache as fresh output or silently substitute another value.
     if(raw==null&&baseline.node.FIconCls==='bg-vendor-icon-calcdata'){
      nativeReader??=await eval('('+variant.read+')')(dataSource,{deadline:o.deadline,drainPending:sampling,stable:()=>{live();stable();}},
       eval('('+variant.decode+')'),eval('('+variant.collect+')'),variant.pins);
      const current=await nativeReader.read(row,column);live();stable();
      need(current.tag===1,'calculator_output_cache_not_current: read the output again without Execute or settings changes');
     }
     rawValues.push(raw);
    }
    if(variantFailures.length)continue;
    // Settle every started full-text RPC before refusing or disposing its column.
    const fullValues=await Promise.allSettled(rawValues.map(async(raw,column)=>{
     if(!['string','variant'].includes(schema[column].type)||typeof raw!=='string'||raw.length<5000&&!raw.endsWith('…'))return raw;
     live();stable();
     if(direct&&typeof items[column].AsString!=='function'){
      // Interface 71 can expose metadata-only columns. Its cached instance getter returns the same prefix as GetValues.
      const text={$:null};
      const present=await sourceBaseline.getValueAsString.call(dataSource,row,column,text);live();stable();
      need(present===true&&typeof text.$==='string','string_value');return text.$;
     }
     const full=await items[column].AsString(row);live();stable();
     need(typeof full==='string','string_value');return full;
    }));
    need(fullValues.every(item=>item.status==='fulfilled'),'cell_read_failed');
    const decoded=fullValues.map((item,column)=>nativeCells[column]?{cell:nativeCells[column],limitations:[]}:quality&&column===8?{cell:moda[row],limitations:[]}:decode(item.value,schema[column].type)),cells=decoded.map(item=>item.cell);
    const rowValues=cells.map(c=>c.value??c.display_text??null);
    if(new TextEncoder().encode(JSON.stringify([...values,rowValues])).length>512*1024){limited=true;break;}
    need(!q.requireExactNumbers||decoded.every(item=>item.limitations.length===0),'unverified_precision');
    decoded.forEach(item=>item.limitations.forEach(limit=>limits.add(limit)));
    values.push(rowValues);sample.push(cells);
   }
   if(variantFailures.length)throw Error('variant_cells '+variantFailures.slice(0,12).join('; '));
   live();stable();
   result={port:q.port,port_guid:baseline.portGuid,fresh:true,execution_id:q.execution.execution_id,freshness_basis:'completed_execution_port_source',schema,row_count:rowCount,sample,sample_rows:sample.length,sample_complete:offset===0&&sample.length===rowCount,
    precision:{numbers_verified:!limits.has('numeric_display_precision')&&!limits.has('variant_display_precision'),limitations:[...limits],strings:'data source text; existing secret redaction applies; original byte encoding is not attested'},...(limited?{read_limit:'preview_cell_or_byte_budget'}: {})};
   // Private cold windows carry their range and completed execution binding.
   // The ordinary model read omits rowOffset and keeps its existing bytes.
   if(q.rowOffset!==undefined)Object.assign(result,{row_offset:offset,next_row_offset:offset+sample.length,
    window_binding:{document_id:b.document_id,workflow_id:b.workflow_ref.workflow_id,node_id:b.node.node_id,
     execution_id:q.execution.execution_id,process_id:q.execution.process_id,process_record_id:q.execution.process_record_id}});
   }
   need(new TextEncoder().encode(JSON.stringify(result)).length<=(target.kind==='tree'?1024*1024:4*1024*1024),'response_byte_budget');
  }catch(error){qualityNativeUncertain=error?.qualityNativeUncertain===true;if(reason==='read_failed'&&error?.message?.startsWith('Variant read:'))reason=error.message;if(reason==='read_failed'&&target.kind==='tree'&&/^(?:tree_|integer_|unsupported_type)/.test(error?.message??''))reason=error.message;if(reason==='read_failed'&&q.typedVariants===true){const text=error?.message??error?.get_message?.();reason='read_failed: '+String(error?.name??'Error').slice(0,40)+': '+String(text).slice(0,420);}readDiagnostic=error?.treeReadDiagnostic;result=undefined;
  }finally{
   // A timed-out fixed321 request still owns its buffers. Retain its source
   // handles until the owning browser is closed; never claim native cancel.
   if(!nativeReader?.unsettled&&!qualityNativeUncertain)for(const proxy of [...items.reverse(),columns,dataSource,output])if(proxy)try{await proxy.dispose();}catch{released=false;}
  }
  if(nativeReader?.unsettled)return {verified:false,cleanup_complete:false,reason:'variant_native_pending'};
  if(qualityNativeUncertain)return {verified:false,cleanup_complete:false,reason:'quality_native_pending'};
  if(sampling&&acquiring)return {verified:false,cleanup_complete:false,reason:'acquire_unconfirmed'};
  if(sampling&&released){
   globalThis.__loginomDockSampleCleanupV1={document,documentId:b.document_id,cancelId:o.cancelId};
   if(reason==='sample_cancelled'||!baseline)return {verified:false,cleanup_complete:true,reason};
  }
  let context=false;try{context=!!baseline&&same(baseline,snapshot());}catch{}
  if(!released||!context)return {verified:false,cleanup_complete:sampling&&released,reason:released?'context_changed':'dispose_failed'};
  if(!result)return {verified:false,cleanup_complete:true,reason,...(readDiagnostic?{read_diagnostic:readDiagnostic}:{})};
  // Publish the native link bindings only after the outer node check succeeds.
  let schema_sequence;
  if(schemaLaunch&&Number.isSafeInteger(result.row_count)){
   const {prep,workflow,diagram,node,nodeCell,nodeData,port,portCell,portData,process}=baseline;
   schema_sequence=prep.schemaPortSequence=(prep.schemaPortSequence??0)+1;
   prep.pendingSchemaPortReceipt={schema_sequence,workflow,diagram,node,nodeCell,nodeData,port,portCell,portData,process,inspect,
    launch:schemaLaunch,nodeGuid:b.node.node_id,port_guid:result.port_guid,row_count:result.row_count,
    execution_started_at:schemaLaunch.startedAt,
    execution:{execution_id:result.execution_id,process_id:q.execution.process_id,process_record_id:q.execution.process_record_id}};
  }
  return {verified:true,cleanup_complete:true,output:result,schema_sequence,
   ...(inputBefore&&JSON.stringify(inputSource())===JSON.stringify(inputBefore)?{input_source:inputBefore}:{})};
 },{binding,request,options,before,target,decoder:decodeCell.toString(),treeReader:treeReader.toString(),quality,variant,inspectExecution:inspectExecution.toString()});
 if(sampling&&!result.verified)return result;
 const after=await observe(()=>readNode(page,binding));
 const verified=JSON.stringify(before)===JSON.stringify(after);
 const schema_sequence=result.schema_sequence;
 if(schema_sequence!==undefined)await page.evaluate(({documentId,sequence,verified})=>{
  const prep=globalThis.__loginomDockPreparationV1,pending=prep?.pendingSchemaPortReceipt;
  if(prep?.document!==document||prep.id!==documentId||pending?.schema_sequence!==sequence)return;
  delete prep.pendingSchemaPortReceipt;
  if(!verified||prep.schemaLaunches?.get(pending.nodeGuid)!==pending.launch||!pending.launch.current())return;
  pending.inspect({documentId,execution:pending.execution,nodeData:pending.nodeData,schemaLaunch:pending.launch},
   ok=>{if(!ok)throw Error('Schema execution changed');},pending.process);
  (prep.schemaPortReceipts??=new WeakMap()).set(pending.port,pending);
 },{documentId:binding.document_id,sequence:schema_sequence,verified}).catch(()=>{});
 if(!verified)return {verified:false,cleanup_complete:sampling&&result.cleanup_complete,reason:'node_context_changed'};
 if(!result.verified)return result;
 delete result.schema_sequence;
 return {...result,node_context:after};
}

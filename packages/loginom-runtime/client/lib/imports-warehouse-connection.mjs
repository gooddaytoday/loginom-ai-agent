import {normalizeWarehouseGuid} from './imports-warehouse-parameters.mjs';
import {bindWarehouse as bindWarehouseCards} from './studio-ops/connection-warehouse-browser.mjs';
import {bindWarehouse as bindWarehouseGraph} from './studio-ops/connection-warehouse-manage-browser.mjs';
import {pollStudioUntil,studioBrowserRuntime} from './studio-ops/shared-browser.mjs';
import {makeRestLinkCode} from './rest-request.mjs';

export const WAREHOUSE_REFERENCE_ICON='bg-vendor-icon-fbddwconnection';

export function selectWarehouseConnection(rows,selector,linkedId,normalize=normalizeWarehouseGuid){
 const id=selector.connection_id ? normalize(selector.connection_id) : selector.connection_label===undefined ? linkedId : null;
 if(!id&&selector.connection_label===undefined)throw Error('An existing Firebird connection is required');
 if(linkedId&&id&&linkedId!==id)throw Error('Input already links to a different connection');
 const matches=rows.filter(row=>id?row.connection_id===id:row.label===selector.connection_label);
 if(matches.length!==1)throw Error(matches.length?'Connection selector is ambiguous':'Connection was not found in the current module');
 const [row]=matches;
 if(!row.warehouse||!row.connection_id)throw Error('The selected connection must be Deductor Warehouse [Firebird]');
 if(linkedId&&row.connection_id!==linkedId)throw Error('Input already links to a different connection');
 return row;
}

export function warehouseConnectionReference(graph,targetId,connectionId){
 const input=targetId&&graph.nodes.find(node=>node.id===targetId);
 if(targetId&&(input?.type!=='bg-vendor-icon-ddwimport'||!input.input||input.locked))throw Error('Warehouse import connection input is unavailable');
 const edges=targetId?graph.edges.filter(edge=>edge.target===targetId&&edge.input==='Input_Connection-0'):[];
 if(edges.length>1)throw Error('Connection input has ambiguous edges');
 const [edge]=edges;
 if(edge){
  const linked=graph.references.find(ref=>ref.node_id===edge.source);
  if(edge.output!=='Output_Connection-0'||!linked||linked.orphaned||!linked.connection_id||linked.output_port!==edge.output)
   throw Error('Connection input has a foreign or orphaned reference');
  if(connectionId&&linked.connection_id!==connectionId)throw Error('Input already links to a different connection');
  return {linked,reusable:linked};
 }
 const eligible=graph.references.filter(ref=>connectionId&&ref.connection_id===connectionId&&!ref.orphaned
  &&ref.output_port==='Output_Connection-0');
 return {linked:null,reusable:eligible.length===1?eligible[0]:null};
}

export function makeWarehouseConnectionCode(task){
 return `async page=>(${warehouseConnectionCapability})(page,${JSON.stringify(task)},${[
  bindConnectionSession,studioBrowserRuntime,bindWarehouseCards,bindWarehouseGraph,normalizeWarehouseGuid,
  selectWarehouseConnection,warehouseConnectionReference,pollStudioUntil,
 ].map(fn=>fn.toString()).join(',')})`;
}

function bindConnectionSession(t,runtime,cards,graph,guid,select){
 const prep=globalThis.__loginomDockPreparationV1;
 const [sourceOperation,receipt]=[...(prep?.receipts??[])].find(([,r])=>r.phase==='verified'
  &&r.workflowId===t.workflow_ref.workflow_id&&r.nodeTargetWorkflowNode&&r.stepSession)??[];
 if(!receipt)throw Error('Prepared warehouse workflow unavailable');
 const file=receipt.packageNode?.PackageFileName;
 const task={deadline:t.deadline,origin:t.origin,build:t.build,pathname:new URL('/app/',t.origin).pathname,
  documentId:t.document_id,workflowRef:t.workflow_ref,sourceOperation,sessionId:JSON.parse(receipt.request).session,
  account:receipt.stepSession.account,packagePath:file?'/'+String(file).replaceAll('\\','/').replace(/^\/+/, ''):null,
  parameters:{action:'inspect_references'}};
 runtime(task).requireSession({writable:true});
 const accessCards=cards(task,runtime,guid,()=>false,{vendor:'Deductor Warehouse [Firebird]',errors:[]});
 const accessGraph=graph(task,runtime,guid);
 return async (command,value)=>{
  if(command==='select'){
   const rows=await accessCards('rows');
   if(!rows)return null;
   let row;
   try{row=select(rows,t.selector,value,guid);}
   catch(error){return {refusal:error.message};}
   // Automatic card titles can be the connection path. Keep custom display labels only.
   const label=row.label && row.label!==row.path && !/[:@=\p{Cc}]/u.test(row.label) ? row.label : null;
   return {provider:'warehouse',connection_id:row.connection_id,label};
  }
  return (['where','quiet','control'].includes(command)?accessCards:accessGraph)(command,value);
 };
}

export async function warehouseConnectionCapability(page,t,bind,runtime,cards,graph,guid,select,reference,poll){
 let handle,before,changed=false,navigating=false,palette=false,stage='prepared workflow',refusal;
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const wait=(label,fn)=>poll(page,Math.min(t.deadline,Date.now()+8000),fn,{label});
 const access=(command,value)=>handle.evaluate((dispatch,args)=>dispatch(...args),[command,value]);
 const read=(command,value)=>wait(command,()=>access(command,value));
 const ready=place=>wait(place,async()=>await access('where')===place&&await access('quiet'));
 const click=async(command,value,options={},onClick)=>{
  const selector=await read(command,value), locator=page.locator(selector);
  const timeout=Math.max(1,Math.min(5000,t.deadline-Date.now()));
  const method=options.double?'dblclick':'click', clickOptions={timeout,...(options.right?{button:'right'}:{})};
  await locator[method]({...clickOptions,trial:true});
  if(await access(command,value)!==selector)throw Error('Control owner changed');
  onClick?.();
  await locator[method](clickOptions);
 };
 try{
  handle=await page.evaluateHandle(`(${bind})(${JSON.stringify(t)},${[runtime,cards,graph,guid,select].join(',')})`);
  before=await read('graph');
  stage='connection input ownership';
  const target=t.node?.node_id??t.existing_target?.node_id;
  const {linked,reusable}=reference(before,target,t.connection_id);
  if(t.connection_id){
   if(reusable)return {verified:true,cleanup_complete:true,effect_possible:false,reference_node_id:reusable.node_id};
   stage='connection palette';
   palette=true;
   const {open}=await read('paletteCapture');
   try{
    if(!open)await click('paletteToggle');
    await click('paletteRow',t.connection_id,{right:true});
    await click('paletteMenu',t.connection_id,{},()=>{changed=true;});
   } finally {
    await read('paletteRestore');
    palette=false;
   }
   stage='native warehouse reference';
   const added=await wait(stage,async()=>{
    const after=await access('graph');
    if(!after)return null;
    const additions=after.nodes.filter(node=>!before.nodes.some(old=>old.id===node.id));
    if(!additions.length)return null;
    if(additions.length!==1||!same(before.nodes,after.nodes.filter(node=>node!==additions[0]))||!same(before.edges,after.edges))
     throw Error('Unexpected graph change');
    const ref=after.references.find(row=>row.node_id===additions[0].id);
    return ref&&!ref.orphaned&&ref.connection_id===t.connection_id&&ref.output_port==='Output_Connection-0'?ref:null;
   });
   return {verified:true,cleanup_complete:true,effect_possible:true,reference_node_id:added.node_id};
  }

  if(t.close&&!linked)throw Error('Close requires an already linked warehouse node');
  stage='module card lookup';
  navigating=true;
  try{
   await click('control','crumb');
   await ready('module');
   await click('control','connections',{double:true});
   await ready('list');
   const connection=await read('select',linked?.connection_id??null);
   if(connection.refusal){refusal=connection.refusal;throw Error('Card refused');}
   return {verified:true,cleanup_complete:true,effect_possible:false,connection};
  }finally{
   const where=await access('where');
   if(where==='list'){await click('control','crumb');await ready('module');}
   if(await access('where')==='module')await click('control','scenario',{double:true});
   await ready('scenario');
   if(!same(before,await read('graph')))throw Error('Original graph changed');
   navigating=false;
  }
 }catch(error){
  if(stage==='connection input ownership')refusal=error.message;
  return {verified:false,cleanup_complete:!navigating&&!palette&&!changed,effect_possible:navigating||palette||changed,
   error:'Warehouse import: '+(refusal??'could not verify '+stage)};
 }finally{await handle?.dispose().catch(()=>{});}
}

export function makeWarehouseLinkCode(task){
 // Native drag validation is shared with REST. Keep raw browser diagnostics private.
 return `async page=>{try{
  const result=await (${makeRestLinkCode({...task,connection:{reference_node_id:task.reference_node_id}})})(page);
  return {...result,...(result.error?{error:'Warehouse import: native connection link was not verified'}:{})};
 }catch{return {verified:false,cleanup_complete:false,effect_possible:true,error:'Warehouse import: native connection link was not verified'};}}`;
}

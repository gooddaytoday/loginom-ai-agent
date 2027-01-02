import {isDeepStrictEqual} from 'node:util';
import {readPreparedNodeContext} from './node-context.mjs';
import {readActiveXsdConnection} from './studio-ops/connection-xsd-browser.mjs';
import {studioBrowserRuntime} from './studio-ops/shared-browser.mjs';

export function xmlXsdCardHistory(operations, request, xsd, {binding, sourceOperation, pathname, packagePath}) {
 const {document_id,workflow_ref,target}=request;
 const {connection_id}=xsd;
 const source=xsd.source_node_id, destination=target.ref.node_id;
 const card=operations.get(xsd.read_operation_id), value=card?.outcome?.output, owner=card?.checkpoint;
 const inScope=operation=>{
  const scope=operation?.checkpoint,p=operation?.parameters,result=operation?.outcome?.output;
  return operation?.outcome?.status==='SUCCEEDED'&&operation.cleanupConfirmed===true&&!operation.transportUncertain
   &&p?.document_id===document_id&&p.workflow_id===workflow_ref.workflow_id
   &&result?.document_id===document_id&&result.workflow_id===workflow_ref.workflow_id&&result.action===p.action
   &&scope?.sourceOperation===sourceOperation&&scope.pathname===pathname&&scope.packagePath===packagePath
   &&scope.sessionId===binding.session_id&&scope.account===binding.loginom_account
   &&scope.documentId===binding.document_id&&binding.document_id===document_id
   &&scope.origin===binding.origin&&scope.build===binding.loginom_build
   &&isDeepStrictEqual(scope.workflowRef,workflow_ref);
 };
 if(card?.studioOp?.tool.name!=='dock_connection_xsd'||!inScope(card)||value.action!=='read'
  ||card.outcome.effect_possible!==false||value.connection_id!==connection_id||value.active!==false
  ||value.settings?.files?.length!==1||value.settings.use_base_file_storage_icon!==false)return null;

 let connected=false, linkId;
 for(const operation of [...operations.values()].slice([...operations.keys()].indexOf(card.id)+1)){
  const tool=operation.studioOp?.tool.name, result=operation.outcome, output=result?.output;
  if(!tool?.startsWith('dock_connection_'))continue;
  if(tool==='dock_connection_xsd'&&operation.parameters.action==='connect'){
   if(connected||!inScope(operation)||result.effect_possible!==true||output.active!==true
    ||output.connection_id!==connection_id||output.cards?.length!==1||output.cards[0].connection_id!==connection_id)
    return null;
   connected=true;
  }else if(tool==='dock_connection_xsd_scenario'&&operation.parameters.action==='link_xsd'){
   // The scenario receipt identifies the reference and edge. The native
   // reference must still resolve to this card when the edge is observed.
   const link=output?.link;
   if(!connected||linkId||!inScope(operation)||output.linked!==true
    ||output.source_node_id!==source||output.target_node_id!==destination
    ||link?.source_node_id!==source||link.target_node_id!==destination
    ||link.source_port!=='Output_Connection-0'||link.target_port!=='Input_Connection-2'||!link.link_id)return null;
   linkId=link.link_id;
  }else if(operation.transportUncertain||operation.cleanupConfirmed!==true
   ||result?.effect_possible!==false||!['SUCCEEDED','NOT_APPLIED'].includes(result.status))return null;
 }
 return connected?{path:value.settings.files[0],owner,linkId}:null;
}

export async function proveXmlXsdLink(options,ctx,xsd,{readPreflight=false,targetPreflight=false,card}={}) {
 const {operation,execute}=options,{document_id,workflow_ref,target}=operation.parameters;
 const request={document_id,workflow_ref,target,inputs:[]};
 const checkTargetBudget=()=>{
  ctx.signal?.throwIfAborted();
  if(options.now()>=ctx.deadline)throw Error('XML import: XSD edge verification deadline elapsed');
 };
 const observe=async()=>{
  if(targetPreflight||card)checkTargetBudget();
  const graph=await operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal);
  if(targetPreflight||card)checkTargetBudget();
  return graph;
 };
 const ownsGraph=graph=>graph?.complete===true&&graph.document_id===document_id&&isDeepStrictEqual(graph.workflow_ref,workflow_ref);
 const hasForeignLinks=graph=>graph.foreign_links?.length!==0||graph.rest_connection_links?.length
  ||graph.variable_links?.some(link=>link.target===target.ref.node_id);
 const refuse=(message,observed)=>{
  const error=Error(message);
  // Only a confirmed mismatch before any effect can settle the target phase.
  if((readPreflight||targetPreflight)&&observed&&!ctx.signal?.aborted&&options.now()<ctx.deadline
   &&!operation.transportUncertain&&operation.cleanupConfirmed!==false&&!operation.nodeEffectPossible&&!operation.targetPhase
   &&operation.nodeApply?.phases.every(phase=>phase.effect_possible===false))
   error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
  throw error;
 };
 const graph=await observe(),edge=graph?.xsd_connection_link;
 const ids=['source_port_guid','target_port_guid','native_link_guid'];
 const owned=ownsGraph(graph);
 if(!owned||hasForeignLinks(graph)
  ||edge?.source!==(xsd.source_node_id??xsd.source)||edge.target!==target.ref.node_id
  ||edge.output!=='Output_Connection-0'||edge.input!=='Input_Connection-2'
  ||ids.some(key=>xsd[key]!==undefined&&xsd[key]!==edge[key])
  ||(card?.linkId!==undefined&&card.linkId!==edge.native_link_guid)
  ||ids.some(key=>typeof edge[key]!=='string'||!edge[key])||edge.source_port_guid===edge.target_port_guid)
  refuse('XML import: verify the existing XSD edge on Input_Connection-2 before configuration',owned&&Array.isArray(graph.foreign_links));
 const binding={document_id,workflow_ref,node:target.ref};
 const nativeId=await execute(`async page=> (${readLinkedCard.toString()})(page,${JSON.stringify({binding,edge})},${readPreparedNodeContext.toString()})`,
  {timeout:Math.max(1,ctx.deadline-Date.now())});
 const mismatch='XML import: XSD edge or card binding differs';
 if(typeof nativeId!=='string'||nativeId.replace(/^[{]|[}]$/g,'').toLowerCase()!==xsd.connection_id.replace(/^[{]|[}]$/g,'').toLowerCase())
  refuse(mismatch,typeof nativeId==='string'&&nativeId.length>0);
 if(card){
  checkTargetBudget();
  // Wizard receipts use canonical GUIDs. The observer requires the exact
  // native spelling, obtained from the already pinned graph reference.
  const task={...card.owner,deadline:ctx.deadline};
  const expression=`(${readActiveXsdConnection})(${JSON.stringify(task)},${studioBrowserRuntime},${JSON.stringify(nativeId)})`;
  const live=await execute('async page=>page.evaluate('+JSON.stringify(expression)+')',
   {signal:ctx.signal,studioConnection:'observe',timeout:Math.max(1,ctx.deadline-options.now())});
  if(live?.identity_confirmed!==true||live.connection_id!==nativeId||live.active!==true
   ||live.use_base_file_storage_icon!==false||live.files?.length!==1||live.files[0]!==card.path)
   refuse('XML import: active XSD settings differ or could not be verified',live?.identity_confirmed===true);
 }
 const current=await observe();
 if(operation.parameters.mode==='xsd'||card){
  const observed=ownsGraph(current)&&Array.isArray(current.foreign_links);
  if(!observed||hasForeignLinks(current)||!isDeepStrictEqual(current.xsd_connection_link,edge))refuse(mismatch,observed);
 }else if(!isDeepStrictEqual(current.xsd_connection_link,edge))refuse(mismatch,ownsGraph(current));
 if(card&&!isDeepStrictEqual(options.xmlXsdCardRead(xsd),card))
  refuse('XML import: prepared XSD owner or operation history changed',false);
 return edge;
}

async function readLinkedCard(page,{binding,edge},readContext) {
 const owner=await readContext(page,binding);
 if(owner.verified!==true||owner.surface!=='graph')return null;
 return page.evaluate(async edge=>{
  const active=()=>globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
  const tab=active(),diagram=tab?.Controller?.FController?.FDiagram;
  const links=diagram?.FLinks?.FCollection;
  if(!Array.isArray(links)||links.length>400)return null;
  const matches=links.filter(link=>link.FGuid===edge.native_link_guid);
  const [link]=matches,from=link?.FSourcePort,to=link?.FTargetPort,node=from?.parent;
  const hasXsdPortName=()=>{
   const name=to.FName;
   if(name==='XSDConnection')return true;
   if(name!=null&&name!=='')return false;
   // Match the prepared graph's compatibility check for unnamed ports.
   const fromId=from.FCell?.id,toId=to.FCell?.id;
   if(fromId==null||fromId===''||toId==null||toId==='')return false;
   const cache=diagram.FValidatedConnectionsCache?.FCache;
   const targets=cache!=null&&Object.hasOwn(cache,fromId)?cache[fromId]:null;
   return targets!=null&&Object.hasOwn(targets,toId)&&targets[toId]===true;
  };
  const owned=()=>active()===tab&&tab.Controller.FController.FDiagram===diagram
   &&diagram.FLinks.FCollection===links&&links.includes(link)
   &&link.FSourcePort===from&&link.FTargetPort===to&&from.parent===node
   &&node.FGuid===edge.source&&to.parent?.FGuid===edge.target&&node.FIconCls==='bg-vendor-icon-xsdfilesconnection'
   &&from.FGuid===edge.source_port_guid&&to.FGuid===edge.target_port_guid&&hasXsdPortName();
  if(matches.length!==1||!from||!to||!node||!owned())return null;
  const ports=node.FPorts?.flatMap(group=>group.FCollection);
  if(ports?.length!==1||ports[0]!==from)return null;
  const data=await node.GetData?.()??node.data;
  let source=await (data?.SourceNode??node.SourceNode);
  if(source==null&&globalThis.bg.IBGReferenceNodeComponent&&typeof globalThis.safeCast==='function'){
   const component=await data?.Component;
   if(!owned()||!component)return null;
   const reference=await globalThis.safeCast(component,globalThis.bg.IBGReferenceNodeComponent);
   source=await (await reference?.Engine)?.ReferencedNode;
  }
  const id=typeof source==='string'?source:await source?.Guid??await source?.FConnectionNode?.Guid;
  return owned()&&typeof id==='string'?id:null;
 },edge);
}

import {isDeepStrictEqual} from 'node:util';
import {readPreparedNodeContext} from './node-context.mjs';

export async function proveXmlXsdLink(options,ctx,xsd,{readPreflight=false,targetPreflight=false}={}) {
 const {operation,execute}=options,{document_id,workflow_ref,target}=operation.parameters;
 const request={document_id,workflow_ref,target,inputs:[]};
 const checkTargetBudget=()=>{
  ctx.signal?.throwIfAborted();
  if(options.now()>=ctx.deadline)throw Error('XML import: XSD edge verification deadline elapsed');
 };
 const observe=async()=>{
  if(targetPreflight)checkTargetBudget();
  const graph=await operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal);
  if(targetPreflight)checkTargetBudget();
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
  ||ids.some(key=>typeof edge[key]!=='string'||!edge[key])||edge.source_port_guid===edge.target_port_guid)
  refuse('XML import: verify the existing XSD edge on Input_Connection-2 before configuration',owned&&Array.isArray(graph.foreign_links));
 const binding={document_id,workflow_ref,node:target.ref};
 const card=await execute(`async page=> (${readLinkedCard.toString()})(page,${JSON.stringify({binding,edge})},${readPreparedNodeContext.toString()})`,
  {timeout:Math.max(1,ctx.deadline-Date.now())});
 const mismatch='XML import: XSD edge or card binding differs';
 if(card!==xsd.connection_id.replace(/^[{]|[}]$/g,'').toLowerCase())
  refuse(mismatch,typeof card==='string'&&card.length>0);
 const current=await observe();
 if(operation.parameters.mode==='xsd'){
  const observed=ownsGraph(current)&&Array.isArray(current.foreign_links);
  if(!observed||hasForeignLinks(current)||!isDeepStrictEqual(current.xsd_connection_link,edge))refuse(mismatch,observed);
 }else if(!isDeepStrictEqual(current.xsd_connection_link,edge))refuse(mismatch,ownsGraph(current));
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
  const owned=()=>active()===tab&&tab.Controller.FController.FDiagram===diagram
   &&diagram.FLinks.FCollection===links&&links.includes(link)
   &&link.FSourcePort===from&&link.FTargetPort===to&&from.parent===node
   &&node.FGuid===edge.source&&to.parent?.FGuid===edge.target&&node.FIconCls==='bg-vendor-icon-xsdfilesconnection'
   &&from.FGuid===edge.source_port_guid&&to.FGuid===edge.target_port_guid&&to.FName==='XSDConnection';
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
  return owned()&&typeof id==='string'?id.replace(/^[{]|[}]$/g,'').toLowerCase():null;
 },edge);
}

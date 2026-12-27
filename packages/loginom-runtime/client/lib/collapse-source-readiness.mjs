import {createNodeProcedure} from './node-procedure.mjs';
// These checks only read the graph, so a difference they find ends the request before anything is done.
const refuse=message=>{const error=Error(message);error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;};
const need=(v,m)=>{if(!v)refuse(m+'. Nothing was changed; read the graph again and repeat with a NEW operation_id.');};
// The present link that this request would replace by another one.
export function replacedLink(request,graph){
 const input=request.inputs.find(i=>i.input===0),link=graph.links.find(l=>l.target===request.target.ref.node_id&&l.input===0);
 return input&&link&&(link.source!==input.source.node_id||link.output!==input.output)?link:null;
}
export function collapseExistingSource(request,graph){
 need(graph.complete===true&&graph.document_id===request.document_id&&JSON.stringify(graph.workflow_ref)===JSON.stringify(request.workflow_ref),'Collapse source graph ownership changed');
 const target=request.target.ref.node_id,links=graph.links.filter(l=>l.target===target&&l.input===0);
 need(links.length<=1,'Collapse input is ambiguous');
 const explicit=request.inputs.find(i=>i.input===0),link=links[0];
 if(explicit){
  if(!replacedLink(request,graph)||explicit.replace_existing===true)return explicit;
  refuse('Collapse existing input differs: this node is already fed by another source, and nothing was changed. '
   +'To change its source, repeat this request with replace_existing:true on that input and a NEW operation_id; to keep it, name the present source or leave inputs empty.');
 }
 if(!link)return null;
 const nodes=graph.nodes.filter(n=>n.ref.node_id===link.source);need(nodes.length===1,'Collapse source owner is ambiguous');
 return {source:nodes[0].ref,output:link.output,input:0};
}
export async function requireCollapseSourceReady(options,ctx,config){
 const {operation,execute,onRecord,now}=options,request=operation.parameters;
 if(request.target.kind!=='existing')return null;
 const graph=await operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal),input=collapseExistingSource(request,graph);
 if(!input)return null;
 const channel=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:16,...config,signal:ctx.signal,
  preparedNodeContext:{document_id:request.document_id,workflow_ref:request.workflow_ref,node:input.source}});
 const s=await channel.observe({condition:'collapse inherited source readiness before input wizard',readOutputs:true,
  ready:s=>s.prepared_node_context?.surface==='graph'&&s.node_outputs?.verified===true});
 const ports=s.node_outputs.ports.filter(p=>p.index===input.output);need(ports.length===1,'Collapse source port is ambiguous');
 if(ports[0].active!==true)refuse('Collapse requires an active upstream output before opening input mapping; execute the source first');
 return {graph,input,replaced:!!replacedLink(request,graph)};
}

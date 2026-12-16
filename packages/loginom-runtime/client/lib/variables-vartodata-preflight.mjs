// D44: an existing converter run without variable_inputs keeps its current graph link. Its variables input 0 must have
// exactly one link, which the target then verifies as if requested; otherwise nothing changes and the refusal names the
// graph's variable sources for an explicit request.
const refused=message=>Object.assign(Error('Переменные в таблицу: '+message),
 {nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});

export function variablesToTableGraphSource(request,graph){
 const node=request.target.ref.node_id,ref=id=>({document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,node_id:id});
 const links=(graph.variable_links??[]).filter(l=>l.target===node&&l.kind==='variables'&&l.input===0);
 if(links.length===1)return {source:ref(links[0].source),output:links[0].output,input:0,kind:'variables'};
 // One entry per source node keeps every candidate visible within the bound.
 const sources=links.length?links.map(l=>({source:ref(l.source),output:l.output}))
  :graph.nodes.filter(n=>n.ref?.node_id!==node).map(n=>({source:ref(n.ref.node_id),label:n.label,
   outputs:(n.variable_outputs??[]).filter(p=>p.kind==='variables').map(p=>p.port)})).filter(s=>s.outputs.length);
 throw refused((links.length?'на входе переменных 0 несколько связей':'у узла нет связи на входе переменных 0')
  +'; передай variable_inputs:[{source:NodeRef,output,input:0,kind:"variables"}] с источником из графа: '+JSON.stringify(sources.slice(0,8)));
}

export async function preflightVariablesToTable({operation},ctx){
 const request=operation.parameters;
 if(request.target.kind!=='existing'||request.variable_inputs?.length||request.finish==='close')
  return {verified:true,cleanup_complete:true,not_applicable:true};
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 if(graph?.complete!==true||graph.document_id!==request.document_id||graph.workflow_ref?.workflow_id!==request.workflow_ref.workflow_id)
  throw refused('нужен полный граф текущего сценария, чтобы найти связь переменных');
 return {verified:true,cleanup_complete:true,target_variable_inputs:[variablesToTableGraphSource(request,graph)]};
}

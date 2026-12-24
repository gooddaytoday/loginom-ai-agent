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

export async function preflightVariablesToTable({operation,nodeHistory},ctx){
 const request=operation.parameters;
 const passed={verified:true,cleanup_complete:true,not_applicable:true};
 const requested=request.variable_inputs?.find(i=>i.input===0);
 if(request.target.kind!=='existing'||request.variable_inputs?.length&&!requested||request.finish==='close')return passed;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 if(graph?.complete!==true||graph.document_id!==request.document_id||graph.workflow_ref?.workflow_id!==request.workflow_ref.workflow_id)
  throw refused('нужен полный граф текущего сценария, чтобы найти связь переменных');
 // A requested link equal to the current one rewires nothing, so it needs the same check.
 if(requested&&!(graph.variable_links??[]).some(l=>l.target===request.target.ref.node_id&&l.kind==='variables'&&l.input===0
   &&l.source===requested.source.node_id&&l.output===requested.output))return passed;
 const input=requested??variablesToTableGraphSource(request,graph),source=graph.nodes.find(n=>n.ref?.node_id===input.source.node_id);
 // D50: a reopened package has run nothing yet, and this node's derived output stays empty until its variables source
 // runs; the output mapping then timed out. Nothing was read or changed: refuse before the target with the run route.
 // Scenario variables are static and need no run.
 const ran=(nodeHistory?.()??[]).filter(h=>['document_id','workflow_id','node_id'].every(k=>h.outcome?.output?.node?.[k]===input.source[k])).at(-1);
 if(source?.type!=='variables.user'&&!operation.activatedSources?.has(input.source.node_id)&&!(ran?.cleanup_confirmed===true&&ran.outcome.status==='SUCCEEDED'&&ran.outcome.cleanup_complete===true
   &&ran.outcome.output.cleanup_complete===true&&ran.outcome.output.execution?.status==='completed'))
  throw refused('источник переменных на входе 0 «'+(source?.label??input.source.node_id)+'» не выполнен в этой сессии, а выход узла пуст до его выполнения. '
   +'Узел не изменён. Сначала выполни этот источник без изменений: dock_node_apply с target:{kind:"existing",ref:'+JSON.stringify(input.source)
   +'}, inputs:[] и finish:"execute"; дождись SUCCEEDED, затем повтори это применение с новым operation_id');
 return requested?passed:{verified:true,cleanup_complete:true,target_variable_inputs:[input]};
}

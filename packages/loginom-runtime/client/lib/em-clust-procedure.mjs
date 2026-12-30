import {trainConfiguredNode} from './node-execution-procedure.mjs';

export async function trainEmClustBeforeExecute(mode,context,adapter,channel) {
 if(mode==='apply') return {};
 if(mode!=='fixed') throw Error('EM clustering training requires fixed mode');
 const {node,document_id,workflow_ref,deadline,signal} = context;
 const graphRequest = {document_id,workflow_ref};
 const before = await adapter.observe(graphRequest,deadline,signal);
 const binding = readTrainingSource(before,node);
 const training = await trainConfiguredNode(channel,node);
 const after = await adapter.observe(graphRequest,deadline,signal);
 const current = readTrainingSource(after,node);
 if(JSON.stringify(binding)!==JSON.stringify(current)) throw Error('EM clustering source changed during training');
 return {training:{...training,source:[binding.source]}};
}

function readTrainingSource(graph,node) {
 if(graph.complete!==true || graph.document_id!==node.document_id || graph.workflow_ref.workflow_id!==node.workflow_id ||
   graph.nodes.filter(entry=>['document_id','workflow_id','node_id'].every(key=>entry.ref[key]===node[key])).length!==1) {
  throw Error('EM clustering training requires the prepared node on a complete graph');
 }
 const links = graph.links.filter(link=>link.target===node.node_id);
 const link = links[0];
 const sources = link ? graph.nodes.filter(entry=>entry.ref.node_id===link.source) : [];
 if(links.length!==1 || link.input!==0 || sources.length!==1 ||
   graph.variable_links?.some(edge=>edge.target===node.node_id)) {
  throw Error('EM clustering training requires a single connected table source at input 0');
 }
 return {link,source:{node:sources[0].ref,output:link.output,input:0}};
}

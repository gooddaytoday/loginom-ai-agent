import {selectPreparedGraphNode} from './node-graph-selection.mjs';
const need=(v,m)=>{if(!v)throw Error('Node deactivation: '+m);};
// Loginom keeps the columns of the last run while a node is active: a wizard opened over it lists them on its output pages
// instead of the columns the edited settings produce. The next Execute runs the node again anyway, so its old result is
// dropped first, on the graph, with the native control. An inactive node is left as it is.
export async function deactivateBeforeEdit(channel,node){
 const own=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'&&s.prepared_node_context.locked===false
  &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k])&&s.node_outputs?.verified===true;
 const controls=(s,mode,verb)=>s.ui.elements.filter(e=>e.graph_execution?.node_id===node.node_id&&e.graph_execution.mode===mode&&e.allowed_actions.includes(verb));
 const active=s=>own(s)&&s.node_outputs.node_selected===true&&controls(s,'deactivate','deactivate_graph_node').length===1;
 const inactive=s=>own(s)&&s.node_outputs.node_selected===true&&s.node_outputs.ports.every(p=>p.active===false)&&controls(s,'execute','execute_graph_node').length===1;
 const graph=await channel.observe({condition:'node on the graph before its settings open',readOutputs:true,ready:own});
 if(!graph.node_outputs.node_selected)await selectPreparedGraphNode(channel,graph,'select node before its settings open',{refreshReplacedBody:true});
 const state=await channel.observe({condition:'selected node state before its settings open',readOutputs:true,ready:s=>active(s)||inactive(s)});
 if(inactive(state))return {verified:true,effect_possible:false,deactivated:false};
 await channel.perform({condition:'drop the previous result before the settings open',initialObservation:state,ready:active,identity:()=>node,
  resolve:s=>({verb:'deactivate_graph_node',ref:controls(s,'deactivate','deactivate_graph_node')[0].ref})});
 const after=await channel.observe({condition:'node inactive before its settings open',readOutputs:true,ready:inactive});
 need(after.node_outputs.ports.length===state.node_outputs.ports.length,'the outputs of the node changed');
 return {verified:true,effect_possible:true,deactivated:true};
}

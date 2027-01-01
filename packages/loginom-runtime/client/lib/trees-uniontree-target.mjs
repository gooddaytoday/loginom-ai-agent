export const unionTreePort=(ports,index)=>ports?.find(p=>p.port===index)?.port_guid;
export function unionTreeEdge(graph,edge){
  const source=graph.nodes.find(n=>n.ref.node_id===edge.source),target=graph.nodes.find(n=>n.ref.node_id===edge.target);
  const source_port_guid=unionTreePort(source?.tree_output_ports,edge.output);
  const target_port_guid=unionTreePort(target?.tree_input_ports,edge.input);
  return source_port_guid&&target_port_guid?{...edge,source_port_guid,target_port_guid}:null;
}
export function unionTreeLayout(target,same){
  const ports=target.tree_input_ports,output=target.tree_output_ports;
  return target.type==='trees.union'&&[2,3].includes(ports?.length)
    &&same(target.inputs,ports.map((_,i)=>i))&&same(target.input_kinds,ports.map(()=>'tree'))
    &&ports.every((p,i)=>p.port===i&&p.native_index===[0,1,3][i]&&typeof p.port_guid==='string'&&p.port_guid.length>0)
    &&same(target.outputs,[0])&&same(target.output_kinds,['tree'])
    &&output?.length===1&&output[0].port===0&&output[0].native_index===0&&!!output[0].port_guid
    &&new Set([...ports,...output].map(p=>p.port_guid)).size===ports.length+1;
}

export function verifyUnionTreeLinkEffect(before,edge,kind,matched,edgeKey,same){
  if(before.nodes.some(n=>n.ref.node_id===edge.target&&n.type==='trees.union'&&n.tree_input_ports)){
    const bound=unionTreeEdge(before,edge),native=kind==='connect'?matched:before.links.find(e=>edgeKey(e)===edgeKey(edge));
    if(!bound||!same(bound,edge)||!native?.native_link_guid
      ||native.source_port_guid!==bound.source_port_guid||native.target_port_guid!==bound.target_port_guid
      ||kind==='remove_link'&&!same(native,edge))return false;
  }
  return true;
}

export function unionTreePreflightChanged(graph,request,preflight,node){
  return preflight?.some(input=>{
      const source=node(graph,input.source_id);
      const requested=request.inputs.find(i=>i.input===input.input);
      const retained=!requested&&graph.links.find(e=>e.target===request.target.ref?.node_id&&e.input===input.input);
      return source.locked===true||unionTreePort(source.tree_output_ports,input.output)!==input.source_port_guid
        ||(requested?.source.node_id??retained?.source)!==input.source_id||(requested?.output??retained?.output)!==input.output;
  });
}

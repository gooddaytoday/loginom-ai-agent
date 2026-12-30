const proofKeys=['source','target','output','input','source_port_guid','target_port_guid','native_link_guid'];
const sameProof=(left,right)=>proofKeys.every(key=>left?.[key]===right?.[key]);

export function verifiedDataToXmlConnection(edge,target,source){
 return !!edge&&edge.source===source&&edge.target===target&&source!==target
  &&edge.output==='Output_Connection-0'&&edge.input==='Input_Connection-0'
  &&proofKeys.every(key=>typeof edge[key]==='string'&&edge[key].trim().length>0);
}

// #2351 converts exactly one otherwise foreign drawing into this native proof.
// The adapter continues to classify and refuse all unrelated foreign drawings.
export function bindDataToXmlTarget(adapter, request) {
 const {target,parameters}=request;
 const retained=parameters.xsd_connection_link;
 let proof=retained;
 return {...adapter,async observe(graphRequest,deadline,signal){
  if(graphRequest.document_id!==request.document_id||graphRequest.workflow_ref?.workflow_id!==request.workflow_ref.workflow_id
    ||graphRequest.target&&(graphRequest.target.kind!=='existing'||graphRequest.target.type!==target.type
      ||graphRequest.target.ref?.node_id!==target.ref.node_id))throw Error('DataToXml XSD graph owner changed');
  const graph=await adapter.observe({...graphRequest,target:graphRequest.target??target},deadline,signal);
  const edge=graph?.xsd_connection_link;
  if(graph?.complete!==true||graph.document_id!==request.document_id||graph.workflow_ref?.workflow_id!==request.workflow_ref.workflow_id
    ||!Array.isArray(graph.foreign_links)||graph.foreign_links.length||graph.rest_connection_links?.length
    ||!verifiedDataToXmlConnection(edge,target.ref.node_id,parameters.xsd_source_node_id)
    ||proof&&!sameProof(edge,proof))throw Error('DataToXml requires a verified existing XSD edge in this workflow');
  proof??=Object.fromEntries(proofKeys.map(key=>[key,edge[key]]));
  return graph;
 }};
}

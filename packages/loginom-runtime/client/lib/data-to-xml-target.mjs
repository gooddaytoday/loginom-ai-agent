import {isDeepStrictEqual} from 'node:util';

const proofKeys=['source','target','output','input','source_port_guid','target_port_guid','native_link_guid'];
const guidKeys=['source','target','source_port_guid','target_port_guid','native_link_guid'];
const guid='[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
export const dataToXmlGuidPattern='^(?:'+guid+'|\\{'+guid+'\\})$';
const guidPattern=new RegExp(dataToXmlGuidPattern);
const guidValue=value=>value.replace(/[{}]/g,'').toLowerCase();
export const isDataToXmlGuid=value=>typeof value==='string'&&guidPattern.test(value);
const sameProof=(left,right)=>proofKeys.every(key=>left?.[key]===right?.[key]);

export function verifiedDataToXmlConnection(edge,target,source){
 return !!edge&&edge.source===source&&edge.target===target
  &&edge.output==='Output_Connection-0'&&edge.input==='Input_Connection-0'
  &&guidKeys.every(key=>isDataToXmlGuid(edge[key]))
  &&new Set(guidKeys.map(key=>guidValue(edge[key]))).size===guidKeys.length;
}

export function retainedDataToXmlEdge(source,sourceOperationId){
 const {outcome,parameters:request}=source;
 const node=outcome.output,readback=node.configuration?.readback;
 const edge=readback?.xsd_connection_link;
 const verifiedPhase=(phase,receipt)=>node.phases?.filter(p=>p.phase===phase&&p.status==='verified'&&p.receipt_id===receipt).length===1;
 const finishReceipt=sourceOperationId+':finish';
 if(source.cleanupConfirmed!==true||request.mode!=='xsd'||request.target.kind!=='existing'
   ||request.document_id!==node.node.document_id||request.workflow_ref.workflow_id!==node.node.workflow_id
   ||!isDeepStrictEqual(request.target.ref,node.node)||!isDeepStrictEqual(readback?.node,node.node)
   ||readback?.kind!=='data_to_xml'||!['observed_after_verified_finish','observed_without_commit'].includes(readback.scope)
   ||!verifiedDataToXmlConnection(edge,node.node.node_id,request.parameters?.xsd_source_node_id)
   ||!isDeepStrictEqual(readback.receipt_ids,[finishReceipt])||!verifiedPhase('finish',finishReceipt))
  throw Error('Invalid parameters.source_operation_id: the DataToXml XSD edge and its original finish receipt are required');
 const read=node.output,[port]=read?.ports??[];
 const receipt=sourceOperationId+':read';
 if(read?.evidence_ref!==receipt||read.execution_id!==node.execution.execution_id
   ||read.ports?.length!==1||port?.port!==0||port.fresh!==true||port.execution_id!==read.execution_id
   ||port.freshness_basis!=='completed_execution_port_source'||!verifiedPhase('read',receipt))
  throw Error('Invalid parameters.source_operation_id: a fresh DataToXml output receipt for port 0 is required');
 return edge;
}

// #2351 converts exactly one otherwise foreign drawing into this native proof.
// The adapter continues to classify and refuse all unrelated foreign drawings.
export function bindDataToXmlTarget(adapter, request, operation) {
 const {target,parameters}=request;
 const retained=parameters.xsd_connection_link;
 let proof=retained;
 return {...adapter,async observe(graphRequest,deadline,signal){
  if(graphRequest.document_id!==request.document_id||!isDeepStrictEqual(graphRequest.workflow_ref,request.workflow_ref)
    ||graphRequest.target&&(graphRequest.target.kind!=='existing'||graphRequest.target.type!==target.type
      ||graphRequest.target.ref?.node_id!==target.ref.node_id))throw Error('DataToXml XSD graph owner changed');
  const graph=await adapter.observe({...graphRequest,target:graphRequest.target??target},deadline,signal);
  const edge=graph?.xsd_connection_link;
  if(graph?.complete!==true||graph.document_id!==request.document_id||!isDeepStrictEqual(graph.workflow_ref,request.workflow_ref)
    ||!Array.isArray(graph.foreign_links))throw Error('DataToXml requires a complete observation of the original XSD graph');
  if(graph.foreign_links.length||graph.rest_connection_links?.length
    ||!verifiedDataToXmlConnection(edge,target.ref.node_id,parameters.xsd_source_node_id)
    ||proof&&!sameProof(edge,proof)){
   const error=Error('DataToXml requires a verified existing XSD edge in this workflow');
   if(operation?.nodeApply?.pending?.phase==='target'&&!operation.targetPhase&&!operation.lastReceipt&&!operation.transportUncertain)
    error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
   throw error;
  }
  proof??=Object.fromEntries(proofKeys.map(key=>[key,edge[key]]));
  return graph;
 }};
}

export const EXTRACT_XML_TYPE='integration.extract_xml';
export const EXTRACT_XML_MODE='xsd';
const nodeId=/^[A-Za-z0-9_.:-]{1,128}$/;

export const extractXmlParametersSchema={
 type:'object',additionalProperties:false,required:['xsd_source_node_id'],
 properties:{xsd_source_node_id:{type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9_.:-]+$',
  description:'Node ID of the XSD schema-set already connected to this ExtractXml, from the prepared scenario.'}},
};

export function validExtractXmlSource(id,target){
 return typeof id==='string'&&nodeId.test(id)&&id!==target.ref?.node_id;
}

export function requireExtractXmlRead(read){
 if(read?.ports?.length!==2||read.ports[0]!==0||read.ports[1]!==1||read.variable_ports?.length
  ||read.require_exact_numbers!==true)
  throw Error('ExtractXml requires both table outputs in order [0,1] with exact numbers');
}

export function extractXmlGraphBinding(graph,request){
 const source=request.parameters.xsd_source_node_id,target=request.target.ref.node_id;
 const edge=graph?.xsd_connection_link;
 const nonempty=id=>typeof id==='string'&&id.length>0;
 if(graph?.complete!==true||graph.document_id!==request.document_id
  ||JSON.stringify(graph.workflow_ref)!==JSON.stringify(request.workflow_ref)
  ||!Array.isArray(graph.foreign_links)||graph.foreign_links.length!==0
  ||edge?.source!==source||edge.target!==target||edge.output!=='Output_Connection-0'||edge.input!=='Input_Connection-0'
  ||edge.source_port_guid===edge.target_port_guid
  ||![edge.source_port_guid,edge.target_port_guid,edge.native_link_guid].every(nonempty))
  throw Error('ExtractXml requires verified existing XSD edge evidence from the prepared graph');
 const nodes=Array.isArray(graph.nodes)?graph.nodes:[];
 const owned=id=>nodes.filter(n=>n.ref?.node_id===id&&n.ref.document_id===request.document_id
  &&n.ref.workflow_id===request.workflow_ref.workflow_id);
 const targets=owned(target);
 if(owned(source).length!==1||targets.length!==1||targets[0].type!==EXTRACT_XML_TYPE)
  throw Error('ExtractXml requires verified existing XSD edge endpoints');
 const inputs=Array.isArray(graph.links)?graph.links.filter(link=>link.target===target):[];
 const [input]=inputs;
 const table=owned(input?.source);
 if(inputs.length!==1||input.input!==0||!nonempty(input.native_link_guid)
  ||input.native_link_guid===edge.native_link_guid||table.length!==1||!table[0].outputs?.includes(input.output)
  ||(graph.variable_links!==undefined&&(!Array.isArray(graph.variable_links)||graph.variable_links.some(link=>link.target===target))))
  throw Error('ExtractXml requires one verified existing table input and no control-variable links');
 return {xsd:[edge.source_port_guid,edge.target_port_guid,edge.native_link_guid],
  table:[input.source,input.output,input.native_link_guid]};
}

export function requireExtractXmlPortPair(ports,executionId){
 if(typeof executionId!=='string'||!executionId||ports?.length!==2||!ports.every((p,i)=>
  p?.port===i&&typeof p.port_guid==='string'&&p.port_guid.length>0&&p.fresh===true
  &&p.freshness_basis==='completed_execution_port_source'&&p.execution_id===executionId
  &&Array.isArray(p.schema)&&p.schema.length>0
  &&new Set(p.schema.map(field=>field?.name)).size===p.schema.length
  &&p.schema.every((field,index)=>field?.index===index&&typeof field.name==='string'&&field.name.length>0
   &&typeof field.label==='string'&&typeof field.type==='string'&&field.type.length>0))
  ||ports[0].port_guid===ports[1].port_guid)
  throw Error('ExtractXml requires distinct DataSet and ErrorData ports with complete schemas from the same completed execution');
}

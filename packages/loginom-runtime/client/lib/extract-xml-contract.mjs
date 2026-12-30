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

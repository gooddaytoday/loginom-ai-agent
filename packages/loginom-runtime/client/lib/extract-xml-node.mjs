import {EXTRACT_XML_MODE,EXTRACT_XML_TYPE,extractXmlParametersSchema,requireExtractXmlRead,validExtractXmlSource} from './extract-xml-contract.mjs';
import {createNodeReadDrivers} from './node-read-driver.mjs';
import {createNodeTargetBrowserAdapter} from './node-target-browser.mjs';

export const extractXmlHandler={
 revision:'extract-xml-existing-xsd-v1',modes:[EXTRACT_XML_MODE],parameter_schema:extractXmlParametersSchema,
 validate(parameters,mode,request){
  if(mode!==EXTRACT_XML_MODE||request.target.kind!=='existing'||request.target.position!==undefined||request.target.label!==undefined
   ||request.finish!=='execute'||request.inputs.length||request.mappings.length||request.variable_inputs?.length)
   throw Error('ExtractXml xsd mode executes an existing configured node with its existing connections');
  if(!parameters||Object.keys(parameters).length!==1||!validExtractXmlSource(parameters.xsd_source_node_id,request.target))
   throw Error('ExtractXml requires the existing XSD source node ID');
  requireExtractXmlRead(request.read);
 },
 configure(){throw Error('ExtractXml configuration requires verified native wizard settings');},
};

export function createExtractXmlDrivers(options,config){
 const {operation,execute}=options,request=operation.parameters;
 const source=request.parameters.xsd_source_node_id,target=request.target.ref.node_id;
 const reader=createNodeReadDrivers(options,{...config,handler:extractXmlHandler});
 const browser=createNodeTargetBrowserAdapter({execute,origin:config.targetOrigin,build:config.targetBuild,xsdSourceNodeId:source});
 let confirmedLink;
 const observe=async(value,deadline,signal)=>{
  signal?.throwIfAborted();
  const graph=await browser.observe(value,deadline);
  signal?.throwIfAborted();
  if(value.target?.type!==EXTRACT_XML_TYPE)return graph;
  const edge=graph?.xsd_connection_link;
  if(graph?.complete!==true||graph.document_id!==request.document_id
   ||graph.workflow_ref?.workflow_id!==request.workflow_ref.workflow_id||graph.foreign_links?.length!==0
   ||edge?.source!==source||edge.target!==target||edge.output!=='Output_Connection-0'||edge.input!=='Input_Connection-0'
   ||![edge.source_port_guid,edge.target_port_guid,edge.native_link_guid].every(id=>typeof id==='string'&&id.length>0))
   throw Error('ExtractXml requires verified existing XSD edge evidence from the prepared graph');
  const linkIds=[edge.source_port_guid,edge.target_port_guid,edge.native_link_guid];
  if(confirmedLink&&confirmedLink.some((id,i)=>id!==linkIds[i]))throw Error('ExtractXml XSD edge changed during the operation');
  const inputs=graph.links.filter(link=>link.target===target);
  if(inputs.length!==1||inputs[0].input!==0||graph.variable_links?.some(link=>link.target===target))
   throw Error('ExtractXml requires one existing table input and no control-variable links');
  confirmedLink=linkIds;
  return graph;
 };
 operation.nodeTargetAdapter={...operation.nodeTargetAdapter,observe};
 return {...reader,async finishGraph(mode,ctx){
  const {document_id,workflow_ref,inputs}=request;
  await observe({document_id,workflow_ref,target:request.target,inputs},ctx.deadline,ctx.signal);
  return reader.finishGraph(mode,ctx);
 }};
}

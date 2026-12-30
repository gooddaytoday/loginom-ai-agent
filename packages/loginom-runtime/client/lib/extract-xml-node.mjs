import {EXTRACT_XML_MODE,EXTRACT_XML_TYPE,extractXmlGraphBinding,extractXmlParametersSchema,requireExtractXmlRead,validExtractXmlSource} from './extract-xml-contract.mjs';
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
 const reader=createNodeReadDrivers(options,{...config,handler:extractXmlHandler});
 const browser=createNodeTargetBrowserAdapter({execute,origin:config.targetOrigin,build:config.targetBuild,
  requireNoNativeWindow:true,xsdSourceNodeId:request.parameters.xsd_source_node_id});
 let confirmed=request.parameters.extract_xml_binding;
 const observe=async(value,deadline,signal)=>{
  signal?.throwIfAborted();
  const graph=await browser.observe(value,deadline);
  signal?.throwIfAborted();
  if(value.target?.type!==EXTRACT_XML_TYPE)return graph;
  const binding=extractXmlGraphBinding(graph,request);
  if(confirmed&&JSON.stringify(confirmed.xsd)!==JSON.stringify(binding.xsd))
   throw Error('ExtractXml XSD edge changed during the operation');
  if(confirmed&&JSON.stringify(confirmed.table)!==JSON.stringify(binding.table))
   throw Error('ExtractXml table input changed during the operation');
  confirmed=binding;
  return graph;
 };
 operation.nodeTargetAdapter={...operation.nodeTargetAdapter,observe};
 return {...reader,async finishGraph(mode,ctx){
  const {document_id,workflow_ref,inputs}=request;
  await observe({document_id,workflow_ref,target:request.target,inputs},ctx.deadline,ctx.signal);
  return reader.finishGraph(mode,ctx);
 }};
}

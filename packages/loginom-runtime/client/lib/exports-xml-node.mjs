import {validateActionParameters} from './action-catalog.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {NODE_RELEASE_BUDGET_MS,releasePendingNode} from './node-pending-release.mjs';
import {createNodeTargetBrowserAdapter} from './node-target-browser.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';

import {xmlExportParametersSchema} from './exports-xml-parameters.mjs';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nodeId=value=>typeof value==='string'&&value.length>0&&value.length<=128;
const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
const xsdRequired='A verified native XSD edge to this XML node is required';
const tableRequired='The XML node requires one verified table source and no variable input';

class XmlBindingRefusal extends Error {}

export function createXmlExportNodeSupport({targetOrigin,targetBuild}){
 const handler={
  revision:'xml-export-xsd-inspection-v1',modes:['xsd'],fileOutput:true,parameter_schema:xmlExportParametersSchema,
  validate(parameters,mode,request){
   validateActionParameters(xmlExportParametersSchema,parameters,'parameters.parameters');
   if(request.target.kind!=='existing'||parameters.xsd_source_node_id===request.target.ref.node_id)
    throw Error('Add the XML export node and link a distinct XSD connection before using xsd mode');
   if(request.finish!=='close')
    throw Error('XML export requires native root and mapping verification before Done or Execute; use Close to inspect the prepared node');
   if(parameters.destination!==undefined&&!/\.xml$/i.test(parameters.destination))
    throw Error('Invalid parameters.destination: expected an .xml filename');
   if(request.target.position!==undefined||request.target.label!==undefined)
    throw Error('XML export inspection does not accept a target position or label');
   if(request.inputs.length||request.variable_inputs?.length||request.mappings.length
    ||request.read.ports.length||request.read.variable_ports?.length||request.read.sample_rows!==0
    ||request.read.require_exact_numbers||request.read.coverage!==undefined)
    throw Error('XML export inspection requires the existing inputs and an empty output read');
  },
  configure:(ctx,parameters,drivers)=>drivers.inspectWizard(ctx),
 };
 return {nodeApplyHandlers:new Map([['exports.xml',handler]]),nodeApplyDriverFactory:options=>{
  const {operation,execute,onRecord,now=Date.now,receiptOptions,readReceipt}=options;
  const {document_id,workflow_ref,target,inputs,parameters}=operation.parameters;
  const graphRequest={document_id,workflow_ref,target,inputs};
  const xsdAdapter=createNodeTargetBrowserAdapter({execute,origin:targetOrigin,build:targetBuild,
   xsdSourceNodeId:parameters.xsd_source_node_id});
  let channel,expectedBinding,signal;
  const readBinding=async ctx=>{
   ctx.signal?.throwIfAborted();
   const graph=await xsdAdapter.observe(graphRequest,ctx.deadline);
   ctx.signal?.throwIfAborted();
   const edge=graph?.xsd_connection_link;
   if(graph?.complete!==true||graph.document_id!==document_id||!same(graph.workflow_ref,workflow_ref)
    ||!Array.isArray(graph.foreign_links))
    throw Error(xsdRequired);
   if(graph.foreign_links.length||graph.rest_connection_links?.length)
    throw new XmlBindingRefusal(xsdRequired);
   if(!edge||![edge.source,edge.target,edge.output,edge.input,
    edge.native_link_guid,edge.source_port_guid,edge.target_port_guid].every(nodeId))
    throw Error(xsdRequired);
   if(edge.source!==parameters.xsd_source_node_id||edge.target!==target.ref.node_id
    ||edge.output!=='Output_Connection-0'||edge.input!=='Input_Connection-3')
    throw new XmlBindingRefusal(xsdRequired);
   if(!Array.isArray(graph.links))throw Error(tableRequired);
   const table=graph.links.filter(link=>link.target===target.ref.node_id&&link.input===0);
   if(table.length!==1||graph.variable_links?.some(link=>link.target===target.ref.node_id))
    throw new XmlBindingRefusal(tableRequired);
   return {xsd:edge,table:table[0]};
  };
  const enter=ctx=>{
   operation.deadline=ctx.deadline;
   signal=ctx.signal;
   return channel??=createNodeProcedure({operation,execute,record:onRecord,now,targetOrigin,targetBuild,
    signal:{throwIfAborted:()=>signal?.throwIfAborted(),get aborted(){return signal?.aborted;},get reason(){return signal?.reason;}},
    preparedNodeContext:{document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node},
    wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
  };
  return {
   verifySource:async()=>verified({source_kind:'upstream_table',not_applicable:true}),
   async beforeTarget(ctx){
    try{
     expectedBinding=await readBinding(ctx);
     return verified({binding:expectedBinding});
    }catch(error){
     if(error instanceof XmlBindingRefusal&&!ctx.signal?.aborted&&!operation.transportUncertain)
      error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
     throw error;
    }
   },
   mapPorts:async()=>verified({not_applicable:true}),
   async openWizard(ctx){
    if(!expectedBinding||!same(ctx.node,target.ref)||!same(await readBinding(ctx),expectedBinding))
     throw Error('The verified XML inputs changed before opening the wizard');
    const procedure=enter(ctx);
    await procedure.revealGraphNode({target:'body'});
    const graph=await procedure.observe({condition:'owned XML export node',ready:s=>s.prepared_node_context?.surface==='graph'});
    await selectPreparedGraphNode(procedure,graph,'select XML export node');
    const opened=await openPreparedWizard(procedure);
    return verified({effect_possible:true,node_context:opened.node_context,binding:expectedBinding});
   },
   async inspectWizard(ctx){
    const procedure=enter(ctx);
    const owned=s=>s.prepared_node_context?.surface==='wizard'&&s.wizard?.owner_context?.status==='observed';
    const snapshot=await procedure.observe({condition:'owned XML export wizard',
     ready:s=>owned(s)&&['input_mapping','xml_export_params','xml_export_mapping'].includes(s.wizard.stage)});
    if(snapshot.wizard.stage!=='input_mapping')return verified({stage:snapshot.wizard.stage});

    const next=s=>s.wizard.controls.btnError.status==='unobserved'
     &&s.ui.elements.find(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.label==='Далее'&&e.allowed_actions.includes('wizard_step'));
    // Keep an invalid input draft open for the owned Close. A warning never authorizes Next.
    if(!next(snapshot))return verified({stage:'input_mapping',file_page_observed:false});
    const receipt=await procedure.perform({condition:'inspect the XML file page from its input card',initialObservation:snapshot,
     ready:s=>owned(s)&&s.wizard.stage==='input_mapping'&&Boolean(next(s)),
     identity:s=>({node:s.prepared_node_context,owner:s.wizard.owner_context}),
     resolve:s=>({verb:'wizard_step',ref:next(s).ref,expected_stage:'xml_export_params'})});
    return verified({stage:receipt.output.wizard.stage,file_page_observed:true,effect_possible:true});
   },
   async finish(mode,ctx){
    if(mode!=='close')throw Error('XML export inspection only permits Close');
    return closePreparedWizard(enter(ctx));
   },
   async waitExecution(){throw Error('XML export inspection cannot execute');},
   async readOutput(){throw Error('XML export inspection has no output port');},
   async verifyContinuation(){return false;},
   releasePendingPhases:['open','configure','output_mapping','finish'],
   async releasePending(state,{signal:releaseSignal}={}){
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal:releaseSignal,deadline,document_id,workflow_ref,node:state.node});
    return releasePendingNode({operation,channel,deadline,now,readReceipt});
   },
  };
 }};
}

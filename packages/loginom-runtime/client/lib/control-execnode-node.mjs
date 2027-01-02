import {withBrowserReceipt} from './executor.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {createNodeReadDrivers} from './node-read-driver.mjs';
import {NODE_READ_MODE} from './node-read-contract.mjs';
import {makeExecNodeReadCode,requireExecNodeBase,sameExecNodeRef} from './control-execnode-context.mjs';
import {execNodeParametersSchema,validateExecNodeParameters} from './control-execnode-parameters.mjs';
import {execNodeConfigurationReadback} from './control-execnode-readback.mjs';

const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});

export function createExecNodeSupport(config){
 const handler={
  revision:'control-exec-node-v1',modes:['tabular'],parameter_schema:execNodeParametersSchema,
  validate:validateExecNodeParameters,configurationReadback:execNodeConfigurationReadback,
  unchangedExecution:r=>r.mode==='tabular'&&r.target.kind==='existing'&&r.finish==='execute'&&Object.keys(r.parameters).length===0,
  configure:(ctx,parameters,driver)=>driver.configureExecNode(ctx,parameters),
 };
 return {nodeApplyHandlers:new Map([['control.exec_node',handler]]),nodeApplyDriverFactory(options){
  const {operation,execute,now,onRecord,receiptOptions,redactor=config.redactor}=options;
  const {targetOrigin:origin,targetBuild:build}=config;
  const request=operation.parameters;
  const reader=createNodeReadDrivers(options,{...config,redactor,handler});
  if(request.mode===NODE_READ_MODE&&request.finish!=='execute')return reader;
  const binding=(ctx,node)=>({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node});
  const observe=ctx=>operation.nodeTargetAdapter.observe(
   {document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
  const inspect=(ctx,node)=>execute(makeExecNodeReadCode(binding(ctx,node),{origin,build,deadline:ctx.deadline}),
   {timeout:Math.max(1,ctx.deadline-now())});
  const verifyInput=async(ctx,node,base,requested)=>{
   const graph=await observe(ctx);
   if(graph?.complete!==true||graph.document_id!==node.document_id||graph.workflow_ref?.workflow_id!==node.workflow_id)
    throw Error('ExecNode: complete graph in the prepared workflow required');
   const incoming=graph.links.filter(link=>link.target===node.node_id&&link.input===0);
   if(incoming.length>1)throw Error('ExecNode: input 0 has ambiguous incoming links');
   const current=incoming[0]?.source;
   // Before target preparation, only an authorized replacement supersedes
   // an existing link. At Execute, use the graph alone.
   const source=requested?.replace_existing===true?requested.source.node_id:current??requested?.source.node_id;
   const edges=[...graph.links,...(graph.variable_links??[])];
   const seen=new Set(),queue=source?[source]:[];
   while(queue.length){
    const id=queue.pop();
    if(id===base.node_id)
     throw Error('ExecNode: connect new input data instead of the selected Calculator output');
    if(seen.has(id))continue;
    seen.add(id);
    for(const link of edges)if(link.target===id&&link.source&&!seen.has(link.source))queue.push(link.source);
   }
  };
  let configured,saved;
  return {...reader,
   async beforeTarget(ctx){
    try{
     if(request.target.kind==='new'){
      requireExecNodeBase(await observe(ctx),request.parameters.base_ref);
     }else{
      saved=await inspect(ctx,request.target.ref);
      await verifyInput(ctx,request.target.ref,saved.base_ref,request.inputs.find(i=>i.input===0));
     }
     return verified({});
    }catch(error){
     error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
     throw error;
    }
   },
   // The existing Studio operation owns opening, validating, committing and
   // closing this wizard. No generic wizard surface is dispatched here.
   openWizard:async()=>verified({}),
   mapPorts:async()=>verified({not_applicable:true}),
   async configureExecNode(ctx,parameters){
    operation.deadline=ctx.deadline;
    const channel=createNodeProcedure({operation,execute,now,record:onRecord,maxSteps:32,
     targetOrigin:origin,targetBuild:build,signal:ctx.signal,preparedNodeContext:binding(ctx,ctx.node),
     wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
    configured=await channel.configureExecNode({base_ref:parameters.base_ref});
    return configured;
   },
   finish:async(mode,ctx)=>{
    if(mode!=='done'||!sameExecNodeRef(configured?.node_context,ctx.node)||configured.settings_applied!==true)
     throw Error('ExecNode: verified configuration commit required');
    return verified({mode,settings_applied:true,execution_started:false,effect_possible:true,node_context:configured.node_context});
   },
   async finishGraph(mode,ctx){
    if(mode==='execute'){
     const current=await inspect(ctx,ctx.node);
     if(!saved||!sameExecNodeRef(saved.base_ref,current.base_ref)||saved.vendor_id!==current.vendor_id
      ||saved.input.port_guid!==current.input.port_guid||saved.output.port_guid!==current.output.port_guid)
      throw Error('ExecNode: saved Calculator, vendor or tabular port changed');
     await verifyInput(ctx,ctx.node,current.base_ref);
    }
    return reader.finishGraph(mode,ctx);
   },
  };
 }};
}

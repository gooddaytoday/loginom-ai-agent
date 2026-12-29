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
  const {operation,execute,now,onRecord,receiptOptions}=options;
  const {targetOrigin:origin,targetBuild:build}=config;
  const request=operation.parameters;
  const reader=createNodeReadDrivers(options,{...config,handler});
  const binding=(ctx,node)=>({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node});
  const inspect=(ctx,node)=>execute(makeExecNodeReadCode(binding(ctx,node),{origin,build,deadline:ctx.deadline}),
   {timeout:Math.max(1,ctx.deadline-now())});
  let configured,saved;
  return {...reader,
   async beforeTarget(ctx){
    try{
     if(request.target.kind==='new'){
      const graph=await operation.nodeTargetAdapter.observe(binding(ctx),ctx.deadline,ctx.signal);
      requireExecNodeBase(graph,request.parameters.base_ref);
     }else{
      saved=await inspect(ctx,request.target.ref);
      if(request.inputs.some(i=>sameExecNodeRef(i.source,saved.base_ref)))
       throw Error('ExecNode: connect new input data instead of the selected Calculator output');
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
    }
    return reader.finishGraph(mode,ctx);
   },
   // Standard dock_node_read uses the existing retained-output driver.
   ...(request.mode===NODE_READ_MODE?reader:{}),
  };
 }};
}

import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {clopeParametersSchema} from './node-api.mjs';
import {validateClopeFields,validateClopeParameters} from './clope-parameters.mjs';
import {clopeRoleObservation,configureClope,preflightClopeSettings} from './clope-procedure.mjs';
import {clopeConfigurationReadback} from './clope-readback.mjs';
import {clopeOutputColumns,readClopeOutputs} from './clope-output.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';

async function observeMainInput(options,ctx){
 const graph=await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
 const links=graph.links.filter(link=>link.target===ctx.node.node_id);
 const link=links[0],source=graph.nodes.find(candidate=>candidate.ref.node_id===link?.source)?.ref;
 if(graph.complete!==true||links.length!==1||link.input!==0||!source)
  throw Error('CLOPE requires exactly one current source on input 0 and no auxiliary link');
 return {link,node:source};
}

export function createClopeNodeSupport(config){
 const support=createTabularTransformNodeSupport(config,{
  type:'datamining.clope',modes:['clope','apply'],revision:'clope-v1-internal-1',parameterSchema:clopeParametersSchema,
  validate:validateClopeParameters,configurationObservation:clopeRoleObservation,configure:configureClope,
  validateInput:(parameters,resolved,native)=>validateClopeFields(parameters,resolved.fields??native.target_fields),
  readback:clopeConfigurationReadback,
  configureAllOutputs(_channel,configuration){
   // The native outputs materialize after Execute. Read and verify them in their native order.
   return {verified:true,cleanup_complete:true,effect_possible:false,deferred_schema:true,
    ports:clopeOutputColumns(configuration).map((schema,port)=>({port,schema}))};
  },
  readOutputs:readClopeOutputs,
  beforeInput:observeMainInput,
  async beforeGraphExecute(options,ctx,configuration,channel){
   if(options.operation.nodeApply.request.mode==='apply')return {};
   const source=await observeMainInput(options,ctx);
   const training=await trainConfiguredNode(channel,ctx.node);
   const after=await observeMainInput(options,ctx);
   if(JSON.stringify(source)!==JSON.stringify(after))throw Error('CLOPE source changed during Teach');
   return {training:{...training,source:[{node:source.node,input:0,output:source.link.output}]}};
  },
 });
 return {...support,nodeApplyDriverFactory(options){
  const drivers=support.nodeApplyDriverFactory(options);
  const {operation,execute,onRecord,now,receiptOptions}=options;
  const {target,mode}=operation.parameters;
  if(target.kind==='existing'&&(mode==='clope'||target.position!==undefined)){
   drivers.beforeTarget=async ctx=>{
    const graph=await operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
    const matches=graph.nodes.filter(candidate=>candidate.ref.node_id===target.ref.node_id);
    if(graph.complete!==true||graph.document_id!==ctx.document_id||JSON.stringify(graph.workflow_ref)!==JSON.stringify(ctx.workflow_ref)
     ||matches.length!==1||matches[0].type!==target.type||matches[0].ref.document_id!==target.ref.document_id
     ||matches[0].ref.workflow_id!==target.ref.workflow_id)throw Error('CLOPE existing graph target owner changed');
    if(graph.links.some(link=>link.target===target.ref.node_id&&link.input!==0))
     throw Error('CLOPE: auxiliary input must remain empty');
    const channel=createNodeProcedure({...config,operation,execute,record:onRecord,now,signal:ctx.signal,
     preparedNodeContext:{document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:target.ref},
     wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
    return preflightClopeSettings(channel);
   };
  }
  if(mode!=='apply')return drivers;
  return {...drivers,
   async mapPorts(mappings,ctx){
    if(ctx.receipt_id!==options.operation.id+':input_mapping')return drivers.mapPorts(mappings,ctx);
    await observeMainInput(options,ctx);
    return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false};
   },
   finish:(_mode,ctx)=>drivers.finish('close',ctx),
   async finishGraph(mode,ctx){return {...await drivers.finishGraph(mode,ctx),settings_applied:false};},
  };
 }};
}

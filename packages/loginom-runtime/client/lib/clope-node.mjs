import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {clopeParametersSchema} from './node-api.mjs';
import {validateClopeFields,validateClopeParameters} from './clope-parameters.mjs';
import {clopeRoleObservation,configureClope,preflightClopeSettings} from './clope-procedure.mjs';
import {clopeConfigurationReadback} from './clope-readback.mjs';
import {clopeOutputColumns,readClopeOutputs} from './clope-output.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';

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
  async beforeInput(options,ctx,{channel}){
   await observeMainInput(options,ctx);
   if(options.operation.nodeApply.request.target.kind==='existing')await preflightClopeSettings(channel);
  },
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
  if(options.operation.parameters.mode!=='apply')return drivers;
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

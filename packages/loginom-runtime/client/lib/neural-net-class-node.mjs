import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {neuralNetClassParametersSchema,resolveNeuralNetClassRoles,validateNeuralNetClassParameters} from './neural-net-class-parameters.mjs';
import {configureNeuralNetClass} from './neural-net-class-procedure.mjs';
import {neuralNetClassConfigurationReadback,verifyNeuralNetClassPredictions} from './neural-net-class-readback.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';
import {verifyApplyActivationMode} from './node-activation-mode.mjs';

export function createNeuralNetClassNodeSupport(config){
 const support=createTabularTransformNodeSupport(config,{
  type:'datamining.neural_net_class',modes:['manual','apply'],revision:'neural-net-class-v2',
  refreshGraphBodyAfterPortCommit:true,
  parameterSchema:neuralNetClassParametersSchema,validate:validateNeuralNetClassParameters,
  validateInput:(p,resolved,native)=>resolveNeuralNetClassRoles(p.neural_net,resolved.fields??native.target_fields),
  configurationObservation:{condition:'owned NeuralnetClass input field roles',readLogRegression:true,
   ready:s=>s.wizard?.stage==='input_mapping'&&s.node_logregression?.verified===true},
  configure:configureNeuralNetClass,
  readback:neuralNetClassConfigurationReadback,
  async configureAllOutputs(channel,configuration,p){
   return {verified:true,cleanup_complete:true,effect_possible:false,deferred_schema:true,
    fields:configuration.fields,parameters:p.neural_net};
  },
  async beforeGraphExecute(options,ctx,configuration,channel){
   if(options.operation.parameters.mode==='apply'){
    return {activation_mode:await verifyApplyActivationMode(channel,ctx.node,ctx.workflow_ref)};
   }
   const request={document_id:ctx.document_id,workflow_ref:ctx.workflow_ref};
   const observe=async()=>{
    const graph=await options.operation.nodeTargetAdapter.observe(request,ctx.deadline);
    const links=graph.links.filter(link=>link.target===ctx.node.node_id);
    const link=links[0],source=graph.nodes.find(node=>node.ref.node_id===link?.source)?.ref;
    if(graph.complete!==true||links.length!==1||link.input!==0||!source||source.node_id===ctx.node.node_id){
     throw Error('NeuralnetClass: training requires one verified current input source');
    }
    return [{node:source,output:link.output,input:link.input}];
   };
   const source=await observe();
   const training=await trainConfiguredNode(channel,ctx.node);
   if(JSON.stringify(await observe())!==JSON.stringify(source))throw Error('NeuralnetClass: source changed during training');
   return {training:{...training,source}};
  },
  async readOutputs(channel,read,ctx,configuration){
   const ports=[];
   for(const port of read.ports){
    const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
    ports.push(verifyNeuralNetClassPredictions(output,configuration.parameters,configuration.fields));
   }
   return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(port=>port.sample_complete)?'complete':'partial',
    execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
  },
 });
 // The node wizard owns these settings; no separate output wizard is needed.
 // Settle its Done or Close in output_mapping before the shared graph run.
 support.nodeApplyHandlers.get('datamining.neural_net_class').output_wizard='embedded';
 return {...support,nodeApplyDriverFactory:options=>{
  const drivers=support.nodeApplyDriverFactory(options);
  const request=options.operation.parameters,applying=request.mode==='apply';
  return {...drivers,
   async mapPorts(mappings,ctx){
    if(ctx.receipt_id===options.operation.id+':input_mapping'){
     if(applying)return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false};
     return drivers.mapPorts(mappings,ctx);
    }
    if(request.finish==='close')return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false};
    const output=await drivers.mapPorts(mappings,ctx);
    const wizard_finish=await drivers.finish(applying?'close':'done',ctx);
    return {...output,effect_possible:true,wizard_finish};
   },
   async finish(mode,ctx){
    if(mode==='close')return drivers.finish(mode,ctx);
    const result=await drivers.finishGraph(mode,ctx);
    return applying?{...result,settings_applied:false}:result;
   },
  };
 }};
}

import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {neuralNetClassParametersSchema,resolveNeuralNetClassRoles,validateNeuralNetClassParameters} from './neural-net-class-parameters.mjs';
import {configureNeuralNetClass} from './neural-net-class-procedure.mjs';
import {neuralNetClassConfigurationReadback,verifyNeuralNetClassPredictions} from './neural-net-class-readback.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';

export function createNeuralNetClassNodeSupport(config){
 return createTabularTransformNodeSupport(config,{
  type:'datamining.neural_net_class',modes:['manual','apply'],revision:'neural-net-class-v1',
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
   const request={document_id:ctx.document_id,workflow_ref:ctx.workflow_ref};
   const observe=async()=>{
    const graph=await options.operation.nodeTargetAdapter.observe(request,ctx.deadline);
    const links=graph.links.filter(link=>link.target===ctx.node.node_id);
    const link=links[0],source=graph.nodes.find(node=>node.ref.node_id===link?.source)?.ref;
    if(graph.complete!==true||links.length!==1||link.input!==0||!source){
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
}

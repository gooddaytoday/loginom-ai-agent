import {validateNodeReference} from './node-contracts.mjs';

const type='control.reference_node';
const identity=description=>({type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$',description});

export const referenceNodeParametersSchema={
 type:'object',additionalProperties:false,
 description:'Create or select a source by its full node reference. For a fresh execution of the same saved Reference Node, use the existing target, parameters:{}, and finish:execute.',
 properties:{source_node:{
  type:'object',additionalProperties:false,required:['document_id','workflow_id','node_id'],
  description:'Full observed identity of an existing Calculator with one table output in the same root workflow. Distinguish duplicate captions by their node IDs.',
  properties:{document_id:identity('Observed document ID.'),workflow_id:identity('Observed workflow ID.'),node_id:identity('Observed Calculator node ID.')},
 }},
};

export function unchangedReferenceExecution(request){
 return request.target?.type===type&&request.target.kind==='existing'&&request.mode==='local_table'
  &&request.finish==='execute'&&request.parameters&&Object.keys(request.parameters).length===0;
}

export function validateReferenceNodeParameters(parameters,_mode,request){
 if(!parameters||typeof parameters!=='object'||Array.isArray(parameters)||Object.keys(parameters).some(k=>k!=='source_node'))
  throw Error('Reference Node parameters accept only source_node');
 if(request.inputs.length||request.variable_inputs?.length||request.mappings.length)
  throw Error('Reference Node has no inputs and its output is inherited. Leave inputs, variable_inputs and mappings empty');
 if(request.read.ports.some(p=>p!==0)||request.read.variable_ports?.length)
  throw Error('Reference Node supports only table output port 0');
 if(unchangedReferenceExecution(request)){
  if(request.target.label!==undefined||request.target.position!==undefined)
   throw Error('Execute the saved Reference Node using its existing ref alone');
  return;
 }
 if(!parameters.source_node||typeof parameters.source_node!=='object'||Array.isArray(parameters.source_node))
  throw Error('Reference Node requires an observed source_node reference');
 validateNodeReference(parameters.source_node);
 if(parameters.source_node.document_id!==request.document_id||parameters.source_node.workflow_id!==request.workflow_ref.workflow_id)
  throw Error('Reference Node source must belong to the same workflow and document');
 if(parameters.source_node.node_id===request.target.ref?.node_id)
  throw Error('Reference Node cannot reference itself');
 if(request.finish==='close')throw Error('Use Done to commit the Reference Node or Execute to commit and run it');
}

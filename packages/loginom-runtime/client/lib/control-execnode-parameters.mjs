import {validateNodeReference} from './node-contracts.mjs';

const identity={type:'string',minLength:1,maxLength:128};
export const execNodeParametersSchema={
 type:'object',additionalProperties:false,
 description:'New: base_ref, inputs:[], finish:done. Existing: parameters:{}, link input 0 if needed, finish:execute, read output 0.',
 properties:{
  base_ref:{type:'object',additionalProperties:false,required:['document_id','workflow_id','node_id'],
   description:'Scoped ref of the selected Calculator in this workflow.',
   properties:{document_id:identity,workflow_id:identity,node_id:identity}},
  save_own_configuration:{const:false},
 },
};

const need=(ok,message)=>{if(!ok)throw Error('ExecNode: '+message);};
export function validateExecNodeParameters(p,mode,request){
 need(mode==='tabular'&&p&&typeof p==='object'&&!Array.isArray(p)
  &&Object.keys(p).every(k=>Object.hasOwn(execNodeParametersSchema.properties,k)),'expected tabular parameters');
 need(!request.mappings.length&&!request.variable_inputs?.length&&!request.read.variable_ports?.length
  &&!request.bindings?.length,'only the inherited table ports are supported');
 if(request.target.kind==='new'){
  need(p.base_ref&&(p.save_own_configuration===undefined||p.save_own_configuration===false),
   'a local Calculator base_ref and save_own_configuration:false are required for initial setup');
  validateNodeReference(p.base_ref);
  need(p.base_ref.document_id===request.document_id&&p.base_ref.workflow_id===request.workflow_ref.workflow_id,
   'base_ref belongs to a different document or workflow');
  need(request.finish==='done'&&request.inputs.length===0,'initial setup requires inputs:[] and finish:done');
  return;
 }
 need(Object.keys(p).length===0&&request.finish==='execute','existing node expects parameters:{} and finish:execute');
 need(request.inputs.length<=1&&request.inputs.every(i=>i.input===0)
  &&request.read.ports.every(port=>port===0),'only table input and output 0 are supported');
}

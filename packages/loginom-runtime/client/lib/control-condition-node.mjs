import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {conditionParametersSchema,validateConditionParameters} from './control-condition-parameters.mjs';
import {conditionConfigurationReadback} from './control-condition-readback.mjs';
import {alignReadSchema} from './node-read-contract.mjs';
const need=(ok,message)=>{if(!ok)throw Error(message);};
const verified=value=>({verified:true,effect_possible:false,cleanup_complete:true,...value});
const nonEmpty=v=>typeof v==='string'&&v.length>0;
// Every branch passes the table unchanged; the native output schema is the
// evidence. An inactive branch port refuses the stock read as not active.
// Exactly one branch runs per execution: require one proven active port and one
// proven blocked (partial_warning, FStatus=2) port, never infer blocking from an unknown icon.
export function verifiedConditionBranches(nodeOutputs,node){
 if(nodeOutputs?.verified!==true||nodeOutputs.surface!=='graph')return null;
 if(node&&nodeOutputs.node_context!==undefined){
  const ctx=nodeOutputs.node_context;
  if(ctx?.verified!==true||!['document_id','workflow_id','node_id'].every(k=>nonEmpty(node[k])&&ctx[k]===node[k]))return null;
 }
 const ports=nodeOutputs.ports;
 if(!Array.isArray(ports)||ports.length!==2)return null;
 const branches=[];
 for(let i=0;i<2;i++){
  const p=ports[i];
  if(!p||p.kind==='tree'||p.index!==i||!nonEmpty(p.port_guid)||!nonEmpty(p.label))return null;
  const isActive=p.active===true&&p.table_state==='active'&&p.native_status===1;
  const isBlocked=p.active===false&&p.table_state==='partial_warning'&&p.native_status===2;
  if(!isActive&&!isBlocked)return null;
  branches.push({port:i,port_guid:p.port_guid,label:p.label,executed:isActive});
 }
 if(branches[0].port_guid===branches[1].port_guid)return null;
 if((ports[0].native_index!==undefined||ports[1].native_index!==undefined)
  &&(!Number.isSafeInteger(ports[0].native_index)||!Number.isSafeInteger(ports[1].native_index)
   ||ports[0].native_index<0||ports[0].native_index>=ports[1].native_index))return null;
 if(branches.filter(b=>b.executed).length!==1)return null;
 return branches;
}
export async function readConditionOutputs(channel,read,ctx){
 const observed=await channel.observe({condition:'Condition branch ports after execution: one active and one blocked',readOutputs:true,
  ready:s=>verifiedConditionBranches(s.node_outputs,ctx.node)!==null,
  confirmIdentity:s=>verifiedConditionBranches(s.node_outputs,ctx.node)});
 const branchDetails=verifiedConditionBranches(observed.node_outputs,ctx.node);
 need(branchDetails,'Condition must expose exactly two branch table outputs with one active and one proven blocked branch');
 const branch_activity=branchDetails.map(({port,label,executed})=>({port,label,executed}));
 const ports=[];
 for(const port of read.ports){
  const branch=branchDetails.find(b=>b.port===port);
  need(branch?.executed===true,'Condition output '+port+' did not execute: its branch was not selected (blocked). branch_activity shows which branch ran; read only that port.');
  const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
  need(output?.port===port&&output.port_guid===branch.port_guid,'Condition output port_guid differs from observed branch identity');
  need(output.execution_id===ctx.execution.execution_id,'Condition output execution_id differs from verified execution');
  output.schema=alignReadSchema(output.schema,null);
  ports.push(output);
 }
 need(new Set(ports.map(p=>p.port_guid)).size===ports.length,'Condition outputs share an unexpected identity');
 return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(p=>p.sample_complete)?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports,branch_activity};
}
export function createConditionNodeSupport(config){
 return createTabularTransformNodeSupport(config,{
  type:'control.condition',modes:['ports','variable_branch'],revision:'control-condition-v1',parameterSchema:conditionParametersSchema,
  validate:validateConditionParameters,readback:conditionConfigurationReadback,
  configurationObservation:{condition:'owned Condition ports page',ready:s=>s.wizard?.stage==='condition_ports'},
  configureInputs:async()=>verified({not_applicable:true,mappings:[]}),
  configureAllOutputs:async(_channel,configuration)=>verified({not_applicable:true,node_context:configuration.node_context}),
  configure:(channel,parameters,{request})=>channel.configureCondition({mode:request.mode,parameters}),
  readOutputs:readConditionOutputs,
 });
}

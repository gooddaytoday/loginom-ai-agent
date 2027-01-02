import {makeScopedExecNodeSetupCode} from './studio-ops/submodel-access.mjs';
import {makeExecNodeReadCode,sameExecNodeRef} from './control-execnode-context.mjs';

export function makeExecNodeConfigureCode(binding,options){
 const reader=makeExecNodeReadCode(binding,options);
 const setup=makeScopedExecNodeSetupCode(binding,options);
 return `async page=>{
  const r=await (${setup})(page);
  if(r.status!=='SUCCEEDED')return {...r,verified:false,error:r.error?.message??'ExecNode setup refused'};
  try{
   const proof=await (${reader})(page);
   if(!(${sameExecNodeRef.toString()})(proof.base_ref,r.output.base_ref)||
     proof.vendor_id!==r.output.vendor_id?.replace(/^\\{(.*)\\}$/,'$1').toLowerCase())
    throw Error('ExecNode: committed base or vendor differs from the native wizard receipt');
   return {status:'SUCCEEDED',verified:true,effect_possible:true,cleanup_complete:true,node_context:proof.node_context,
    configuration:proof,settings_applied:true,execution_started:false,validation:'accepted_by_loginom_next'};
  }catch(e){return {status:'AMBIGUOUS',verified:false,effect_possible:true,cleanup_complete:r.cleanup_complete,error:String(e.message).slice(0,240)};}
 }`;
}

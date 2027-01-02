import {sameExecNodeRef} from './control-execnode-context.mjs';

export function execNodeConfigurationReadback({node,phases,operation_id}){
 const need=(ok,message)=>{if(!ok)throw Error('ExecNode readback: '+message);};
 const receipt=phase=>{
  const all=phases.filter(p=>p.phase===phase);
  const p=all[0];
  need(all.length===1&&p.status==='verified'&&p.receipt_id===operation_id+':'+phase
   &&p.value?.verified===true&&p.value.cleanup_complete===true,'verified '+phase+' required');
  return p;
 };
 const configure=receipt('configure'),mapping=receipt('output_mapping'),finish=receipt('finish');
 const {configuration:c}=configure.value;
 need(sameExecNodeRef(c?.node,node)&&sameExecNodeRef(c.node_context,node)&&c.node_context.surface==='graph'
  &&sameExecNodeRef(c.base_ref,{...node,node_id:c.base_ref?.node_id})&&c.base_ref.node_id!==node.node_id
  &&c.vendor_id&&c.save_own_configuration===false&&c.input?.port===0&&c.input.port_guid&&c.output?.port===0&&c.output.port_guid,
  'owned base, vendor and table ports required');
 need(configure.value.validation==='accepted_by_loginom_next'&&finish.value.mode==='done'&&finish.value.settings_applied===true
  &&finish.value.execution_started===false,'verified native Next and Done required');
 return {kind:'control_exec_node',mode:'tabular',node,base_ref:c.base_ref,vendor_id:c.vendor_id,save_own_configuration:false,
  input:c.input,output:c.output,receipt_ids:[configure.receipt_id,mapping.receipt_id,finish.receipt_id],
  scope:'observed_after_verified_finish',values_are:'observed_ui_values',package_persistence_verified:false};
}

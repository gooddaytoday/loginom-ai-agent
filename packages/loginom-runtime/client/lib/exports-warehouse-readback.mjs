import {normalizeWarehouseGuid} from './imports-warehouse-parameters.mjs';

const pick=(value,keys)=>Object.fromEntries(keys.map(key=>[key,value[key]]));
const refKeys=['document_id','workflow_id','node_id'];

export function publicWarehouseExportReadback(value){
 return {...pick(value,['kind','scope','values_are','mode','object_id','receipt_ids','package_persistence_verified']),
  node:pick(value.node,refKeys),
  connection:pick(value.connection,['provider','connection_id','reference_node_id']),
  source:{node:pick(value.source.node,refKeys),output:value.source.output},
  links:value.links.map(link=>pick(link,['source_column','target_field']))};
}

export function warehouseExportReadback({node,phases,operation_id}){
 const accepted=name=>{
  const matches=phases.filter(phase=>phase.phase===name&&phase.receipt_id===operation_id+':'+name
   &&phase.status==='verified'&&phase.value?.verified===true&&phase.value.cleanup_complete===true);
  if(matches.length!==1)throw Error('Warehouse export: verified '+name+' receipt required');
  return matches[0];
 };
 const input=accepted('input_mapping'),configured=accepted('configure'),finish=accepted('finish');
 const {connection,source}=input.value,{object_id,links,node_context}=configured.value.configuration??{};
 const done=finish.value;
 if(!refKeys.every(key=>node_context?.[key]===node[key]&&done.node_context?.[key]===node[key])
  ||done.settings_applied!==true||!['done','execute'].includes(done.mode)
  ||done.execution_started!==(done.mode==='execute')||done.mode==='execute'&&!done.execution_id
  ||connection?.provider!=='warehouse'||!normalizeWarehouseGuid(connection.connection_id)
  ||!connection.reference_node_id||source?.node?.document_id!==node.document_id||source.node.workflow_id!==node.workflow_id
  ||!source.node.node_id||!Number.isInteger(source.output)||source.output<0||!object_id||!links?.length)
  throw Error('Warehouse export: owned links, connection and finish required');
 return publicWarehouseExportReadback({kind:'warehouse_export',scope:'observed_before_verified_finish',
  values_are:'observed_ui_values',mode:'dimension',node,connection,source,object_id,links,
  receipt_ids:[input,configured,finish].map(phase=>phase.receipt_id),package_persistence_verified:false});
}

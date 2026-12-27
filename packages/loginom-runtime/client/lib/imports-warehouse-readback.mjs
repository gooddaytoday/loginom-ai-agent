const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>value[key]!==undefined).map(key=>[key,value[key]]));

export function publicWarehouseReadback(value){
 return {...pick(value,['kind','scope','node','values_are','mode','object_id','receipt_ids','package_persistence_verified']),
  connection:pick(value.connection,['provider','connection_id','label','reference_node_id']),
  fields:value.fields.map(field=>pick(field,['field','path','aggregations'])),
  output_mapping:{port:0,fields:value.output_mapping.fields.map(field=>pick(field,['source_field','aggregation','name','label']))}};
}

export function warehouseImportReadback({node,phases,operation_id}){
 const accepted=name=>{
  const matches=phases.filter(phase=>phase.phase===name&&phase.receipt_id===operation_id+':'+name
   &&phase.status==='verified'&&phase.value?.verified&&phase.value.cleanup_complete);
  if(matches.length!==1)throw Error('Warehouse import: verified '+name+' receipt required');
  return matches[0];
 };
 const configured=accepted('configure'), saved=accepted('node_finish'), finished=accepted('finish');
 const value=configured.value.configuration;
 if(!['node_id','workflow_id','document_id'].every(key=>value?.node_context?.[key]===node[key])
  ||saved.value.settings_applied!==true||saved.value.mode!=='done'||value.connection?.provider!=='warehouse'
  ||!value.connection.connection_id||!value.connection.reference_node_id||!value.fields.length||!value.output_mapping.fields.length)
  throw Error('Warehouse import: owned settings and committed output required');
 return publicWarehouseReadback({...value,kind:'warehouse_import',scope:'observed_before_verified_finish',node,
  values_are:'observed_ui_values',receipt_ids:[configured,saved,finished].map(phase=>phase.receipt_id),package_persistence_verified:false});
}

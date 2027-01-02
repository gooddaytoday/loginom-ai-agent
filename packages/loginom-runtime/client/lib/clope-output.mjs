export function clopeOutputColumns(configuration){
 const transaction=configuration.fields.find(field=>field.usage_type===configuration.roles.transaction);
 if(!transaction)throw Error('CLOPE output requires the verified transaction role');
 // Native DisplayName on engine-generated columns (N/W/S) or pass-through Transaction
 // can be empty or localized in IBGDataSource.get_DisplayName(); validate exact native
 // column order, technical names, types and Cluster label while preserving observed labels.
 const cluster={name:'Cluster',label:'Номер кластера',type:'integer'};
 return [
  [cluster,{name:transaction.name,type:transaction.type}],
  [cluster,...['N','W','S'].map(name=>({name,type:'integer'}))],
 ];
}

export async function readClopeOutputs(channel,read,ctx,mapped){
 const ports=[];
 for(const port of read.ports){
  const schema=mapped.ports.find(candidate=>candidate.port===port)?.schema;
  if(!schema)throw Error('CLOPE output port is outside the configured slice');
  const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
  if(output.port!==port||output.fresh!==true||output.execution_id!==ctx.execution.execution_id
   ||!output.port_guid||ports.some(candidate=>candidate.port_guid===output.port_guid))
   throw Error('CLOPE requires distinct native ports from the same execution');
  if(output.schema.length!==schema.length||schema.some((field,index)=>Object.keys(field).some(key=>output.schema[index]?.[key]!==field[key])))
   throw Error('CLOPE output schema differs from the native field order, types or Cluster label on port '+port
    +': observed='+JSON.stringify(output.schema.map(f=>({name:f.name,label:f.label,type:f.type}))));
  ports.push(output);
 }
 return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(port=>port.sample_complete)?'complete':'partial',
  execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
}

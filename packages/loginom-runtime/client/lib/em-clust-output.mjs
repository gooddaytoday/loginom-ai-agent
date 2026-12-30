const cluster = {name:'Cluster',label:'Номер кластера',type:'integer'};
const probability = {name:'Probability',label:'Вероятность принадлежности',type:'real'};

export async function readEmClustOutputs(channel,read,ctx,configuration) {
 const ports = [];
 for(const port of read.ports) {
  const {output} = await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,
   requireExactNumbers:read.require_exact_numbers});
  if(output?.port!==port || output.fresh!==true || output.execution_id!==ctx.execution.execution_id) {
   throw Error('EM clustering requires both tables from the current execution');
  }
  const expected = port===0
   ? [cluster,probability,...configuration.fields]
   : [cluster,...configuration.fields.filter(field=>field.usage_type===3).map(field=>({...field,type:'real'}))];
  if(output.schema.length!==expected.length || output.schema.some((field,index)=>
   ['name','label','type'].some(key=>field[key]!==expected[index][key]))) {
   throw Error('EM clustering output schema differs from the configured columns');
  }
  if(port===0 && output.sample.some(row=>{
   const cell = row[1];
   return cell?.type!=='real' || cell.is_null!==false || !Number.isFinite(cell.value) || cell.value<0 || cell.value>1;
  })) throw Error('EM clustering requires a finite probability in [0,1] for every sampled assignment');
  ports.push(output);
 }
 if(new Set(ports.map(port=>port.port_guid)).size!==ports.length) {
  throw Error('EM clustering outputs must have distinct native port identities');
 }
 return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(port=>port.sample_complete)?'complete':'partial',
  execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
}

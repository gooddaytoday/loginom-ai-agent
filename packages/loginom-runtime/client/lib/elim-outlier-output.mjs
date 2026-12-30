// A saved node keeps its own column order, which may differ from the order its input shows after the source has run again.
export function alignElimOutlierOutput(columns,expected){
 const fields=new Map(expected.map(f=>[f.name,f]));
 if(columns.length!==expected.length||new Set(columns.map(c=>c.name)).size!==columns.length
  ||columns.some(c=>['label','type'].some(k=>c[k]!==fields.get(c.name)?.[k])))throw Error('Outlier: output schema differs from current input');
 return columns.map(c=>({...c,data_kind:fields.get(c.name).data_kind}));
}
export async function readElimOutlierOutputs(channel,read,ctx,mapped){
 const ports=[];
 for(const port of read.ports){
  const {output}=await channel.readOutputPort({port,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
  const schema=mapped.ports.find(p=>p.port===port)?.schema;if(!schema)throw Error('Outlier: configured port schema missing');
  output.schema=alignElimOutlierOutput(output.schema,schema);ports.push(output);
 }
 if(new Set(ports.map(p=>p.port_guid)).size!==ports.length)throw Error('Outlier: distinct native ports required');
 return {verified:true,cleanup_complete:true,effect_possible:true,status:ports.every(p=>p.sample_complete)?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports};
}

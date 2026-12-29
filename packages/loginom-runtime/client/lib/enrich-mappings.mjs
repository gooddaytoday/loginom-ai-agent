import {ensureJoinOutputComplete} from './join-output-sync.mjs';
import {resolveConfiguredOutputMapping,configureOutputFields,reorderOutputFields,configureOutputAutosync,configureRequestedOutputAutosync} from './port-mapping-procedure.mjs';
import {readOutputDefinitionPages} from './import-definition-pages.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {validateEnrichSchemas,enrichOutputFields} from './enrich-parameters.mjs';
import {openDerivedOutput} from './derived-output-page.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
export const effectiveEnrichInput=(mapping,native)=>{
 const resolved=resolveConfiguredOutputMapping(mapping,native.source_fields.map(f=>({...f,used:true})),native);
 return resolved.fields??native.target_fields;
};
const schema=fields=>fields.map(({name,label,type})=>({name,label,type}));
export async function configureEnrichInputs(channel,mappings,ctx,request,finishWizard,{graph,node,inputs}){
 const target=graph?.nodes.find(n=>n.ref.node_id===node?.node_id);
 need(graph?.complete&&target?.type==='transform.enrich_data','Verified enrichment graph required');
 const count=request.parameters.enrichment?request.parameters.enrichment.tables.length+1:target.inputs.length;
 need(count>=2&&count<=15,'One to 14 enrichment lookups required');
 const observations=[],ports=Array.from({length:count},(_,i)=>i),sourceOutputs=ports.map(port=>{
  const edges=graph.links.filter(e=>e.target===node.node_id&&e.input===port);
  need(edges.length===1,'Exact connected enrichment input required');
  const edge=edges[0],source=graph.nodes.find(n=>n.ref.node_id===edge.source);
  need(source?.outputs.includes(edge.output),'Enrichment source output disappeared');
  return {node:structuredClone(source.ref),output:edge.output};
 });
 // Validate every effective schema before committing any port. Keep the
 // last wizard open for its commit; the node wizard is still opened once.
 for(const port of ports){
  await channel.openInputPort(port);
  let s=await channel.observe({condition:'enrich input '+port+' schema',readMappings:true,ready:s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.verified&&s.node_mapping.node_context.input_port?.port===port});
  let mapping=mappings.find(m=>m.port===port)??{direction:'input',port};
  if(inputs){s=await inputs.settle(port,s,mapping);mapping=inputs.mapping(mapping);}
  let fields,error;try{fields=effectiveEnrichInput(mapping,s.node_mapping);}catch(e){error=e;}
  observations.push({port,native_mapping:s.node_mapping,fields,mapping});
  if(port!==ports.at(-1)||error)await closePreparedWizard(channel);
  if(error)throw error;
 }
 try{
  // A saved column without a source is neither a key nor an output field.
  if(request.parameters.enrichment)validateEnrichSchemas(request,observations.map(o=>o.fields.filter(f=>f.source!==null)));
 }catch(e){await closePreparedWizard(channel);throw e;}
 const results=[];
 for(const port of [...ports].reverse()){
  if(port!==ports.at(-1))await channel.openInputPort(port);
  const ready=s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.verified&&s.node_mapping.node_context.input_port?.port===port;
  let s=await channel.observe({condition:'enrich input '+port+' before configuration',readMappings:true,ready});
  const planned=observations[port],requested=planned.mapping,sources=s.node_mapping.source_fields.map(f=>({...f,used:true}));
  need(JSON.stringify(schema(effectiveEnrichInput(requested,s.node_mapping)))===JSON.stringify(schema(planned.fields)),'Enrich input changed after validation');
  // Order and automatic synchronization wait until the columns without a source are gone.
  const changes=[],whole=s.node_mapping.target_fields.every(f=>f.source);
  if(requested.fields){
   changes.push(await configureOutputFields(channel,requested,sources));
   s=await channel.observe({condition:'enrich input '+port+' fields edited',readMappings:true,ready});
   const resolved=resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
   if(whole)changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id)));
  }
  if(requested.autosync!==undefined&&whole)changes.push(await configureOutputAutosync(channel,requested.autosync));
  s=await channel.observe({condition:'enrich input '+port+' final mapping',readMappings:true,ready});
  const native_mapping=s.node_mapping,definition=await readOutputDefinitionPages(channel,{expectedCount:native_mapping.target_fields.length});
  need(definition.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===native_mapping.target_fields[i][k])),'Enrich input rendered definition differs');
  const finish=await finishWizard('done',true,definition);
  results.push({port,source:sourceOutputs[port],native_mapping,definition,changes,finish});
 }
 return {verified:true,cleanup_complete:true,effect_possible:true,ports:results.sort((a,b)=>a.port-b.port),source_identity_verified:true};
}
export async function configureEnrichOutput(channel,configuration,parameters,mapping={}){
 const ready=s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true;
 const sources=enrichOutputFields(configuration),requested={direction:'output',port:0,...mapping},changes=[];
 const opened=await openDerivedOutput(channel,'enrich output inventory',m=>m.source_fields.length===sources.length);let s=opened.state;changes.push(...opened.changes);
 s=await ensureJoinOutputComplete(channel,s,requested);
 resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
 if(requested.fields){
  changes.push(await configureOutputFields(channel,requested,sources));
  s=await channel.observe({condition:'enrich output fields configured',readMappings:true,ready});
  const resolved=resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
  changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id)));
 }
 await configureRequestedOutputAutosync(channel,requested,changes);
 s=await channel.observe({condition:'enrich output mapping readback',readMappings:true,ready});
 resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
 return {verified:true,cleanup_complete:true,effect_possible:changes.length>0,source_identity_verified:true,native_mapping:s.node_mapping,changes};
}

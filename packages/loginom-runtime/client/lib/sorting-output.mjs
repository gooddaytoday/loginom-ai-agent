import {openDerivedOutput} from './derived-output-page.mjs';
import {resolveConfiguredOutputMapping,configureOutputFields,reorderOutputFields,configureRequestedOutputAutosync} from './port-mapping-procedure.mjs';
export async function configureSortingOutput(channel,configuration,parameters,mapping={},_request,prior=[]){
 const ready=s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true;
 const sources=configuration.input_fields.map(f=>({...f,used:true})),requested={direction:'output',port:0,...mapping},changes=[...prior];
 const opened=await openDerivedOutput(channel,'sorting output inventory',m=>m.source_fields.length===sources.length);let s=opened.state;
 changes.push(...opened.changes);
 resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
 if(requested.fields||requested.changes){changes.push(await configureOutputFields(channel,requested,sources));
  s=await channel.observe({condition:'sorting output after edits',readMappings:true,ready});
  const resolved=resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
  changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id),s));
 }
 await configureRequestedOutputAutosync(channel,requested,changes);
 s=await channel.observe({condition:'sorting output mapping readback',readMappings:true,ready});
 return {verified:true,cleanup_complete:true,effect_possible:changes.length>0,source_identity_verified:true,native_mapping:s.node_mapping,changes};
}

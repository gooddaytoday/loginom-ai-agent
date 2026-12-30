import {validateVariablesToTableOutputFields} from './variables-vartodata-parameters.mjs';
import {ensureGroupingOutputSources} from './grouping-output-sources.mjs';
import {configureDerivedInlineMapping} from './grouping-inline-mapping.mjs';
import {resolveConfiguredOutputMapping,configureOutputFields,reorderOutputFields,configureRequestedOutputAutosync} from './port-mapping-procedure.mjs';
const need=(value,message)=>{if(!value)throw Error('Variables-to-table output: '+message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// With its own synchronisation on, Loginom lets the table follow its variables while it reads them. Once a column was excluded,
// synchronisation is off: a column whose variable is gone stays in the list without a source, and for an excluded one the whole
// page then counts as unproved. The source has run by now and lists every variable it gives, so such a variable is gone and not
// merely unread.
const unbound=f=>!f.source&&!f.exclusion_source;
const listed=m=>m?.verified===true||m?.reason==='mapping_excluded_source_absent'&&m.source_fields?.length>0;
function verifyVariablesFetch(before,after){
 const kept=({record_id,source,exclusion_source,index,group_index,...f})=>{if(f.excluded)delete f.field_id;return f;};
 const has=(fields,f)=>fields.some(g=>g.name===f.name),old=before.target_fields,now=after.target_fields;
 const dropped=old.filter(f=>!has(now,f)),added=now.filter(f=>!has(old,f));
 need(!before.source_fields.length&&after.source_fields.length>0&&after.inventory_complete===true&&same(before.node_context,after.node_context)
  &&before.autosync===after.autosync&&(before.autosync===true||!dropped.length&&!added.length)
  &&dropped.every(f=>!has(after.source_fields,f))&&added.every(f=>f.source&&!f.excluded)
  &&same(old.filter(f=>has(now,f)).map(kept),now.filter(f=>has(old,f)).map(kept)),'reading the variables changed the output definition');
}
export async function configureVariablesToTableOutput(channel,configuration,parameters,mapping={}){
 const node=configuration.node_context;
 const owned=s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.inventory_complete===true
  &&s.node_mapping.node_context?.verified===true&&s.node_mapping.node_context.output_port?.port===0
  &&['document_id','workflow_id','node_id'].every(k=>s.node_mapping.node_context[k]===node[k]);
 const ready=s=>owned(s)&&s.node_mapping.verified===true&&s.node_mapping.source_identity_verified===true;
 const complete=s=>ready(s)||owned(s)&&s.node_mapping.verified!==true&&listed(s.node_mapping);
 // After the upstream set changed, Loginom may first show this output with its
 // sources not yet retrieved (empty source list, unbound targets). The native
 // "Get source columns" retrieves them without executing the node.
 const stale=s=>owned(s)&&s.node_mapping.verified===true
  &&s.node_mapping.mapping_wizard==='DerivedDataSourceOutputSocketWizard'&&s.node_mapping.source_fields?.length===0;
 let state=await channel.observe({condition:'owned variables-to-table derived output',readMappings:true,ready:s=>complete(s)||stale(s)});
 const opened=state.node_mapping.target_fields.map(f=>f.name);
 if(!complete(state)){
  state=await ensureGroupingOutputSources(channel,state,{verify:verifyVariablesFetch,page:s=>listed(s.node_mapping)});
  state=await channel.observe({condition:'owned variables-to-table derived output after source retrieval',readMappings:true,ready:complete});
 }
 // As in the other tables made from a changing source: a column without its variable goes, a new variable gets its column.
 const page=state.node_mapping;
 validateVariablesToTableOutputFields(page.source_fields,configuration.mode);
 const behind=page.target_fields.some(f=>f.excluded&&unbound(f))
  ||page.autosync===false&&(page.target_fields.some(unbound)||page.source_fields.length>page.target_fields.length);
 if(configuration.mode==='columns'&&behind){
  await configureDerivedInlineMapping(channel,configuration,(_,m)=>m.target_fields.filter(unbound),undefined,
   {sourceOf:f=>f.source??f.exclusion_source,mappingWizard:page.mapping_wizard,nextStage:null,goneExclusions:true});
  state=await channel.observe({condition:'variables-to-table output that follows its source',readMappings:true,ready});
 }
 const baseline=state.node_mapping,columns=baseline.target_fields.map(f=>f.name);
 const followed={added:columns.filter(name=>!opened.includes(name)),removed:opened.filter(name=>!columns.includes(name))};
 const follows=configuration.mode==='columns'&&followed.added.length+followed.removed.length>0;
 validateVariablesToTableOutputFields(baseline.source_fields,configuration.mode);
 need(baseline.target_fields.length===baseline.source_fields.length,'complete derived output required');
 const linked=new Set();
 for(const f of baseline.target_fields){
  const source=f.source??f.exclusion_source;
  need(source&&!linked.has(source.record_id)&&baseline.source_fields.filter(s=>JSON.stringify(s)===JSON.stringify(source)).length===1&&f.type===source.type,'complete unique native source links required');
  linked.add(source.record_id);
 }
 const sources=baseline.source_fields.map(f=>({...f,used:true})),requested={direction:'output',port:0,...mapping},changes=[];
 resolveConfiguredOutputMapping(requested,sources,baseline);
 if(requested.fields||requested.changes){
  changes.push(await configureOutputFields(channel,requested,sources));
  state=await channel.observe({condition:'variables-to-table output metadata readback',readMappings:true,ready});
  const resolved=resolveConfiguredOutputMapping(requested,sources,state.node_mapping);
  if(resolved.fields)changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id)));
 }
 await configureRequestedOutputAutosync(channel,requested,changes);
 state=await channel.observe({condition:'variables-to-table complete output readback',readMappings:true,ready});
 need(JSON.stringify(state.node_mapping.source_fields)===JSON.stringify(baseline.source_fields),'derived sources changed');
 return {verified:true,cleanup_complete:true,effect_possible:changes.length>0||follows,source_identity_verified:true,native_mapping:state.node_mapping,changes,
  ...(follows?{followed_source:followed}:{})};
}

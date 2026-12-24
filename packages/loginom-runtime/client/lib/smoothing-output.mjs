import {configureSortingOutput} from './sorting-output.mjs';
import {ensureGroupingOutputSources,verifyGroupingSourceFetch} from './grouping-output-sources.mjs';
import {configureDerivedInlineMapping} from './grouping-inline-mapping.mjs';
const need=(v,m)=>{if(!v)throw Error('Smoothing output: '+m);};
export function smoothingOutputOrigins(configuration,sources){
 const input=configuration.input_fields,active=configuration.fields.filter(f=>f.used),names=new Set();
 need(sources.length===input.length+active.length,'complete source count required');
 return sources.map(source=>{
  need(!names.has(source.name),'duplicate source');names.add(source.name);
  const original=input.find(f=>f.name===source.name),smoothed=active.find(f=>f.name+'_S'===source.name);
  need(!!original!==!!smoothed&&source.type===(original?.type??'real'),'exact typed source origin required: '+source.name);
  return {...source,source_field:(original??smoothed).name,smoothed:!!smoothed};
 });
}
// After a run in this session the page inside the wizard keeps listing the columns of that run. The settings are already in
// the draft, and the port of the saved node lists the columns they give.
export const smoothingColumnsOfLastRun=(c,native)=>{
 const names=native.source_fields.map(s=>s.name),own=new Set([...c.input_fields.map(f=>f.name),...c.fields.map(f=>f.name+'_S')]);
 return names.length>0&&names.every(name=>own.has(name))&&c.input_fields.every(f=>names.includes(f.name))
  &&c.fields.some(f=>f.used!==names.includes(f.name+'_S'))&&native.target_fields.every(f=>f.source??f.exclusion_source);
};
// Reading the sources of the saved node: autosync adds the output of a newly smoothed field and drops that of a removed one.
// Without autosync every output stays, and one that lost its column stays without a source.
export function verifySmoothingSourceFetch(c,before,after){
 const names=m=>m.target_fields.map(f=>f.name),column=used=>new Set(c.fields.filter(f=>f.used===used).map(f=>f.name+'_S'));
 const added=names(after).filter(n=>!names(before).includes(n)),dropped=names(before).filter(n=>!names(after).includes(n));
 need(before.autosync===true?added.every(n=>column(true).has(n))&&dropped.every(n=>column(false).has(n)):!added.length&&!dropped.length,'reading the sources changed a foreign output');
 const bound=f=>before.autosync===true||f.source||f.exclusion_source;
 const stay=after.target_fields.filter(f=>!added.includes(f.name)&&bound(f)).map(f=>f.name);
 const pick=m=>({...m,target_fields:m.target_fields.filter(f=>stay.includes(f.name)).map(({index,group_index,...f})=>f)});
 return verifyGroupingSourceFetch(pick(before),pick(after));
}
export async function configureSmoothingOutput(channel,c,p,mapping={},request){
 let s=await channel.observe({condition:'smoothing output inventory',readMappings:true,ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true});
 s=await ensureGroupingOutputSources(channel,s,{verify:(before,after)=>verifySmoothingSourceFetch(c,before,after)});
 // The column of a new field can be listed a moment after the page opens.
 const wanted=c.input_fields.length+c.fields.filter(f=>f.used).length;
 if(s.node_mapping.source_fields.length!==wanted)s=await channel.observe({condition:'smoothing output columns of the saved rules',readMappings:true,
  ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true&&s.node_mapping.source_fields.length===wanted}).catch(()=>s);
 need(s.node_mapping.source_identity_verified===true,'verified native source identity required');
 const origins=smoothingOutputOrigins(c,s.node_mapping.source_fields),native=s.node_mapping;
 // A renamed output turns autosync off: the output of a removed field goes away here and a new column gets its own.
 if(native.autosync===false&&(native.target_fields.some(lost)||native.source_fields.length>native.target_fields.length))
  await configureDerivedInlineMapping(channel,c,(_,m)=>m.target_fields.filter(lost),undefined,{mappingWizard:native.mapping_wizard,nextStage:null});
 return configureSortingOutput(channel,{input_fields:origins},p,mapping,request);
}
const lost=f=>!f.source&&!f.exclusion_source;

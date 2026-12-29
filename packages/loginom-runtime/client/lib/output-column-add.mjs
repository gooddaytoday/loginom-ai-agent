// A field that came to the source after a node was set up has no column on its mapping page, and with automatic synchronisation off
// Loginom adds none. This is what a person does then: select the field in the Links view and create its column, and nothing else.
const need=(v,m)=>{if(!v)throw Error('New column: '+m);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const semantic=({index,...rest})=>rest;
const sourceOf=f=>f.source??f.exclusion_source;
const key=f=>f?.record_id===undefined?null:String(f.record_id)+':'+String(f.field_id);
export const sourcesWithoutOutput=native=>{const used=new Set(native.target_fields.map(f=>key(sourceOf(f))));return native.source_fields.filter(s=>!used.has(key(s)));};
export const namedFields=mapping=>(mapping?.fields??mapping?.changes??[]).filter(f=>f.excluded!==true).map(f=>f.source?.name);
export function verifyColumnAddition(before,after,source){
 need(after?.verified&&after.inventory_complete&&after.source_identity_verified
  &&same(before.node_context,after.node_context)&&before.mapping_wizard===after.mapping_wizard
  &&before.autosync===after.autosync&&same(before.source_fields,after.source_fields),'owner, sources or autosync changed');
 const ids=new Set(before.target_fields.map(f=>f.record_id));
 const retained=after.target_fields.filter(f=>ids.has(f.record_id)),added=after.target_fields.filter(f=>!ids.has(f.record_id));
 need(same(retained.map(semantic),before.target_fields.map(semantic))&&added.length===1
  &&after.target_fields.length===before.target_fields.length+1,'retained output definition changed');
 const n=added[0],active=before.target_fields.filter(f=>!f.excluded).length;
 need(n.source&&same(n.source,source)&&n.name===source.name&&n.label===source.label&&n.type===source.type
  &&!n.excluded&&!n.exclusion_source&&n.inherited===false&&n.required===false
  &&n.index===active&&(n.group_index??active)===active,'new output is not the exact requested source copy');
 need(after.target_fields.every((f,i)=>f.index===i),'output order incomplete');
 return {source:structuredClone(source),target:structuredClone(n),retained_output_verified:true,autosync_preserved:true};
}
const forms=['DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','TuneDataSourceMappingWizard'];
export async function createColumns(channel,initial,missing){
 const receipts=[];
 if(!missing.length)return {state:initial,receipts};
 const baseline=initial.node_mapping,form=baseline.mapping_wizard,stage=initial.wizard.stage;
 need(forms.includes(form),'unsupported mapping page');
 need(missing.every(s=>!baseline.target_fields.some(t=>t.name.toLowerCase()===s.name.toLowerCase())),'new source name collides with retained output');
 const bound=s=>s.wizard?.stage===stage&&s.node_mapping?.verified===true
  &&same(s.node_mapping.node_context,baseline.node_context)&&s.node_mapping.mapping_wizard===form;
 const control=(s,name)=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';'+form+';'+name&&e.allowed_actions.includes('click'));need(es.length===1,'unique visible control required: '+name);return es[0];};
 const read=condition=>channel.observe({condition,readMappings:true,ready:bound});
 let s=initial;
 await channel.perform({condition:'show the links of the mapping page',initialObservation:s,ready:bound,identity:()=>baseline.node_context,
  resolve:s=>({verb:'click',ref:control(s,'rbLinks;DisplayEl').ref})});
 for(const source of missing){
  s=await read('source fields of the mapping page');
  const before=s.node_mapping;
  for(let attempt=0;attempt<24;attempt++){
   const cell=s.ui.elements.find(e=>e.date_time_cell?.role==='output_source'&&e.date_time_cell.record_id===source.record_id&&e.date_time_cell.field_key===source.name&&e.allowed_actions.includes('click'));
   if(cell){
    await channel.perform({condition:'select requested source field',initialObservation:s,ready:bound,identity:()=>source,
     resolve:()=>({verb:'click',ref:cell.ref})});break;
   }
   const es=s.ui.elements.filter(e=>e.date_time_cell?.role==='output_source'&&e.scroll&&e.allowed_actions.includes('scroll'));
   need(es.length&&attempt<23,'requested source cannot be revealed');const anchor=es[Math.floor(es.length/2)];
   const first=s.node_mapping.source_fields.find(f=>es[0].date_time_cell.record_id===f.record_id);need(first,'visible source identity missing');
   await channel.perform({condition:'reveal requested source field',initialObservation:s,ready:bound,identity:()=>source,
    resolve:()=>({verb:'scroll',ref:anchor.ref,delta_y:source.index<first.index?-350:350})});s=await read('source fields scrolled');
  }
  const selected=s=>bound(s)&&s.node_mapping.source_selection?.verified===true&&same(s.node_mapping.source_selection.record_ids,[source.record_id]);
  s=await channel.observe({condition:'exact source field selected',readMappings:true,ready:selected});
  need(same(s.node_mapping.source_fields,before.source_fields)&&same(s.node_mapping.target_fields,before.target_fields)
   &&s.node_mapping.autosync===before.autosync,'selection changed output definition');
  await channel.perform({condition:'create only the requested column',initialObservation:s,ready:selected,identity:()=>source,
   resolve:s=>({verb:'click',ref:control(s,'btnCreateMapping').ref})});
  s=await read('requested column created');
  receipts.push(verifyColumnAddition(before,s.node_mapping,source));
 }
 const complete=s.node_mapping;
 await channel.perform({condition:'show the table of the mapping page again',initialObservation:s,ready:bound,identity:()=>baseline.node_context,
  resolve:s=>({verb:'click',ref:control(s,'rbTable;DisplayEl').ref})});
 s=await read('mapping page with the new columns');need(same(s.node_mapping.target_fields,complete.target_fields),'the table shows other columns');
 return {state:s,receipts};
}

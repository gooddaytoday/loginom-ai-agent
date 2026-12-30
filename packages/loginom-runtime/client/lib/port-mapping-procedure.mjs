import {readOutputDefinitionPages,observeOutputDefinitionPage,observeOutputDefinitions} from './import-definition-pages.mjs';
import {expandOutputChanges} from './output-mapping-changes.mjs';
import {ensureMappingTableView} from './mapping-table-view.mjs';
import {validateNodeUiAction} from './workspace-ui.mjs';
import {createColumns,sourcesWithoutOutput} from './output-column-add.mjs';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nativeMappingReady=s=>s.wizard?.status==='observed'&&['output_mapping','input_mapping'].includes(s.wizard.stage)
  &&s.node_mapping?.verified===true&&s.node_mapping.inventory_complete===true&&s.node_mapping.source_identity_verified===true;
const mappingSemantics=({rendered_indices,...rest})=>rest;
const mappingControl=(s,suffix,mappingWizard)=>{
  const tids=(mappingWizard?[mappingWizard]:['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','TuneDataSourceMappingWizard','DerivedDataSourceMappingEngineOutputPortWizard']).map(form=>s.wizard.root_tid+';'+form+';'+suffix);
  const controls=s.ui.elements.filter(e=>tids.includes(e.tid)&&e.allowed_actions.includes('click'));
  if(controls.length!==1)throw Error('Unique output mapping control unavailable');
  return controls[0];
};
const schema=definition=>definition.fields.map(f=>({name:f.name,label:f.label,type:f.type,
  data_kind:f.data_kind,usage:f.usage,source:Object.fromEntries(Object.entries(f.source??{}).filter(([key])=>key!=='cell_ref'))}));

// Changes the observed port option, preserving the entire output definition.
// Native synchronization itself remains a separate, explicitly requested action.
export async function configureOutputAutosync(channel,value,{mappingWizard,stage}={}) {
  if(typeof value!=='boolean')throw new Error('Explicit output autosync boolean required');
  const {definition:before,state}=await observeOutputDefinitions(channel,{stage});
  const ready=s=>s.wizard?.status==='observed'&&(stage?s.wizard.stage===stage:['output_mapping','input_mapping'].includes(s.wizard.stage))
    &&!s.wizard.column_parameters&&s.wizard.output_columns?.auto_sync?.status==='observed'
    &&typeof s.wizard.output_columns.auto_sync.value==='boolean';
  const initial=ready(state)?state:await channel.observe({condition:'output autosync option available',ready});
  const root=initial.wizard.root_ref,option=initial.wizard.output_columns.auto_sync;
  const bound=s=>ready(s)&&s.wizard.root_ref===root&&s.wizard.output_columns.auto_sync.ref===option.ref;
  if(option.value!==value) {
    await channel.perform({condition:'change the bound output autosync option',initialObservation:initial,
      ready:s=>bound(s)&&s.wizard.output_columns.auto_sync.value===option.value,
      identity:s=>({root:s.wizard.root_ref,option:s.wizard.output_columns.auto_sync}),
      resolve:s=>{
        if(mappingControl(s,'btnAutoSyncThroughColumns',mappingWizard).ref!==option.ref)throw new Error('Unique output autosync control unavailable');
        return {verb:'click',ref:option.ref};
      }});
  }
  const after=await readOutputDefinitionPages(channel,{expectedCount:before.total_columns,stage,
    ready:s=>bound(s)&&s.wizard.output_columns.auto_sync.value===value});
  if(!same(schema(before),schema(after)))throw new Error('Output definition changed while setting autosync');
  return {verified:true,cleanup_complete:true,effect_possible:option.value!==value,
    autosync:{before:option.value,value},rendered_definition_preserved:true,source_identity_verified:false,definition:after,
    settings_applied:false,package_saved:false};
}

// Layout requests own the output definition. In their absence the native
// setting remains authoritative, including for a newly placed node.
export function requestedOutputAutosync(mapping, columnEdits=false) {
  return mapping.autosync ?? (mapping.fields?.length||mapping.changes?.length||columnEdits?false:undefined);
}

export async function configureRequestedOutputAutosync(channel,mapping,changes,columnEdits=false) {
  const autosync=requestedOutputAutosync(mapping,columnEdits);
  if(autosync!==undefined)changes.push(await configureOutputAutosync(channel,autosync));
}

// An output is out of sync when a source has no output or an output lost its source.
// Source records are recreated by a re-read of the file; outputs keep the old identity.
const sourceKey=f=>f?.record_id===undefined?null:String(f.record_id)+':'+String(f.field_id);
export function outputsOutOfSync(native) {
  const sources=native?.source_fields,targets=native?.target_fields;
  if(!Array.isArray(sources)||!Array.isArray(targets)||native.verified!==true||sources.length===0)return false;
  const sourceKeys=new Set(sources.map(sourceKey)),targetKeys=targets.map(t=>sourceKey(t.source??t.exclusion_source));
  return sources.some(s=>!targetKeys.includes(sourceKey(s)))||targetKeys.some(k=>k===null||!sourceKeys.has(k));
}

// Native synchronization adds the outputs of new source fields. It is requested
// only for an explicitly out-of-sync import with autosync off; the previous
// autosync value is restored and existing output names must survive. Previous
// outputs are matched by their source field name: a re-read recreates source
// records, so synchronization may replace an aliased output with a default one.
// Such names and labels are restored through restoreOutputs(changes).
export async function resyncOutputFields(channel,before,{restoreOutputs,previousColumns}={}) {
  const ready=s=>s.wizard?.status==='observed'&&s.wizard.stage==='output_mapping'
    &&!s.wizard.column_parameters&&s.wizard.output_columns?.auto_sync?.status==='observed'
    &&typeof s.wizard.output_columns.auto_sync.value==='boolean';
  const initial=await channel.observe({condition:'output autosync option available for resynchronization',ready});
  const root=initial.wizard.root_ref,option=initial.wizard.output_columns.auto_sync;
  if(option.value!==false)throw new Error('Output resynchronization requires autosync to be off');
  const bound=s=>ready(s)&&s.wizard.root_ref===root&&s.wizard.output_columns.auto_sync.ref===option.ref;
  const toggle=async(from,to,state)=>{
    await channel.perform({condition:'toggle the bound output autosync option '+from+' to '+to,initialObservation:state,
      ready:s=>bound(s)&&s.wizard.output_columns.auto_sync.value===from,
      identity:s=>({root:s.wizard.root_ref,option:s.wizard.output_columns.auto_sync}),
      resolve:s=>{
        if(mappingControl(s,'btnAutoSyncThroughColumns').ref!==option.ref)throw new Error('Unique output autosync control unavailable');
        return {verb:'click',ref:option.ref};
      }});
    return channel.observe({condition:'output autosync option is '+to,ready:s=>bound(s)&&s.wizard.output_columns.auto_sync.value===to});
  };
  const mapped=s=>bound(s)&&s.node_mapping?.verified===true&&s.node_mapping.inventory_complete===true&&s.node_mapping.source_identity_verified===true;
  // Previous output of each source field name, decided before any gesture. A
  // re-read leaves an output either on a stale source record (still named) or
  // without a source (execution-events.jsonl: Amount output with source null);
  // such an output is attributed by its own name or as the only unlinked pair.
  // previousColumns is the import schema before this source change: an orphan
  // named after a removed previous column is that column's output, and only
  // previous columns (never new fields) may inherit an alias.
  const names=f=>f.name+'\u0000'+f.label;
  const sourceName=t=>t.source?.name??before.source_fields.find(f=>t.source&&sourceKey(f)===sourceKey(t.source))?.name;
  const previous=new Map(),orphans=[];
  for(const t of before.target_fields) {
    const name=t.source?sourceName(t):null;
    if(!name){orphans.push(t);continue;}
    if(previous.has(name))throw new Error('Output resynchronization found several outputs of one source: '+name);
    previous.set(name,t);
  }
  const unlinked=()=>before.source_fields.map(f=>f.name).filter(n=>!previous.has(n));
  for(const t of orphans.filter(t=>unlinked().includes(t.name)))previous.set(t.name,t);
  const prior=new Set(previousColumns??[]),present=new Set(before.source_fields.map(f=>f.name));
  const aliased=orphans.filter(t=>![...previous.values()].includes(t)&&!(prior.has(t.name)&&!present.has(t.name)));
  const candidates=unlinked().filter(n=>prior.has(n));
  if(aliased.length===1&&candidates.length===1)previous.set(candidates[0],aliased[0]);
  else if(aliased.length)throw new Error('Output resynchronization cannot attribute an output that lost its source: '+aliased[0].name);
  const on=await toggle(false,true,initial);
  const synced=(await channel.observe({condition:'native output mapping after synchronization',readMappings:true,
    ready:s=>mapped(s)&&!outputsOutOfSync(s.node_mapping)})).node_mapping;
  const restore=[];
  for(const [name,old] of previous) {
    const source=synced.source_fields.find(f=>f.name===name),now=source&&synced.target_fields.find(t=>sourceKey(t.source)===sourceKey(source));
    if(!source)continue;
    if(!now||names(now)!==names(old)&&!restoreOutputs)throw new Error('Output resynchronization changed an existing output field: '+name);
    if(names(now)!==names(old))restore.push({source:{kind:'configured_field',name},name:old.name,label:old.label});
  }
  // The mapping reads above advanced the document; restore from a fresh observation.
  const current=await channel.observe({condition:'output autosync option is on before it is restored',ready:s=>bound(s)&&s.wizard.output_columns.auto_sync.value===true});
  const off=await toggle(true,false,current);
  const final=(await channel.observe({condition:'native output mapping after autosync is restored',readMappings:true,
    ready:s=>mapped(s)&&s.wizard.output_columns.auto_sync.value===false&&!outputsOutOfSync(s.node_mapping)})).node_mapping;
  if(final.target_fields.length!==synced.target_fields.length)throw new Error('Restoring autosync changed the output definition');
  let restored=final,renamed=null;
  if(restore.length) {
    renamed=await restoreOutputs(restore);
    // Field edits may switch the grid view; only the wizard root stays bound here.
    restored=(await channel.observe({condition:'native output mapping after previous output names are restored',readMappings:true,
      ready:s=>ready(s)&&s.wizard.root_ref===root&&s.wizard.output_columns.auto_sync.value===false&&s.node_mapping?.verified===true
        &&s.node_mapping.inventory_complete===true&&s.node_mapping.source_identity_verified===true&&!outputsOutOfSync(s.node_mapping)})).node_mapping;
    for(const change of restore) {
      const source=restored.source_fields.find(f=>f.name===change.source.name),now=source&&restored.target_fields.find(t=>sourceKey(t.source)===sourceKey(source));
      if(!now||now.name!==change.name||now.label!==change.label)throw new Error('Output resynchronization did not restore an existing output field: '+change.source.name);
    }
    if(restored.target_fields.length!==final.target_fields.length)throw new Error('Restoring output names changed the output definition');
  }
  return {verified:true,cleanup_complete:true,effect_possible:true,autosync:{before:false,during:true,after:off.wizard.output_columns.auto_sync.value},
    added_outputs:synced.target_fields.length-before.target_fields.length,restored_outputs:restore,...(renamed?{restore:renamed}:{}),
    native_mapping:restored,settings_applied:false,package_saved:false};
}

// A new node has no observed schema ID before its own configuration. This
// explicit self-reference is resolved only against that complete native source.
// A fields list is the full ordered layout; exclusions are explicit entries.
export function resolveConfiguredOutputMapping(mapping,configured,native) {
  const requireValue=(v,m)=>{if(!v)throw new Error(m);};
  requireValue((mapping?.port===0||Number.isInteger(mapping?.port)&&mapping.port>0&&native?.node_context?.verified===true&&(mapping.direction==='output'?native.node_context.output_port?.port===mapping.port:mapping.direction==='input'&&native.node_context.input_port?.port===mapping.port))&&(mapping.direction==='input'?native?.mapping_wizard==='TuneDataSourceMappingWizard':mapping.direction==='output'&&native?.mapping_wizard!=='TuneDataSourceMappingWizard'),'Port mapping direction differs from native wizard');
  requireValue(native?.verified===true&&native.inventory_complete===true&&native.source_identity_verified===true,
    'Complete native mapping source identity required');
  const used=configured.filter(c=>c.used),sources=native.source_fields,targets=native.target_fields;
  requireValue(Array.isArray(sources)&&Array.isArray(targets)&&sources.length===used.length
    &&new Set(sources.map(s=>s.name)).size===used.length
    &&sources.every(s=>{const c=used.find(c=>c.name===s.name);return c&&c.label===s.label&&c.type===s.type;}),
  'Configured source differs from the native mapping schema');
  // A field that came to the source later has no column. It gets one when the mapping names it; otherwise the node stays as it is.
  const bare=new Set(sourcesWithoutOutput(native).map(s=>s.name)),column=source=>({record_id:null,name:source.name,label:source.label,type:source.type,required:false,excluded:false,inherited:false,source});
  if(mapping.changes!==undefined){
    const baseline=targets.map(current=>{
      const identity=current.source??current.exclusion_source;
      const source=sources.find(s=>s.record_id===identity?.record_id&&s.field_id===identity?.field_id);
      requireValue(source,'Native output change source is missing');
      return {source:{kind:'configured_field',name:source.name},name:current.name,label:current.label,excluded:current.excluded===true};
    });
    baseline.push(...sources.filter(s=>bare.has(s.name)&&mapping.changes.some(c=>c.source?.name===s.name)).map(s=>({source:{kind:'configured_field',name:s.name},name:s.name,label:s.label,excluded:false})));
    mapping=expandOutputChanges(mapping,baseline);
  }
  if(mapping.fields===undefined)return {autosync:mapping.autosync??native.autosync,fields:null};
  requireValue(Array.isArray(mapping.fields)&&mapping.fields.length<=used.length,'Mapping must account for every configured source field once');
  const forgotten=sources.filter(s=>!bare.has(s.name)&&!mapping.fields.some(f=>f.source?.name===s.name)).map(s=>s.name);
  requireValue(!forgotten.length,'Mapping must account for every configured source field, these are missing: '+forgotten.slice(0,20).join(', '));
  const fields=mapping.fields.filter(f=>!(f.excluded===true&&bare.has(f.source?.name)));
  const seen=new Set(),names=new Set();
  const resolved=fields.map(field=>{
    requireValue(field.source?.kind==='configured_field'&&!seen.has(field.source.name),'Unique configured field references required');
    const source=sources.find(s=>s.name===field.source.name);requireValue(source,'Mapping source field does not exist');seen.add(source.name);
    const matches=targets.filter(t=>{const s=t.source??t.exclusion_source;return s?.record_id===source.record_id&&s.field_id===source.field_id;});
    requireValue(matches.length===1||bare.has(source.name),'One native output per configured source is required: '+source.name);
    const current=matches[0]??column(source),name=field.name??(field.excluded&&current.excluded!==true?source.name:current.name),label=field.label??(field.excluded&&current.excluded!==true?(native.mapping_wizard==='DerivedDataSourceOutputSocketWizard'?source.name:source.label):current.label);
    if(field.excluded===true&&(source.required!==false||current.required!==false)) {
      const required=value=>typeof value==='boolean'?String(value):'unverified';
      const error=new Error(`Required or unverified output fields cannot be excluded (source.required=${required(source.required)}, target.required=${required(current.required)})`);
      if(mapping.direction==='output'&&native.mapping_wizard==='DerivedDataSourceOutputSocketWizard'&&source.required===true)
        Object.assign(error,{code:'NODE_OUTPUT_FIELD_REQUIRED',outputSource:source.name});
      throw error;
    }
    if(field.excluded===true&&native.mapping_wizard==='DerivedDataSourceOutputSocketWizard') {
      requireValue(current.inherited===false,'Inherited output fields cannot be excluded');
      requireValue(name===source.name&&label===source.name,'Excluded fields use their source name as name and label');
    }
    requireValue(current.excluded!==true||field.excluded===true,'Restoring an excluded source requires a separate verified inclusion operation');
    requireValue(current.record_id===null||typeof current.data_kind==='string'&&current.data_kind.length>0,'Native output data kind required');
    requireValue(!names.has(name),'Duplicate requested output name');names.add(name);
    return {source:{...source},current:{...current},name,label,type:current.type,data_kind:current.data_kind,excluded:field.excluded===true};
  });
  requireValue(resolved.some(f=>!f.excluded),'At least one output field must remain');
  return {autosync:mapping.autosync??native.autosync,fields:resolved};
}

// Final readback of an edited layout: a step may not report success while a requested name, label or exclusion is absent.
export function requireAppliedOutputMapping(mapping,configured,native) {
  for(const f of resolveConfiguredOutputMapping(mapping,configured,native).fields??[])
    if(f.current.record_id===null||f.name!==f.current.name||f.label!==f.current.label||f.excluded!==(f.current.excluded===true))
      throw Error('Requested output field was not applied: '+f.source.name);
}

export async function configureOutputField(channel,field) {
  const initial=await channel.observe({condition:'native output field before edit',readMappings:true,ready:nativeMappingReady});
  return (await editOutputField(channel,field,initial)).receipt;
}

async function editOutputField(channel,field,initial) {
  const baseline=initial.node_mapping;
  const find=n=>n.target_fields.filter(t=>t.record_id===field.current.record_id&&t.source?.record_id===field.source.record_id);
  const targets=find(baseline);
  if(targets.length!==1||!same(targets[0],field.current))throw new Error('Output field changed before edit');
  const original=targets[0];
  if(original.name===field.name&&original.label===field.label)return {state:initial,
    receipt:{verified:true,cleanup_complete:true,effect_possible:false,field:original,source_identity_verified:true,settings_applied:false}};
  const offset=Math.floor(original.index/8)*8;
  const bound=s=>nativeMappingReady(s)&&s.wizard.root_ref===initial.wizard.root_ref
    &&s.wizard.root_tid===initial.wizard.root_tid&&s.wizard.stage===initial.wizard.stage;
  const ready=s=>bound(s)&&same(mappingSemantics(s.node_mapping),mappingSemantics(baseline));
  // Observe the addressed rendered page together with the complete native mapping.
  // The native mapping comparison covers fields outside the rendered page.
  let state=await observeOutputDefinitionPage(channel,{offset,total:baseline.target_fields.length,field:original,
    fieldAction:'double_click',readMappings:true,ready});
  const rowOf=s=>s.wizard?.output_columns?.fields?.find(f=>f.index===original.index&&f.name===original.name&&f.label===original.label);
  const row=rowOf(state);if(!row)throw new Error('Output field row is unavailable');
  const root=state.wizard.root_ref;
  await channel.perform({condition:'select the exact output field editor',initialObservation:state,
    ready:s=>ready(s)&&!!rowOf(s),identity:()=>original,
    resolve:s=>{const r=rowOf(s),e=s.ui.elements.find(e=>e.ref===r.name_ref&&e.allowed_actions.includes('double_click'));
      if(!e)throw new Error('Output field editor gesture unavailable');return {verb:'double_click',ref:e.ref};}});
  const editorReady=s=>s.wizard?.root_ref===root&&s.wizard.column_parameters?.status==='observed'
    &&s.wizard.column_parameters.selected_column?.name===original.name;
  const keys=['name','label'];
  const control=(s,key)=>s.ui.elements.find(e=>e.ref===s.wizard.column_parameters.fields[key]?.input_ref
    &&e.wizard_field?.scope==='output_column'&&e.wizard_field.name===key&&e.allowed_actions.includes('set_wizard_field')
    // A hint can cover the whole input for a few seconds: not ready, look again.
    &&e.interaction?.state!=='point_not_observed');
  const propertyReady=(s,key)=>editorReady(s)&&(s.wizard.column_parameters.fields[key]?.value===field[key]||!!control(s,key));
  const batchAction=s=>({verb:'set_wizard_fields',fields:keys.map(key=>({ref:control(s,key).ref,text:field[key]}))});
  const batchReady=s=>{
    if(!editorReady(s)||s.prepared_node_context?.verified!==true||!keys.every(key=>!!control(s,key)))return false;
    // Choose the single-field route only before dispatch. An uncertain batch
    // receipt must never authorize further writes.
    try{validateNodeUiAction(batchAction(s),s,s.prepared_node_context);}
    catch{return false;}
    return true;
  };
  state=await channel.observe({condition:'bound output field editor',ready:s=>propertyReady(s,'name')});
  let readback;
  if(batchReady(state)){
    const identity=s=>({root,original,node:s.prepared_node_context,editor:s.wizard.column_parameters});
    const expected=identity(state);
    const receipt=await channel.perform({condition:'set output name and label',initialObservation:state,
      ready:s=>batchReady(s)&&same(identity(s),expected),identity,resolve:batchAction});
    readback=receipt?.output;
  }else{
    for(const key of keys){
      const ready=s=>propertyReady(s,key);
      if(key==='label')state=await channel.observe({condition:'bound output field label editor',ready});
      if(state.wizard.column_parameters.fields[key]?.value===field[key])continue;
      await channel.perform({condition:'set output field '+key,initialObservation:state,ready,
        identity:s=>({root,original,editor:s.wizard.column_parameters.root_ref}),
        resolve:s=>({verb:'set_wizard_field',ref:control(s,key).ref,text:field[key]})});
    }
  }
  const applyReady=s=>editorReady(s)&&keys.every(key=>s.wizard.column_parameters.fields[key]?.value===field[key])
    &&s.ui.elements.some(e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column'));
  state=readback&&applyReady(readback)?readback:await channel.observe({condition:'output field Apply ready',ready:applyReady});
  await channel.perform({condition:'apply the bound output field changes',initialObservation:state,ready:applyReady,
    identity:s=>({root,original,fields:s.wizard.column_parameters.fields}),resolve:s=>{
      const e=s.ui.elements.find(e=>e.column_close?.scope==='output'&&e.allowed_actions.includes('apply_output_column'));
      if(!e)throw new Error('Output field Apply unavailable');return {verb:'apply_output_column',ref:e.ref};}});
  const after=await channel.observe({condition:'native output field after Apply',readMappings:true,ready:bound});
  const expected={...baseline,target_fields:baseline.target_fields.map(t=>t.record_id===original.record_id?{...t,name:field.name,label:field.label,...(baseline.mapping_wizard==='TuneDataSourceMappingWizard'?{origin_type:1}:{})}:t)};
  if(!same(mappingSemantics(after.node_mapping),mappingSemantics(expected)))throw new Error('Output field edit changed unrelated native mapping state');
  return {state:after,receipt:{verified:true,cleanup_complete:true,effect_possible:true,field:find(after.node_mapping)[0],
    source_identity_verified:true,settings_applied:false}};
}

export async function reorderOutputFields(channel,recordIds,initialObservation) {
  const ready=s=>['output_mapping','input_mapping'].includes(s.wizard?.stage)&&s.node_mapping?.verified===true
    &&s.node_mapping.inventory_complete===true&&s.node_mapping.source_identity_verified===true;
  let state=initialObservation??await channel.observe({condition:'native mapping before reorder',readMappings:true,ready});
  if(!ready(state))throw Error('Complete native mapping required for reorder');
  const baseline=state.node_mapping;
  const root=state.wizard.root_ref,stage=state.wizard.stage;
  const bound=s=>ready(s)&&s.wizard.root_ref===root&&s.wizard.stage===stage;
  if(!Array.isArray(recordIds)||recordIds.length!==baseline.target_fields.length||new Set(recordIds).size!==recordIds.length
    ||recordIds.some(id=>!baseline.target_fields.some(f=>f.record_id===id)))throw Error('Reorder requires every native output record exactly once');
  const grouped=['DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard'].includes(baseline.mapping_wizard);
  if(grouped) {
    if(baseline.target_fields.some(f=>typeof f.excluded!=='boolean'))throw Error('Native output groups required for reorder');
    const excluded=new Set(baseline.target_fields.filter(f=>f.excluded).map(f=>f.record_id));
    // Loginom keeps excluded records in their own group. Retain the requested
    // relative order inside each group; never move a row across that boundary.
    recordIds=[...recordIds.filter(id=>!excluded.has(id)),...recordIds.filter(id=>excluded.has(id))];
  }
  const semantic=({rendered_indices,...rest})=>rest;
  let expected=structuredClone(baseline),moves=0;
  for(let destination=0;destination<recordIds.length;destination++) {
    while(expected.target_fields.findIndex(f=>f.record_id===recordIds[destination])>destination) {
      const index=expected.target_fields.findIndex(f=>f.record_id===recordIds[destination]),field=expected.target_fields[index];
      if(grouped&&expected.target_fields[index-1].excluded!==field.excluded)throw Error('Output reorder would cross an exclusion group');
      const offset=Math.floor(index/8)*8;
      const rowOf=s=>s.wizard?.output_columns?.fields?.find(f=>f.index===index&&f.name===field.name&&f.label===field.label);
      const moveReady=s=>{
        const page=s.wizard?.output_columns?.page;
        return s.wizard?.root_ref===root&&s.wizard.stage===stage&&page?.status==='complete_definition_page'
          &&page.offset===offset&&page.total_columns===recordIds.length&&rowOf(s)?.selected===true;
      };
      // Use the freshly reconciled selection for consecutive moves of this row.
      // Crossing a page or losing selection goes through the normal guarded select.
      if(!moveReady(state)){
        state=await observeOutputDefinitionPage(channel,{offset,total:recordIds.length,field,stage,
          ready:s=>s.wizard?.root_ref===root});
        await channel.perform({condition:'select output field to move',initialObservation:state,
          ready:s=>s.wizard.root_ref===root&&!!rowOf(s),identity:()=>field,
          resolve:s=>{const row=rowOf(s),e=s.ui.elements.find(e=>e.ref===row.name_ref&&e.allowed_actions.includes('click'));
            if(!e)throw Error('Output reorder selection unavailable');return {verb:'click',ref:e.ref};}});
        state=await channel.observe({condition:'selected output field move up ready',outputColumnPage:{offset,limit:8},ready:moveReady});
      }
      await channel.perform({condition:'move the selected output field one position up',initialObservation:state,
        ready:moveReady,identity:()=>field,
        resolve:s=>({verb:'click',ref:mappingControl(s,'btnMoveMappingColumnUp').ref})});
      [expected.target_fields[index-1],expected.target_fields[index]]=[expected.target_fields[index],expected.target_fields[index-1]];
      const groupIndices=new Map();
      expected.target_fields=expected.target_fields.map((f,i)=>{
        const groupIndex=groupIndices.get(f.excluded)??0;groupIndices.set(f.excluded,groupIndex+1);
        return {...f,index:i,...(grouped?{group_index:groupIndex}:{})};
      });moves++;
      state=await channel.observe({condition:'native output order and selection after one move',readMappings:true,
        outputColumnPage:{offset:Math.floor((index-1)/8)*8,limit:8},ready:bound});
      const observed=semantic(state.node_mapping),wanted=semantic(expected),selection=wanted.source_selection;
      // Moving an output row can remove the confirmed empty source selection.
      // No selected source or other mapping property may change with the move.
      if(!Object.hasOwn(observed,'source_selection')&&selection?.verified===true
        &&Object.keys(selection).sort().join(',')==='record_ids,verified'
        &&Array.isArray(selection.record_ids)&&selection.record_ids.length===0)
        delete wanted.source_selection;
      if(!same(observed,wanted))throw Error('Output reorder changed unrelated native mapping state');
    }
  }
  return {verified:true,cleanup_complete:true,effect_possible:moves>0,moves,definition:state.node_mapping??expected,
    source_identity_verified:true,settings_applied:false};
}

// Stage a temporary name only to break a cycle. All names are reserved before
// the first gesture, including names that another field will acquire later.
export function planOutputFieldEdits(fields) {
  if(!Array.isArray(fields)||fields.length===0||fields.length>1000)throw Error('Complete output fields required');
  const key=name=>name.toLocaleLowerCase('en-US');
  const valid=name=>typeof name==='string'&&name.length>0&&name.length<=200&&!/[\u0000-\u001f\u007f]/.test(name);
  const ids=new Set(),occupied=new Map(),requested=new Set();
  for(const f of fields) {
    if(!f?.current?.record_id||ids.has(f.current.record_id)||!valid(f.current.name)||!valid(f.name)
      ||typeof f.label!=='string'||f.label.length>200
      ||f.excluded===true&&(f.name!==f.current.name||f.label!==f.current.label))throw Error('Supported unique output field edits required');
    ids.add(f.current.record_id);
    if(occupied.has(key(f.current.name))||requested.has(key(f.name)))throw Error('Ambiguous output field names');
    occupied.set(key(f.current.name),f.current.record_id);requested.add(key(f.name));
  }
  const reserved=new Set([...occupied.keys(),...requested]),pending=fields.filter(f=>f.current.name!==f.name||f.current.label!==f.label)
    .map(f=>({...f,current:{...f.current}})),steps=[];
  let suffix=0;
  while(pending.length) {
    const index=pending.findIndex(f=>!occupied.has(key(f.name))||occupied.get(key(f.name))===f.current.record_id);
    if(index>=0) {
      const [f]=pending.splice(index,1);
      steps.push({record_id:f.current.record_id,name:f.name,label:f.label,temporary:false});
      occupied.delete(key(f.current.name));occupied.set(key(f.name),f.current.record_id);
    } else {
      const f=pending[0];let name;
      do{name='DockMappingTemporary'+(++suffix);}while(reserved.has(key(name)));
      reserved.add(key(name));occupied.delete(key(f.current.name));occupied.set(key(name),f.current.record_id);
      steps.push({record_id:f.current.record_id,name,label:f.current.label,temporary:true});f.current.name=name;
    }
  }
  return steps;
}

export async function configureOutputFields(channel,mapping,configured) {
  let before=await channel.observe({condition:'complete native mapping before field edits',readMappings:true,ready:nativeMappingReady});
  let resolved=resolveConfiguredOutputMapping(mapping,configured,before.node_mapping);
  const added=(resolved.fields??[]).filter(f=>f.current.record_id===null).map(f=>f.source);
  if(added.length){
    before=(await createColumns(channel,before,added)).state;
    resolved=resolveConfiguredOutputMapping(mapping,configured,before.node_mapping);
  }
  if(resolved.fields===null)return {verified:true,effect_possible:false,cleanup_complete:true,edits:[],settings_applied:false};
  // An existing exclusion is preserved as native state; only a new exclusion
  // requires the separately verified exclusion gesture.
  const exclusions=resolved.fields.filter(f=>f.excluded&&f.current.excluded!==true),edits=added.map(f=>({source_record_id:f.record_id,added:true,name:f.name,verified:true,effect_possible:true}));
  if(exclusions.length&&before.node_mapping.mapping_wizard!=='DerivedDataSourceOutputSocketWizard')throw Error('Verified separate output wizard required for exclusions');
  // Validate the complete post-exclusion namespace before any mutation. Native
  // exclusion replaces the output record and sets both name and label to the source name.
  const planned=resolved.fields.map(f=>f.excluded&&f.current.excluded!==true?{...f,current:{...f.current,name:f.source.name,label:f.source.name}}:f);
  const steps=planOutputFieldEdits(planned);
  // Definition reads use Table view, where Links-only source_selection is absent.
  // Bind the full edit baseline after that guarded, mapping-preserving switch.
  let state=steps.length||exclusions.length?await ensureMappingTableView(channel,before):before;
  // Every mutation returns its reconciled native state. The next addressed
  // page checks against that state before dispatching another gesture.
  for(const field of exclusions) {
    const excluded=await excludeMappedField(channel,field.source.record_id,state);
    state=excluded.state;
    edits.push({source_record_id:field.source.record_id,excluded:true,verified:excluded.receipt.verified,effect_possible:excluded.receipt.effect_possible});
  }
  for(const step of steps) {
    const current=state.node_mapping.target_fields.find(f=>f.record_id===step.record_id);
    const result=await editOutputField(channel,{current,source:current.source,name:step.name,label:step.label},state);
    state=result.state;
    edits.push({...step,verified:result.receipt.verified,effect_possible:result.receipt.effect_possible});
  }
  return {verified:true,cleanup_complete:true,effect_possible:edits.some(e=>e.effect_possible),edits,
    source_identity_verified:true,definition:state.node_mapping,settings_applied:false};
}

// Exclusion is a source exclusion record, not deletion of the input field.
// The node context and complete cached mapping are checked before every gesture.
const exclusionMappingReady=s=>nativeMappingReady(s)&&s.node_mapping.mapping_wizard==='DerivedDataSourceOutputSocketWizard';
export async function excludeOutputField(channel,sourceRecordId) {
  if(typeof sourceRecordId!=='string'||!sourceRecordId)throw Error('Exact native source record required');
  const state=await channel.observe({condition:'native output mapping before exclusion',readMappings:true,ready:exclusionMappingReady});
  return (await excludeMappedField(channel,sourceRecordId,await ensureMappingTableView(channel,state))).receipt;
}

async function excludeMappedField(channel,sourceRecordId,initial) {
  const baseline=initial.node_mapping,source=baseline.source_fields.filter(f=>f.record_id===sourceRecordId);
  if(source.length!==1||source[0].required!==false)throw Error('Only a verified optional source can be excluded');
  const existing=baseline.target_fields.filter(f=>f.excluded===true&&f.exclusion_source?.record_id===sourceRecordId);
  if(existing.length===1)return {state:initial,
    receipt:{verified:true,effect_possible:false,cleanup_complete:true,definition:baseline,settings_applied:false}};
  const matches=baseline.target_fields.filter(f=>f.source?.record_id===sourceRecordId),field=matches[0];
  if(existing.length||matches.length!==1||field.required!==false||field.inherited!==false||field.excluded!==false
    ||baseline.target_fields.filter(f=>!f.excluded).length<2)throw Error('Output exclusion restriction or ambiguous source');
  const root=initial.wizard.root_ref,offset=Math.floor(field.index/8)*8;
  const ready=s=>exclusionMappingReady(s)&&s.wizard.root_ref===root&&s.wizard.root_tid===initial.wizard.root_tid
    &&s.wizard.stage===initial.wizard.stage&&same(s.node_mapping.node_context,baseline.node_context);
  const unchanged=s=>ready(s)&&same(mappingSemantics(s.node_mapping),mappingSemantics(baseline));
  let state=await observeOutputDefinitionPage(channel,{offset,total:baseline.target_fields.length,field,readMappings:true,ready:unchanged});
  const rowOf=s=>s.wizard?.output_columns?.fields?.find(f=>f.index===field.index&&f.name===field.name&&f.label===field.label);
  await channel.perform({condition:'select optional output field',initialObservation:state,
    ready:s=>unchanged(s)&&!!rowOf(s),identity:()=>({source:source[0],field}),resolve:s=>{
      const row=rowOf(s),e=s.ui.elements.find(e=>e.ref===row.name_ref&&e.allowed_actions.includes('click'));
      if(!e)throw Error('Optional output field selection unavailable');return {verb:'click',ref:e.ref};}});
  state=await channel.observe({condition:'selected optional field before exclusion',readMappings:true,
    outputColumnPage:{offset,limit:8},ready:s=>ready(s)&&rowOf(s)?.selected===true});
  if(!unchanged(state))throw Error('Mapping changed before exclusion');
  await channel.perform({condition:'exclude the selected optional output field',initialObservation:state,
    ready:s=>unchanged(s)&&rowOf(s)?.selected===true,
    identity:()=>({source:source[0],field}),resolve:s=>{
      const controls=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';DerivedDataSourceOutputSocketWizard;btnAddMappingToExcluded'&&e.allowed_actions.includes('click'));
      if(controls.length!==1)throw Error('Optional output exclusion action unavailable');return {verb:'click',ref:controls[0].ref};}});
  state=await channel.observe({condition:'native excluded source and preserved mappings',readMappings:true,ready});
  const after=state.node_mapping;
  if(!same(after.source_fields,baseline.source_fields)||after.autosync!==baseline.autosync||after.target_fields.length!==baseline.target_fields.length)
    throw Error('Output exclusion changed the source or unrelated port options');
  const added=after.target_fields.filter(f=>!baseline.target_fields.some(b=>b.record_id===f.record_id));
  if(added.length!==1)throw Error('One new exclusion record required');
  const excluded=added[0];
  if(excluded.excluded!==true||excluded.inherited!==false||excluded.required!==false||excluded.source!==null
    ||!same(excluded.exclusion_source,source[0])||excluded.name!==source[0].name||excluded.label!==source[0].name
    ||excluded.type!==source[0].type||excluded.data_kind!=='Неопределенное'
    ||baseline.target_fields.some(f=>f.field_id===excluded.field_id)||after.target_fields.some(f=>f.record_id===field.record_id))
    throw Error('Excluded record identity differs from the selected optional source');
  const oldRemaining=baseline.target_fields.filter(f=>f.record_id!==field.record_id),newRemaining=after.target_fields.filter(f=>f.record_id!==excluded.record_id);
  const properties=({index,group_index,...rest})=>rest;
  if(!same(oldRemaining.map(properties),newRemaining.map(properties)))throw Error('Output exclusion changed unrelated fields');
  if(after.target_fields.at(-1)!==excluded)throw Error('Excluded record was not appended');
  return {state,receipt:{verified:true,effect_possible:true,cleanup_complete:true,source_identity_verified:true,
    excluded_source:source[0],removed_output_record_id:field.record_id,excluded_record:excluded,definition:after,settings_applied:false,package_saved:false}};
}

export async function finishPreparedOutputPort(channel) {
  const ready=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='wizard'
    &&s.prepared_node_context.output_port?.direction==='output'&&s.wizard?.status==='observed'
    &&['output_mapping','input_mapping'].includes(s.wizard.stage)&&!s.wizard.column_parameters;
  const before=await channel.observe({condition:'prepared output port ready for Done',readMappings:true,outputColumnPage:{offset:0,limit:8},
    ready:s=>ready(s)&&s.node_mapping?.verified===true});
  const owner=before.prepared_node_context,root=before.wizard.root_ref;
  await channel.perform({condition:'finish the configured output port',initialObservation:before,
    ready:s=>ready(s)&&same(s.prepared_node_context,owner)&&s.wizard.root_ref===root,
    identity:()=>owner,resolve:s=>{
      const buttons=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnDone'&&e.wizard_finish?.mode==='output_port'&&e.allowed_actions.includes('finish_wizard'));
      if(buttons.length!==1)throw Error('Output port Done unavailable');return {verb:'finish_wizard',ref:buttons[0].ref};}});
  const after=await channel.observe({condition:'same graph node unlocked after port Done',ready:s=>s.wizard?.status==='absent'
    &&s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'&&s.prepared_node_context.locked===false
    &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===owner[k])});
  return {verified:true,cleanup_complete:true,settings_applied:true,package_saved:false,
    port:owner.output_port,definition:before.node_mapping,node_context:after.prepared_node_context};
}

// Fixed local lifecycle for the observed standalone tabular output wizard.
// The node handler supplies its complete configured source schema; no graph or
// model instructions are accepted here. Finish owns the port commit only.
export async function configureSeparateOutputPort(channel,mapping,configured) {
  if(mapping?.direction!=='output'||mapping.port!==0||!Array.isArray(configured)||!configured.length)
    throw Error('The observed standalone output port 0 and configured source schema are required');
  await channel.openOutputPort(mapping.port);
  const ready=s=>s.prepared_node_context?.output_port?.port===mapping.port&&s.node_mapping?.verified===true;
  const before=await channel.observe({condition:'standalone output mapping source ready',readMappings:true,ready});
  let resolved=resolveConfiguredOutputMapping(mapping,configured,before.node_mapping);
  const changes=[];
  // Validate the full requested namespace before changing autosync or fields.
  if(resolved.fields) {
    changes.push(await configureOutputFields(channel,mapping,configured));
    const edited=await channel.observe({condition:'standalone output identities after edits',readMappings:true,ready});
    resolved=resolveConfiguredOutputMapping(mapping,configured,edited.node_mapping);
    changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id),edited));
  }
  await configureRequestedOutputAutosync(channel,mapping,changes);
  const final=await channel.observe({condition:'standalone output mapping complete before Done',readMappings:true,ready});
  const actual=final.node_mapping;
  if(actual.autosync!==(requestedOutputAutosync(mapping)??before.node_mapping.autosync))throw Error('Standalone output autosync differs');
  if(resolved.fields) {
    const expected=[...resolved.fields.filter(f=>!f.excluded),...resolved.fields.filter(f=>f.excluded)];
    if(actual.target_fields.length!==expected.length||actual.target_fields.some((f,i)=>{
      const e=expected[i],source=f.source??f.exclusion_source;
      return f.record_id!==e.current.record_id||f.name!==e.name||f.label!==e.label||(f.excluded===true)!==e.excluded
        ||source?.record_id!==e.source.record_id||source.field_id!==e.source.field_id;
    }))throw Error('Standalone output fields differ from the requested complete mapping');
  }
  const finished=await finishPreparedOutputPort(channel);
  const semantic=m=>Object.fromEntries(Object.entries(m).filter(([key])=>key!=='rendered_indices'));
  if(!same(semantic(finished.definition),semantic(actual)))throw Error('Standalone output definition changed during Done');
  return {...finished,effect_possible:true,changes,source_identity_verified:true};
}

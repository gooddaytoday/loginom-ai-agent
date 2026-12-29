import {openPreparedWizard} from './node-wizard-open.mjs';
import {readOutputDefinitionPages} from './import-definition-pages.mjs';
import {namedFields,sourcesWithoutOutput} from './output-column-add.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
// Where the fields of one input are read. The saved input shows the fields of its present link, so it answers only while that link
// stays; for a free input, and for one that this request gives another source, they are read at the source the request names.
export function inputSchemaOrigin(request,graph,port){
 const link=graph.links.find(e=>e.target===request.target.ref?.node_id&&e.input===port),named=request.inputs.find(i=>i.input===port);
 return link&&(!named||named.source.node_id===link.source&&named.output===link.output)?'existing_mapping':'requested_source';
}
const names=fields=>fields.slice(0,12).map(f=>String(f.name).slice(0,40)).join(', ')+(fields.length>12?' and '+(fields.length-12)+' more':'');

// A node with several inputs checks the request against its inputs before anything changes. A source that the request names was only
// previewed; a saved input was opened, read and closed unchanged. So a request that does not fit them is a known refusal, not an
// unknown effect.
export function savedInputRefusal(error,operation,inputs){
 if(operation.transportUncertain)return error;
 const existing=operation.parameters.target.kind==='existing';
 error.message=(error.message.slice(0,400)+'. Visible input fields: '
  +inputs.map(i=>'input '+i.port+(existing&&i.fields?' (new source)':'')+': '+(names(i.fields??i.native_mapping.source_fields??[])||'none')).join('; ')).slice(0,900);
 // Opening an input may deactivate an active node: report that possible effect.
 error.nodePhaseRefusal=inputs.some(i=>i.native_mapping)?{phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:'saved_input_preflight_completed'}:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
 return error;
}

// A saved Join or Enrich opens on «Настройка входных столбцов», like Grouping, Sorting, Reform and Calculator, while one of
// its input columns has no source. Advance that owned page once.
export async function advanceInputColumns(channel,request,{name,stage,read,ready}){
 const inline=s=>request.target.kind==='existing'&&s.prepared_node_context?.verified===true
  &&s.prepared_node_context.surface==='wizard'&&!s.prepared_node_context.input_port&&!s.prepared_node_context.output_port
  &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===request.target.ref[k])
  &&s.wizard?.status==='observed'&&s.wizard.stage==='input_mapping'&&s.wizard.title_status==='observed'
  &&s.wizard.title==='Настройка входных столбцов'&&s.wizard.owner_context?.status==='observed'
  &&s.wizard.input_port_context?.status!=='observed'&&s.wizard.port_context?.status!=='observed'
  &&s.wizard.controls.btnNext?.status==='observed'&&s.wizard.controls.btnNext.enabled===true
  &&s.wizard.controls.btnPrev?.status==='observed'&&s.wizard.controls.btnPrev.enabled===false
  &&s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';TuneDataSourceInputPortWizard;btnAddMappingColumn').length===1;
 const initial=await channel.observe({condition:stage+' configuration or owned initial input columns',...read,ready:s=>ready(s)||inline(s)});
 if(initial.wizard.stage===stage)return;
 await channel.perform({condition:'advance existing '+name+' input columns once',initialObservation:initial,ready:inline,
  identity:s=>({node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref}),
  resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
   need(es.length===1,'Owned '+name+' input-columns Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:stage};}});
}
// With automatic synchronization off, Loginom gives an input nothing from another source and keeps the columns that lost theirs. Only
// when the request cannot go through like that, a lost column or a named field without one, the option is turned on: Loginom then
// synchronizes every column at once, also those a person took out. The last commit turns it off again. An input that fits stays as it is.
function replacedInputs(channel,{replaced,named,finishWizard}){
 const synchronized=[],done=port=>synchronized.some(i=>i.port===port);
 return {synchronized,mapping:m=>done(m.port)?{autosync:false,...m}:m,async settle(port,state,mapping){
  const native=state.node_mapping,bare=sourcesWithoutOutput(native).map(f=>f.name);
  // A key names a column of the input, a mapping names a field of the source.
  const wanted=[...named(port).filter(name=>!native.target_fields.some(f=>f.name===name)),...namedFields(mapping)];
  if(!replaced.includes(port)||done(port)||native.autosync!==false
   ||native.target_fields.every(f=>f.source)&&!wanted.some(name=>bare.includes(name)))return state;
  const ready=s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.verified&&s.node_mapping.node_context.input_port?.port===port;
  await channel.perform({condition:'synchronize the replaced input '+port,initialObservation:state,ready:s=>ready(s)&&s.node_mapping.autosync===false,
   identity:s=>s.node_mapping.node_context,resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';'+native.mapping_wizard+';btnAutoSyncThroughColumns'&&e.allowed_actions.includes('click'));
    need(es.length===1,'Synchronization of the replaced input unavailable');return {verb:'click',ref:es[0].ref};}});
  const {node_mapping:synced}=await channel.observe({condition:'the replaced input '+port+' has the columns of its new source',readMappings:true,
   ready:s=>ready(s)&&s.node_mapping.autosync===true&&!sourcesWithoutOutput(s.node_mapping).length});
  await finishWizard('done',true,await readOutputDefinitionPages(channel,{expectedCount:synced.target_fields.length}));
  synchronized.push({port,added:bare});
  await channel.openInputPort(port);
  return channel.observe({condition:'the replaced input '+port+' after its synchronization',readMappings:true,ready});
 }};
}
// Loginom keeps an input column that lost its source while a saved key uses it, and opens the node on its input columns.
// Save the requested keys first: automatic synchronization then drops the column when the input opens again.
export async function configureLostKeyInputs(channel,{name,configure,replaced=[],named,keys,advance,settings,finishWizard}){
 const inputs=replacedInputs(channel,{replaced,named,finishWizard});
 const configured=async()=>({...await configure(inputs),...(inputs.synchronized.length?{synchronized_inputs:inputs.synchronized}:{})});
 const unbound=ports=>ports.flatMap(p=>p.native_mapping.target_fields.filter(f=>!f.source).map(f=>'input '+p.port+' '+JSON.stringify(f.name.slice(0,100))
  +(p.native_mapping.autosync?'':' (automatic synchronization is off)')));
 const first=await configured();
 if(!keys||!unbound(first.ports).length)return first;
 await openPreparedWizard(channel);
 await advance();
 await settings();
 await finishWizard('done');
 const second=await configured(),left=unbound(second.ports);
 need(!left.length,name+' input columns still have no source: '+left.slice(0,12).join(', '));
 return second;
}

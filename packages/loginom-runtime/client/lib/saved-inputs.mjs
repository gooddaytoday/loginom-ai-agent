import {openPreparedWizard} from './node-wizard-open.mjs';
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
// Loginom keeps an input column that lost its source while a saved key uses it, and opens the node on its input columns.
// Save the requested keys first: automatic synchronization then drops the column when the input opens again.
export async function configureLostKeyInputs(channel,{name,configured,keys,advance,settings,finishWizard}){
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

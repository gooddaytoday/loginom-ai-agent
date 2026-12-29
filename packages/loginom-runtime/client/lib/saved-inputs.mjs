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

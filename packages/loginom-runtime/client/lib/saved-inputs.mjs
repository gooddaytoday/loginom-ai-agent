const names=fields=>fields.slice(0,12).map(f=>String(f.name).slice(0,40)).join(', ')+(fields.length>12?' and '+(fields.length-12)+' more':'');

// An existing node with several inputs checks the request against its saved inputs before anything changes. Every input
// draft was read and closed unchanged, so a request that does not fit them is a known refusal, not an unknown effect.
export function savedInputRefusal(error,operation,inputs){
 if(operation.transportUncertain)return error;
 error.message=(error.message.slice(0,400)+'. Visible input fields: '
  +inputs.map(i=>'input '+i.port+': '+(names(i.native_mapping.source_fields??[])||'none')).join('; ')).slice(0,900);
 // Opening an input may deactivate an active node: report that possible effect.
 error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:'saved_input_preflight_completed'};
 return error;
}

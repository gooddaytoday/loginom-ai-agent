import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {preflightTabularSource} from './sorting-preflight.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
const list=names=>names.map(n=>'«'+n+'»').join(', ');

// What of the node does not fit another source. port: the fields of its input as they stand on the present source; wanted:
// the columns named by this request, if it brings settings. A field may be renamed in the port, its source name decides.
export function replacementMisfits({port,fields,wanted}){
 const column=f=>fields.find(c=>c.name===(f.source?.name??f.name)),used=port.target_fields.filter(f=>f.usage_type>0);
 const missing=used.filter(f=>!column(f)).map(f=>f.name),retyped=used.filter(f=>column(f)&&column(f).type!==f.type);
 const available=new Set([...port.target_fields.filter(column).map(f=>f.name),...port.autosync===false?[]:fields.map(c=>c.name)]);
 return {missing,retyped:retyped.map(f=>f.name+' ('+f.type+', there '+column(f).type+')'),
  unknown:(wanted??[]).filter(name=>!available.has(name)&&!missing.includes(name))};
}

async function readPresentInput({operation,execute,onRecord,now,receiptOptions},ctx,config){
 const request=operation.parameters;
 const channel=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:64,...config,signal:ctx.signal,
  preparedNodeContext:{document_id:request.document_id,workflow_ref:request.workflow_ref,node:request.target.ref},
  wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
 await channel.openInputPort(0);
 let s,unread;
 try{s=await channel.observe({condition:'columns this node takes from its present source',readMappings:true,
  ready:s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.verified===true});}
 catch(error){if(error.name!=='NodeReadinessTimeout')throw error;unread=error;}
 const closed=await closePreparedWizard(channel);
 need(closed?.verified===true&&closed.settings_applied===false&&closed.draft_discarded===true,'The untouched input of the node was not closed');
 if(unread)throw Object.assign(Error('The present input of this node could not be read, so the new source was not compared with it and nothing was changed: '+unread.message),
  {nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});
 return s.node_mapping;
}

// Loginom keeps every column a node uses in its input port. One that the new source lacks stays there without a source, and
// the node no longer runs («port not configured»). So the columns are compared while the present link is still in place.
export async function checkInputReplacement(options,ctx,config,{input,label,source,wanted,route}){
 // Looking into the input of a calculated node drops its result. The look is confirmed closed, so it casts no doubt on a refusal
 // that itself changed nothing; the refusal says that the result is gone.
 const state=options.operation.nodeApply,prior=state?.target_preflight_effect_possible;
 if(state)state.target_preflight_effect_possible=false;
 let port,dropped,known=false;
 try{port=await (config.readPresentInput??readPresentInput)(options,ctx,config);known=true;}
 catch(error){known=!!error.nodePhaseRefusal;throw error;}
 finally{if(state){dropped=state.target_preflight_effect_possible===true;state.target_preflight_effect_possible=known?prior:prior||dropped;}}
 return (config.preflightSource??preflightTabularSource)(options,ctx,config,{required:true,existingSource:true,input,label,resolve(){},inspect({preview}){
  const {missing,retyped,unknown}=replacementMisfits({port,fields:preview.fields,wanted});
  if(!missing.length&&!retyped.length&&!unknown.length)return;
  throw Error([missing.length&&'The new source «'+source+'» has no '+list(missing)+', which this node uses.',
   retyped.length&&'The new source «'+source+'» has another type for columns this node uses: '+retyped.join(', ')+'.',
   unknown.length&&'The new source «'+source+'» has no '+list(unknown)+', named in this request.'].filter(Boolean).join(' ')
   +' The link was not replaced and the settings are unchanged. '+(dropped?'The check dropped the calculated result of this node: execute it again if it is needed. ':'')
   +(missing.length||retyped.length?route:'Name columns that the new source has and repeat this request with a NEW operation_id.'));
 }});
}

import {createHash} from 'node:crypto';
import {journalCopy} from './execution-journal.mjs';
import {redactConnectionLabels} from './rest-connection.mjs';
import {withBrowserReceipt} from './executor.mjs';

// Reuse the existing private node-step journal and browser receipt. An unknown
// reply leaves the enclosing node phase pending; it never repeats this procedure.
export async function runRestStep(options,ctx,kind,makeCode,parameters,config){
 const {operation,execute,onRecord,receiptOptions}=options;
 ctx.signal?.throwIfAborted();
 const step=operation.nodeStepSequence=(operation.nodeStepSequence??0)+1;
 const id=operation.id+':n'+step,key='node.rest.'+kind+'.internal';
 const action={verb:'rest_'+kind,...parameters};
 const signature=createHash('sha256').update(JSON.stringify([id,action,ctx.document_id,ctx.workflow_ref,ctx.node??null])).digest('hex');
 const entry=(phase,value)=>onRecord({operation_id:operation.id,action_key:'node.apply',action_revision:'1.0.0',phase,internal_provenance:'client_node_procedure_v1',step,internal_operation_id:id,...value});
 const toJournal=value=>{
  const cleaned=config?.redactor?config.redactor.redact(value,{preserveJsonText:true}):journalCopy(value);
  if(cleaned?.type==='redaction_failure')throw Error('REST step evidence could not be redacted');
  return cleaned;
 };
 const connectionLabels=action.connection?redactConnectionLabels(action.connection):null;
 const recordedAction=toJournal(connectionLabels
  ? {...action,connection:{...action.connection,...connectionLabels}}
  : action);
 const actionEvidence=JSON.stringify(recordedAction);
 const prepared=await entry('node_step_prepared',{action:recordedAction,signature});
 if(prepared?.signature!==signature||JSON.stringify(prepared.action)!==actionEvidence)throw Error('REST step was not durably prepared');
 ctx.signal?.throwIfAborted();
 const code=makeCode({...parameters,document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node??null,origin:config.targetOrigin,build:config.targetBuild,deadline:ctx.deadline});
 const envelope=`async page=>{const r=await (${code})(page);return {status:r.verified?'SUCCEEDED':r.effect_possible?'AMBIGUOUS':'NOT_APPLIED',action_key:${JSON.stringify(key)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:${JSON.stringify(kind)},effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:'REST_STEP_UNCONFIRMED',message:r.error}:null,trace:[]}}`;
 let result;
 try{result=await execute(withBrowserReceipt(`(${envelope})(page)`,{...receiptOptions(id,key,signature),operation_id:id}),{timeout:Math.max(5000,ctx.deadline-Date.now()+5000)});}
 catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
 if(result.operation_id!==id||result.action_key!==key){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error('REST step receipt differs');}
 operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
 const checkpoint=kind==='connection'?result.output?.pre_target_checkpoint:null;
 if(checkpoint)operation.cleanupConfirmed=false;
 const recordedOutcome=toJournal(result);
 const outcomeEvidence=JSON.stringify(recordedOutcome);
 const completed=await entry('node_step_completed',{outcome:recordedOutcome});
 if(JSON.stringify(completed?.outcome)!==outcomeEvidence)throw Error('REST step outcome was not durably preserved');
 if(checkpoint&&!operation.targetPhase&&!operation.nodeApply?.node&&operation.nodeApply?.pending?.phase==='target'
   &&result.cleanup_complete===true&&checkpoint.graph?.complete===true
   &&checkpoint.graph.interaction_ready===true&&checkpoint.graph.document_id===ctx.document_id
   &&JSON.stringify(checkpoint.graph.workflow_ref)===JSON.stringify(ctx.workflow_ref)
   &&checkpoint.connection?.name===connectionLabels?.name){
  operation.preTargetGraph=structuredClone(checkpoint.graph);
  operation.preTargetWarnings=['The saved REST connection '+JSON.stringify(checkpoint.connection.name)
   +' remains in the module with its reread settings. Its graph reference and the REST target were not created.'];
  operation.cleanupConfirmed=true;
  operation.nodeApply.cleanup_complete=true;
 }
 if(result.status!=='SUCCEEDED'||!operation.cleanupConfirmed||result.output?.verified!==true){
  const error=Error(result.error?.message??'REST step did not confirm completion');
  if(kind==='connection'&&result.status==='NOT_APPLIED'&&result.cleanup_complete===true&&result.effect_possible===false
   &&result.output?.verified===false&&result.output.cleanup_complete===true&&result.output.effect_possible===false)
   error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
  if(kind==='connection'&&!checkpoint&&result.status==='AMBIGUOUS'&&result.cleanup_complete===true&&result.effect_possible===true
   &&result.output?.verified===false&&result.output.cleanup_complete===true&&result.output.effect_possible===true
   &&result.output.settings_unchanged===true)
   error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,
    settings_unchanged:true,verification:'rest_connection_pre_edit_refused'};
  if(kind==='configure'&&result.output?.verified===false&&result.output.failure?.code?.startsWith('REST_CONFIGURE_'))
   error.restConfigureFailure={code:result.output.failure.code,message:error.message};
  throw error;
 }
 return result.output;
}

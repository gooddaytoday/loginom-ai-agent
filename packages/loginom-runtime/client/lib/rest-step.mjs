import {createHash} from 'node:crypto';
import {withBrowserReceipt} from './executor.mjs';
import {journalCopy} from './execution-journal.mjs';

// Reuse the existing private node-step journal and browser receipt. An unknown
// reply leaves the enclosing node phase pending; it never repeats this procedure.
export async function runRestStep(options,ctx,kind,makeCode,parameters,config,protocol='rest'){
 const {operation,execute,onRecord,receiptOptions}=options;
 ctx.signal?.throwIfAborted();
 const step=operation.nodeStepSequence=(operation.nodeStepSequence??0)+1;
 const id=operation.id+':n'+step,key='node.'+protocol+'.'+kind+'.internal';
 const name=protocol.toUpperCase();
 // SOAP credentials are supplied separately to the connection procedure.
 if(protocol==='soap'&&[parameters.connection?.wsdl_auth,parameters.connection?.operation_auth].some(auth=>auth&&Object.hasOwn(auth,'secret')))
  throw Error('SOAP step action must not contain connection secrets');
 const action={verb:protocol+'_'+kind,...parameters};
 const signature=createHash('sha256').update(JSON.stringify([id,action,ctx.document_id,ctx.workflow_ref,ctx.node??null])).digest('hex');
 const entry=async(phase,value,message)=>{
  const event={operation_id:operation.id,action_key:'node.apply',action_revision:'1.0.0',phase,internal_provenance:'client_node_procedure_v1',step,internal_operation_id:id,...value};
  const saved=await onRecord(event);
  const expected=journalCopy(event,saved);
  if(!saved||JSON.stringify(Object.fromEntries(Object.keys(expected).map(k=>[k,saved[k]])))!==JSON.stringify(expected))throw Error(name+' '+message);
 };
 await entry('node_step_prepared',{action,signature},'step was not durably prepared');
 ctx.signal?.throwIfAborted();
 const code=makeCode({...parameters,document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node??null,origin:config.targetOrigin,build:config.targetBuild,deadline:ctx.deadline});
 const envelope=`async page=>{const r=await (${code})(page);return {status:r.verified?'SUCCEEDED':r.effect_possible?'AMBIGUOUS':'NOT_APPLIED',action_key:${JSON.stringify(key)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:${JSON.stringify(kind)},effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:${JSON.stringify(protocol.toUpperCase()+'_STEP_UNCONFIRMED')},message:r.error}:null,trace:[]}}`;
 let result;
 try{result=await execute(withBrowserReceipt(`(${envelope})(page)`,{...receiptOptions(id,key,signature),operation_id:id}),{timeout:Math.max(5000,ctx.deadline-Date.now()+5000)});}
 catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
 if(result.operation_id!==id||result.action_key!==key){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error(name+' step receipt differs');}
 operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
 const checkpoint=kind==='connection'?result.output?.pre_target_checkpoint:null;
 if(checkpoint)operation.cleanupConfirmed=false;
 await entry('node_step_completed',{outcome:result},'step outcome was not durably preserved');
 if(checkpoint&&!operation.targetPhase&&!operation.nodeApply?.node&&operation.nodeApply?.pending?.phase==='target'
   &&result.cleanup_complete===true&&checkpoint.graph?.complete===true
   &&checkpoint.graph.interaction_ready===true&&checkpoint.graph.document_id===ctx.document_id
   &&JSON.stringify(checkpoint.graph.workflow_ref)===JSON.stringify(ctx.workflow_ref)
   // The refusal of another connection name reports the connection this REST has.
   &&(checkpoint.connection?.name===parameters.connection?.name||parameters.existing_target&&checkpoint.own_connection===true
    ||protocol==='soap'&&parameters.connection?.label?.mode==='custom'
      &&checkpoint.connection?.name?.trim()===parameters.connection.label.text.trim())){
  operation.preTargetGraph=structuredClone(checkpoint.graph);
  operation.preTargetWarnings=[parameters.existing_target
   ?'The existing '+protocol.toUpperCase()+' and its saved connection '+JSON.stringify(checkpoint.connection.name)
    +' were not changed. Opening the saved connection settings may have deactivated that '+protocol.toUpperCase()+': execute it again before reading its output.'
   :'The saved '+protocol.toUpperCase()+' connection '+JSON.stringify(checkpoint.connection.name)
   +' remains in the module with its reread settings. Its graph reference and the '+protocol.toUpperCase()+' target were not created.'];
  operation.cleanupConfirmed=true;
  operation.nodeApply.cleanup_complete=true;
 }
 if(result.status!=='SUCCEEDED'||!operation.cleanupConfirmed||result.output?.verified!==true){
  const error=Error(result.error?.message??protocol.toUpperCase()+' step did not confirm completion');
  if(protocol==='rest'&&kind==='configure'&&result.output?.verified===false&&result.output.failure?.code?.startsWith('REST_CONFIGURE_'))
   error.restConfigureFailure={code:result.output.failure.code,message:error.message};
  throw error;
 }
 return result.output;
}

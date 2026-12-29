import {isDeepStrictEqual} from 'node:util';
import {sameDomainGraph} from './node-target.mjs';
import {editedDraftAdvice} from './workspace.mjs';

const idPattern=/^[A-Za-z0-9_.:-]{1,128}$/;
export function stepWriteTool(name,args) {
  return ['dock_node_apply','dock_node_delete','dock_node_group','dock_node_ungroup','dock_node_resume'].includes(name)
    ||name==='dock_action_run'&&['package.save_checkpoint','package.save_as'].includes(args?.action_key);
}

const sameScope=(a,b)=>!!a&&!!b&&a.document_id===b.document_id&&a.workflow_ref?.workflow_id===b.workflow_ref?.workflow_id;

const quiet=state=>state?.status==='READY'&&state.graph?.complete===true&&state.graph.interaction_ready===true
  &&state.graph.nodes.every(node=>node.locked===false);
const sameWindow=(a,b)=>sameScope(a,b)&&a.modified===b.modified&&isDeepStrictEqual(a.package_ref,b.package_ref)
  &&(a.surface?isDeepStrictEqual(a.surface,b.surface):quiet(a)&&quiet(b)&&sameDomainGraph(a.graph,b.graph));
function replyReceipt(reply,id) {
  if(reply?.structuredContent?.operation_id===id)return reply.structuredContent;
  try {
    const value=JSON.parse(reply?.content?.[0]?.text);
    if(value?.operation_id===id)return value;
  }catch{ /* A non-JSON refusal carries no operation receipt. */ }
}
export function withStepFields(reply, fields) {
  return {...reply,_meta:{...reply._meta,loginomFields:{...reply._meta?.loginomFields,...fields}}};
}

const saveMismatch=receipt=>receipt?.error?.code==='SAVE_RESULT_MISMATCH';
const failedWithCleanup=receipt=>receipt?.status==='FAILED'&&receipt.cleanup_complete===true&&!saveMismatch(receipt);
const provedNodeRelease=(step,receipt)=>!step.save&&failedWithCleanup(receipt)&&receipt.action_key==='node.apply'
  &&receipt.output?.checkpoint_kind==='local_node_released';
// A verified refusal (import, calculator, JavaScript) keeps its node and names a NEW node.apply on it; a failed
// final readback, or an unconfirmed export download without browser recovery, names a Save instead. node.apply rechecked
// that node and cleaned up, so the workspace accepts the continuation it named now. A stopped phase released by
// proof leaves its settings unverified, so its Save continuation still waits for inspection.
// The CrossTable field check refuses before any target gesture: no node, no pending phase and no checkpoint, and
// only the upstream activity it restored as a possible effect. It names a corrected NEW node.apply.
const refusedBeforeTarget=receipt=>receipt.output?.node===null&&receipt.output.pending_phase===null
  &&receipt.output.checkpoint_kind===undefined&&receipt.output.next_step?.tool==='dock_node_apply';
const continuedRefusal=(step,receipt)=>!step.save&&failedWithCleanup(receipt)&&receipt.action_key==='node.apply'
  &&(!!receipt.output?.node||refusedBeforeTarget(receipt))&&receipt.output.next_step?.original_operation_id===receipt.operation_id
  &&(receipt.output.next_step.tool==='dock_node_apply'
    ||receipt.output.next_step.tool==='dock_action_run'&&receipt.output.checkpoint_kind!=='local_node_released');
const noEffect=receipt=>!saveMismatch(receipt)&&['NOT_APPLIED','FAILED'].includes(receipt?.status)
  &&receipt.effect_possible===false&&receipt.cleanup_complete===true;
export const provesNoEffect=(reply,id)=>typeof id==='string'&&noEffect(replyReceipt(reply,id));
// Declining the exact overwrite prompt proves that Save did not write the file.
// The receipt can still retain a possible effect from an earlier UI gesture.
const saveConflict=receipt=>!saveMismatch(receipt)&&receipt?.status==='NOT_APPLIED'&&receipt.cleanup_complete===true
  &&['package.save_checkpoint','package.save_as'].includes(receipt.action_key)&&receipt.output?.conflict===true;

function recoveredFailure(reply,args) {
  const result=replyReceipt(reply,args.operation_id);
  if(!result||result.recovery_operation_id!==args.recovery_operation_id)return false;
  const original=result.action_key==='operation.recover'
    ?result.status==='SUCCEEDED'&&result.phase==='resolved'&&result.output?.original_outcome
    :result;
  return original?.operation_id===args.operation_id&&failedWithCleanup(original);
}

// Inspection of a pending operation can offer to continue it under its original ID.
export function offersResume(reply,id) {
  const result=replyReceipt(reply,id);
  return result?.action_key==='operation.inspect'&&result.output?.state==='pending'
    &&(result.output.internal_resume_available===true||result.output.next_steps?.some(next=>next.tool==='dock_node_resume'));
}

function preserveDraft(reply,id) {
  const result=replyReceipt(reply,id);
  if(result?.action_key!=='operation.inspect'||result.output?.state!=='pending')return reply;
  const output={...result.output,internal_resume_available:false,recovery_options:[],next_steps:[],
    next_step:{instruction:editedDraftAdvice}};
  delete output.browser_recovery;
  delete output.user_action;
  const inspected={...result,output};
  if(reply.structuredContent===result)return {...reply,structuredContent:inspected};
  return {...reply,content:[{...reply.content[0],text:JSON.stringify(inspected)},...reply.content.slice(1)]};
}

function inspectedOutcome(reply,id) {
  const result=replyReceipt(reply,id);
  const original=result?.output?.outcome;
  if(result?.action_key==='operation.inspect'&&result.status==='SUCCEEDED'
    &&result.output?.state==='resolved'&&result.output.cleanup_confirmed===true&&original?.operation_id===id)return original;
}

export function createStepRetry({workspace,observe,receipt,rebound,checkContinuation,settleUnapplied,markEditedDraft,isEditedDraft,isAgentDraft,manualGraphEditObserved,settleEditedDraft,settleQuietStep,inspectReleasedDraft,busy,unsettled,confirmedSave,label,now=Date.now}) {
  const steps=new Map();
  let blocked, completed, saved;
  let sequence=0;

  const facts=step=>{
    const save=saved?.scope&&sameScope(saved.scope,step.scope)?saved.fact:null;
    const outcome=step.outcome;
    return {operationId:step.id,state:'settled',step:{
      outcome,retryAvailable:outcome==='not_applied',
      ...(step.reason?{reason:step.reason}:{}),
      ...(outcome!=='completed'&&(step.retainedDraftChanged||isEditedDraft?.(step.id)||manualGraphEditObserved?.(step.id))
        ?{manualEditObserved:true}:{}),
      persistence:outcome==='not_applied'?'step_unsaved':'unknown',
      save,
    }};
  };

  function refuseDraft(step) {
    if(step.agentDraft||isAgentDraft?.(step.id))return;
    if(!step.retainedDraftChanged){
      step.retainedDraftChanged=true;
      markEditedDraft?.(step.id);
    }
    delete step.continuation;
  }

  function admit(name,args) {
    // Only a stop that ended the step itself stands for the check of its result: compare what the step had answered before.
    const asked=name==='dock_node_stop'&&steps.get(args?.operation_id);
    if(asked)asked.beforeStop=receipt(asked.id);
    if(!stepWriteTool(name,args))return;
    const id=args?.operation_id;
    const original=steps.get(id);
    if(original&&isEditedDraft?.(id))refuseDraft(original);
    if(blocked&&isEditedDraft?.(blocked.id))refuseDraft(blocked);
    if(name==='dock_node_resume'&&original?.retainedDraftChanged)
      return {blocked:facts(original),retainedDraftChanged:true};
    // These reconcile an interruption by the same call, as their replies say; nothing is pressed twice.
    if(blocked&&!(id===blocked.id&&name===blocked.name&&['dock_node_delete','dock_node_group','dock_node_ungroup'].includes(name))){
      const proof=blocked.continuation;
      if(name!=='dock_node_resume'||args?.operation_id!==blocked.id||!proof||now()>=proof.expiresAt
        ||receipt(blocked.id)!==proof.receipt||!sameScope(blocked.scope,workspace()))
        return {blocked:facts(blocked),...(blocked.retainedDraftChanged?{retainedDraftChanged:true}:{})};
      // A verified receipt authorizes one continuation of its original operation.
      delete blocked.continuation;
      if(proof.ticket)return {continuation:{ticket:proof.ticket,expiresAt:proof.expiresAt,refuseDraft:()=>refuseDraft(original)}};
    }
    if(typeof id!=='string'||!idPattern.test(id)||steps.has(id)||receipt(id))return;
    const step={id,sequence:++sequence,startedAt:now(),scope:workspace(),save:name==='dock_action_run',name,
      label:label(name,args)};
    steps.set(id,step);
    return {step};
  }

  async function finish(name,args,reply,admitted,signal,checkedWindow) {
    const value=reply?.structuredContent;
    // Status and wait carry the original ID even when their own request was refused.
    const id=admitted?.id??((stepWriteTool(name,args)||['dock_node_status','dock_node_wait','dock_node_stop','dock_operation_inspect','dock_operation_recover'].includes(name))
      ?args?.operation_id:undefined);
    const step=steps.get(id);
    if(!step)return reply;
    if(isEditedDraft?.(id))refuseDraft(step);
    // This call found that nobody touched the window: an earlier window check saw only what Loginom redrew.
    else if(isAgentDraft?.(id))delete step.retainedDraftChanged;
    const current=receipt(id)??replyReceipt(reply,id);
    const rejection=!current&&step.save&&admitted===step?replyReceipt(reply,null):undefined;
    if(rejection?.request_rejected===true&&rejection.action_key==='request.validate'&&rejection.effect_possible===false){
      // Validation refused before the executor admitted this Save.
      steps.delete(id);
      step.outcome='not_applied';
      return withStepFields(reply,facts(step));
    }
    if(noEffect(current))step.unapplied=true;
    if(!step.outcome&&value?.state==='running'){
      if(value.operation_id===id)return reply;
      if(value.request_rejected===true)step.unapplied=true;
    }
    // D17(в): a named save of the agent copy publishes a new file from the copy, which was saved in place before; its
    // own receipt completes the step, and it does not become the saved package of this workspace.
    const namedCopySave=step.save&&current?.status==='SUCCEEDED'&&current.cleanup_complete===true
      &&current.output?.saved_copy?.original_unchanged===true;
    const save=step.save&&!namedCopySave?confirmedSave(id):null;
    if((!step.outcome||step.outcome==='check_required')&&(save||namedCopySave||!step.save&&current?.status==='SUCCEEDED'&&current.cleanup_complete===true)){
      const scope=workspace();
      // A late poll of an older operation cannot replace a newer cutoff.
      if(save&&(!saved||step.sequence>saved.sequence)){
        const through=sameScope(step.scope,completed?.scope)&&completed.sequence<step.sequence?completed:step;
        const cutoff=through.id===saved?.fact.operationId?saved.fact.throughStep:{operationId:through.id,label:through.label};
        saved={scope,sequence:step.sequence,fact:{
          operationId:id,path:save.path,throughStep:cutoff,
        }};
      }
      step.scope=save?scope:step.scope;
      step.outcome='completed';
      if(blocked===step)blocked=undefined;
      delete step.reason;
      if(!completed||step.sequence>completed.sequence){
        completed=step;
        if(sameScope(step.scope,scope)&&!busy()){
          const state=checkedWindow??await observe(scope,signal).catch(()=>null);
          if(quiet(state))step.graph=state.graph;
        }
      }
    }else if(!step.outcome&&continuedRefusal(step,current)&&!unsettled()){
      step.outcome='released';
      step.reason='partial_effect';
    }else if(!step.outcome){
      if(current?.error?.code==='NODE_GRAPH_CONFLICT') {
        step.outcome='check_required';
        step.reason='graph_conflict';
      } else if(step.unapplied||step.save&&saveConflict(current)||!unsettled()&&!current&&reply?.isError===true){
        step.outcome='not_applied';
      } else {
        step.outcome='check_required';
        step.reason=provedNodeRelease(step,current)?'released_unverified':'unknown_write';
      }
      if(step.outcome==='check_required'){
        if(failedWithCleanup(current)&&!unsettled()&&step.reason==='unknown_write')
          step.reason='partial_effect';
        else blocked=step;
      }
    }
    if(blocked===step&&reply&&!reply.isError){
      const inspected=name==='dock_operation_inspect'?inspectedOutcome(reply,id):undefined;
      // Inspection can settle the original as released, after which recovery refuses it.
      const released=(name==='dock_operation_recover'&&recoveredFailure(reply,args)||name==='dock_node_stop'&&step.beforeStop!==current)&&failedWithCleanup(current)
        ||inspected&&(failedWithCleanup(current)&&failedWithCleanup(inspected)||noEffect(current)&&noEffect(inspected)
          ||step.save&&saveConflict(current)&&saveConflict(inspected));
      if(released)step.releasedReceipt=current;
      // Inspection can recheck a window that was changing after a confirmed release,
      // and its offered continuation needs the same window check as the Desktop RPC.
      const advice=step.name==='dock_node_apply'&&inspected===undefined&&name==='dock_operation_inspect'
        ?replyReceipt(reply,id)?.output?.next_steps:undefined;
      if(released||name==='dock_operation_inspect'&&(step.retainedDraftChanged||step.releasedReceipt===current&&current
        ||isEditedDraft?.(id)||offersResume(reply,id)||advice?.some(next=>next.tool==='dock_operation_inspect'))){
        await check(id,signal);
        // Loginom redraws the scheme for a moment after a cancelled run, and that does not hold the step released with it.
        for(let left=6;left&&name==='dock_node_stop'&&released&&blocked===step&&!signal?.aborted;left--){
          await new Promise(resolve=>setTimeout(resolve,500));
          await check(id,signal);
        }
        if(name==='dock_operation_inspect'&&step.outcome==='released'&&inspectReleasedDraft)
          reply=await inspectReleasedDraft(id,signal).catch(()=>reply);
      }
    }
    if(name==='dock_operation_inspect'&&step.retainedDraftChanged)reply=preserveDraft(reply,id);
    return reply?withStepFields(reply,facts(step)):reply;
  }

  async function check(id,signal) {
    const step=steps.get(id),scope=workspace();
    const unavailable={state:'unavailable',retryAvailable:false};
    // Recovery can verify the original saved package and reopen it in a new tab.
    // Only that binding, published by the executor for this operation, replaces its window.
    if(!step||!sameScope(step.scope,scope)&&!sameScope(rebound(id),scope))return unavailable;
    if(isEditedDraft?.(id))refuseDraft(step);
    delete step.continuation;
    if(busy())return {state:'busy',retryAvailable:false};
    const continuationId=blocked===step&&!step.retainedDraftChanged?id:undefined;
    const read=async()=>{
      const window=await observe(scope,signal,continuationId).catch(()=>null);
      if(continuationId&&window?.reason==='RETAINED_DRAFT_CHANGED')refuseDraft(step);
      return window;
    };
    const first=await read();
    if((!quiet(first)&&!first?.surface)||!sameScope(scope,first)||signal.aborted)return unavailable;
    let completedReceipt,clean,confirmed,released;
    if(first.surface){
      // A retained surface can authorize continuation only. Release and retry
      // still require a complete, quiet graph.
      if(blocked!==step||typeof first.surface.ticket!=='string')return unavailable;
      confirmed=await checkContinuation(id,signal).catch(()=>null);
    }else if(step.outcome==='check_required'){
      const current=receipt(id);
      completedReceipt=step.save?confirmedSave(id):current?.status==='SUCCEEDED'&&current.cleanup_complete===true;
      if(!completedReceipt&&blocked===step){
        // A settled failure with confirmed cleanup leaves nothing for recovery to release.
        if(current&&(step.releasedReceipt===current||failedWithCleanup(current)&&!unsettled()))released=current;
        else{
          clean=!saveMismatch(current)&&(!unsettled()&&(step.unapplied||noEffect(current))
            ||await settleUnapplied(id,first.graph,signal).catch(()=>false));
          if(!clean&&!step.retainedDraftChanged)confirmed=await checkContinuation(id,signal,first.graph).catch(()=>null);
        }
      }
    }
    // A user can edit in the native window during receipt reconciliation.
    // Grant permission only while the whole observed window still agrees.
    const second=await read();
    if(!sameWindow(first,second)||!sameScope(scope,workspace())||signal.aborted)return unavailable;
    const releasedDraft=blocked===step&&quiet(second)&&!released&&!completedReceipt&&!clean&&settleEditedDraft
      &&await settleEditedDraft(id,second.graph,signal,async()=>sameWindow(second,await read())).catch(()=>false);
    if(releasedDraft){
      refuseDraft(step);
      step.outcome='released';
      step.reason=releasedDraft;
      blocked=undefined;
    }
    if(released){
      if(blocked!==step||receipt(id)!==released||unsettled()||busy())return unavailable;
      delete step.releasedReceipt;
      if(noEffect(released)){
        clean=true;
        delete step.reason;
      }else{
        step.reason='partial_effect';
        // A release proves the workspace can accept new writes. The original effect remains uncertain.
        if(provedNodeRelease(step,released))step.outcome='released';
        blocked=undefined;
      }
    }
    if(completedReceipt)await finish('dock_operation_inspect',{operation_id:id},null,undefined,signal,second);
    else if(clean)step.outcome='not_applied';
    else if(confirmed&&!step.retainedDraftChanged&&blocked===step&&!busy()&&now()<confirmed.expiresAt&&confirmed.receipt===receipt(id))
      step.continuation=second.surface?{...confirmed,ticket:second.surface.ticket}:confirmed;
    if(first.surface&&!step.continuation)return unavailable;
    if(blocked===step&&step.outcome!=='check_required')blocked=undefined;
    const last=sameScope(scope,completed?.scope)?completed:null;
    return {state:'observed',retryAvailable:!blocked&&!unsettled()&&step.outcome==='not_applied',
      ...(step.continuation?{resumeAvailable:true}:{}),
      window:{path:second.package_ref.path,modified:second.modified,nodeCount:second.graph?.nodes.length??null,
        linkCount:second.graph?second.graph.links.length+(second.graph.variable_links?.length??0)+second.graph.foreign_links.length:null},
      lastConfirmedStep:last?{operationId:last.id,label:last.label}:null,
      graphSinceLastConfirmedStep:last?.graph&&second.graph?sameDomainGraph(last.graph,second.graph)?'same':'changed':'unknown',
      step:facts(step).step};
  }

  // The last resort before the agent goes on: nothing proves how the operation ended, and its window is closed.
  async function releaseQuiet(id,signal) {
    const scope=workspace(),step=steps.get(id);
    if(!scope||!settleQuietStep||step?.retainedDraftChanged)return false;
    const read=()=>observe(scope,signal).catch(()=>null);
    const first=await read();
    if(!quiet(first)||!sameScope(scope,first))return false;
    const verifyWindow=async()=>{
      const second=await read();
      return quiet(second)&&sameWindow(first,second)&&sameScope(scope,workspace());
    };
    if(!await settleQuietStep(id,first.graph,signal,verifyWindow).catch(()=>false))return false;
    if(step){
      delete step.continuation;
      step.reason='partial_effect';
      if(!step.save)step.outcome='released';
      if(blocked===step)blocked=undefined;
    }
    return true;
  }

  // Nobody touched the window since the step began: its half-done wizard is the agent's own.
  const disownDraft=id=>{
    const step=steps.get(id);
    if(step){step.agentDraft=true;delete step.retainedDraftChanged;}
  };

  return {admit,finish,check,releaseQuiet,disownDraft,startedAt:id=>steps.get(id)?.startedAt,has:id=>steps.has(id),blockedOperation:()=>blocked&&{
    id:blocked.id,retainedDraftChanged:blocked.retainedDraftChanged||isEditedDraft?.(blocked.id),
  }};
}

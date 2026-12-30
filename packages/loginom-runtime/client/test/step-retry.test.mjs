import assert from 'node:assert/strict';
import test from 'node:test';
import {withLoginomMetadata} from '../lib/loginom-feed-metadata.mjs';
import {createStepRetry} from '../lib/step-retry.mjs';

const apply='dock_node_apply';
const save='dock_action_run';
const signal=new AbortController().signal;
function fixture({beforeObserve,isAgentDraft} = {}) {
  const graph={document_id:'page',workflow_ref:{workflow_id:'workflow'},complete:true,interaction_ready:true,
    nodes:[{locked:false,label:'Импорт'}],links:[],foreign_links:[]};
  const window={status:'READY',document_id:'page',workflow_ref:graph.workflow_ref,graph,
    package_ref:{path:'/scenario.lgp'},modified:true};
  const receipts=new Map(),saves=new Map();
  let canProveNoWrite=false,doneVerified=false;
  const retry=createStepRetry({isAgentDraft,
    workspace:()=>({document_id:window.document_id,workflow_ref:window.workflow_ref}),observe:async(_scope,_signal,continuationId)=>{
      return structuredClone(beforeObserve?.(window,continuationId)??window);
    },receipt:id=>receipts.get(id),rebound:()=>null,
    checkContinuation:async id=>{
      const result=receipts.get(id);
      if(doneVerified||result?.error?.code==='NODE_PHASE_RECOVERED'&&result.cleanup_complete)return {receipt:result,expiresAt:Infinity};
    },
    unsettled:()=>[...receipts.values()].some(item=>item.status==='AMBIGUOUS'),
    busy:()=>false,confirmedSave:id=>saves.get(id),label:(_name,args)=>args.operation_id,
    settleUnapplied:async id=>{
      if(!canProveNoWrite)return false;
      receipts.set(id,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
      return true;
    },
  });
  const finish=async(name,id,value)=>{
    const args={operation_id:id,...(name===save?{action_key:'package.save_checkpoint'}:{})};
    const admission=retry.admit(name,args);
    assert.ok(admission.step);
    receipts.set(id,value);
    const original=withLoginomMetadata({content:[],structuredContent:{operation_id:id,...value}},
      {operationId:id,state:'settled',verificationStale:true});
    const reply=await retry.finish(name,args,original,admission.step,signal);
    assert.equal(reply._meta.loginom.verificationStale,true);
    assert.deepEqual(reply._meta.loginom,original._meta.loginom);
    assert.equal(reply._meta.loginomFields.operationId,id);
    return reply._meta.loginomFields.step;
  };
  return {retry,window,receipts,saves,finish,verifyDone:()=>{doneVerified=true;},noWrite:()=>{canProveNoWrite=true;}};
}

test('lost write requires a read-only check and positive evidence before a fresh operation is admitted',async()=>{
  const f=fixture();
  const blocked=await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  assert.equal(blocked.outcome,'check_required');
  assert.equal(blocked.retryAvailable,false);
  assert.equal(f.retry.admit(apply,{operation_id:'duplicate'}).blocked.operationId,'write');

  // The graph looks identical, but the original write is still unconfirmed.
  assert.equal((await f.retry.check('write',signal)).retryAvailable,false);
  assert.equal(f.retry.admit('dock_node_resume',{operation_id:'write'}).blocked.operationId,'write');
  f.noWrite();
  const checked=await f.retry.check('write',signal);
  assert.equal(checked.state,'observed');
  assert.equal(checked.step.outcome,'not_applied');
  assert.equal(checked.retryAvailable,true);
  assert.ok(f.retry.admit(apply,{operation_id:'replacement'}).step);
  assert.equal(f.retry.admit(apply,{operation_id:'write'}),undefined);
});

test('a manual edit is retained and distinguishes a known pre-write conflict from an unknown write',async()=>{
  const f=fixture();
  await f.finish(apply,'import',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  f.window.graph.nodes[0].label='Переименован вручную';
  const meta=await f.finish(apply,'conflict',{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
    error:{code:'NODE_GRAPH_CONFLICT'}});
  assert.equal(meta.reason,'graph_conflict');
  assert.equal(meta.manualEditObserved,undefined);
  assert.equal(meta.retryAvailable,false);
  const checked=await f.retry.check('conflict',signal);
  assert.deepEqual(checked.lastConfirmedStep,{operationId:'import',label:'import'});
  assert.equal(checked.graphSinceLastConfirmedStep,'changed');
  assert.equal(checked.retryAvailable,true);
  assert.equal(f.window.graph.nodes[0].label,'Переименован вручную');
});

test('a clean refusal can be retried straight away and carries the last confirmed Save cutoff',async()=>{
  const f=fixture();
  const done=await f.finish(apply,'import',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  assert.equal(done.persistence,'unknown');
  assert.equal(done.save,null);
  f.window.modified=false;
  const manualSave=await f.retry.check('import',signal);
  assert.equal(manualSave.window.modified,false);
  assert.equal(manualSave.step.persistence,'unknown');
  assert.equal(manualSave.step.save,null);
  f.saves.set('save',{path:'/scenario.lgp'});
  const saved=await f.finish(save,'save',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  assert.equal(saved.persistence,'unknown');
  assert.equal(saved.save.throughStep.operationId,'import');
  const refused=await f.finish(apply,'refused',{status:'FAILED',effect_possible:false,cleanup_complete:true});
  assert.equal(refused.outcome,'not_applied');
  assert.equal(refused.retryAvailable,true);
  assert.equal(refused.persistence,'step_unsaved');
  assert.deepEqual(refused.save,{operationId:'save',path:'/scenario.lgp',throughStep:{operationId:'import',label:'import'}});
  f.window.workflow_ref={workflow_id:'another'};
  assert.deepEqual(await f.retry.check('refused',signal),{state:'unavailable',retryAvailable:false});
});

// The reply of a live Save under a taken name: Loginom asked about the overwrite, «Нет» was pressed and the file stayed.
test('a Save refused because the file exists was not applied and holds nothing',async()=>{
  const taken={status:'NOT_APPLIED',action_key:'package.save_checkpoint',phase:'applying',effect_possible:true,
    output:{path:'/reports/Сводка.lgp',conflict:true},error:null,cleanup_complete:true};
  const f=fixture();
  assert.deepEqual(await f.finish(save,'taken',taken),
    {outcome:'not_applied',retryAvailable:true,persistence:'step_unsaved',save:null});
  assert.equal(f.retry.blockedOperation(),undefined);
  f.saves.set('elsewhere',{path:'/reports/Сводка 2.lgp'});
  assert.equal((await f.finish(save,'elsewhere',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true})).outcome,'completed');

  // Without that proof the file may have been written.
  for(const [id,unproved] of Object.entries({
    cleanup:{...taken,cleanup_complete:false},
    answer:{...taken,output:{path:taken.output.path}},
    lost:{...taken,status:'AMBIGUOUS'},
    mismatch:{...taken,error:{code:'SAVE_RESULT_MISMATCH'}},
  })){
    const other=fixture(),step=await other.finish(save,id,unproved);
    assert.equal(step.outcome,'check_required',id);
    assert.equal(step.reason,'unknown_write',id);
    assert.equal(other.retry.blockedOperation().id,id);
  }
});

test('a lost reply later confirmed successful cannot be replayed',async()=>{
  const f=fixture();
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  f.receipts.set('write',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  f.window.graph.nodes.push({locked:false,label:'Добавленный узел'});
  const checked=await f.retry.check('write',signal);
  assert.equal(checked.step.outcome,'completed');
  assert.equal(checked.window.nodeCount,2);
  assert.equal(checked.retryAvailable,false);
  assert.equal(f.retry.admit(apply,{operation_id:'write'}),undefined);
  const replay=await f.retry.finish(apply,{operation_id:'write'},{content:[]},undefined,signal);
  assert.equal(replay._meta.loginomFields.step.outcome,'completed');
  assert.ok(f.retry.admit(apply,{operation_id:'next'}).step);
});

const recoveryArgs={operation_id:'write',strategy:'abandon_operation',recovery_operation_id:'release-write'};
const checkpoint={operation_id:'save',action_key:'package.save_checkpoint'};
const recoverReply=original=>({content:[{type:'text',text:JSON.stringify({
  status:'SUCCEEDED',action_key:'operation.recover',operation_id:original.operation_id,phase:'resolved',
  recovery_operation_id:recoveryArgs.recovery_operation_id,output:{resolution:'released_after_proof',original_outcome:original},
})}]});

test('a proved node release can be the first terminal reply after a running step',async()=>{
  const f=fixture();
  const {step}=f.retry.admit(apply,{operation_id:'write'});
  const running={state:'running',operation_id:'write'};
  await f.retry.finish(apply,recoveryArgs,{structuredContent:running},step,signal);
  const original={operation_id:'write',action_key:'node.apply',status:'FAILED',effect_possible:true,cleanup_complete:true,
    output:{checkpoint_kind:'local_node_released'}};
  f.receipts.set('write',original);
  const result=await f.retry.finish('dock_operation_recover',recoveryArgs,recoverReply(original),undefined,signal);
  assert.deepEqual(result._meta.loginomFields.step,
    {outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null});
  assert.ok(f.retry.admit(save,checkpoint)?.step);
});

for(const method of ['check','dock_operation_inspect'])test('a first node release blocks Save until '+method,async()=>{
  const f=fixture();
  const original={operation_id:'write',action_key:'node.apply',status:'FAILED',effect_possible:true,cleanup_complete:true,
    output:{checkpoint_kind:'local_node_released'}};
  const first=await f.finish(apply,'write',original);
  assert.deepEqual(first,{outcome:'check_required',retryAvailable:false,reason:'released_unverified',persistence:'unknown',save:null});
  assert.equal(f.retry.admit(save,checkpoint).blocked.operationId,'write');

  const checked=method==='check'?await f.retry.check('write',signal):undefined;
  if(checked)assert.equal(checked.state,'observed');
  const step=checked?.step??(await f.retry.finish(method,{operation_id:'write'},{structuredContent:{
    status:'SUCCEEDED',action_key:'operation.inspect',operation_id:'write',
    output:{state:'resolved',cleanup_confirmed:true,outcome:original},
  }},undefined,signal))._meta.loginomFields.step;
  assert.deepEqual(step,{outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null});
  assert.ok(f.retry.admit(save,checkpoint)?.step);
});

test('confirmed cleanup permits a fresh operation and keeps the edited draft blocked for its original ID',async()=>{
  let edited=true;
  const f=fixture({beforeObserve:(_window,id)=>edited&&id==='write'
    ?{status:'NOT_READY',reason:'RETAINED_DRAFT_CHANGED'}:undefined});
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  assert.equal((await f.retry.check('write',signal)).resumeAvailable,undefined);
  edited=false;
  f.verifyDone();
  assert.equal((await f.retry.check('write',signal)).resumeAvailable,undefined);
  assert.ok(f.retry.admit(apply,{operation_id:'next'}).blocked);
  const original={operation_id:'write',status:'FAILED',effect_possible:true,cleanup_complete:true};
  f.receipts.set('write',original);
  await f.retry.finish('dock_operation_recover',recoveryArgs,recoverReply(original),undefined,signal);
  const blocked=f.retry.admit('dock_node_resume',{operation_id:'write'}).blocked;
  assert.equal(blocked.operationId,'write');
  assert.equal(blocked.step.manualEditObserved,true);
  assert.ok(f.retry.admit(apply,{operation_id:'next'}).step);
});

// The window check takes everything Loginom redrew in a stopped wizard for the person's edit. The inspection that finds the
// window untouched must keep its offer to release the step.
for(const own of [false,true])test('an inspection keeps its offer only for a window nobody touched: '+own,async()=>{
  let inspected=false;
  const f=fixture({isAgentDraft:()=>inspected&&own,beforeObserve:(_window,id)=>id==='write'
    ?{status:'NOT_READY',reason:'RETAINED_DRAFT_CHANGED'}:undefined});
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  await f.retry.check('write',signal);
  inspected=true;
  const next_steps=[{tool:'dock_operation_recover',arguments:{operation_id:'write',strategy:'abandon_operation'}},{tool:'dock_operation_inspect',arguments:{operation_id:'write'}}];
  const reply=await f.retry.finish('dock_operation_inspect',{operation_id:'write'},{structuredContent:{status:'SUCCEEDED',action_key:'operation.inspect',
    operation_id:'write',output:{state:'pending',recovery_options:['abandon_operation'],next_steps}}},undefined,signal);
  assert.deepEqual(reply.structuredContent.output.recovery_options,own?['abandon_operation']:[]);
  assert.equal(reply._meta.loginomFields.step.manualEditObserved,own?undefined:true);
});

for(const variant of ['released','direct','without_cleanup','mismatching_save','refused'])test('CLI recovery before Save: '+variant,async()=>{
  const f=fixture();
  await f.finish(variant==='mismatching_save'?save:apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  assert.equal(f.retry.admit(save,checkpoint).blocked.operationId,'write');
  const original={operation_id:'write',status:'FAILED',effect_possible:true,cleanup_complete:variant!=='without_cleanup',
    ...(variant==='mismatching_save'&&{error:{code:'SAVE_RESULT_MISMATCH'}})};
  f.receipts.set('write',original);
  const reply=variant==='direct'
    ?{content:[{type:'text',text:JSON.stringify({...original,recovery_operation_id:recoveryArgs.recovery_operation_id})}]}
    :variant==='refused'
      ?{content:[{type:'text',text:JSON.stringify({action_key:'operation.recover',operation_id:'write',
        recovery_operation_id:recoveryArgs.recovery_operation_id,status:'AMBIGUOUS',phase:'release_refused'})}]}
      :recoverReply(original);
  const finished=await f.retry.finish('dock_operation_recover',recoveryArgs,reply,undefined,signal);
  const status=finished._meta.loginomFields.step;
  assert.equal(status.outcome,'check_required');
  assert.equal(status.retryAvailable,false);
  assert.equal(status.persistence,'unknown');
  const saveAttempt=f.retry.admit(save,checkpoint);
  if(variant==='released'||variant==='direct'){
    assert.ok(saveAttempt?.step);
    assert.equal(status.reason,'partial_effect');
  }else{
    assert.equal(saveAttempt?.blocked.operationId,'write');
  }
});

test('CLI recovery waits for a stable window and can recheck it through inspection',async()=>{
  let drift=true;
  const f=fixture({beforeObserve:window=>{if(drift)window.modified=!window.modified;}});
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  const original={operation_id:'write',status:'FAILED',effect_possible:true,cleanup_complete:true};
  f.receipts.set('write',original);
  await f.retry.finish('dock_operation_recover',recoveryArgs,recoverReply(original),undefined,signal);
  assert.equal(f.retry.admit(save,checkpoint).blocked.operationId,'write');
  drift=false;
  const inspected={content:[{type:'text',text:JSON.stringify({
    status:'SUCCEEDED',action_key:'operation.inspect',operation_id:'write',
    output:{state:'resolved',cleanup_confirmed:true,outcome:original},
  })}]};
  await f.retry.finish('dock_operation_inspect',{operation_id:'write'},inspected,undefined,signal);
  assert.ok(f.retry.admit(save,checkpoint)?.step);
});

// After inspection settles the original, recovery refuses it: inspection is the only CLI release.
for(const variant of ['settled','without_cleanup','pending'])test('inspection releases a settled failure only with confirmed cleanup: '+variant,async()=>{
  const f=fixture();
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  const original={operation_id:'write',status:variant==='pending'?'AMBIGUOUS':'FAILED',effect_possible:true,
    cleanup_complete:variant!=='without_cleanup'};
  f.receipts.set('write',original);
  const inspected={content:[{type:'text',text:JSON.stringify({
    status:'SUCCEEDED',action_key:'operation.inspect',operation_id:'write',
    output:{state:variant==='pending'?'pending':'resolved',cleanup_confirmed:variant!=='without_cleanup',outcome:original},
  })}]};
  const result=await f.retry.finish('dock_operation_inspect',{operation_id:'write'},inspected,undefined,signal);
  assert.equal(result._meta.loginomFields.step.retryAvailable,false);
  assert.equal(result._meta.loginomFields.step.persistence,'unknown');
  if(variant==='settled'){
    assert.equal(result._meta.loginomFields.step.reason,'partial_effect');
    assert.ok(f.retry.admit(save,checkpoint)?.step);
  }else assert.equal(f.retry.admit(save,checkpoint).blocked.operationId,'write');
});

test('Check Step State releases a settled failure with confirmed cleanup only in a stable window',async()=>{
  let drift=true;
  const f=fixture({beforeObserve:window=>{if(drift)window.modified=!window.modified;}});
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  f.receipts.set('write',{operation_id:'write',status:'FAILED',effect_possible:true,cleanup_complete:true});
  assert.equal((await f.retry.check('write',signal)).state,'unavailable');
  assert.equal(f.retry.admit(save,checkpoint).blocked.operationId,'write');
  drift=false;
  const checked=await f.retry.check('write',signal);
  assert.equal(checked.state,'observed');
  assert.equal(checked.retryAvailable,false);
  assert.equal(checked.step.reason,'partial_effect');
  assert.ok(f.retry.admit(save,checkpoint)?.step);
});

test('a completed read opens one continuation only for the reconciled original phase',async()=>{
  const f=fixture();
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  f.receipts.set('write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:{code:'NODE_PHASE_RECOVERED'}});
  const resume={operation_id:'write'};
  assert.equal(f.retry.admit('dock_node_resume',resume).blocked.operationId,'write');
  const checked=await f.retry.check('write',signal);
  assert.equal(checked.retryAvailable,false);
  assert.equal(checked.resumeAvailable,true);
  assert.equal(f.retry.admit(apply,{operation_id:'new'}).blocked.operationId,'write');
  assert.equal(f.retry.admit('dock_node_resume',resume),undefined);
  assert.equal(f.retry.admit('dock_node_resume',resume).blocked.operationId,'write');
});

test('verified Calculator Done can authorize the original continuation despite an ambiguous outer receipt',async()=>{
  const f=fixture(),resume={operation_id:'write'};
  await f.finish(apply,'write',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  assert.equal((await f.retry.check('write',signal)).resumeAvailable,undefined);
  assert.ok(f.retry.admit('dock_node_resume',resume).blocked);
  f.verifyDone();
  const checked=await f.retry.check('write',signal);
  assert.equal(checked.resumeAvailable,true);
  assert.equal(checked.retryAvailable,false);
  assert.strictEqual(f.retry.admit('dock_node_resume',resume),undefined);
  assert.ok(f.retry.admit('dock_node_resume',resume).blocked);
  f.receipts.set('write',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  const reply=await f.retry.finish('dock_node_resume',resume,{content:[]},undefined,signal);
  assert.equal(reply._meta.loginomFields.step.outcome,'completed');
  assert.ok(f.retry.admit(apply,{operation_id:'next'}).step);
});

test('a mismatching Save retains the unknown outcome and refuses a new write',async()=>{
  const f=fixture();
  const meta=await f.finish(save,'save',{status:'FAILED',effect_possible:false,cleanup_complete:true,
    error:{code:'SAVE_RESULT_MISMATCH'}});
  assert.equal(meta.outcome,'check_required');
  assert.equal(meta.retryAvailable,false);
  assert.equal((await f.retry.check('save',signal)).retryAvailable,false);
  assert.equal(f.retry.admit(save,{operation_id:'new',action_key:'package.save_checkpoint'}).blocked.operationId,'save');
});

// Beta chat ses_d9ae15: Loginom named a header-less CSV column COL1, not Column1. node.apply discarded the
// import wizard draft, kept the SAME node and named that node as the continuation. The step was left
// check_required, and the Desktop write gate then refused that continuation (LOGINOM_CALL_UNCERTAIN).
const node={document_id:'page',workflow_id:'workflow',node_id:'import'};
const refusal=(continuation)=>({operation_id:'write',action_key:'node.apply',status:'FAILED',effect_possible:true,cleanup_complete:true,
  output:{node,...(continuation&&{next_step:{tool:'dock_node_apply',original_operation_id:continuation,
    instruction:'The import wizard draft was discarded and the SAME node is back in the graph.'}})}});
for(const [name,continuation,expected] of [
  ['naming its own same-node continuation','write',{outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null}],
  ['without a continuation',undefined,{outcome:'check_required',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null}],
  ['naming another operation','other',{outcome:'check_required',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null}],
])test('a settled node refusal '+name,async()=>{
  const f=fixture();
  assert.deepEqual(await f.finish(apply,'write',refusal(continuation)),expected);
  assert.ok(f.retry.admit(apply,{operation_id:'retry'})?.step);
});

// 2.9 (archived chat): the final configuration readback failed after verified phases and cleanup. The receipt keeps
// its node and names a Save as the continuation; the step stayed check_required, so the Desktop write gate kept the
// node write unknown and refused exactly that Save (LOGINOM_CALL_UNCERTAIN) until the chat stopped.
const saveNext=(continuation,{kind,code}={})=>({operation_id:'write',action_key:'node.apply',status:'FAILED',effect_possible:true,
  cleanup_complete:true,error:{code:code??'NODE_CONFIGURATION_READBACK_FAILED',message:'Grouping readback: input source'},
  output:{node,...(kind&&{checkpoint_kind:kind}),next_step:{...continuation,instruction:'Saving or another action is allowed.'}}});
const released={outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null};
const unchecked=reason=>({outcome:'check_required',retryAvailable:false,reason,persistence:'unknown',save:null});
for(const [name,receipt,expected] of [
  ['a failed readback naming its own Save',saveNext({tool:save,original_operation_id:'write'},{kind:'local_node_failed'}),released],
  // Without browser recovery an unconfirmed export download names the same Save.
  ['an unconfirmed export download naming its own Save',saveNext({tool:save,original_operation_id:'write'},{code:'NODE_APPLY_STOPPED'}),released],
  ['a failed readback naming a Save of another operation',saveNext({tool:save,original_operation_id:'other'},{kind:'local_node_failed'}),unchecked('partial_effect')],
  ['a failed readback naming another tool',saveNext({tool:'dock_node_read',original_operation_id:'write'},{kind:'local_node_failed'}),unchecked('partial_effect')],
  // A stopped export released by proof keeps unverified settings; inspection still settles it.
  ['a stopped phase released with a Save continuation',saveNext({tool:save,original_operation_id:'write'},
    {kind:'local_node_released',code:'NODE_OPERATION_RELEASED'}),unchecked('released_unverified')],
])test('a settled node step: '+name,async()=>{
  const f=fixture();
  assert.deepEqual(await f.finish(apply,'write',receipt),expected);
});

test('the Save a failed readback names follows it and saves through the last completed step',async()=>{
  const f=fixture();
  await f.finish(apply,'import',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  await f.finish(apply,'write',saveNext({tool:save,original_operation_id:'write'},{kind:'local_node_failed'}));
  f.saves.set('save',{path:'/scenario.lgp'});
  const saved=await f.finish(save,'save',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  assert.equal(saved.outcome,'completed');
  assert.deepEqual(saved.save,{operationId:'save',path:'/scenario.lgp',throughStep:{operationId:'import',label:'import'}});
});

// The archived failure came through dock_node_wait: the apply reply was still running and the wait delivered the receipt.
test('a failed readback delivered by dock_node_wait after a running apply releases its step',async()=>{
  const f=fixture();
  const {step}=f.retry.admit(apply,{operation_id:'write'});
  await f.retry.finish(apply,{operation_id:'write'},{structuredContent:{state:'running',operation_id:'write'}},step,signal);
  const failed=saveNext({tool:save,original_operation_id:'write'},{kind:'local_node_failed'});
  f.receipts.set('write',failed);
  const result=await f.retry.finish('dock_node_wait',{operation_id:'write'},{structuredContent:failed},undefined,signal);
  assert.deepEqual(result._meta.loginomFields.step,released);
  assert.ok(f.retry.admit(save,{operation_id:'save',action_key:'package.save_checkpoint'})?.step);
});

// Beta A04 ses_d84e07 (D19): the CrossTable field check refused before any target gesture, so node.apply kept no node.
// It restored the upstream activity, possibly by re-executing it, and named a NEW node.apply of its own. The step stayed
// check_required, so the Desktop write gate kept the write unknown and refused the Reform step it named (LOGINOM_CALL_UNCERTAIN).
const preTarget=({continuation='write',kind,code='NODE_APPLY_STOPPED',status='FAILED'}={})=>({operation_id:'write',
  action_key:'node.apply',status,effect_possible:true,cleanup_complete:true,error:{code,message:'CrossTable: column dimensions'},
  output:{node:null,pending_phase:null,...(kind&&{checkpoint_kind:kind}),
    ...(continuation&&{next_step:{tool:apply,original_operation_id:continuation,instruction:'No CrossTable node was created.'}})}});
for(const [name,receipt,expected] of [
  ['naming its own NEW request',preTarget(),released],
  ['without a continuation',preTarget({continuation:null}),unchecked('partial_effect')],
  ['naming another operation',preTarget({continuation:'other'}),unchecked('partial_effect')],
  // An early phase released after a stop can have no node either; its inspection still settles it.
  ['released after a stopped phase',preTarget({kind:'local_node_released',code:'NODE_OPERATION_RELEASED'}),unchecked('released_unverified')],
  ['still ambiguous',preTarget({status:'AMBIGUOUS'}),unchecked('unknown_write')],
])test('a settled node refusal without a node: '+name,async()=>{
  const f=fixture();
  assert.deepEqual(await f.finish(apply,'write',receipt),expected);
});

test('a refusal without a node delivered by dock_node_wait releases its step for the request it names',async()=>{
  const f=fixture();
  const {step}=f.retry.admit(apply,{operation_id:'write'});
  await f.retry.finish(apply,{operation_id:'write'},{structuredContent:{state:'running',operation_id:'write'}},step,signal);
  f.receipts.set('write',preTarget());
  const result=await f.retry.finish('dock_node_wait',{operation_id:'write'},{structuredContent:preTarget()},undefined,signal);
  assert.deepEqual(result._meta.loginomFields.step,released);
  assert.ok(f.retry.admit(apply,{operation_id:'reform'})?.step);
});

// D17(в): the named save of the agent copy has no native Save receipt; its own SUCCEEDED receipt completes the step, so
// the next write is not blocked, and it is not recorded as the saved package of the workspace.
test('D17 a named save of the agent copy completes its step without becoming the saved package',async()=>{
  const f=fixture();
  const step=await f.finish(save,'named',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,
    output:{package_ref:{kind:'package',path:'/user/report.lgp',active_identity:'/user/copy.lgp'},reopened:false,
      saved_copy:{path:'/user/report.lgp',from:'/user/copy.lgp',original_unchanged:true}}});
  assert.equal(step.outcome,'completed');
  assert.equal(step.save,null);
  assert.equal(f.retry.admit(apply,{operation_id:'next'}).blocked,undefined);
  const unconfirmed=await f.finish(save,'plain',{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true});
  assert.notEqual(unconfirmed.outcome,'completed');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {stoppedFinishWithGuard,stoppedFinishWithEditedDraft,request} from './support/node-pending-release-fixture.mjs';

const next=()=>({...request(),operation_id:'apply-next'});

test('a stopped step with a closed window lets the next step go on and stays reported as unconfirmed',async()=>{
 const f=await stoppedFinishWithGuard();
 assert.equal(f.runtime.stoppedOperation(),f.id);
 assert.equal(f.guard.admit('dock_node_apply',next()).blocked.step.outcome,'check_required');
 f.closeWizard();
 assert.equal(await f.guard.releaseQuiet(f.id,f.signal),true);
 assert.equal(f.runtime.stoppedOperation(),undefined);
 assert.equal(f.runtime.hasUnsettledWork(),false);
 const receipt=f.runtime.stepReceipt(f.id);
 assert.equal(receipt.error.code,'STEP_OUTCOME_UNCONFIRMED');
 assert.deepEqual([receipt.status,receipt.effect_possible,receipt.cleanup_complete],['FAILED',true,true]);
 assert.equal(f.guard.admit('dock_node_apply',next()).step.id,'apply-next');
});

test('a wizard nobody touched is the agent\'s own: its changed snapshot no longer keeps the step',async()=>{
 const f=await stoppedFinishWithEditedDraft();
 assert.equal(f.runtime.isEditedDraft(f.id),true);
 f.runtime.disownDraft(f.id);f.guard.disownDraft(f.id);
 // A later comparison of the redrawn wizard does not bring the mark back.
 f.runtime.markEditedDraft(f.id,'field_inventory');
 assert.equal(f.runtime.isEditedDraft(f.id),false);
 f.closeWizard();
 assert.equal(await f.guard.releaseQuiet(f.id,f.signal),true);
 assert.equal(f.guard.admit('dock_node_apply',next()).step.id,'apply-next');
});

test('an open window, a browser call that may still run or manual edits keep the stopped step',async()=>{
 const open=await stoppedFinishWithGuard();
 const running=await stoppedFinishWithGuard({receiptState:'running'});
 const edited=await stoppedFinishWithEditedDraft();
 running.closeWizard();edited.closeWizard();
 for(const f of [open,running,edited]){
  assert.equal(await f.guard.releaseQuiet(f.id,f.signal),false);
  assert.equal(f.runtime.stoppedOperation(),f.id);
  assert.ok(f.guard.admit('dock_node_apply',next()).blocked);
 }
});

// Live 2026-12-23: a union of variables was refused while its sources were checked, before any node was known. Neither the
// proof-based release nor this last resort covered that, and every later step of the conversation was refused.
test('a step stopped before its node was known is released on a quiet scenario and names what is unconfirmed',async()=>{
 const f=await stoppedFinishWithGuard({beforeTarget:true});
 assert.equal(f.job.outcome.output.pending_phase,'target');assert.equal(f.job.outcome.output.node,null);
 assert.equal(await f.guard.releaseQuiet(f.id,f.signal),false,'an open wizard keeps the step');
 f.closeWizard();
 assert.equal(await f.guard.releaseQuiet(f.id,f.signal),true);
 const {outcome}=f.runtime.nodeApplyStatus(f.id);
 assert.equal(outcome.status,'FAILED');assert.equal(outcome.error.code,'STEP_OUTCOME_UNCONFIRMED');assert.equal(outcome.output.released_phase,'target');
 assert.equal(f.guard.blockedOperation(),undefined);assert.equal(f.runtime.hasUnsettledWork(),false);
});

// Live 28.12: right after a cancelled run Loginom still redrew the scheme, the step was looked at once and kept, and the next
// edit was refused although dock_node_stop had already released the step.
test('a step released by dock_node_stop is let go once the scheme settles',async()=>{
 const f=await stoppedFinishWithGuard({release:true});
 f.guard.admit('dock_node_stop',{operation_id:f.id});
 const recovered=await f.runtime.recover(f.id,{strategy:'abandon_operation',recoveryOperationId:'release-1'});
 assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered.error));
 assert.equal(f.guard.blockedOperation()?.id,f.id);
 setTimeout(f.closeWizard,700);
 await f.guard.finish('dock_node_stop',{operation_id:f.id},{structuredContent:f.runtime.nodeApplyStatus(f.id)},undefined,f.signal);
 assert.equal(f.guard.blockedOperation(),undefined);
 assert.equal(f.guard.admit('dock_node_apply',next()).step.id,'apply-next');
});
// Nothing was calculated any more and that stop released nothing: the result still has to be looked at.
test('dock_node_stop for a step that had ended before does not stand for the check of its result',async()=>{
 const f=await stoppedFinishWithGuard({release:true}),args={operation_id:f.id};
 await f.runtime.recover(f.id,{strategy:'abandon_operation',recoveryOperationId:'release-1'});f.closeWizard();
 f.guard.admit('dock_node_stop',args);await f.guard.finish('dock_node_stop',args,{structuredContent:f.runtime.nodeApplyStatus(f.id)},undefined,f.signal);
 assert.equal(f.guard.blockedOperation()?.id,f.id);assert.ok(f.guard.admit('dock_node_apply',next()).blocked);
});

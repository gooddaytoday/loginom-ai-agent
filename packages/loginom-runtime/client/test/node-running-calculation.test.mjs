import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,source,editRequest} from './support/running-calculation-fixture.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {createNodeProcedure} from '../lib/node-procedure.mjs';

// Live 28.12: a grouping waited for a SOAP request above it for five minutes. Every wait said that no run had been asked for.
test('while a launched node is calculated, waiting says that it was launched, when, and that it runs',async t=>{
 const f=fixture(t),before=Date.now();await f.running();
 const waited=compactNodeResult(await f.runtime.waitNodeApply('run',{timeoutMs:300}));
 assert.equal(waited.state,'running');assert.equal(waited.progress.pending_phase,'finish');
 const {started_at,waited_ms,...execution}=waited.progress.execution;
 assert.deepEqual(execution,{status:'pending',execution_id:null});
 assert.ok(Date.parse(started_at)>=before&&Date.parse(started_at)<=Date.now());
 assert.ok(waited_ms>=300&&waited_ms<=Date.now()-Date.parse(started_at));
});

// Only the gesture that launched the own node counts: a source above that is run first, a refused launch and the
// repeated launch of a script, whose first run has its identity already, change nothing in the answer.
for(const [name,change,status,expected] of [
 ['the own node',{},'SUCCEEDED','pending'],
 ['another node',{node:{document_id:'doc',workflow_id:'wf',node_id:'other'}},'SUCCEEDED','not_requested'],
 ['a refused launch',{},'NOT_APPLIED','not_requested'],
 ['a script that has run once',{execution:{status:'completed',execution_id:'doc:root:1'}},'SUCCEEDED','completed'],
])test('a launch is recorded for the step of the launched node only: '+name,async()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'node'},workflow_ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const operation={id:'step',deadline:Date.now()+5000,action:{action_key:'node.apply',revision:'1'},
  nodeApply:{node,pending:{phase:'finish'},execution:{status:'not_requested',execution_id:null},...change}};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
  prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked:false},
  ui:{elements:[{tid:'launch',ref:'ui-launch',allowed_actions:['execute_graph_node']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
 const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
  record:async e=>structuredClone(e),wrapMutation:(code,reference)=>({reference}),execute:async code=>typeof code==='string'?{status:'SUCCEEDED',output:structuredClone(state)}
   :{status,operation_id:code.reference.id,action_key:'ui.act',cleanup_complete:true,effect_possible:status==='SUCCEEDED',phase:'preconditions',trace:[],output:{}}});
 await channel.observe({condition:'launch ready',ready:()=>true});
 await channel.act({verb:'execute_graph_node',ref:'ui-launch'}).catch(error=>{if(status==='SUCCEEDED')throw error;});
 assert.equal(operation.nodeApply.execution.status,expected);
 assert.equal(typeof operation.nodeApply.execution.started_at,expected==='pending'?'string':'undefined');
});

const settled=async f=>{for(;;){const job=await f.runtime.waitNodeApply('run',{timeoutMs:5000});if(job.state==='settled')return job;}};
const free=f=>{
 assert.equal(f.launches(),1);assert.equal(f.cancelled(),1);assert.equal(f.runtime.hasUnsettledWork(),false);
 const phases=f.events.map(e=>e.phase==='node_step_prepared'?e.action.verb:e.phase);
 assert.ok(phases.indexOf('node_server_stop_requested')>0&&phases.indexOf('node_server_stop_requested')<phases.indexOf('cancel_process'));
};
for(const [upstream,flicker] of [[false,false],[true,false],[false,true],[true,true]])test('dock_node_stop ends a run whose process is not identified yet'+(upstream?', while a node above it is calculated':'')+(flicker?', though the console is being redrawn':''),async t=>{
 const f=fixture(t,{upstream,flicker});await f.running();
 assert.equal((await f.runtime.stopNodeApply('run')).server_stop_requested,true);
 const {outcome}=await settled(f),result=outcome.output;
 assert.equal(outcome.error.code,'NODE_EXECUTION_CANCELLED',outcome.error.message);assert.equal(outcome.status,'FAILED');assert.equal(outcome.cleanup_complete,true);
 assert.deepEqual(result.execution,{status:'cancelled',execution_id:'doc:root:2',stop_verified:true});
 assert.equal(f.processes().find(p=>p.process_id==='2').progress_state.state,'cancelled');
 assert.equal(result.next_step.original_operation_id,'run');
 free(f);
});

const cancelled=async f=>{
 await f.running();f.runtime.cancelNodeApply('run');const job=await settled(f);
 assert.equal(job.outcome.status,'AMBIGUOUS');assert.equal(job.outcome.output.execution.status,'pending');return job;
};
const release=(f,id)=>f.runtime.recover('run',{strategy:'abandon_operation',recoveryOperationId:id});
test('a release refused because the run goes on names dock_node_stop, not windows to close',async t=>{
 const f=fixture(t);await cancelled(f);
 const refused=await release(f,'release-1');
 assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');assert.match(refused.error.message,/calculation of this node is still running/);
 assert.equal(refused.output.next_step.tool,'dock_node_stop');assert.deepEqual(refused.output.next_step.arguments,{operation_id:'run'});
 assert.equal(refused.output.user_action,undefined);assert.equal(refused.output.ui_blocker,undefined);
 assert.throws(()=>f.runtime.browserRecoveryBasis('run'),/No browser recovery trigger/);
 const inspected=await f.runtime.inspect({operationId:'run'});
 assert.equal(inspected.output.next_steps[0].tool,'dock_node_stop');
 assert.ok(!inspected.output.next_steps.some(step=>['dock_browser_recovery','dock_node_resume'].includes(step.tool)));
 // The run ends by itself: the same release goes through.
 f.complete();const done=await release(f,'release-2');
 assert.equal(done.status,'SUCCEEDED',done.error?.message);assert.equal(done.output.original_outcome.output.execution.status,'unknown');
 assert.equal(f.runtime.hasUnsettledWork(),false);assert.equal(f.cancelled(),0);assert.equal(f.launches(),1);
});
for(const refusedFirst of [false,true])test('dock_node_stop ends the run of a step cancelled before'+(refusedFirst?', after its release was refused':''),async t=>{
 const f=fixture(t);await cancelled(f);
 if(refusedFirst)await release(f,'release-1');
 const {state,outcome}=await f.runtime.stopNodeApply('run');
 assert.equal(state,'settled');assert.equal(outcome.status,'FAILED');assert.equal(outcome.cleanup_complete,true);
 assert.deepEqual(outcome.output.execution,{status:'cancelled',execution_id:'doc:root:2',stop_verified:true});
 assert.equal(outcome.output.checkpoint_kind,'local_node_released');free(f);
 assert.deepEqual((await f.runtime.stopNodeApply('run')).outcome,outcome);assert.equal(f.cancelled(),1);
});
// A step waits ten minutes at most. The run does not end with that wait.
test('dock_node_stop ends the run of a step whose own time is up',async t=>{
 const f=fixture(t,{limit:1500});await f.running();
 const left=(await settled(f)).outcome;assert.equal(left.status,'AMBIGUOUS');assert.equal(left.output.execution.status,'pending');
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.equal(outcome.status,'FAILED');assert.equal(outcome.cleanup_complete,true);assert.equal(outcome.output.execution.status,'cancelled');free(f);
});
test('a cancelled step is never launched again by its continuation',async t=>{
 const f=fixture(t);await cancelled(f);
 try{f.runtime.startNodeApply({operation_id:'run'},{resume:true});await settled(f);}catch{ /* The admission may refuse it at once. */ }
 assert.equal(f.launches(),1);assert.equal(f.runtime.nodeApplyStatus('run').outcome.status,'AMBIGUOUS');
});
for(const [name,options,reason] of [['another launch stands beside it',{foreignGroup:true},/Exactly one new execution group/],
 ['no process of it belongs to the node',{unowned:true},/native-owned execution child/]])
test('a run is not stopped when '+name,async t=>{
 const f=fixture(t,options);await f.running();f.runtime.stopNodeApply('run');
 const {outcome}=await settled(f);assert.equal(outcome.status,'AMBIGUOUS');assert.match(outcome.error.message,reason);
 // The request to stop has ended with the step: a release alone never cancels anything.
 assert.match((await release(f,'release-1')).error.message,/calculation of this node is still running/);
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),error=>reason.test(error.message)&&/not confirmed as stopped.*process console/.test(error.message));
 assert.equal(f.cancelled(),0);assert.equal(f.launches(),1);
 f.complete();
});

// The next step of the same fix: a node below the slow one is changed, and its source, which has not run yet, is run first.
for(const upstream of [false,true])test('a slow source run before an edit is named while it lasts, and dock_node_stop ends it'+(upstream?', while a node above it is calculated':''),async t=>{
 const f=fixture(t,{edit:true,upstream});await f.running();
 const {progress}=compactNodeResult(await f.runtime.waitNodeApply('run',{timeoutMs:200}));
 assert.equal(progress.pending_phase,'target');
 const {started_at,waited_ms,...execution}=progress.execution;
 assert.deepEqual(execution,{status:'pending',execution_id:null,source_node:source});assert.ok(waited_ms>=200&&Date.parse(started_at)<=Date.now());
 f.runtime.stopNodeApply('run');
 const {outcome}=await settled(f);
 assert.match(outcome.error.message,/calculation of the source node «Порядок».*was stopped as asked.*nothing was changed/);
 assert.equal(outcome.status,'FAILED');assert.equal(outcome.cleanup_complete,true);assert.equal(outcome.output.execution.status,'not_requested');
 assert.equal(outcome.output.next_step.original_operation_id,'run');
 free(f);
});

// Live 28.12, three times of three: the source could not be selected, nothing was run, and yet the step ended AMBIGUOUS and
// kept the conversation. Only the process console had been opened and closed by then.
test('a source whose run could not begin ends the edit as not applied, and the next step is accepted',async t=>{
 const f=fixture(t,{edit:true,closed:true});f.runtime.startNodeApply(editRequest);
 const {outcome}=await settled(f);
 assert.deepEqual([outcome.status,outcome.effect_possible,outcome.cleanup_complete],['NOT_APPLIED',false,true],outcome.error.message);
 assert.match(outcome.error.message,/Nothing was created or changed.*NEW operation_id/);
 assert.equal(outcome.output.execution.status,'not_requested');assert.equal(f.launches(),0);
 assert.equal(f.runtime.hasUnsettledWork(),false);assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
});

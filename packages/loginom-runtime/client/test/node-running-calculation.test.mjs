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
// A node that is calculated itself is not locked, only one that waits: the lock alone took such a run for ended.
for(const upstream of [true,false])test('a release refused because the run goes on names dock_node_stop, not windows to close'+(upstream?'':', though the node is not locked'),async t=>{
 const f=fixture(t,{upstream});await cancelled(f);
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
for(const [refusedFirst,upstream] of [[false,true],[true,true],[false,false]])test('dock_node_stop ends the run of a step cancelled before'+(refusedFirst?', after its release was refused':'')+(upstream?'':', though the node is not locked'),async t=>{
 const f=fixture(t,{upstream});await cancelled(f);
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

// The step has left, by its own time or by dock_node_cancel, while the source it had started for an edit goes on.
for(const how of ['cancel','limit'])for(const [refusedFirst,upstream] of [[false,true],[true,true],[true,false]])test('dock_node_stop ends the source run of a step gone by '+how+(refusedFirst?', after its release was refused':'')+(upstream?'':', though the source is not locked'),async t=>{
 const f=fixture(t,{edit:true,upstream,...(how==='limit'?{limit:1500}:{})});await f.running();
 if(how==='cancel')f.runtime.cancelNodeApply('run');
 assert.equal((await settled(f)).outcome.status,'AMBIGUOUS');
 if(refusedFirst){
  const refused=await release(f,'release-1');
  assert.match(refused.error.message,/calculation of the source node «Порядок».*still running/);assert.equal(refused.output.next_step.tool,'dock_node_stop');
  assert.equal((await f.runtime.inspect({operationId:'run'})).output.next_steps[0].tool,'dock_node_stop');
 }
 const {state,outcome}=await f.runtime.stopNodeApply('run');
 assert.equal(state,'settled');assert.deepEqual([outcome.status,outcome.cleanup_complete,outcome.output.execution.status],['FAILED',true,'not_requested']);
 assert.match(outcome.error.message,/calculation of the source node «Порядок».*was stopped as asked.*nothing was changed/);free(f);
});
test('a source run that ended after its step had left is released, and the edit may be repeated',async t=>{
 const f=fixture(t,{edit:true});await f.running();f.runtime.cancelNodeApply('run');await settled(f);f.complete();
 const done=await release(f,'release-1');assert.equal(done.status,'SUCCEEDED',done.error?.message);
 assert.match(done.output.original_outcome.error.message,/source node «Порядок».*has ended.*NEW operation_id/);
 assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);
});
// A deleted node answers nothing, and nothing is calculated for it.
for(const how of ['dock_node_stop','the release','the preparation'])test('a step whose source was deleted by a person is freed by '+how,async t=>{
 const f=fixture(t,{edit:true,upstream:false});await f.running();f.runtime.cancelNodeApply('run');await settled(f);f.complete();f.removeSource();
 if(how==='the preparation')assert.equal(await f.runtime.settleQuietStep('run',f.scheme(),new AbortController().signal,async()=>true),true);
 else{
  const {error}=how==='dock_node_stop'?(await f.runtime.stopNodeApply('run')).outcome:(await release(f,'release-1')).output.original_outcome??{};
  assert.match(error.message,/«Порядок».*no longer in this scenario/);
 }
 assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);
});
// The driver of a script releases neither its launch nor the wait for it.
for(const ended of [false,true])test('dock_node_stop frees a step whose own driver cannot release its launch'+(ended?', also when the run has ended':''),async t=>{
 const f=fixture(t,{limit:1500,phases:['read']});await f.running();
 assert.equal((await settled(f)).outcome.status,'AMBIGUOUS');if(ended)f.complete();
 await assert.rejects(release(f,'release-1'),/dock_node_stop/);
 assert.equal((await f.runtime.inspect({operationId:'run'})).output.next_steps[0].tool,'dock_node_stop');
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.deepEqual([outcome.status,outcome.cleanup_complete,outcome.output.execution.status],['FAILED',true,ended?'unknown':'cancelled']);
 assert.equal(f.runtime.hasUnsettledWork(),false);assert.equal(f.cancelled(),ended?0:1);
});
// A cancelled wait for a script is only paused: no phase is pending, and the step may be continued.
for(const lost of [false,true])test('dock_node_stop ends the run behind a paused wait'+(lost?', and a stop that failed leaves the pause':''),async t=>{
 const f=fixture(t,{phases:['read'],unowned:lost});await cancelled(f);
 const state=f.operation().nodeApply;state.execution_wait={...state.pending,phase:'execute'};state.pending=null;
 if(lost){await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/not confirmed as stopped/);assert.equal(state.pending,null);assert.equal(state.execution_wait.phase,'execute');assert.equal(f.cancelled(),0);f.complete();return;}
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.deepEqual([outcome.status,outcome.output.execution.status],['FAILED','cancelled']);free(f);
});
// The conversation goes on past a stopped step whose scheme is quiet. A run that goes on is not quiet, whatever the locks say.
for(const edit of [false,true])test('a step with a run that goes on is not passed over as quiet'+(edit?': the run of a source':''),async t=>{
 const f=fixture(t,{edit,upstream:false});await f.running();f.runtime.cancelNodeApply('run');await settled(f);
 const pass=()=>f.runtime.settleQuietStep('run',f.scheme(),new AbortController().signal,async()=>true);
 assert.equal(await pass(),false);assert.equal(f.runtime.hasUnsettledWork(),true);
 // The scheme of another scenario does not show the source either, and that is no deletion.
 if(edit)assert.equal(await f.runtime.settleQuietStep('run',{...f.scheme(),workflow_ref:{workflow_id:'other'},nodes:[]},new AbortController().signal,async()=>true),false);
 f.complete();assert.equal(await pass(),true);assert.equal(f.runtime.hasUnsettledWork(),false);
});
// Between the end of the node above and the start of the own one the node is neither locked nor running. An open process console
// still shows its launch; a closed one keeps the list from before the launch (live 29.12), and there only a second look tells.
for(const edit of [false,true])for(const console_ of ['open','closed'])test('a launch that goes on is not taken for ended by one look at its node, the process console '+console_+(edit?': the run of a source':''),async t=>{
 const f=fixture(t,{edit,stale:'before'});await f.running();f.runtime.cancelNodeApply('run');await settled(f);
 const gap=()=>{f.between();if(console_==='closed')setTimeout(()=>f.startOwn(),500);};
 if(console_==='open')f.openConsole();
 gap();assert.match((await release(f,'release-1')).error.message,/still running/);
 gap();assert.equal(await f.runtime.settleQuietStep('run',f.scheme(),new AbortController().signal,async()=>true),false);
 const {outcome}=await f.runtime.stopNodeApply('run');assert.equal(outcome.status,'FAILED');free(f);
});
test('a closed console that still shows the ended launch as running does not hold its step',async t=>{
 const f=fixture(t,{upstream:false,stale:'after'});await f.running();f.runtime.cancelNodeApply('run');await settled(f);f.complete();
 const done=await release(f,'release-1');assert.equal(done.status,'SUCCEEDED',done.error?.message);
 assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);
});
// Sorting, Filter, CrossTable, Excel and others run a node while they prepare its settings, and wait for it without a stop.
test('a run made for the settings of a node is stopped once its step has left',async t=>{
 const f=fixture(t,{upstream:false});await f.running();f.runtime.cancelNodeApply('run');await settled(f);
 const state=f.operation().nodeApply;state.pending.phase='input_mapping';state.execution={status:'not_requested',execution_id:null};
 await assert.rejects(release(f,'release-1'),/dock_node_stop/);
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.deepEqual([outcome.status,outcome.output.execution.status],['FAILED','cancelled']);free(f);
});
test('a stop that such a step cannot follow says how to end its run',async t=>{
 const f=fixture(t,{edit:true,upstream:false});await f.running();delete f.operation().launchedRun.label;
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/dock_node_cancel.*then repeat dock_node_stop/);assert.equal(f.runtime.nodeApplyStatus('run').server_stop_requested,false);
 f.runtime.cancelNodeApply('run');await settled(f);
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.equal(outcome.status,'FAILED');assert.match(outcome.error.message,/a node that this step had to run before its edit was stopped as asked/);free(f);
});
test('dock_node_stop never answers with an old outcome while the run may go on',async t=>{
 const f=fixture(t);await cancelled(f);f.operation().transportUncertain=true;
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/not confirmed as stopped/);assert.equal(f.cancelled(),0);
 f.operation().transportUncertain=false;f.complete();
});
// Loginom keeps a limited history, and a person can delete from it. What is left there may be a later launch of the same node.
for(const [name,empty,keep] of [['its own launch gone',false,false],['its own launch still there',false,true],['no earlier history and its own launch gone',true,false]])
test('a later launch of the same node by a person is never cancelled: '+name,async t=>{
 const f=fixture(t,{upstream:false,...(empty&&{empty})});await cancelled(f);f.complete();f.runAgain({keep});
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/not confirmed as stopped/);assert.equal(f.cancelled(),0);
});
// The number of the launch is known from its step: what else runs by then does not make it ambiguous.
test('a launch identified by its step is stopped although another node was started beside it',async t=>{
 const f=fixture(t,{upstream:false});await f.running();await f.until(()=>f.operation().launchedRun.execution_id);f.otherRuns();
 f.runtime.cancelNodeApply('run');await settled(f);
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.deepEqual(outcome.output.execution,{status:'cancelled',execution_id:'doc:root:2',stop_verified:true});free(f);
 assert.equal(f.processes().find(p=>p.process_id==='3').progress_state.state,'running');
});
// The run ends by itself while it is being stopped.
const once=(f,condition,act)=>{let done=false;f.gestures.push=function(x){Array.prototype.push.call(this,x);if(!done&&condition(x)){done=true;queueMicrotask(act);}return this.length;};};
const consoleOpened=x=>x.startsWith('click')&&x.endsWith('btnProgress'),menuOpened=x=>x.startsWith('right_click ConsoleForm;ProgressForm;colProcess_');
for(const [name,when] of [['as the console opens',consoleOpened],['as its menu opens',menuOpened]])test('a run that ends by itself '+name+' is taken as completed at once',async t=>{
 const f=fixture(t,{upstream:false});await f.running();const from=Date.now();
 once(f,x=>f.launches()===1&&when(x),()=>f.complete());f.runtime.stopNodeApply('run');
 const {outcome}=await settled(f);
 assert.deepEqual([outcome.status,outcome.output.execution.status],['SUCCEEDED','completed'],outcome.error?.message);
 assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);assert.ok(Date.now()-from<8000);
 assert.equal(f.operation().launchedRun,undefined);
});
test('a run whose step has left ends by itself while it is being stopped',async t=>{
 const f=fixture(t,{upstream:false});await cancelled(f);once(f,x=>f.launches()===1&&consoleOpened(x),()=>f.complete());
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.deepEqual([outcome.status,outcome.cleanup_complete,outcome.output.execution.status],['FAILED',true,'unknown']);
 assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);
});
test('the node above ends as the menu of the launch opens: its own calculation is stopped instead',async t=>{
 const f=fixture(t);await f.running();once(f,menuOpened,()=>f.startOwn());f.runtime.stopNodeApply('run');
 const {outcome}=await settled(f);assert.equal(outcome.output.execution.status,'cancelled',outcome.error.message);free(f);
});
test('a second dock_node_stop beside the first is refused and does not disturb it',async t=>{
 const f=fixture(t);await cancelled(f);
 const first=Promise.resolve(f.runtime.stopNodeApply('run'));first.catch(()=>{});await new Promise(r=>setTimeout(r,30));
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/already being stopped/);
 assert.equal((await first).outcome.output.execution.status,'cancelled');free(f);
});
// The gesture of the launch was made, but its receipt proves nothing (live: the lock of the node changed as the scheme was read
// right after Execute), or no reply came at all. The run goes on all the same.
for(const [reply,managed] of [['unproved',false],['foreign',false],['lost',false],['lost',true]])for(const edit of [false,true])test('a launch whose reply is '+reply+' is known, not passed over, and stopped'+(managed?', its late answer collected by the watch of the connection':'')+(edit?': the run of a source':''),async t=>{
 const f=fixture(t,{reply,managed,edit,upstream:false});await f.running();
 const left=(await settled(f)).outcome;assert.equal(left.status,'AMBIGUOUS');if(!edit)assert.equal(left.output.execution.status,'pending');
 assert.equal(await f.runtime.settleQuietStep('run',f.scheme(),new AbortController().signal,async()=>true),false);
 const refused=await release(f,'release-1').catch(error=>({error}));assert.match(refused.error.message,/still running|dock_node_stop/);
 assert.equal((await f.runtime.inspect({operationId:'run'})).output.next_steps[0].tool,'dock_node_stop');
 const {state,outcome}=await f.runtime.stopNodeApply('run');
 assert.equal(state,'settled');assert.deepEqual([outcome.status,outcome.cleanup_complete,outcome.output.execution.status],['FAILED',true,edit?'not_requested':'cancelled']);free(f);
});
for(const [reply,managed] of [['unsent',false],['unsent',true],['refused',true]])test('a launch that never left leaves nothing to stop, and the run of a person goes on: '+reply+(managed?' in the product':''),async t=>{
 const f=fixture(t,{reply,managed,upstream:false});await f.running();assert.equal((await settled(f)).outcome.status,'AMBIGUOUS');f.personRuns();
 const {outcome}=await f.runtime.stopNodeApply('run');
 assert.deepEqual([outcome.status,outcome.cleanup_complete,outcome.output.execution.status],['FAILED',true,'unknown']);
 assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);
});
// Nothing says that Execute was pressed: the next launch of this node may be a person's.
for(const reply of ['unclicked','never','returned'])test('a launch that may not have been made is never stopped by guess, and its step is free once nothing runs: '+reply,async t=>{
 const f=fixture(t,{reply,upstream:false});await f.running();await settled(f);if(reply!=='never')f.personRuns();
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/not confirmed as stopped.*process console/);assert.equal(f.cancelled(),0);
 f.complete();if(reply==='never')return;
 const {outcome}=await f.runtime.stopNodeApply('run');assert.deepEqual([outcome.status,outcome.cleanup_complete],['FAILED',true]);assert.equal(f.runtime.hasUnsettledWork(),false);
});
test('a wizard that did not close after its Execute has launched nothing, and the run of a person goes on',async t=>{
 const f=fixture(t,{reply:'unfinished',upstream:false});await f.running();await settled(f);f.personRuns();
 assert.equal(f.operation().launchedRun,undefined);await Promise.resolve().then(()=>f.runtime.stopNodeApply('run')).catch(()=>{});assert.equal(f.cancelled(),0);f.complete();
});
test('a launch of another node by a person does not hold a step whose own launch is not proved',async t=>{
 const f=fixture(t,{reply:'unclicked',upstream:false});await f.running();await settled(f);f.otherRuns('2');f.openConsole();
 const done=await release(f,'release-1');assert.equal(done.status,'SUCCEEDED',done.error?.message);
 assert.equal(f.runtime.hasUnsettledWork(),false);assert.equal(f.processes().find(p=>p.process_id==='2').progress_state.state,'running');assert.equal(f.cancelled(),0);
});
test('a stop that comes while the end of a source run is being confirmed ends the step before its edit',async t=>{
 const f=fixture(t,{edit:true,upstream:false});await f.running();
 once(f,x=>x.startsWith('show_process_node'),()=>f.runtime.stopNodeApply('run'));f.complete();
 const {outcome}=await settled(f);
 assert.match(outcome.error.message,/source node «Порядок» had just been calculated.*stays calculated.*nothing was changed.*NEW operation_id/);
 assert.deepEqual([outcome.status,outcome.effect_possible,outcome.cleanup_complete],['NOT_APPLIED',false,true]);
 assert.equal(f.launches(),1);assert.equal(f.cancelled(),0);assert.equal(f.runtime.hasUnsettledWork(),false);
});
// The console of a running launch is redrawn all the time: a read that caught it so says nothing about the run.
test('a release asked while the process console is redrawn still finds that the run goes on',async t=>{
 const f=fixture(t,{upstream:false,flicker:true});await cancelled(f);
 for(const id of ['release-1','release-2'])assert.match((await release(f,id)).error.message,/calculation of this node is still running/);
 f.complete();
});
test('a stop waits for a launch that has not returned yet, and one that failed may be asked again',async t=>{
 const f=fixture(t,{upstream:false});await cancelled(f);
 const drivers=f.operation().nodeApplyDrivers,gestures=f.gestures.length;drivers.launchSettled=()=>new Promise(()=>{});
 await assert.rejects(async()=>f.runtime.stopNodeApply('run'),/has not returned yet.*repeat dock_node_stop/);assert.equal(f.gestures.length,gestures);
 drivers.launchSettled=()=>new Promise(resolve=>setTimeout(resolve,300));
 const stop=f.runtime.stopNodeApply('run');await new Promise(resolve=>setTimeout(resolve,150));assert.equal(f.gestures.length,gestures);
 assert.equal((await stop).outcome.output.execution.status,'cancelled');free(f);
});

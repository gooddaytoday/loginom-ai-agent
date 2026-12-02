import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionRuntime } from '../lib/executor.mjs';
import { NodeReleaseBlocked, releasePendingNode, verifyRecoveredPendingNode } from '../lib/node-pending-release.mjs';
import { createBrowserRecovery } from '../lib/browser-recovery.mjs';
import { createSerialGate } from '../lib/clipboard.mjs';
import { buildNodeReadRequest, nodeReadHandler, alignReadSchema } from '../lib/node-read-contract.mjs';
import { actions } from './support/executor-fixture.mjs';
import { compactNodeResult } from '../lib/user-results.mjs';
import { createExcelImportNodeSupport } from '../lib/imports-excel-node.mjs';
import { createJavascriptCodeNodeSupport } from '../lib/javascript-code-node.mjs';
import { createRedactor } from '../lib/redact.mjs';
import { createStepRetry } from '../lib/step-retry.mjs';
import { compactActionResult } from '../lib/user-results.mjs';

const node = { document_id: 'doc', workflow_id: 'wf', node_id: 'new' };
const workflow = { workflow_id: 'wf', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', prefix: 'MF;TF-1', navigation_path: [{ tid: 'path', label: 'Scenario' }] };
const graphOf = () => ({ complete: true, document_id: 'doc', workflow_ref: workflow,
  nodes: [{ ref: node, type: 'imports.text', label: 'Source', position: { x: 320, y: 280 }, inputs: [], outputs: [0] }], links: [], foreign_links: [] });
const request = (id = 'apply', target = { kind: 'new', type: 'imports.text', label: 'Source', position: { x: 320, y: 280 } }) => ({
  operation_id: id, contract_revision: '1.0.0', document_id: 'doc', workflow_ref: workflow, target, inputs: [], mode: 'delimited',
  parameters: {}, mappings: [], finish: 'execute', read: { ports: [], sample_rows: 0, require_exact_numbers: false },
  budgets: { configure_ms: 10000, execute_ms: 10000, total_ms: 30000 } });
const proved = () => ({ verified: true, cleanup_complete: true, effect_possible: true,
  node_context: { ...node, verified: true, surface: 'graph', locked: false }, graph: graphOf(),
  cleanup: { wizard_closed: false, read_view_restored: false, views_returned: false } });
const blocked = () => { throw new NodeReleaseBlocked('A Loginom wizard of this node is open', 'Ask the user to close it with Cancel.'); };

function fixture({ browserRecovery = true, release = blocked, releasePendingPhases, recoveryReleasePending,
  nodeType = 'imports.text', stopPhase = 'finish', probePreparedPage, reopenNodePackage, now, record = e => e } = {}) {
  const calls = [], events = [];
  const graph = { complete: true, document_id: 'doc', workflow_ref: workflow, nodes: [], links: [], foreign_links: [] };
  if(reopenNodePackage)graph.interaction_ready=true;
  const adapter = { observe: async () => { calls.push('graph'); return structuredClone(graph); }, preflight: async () => {},
    positionMatches: (n, p) => JSON.stringify(n.position) === JSON.stringify(p),
    reconcile: async () => ({ verified: true, cleanup_complete: true }),
    mutate: async e => { calls.push(e.kind); if (e.kind === 'create') graph.nodes.push({ ref: node, type: e.parameters.type, label: 'Source',
      position: e.parameters.position, inputs: [], outputs: [0],...(reopenNodePackage?{locked:false}:{}) }); return { status: 'SUCCEEDED', cleanup_complete: true }; } };
  const ok = name => async () => { calls.push(name); return { verified: true, cleanup_complete: true, effect_possible: false }; };
  const state = { release, failFinish: stopPhase === 'finish' };
  const drivers = { verifySource: ok('source'), mapPorts: ok('mapping'), openWizard: ok('open'),
    finish: async mode => {
      calls.push('finish');
      if (state.receipt) state.receiptOptions('apply:finish', 'node.finish', 'signature');
      if (state.failFinish) throw Error('Wizard Done was not confirmed');
      return { verified: true, cleanup_complete: true, mode, effect_possible: true, execution_id: 'exec', execution_started: true };
    },
    waitExecution: async () => ({ verified: true, cleanup_complete: true, status: 'completed', execution_id: 'exec' }),
    readOutput: async () => ({ verified: true, cleanup_complete: true, effect_possible: false, status: 'complete', execution_id: 'exec', evidence_ref: 'e', ports: [] }),
    verifyContinuation: async () => true,
    releasePending: async s => { calls.push('release:' + s.pending.phase); return state.release(s); },
    ...(releasePendingPhases ? { releasePendingPhases } : {}),
    ...(recoveryReleasePending ? { recoveryReleasePending } : {}) };
  const mode = nodeType === 'programming.javascript' ? 'script' : nodeType === 'imports.excel' ? 'xlsx' : 'delimited';
  const handler = { revision: '1', modes: [mode], validate: () => {}, configure: async () => {
    const result = await ok('configure')();
    if (stopPhase === 'configure' && state.receipt) state.receiptOptions('apply:configure', 'node.excel.configure.internal', 'signature');
    if (stopPhase === 'configure') throw Error('Managed source configuration stopped');
    return result;
  } };
  const runtime = createActionRuntime({ pinned: { actions, selectors: new Map(), pins: {} }, allowCandidate: true, browserRecovery, probePreparedPage, reopenNodePackage, now,
    // Only the page receipt ledger is read through this transport.
    execute: async code => {
      if (!state.receipt || !code.includes('receipt_read')) throw Error('Unexpected public transport');
      const receipt = { status: stopPhase === 'configure' ? 'AMBIGUOUS' : 'SUCCEEDED',
        action_key: stopPhase === 'configure' ? 'node.excel.configure.internal' : 'node.finish', action_revision: '1',
        operation_id: 'apply:' + stopPhase, phase: 'verified',
        effect_possible: true, output: {}, error: null, trace: [], cleanup_complete: state.receipt.cleanup };
      if ('operation_id' in state.receipt) receipt.operation_id = state.receipt.operation_id;
      if ('action_key' in state.receipt) receipt.action_key = state.receipt.action_key;
      return { status: 'SUCCEEDED', action_key: 'operation.receipt', action_revision: '1', operation_id: 'apply', phase: 'observed',
        effect_possible: false, error: null, trace: [], output: { state: state.receipt.state ?? 'completed', receipt } };
    },
    nodeTargetAdapterFactory: () => adapter, nodeApplyHandlers: new Map([[nodeType, handler]]),
    nodeApplyDriverFactory: options => {
      state.receiptOptions = options.receiptOptions; state.operation = options.operation; state.readReceipt = options.readReceipt;
      if (nodeType === 'programming.javascript') {
        const js = createJavascriptCodeNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2',redactor:createRedactor()})
          .nodeApplyDriverFactory(options);
        drivers.releasePending = js.releasePending; drivers.releasePendingPhases = js.releasePendingPhases;
      }
      return drivers;
    },
    onRecord: async e => { events.push(e); return record(e); } });
  return { runtime, calls, events, state, request: (id, target) => ({...request(id, target), mode,
    target: {...request(id, target).target, type: nodeType}}) };
}

async function stopAtFinish(f, id = 'apply', target) {
  f.runtime.startNodeApply(f.request(id, target));
  const job = await f.runtime.waitNodeApply(id, { timeoutMs: 1000 });
  assert.equal(job.outcome.status, 'AMBIGUOUS');
  assert.equal(job.outcome.output.pending_phase, 'finish');
  return job;
}

test('terminal Excel configure hands off without cleanup and finishes only after fresh native quiet proof', async () => {
  let wizard = true, observations = 0;
  const channel = { observe: async ({ready}) => {
    observations++;
    const value = {wizard: {status: wizard ? 'observed' : 'absent'},
      prepared_node_context: {...node, verified: true, surface: wizard ? 'wizard' : 'graph', locked: false},
      ui: {dialogs: [], masks: []}};
    if (!ready(value)) throw Error('Node procedure readiness timeout');
    return value;
  }, perform: async () => assert.fail('Recovery verifier must not perform a gesture') };
  const f = fixture({nodeType: 'imports.excel', stopPhase: 'configure',
    release: () => releasePendingNode({operation: f.state.operation, channel, readReceipt: f.state.readReceipt}),
    recoveryReleasePending: () => verifyRecoveredPendingNode({operation: f.state.operation, channel, readReceipt: f.state.readReceipt})});
  f.state.receipt = {cleanup: false};
  f.runtime.startNodeApply(f.request('apply'));
  const job = await f.runtime.waitNodeApply('apply', {timeoutMs: 1000});
  assert.equal(job.outcome.output.pending_phase, 'configure');
  assert.equal(job.outcome.output.execution.status, 'not_requested');
  const graphReads = f.calls.filter(c => c === 'graph').length;
  assert.equal((await f.runtime.recover('apply', {strategy: 'abandon_operation', recoveryOperationId: 'release-1'})).error.code,
    'NODE_RELEASE_REFUSED');
  assert.equal(observations, 0);
  assert.equal(f.calls.filter(c => c === 'graph').length, graphReads);
  const recovery = createBrowserRecovery({enabled: true, gate: createSerialGate(), executor: f.runtime,
    probe: async () => ({ok: true}), record: async event => {f.events.push(event); return event;},
    browser: {callTool: async () => {wizard = false; return {content: [{type: 'text', text: 'Cancelled own wizard'}]};}}});
  const body = reply => JSON.parse(reply.content[0].text);
  assert.equal(body(await recovery.call('dock_browser_recovery', {action: 'start', operation_id: 'apply'})).phase, 'browser');
  assert.deepEqual(f.events.find(e => e.phase === 'browser_recovery_handoff').proof,
    {receipt_id: 'apply:configure', receipt_state: 'completed', cleanup_complete: false});
  const finish = () => recovery.call('dock_browser_recovery', {action: 'finish', operation_id: 'apply', actions_performed: ['Cancelled wizard']});
  const unresolved = body(await finish());
  assert.equal(unresolved.verification.status, 'unresolved');
  assert.equal(unresolved.phase, 'browser');
  assert.equal(f.calls.filter(c => c === 'graph').length, graphReads);
  assert.equal(recovery.refusesDock('dock_node_apply'), true);
  assert.throws(() => f.runtime.startNodeApply(f.request('other')), /Browser recovery holds/);
  assert.equal((await recovery.call('browser_click', {element: 'Cancel', ref: 'cancel'})).isError, undefined);
  const fresh = observations;
  const verified = body(await finish());
  assert.equal(verified.verification.status, 'continuable');
  assert.equal(verified.phase, 'dock');
  assert.equal(observations - fresh, 2);
  assert.equal(f.calls.filter(c => c === 'graph').length - graphReads, 2);
  assert.equal(f.state.receipt.cleanup, false);
  const outcome = f.runtime.nodeApplyStatus('apply').outcome;
  assert.equal(outcome.status, 'FAILED');
  assert.equal(outcome.output.configuration.status, 'unknown');
  assert.equal(outcome.output.execution.status, 'not_requested');
  assert.equal(outcome.output.package_saved, false);
  assert.deepEqual(f.events.find(e => e.phase === 'node_operation_released').receipt.proof.cleanup,
    {wizard_closed: false, read_view_restored: false, views_returned: false});
  const phases = f.events.map(e => e.phase);
  assert.ok(phases.indexOf('browser_recovery_receipt') < phases.indexOf('operation_abandoned'));
  assert.equal(f.calls.filter(c => c === 'configure').length, 1);
  assert.equal(f.calls.includes('finish'), false);
  assert.equal(f.runtime.hasUnsettledWork(), false);
});

test('Excel inherits the recovery-only release verifier without dispatching an uncertain browser call',async()=>{
 const operation={transportUncertain:true,nodeApply:{node,pending:{phase:'configure'},
  request:{document_id:'doc',workflow_ref:workflow}}};
 const drivers=createExcelImportNodeSupport({}).nodeApplyDriverFactory({operation,now:()=>1,
  execute:async()=>assert.fail('Unconfirmed transport cannot read or mutate the browser')});
 await assert.rejects(drivers.recoveryReleasePending(operation.nodeApply),/last browser call has not confirmed completion/);
});

test('a changed document during configure directs the user to the original scenario', async () => {
  const f = fixture({ stopPhase: 'configure', nodeType: 'transform.filter_data', release: () => {
    throw Object.assign(new Error('Pinned browser capability call failed [LOGINOM_IDENTITY_CHANGED]'),
      { code: 'LOGINOM_IDENTITY_CHANGED' });
  } });
  f.runtime.startNodeApply(f.request('apply'));
  const job = await f.runtime.waitNodeApply('apply', { timeoutMs: 1000 });
  assert.equal(job.outcome.output.pending_phase, 'configure');

  const outcome = await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  assert.equal(outcome.error.code, 'NODE_RELEASE_REFUSED');
  assert.equal(outcome.output.original_operation_pending, true);
  assert.match(outcome.output.user_action, /original scenario/i);
  assert.equal(outcome.output.next_step, undefined);
  const inspected = await f.runtime.inspect({ operationId: 'apply' });
  assert.deepEqual(inspected.output.next_steps, []);
  assert.equal(inspected.output.user_action, outcome.output.user_action);
  assert.throws(() => f.runtime.browserRecoveryBasis('apply'), /No browser recovery trigger/);
  assert.equal(f.runtime.hasUnsettledWork(), true);
  assert.equal(f.calls.filter(c => c === 'configure').length, 1);
  assert.equal(f.calls.includes('finish'), false);
});

for (const probe of [{ ok: false, reason: 'prepared document changed' }, { ok: true }]) {
  test('configure with an unconfirmed call retains its gate after a page probe ' + JSON.stringify(probe), async () => {
    const observations = [];
    const f = fixture({ stopPhase: 'configure', nodeType: 'transform.filter_data',
      probePreparedPage: async binding => { observations.push(binding); return probe; } });
    f.runtime.startNodeApply(f.request('apply'));
    const job = await f.runtime.waitNodeApply('apply', { timeoutMs: 1000 });
    assert.equal(job.outcome.output.pending_phase, 'configure');
    f.state.operation.transportUncertain = true;

    const inspected = await f.runtime.inspect({ operationId: 'apply' });
    assert.deepEqual(observations.map(b => b.documentId), ['doc']);
    assert.equal(inspected.output.effect_state, 'unknown');
    const recover = () => f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
    if (probe.ok) {
      assert.equal(inspected.output.user_action, undefined);
      await assert.rejects(recover(), /Release proof unavailable/);
    } else {
      const refused = await recover();
      assert.match(inspected.output.user_action, /original scenario/i);
      assert.equal(refused.output.user_action, inspected.output.user_action);
      assert.equal(refused.output.next_step, undefined);
    }
    assert.equal(f.state.operation.transportUncertain, true);
    assert.equal(f.runtime.hasUnsettledWork(), true);
    assert.equal(f.calls.includes('release:configure'), false);
  });
}

test('T1: a refused release points to browser recovery instead of asking the user', async () => {
  const f = fixture();
  await stopAtFinish(f);
  const refused = await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  assert.equal(refused.error.code, 'NODE_RELEASE_REFUSED');
  assert.equal(refused.output.user_action, undefined);
  assert.equal(refused.output.ui_blocker, 'Ask the user to close it with Cancel.');
  assert.deepEqual(refused.output.next_step.arguments, { action: 'start', operation_id: 'apply' });
  assert.equal(refused.output.next_step.reason, 'NODE_RELEASE_REFUSED');
  // A refused start is the end of this loop: the model must not bounce between release and start.
  assert.match(refused.output.next_step.instruction, /refuses start.*do not repeat dock_operation_recover or start/);
  const advice = (await f.runtime.inspect({ operationId: 'apply' })).output;
  assert.equal(advice.next_steps[0].tool, 'dock_browser_recovery');
  const basis = f.runtime.browserRecoveryBasis('apply');
  assert.equal(basis.reason, 'NODE_RELEASE_REFUSED');
  assert.equal(basis.step.key, 'node|doc|wf|new|finish');
  assert.equal(basis.goal.ui_blocker, 'Ask the user to close it with Cancel.');
});

for(const failPublish of [false,true])test('verified reopened graph releases configure only after publishing references, fail='+failPublish,async()=>{
  let published=0;
  const newWorkflow={...workflow,workflow_id:'new-workflow'};
  const ref={document_id:'new-doc',workflow_ref:newWorkflow};
  const graph={complete:true,interaction_ready:true,...ref,nodes:[],links:[],foreign_links:[]};
  const f=fixture({stopPhase:'configure',nodeType:'transform.filter_data',
    probePreparedPage:async()=>({ok:false,reason:'prepared document changed'}),
    reopenNodePackage:async()=>({first:graph,second:graph,ref,readOnly:false,reloaded:true,
      publish:async recordRelease=>{
        if(failPublish)throw Error('workspace save failed');
        await recordRelease();published++;
      }})});
  f.runtime.startNodeApply(f.request('apply'));
  await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  f.state.operation.transportUncertain=true;
  const inspected=await f.runtime.inspect({operationId:'apply'});
  assert.equal(inspected.output.next_steps[0].tool,'dock_operation_recover');
  assert.equal(published,0);
  const options={strategy:'abandon_operation',recoveryOperationId:'reload-1'};
  const outcome=await f.runtime.recover('apply',options);
  if(failPublish){
    assert.equal(outcome.status,'AMBIGUOUS');
    assert.equal(outcome.output.original_operation_pending,true);
    assert.match(outcome.output.user_action,/original scenario/i);
    assert.equal(f.runtime.hasUnsettledWork(),true);
    assert.equal(f.events.some(event=>event.phase==='operation_abandoned'),false);
    assert.equal(published,0);
    return;
  }
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.goal_verified,false);
  const original=outcome.output.original_outcome.output;
  assert.equal(original.node,null);
  assert.equal(original.configuration.status,'unknown');
  assert.deepEqual(original.warnings,['Unsaved changes made before reloading were lost.']);
  assert.equal(original.next_step.arguments.document_id,'new-doc');
  assert.ok(f.events.some(event=>event.phase==='operation_abandoned'));
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(await f.runtime.recover('apply',options),outcome);
  assert.equal(published,1);
  assert.equal(f.calls.includes('finish'),false);
});

const reloadProbe = { ok: false, reason: 'prepared document changed', reloaded: true };
const loss = 'Unsaved changes made before reloading were lost.';
const retryOptions = id => ({strategy:'abandon_operation',recoveryOperationId:id});

function reopenedGraphReceipt(publish) {
  const ref = {document_id:'reloaded-doc', workflow_ref:{...workflow,workflow_id:'reloaded-wf'}};
  const graph = {complete:true,interaction_ready:true,...ref,nodes:[],links:[],foreign_links:[]};
  return {first:graph,second:structuredClone(graph),ref,readOnly:false,reloaded:true,publish};
}

async function stopForReload(f) {
  f.runtime.startNodeApply(f.request('apply'));
  const job = await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.equal(job.outcome.status,'AMBIGUOUS');
  f.state.operation.transportUncertain=true;
}

for(const stage of ['probe','login','open','manual login required'])test('reload keeps its warning and accepts a later verified login after '+stage,async()=>{
  const controller=new AbortController();
  let attempts=0,published=0,progress;
  const f=fixture({stopPhase:'configure',nodeType:'transform.filter_data',
    probePreparedPage:async()=>reloadProbe,
    reopenNodePackage:async({signal,reload})=>{
      attempts++;
      if(attempts===1){
        progress=reload;
        if(stage!=='probe')reload.timeOrigin=42;
        if(stage==='open'){
          reload.openDispatched=true;
          reload.openOperationId='first-native-open';
        }
        if(stage==='manual login required')return {reason:'RELOAD_LOGIN_UNVERIFIED'};
        controller.abort();
        signal.throwIfAborted();
      }
      assert.equal(reload,progress);
      if(stage==='open')assert.equal(reload.openOperationId,'first-native-open');
      return reopenedGraphReceipt(async record=>{await record();published++;});
    },
  });
  await stopForReload(f);
  const interrupted=await f.runtime.recover('apply',{...retryOptions('interrupted'),signal:controller.signal});
  assert.equal(interrupted.output.original_operation_pending,true);
  assert.equal(interrupted.output.next_step?.tool,'dock_operation_recover');
  if(stage==='manual login required')assert.ok(interrupted.output.user_action.includes(loss));
  else assert.deepEqual(interrupted.output.warnings,[loss]);
  assert.equal(published,0);
  const advice=(await f.runtime.inspect({operationId:'apply'})).output;
  assert.equal(advice.next_steps[0].tool,'dock_operation_recover');
  if(stage==='manual login required')assert.match(advice.user_action,/Sign in to the original Loginom account/);
  else assert.deepEqual(advice.warnings,[loss]);
  const outcome=await f.runtime.recover('apply',retryOptions('manual-login-verified'));
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.original_outcome.output.warnings,[loss]);
  assert.equal(published,1);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.equal(f.calls.filter(call=>call==='configure').length,1);
});

for(const [name,change] of [
  ['wrong node type',{}],
  ['wrong phase',{stopPhase:'finish',nodeType:'transform.filter_data'}],
  ['target did not complete',{nodeType:'transform.filter_data',unverifiedTarget:true}],
  ['probe saw the prepared document',{nodeType:'transform.filter_data',probe:{...reloadProbe,ok:true}}],
  ['probe saw an unrelated change',{nodeType:'transform.filter_data',probe:{...reloadProbe,reason:'storage identity changed'}}],
])test('reload recovery is unavailable for '+name,async()=>{
  let attempted=0;
  const f=fixture({stopPhase:'configure',...change,probePreparedPage:async()=>change.probe??reloadProbe,
    reopenNodePackage:async()=>{attempted++;return reopenedGraphReceipt(async()=>{});}});
  await stopForReload(f);
  if(change.unverifiedTarget)f.state.operation.targetPhase.completed=false;
  const inspection=await f.runtime.inspect({operationId:'apply'});
  assert.equal(inspection.output.next_steps.some(step=>step.tool==='dock_operation_recover'),false);
  if(change.probe||change.stopPhase)await assert.rejects(f.runtime.recover('apply',retryOptions('refused')),/Release proof unavailable/);
  else {
    const refusal=await f.runtime.recover('apply',retryOptions('refused'));
    assert.equal(refusal.output.original_operation_pending,true);
  }
  assert.equal(attempted,0);
});

test('reopened graphs need a stable second read before any release is published',async()=>{
  let published=0,attempts=0;
  const f=fixture({stopPhase:'configure',nodeType:'transform.filter_data',probePreparedPage:async()=>reloadProbe,
    reopenNodePackage:async()=>{
      attempts++;
      const opened=reopenedGraphReceipt(async()=>{published++;});
      opened.second.interaction_ready=false;
      return opened;
    }});
  await stopForReload(f);
  const outcome=await f.runtime.recover('apply',retryOptions('inconsistent'));
  assert.match(outcome.error.message,/REOPENED_GRAPH_UNVERIFIED/);
  assert.equal(outcome.output.original_operation_pending,true);
  assert.ok(outcome.output.user_action.includes(loss));
  assert.equal(published,0);
  assert.equal((await f.runtime.inspect({operationId:'apply'})).output.next_steps.length,0);
  assert.equal(attempts,1);
});

test('reopened graph proof received after the original release deadline stays pending',async()=>{
  let time=Date.now();
  const f=fixture({stopPhase:'configure',nodeType:'transform.filter_data',probePreparedPage:async()=>reloadProbe,
    now:()=>time,reopenNodePackage:async({deadline})=>{
      time=deadline;
      return reopenedGraphReceipt(async()=>assert.fail('late graph proof was published'));
    }});
  await stopForReload(f);
  const outcome=await f.runtime.recover('apply',retryOptions('late'));
  assert.match(outcome.error.message,/REOPENED_GRAPH_UNVERIFIED/);
  assert.equal(outcome.output.original_operation_pending,true);
  assert.equal(f.runtime.hasUnsettledWork(),true);
});

// The CLI has no Check Step State RPC. Its guard is wired like the bridge to the
// real executor; only the native window is a fixture that counts graph reads.
const stepSignal = new AbortController().signal;
const stepReply = value => ({content:[{type:'text',text:JSON.stringify(compactActionResult(value))}]});
const nextSave = {operation_id:'next-save',action_key:'package.save_checkpoint'};
function stepGuard(f, workspace, reads, drift = () => false) {
  return createStepRetry({workspace,
    observe:async scope=>{
      reads.push(scope.document_id);
      return {status:'READY',...scope,modified:drift(),package_ref:{path:'/user/scenario.lgp',persisted:true},
        graph:{...scope,complete:true,interaction_ready:true,nodes:[],links:[],foreign_links:[]}};
    },
    receipt:id=>f.runtime.stepReceipt(id),busy:f.runtime.stepCheckBusy,unsettled:f.runtime.hasUnsettledWork,
    rebound:id=>f.runtime.stepReboundScope(id),
    checkContinuation:(id,signal,graph)=>f.runtime.checkStepContinuation(id,signal,graph),
    settleUnapplied:(id,graph,signal)=>f.runtime.settleUnappliedStep(id,graph,{signal,deadline:Date.now()+6000}),
    confirmedSave:()=>null,label:()=>'Фильтр'});
}

for(const variant of ['reopened','unstable_then_inspected','moved_again','publish_failed'])test('CLI step guard after recovery reopens the saved package: '+variant,async()=>{
  const original={document_id:'doc',workflow_ref:workflow};
  let scope=original,unstable=variant==='unstable_then_inspected';
  const reads=[];
  const opened=reopenedGraphReceipt(async recordRelease=>{
    if(variant==='publish_failed')throw Error('workspace save failed');
    scope=opened.ref;
    await recordRelease();
  });
  const f=fixture({stopPhase:'configure',nodeType:'transform.filter_data',probePreparedPage:async()=>reloadProbe,
    reopenNodePackage:async()=>opened});
  const guard=stepGuard(f,()=>scope,reads,()=>unstable&&reads.length%2===0);
  const args={operation_id:'apply'};
  const admitted=guard.admit('dock_node_apply',args);
  await stopForReload(f);
  await guard.finish('dock_node_apply',args,stepReply(f.runtime.stepReceipt('apply')),admitted.step,stepSignal);
  assert.equal(guard.admit('dock_action_run',nextSave).blocked.operationId,'apply');
  await guard.finish('dock_operation_inspect',args,stepReply(await f.runtime.inspect({operationId:'apply'})),undefined,stepSignal);
  assert.equal(guard.admit('dock_action_run',nextSave).blocked.operationId,'apply');
  assert.deepEqual(reads,[]);
  const recoverArgs={operation_id:'apply',strategy:'abandon_operation',recovery_operation_id:'reload-1'};
  const recovered=await f.runtime.recover('apply',retryOptions(recoverArgs.recovery_operation_id));
  if(variant==='moved_again')scope={document_id:'other-doc',workflow_ref:{...workflow,workflow_id:'other-wf'}};
  const released=await guard.finish('dock_operation_recover',recoverArgs,stepReply(recovered),undefined,stepSignal);
  if(variant==='publish_failed'||variant==='moved_again'){
    assert.equal(recovered.status,variant==='publish_failed'?'AMBIGUOUS':'SUCCEEDED');
    assert.deepEqual(reads,[]);
    assert.equal(guard.admit('dock_action_run',nextSave).blocked.operationId,'apply');
    return;
  }
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.deepEqual(reads,['reloaded-doc','reloaded-doc']);
  if(variant==='unstable_then_inspected'){
    assert.equal(guard.admit('dock_action_run',nextSave).blocked.operationId,'apply');
    unstable=false;
    await guard.finish('dock_operation_inspect',args,stepReply(await f.runtime.inspect({operationId:'apply'})),undefined,stepSignal);
    assert.deepEqual(reads,['reloaded-doc','reloaded-doc','reloaded-doc','reloaded-doc']);
  }else{
    assert.equal(released._meta.loginomFields.step.reason,'partial_effect');
    assert.equal(released._meta.loginomFields.step.retryAvailable,false);
  }
  assert.ok(guard.admit('dock_action_run',nextSave)?.step);
});

test('CLI step guard releases a failure that inspection settles after a refused release journal',async()=>{
  let journalDown=true;
  const f=fixture({release:proved,record:e=>{
    if(journalDown&&e.phase==='operation_abandoned'){journalDown=false;throw Error('Journal unavailable');}
    return e;
  }});
  const scope={document_id:'doc',workflow_ref:workflow},reads=[];
  const guard=stepGuard(f,()=>scope,reads);
  const args={operation_id:'apply'};
  const admitted=guard.admit('dock_node_apply',args);
  await stopAtFinish(f);
  await guard.finish('dock_node_apply',args,stepReply(f.runtime.stepReceipt('apply')),admitted.step,stepSignal);
  const recoverArgs={operation_id:'apply',strategy:'abandon_operation',recovery_operation_id:'release-1'};
  const refused=await f.runtime.recover('apply',retryOptions(recoverArgs.recovery_operation_id));
  assert.equal(refused.status,'AMBIGUOUS');
  await guard.finish('dock_operation_recover',recoverArgs,stepReply(refused),undefined,stepSignal);
  assert.equal(guard.admit('dock_action_run',nextSave).blocked.operationId,'apply');
  // Inspection redelivers the released node and settles the original operation.
  const inspected=await f.runtime.inspect({operationId:'apply'});
  assert.equal(inspected.output.state,'resolved');
  assert.equal(inspected.output.cleanup_confirmed,true);
  assert.deepEqual([inspected.output.outcome.status,inspected.output.outcome.effect_possible,inspected.output.outcome.cleanup_complete],
    ['FAILED',true,true]);
  await assert.rejects(f.runtime.recover('apply',retryOptions('release-2')),/pending operation/);
  const released=await guard.finish('dock_operation_inspect',args,stepReply(inspected),undefined,stepSignal);
  assert.deepEqual(reads,['doc','doc']);
  assert.equal(released._meta.loginomFields.step.reason,'partial_effect');
  assert.equal(released._meta.loginomFields.step.retryAvailable,false);
  assert.ok(guard.admit('dock_action_run',nextSave)?.step);
});

test('without the capability the existing user_action contract is unchanged', async () => {
  const f = fixture({ browserRecovery: false });
  await stopAtFinish(f);
  const refused = await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  assert.equal(refused.output.user_action, 'Ask the user to close it with Cancel.');
  assert.equal(refused.output.next_step, undefined);
  assert.throws(() => f.runtime.browserRecoveryBasis('apply'), /unavailable/);
  assert.equal((await f.runtime.inspect({ operationId: 'apply' })).output.next_steps.some(s => s.tool === 'dock_browser_recovery'), false);
});

test('Dock recovery comes first: an available release is not a trigger', async () => {
  const f = fixture({ release: proved });
  await stopAtFinish(f);
  const advice = (await f.runtime.inspect({ operationId: 'apply' })).output;
  assert.deepEqual(advice.recovery_options, ['abandon_operation']);
  assert.equal(advice.next_steps.some(s => s.tool === 'dock_browser_recovery'), false);
  assert.throws(() => f.runtime.browserRecoveryBasis('apply'), /No browser recovery trigger/);
});

test('T2: a dedicated browser release verifier permits phases outside native release', async () => {
  const f = fixture({ release: blocked, releasePendingPhases: ['read'], recoveryReleasePending: proved });
  await stopAtFinish(f);
  const advice = (await f.runtime.inspect({ operationId: 'apply' })).output;
  assert.deepEqual(advice.recovery_options, []);
  assert.equal(advice.browser_recovery, 'NO_RECOVERY_OPTION');
  assert.equal(advice.next_steps[0].tool, 'dock_browser_recovery');
  assert.equal(f.runtime.browserRecoveryBasis('apply').reason, 'NO_RECOVERY_OPTION');
  const basis = f.runtime.browserRecoveryBasis('apply');
  assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped, true);
  assert.equal((await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,
    attested:{actions_performed:['Returned to graph']}})).status, 'continuable');
  assert.equal(f.calls.some(call => call.startsWith('release:')), false);
});

test('JavaScript finish cannot offer or hand off browser recovery outside its real release phases', async () => {
  const f = fixture({nodeType:'programming.javascript'});
  await stopAtFinish(f);
  const advice = (await f.runtime.inspect({operationId:'apply'})).output;
  assert.deepEqual(advice.recovery_options, []);
  assert.equal(advice.browser_recovery, undefined);
  assert.equal(advice.next_steps.some(step => step.tool === 'dock_browser_recovery'), false);
  assert.throws(() => f.runtime.browserRecoveryBasis('apply'), /No browser recovery trigger/);
  assert.equal(f.calls.some(call => call.startsWith('release:')), false);
  assert.equal(f.runtime.hasUnsettledWork(), true);
  assert.equal(f.runtime.nodeApplyStatus('apply').outcome.output.pending_phase, 'finish');
});

test('JavaScript configure still offers browser recovery after its native release is refused', async () => {
  const f = fixture({nodeType:'programming.javascript',stopPhase:'configure'});
  f.runtime.startNodeApply(f.request('apply'));
  const stopped = await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.equal(stopped.outcome.output.pending_phase,'configure');
  assert.deepEqual((await f.runtime.inspect({operationId:'apply'})).output.recovery_options,['abandon_operation']);
  const refused = await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-1'});
  assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');
  assert.equal(refused.output.next_step.tool,'dock_browser_recovery');
  assert.equal(refused.output.next_step.reason,'NODE_RELEASE_REFUSED');
  assert.equal(f.runtime.browserRecoveryBasis('apply').step.phase,'configure');
});

test('the lease blocks Dock mutations; verification releases on proof and writes a receipt first', async () => {
  const f = fixture();
  await stopAtFinish(f);
  await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  const basis = f.runtime.browserRecoveryBasis('apply');
  const handoff = await f.runtime.browserRecoveryHandoff('apply');
  assert.equal(handoff.stopped, true);
  assert.throws(() => f.runtime.startNodeApply(request('other')), /Browser recovery holds the page/);
  await assert.rejects(f.runtime.run('package.save_checkpoint', { path: '/user/a.lgp', conflict_policy: 'replace' }, { operationId: 's' }),
    /Browser recovery holds the page/);
  assert.equal(f.runtime.nodeApplyStatus('apply').outcome.status, 'AMBIGUOUS');
  assert.equal(f.runtime.hasUnsettledWork(), true);

  // The wizard is still open: verification refuses and the lease stays with the browser phase.
  const unresolved = await f.runtime.verifyBrowserRecovery({ operationId: 'apply', step: basis.step, attested: { actions_performed: ['none'] } });
  assert.equal(unresolved.status, 'unresolved');
  assert.match(unresolved.reason, /wizard/);
  assert.throws(() => f.runtime.startNodeApply(request('other')), /Browser recovery holds the page/);

  f.state.release = proved;
  const verified = await f.runtime.verifyBrowserRecovery({ operationId: 'apply', step: basis.step,
    attested: { actions_performed: ['Clicked Cancel in the wizard'] } });
  assert.equal(verified.status, 'continuable');
  assert.equal(verified.receipt_id, 'apply:br1');
  assert.equal(verified.next_step.tool, 'dock_node_apply');
  assert.match(verified.next_step.instruction, /"kind":"existing"/);
  assert.equal(verified.original_operation.status, 'FAILED');
  const phases = f.events.map(e => e.phase);
  assert.ok(phases.indexOf('browser_recovery_receipt') < phases.lastIndexOf('operation_abandoned'));
  const receipt = f.events.find(e => e.phase === 'browser_recovery_receipt').receipt;
  assert.deepEqual(receipt.attested_by_model, { actions_performed: ['Clicked Cancel in the wizard'] });
  assert.equal(f.runtime.hasUnsettledWork(), false);
  f.runtime.assertPreparationAllowed();
  // Exact redelivery of the original request reports its failure and the linked recovery.
  const redelivered = f.runtime.nodeApplyStatus('apply').outcome.output;
  assert.deepEqual(redelivered.browser_recovery, { receipt_id: 'apply:br1', status: 'continuable',
    facts: ['node_released_on_quiet_graph', 'no_wizard_dialog_or_mask'] });
  assert.equal(compactNodeResult(f.runtime.nodeApplyStatus('apply')).browser_recovery.receipt_id, 'apply:br1');
});

test('T3: the same phase failing again after a recovery is continued through a fresh read of the receipt', async () => {
  const f = fixture();
  await stopAtFinish(f);
  await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  const first = f.runtime.browserRecoveryBasis('apply');
  await f.runtime.browserRecoveryHandoff('apply');
  f.state.release = proved;
  await f.runtime.verifyBrowserRecovery({ operationId: 'apply', step: first.step, attested: { actions_performed: ['Closed wizard'] } });

  // Dock continues over the existing node; the broken finish predicate fails again.
  f.state.release = () => { throw Error('Release verifier unavailable for this surface'); };
  await stopAtFinish(f, 'apply-2', { kind: 'existing', type: 'imports.text', ref: node });
  const advice = (await f.runtime.inspect({ operationId: 'apply-2' })).output;
  assert.equal(advice.browser_recovery, 'REPEATED_PHASE_FAILURE');
  const basis = f.runtime.browserRecoveryBasis('apply-2');
  assert.equal(basis.step.key, first.step.key);
  await f.runtime.browserRecoveryHandoff('apply-2');
  f.state.release = proved;
  const verified = await f.runtime.verifyBrowserRecovery({ operationId: 'apply-2', step: basis.step,
    attested: { actions_performed: ['Completed the wizard and pressed Done'] } });
  assert.equal(verified.next_step.tool, 'dock_node_read');
  assert.match(verified.next_step.instruction, /source_operation_id:"apply-2:br2"/);

  const read = buildNodeReadRequest({ operation_id: 'reread', source_operation_id: 'apply-2:br2' },
    f.events.find(e => e.phase === 'browser_recovery_receipt' && e.receipt.id === 'apply-2:br2').receipt);
  assert.deepEqual(read.parameters, { source_operation_id: 'apply-2:br2', execution_policy: 'existing', observed_schema: true, schemas: [{ port: 0, schema: null }] });
  assert.deepEqual(read.target, { kind: 'existing', type: 'imports.text', ref: node });
  const reader = nodeReadHandler({ revision: '1', modes: ['delimited'] });
  reader.validate(read.parameters, 'read_existing_output', read);
  assert.throws(() => reader.validate({ ...read.parameters, observed_schema: false }, 'read_existing_output', read), /schema/);
});

test('an observed-schema read accepts the fresh schema and still refuses ambiguity', () => {
  const columns = [{ index: 0, name: 'Id', label: 'Id', type: 'integer' }, { index: 1, name: 'Sum', label: 'Sum', type: 'real' }];
  assert.deepEqual(alignReadSchema(columns, null), columns);
  assert.throws(() => alignReadSchema([...columns, { index: 2, name: 'Id', label: 'Id2', type: 'integer' }], null), /ambiguous/);
  assert.throws(() => alignReadSchema([], null), /empty/);
});

test('unconfirmed calls are never a trigger and stop keeps the original gate', async () => {
  const f = fixture();
  await stopAtFinish(f);
  await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  await f.runtime.browserRecoveryHandoff('apply');
  const stopped = await f.runtime.stopBrowserRecovery({ operationId: 'apply' });
  assert.equal(stopped.state, 'retained');
  assert.equal((await f.runtime.inspect({ operationId: 'apply' })).output.state, 'pending');
  assert.throws(() => f.runtime.assertPreparationAllowed(), /uncertain/);
  assert.equal(f.runtime.hasUnsettledWork(), true);
});

function exportFixture() {
  const events = [], reads = [];
  const graph = { complete: true, document_id: 'doc', workflow_ref: workflow, nodes: [], links: [], foreign_links: [] };
  const adapter = { observe: async () => structuredClone(graph), preflight: async () => {},
    positionMatches: (n, p) => JSON.stringify(n.position) === JSON.stringify(p),
    reconcile: async () => ({ verified: true, cleanup_complete: true }),
    mutate: async e => { if (e.kind === 'create') graph.nodes.push({ ref: node, type: e.parameters.type, label: 'Export',
      position: e.parameters.position, inputs: [], outputs: [] }); return { status: 'SUCCEEDED', cleanup_complete: true }; } };
  const ok = async () => ({ verified: true, cleanup_complete: true, effect_possible: false });
  let operationRef;
  const refusal = operationId => Object.assign(Error('Download was not confirmed'), { nodePhaseRefusal: { phase: 'read', status: 'FAILED',
    effect_possible: true, cleanup_complete: true, settings_unchanged: true, verification: 'text_export_read_refused_restored',
    proof: { navigation_only: true, operation_id: operationId, lease_released: true,
      binding: { ...node, execution_id: 'exec', destination: '/user/out.csv', session_id: 'out' },
      restored: { verified: true, cleanup_complete: true, quiet: true, node_context: { ...node, verified: true, surface: 'graph', locked: false } } } } });
  const drivers = { verifySource: ok, mapPorts: ok, openWizard: ok,
    finish: async mode => ({ verified: true, cleanup_complete: true, mode, effect_possible: true, execution_id: 'exec', execution_started: true }),
    waitExecution: async () => ({ verified: true, cleanup_complete: true, status: 'completed', execution_id: 'exec' }),
    readOutput: async () => { operationRef.cleanupConfirmed = true; throw refusal(operationRef.id); },
    verifyContinuation: async () => true,
    releasePending: async () => { throw Error('not used'); },
    recoveryReadExport: async state => { reads.push(state.node.node_id);
      return { artifact_id: 'file-1', destination: '/user/out.csv', bytes: 42, sha256: 'a'.repeat(64), execution_id: 'exec' }; } };
  const handler = { revision: '1', fileOutput: true, modes: ['delimited'], validate: () => {}, configure: ok };
  const runtime = createActionRuntime({ pinned: { actions, selectors: new Map(), pins: {} }, allowCandidate: true, browserRecovery: true,
    execute: async () => { throw Error('Unexpected public transport'); },
    nodeTargetAdapterFactory: () => adapter, nodeApplyHandlers: new Map([['exports.text', handler]]),
    nodeApplyDriverFactory: ({ operation }) => { operationRef = operation; return drivers; },
    onRecord: async e => { events.push(e); return e; } });
  return { runtime, events, reads };
}

test('T4: an unconfirmed export download is recovered by a verified re-read without a new export', async () => {
  const { runtime, reads } = exportFixture();
  runtime.startNodeApply({ ...request('export'), target: { kind: 'new', type: 'exports.text', label: 'Export', position: { x: 320, y: 280 } } });
  const job = await runtime.waitNodeApply('export', { timeoutMs: 1000 });
  assert.equal(job.outcome.status, 'FAILED', JSON.stringify(job.outcome.error));
  assert.equal(job.outcome.output.next_step.tool, 'dock_browser_recovery');
  assert.equal(job.outcome.output.next_step.alternative_next_step.tool, 'dock_action_run');
  const basis = runtime.browserRecoveryBasis('export');
  assert.equal(basis.reason, 'EXPORT_DOWNLOAD_UNCONFIRMED');
  assert.equal((await runtime.browserRecoveryHandoff('export')).stopped, true);
  const verified = await runtime.verifyBrowserRecovery({ operationId: 'export', step: basis.step, attested: { actions_performed: ['Closed a dialog'] } });
  assert.equal(verified.status, 'completed');
  assert.deepEqual(verified.facts, ['export_file_storage_row_observed', 'export_file_bytes_verified']);
  assert.equal(verified.file_artifacts[0].sha256, 'a'.repeat(64));
  assert.deepEqual(reads, ['new']);
  assert.throws(() => runtime.browserRecoveryBasis('export'), /No browser recovery trigger/);
  const settled = runtime.nodeApplyStatus('export').outcome;
  assert.equal(settled.status, 'FAILED');
  assert.equal(settled.output.browser_recovery.file_artifacts[0].sha256, 'a'.repeat(64));
  assert.equal(settled.output.next_step.tool, 'dock_action_run');
});

test('handoff proves callback completion independently from UI cleanup', async () => {
  for (const cleanup of [false, true]) {
    const f = fixture();
    f.state.receipt = { cleanup };
    await stopAtFinish(f);
    await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
    const handoff = await f.runtime.browserRecoveryHandoff('apply');
    assert.equal(handoff.stopped, true, JSON.stringify(handoff));
    assert.equal(handoff.proof.cleanup_complete, cleanup);
  }
});

for (const identity of [{ operation_id: null }, { operation_id: 'foreign:step' }, { action_key: 'foreign.action' }]) {
  test('handoff refuses a cleaned-up receipt with a missing or foreign identity: ' + JSON.stringify(identity), async () => {
    const f = fixture();
    f.state.receipt = { cleanup: true, ...identity };
    await stopAtFinish(f);
    await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
    await assert.rejects(f.runtime.browserRecoveryHandoff('apply'), /different identity/);
    assert.equal(f.runtime.hasUnsettledWork(), true);
    assert.throws(() => f.runtime.assertPreparationAllowed(), /pending|uncertain/);
  });
}

test('terminal Excel configure cannot hand off an unsettled, foreign or transport-uncertain receipt', async () => {
  for (const fault of [{state: 'running'}, {state: 'unknown'}, {state: 'missing'}, {state: 'identity_mismatch'},
    {operation_id: null}, {operation_id: 'foreign:configure'}, {action_key: 'foreign.action'}, {transportUncertain: true}]) {
    const f = fixture({nodeType: 'imports.excel', stopPhase: 'configure'});
    f.state.receipt = {cleanup: false, ...fault};
    f.runtime.startNodeApply(f.request('apply'));
    await f.runtime.waitNodeApply('apply', {timeoutMs: 1000});
    await f.runtime.recover('apply', {strategy: 'abandon_operation', recoveryOperationId: 'release-1'});
    f.state.operation.transportUncertain = fault.transportUncertain === true;
    const reads = f.calls.filter(c => c === 'graph').length;
    const result = await f.runtime.browserRecoveryHandoff('apply').catch(error => ({stopped: false, reason: error.message}));
    assert.equal(result.stopped, false, JSON.stringify(fault));
    await assert.rejects(f.runtime.verifyBrowserRecovery({operationId: 'apply', step: {}, attested: {}}), /lease/);
    assert.equal(f.calls.filter(c => c === 'graph').length, reads);
    assert.equal(f.runtime.hasUnsettledWork(), true);
  }
});

test('an unknown recovery action outcome keeps Dock mutations blocked after stop', async () => {
  const f = fixture();
  await stopAtFinish(f);
  await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  await f.runtime.browserRecoveryHandoff('apply');
  const stopped = await f.runtime.stopBrowserRecovery({ operationId: 'apply', uncertain: true });
  assert.equal(stopped.state, 'retained_uncertain');
  assert.throws(() => f.runtime.startNodeApply(request('other')), /Browser recovery holds the page/);
  assert.equal(f.runtime.hasUnsettledWork(), true);
});

test('T4: a later export to the same file leaves the earlier download unconfirmed', async () => {
  const first = exportFixture();
  const target = { kind: 'new', type: 'exports.text', label: 'Export', position: { x: 320, y: 280 } };
  first.runtime.startNodeApply({ ...request('export'), target });
  assert.equal((await first.runtime.waitNodeApply('export', { timeoutMs: 1000 })).outcome.output.next_step.tool, 'dock_browser_recovery');
  // Another export to the same destination follows (its read is refused too, but it ran).
  first.runtime.startNodeApply({ ...request('export-2'), target: { kind: 'existing', type: 'exports.text', label: 'Export', ref: node } });
  const second = await first.runtime.waitNodeApply('export-2', { timeoutMs: 1000 });
  // The later export settled on its own; only the destination overlap ends eligibility.
  assert.equal(second.outcome.status, 'FAILED');
  assert.throws(() => first.runtime.browserRecoveryBasis('export'), /No browser recovery trigger/);
  assert.deepEqual(first.reads, []);
});

test('a release gesture with an unconfirmed browser call reports an unknown verification outcome', async () => {
  const f = fixture();
  await stopAtFinish(f);
  await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  const basis = f.runtime.browserRecoveryBasis('apply');
  await f.runtime.browserRecoveryHandoff('apply');
  f.state.release = () => { f.state.operation.transportUncertain = true; throw Error('Cancel click timed out'); };
  const verified = await f.runtime.verifyBrowserRecovery({ operationId: 'apply', step: basis.step, attested: { actions_performed: ['Clicked'] } });
  assert.equal(verified.status, 'unresolved');
  assert.equal(verified.uncertain, true);
});

test('a release whose own gesture receipt lacks cleanup is unknown even without a transport error', async () => {
  for (const cleanup of [false, true]) {
    const f = fixture();
    await stopAtFinish(f);
    await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
    const basis = f.runtime.browserRecoveryBasis('apply');
    await f.runtime.browserRecoveryHandoff('apply');
    // The release closes a dialog through its own receipt, then refuses on the next check.
    f.state.receipt = { cleanup };
    f.state.release = () => { f.state.receiptOptions('apply:finish', 'node.finish', 'signature-2'); throw Error('Graph is not quiet'); };
    const verified = await f.runtime.verifyBrowserRecovery({ operationId: 'apply', step: basis.step, attested: { actions_performed: ['Clicked'] } });
    assert.equal(verified.status, 'unresolved');
    assert.equal(verified.uncertain, !cleanup, 'cleanup ' + cleanup);
  }
});

test('a refusal before any release gesture stays a settled unresolved result', async () => {
  const f = fixture();
  await stopAtFinish(f);
  await f.runtime.recover('apply', { strategy: 'abandon_operation', recoveryOperationId: 'release-1' });
  const basis = f.runtime.browserRecoveryBasis('apply');
  await f.runtime.browserRecoveryHandoff('apply');
  const verified = await f.runtime.verifyBrowserRecovery({ operationId: 'apply', step: basis.step, attested: { actions_performed: ['Looked'] } });
  assert.equal(verified.status, 'unresolved');
  assert.equal(verified.uncertain, false);
});

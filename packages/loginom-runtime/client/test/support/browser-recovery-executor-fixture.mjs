import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { NodeReleaseBlocked } from '../../lib/node-pending-release.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { createBrowserRecovery } from '../../lib/browser-recovery.mjs';
import { createSerialGate } from '../../lib/clipboard.mjs';
import { dispatchNodeApi } from '../../lib/node-api.mjs';
import { nodeResultReply } from '../../lib/node-result-reply.mjs';
import { actions } from './executor-fixture.mjs';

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
  nodeType = 'imports.text', stopPhase = 'finish', probePreparedPage, reopenNodePackage, provenLoss, closeLostWorkspace, now, record = e => e } = {}) {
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
      if (state.acceptExecute && mode === 'execute') state.acceptExecute(state.operation.id);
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
    if (stopPhase === 'configure') throw Object.assign(Error('Managed source configuration stopped'), { receipt: { status: 'AMBIGUOUS' } });
    return result;
  } };
  const runtime = createActionRuntime({ pinned: { actions, selectors: new Map(), pins: {} }, allowCandidate: true, browserRecovery, probePreparedPage, reopenNodePackage, provenLoss, closeLostWorkspace, now,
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
      if (options.operation.parameters.mode === 'read_existing_output' && state.readDriver) return { ...drivers, ...state.readDriver(options.operation) };
      if (nodeType === 'programming.javascript') {
        const js = createJavascriptCodeNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2',redactor:createRedactor()})
          .nodeApplyDriverFactory(options);
        drivers.releasePending = js.releasePending; drivers.releasePendingPhases = js.releasePendingPhases;
      }
      return drivers;
    },
    onRecord: async e => { events.push(e); return record(e); } });
  return { runtime, calls, events, state, drivers, request: (id, target) => ({...request(id, target), mode,
    target: {...request(id, target).target, type: nodeType}}) };
}

async function stopAtFinish(f, id = 'apply', target) {
  f.runtime.startNodeApply(f.request(id, target));
  const job = await f.runtime.waitNodeApply(id, { timeoutMs: 1000 });
  assert.equal(job.outcome.status, 'AMBIGUOUS');
  assert.equal(job.outcome.output.pending_phase, 'finish');
  return job;
}

export { node, workflow, graphOf, request, proved, blocked, fixture, stopAtFinish };

export async function finishBrowserRecoveryAndRead() {
  const f = fixture()
  await stopAtFinish(f)
  await f.runtime.recover("apply", { strategy: "abandon_operation", recoveryOperationId: "release-1" })
  const first = f.runtime.browserRecoveryBasis("apply")
  await f.runtime.browserRecoveryHandoff("apply")
  f.state.release = proved
  await f.runtime.verifyBrowserRecovery({ operationId: "apply", step: first.step, attested: { actions_performed: ["Closed wizard"] } })

  f.state.release = () => { throw new Error("Release verifier unavailable for this surface") }
  const input = { operation_id: "apply-2" }
  const stopped = await stopAtFinish(f, input.operation_id, { kind: "existing", type: "imports.text", ref: node })
  assert.equal(f.runtime.browserRecoveryBasis(input.operation_id).reason, "REPEATED_PHASE_FAILURE")
  const browser = createBrowserRecovery({
    enabled: true, gate: createSerialGate(), executor: f.runtime, probe: async () => ({ ok: true }),
    record: async (event) => event,
  })
  const start = { ...input, action: "start" }
  await browser.call("dock_browser_recovery", start)
  assert.equal(browser.unsettled() || f.runtime.hasUnsettledWork(), true)
  f.state.release = proved
  const finish = { ...input, action: "finish", actions_performed: ["Completed the wizard"] }
  const finished = await browser.call("dock_browser_recovery", finish)
  const result = JSON.parse(finished.content[0].text)
  assert.equal(result.phase, "dock")
  assert.equal(result.verification.status, "continuable")
  assert.equal(result.verification.next_step.tool, "dock_node_read")
  const read = { operation_id: "read-recovered", source_operation_id: result.verification.receipt_id }
  f.drivers.finishGraph = async mode => ({ verified: true, cleanup_complete: true, mode, settings_applied: false,
    execution_started: false, execution_id: 'exec' });
  f.drivers.readOutput = async () => ({ verified: true, cleanup_complete: true, effect_possible: false,
    status: 'complete', execution_id: 'exec', evidence_ref: 'e',
    ports: [{ port: 0, fresh: true, row_count: 0, sample: [], schema: [{ index: 0, name: 'Id', type: 'integer' }] }] });
  await dispatchNodeApi(f.runtime, "dock_node_read", read)
  const readResult = await f.runtime.waitNodeApply(read.operation_id, { timeoutMs: 1000 })
  assert.equal(readResult.outcome.status, "SUCCEEDED", JSON.stringify(readResult.outcome.error))
  const receipts = [
    { name: "dock_node_wait", input, reply: nodeResultReply(stopped, { userProfile: true }) },
    { name: "dock_browser_recovery", input: finish, reply: finished },
    { name: "dock_node_wait", input: read, reply: nodeResultReply(readResult, { userProfile: true }) },
  ]
  return { receipts, unsettledWork: browser.unsettled() || f.runtime.hasUnsettledWork() };
}

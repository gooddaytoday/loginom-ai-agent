import {nodeResultReply} from './node-result-reply.mjs';
import {boundedUserToolReply} from './user-response-budget.mjs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { catalogStartup, readCatalog, combineCatalogs, connectRemote, selectToolGroups } from './catalog.mjs';
import { makeClipboardCode, runClipboardTransfer, createSerialGate, clipboardTool } from './clipboard.mjs';
import { createSkillLoader, prepareTool } from './skill.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import { openArchive } from './archive.mjs';
import { diagnoseConnection } from './diagnostics.mjs';
import { actionDescribeTool, pinActionCatalog, assertCatalogTarget, validateActionParameters, BUNDLED_CATALOG_RELEASES } from './action-catalog.mjs';
import { ACTION_KEYS } from './capability-registry.mjs';
import { createActionRuntime, parseCapabilityResult, redactStudioForLog } from './executor.mjs';
import {createCandidateNodeSupport} from './node-support.mjs';
import {NODE_ADD_ONLY_MODE,NODE_TYPES} from './node-contracts.mjs';
import {NODE_READ_MODE} from './node-read-contract.mjs';
import {readGraph} from './node-target-browser.mjs';
import {isNodeApiTool,dispatchNodeApi} from './node-api.mjs';
import { makeWorkspacePrepareCode, makeWorkspaceStepCode, parseWorkspacePreparation, prepareWorkspaceSession, requirePreparedWorkspace, workspaceObserveTool, packageReadOnlyAdvice } from './workspace.mjs';
import { makeBrowserGeometryCode, parseBrowserGeometry } from './browser-geometry.mjs';
import { createExecutionJournal } from './execution-journal.mjs';
import {createRedactor} from './redact.mjs';
import {javascriptSourceReceiptSchema} from './javascript-source-read-schema.mjs';
import {javascriptContextReceiptSchema} from './javascript-context-read.mjs';
import { createRecoveryContext } from './recovery-context.mjs';
import { outcomeVerification } from './outcome-verification.mjs';
import { createHostArtifactAdmission, codexInputIdentity } from './host-artifacts.mjs';
import { compactActionResult, compactNodeRequestFailure, userResultSchema, compactKnowledgeBundle } from './user-results.mjs';
import { recordLocalDiagnostics } from './local-diagnostics.mjs';
import { createUserWorkflowBindings, userNodeTool, userActionTool, userActionInventory, userActionKeys } from './user-workflow.mjs';
import { makePackageCleanupCode, makeFailedOpenCleanupCode, parseFailedOpenBinding, parsePackageCleanupResult } from './package-cleanup.mjs';
import {makeSavedPackageStateCode,parseSavedPackageState,readSavedPackageState,savedPackageStateAdvice} from './package-persistence.mjs';
import { createStorageBinding, requireStorageDestination, withStorageIdentity,isServerDownloadTool } from './storage-policy.mjs';
import {STUDIO_OPS, findStudioOp, withConnectedStudio} from './studio-ops/registry.mjs';
import { createBrowserRecovery, makeRecoveryPageProbeCode, parseRecoveryPageProbe } from './browser-recovery.mjs';
import {runtimeCallTimeout} from '../../src/call-timeout.mjs';

const packageMutationActions = new Set([
  ...ACTION_KEYS.filter(key=>!userActionKeys.includes(key)),
  ...STUDIO_OPS.filter(op => op.mutates_package !== false).map(op=>op.action.action_key).filter(key=>!['module.scenario.open','package.open_url','storage.copy','scenario.preview'].includes(key)),
  'node.delete','ui.act',
]);

function isVerifiedConnectionFailure(actionKey, outcome) {
  if (outcome.status !== 'FAILED' || outcome.output?.deactivated_for_edit !== true) return false;
  const code = outcome.error?.code;
  if (actionKey === 'connection.postgres')
    return ['POSTGRES_VALIDATION_FAILED', 'POSTGRES_PASSWORD_PROMPT_REQUIRED'].includes(code);
  if (actionKey === 'connection.mysql')
    return ['MYSQL_CONNECT_TEST_FAILED', 'MYSQL_PASSWORD_SAVE_DISABLED', 'MYSQL_FIELD_DISABLED', 'MYSQL_UNSAFE_ADDRESS', 'MYSQL_POOL_MODE_REQUIRED', 'MYSQL_PATH_UNCONFIRMED', 'MYSQL_PASSWORD_EDIT_UNAVAILABLE'].includes(code);
  return actionKey === 'connection.warehouse' && [
    'WAREHOUSE_PASSWORD_PROMPT_REQUIRED', 'WAREHOUSE_CONNECT_TEST_FAILED',
  ].includes(code);
}

function isVerifiedVisualizerCardFailure(actionKey, outcome) {
  return actionKey === 'visualizer.card' && outcome.status === 'FAILED'
    && ['card_created', 'snapshot_unavailable'].includes(outcome.phase)
    && ['VISUALIZER_COLUMN_UNAVAILABLE', 'VISUALIZER_QUALITY_UNAVAILABLE',
      'VISUALIZER_TABLE_UNAVAILABLE', 'VISUALIZER_PAGE_OUT_OF_RANGE'].includes(outcome.error?.code);
}

function isVerifiedWizardPreviewFailure(actionKey, outcome) {
  return actionKey === 'visualizer.table.wizard_preview' && outcome.status === 'FAILED'
    && outcome.output?.returned_to_scenario === true
    && outcome.output?.wizard_open === false
    && outcome.output?.preview_open === false
    && ['WIZARD_PREVIEW_UNAVAILABLE', 'WIZARD_PREVIEW_INVALID',
      'WIZARD_PREVIEW_COLUMN_UNAVAILABLE', 'WIZARD_PREVIEW_COLUMN_AMBIGUOUS',
      'WIZARD_PREVIEW_ERROR'].includes(outcome.error?.code);
}

function packageMutationReceipt(event) {
  if(event.phase==='node_target_checkpoint'){
    const graph=event.target_state;
    return graph?.move_mismatch?.id??graph?.receipts?.at(-1)?.id;
  }
  const {receipt,outcome,parameters}=event;
  if(event.action_key==='node.apply' && receipt?.status==='verified' && receipt.effect_possible===true
    && ((['input_mapping','output_mapping'].includes(receipt.phase)
      &&(receipt.value?.mapping_changes!==0||receipt.value?.variable_mappings?.length>0))||receipt.value?.settings_applied===true
      || (['node_finish','finish','materialization_start'].includes(receipt.phase)
        &&receipt.value?.execution_id&&receipt.value?.execution_started!==false)))
    return receipt.receipt_id;
  if(!outcome||outcome.operation_id!==event.operation_id
    ||outcome.effect_possible!==true||outcome.cleanup_complete!==true)return;
  if(isVerifiedConnectionFailure(event.action_key,outcome)||isVerifiedVisualizerCardFailure(event.action_key,outcome)
    ||isVerifiedWizardPreviewFailure(event.action_key,outcome))return outcome.operation_id;
  if(outcome.status!=='SUCCEEDED')return;
  if(packageMutationActions.has(event.action_key))return outcome.operation_id;
  if(event.action_key==='node.apply'&&parameters?.finish&&parameters.finish!=='close'
    &&(parameters.mode!==NODE_READ_MODE||parameters.finish==='execute'))return outcome.operation_id;
}

function refusedNavigationFor(prepared, request, ready, sessionId) {
  const state = prepared?.state;
  const ref = request?.workflow_ref;
  return ready && prepared?.attempted === true && request?.intent === 'existing_workflow' && request.graph_navigation
    && prepared.operation_id === request.operation_id && state?.operation_id === request.operation_id
    && state.session_id === sessionId && state.status === 'NOT_READY' && state.phase === 'graph_navigation'
    && state.authenticated === true && state.created_draft === false
    && state.effect_possible === false && prepared.effect_possible === false && state.verification_required !== true
    && ref?.document_id === ready.document_id
    && ['workflow_id','tab_tid','prefix'].every(key => ref[key] === ready.workflow_ref[key])
    && JSON.stringify(ref.navigation_path) === JSON.stringify(ready.workflow_ref.navigation_path);
}

function matchesOpenedPackage(opened, state, sessionId) {
  return opened && state?.status === 'READY' && state.package_ref?.persisted === true
    && opened.document_id === state.document_id && opened.loginom_account === state.loginom_account
    && opened.session_id === sessionId && state.session_id === sessionId
    && opened.package_ref.path === state.package_ref.path;
}

function openedPackageKey(state) {
  return JSON.stringify([state?.document_id, state?.navigation_origin_tab_tid ?? state?.package_tab_tid
    ?? state?.workflow_ref?.tab_tid, state?.package_ref?.path]);
}

function refusedNavigationBeforeClick(state, request) {
  // A failed selection click can also leave an empty trace. Require Playwright's trial evidence.
  if (state.verification_required !== false || state.connection_restore !== undefined
    || !Array.isArray(state.trace)
    || !/^locator\.click: Timeout \d+ms exceeded\.\nCall log:\n/.test(state.reason)
    || !/^(?:\x1b\[2m)?  - attempting click action \(trial run\)(?:\x1b\[22m)?$/m.test(state.reason)) return false;
  if (state.trace.length === 0) return true;
  const [entry] = state.trace;
  return state.trace.length === 1 && request.graph_navigation.direction === 'enter'
    && entry?.event === 'graph_navigation_prepared' && entry.direction === 'enter'
    && typeof entry.control_tid === 'string' && entry.control_tid.startsWith(request.workflow_ref.prefix + ';Graph;')
    && entry.control_tid.endsWith(';GenericEnterLabel;Label');
}

function originalOpenSession({sessionId, documentId, account, packagePath, tabTid, origin, loginomBuild}, operationId) {
  const prep=globalThis.__loginomDockPreparationV1, open=prep?.receipts?.get(operationId);
  const app=globalThis.bg?.app, main=app?.Application?.FInstance?.FMainForm;
  const map=main?.FMapTree, connection=map?.FServerConnection;
  const owner=open?.stepSession, request=JSON.parse(open?.request??'null');
  return location.origin===origin && app?.Version===loginomBuild && prep?.document===document && prep.id===documentId
    && ['verified','superseded'].includes(open?.phase) && !prep.stepActivation && !prep.connectionGuard?.get(sessionId)?.pending
    && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    && request?.session===sessionId && request.intent==='open_package' && request.packagePath===packagePath
    && open.tab?.getAttribute('data-tid')===tabTid && document.contains(open.tab)
    && owner?.account===account && connection?.UserName===account && connection.Connected===true && !main.FReconnecting
    && connection.Session && owner.connection===connection && owner.nativeSession===connection.Session
    && owner.remote===connection.FRemoteSession && owner.local===connection.FSession
    && map.PackageNodes?.Count===1 && map.PackageNodes.Items(0)===open.packageNode
    && map.HasRunningNodes()===false && open.packageNode.HasRunningNodes()===false;
}

function reservedEntryForOpen(operationId, {id, request, controlTid}) {
  const {session, ref, navigation} = request;
  const prep = globalThis.__loginomDockPreparationV1;
  const open = prep.receipts.get(operationId), receipt = prep.receipts.get(id);
  const receipts = [...prep.receipts.values()];
  if (receipt?.phase !== 'reserved' || receipt.request !== JSON.stringify(request)
    || receipt.navigationStarted !== undefined || receipt.navigationReturnStarted !== undefined
    || receipts.some(entry => entry.navigationSource && !['verified','superseded'].includes(entry.phase)
      && (entry.phase !== 'reserved' || entry.navigationStarted !== undefined || entry.navigationReturnStarted !== undefined))) return false;
  const source = receipt.navigationSource, owner = open.stepSession, sourceSession = source?.stepSession;
  const path = JSON.stringify(ref.navigation_path);
  if (source?.phase !== 'verified' || !receipts.includes(source)
    || source.workflowId !== ref.workflow_id || source.packageNode !== open.packageNode || source.tab !== open.tab
    || JSON.parse(source.request ?? 'null')?.session !== session || JSON.stringify(source.crumbs) !== path
    || !sourceSession || !['account','connection','nativeSession','remote','local'].every(key => sourceSession[key] === owner[key])) return false;

  const app = globalThis.bg.app, main = app.Application.FInstance.FMainForm;
  const card = main.Items.Workspace.getActiveTab();
  let workflow, packageNode;
  for (let node = card?.Controller?.Node?.data?.node, depth = 0; node && depth < 32; node = node.ParentNode, depth++) {
    if (node instanceof app.PackageTreeNode) { packageNode = node; break; }
    if (!workflow && node instanceof app.WorkFlowTreeNode) workflow = node;
  }
  const model = card?.Controller?.FController, graph = model?.FDiagram?.FmxGraph;
  const exact = tid => [...document.querySelectorAll('[data-tid=' + JSON.stringify(tid) + ']')];
  const tabs = exact(ref.tab_tid), roots = exact(ref.prefix + ';ModelForm;cmpDiagram');
  if (!workflow || workflow !== source.nodeTargetWorkflowNode || packageNode !== open.packageNode || !(model instanceof app.ModelForm)
    || tabs.length !== 1 || tabs[0] !== source.tab || !source.tab.classList.contains('x-tab-active')
    || roots.length !== 1 || roots[0] !== graph?.container || graph !== receipt.navigationGraph) return false;
  const crumbs = [...document.querySelectorAll('[data-tid^=' + JSON.stringify(ref.prefix + ';cnrNaviMode;b.s_') + ']')]
    .map(el => ({tid:el.getAttribute('data-tid'),label:el.textContent.trim()}));
  if (JSON.stringify(crumbs) !== path) return false;

  const node = receipt.navigationOwner, label = receipt.navigationControl;
  const nodes = model.FDiagram.FNodes?.FCollection;
  if (!Array.isArray(nodes) || nodes.length > 200 || !node || node.FGuid !== navigation.node_ref.node_id
    || node.FGuid !== receipt.navigationOwnerGuid || node.data !== receipt.navigationOwnerData
    || nodes.filter(entry => entry.FGuid === node.FGuid).length !== 1 || !nodes.includes(node)
    || node.FIconCls !== 'bg-vendor-icon-modelgeneric' || !label || label !== node.FEnterLabel
    || label.parent !== node || label.FCell?.parent !== node.FCell) return false;
  const body = graph.view.getState(node.FCell)?.shape?.node;
  const controls = exact(controlTid);
  return body && graph.container.contains(body) && body.getAttribute('data-tid') + ';GenericEnterLabel;Label' === controlTid
    && controls.length === 1 && controls[0] === graph.view.getState(label.FCell)?.text?.node;
}

function repreparedDraftSession({sessionId, account, tabTid}, operationId) {
  const prep = globalThis.__loginomDockPreparationV1;
  const receipt = prep?.receipts?.get(operationId);
  const request = JSON.parse(receipt?.request ?? 'null');
  const main = globalThis.bg?.app?.Application?.FInstance?.FMainForm;
  const map = main?.FMapTree, connection = map?.FServerConnection, owner = receipt?.stepSession;
  return receipt?.phase === 'verified' && request?.session === sessionId && request.intent === 'existing_workflow'
    && !prep.stepActivation && !prep.connectionGuard?.get(sessionId)?.pending
    && receipt.navigationOriginTabTid === tabTid && receipt.tab?.isConnected
    && receipt.tab.getAttribute('data-tid') === request.workflowRef?.tab_tid
    && map?.PackageNodes?.Count === 1 && receipt.packageNode === map.PackageNodes.Items(0)
    && !!connection?.Session && connection.Connected === true && !main.FReconnecting
    && owner?.account === account && connection.UserName === account
    && owner.connection === connection && owner.nativeSession === connection.Session
    && owner.remote === connection.FRemoteSession && owner.local === connection.FSession;
}

function withCleanupPreparation(code, operationId, checkSession, reason, reservation = null) {
  return `async page=>{
    let first=true;
    return (${code})({
      locator:page.locator.bind(page), waitForFunction:page.waitForFunction.bind(page), waitForTimeout:page.waitForTimeout.bind(page),
      evaluate(callback, args){
        if(!first)return page.evaluate(callback,args);
        first=false;
        // Verify the preparation in the same evaluation that captures the cleanup session.
        const begin=Function('return ({args,operationId,reason,reservation})=>{'
          + 'if(!args?.options || !('+${JSON.stringify(checkSession.toString())}+')(args.options,operationId))'
          + 'return {reason};'
          + 'if(reservation && !('+${JSON.stringify(reservedEntryForOpen.toString())}+')(operationId,reservation))'
          + 'return {reason:"NAVIGATION_RESERVATION_UNCONFIRMED"};'
          + 'return ('+callback.toString()+')(args);}')();
        return page.evaluate(begin,{args,operationId:${JSON.stringify(operationId)},reason:${JSON.stringify(reason)},reservation:${JSON.stringify(reservation)}});
      },
    });
  }`;
}

// Keep the runtime receipt byte-for-byte meaningful to reconciliation/journal
// consumers; recovery advice is a separate MCP content block, never an effect.
export function actionReply(outcome, { observe = false, userProfile = false } = {}) {
  // A rejected observation/action did not start a browser effect. The known
  // worker remains in control; do not turn ordinary waiting into recovery.
  if(userProfile&&outcome.request_rejected===true&&outcome.output?.active_node_job?.state==='running'
    &&typeof outcome.output.active_node_job.operation_id==='string'&&outcome.output.active_node_job.operation_id){
    const result=compactNodeRequestFailure(outcome);
    return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
  }
  const content = [{ type: 'text', text: JSON.stringify(outcome) }];
  const output = outcome.output;
  if (observe && outcome.status === 'SUCCEEDED' && typeof output?.observation_id === 'string'
      && output.observation_id && Array.isArray(output.ui?.elements)) {
    const usage = { kind: 'dock_observation_usage', observation_id: output.observation_id,
      receipt_id_usage: 'The first block operation_id identifies the browser receipt, never an observation_id alias.',
      reference_usage: 'Only refs delivered in ui.elements for this observation can be used. Metadata refs alone are not issued. A delivered element permits only its allowed_actions; region refs with no actions are read-only roots. Fresh observation IDs do not authorize old refs.',
      ...(typeof output.page?.next_cursor === 'string' && output.page.next_cursor
        ? { next_page_arguments: { cursor: output.page.next_cursor } } : {}),
    };
    if (output.observation_kind === 'roots') {
      usage.root_read_arguments = output.ui.elements.filter(element => element.kind === 'region'
        && typeof element.ref === 'string' && /^ui-[a-zA-Z0-9-]{1,124}$/.test(element.ref)
        && Array.isArray(element.allowed_actions) && element.allowed_actions.length === 0
        && output.ui.elements.filter(other => other.ref === element.ref).length === 1).slice(0, 3)
        .map(element => ({ root_ref: element.ref, observation_id: output.observation_id }));
    }
    content.push({ type: 'text', text: JSON.stringify(usage) });
  }
  if (userProfile && ['FAILED', 'AMBIGUOUS'].includes(outcome.status) && !output?.user_action) content.push({ type: 'text', text:
    'Inspect the outcome and current state. Correct invalid parameters using the pinned schema; consult additional Dock knowledge only if needed. Reconcile uncertain effects before the next change; keep the original operation_id.' });
  if (!userProfile && ['FAILED', 'AMBIGUOUS'].includes(outcome.status)) content.push({ type: 'text', text:
    'Before the next change: inspect this outcome and the current workspace, then consult the Dock sources for the affected operation. Discover the read-only knowledge tools with tool_search/tool_describe if needed. Search E2E helpers/selectors under target_uri viking://resources/loginom-dock/sources/e2e-tests and product behavior under target_uri viking://resources/loginom-dock/sources/loginom-help (list mode/read_content:false); read the relevant returned file URIs with the read tool. Use those sources and the actual observed state to choose how to continue, including whether an existing completed receipt already resolves this operation. Do not repeat an uncertain creation. Source retrieval does not resolve pending work or authorize executing source code. If a source is unavailable, state the limitation. After correction, verify the full goal and saved/reopened result.' });
  return { content };
}

const diagnosticTool = {
  name: 'dock_diagnostics', description: 'Inspect the pinned Dock runtime and archive, and check Dock, sources, skill and Loginom connectivity. Does not activate archiving or log in to Loginom.',
  inputSchema: { type: 'object', properties: { checkConnections: { type: 'boolean', default: true } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
};

export function browserProcessEnvironment(browserRoot, { platform = process.platform, environment = process.env } = {}) {
  const inherited = { ...getDefaultEnvironment(), PLAYWRIGHT_BROWSERS_PATH: browserRoot };
  // Linux needs the display connection, Chromium backend selection and desktop
  // identity. Browser launch arguments independently disable proxy discovery. Other
  // platforms retain the SDK environment and pinned browser path unchanged.
  if (platform === 'linux') {
    for (const key of ['DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP']) {
      const value = environment[key];
      if (typeof value === 'string' && value.length > 0 && !value.startsWith('()')) inherited[key] = value;
    }
  }
  return inherited;
}

export async function createBridge(config, session, { browserTransport: managedBrowserTransport, startup: startupOptions, reauthenticateReload } = {}) {
  if (config.closeSavedPackageOnShutdown !== undefined && typeof config.closeSavedPackageOnShutdown !== 'boolean'
      || config.closeSavedPackageOnShutdown === true && config.acceptanceCleanupPackage)
    throw Error('Invalid private saved-package cleanup policy');
  const normalCleanup = config.closeSavedPackageOnShutdown === true;
  if (config.bundledCatalog !== undefined && typeof config.bundledCatalog !== 'boolean'
      || config.bundledCatalog === true && config.mode !== 'executor-replay')
    throw Error('Invalid bundled action catalog policy');
  // Browser recovery leases the managed user-v1 page only; other modes keep their own browser contract.
  if (config.browserRecovery !== undefined && typeof config.browserRecovery !== 'boolean'
      || config.browserRecovery === true && (config.mode !== 'executor-replay' || config.resultProfile !== 'user-v1'
        || !managedBrowserTransport))
    throw Error('Invalid private browser recovery policy');
  const admitHostArtifacts = createHostArtifactAdmission(config, session);
  const userProfile = config.resultProfile === 'user-v1';
  const userWorkflows = createUserWorkflowBindings();
  let nativeStepDocument=null;
  let userBundleDelivered = false;
  // Identity of a READY new draft whose user-v1 reply this bridge refused.
  let undeliveredDraft = null;
  const logResult = async (tool, result) => {
    if (!userProfile || session.metadata.workspaceReady !== true) return;
    // The source receipt is delivered only to the caller. A diagnostics copy
    // would retain exact executable text outside the owned source-read record.
    if(tool==='dock_node_read'&&['source','context'].includes(result?.kind))return;
    try { await recordLocalDiagnostics(config.stateDir, 'dock:' + session.metadata.sessionId,
      [{ event: 'tool.full_result', tool_name: tool, dock_session_id: session.metadata.sessionId, host_pid: process.pid,
        result: redactStudioForLog(result) }],
      { knownSecrets: [config.apiKey] }); }
    catch { session.metadata.localDiagnosticsIncomplete = true; }
  };
  let remote;
  const browser = new Client({ name: 'loginom-dock-browser', version: session.metadata.client });
  const remoteTransport = () => new StreamableHTTPClientTransport(new URL(config.endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${config.apiKey}` }, redirect: 'error' },
  });
  const browserTransport = managedBrowserTransport ?? new StdioClientTransport({
    command: process.execPath,
    args: [session.browserCli, '--config', session.browserConfig],
    env: browserProcessEnvironment(session.browserRoot),
    cwd: session.directory, stderr: 'pipe',
  });
  // The pinned SDK emits transport.onclose from the child-process 'close'
  // event. Protocol.connect chains any existing callback, so install ours first.
  let browserProcessTerminated = false, resolveBrowserExit;
  const browserExited = new Promise(resolve => { resolveBrowserExit = resolve; });
  browserTransport.onclose = () => { browserProcessTerminated = true; resolveBrowserExit(); };
  const awaitBrowserExit = async () => {
    if (browserProcessTerminated) return;
    let timer;
    try { await Promise.race([browserExited, new Promise(resolve => { timer = setTimeout(resolve, 1000); })]); }
    finally { clearTimeout(timer); }
  };
  // Browser stderr may contain page details; never persist or forward it to logs.
  browserTransport.stderr?.on('data', () => {});
  const closeClients = () => Promise.allSettled([remote?.close(), browser.close()]);
  const browserGate = createSerialGate();
  const heldLeases = new Set();
  const savedPackages = new Map();
  const saveAdmissions = new Map();
  let packageSequence=0;
  let lastSavedPackage = null;
  const mutationOrder = new Map(), mutationReceipts = new Set();
  const storageNavigationOps = new Map();
  const directUiActOps = new Set();
  const uncertainOperations = new Map();
  const ownedOpens = new Map();
  let ownedOpenedPackage = null;
  let ownedUnsavedDraft = null;
  let refusedOpenedNavigation = null;
  // Save As closes the package and reopens it in a new tab. Until a new
  // preparation, the original receipt no longer owns that tab for cleanup.
  let reopenedSave = null;
  let closing, shutdownStarted = false;
  const skill = createSkillLoader({ resources: config.resources });
  let clipboardUncertain = false;
  let actionRuntime = null;
  let pinnedActions = null;
  let recoveryContext = null;
  const redactor=createRedactor([config.apiKey]);
  const recordExecution = createExecutionJournal({ directory: session.directory,
    metadata: session.metadata, redactor });
  // Node jobs can complete during shutdown after their tool call has returned.
  // Count each verified effect once, including effects recovered by inspection.
  const recordActionExecution = normalCleanup ? async event => {
    const recorded=await recordExecution(event);
    const storageNavParent = event.action_key === 'ui.act' && typeof event.operation_id === 'string'
      && !directUiActOps.has(event.operation_id)
      ? event.operation_id.match(/^(.+):nav[1-9]\d*$/)?.[1] : null;
    const storageNavState = storageNavParent ? storageNavigationOps.get(storageNavParent) : null;
    const readOnlyStorageNav = !!storageNavState && event.outcome?.operation_id === event.operation_id
      && event.outcome.action_key === 'ui.act' && event.outcome.status === 'SUCCEEDED'
      && event.outcome.cleanup_complete === true;
    if (readOnlyStorageNav) storageNavState.stepped = true;
    const receipt = readOnlyStorageNav ? undefined : packageMutationReceipt(event);
    const documentId=event.target_state?.last_graph?.document_id ?? event.parameters?.document_id
      ?? event.checkpoint?.documentId ?? event.checkpoint?.document_id ?? session.metadata.workspacePreparation?.state?.document_id;
    if(receipt&&documentId&&!mutationReceipts.has(receipt)){
      mutationReceipts.add(receipt);
      mutationOrder.set(documentId,packageSequence++);
    }
    const {outcome}=event;
    const operationId=event.phase==='recovery_completed'?event.parameters?.original_operation_id:event.operation_id;
    if(documentId&&operationId&&outcome?.operation_id===operationId&&outcome.action_key===event.action_key){
      const {configuration,execution,pending_phase,released_phase}=outcome.output??{};
      // Releasing an interrupted wizard opening verifies its cleanup before
      // configuration or execution ran. The retained settings were never read.
      const openingReleased=outcome.phase==='node_released'&&released_phase==='open'&&execution?.status==='not_requested';
      const unknown=outcome.status==='AMBIGUOUS'||['unknown','pending'].includes(execution?.status)
        ||configuration?.status==='unknown'&&!openingReleased;
      const verifiedNodeFailure=event.action_key==='node.apply'&&outcome.status==='FAILED'
        &&(pending_phase===null||execution?.failure_verified===true||execution?.stop_verified===true);
      const verifiedMissingShareTarget=event.action_key==='package.open_url'&&outcome.status==='FAILED'
        &&outcome.error?.code==='SHARE_TARGET_NOT_FOUND';
      const confirmed=outcome.cleanup_complete===true&&(outcome.status==='SUCCEEDED'||outcome.effect_possible===false
        ||verifiedNodeFailure||verifiedMissingShareTarget||isVerifiedConnectionFailure(event.action_key,outcome)
        ||isVerifiedVisualizerCardFailure(event.action_key,outcome)||isVerifiedWizardPreviewFailure(event.action_key,outcome));
      if(unknown||outcome.effect_possible===true&&!confirmed){
        if(!uncertainOperations.has(operationId))
          uncertainOperations.set(operationId,{documentId,sequence:packageSequence++});
      }else if(confirmed)uncertainOperations.delete(operationId);
    }
    return recorded;
  } : recordExecution;
  const startup = catalogStartup(startupOptions);
  const probePreparedPage = async (binding, { signal } = {}) => {
    const response = await browser.callTool({ name: 'browser_run_code_unsafe',
      arguments: { code: makeRecoveryPageProbeCode(binding) } }, undefined, { timeout: 15000, signal });
    return parseRecoveryPageProbe(response, binding);
  };
  const reopenNodePackage = async ({ documentId, signal, deadline, reload = {}, saveWorkspace }) => {
    const previous=session.metadata.workspacePreparation?.state, binding=session.metadata.storageBinding;
    if(previous?.status!=='READY'||previous.document_id!==documentId||binding?.document_id!==documentId
      ||previous.loginom_account!==binding.loginom_account||binding.origin!==new URL(config.loginomUrl).origin)
      return {reason:'ORIGINAL_WORKSPACE_UNVERIFIED'};
    const path=lastSavedPackage?.document_id===documentId?lastSavedPackage.path
      :previous.package_ref?.persisted===true?previous.package_ref.path:null;
    if(!path)return {reason:'ORIGINAL_SAVED_PATH_UNVERIFIED'};
    requireStorageDestination(path,config.storageDirectories,'packages');
    const authenticated=await reauthenticateReload({origin:binding.origin,account:binding.loginom_account,
      packagePath:path,signal,deadline,reload}).catch(error=>{signal?.throwIfAborted();return false;});
    if(!authenticated)return {reason:'RELOAD_LOGIN_UNVERIFIED'};
    signal?.throwIfAborted();
    const request={operation_id:reload.openOperationId??='reload-'+randomUUID(),intent:'open_package',package_path:path,workflow_ref:null};
    const remaining=()=>Math.max(1,deadline-Date.now());
    const prepare=makeWorkspacePrepareCode({loginomUrl:config.loginomUrl,compatibility:pinnedActions.compatibility,
      operationId:request.operation_id,sessionId:session.metadata.sessionId,intent:request.intent,packagePath:path,
      recoveryAccount:binding.loginom_account,recoverOnly:reload.openDispatched===true,timeoutMs:remaining()});
    reload.openDispatched=true;
    let reopenedNativeStepDocument=null;
    const opened=parseWorkspacePreparation(await browser.callTool({name:'browser_run_code_unsafe',
      arguments:{code:prepare}},undefined,{timeout:remaining()+1000,signal}),document=>{reopenedNativeStepDocument=document;});
    if(opened.status!=='READY'||opened.document_id===documentId||opened.loginom_account!==binding.loginom_account
      ||opened.package_ref?.path!==path||typeof opened.package_ref.read_only!=='boolean')
      return {reloaded:true,reason:'ORIGINAL_SAVED_PACKAGE_OPEN_UNVERIFIED'};
    assertCatalogTarget(pinnedActions,opened.target);
    const ref={document_id:opened.document_id,workflow_ref:opened.workflow_ref};
    const graphOptions={request:ref,origin:binding.origin,build:binding.loginom_build,types:NODE_TYPES,
      reopened:{path,account:binding.loginom_account,read_only:opened.package_ref.read_only}};
    const packageOptions={sessionId:session.metadata.sessionId,documentId:opened.document_id,
      origin:binding.origin,loginomBuild:binding.loginom_build,account:binding.loginom_account,packagePath:path,
      reloadOperationId:request.operation_id,expectedReadOnly:opened.package_ref.read_only};
    const read=async()=>{
      signal?.throwIfAborted();
      const code=`async page=>{
        const graph=await (${readGraph.toString()})(page,${JSON.stringify(graphOptions)});
        const {modified}=await page.evaluate(${readSavedPackageState.toString()},${JSON.stringify(packageOptions)});
        return {status:'SUCCEEDED',action_key:'workspace.reload_graph',action_revision:'1',
          operation_id:${JSON.stringify(request.operation_id)},phase:'observed',effect_possible:false,error:null,trace:[],
          output:{...graph,package_modified:modified}};
      }`;
      const result=parseCapabilityResult(await browser.callTool({name:'browser_run_code_unsafe',
        arguments:{code}},undefined,{timeout:remaining(),signal}),{redactor});
      const {package_modified,...graph}=result.output??{};
      if(typeof package_modified!=='boolean')throw Error('Reopened package modified state unavailable');
      return {modified:package_modified,graph};
    };
    let first, second;
    try{
      first=await read();
      if(first.modified)return {reloaded:true,reason:'REOPENED_PACKAGE_DIRTY'};
      second=await read();
      if(second.modified)return {reloaded:true,reason:'REOPENED_PACKAGE_DIRTY'};
    }
    catch{signal?.throwIfAborted();return {reloaded:true,reason:'REOPENED_GRAPH_UNAVAILABLE'};}
    return {reloaded:true,first:first.graph,second:second.graph,ref,readOnly:opened.package_ref.read_only,async publish(recordRelease){
      signal?.throwIfAborted();
      const keys=['workspacePreparation','workspaceReady','targetIdentity','workflowRef','storageBinding'];
      const old=Object.fromEntries(keys.map(key=>[key,session.metadata[key]]));
      const storageBinding=createStorageBinding({sessionId:session.metadata.sessionId,origin:binding.origin,
        build:binding.loginom_build,documentId:opened.document_id,account:binding.loginom_account,directories:config.storageDirectories});
      Object.assign(session.metadata,{storageBinding,workspaceReady:true,targetIdentity:opened.target,workflowRef:opened.workflow_ref,
        workspacePreparation:{identity:JSON.stringify(request),operation_id:request.operation_id,attempted:true,
          effect_possible:opened.effect_possible,state:opened}});
      try{await saveWorkspace();await recordRelease();}
      catch(error){
        Object.assign(session.metadata,old);
        await saveWorkspace().catch(()=>{});
        throw error;
      }
      lastSavedPackage=null;
      // The new document was verified with only the reopened package.
      ownedOpens.clear();
      ownedOpenedPackage=opened;
      ownedOpens.set(openedPackageKey(ownedOpenedPackage),ownedOpenedPackage);
      reopenedSave=null;
      ownedUnsavedDraft=null;
      nativeStepDocument=reopenedNativeStepDocument;
      userWorkflows.remember(opened);
    }};
  };
  try {
    // The product ships Loginom Help and the action catalog; only diagnostic Dock setups name a knowledge endpoint.
    const connections = await Promise.allSettled([...(config.endpoint ? [connectRemote(() => ({ client: new Client({ name: 'loginom-dock', version: session.metadata.client }), transport: remoteTransport() }), { startup }).then(client => { remote = client; })] : []), browser.connect(browserTransport)]);
    const failed = connections.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    const [remoteTools, browserTools] = await Promise.all([remote ? readCatalog(remote, { startup }) : [], readCatalog(browser)]);
    if (!browserTools.some(tool => tool.name === 'browser_run_code_unsafe')) {
      throw new Error('The pinned browser runtime lacks the verified clipboard execution tool');
    }
    if (['executor-preview', 'executor-replay'].includes(config.mode)) {
      const replay = config.mode === 'executor-replay';
      const pinned = await pinActionCatalog(remote, { startup, runtimeIdentity: session.metadata, ...(replay ? {
        manifestUri: config.actionManifestUri, manifestSha256: config.actionManifestSha256, allowCandidate: true,
        ...(config.bundledCatalog === true ? { releases: BUNDLED_CATALOG_RELEASES } : {}),
      } : {}) });
      pinnedActions = pinned;
      recoveryContext = createRecoveryContext({ remote, pinned, knownSecrets: [config.apiKey] });
      Object.assign(session.metadata, pinned.pins);
      actionRuntime = createActionRuntime({ pinned,
        cacheDirectory:join(session.directory,'server-cache'),
        ...(replay?createCandidateNodeSupport({targetOrigin:config.loginomUrl?new URL(config.loginomUrl).origin:undefined,targetBuild:pinned.compatibility?.loginom_build,storageDirectories:config.storageDirectories,redactor}):{}),
        getStorageBinding: () => session.metadata.storageBinding ?? null,
        studioWorkspace: {metadata:session.metadata, loginomUrl:config.loginomUrl, requireStorageBinding:!!config.storageDirectories,
          remember:state=>userWorkflows.remember(state), save:()=>session.save(catalog),
          onDraftPackageReplaced:state=>{
            if(!normalCleanup)return;
            // The replacement receipt proves this is the only open package.
            ownedOpens.clear();
            ownedOpenedPackage=structuredClone(state);
            ownedOpens.set(openedPackageKey(ownedOpenedPackage),ownedOpenedPackage);
            ownedUnsavedDraft=null;
            lastSavedPackage=null;
            reopenedSave=null;
          }},
        getPreparationReceipt: operationId => {
          const preparation=session.metadata.workspacePreparation;
          return operationId===preparation?.operation_id&&session.metadata.workspaceReady===true
            &&preparation.state?.status==='READY'&&preparation.state.operation_id===operationId?preparation.state:null;
        },
        getNodeContractPins: () => ({...pinned.pins, skillRevision:session.metadata.skillRevision, loginomProfile:session.metadata.targetIdentity ?? pinned.compatibility}),
        artifactStore:session.artifactStore, allowCandidate: replay, onRecord:recordActionExecution, redactor,
        browserRecovery: config.browserRecovery === true && userProfile,
        ...(userProfile ? { probePreparedPage } : {}),
        ...(userProfile && config.storageDirectories && reauthenticateReload ? {
          reopenNodePackage: input => reopenNodePackage({...input,saveWorkspace:()=>session.save(catalog)}),
        } : {}),
        targetOrigin: config.loginomUrl ? new URL(config.loginomUrl).origin : undefined, execute: async (code, { onPendingReconnect, studioConnection, ...options } = {}) => {
        if (studioConnection !== undefined && !['in-receipt', 'observe', 'storage-identity'].includes(studioConnection))
          throw Error(`Unknown Studio connection guard: ${studioConnection}`);
        const response = await browser.callTool({ name: 'browser_run_code_unsafe', arguments: {
          code: !config.storageDirectories || studioConnection==='in-receipt' ? code
            : studioConnection==='observe' ? withConnectedStudio(code, session.metadata.storageBinding)
            : withStorageIdentity(code, session.metadata.storageBinding, options.storageSession, onPendingReconnect),
        } }, undefined, options);
        try{return parseCapabilityResult(response,{redactor});}
        catch(error){
          if(error.message==='Pinned browser capability returned no typed result'){
            const cause=redactor.text(error.cause?.message??'');
            await recordExecution({phase:'browser_capability_untyped',
              cause:Buffer.from(cause).subarray(0,2048).toString().replace(/�$/, '')});
          }
          throw error;
        }
      } });
    }
    const groups = selectToolGroups(config.mode ?? 'classic', {
      remoteTools:remoteTools.filter(tool=>!findStudioOp(tool.name)), browserTools:browserTools.filter(tool=>!findStudioOp(tool.name)),
      commonLocalTools: [diagnosticTool, clipboardTool, prepareTool],
      executorLocalTools: [diagnosticTool, prepareTool, workspaceObserveTool, ...(actionRuntime?.tools ?? [])],
    });
    const enabledStudioOps = actionRuntime ? STUDIO_OPS.filter(op => op.enabled({userProfile, config})) : [];
    if (userProfile) {
      groups.remote=groups.remote.filter(tool=>['find','search','read','grep','glob','list','tree'].includes(tool.name));
      groups.local=groups.local.filter(tool=>!['dock_ui_action','dock_artifact_upload','dock_artifact_verify'].includes(tool.name))
        .map(tool=>isNodeApiTool(tool.name)?{...userNodeTool(tool),outputSchema:tool.name==='dock_node_read'
          ?{type:'object',properties:{...userResultSchema.properties,...javascriptSourceReceiptSchema.properties,
              ...javascriptContextReceiptSchema.properties,kind:{enum:['source','context']},
              // Context receipts require cleanup, but a running job/refusal may retain it.
              cleanup_complete:userResultSchema.properties.cleanup_complete},
            additionalProperties:false,oneOf:[userResultSchema,javascriptSourceReceiptSchema,javascriptContextReceiptSchema]}:userResultSchema}:isServerDownloadTool(tool.name)?{...tool,outputSchema:userResultSchema}:userActionTool(tool));
    }
    groups.local.push(...enabledStudioOps.map(op => op.tool));
    const catalog = combineCatalogs(groups);
    const describeTool=catalog.tools.find(tool=>tool.name==='dock_action_describe');
    if (actionRuntime) {
      catalog.routes.set('dock_action_describe', 'action');
      catalog.routes.set('dock_action_run', 'action');
      catalog.routes.set('dock_workspace_observe', 'action');
      for (const name of ['dock_operation_inspect', 'dock_operation_recover', 'dock_ui_action', 'dock_artifact_upload', 'dock_artifact_verify'])
        if(catalog.tools.some(t=>t.name===name))catalog.routes.set(name,'action');
      for(const tool of actionRuntime.tools.filter(tool=>isNodeApiTool(tool.name)))catalog.routes.set(tool.name,'action');
      for(const tool of actionRuntime.tools.filter(tool=>isServerDownloadTool(tool.name)))catalog.routes.set(tool.name,'action');
      for (const op of enabledStudioOps) catalog.routes.set(op.tool.name, 'action');
    }
    await session.save(catalog);
    // The recovery lease is a temporary part of the catalog outside its hashed static tools.
    // T4 for saves: a confirmed Save whose package state could not be read. The
    // runtime rereads path and dirty state itself after the model's browser work.
    const saveRecoveries = new Map();
    const readSavedState = async save => {
      const prepared = session.metadata.workspacePreparation?.state;
      const options = { sessionId: session.metadata.sessionId, documentId: prepared?.document_id,
        account: prepared?.loginom_account ?? config.replayLoginUser, packagePath: save.path,
        loginomUrl: config.loginomUrl, loginomBuild: session.metadata.targetIdentity.loginom_build };
      const response = await browser.callTool({ name: 'browser_run_code_unsafe',
        arguments: { code: makeSavedPackageStateCode(options) } }, undefined, { timeout: 15000 });
      return parseSavedPackageState(response, options);
    };
    const recoveryExecutor = actionRuntime && {
      browserRecoveryBasis(operationId) {
        const save = saveRecoveries.get(operationId);
        if (!save) return actionRuntime.browserRecoveryBasis(operationId);
        if (actionRuntime.hasUnsettledWork()) throw new Error('Another Dock operation is unsettled; resolve it before browser recovery');
        return { reason: 'SAVE_STATE_UNCONFIRMED', step: { key: ['save', save.document_id, save.path].join('|'), kind: 'save',
          document_id: save.document_id, path: save.path }, goal: { package_path: save.path,
          required_result: 'The save receipt is valid, but the open package state could not be read. Remove what blocks the '
            + 'scenario (dialogs, masks, notifications) and return to the saved package graph. Do not save or change the package.' } };
      },
      async browserRecoveryHandoff(operationId) {
        if (!saveRecoveries.has(operationId)) return actionRuntime.browserRecoveryHandoff(operationId);
        return actionRuntime.hasUnsettledWork() ? { stopped: false, reason: 'Another Dock operation is unsettled' }
          : { stopped: true, proof: { receipt_state: 'save_settled' } };
      },
      async verifyBrowserRecovery(input) {
        const save = saveRecoveries.get(input.operationId);
        if (input.step.kind !== 'save' || !save) return actionRuntime.verifyBrowserRecovery(input);
        const state = await readSavedState(save).catch(error => ({ error: String(error.message).slice(0, 500) }));
        if (state.error || typeof state.modified !== 'boolean')
          return { status: 'unresolved', facts: [], reason: state.error ?? 'Saved package state unavailable' };
        const receipt = { id: input.operationId + ':br-save', kind: 'browser_recovery', status: state.modified ? 'continuable' : 'completed',
          source_operation_id: input.operationId, step: structuredClone(input.step), state, attested_by_model: input.attested,
          facts: ['saved_package_path_observed', state.modified ? 'package_modified_after_save' : 'package_unmodified_after_save'] };
        await recordExecution({ phase: 'browser_recovery_receipt', operation_id: input.operationId, receipt });
        saveRecoveries.delete(input.operationId);
        const verification = { status: receipt.status, facts: receipt.facts, receipt_id: receipt.id, state };
        if (state.modified && !save.fresh) return { ...verification,
          instruction: 'The earlier save succeeded. The package now has unsaved changes. Leave them untouched unless the user requests a new save.' };
        return { ...verification,
          next_step: state.modified ? { tool: 'dock_action_run', instruction: 'The open package has changes after the save. '
            + 'Save it again with package.save_checkpoint, the same path and a NEW operation_id.' }
            : { tool: 'dock_action_run', instruction: 'The saved package is confirmed unmodified. Continue the task.' } };
      },
      stopBrowserRecovery(input) {
        return saveRecoveries.has(input.operationId) ? { state: 'retained', reason: 'The save receipt remains valid; its package state stays unconfirmed.' }
          : actionRuntime.stopBrowserRecovery(input);
      },
    };
    const recovery = createBrowserRecovery({ enabled: config.browserRecovery === true && !!actionRuntime && userProfile,
      browser, executor: recoveryExecutor, gate: browserGate, record: recordExecution,
      probe() {
        return probePreparedPage({ origin: new URL(config.loginomUrl).origin,
          documentId: session.metadata.workspacePreparation?.state?.document_id,
          tabTid: session.metadata.workspacePreparation?.state?.workflow_ref?.tab_tid ?? null });
      } });
    // A Dock request may wait in the gate while a recovery action settles: recheck the lease inside it.
    const dockGate = (name, operation) => browserGate(async () => {
      if (recovery.refusesDock(name))
        throw new Error('Browser recovery holds the page. Finish or stop dock_browser_recovery before further Dock actions.');
      return operation();
    });
    const server = new Server({ name: 'loginom-dock', version: session.metadata.client }, {
      capabilities: { tools: {} },
      instructions: 'To create, change or execute a scenario, first activate the bundled loginom-automation skill. Browser Loginom tools are available after activation. Help, diagnostics, and package reports do not require dock_prepare; use package-docs for local package reports. ' + (userProfile ? 'Call dock_prepare, then get the selected node parameter schema with dock_action_describe. Use dock_artifact_deliver for attachments and dock_node_apply for each complete node lifecycle. Keep issued identities and wait on the original operation_id. Follow next_step on failure; inspect uncertain effects before continuing. Save the package only if the user explicitly asked to save it. Low-level UI actions are unavailable in this profile.' : ['executor-preview', 'executor-replay'].includes(config.mode)
        ? `This process is pinned to ${config.mode}. Call dock_prepare. Plan and complete the user's goal using verified actions plus dock_workspace_observe and bounded dock_ui_action gestures. An action failure is feedback: inspect, diagnose, repair in this same session, verify and continue. For AMBIGUOUS call dock_operation_inspect; bind UI repairs to the pending operation or use dock_operation_recover. Never bypass uncertain in-flight work with a new ID. Raw JavaScript/browser tools are unavailable; the mode cannot change during this session.`
        : 'Call dock_prepare for scenario work after skill activation. It returns dynamic readiness, input artifacts and local skill pins. Dock provides shared knowledge and a local browser. Source files and live DOM take precedence over recalled context. All clipboard copy/paste must use dock_clipboard_transfer so other Dock sessions cannot overwrite it during the operation. The installed native adapter activates shared session archiving after successful preparation. Check dock_diagnostics for actual archive activation and delivery state.'),
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...structuredClone(catalog.tools), ...recovery.listTools(browserTools)] }));
    const callTool = async (request, extra, privatePackage=null, scanReceipt=undefined) => {
      if (shutdownStarted) throw new McpError(ErrorCode.InvalidRequest, 'Dock shutdown has started');
      if (recovery.owns(request.params.name)) {
        requirePreparedWorkspace(session.metadata);
        return recovery.call(request.params.name, request.params.arguments, extra);
      }
      if (recovery.refusesDock(request.params.name))
        return { isError: true, content: [{ type: 'text', text: 'Browser recovery holds the page. Finish or stop dock_browser_recovery before further Dock actions.' }] };
      const owner = catalog.routes.get(request.params.name);
      if (!owner) throw new McpError(ErrorCode.InvalidParams, 'Unknown Dock tool');
      if (request.params.name === 'dock_diagnostics') {
        let archive = null;
        try { archive = JSON.parse(await readFile(join(session.directory, 'archive.json'), 'utf8')); } catch {}
        if (archive?.serverSession) {
          const queue = await openArchive(config);
          try {
            archive.delivery = queue.deliveryStatus(archive.serverSession);
            archive.pendingEvents = archive.delivery.pending_events;
            archive.installationPendingEvents = queue.pendingCount();
          }
          finally { queue.close(); }
        }
        session.metadata.archiveActive = archive?.active === true;
        const connection = request.params.arguments?.checkConnections === false ? null : await diagnoseConnection(config);
        return { content: [{ type: 'text', text: JSON.stringify({
        ...session.metadata, endpoint: config.endpoint, loginomUrl: config.loginomUrl, toolCatalogSha256: catalog.sha256,
        remoteTools: remoteTools.length, browserTools: browserTools.length,
        clipboardTransferAvailable: !actionRuntime, clipboardUncertain, archive, connection,
      }) }] };
      }
      let localPackageUpload=null;
      try {
        if (request.params.name === 'dock_prepare') {
          let args = request.params.arguments ?? {};
          validateActionParameters(prepareTool.inputSchema, args);
          const packageDeadline=privatePackage?Date.now()+Math.min(args.timeout_ms??120000,runtimeCallTimeout('dock_prepare',args)-5000):null;
          const remaining=()=>{
            const ms=packageDeadline-Date.now();
            if(ms<1)throw Error('Local package preparation deadline elapsed');
            return ms;
          };
          if (userProfile) {
            const previous=session.metadata.workspacePreparation;
            const prior=previous?.identity&&JSON.parse(previous.identity);
            const old=prior?.workflow_ref,supplied=args.workflow_ref;
            const original=prior?.intent==='existing_workflow'&&args.intent===prior.intent
              &&(args.operation_id??'prepare')===prior.operation_id
              &&(previous.state?.status==='READY'||previous.refreshVerified===true)
              &&['document_id','workflow_id','tab_tid','prefix'].every(key=>old?.[key]===supplied?.[key])
              &&old?.navigation_path?.length===supplied?.navigation_path?.length
              &&old?.navigation_path?.every((part,i)=>part.tid===supplied.navigation_path[i].tid&&part.label===supplied.navigation_path[i].label);
            args=original?{...args,workflow_ref:old}:userWorkflows.normalizePreparation(args);
          }
          await admitHostArtifacts(args.host_context_token, codexInputIdentity(request.params));
          let preparationRequest = { operation_id: args.operation_id ?? 'prepare', intent: args.intent ?? 'new_draft',
            package_path: privatePackage?.upload.destination??args.package_path??null, workflow_ref: args.workflow_ref ?? null,
            ...(args.graph_navigation?{graph_navigation:args.graph_navigation}:{}) };
          // The refused reply never issued this draft. A new_draft retry under
          // another ID reconciles it with the original receipt, not a second package.
          if (undeliveredDraft && undeliveredDraft === session.metadata.workspacePreparation?.identity
              && session.metadata.workspaceReady === true && preparationRequest.intent === 'new_draft'
              && preparationRequest.package_path === null) preparationRequest = JSON.parse(undeliveredDraft);
          if (config.storageDirectories && preparationRequest.package_path)
            requireStorageDestination(preparationRequest.package_path, config.storageDirectories, 'packages');
          const workspaceOptions = ({
            operation_id: operationId, intent, package_path: packagePath, workflow_ref: workflowRef, graph_navigation: graphNavigation,
          }) => ({ loginomUrl: config.loginomUrl,
            compatibility: pinnedActions.compatibility, sessionId: session.metadata.sessionId,
            operationId, intent, packagePath, workflowRef, graphNavigation, timeoutMs: args.timeout_ms ?? 120000,
            allowTestLogin: config.mode === 'executor-replay' && config.replayBootstrap, testLoginUser: config.replayLoginUser });
          if (actionRuntime) makeWorkspacePrepareCode(workspaceOptions(preparationRequest));
          const prepared = await skill.prepare();
          session.metadata.skillRevision = prepared.detail.revision;
          session.metadata.skillPath = prepared.directory;
          let workspace = null;
          if (actionRuntime) {
            workspace = await dockGate(request.params.name, async () => {
              const previous = session.metadata.workspacePreparation;
              const retainedOpen = refusedOpenedNavigation?.preparation === previous ? refusedOpenedNavigation : null;
              const ready = session.metadata.workspaceReady === true ? previous?.state : retainedOpen?.ready;
              const state = await prepareWorkspaceSession({ metadata: session.metadata,
              request: preparationRequest, signal: extra.signal,
              assertAllowed() {
                extra.signal.throwIfAborted(); actionRuntime.assertPreparationAllowed();
                userWorkflows.resetDescriptions();
              },
              async prepare({ recoverOnly, refreshVerified, request: originalRequest }) {
                if (!config.loginomUrl) throw new Error('Workspace preparation requires the configured Loginom URL');
                const options = workspaceOptions(originalRequest);
                if(privatePackage){
                  if(recoverOnly)throw Error('Reconcile the original package preparation using its server package_path; do not upload again');
                  extra.signal.throwIfAborted();
                  const identityCode=makeWorkspacePrepareCode({...options,intent:'new_draft',packagePath:null,identityOnly:true,timeoutMs:remaining()});
                  const identity=parseWorkspacePreparation(await browser.callTool({name:'browser_run_code_unsafe',arguments:{code:identityCode}},undefined,{timeout:remaining()+1000}));
                  if(identity.status==='NOT_READY'&&identity.effect_possible===false&&identity.created_draft===false)return identity;
                  if(identity.status!=='BOUND')throw Error('Local package storage identity is not ready: '+identity.reason);
                  session.metadata.storageBinding=createStorageBinding({sessionId:session.metadata.sessionId,origin:new URL(config.loginomUrl).origin,
                    build:identity.target.loginom_build,documentId:identity.document_id,account:identity.loginom_account,directories:config.storageDirectories});
                  extra.signal.throwIfAborted();
                  const budget=remaining();if(budget<1000)throw Error('Local package upload deadline elapsed');
                  const delivered=await actionRuntime.deliverPackageArtifact({operation_id:'package-'+randomUUID(),artifact_id:privatePackage.artifact_id,
                    upload_grant_id:privatePackage.upload.grant_id,budget_ms:budget},{signal:extra.signal});
                  const proof=delivered.outcome;
                  if(proof?.status!=='SUCCEEDED'||proof.cleanup_complete!==true||proof.upload_completion_verified!==true
                    ||proof.destination!==privatePackage.upload.destination||proof.bytes!==privatePackage.bytes||proof.source_sha256!==privatePackage.sha256)
                    throw Error('Local package upload remains unconfirmed; inspect the original transfer before further changes');
                  localPackageUpload=proof;
                  if(extra.signal.aborted||Date.now()>=packageDeadline)return {status:'NOT_READY',
                    reason:extra.signal.aborted?'CANCELLED':'DEADLINE',effect_possible:false,created_draft:false,authenticated:true,
                    operation_id:preparationRequest.operation_id,target:identity.target};
                }
                const code = makeWorkspacePrepareCode({ ...options, recoverOnly, refreshVerified,
                  storageBinding:privatePackage?session.metadata.storageBinding??null:null,
                  ...(privatePackage?{timeoutMs:remaining()}:{}) });
                const response = await browser.callTool({ name: 'browser_run_code_unsafe', arguments: {
                  code:privatePackage?withStorageIdentity(code,session.metadata.storageBinding):code,
                } }, undefined, { timeout: privatePackage?remaining()+1000:125000 });
                const state = structuredClone(redactor.redact(parseWorkspacePreparation(response, document=>{nativeStepDocument=document;})));
                if (state.status === 'READY') {
                  if (config.storageDirectories) session.metadata.storageBinding = createStorageBinding({
                    sessionId: session.metadata.sessionId, origin: new URL(config.loginomUrl).origin,
                    build: state.target.loginom_build, documentId: state.document_id,
                    account: state.loginom_account, directories: config.storageDirectories,
                  });
                  const geometryCode = makeBrowserGeometryCode({ session_id: session.metadata.sessionId,
                      operation_id: state.operation_id, document_id: state.document_id,
                      runtime_revision: session.metadata.clientRevision,
                      manifest_sha256: session.metadata.actionManifestDigest,
                      workflow_ref: state.workflow_ref });
                  const geometry = await browser.callTool({ name: 'browser_run_code_unsafe', arguments: {
                    // Capture the connected owner before local profiling can
                    // leave the first delivery without a recovery baseline.
                    code: config.storageDirectories ? withStorageIdentity(geometryCode,session.metadata.storageBinding) : geometryCode,
                  } }, undefined, { timeout: privatePackage?Math.min(15000,remaining()+1000):15000 });
                  state.browser_geometry = parseBrowserGeometry(geometry);
                }
                return state;
              },
              assertTarget: target => assertCatalogTarget(pinnedActions, target), record: recordExecution,
              save: () => session.save(catalog),
              });
              const preparation = session.metadata.workspacePreparation;
              const controlTid = state.trace?.[0]?.control_tid;
              const priorOpen = ownedOpens.get(openedPackageKey(ready)) ?? ownedOpenedPackage;
              if (normalCleanup && !lastSavedPackage && !reopenedSave
                && matchesOpenedPackage(priorOpen, ready, session.metadata.sessionId)
                && ready.loginom_account && ready.workflow_ref.tab_tid === priorOpen.workflow_ref.tab_tid
                && refusedNavigationFor(preparation, preparationRequest, ready, session.metadata.sessionId)
                && isDeepStrictEqual(JSON.parse(preparation.identity), preparationRequest)
                && refusedNavigationBeforeClick(state, preparationRequest)
                // A later selection-overlay timeout cannot replace reserved-entry evidence.
                && (!retainedOpen?.controlTid || previous.operation_id === preparation.operation_id && retainedOpen.controlTid === controlTid)) {
                refusedOpenedNavigation = {preparation, ready, identity:preparation.identity, controlTid};
              }
              if(normalCleanup&&state.status==='READY'&&preparationRequest.intent==='open_package'
                &&state.created_draft===false&&state.package_ref?.persisted===true
                &&state.package_ref.path===preparationRequest.package_path) {
                ownedOpenedPackage=structuredClone(state);
                const key=openedPackageKey(state);
                // Keep the original proof when a later preparation reuses the same tab.
                if (state.effect_possible === true && !ownedOpens.has(key)) ownedOpens.set(key,ownedOpenedPackage);
              }
              if(state.status==='READY'&&preparationRequest.intent==='new_draft'&&state.created_draft===true
                &&state.package_ref?.persisted===false&&state.package_ref.path===null)
                ownedUnsavedDraft={document_id:state.document_id,tab_tid:state.workflow_ref?.tab_tid,account:state.loginom_account};
              if(state.status==='READY'&&ownedUnsavedDraft?.document_id===state.document_id
                &&ownedUnsavedDraft.tab_tid===(state.navigation_origin_tab_tid??state.workflow_ref?.tab_tid)
                &&ownedUnsavedDraft.account===state.loginom_account
                &&state.package_ref?.persisted===false&&state.package_ref.path===null)
                ownedUnsavedDraft.state=structuredClone(state);
              if (userProfile && session.metadata.workspaceReady === true) userWorkflows.remember(state);
              return state;
            });
            if(localPackageUpload&&workspace.status!=='READY')throw Error('Local package opening was not verified: '+workspace.reason);
          }
          if (!actionRuntime) await session.save(catalog);
          if (userProfile && actionRuntime) {
            const first = !userBundleDelivered;
            const ready = session.metadata.workspaceReady === true;
            const types = first ? actionRuntime.describe().available_node_types : [];
            const described = first ? actionRuntime.describe({action_keys:['package.save_checkpoint'],node_types:types.slice(0,32)}) : null;
            if(first&&types.length>32)for(let offset=32;offset<types.length;offset+=32)
              described.node_types.push(...actionRuntime.describe({node_types:types.slice(offset,offset+32)}).node_types);
            const bundle = first ? compactKnowledgeBundle(described) : null;
            const result = { prepared: ready, sessionId: session.metadata.sessionId, skillRevision: prepared.detail.revision,
              source: prepared.detail.source,
              loginomUrl: config.loginomUrl, workspace, result_version: 'user-v1', input_artifacts: session.artifactStore.list(),
              ...(workspace?.package_ref?.read_only===true?{next_step:{instruction:packageReadOnlyAdvice}}:{}),
              ...(localPackageUpload?{local_package_upload:localPackageUpload}:{}),
              ...(config.storageDirectories ? { storage_directories: config.storageDirectories } : {}),
              knowledge: bundle ?? { reused: true, skillRevision: prepared.detail.revision } };
            await logResult('dock_prepare', result);
            // Full transient loading/geometry diagnostics are retained above.
            // The model needs readiness, identities and node discovery;
            // raw diagnostic DOM can push a local-package reply over
            // the existing wire budget without adding preparation authority.
            const delivered=structuredClone(result);
            if(delivered.workspace?.trace)delivered.workspace.trace=delivered.workspace.trace.map(({blocking_windows,...step})=>step);
            if(delivered.workspace?.browser_geometry)delete delivered.workspace.browser_geometry.observed;
            // Open-package paths also occur in the first knowledge/upload
            // reply. Geometry duplicates those identities and is diagnostic;
            // retain its full receipt locally without spending delivery space.
            if(preparationRequest.intent==='open_package')delete delivered.workspace.browser_geometry;
            const budget={tool:'dock_prepare',operationId:preparationRequest.operation_id};
            let reply=boundedUserToolReply({content:[{type:'text',text:JSON.stringify(delivered)}]},budget);
            if(first&&ready&&reply.isError===true){
              // Preparation is a discovery step. Node rules/schemas are still
              // required through describe before apply; do not let the number
              // of registered node cards crowd out readiness or input grants.
              delivered.knowledge={...bundle,node_types:bundle.node_types.map(node=>Array.isArray(node)?{type:node[0],modes:node[1]}:{type:node.type,modes:node.modes})};
              delete delivered.knowledge.node_type_columns;
              delivered.next_step={tool:'dock_action_describe',instruction:'The preparation catalog lists types and modes only. Request selected node_types and modes for complete semantics, rules and parameter schemas before applying nodes.'};
              reply=boundedUserToolReply({content:[{type:'text',text:JSON.stringify(delivered)}]},budget);
            }
            if (ready && reply.isError !== true) userBundleDelivered = true;
            undeliveredDraft = ready && reply.isError === true && workspace?.created_draft === true
              && preparationRequest.intent === 'new_draft' ? session.metadata.workspacePreparation.identity : null;
            return reply;
          }
          return { content: [{ type: 'text', text: JSON.stringify({
            prepared: !actionRuntime || session.metadata.workspaceReady === true, sessionId: session.metadata.sessionId,
            loginomUrl: config.loginomUrl, workspace,
            ...(actionRuntime ? { executor: actionRuntime.describe(), input_artifacts: session.artifactStore.list() } : {}),
            skillRevision: prepared.detail.revision, skillPath: prepared.directory,
            source: prepared.detail.source, archiveActive: session.metadata.archiveActive,
          }) }] };
        }
        if (owner === 'action') {
          const studioOp = findStudioOp(request.params.name);
          if (enabledStudioOps.includes(studioOp)) return await dockGate(studioOp.tool.name, async () => {
            requirePreparedWorkspace(session.metadata);
            const args = request.params.arguments ?? {};
            const outcome = await actionRuntime.runStudioOp(studioOp, args, {signal: extra.signal});
            await logResult(studioOp.tool.name, studioOp.redactForLog ? studioOp.redactForLog(outcome) : outcome);
            const result = compactActionResult(outcome);
            return {...actionReply(result, {userProfile}), structuredContent: result};
          });
          if(isServerDownloadTool(request.params.name)) {
            requirePreparedWorkspace(session.metadata);
            const args=request.params.arguments??{};
            validateActionParameters(actionRuntime.tools.find(t=>t.name===request.params.name).inputSchema,args);
            let workflowReturn, result;
            const storageDocId = session.metadata.workspacePreparation?.state?.document_id;
            // A rejected concurrent call with the same ID must leave the active call tracked.
            const trackNavigation = ['dock_storage_list', 'dock_storage_source'].includes(request.params.name)
              && typeof args.operation_id === 'string' && args.operation_id && !storageNavigationOps.has(args.operation_id);
            const navState = trackNavigation ? {stepped:false} : null;
            if (navState) storageNavigationOps.set(args.operation_id, navState);
            let storageThrown = false;
            try {
              result=await actionRuntime.serverDownload(args,request.params.name,{signal:extra.signal,
                onWorkflowReturn:state=>{workflowReturn=state;}});
            } catch (error) {
              storageThrown = true;
              throw error;
            } finally {
              if (navState) {
                storageNavigationOps.delete(args.operation_id);
                if (normalCleanup && (result?.status === 'AMBIGUOUS'
                  || (result?.effect_possible === true && result?.cleanup_complete !== true)
                  || (storageThrown && navState.stepped))) {
                  const docId = session.metadata.workspacePreparation?.state?.document_id ?? storageDocId;
                  if (docId && !uncertainOperations.has(args.operation_id))
                    uncertainOperations.set(args.operation_id, {documentId: docId, sequence: packageSequence++});
                }
              }
            }
            await logResult(request.params.name,result);
            const content=[{type:'text',text:JSON.stringify(result)}];
            if(workflowReturn==='restored')content.push({type:'text',text:'Returned to the original workflow tab.'});
            if(workflowReturn==='refused')content.push({type:'text',text:'The original workflow tab was not restored. If the user explicitly asked to save the package, call dock_prepare(intent="existing_workflow") before saving.'});
            return {content,structuredContent:result};
          }
          if(isNodeApiTool(request.params.name)) {
            const invoke=async()=>{
              requirePreparedWorkspace(session.metadata);
              let args=request.params.arguments??{};
              if(userProfile && ['dock_node_apply','dock_node_resume','dock_node_read','dock_node_delete'].includes(request.params.name)) {
                validateActionParameters(userNodeTool(actionRuntime.tools.find(tool=>tool.name===request.params.name)).inputSchema,args);
                if(request.params.name==='dock_node_apply')args=userWorkflows.expandNode(args);
                if(request.params.name==='dock_node_read')args=userWorkflows.expandNodeRead(args);
                if(request.params.name==='dock_node_delete')args=userWorkflows.expandNodeDelete(args);
              }
              if(userProfile&&request.params.name==='dock_node_apply'){
                if(args.mode!==NODE_ADD_ONLY_MODE)validateActionParameters({type:'string',enum:NODE_TYPES[args.target.type].modes},args.mode,'parameters.mode');
                const refusal=userWorkflows.checkNodeDescription(args);
                if(refusal){
                  await recordExecution({phase:'node_type_not_described',operation_id:args.operation_id,
                    node_type:args.target?.type,result:refusal});
                  return {content:[{type:'text',text:JSON.stringify(refusal)}],
                    ...(userProfile?{structuredContent:refusal}:{isError:true})};
                }
              }
              if(userProfile&&['dock_node_apply','dock_node_delete','dock_node_resume'].includes(request.params.name)
                &&session.metadata.workspacePreparation?.state?.package_ref?.read_only===true){
                const result={result_version:'user-v1',operation_id:args.operation_id??null,status:'NOT_APPLIED',phase:'request_rejected',
                  request_rejected:true,effect_possible:false,cleanup_complete:true,
                  error:{code:'PACKAGE_READ_ONLY',message:'The original package is read-only'},
                  next_step:{instruction:packageReadOnlyAdvice}};
                return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
              }
              let observedPackage;
              const runtime=userProfile&&request.params.name==='dock_node_apply'?{
                ...actionRuntime,
                async startNodeApply(admission,options) {
                  const prior=actionRuntime.nodeApplyWorkflow(admission.operation_id);
                  if(prior?.document_id===admission.document_id&&prior.workflow_ref.workflow_id===admission.workflow_ref.workflow_id)
                    admission={...admission,workflow_ref:prior.workflow_ref};
                  if(!prior&&nativeStepDocument===admission.document_id&&!actionRuntime.hasUnsettledWork()){
                    const code=makeWorkspaceStepCode({loginomUrl:config.loginomUrl,build:session.metadata.targetIdentity.loginom_build,
                      sessionId:session.metadata.sessionId,workflowRef:{...admission.workflow_ref,document_id:admission.document_id},
                      readGraph,types:NODE_TYPES});
                    const response=await browser.callTool({name:'browser_run_code_unsafe',arguments:{
                      code:config.storageDirectories?withStorageIdentity(code,session.metadata.storageBinding):code,
                    }},undefined,{timeout:15000,signal:extra.signal});
                    const step=structuredClone(redactor.redact(parseCapabilityResult(response,{redactor}).output));
                    if(step.status==='NOT_READY')throw Error(step.reason+': prepared scenario changed before Apply');
                    if(step.status==='READY'){
                      extra.signal.throwIfAborted();
                      admission={...admission,workflow_ref:step.workflow_ref};
                      const preparation=session.metadata.workspacePreparation,prepared=preparation?.state;
                      if(step.package_ref&&prepared?.document_id===step.document_id
                        &&prepared.workflow_ref?.workflow_id===step.workflow_ref.workflow_id
                        &&['path','name','persisted','read_only'].some(key=>Object.hasOwn(step.package_ref,key)
                          &&step.package_ref[key]!==prepared.package_ref?.[key])){
                        session.metadata.workspacePreparation={...preparation,state:{...prepared,
                          package_ref:{...prepared.package_ref,...step.package_ref}}};
                        try{await session.save(catalog);}
                        catch(error){session.metadata.workspacePreparation=preparation;throw error;}
                        observedPackage=step.package_ref;
                      }
                      if(step.package_ref?.read_only===true)throw Error(packageReadOnlyAdvice);
                    }
                  }
                  extra.signal.throwIfAborted();
                  return actionRuntime.startNodeApply(admission,options);
                },
              }:actionRuntime;
              const result=await dispatchNodeApi(runtime,request.params.name,args,{signal:extra.signal,scanReceipt});
              if(userProfile)userWorkflows.rememberDelivery(result,args);
              await logResult(request.params.name,result);
              const reply=nodeResultReply(result,{userProfile,tool:request.params.name,
                targetType:userProfile&&request.params.name.startsWith('dock_node_')?actionRuntime.nodeApplyTargetType?.(result?.operation_id??args?.operation_id)??args?.target?.type:undefined});
              if(observedPackage&&!reply.isError){
                reply.content.push({type:'text',text:JSON.stringify({kind:'dock_package_observation',package_ref:observedPackage})});
                return boundedUserToolReply(reply,{tool:request.params.name,operationId:args.operation_id});
              }
              return reply;
            };
            // Local lifecycle calls must remain available while another request is
            // awaiting browser work. The runtime owns exclusion through cleanup.
            const local=['dock_node_status','dock_node_wait','dock_node_cancel','dock_node_stop','dock_artifact_delivery_status','dock_artifact_delivery_cancel'].includes(request.params.name);
            return await (local?invoke():dockGate(request.params.name,invoke));
          }
          if (request.params.name === 'dock_action_describe') {
            const invoke=async()=>{
              const args={...request.params.arguments};
              if(userProfile){
                // Some providers serialize individual array arguments as JSON text.
                for(const key of ['action_keys','node_types','modes']){
                  if(!Object.hasOwn(args,key))continue;
                  if(typeof args[key]==='string'){
                    try { args[key]=JSON.parse(args[key]); }
                    catch { throw Error(`Invalid parameters.${key}: expected a JSON array`); }
                  }
                  validateActionParameters(actionDescribeTool.inputSchema.properties[key],args[key],`parameters.${key}`);
                }
                const keys=args.action_keys??(args.action_key?[args.action_key]:[]);
                if(keys.some(key=>!userActionKeys.includes(key)))throw Error('Use dock_node_apply for supported nodes; request node_types for the selected parameter schema. Low-level actions require the diagnostic profile.');
              }
              const {modes,...query}=args;
              const refresh=userProfile&&query.refresh===true;
              if(userProfile&&Object.hasOwn(query,'refresh')){
                validateActionParameters(describeTool.inputSchema.properties.refresh,query.refresh,'parameters.refresh');
                if(!query.node_types)throw Error('refresh requires node_types');
                delete query.refresh;
              }
              const description=actionRuntime.describe(query);
              if(modes!==undefined&&!query.node_types)throw Error('modes requires node_types');
              if(userProfile&&description.node_types?.length){
                requirePreparedWorkspace(session.metadata);
                description.node_types=await skill.describeNodes(description.node_types,modes);
              }
              const delivered=userProfile?userActionInventory(description):description;
              if(userProfile&&!refresh&&delivered.node_types?.length){
                const cards=[],reused=[];
                for(const card of delivered.node_types){
                  if(userWorkflows.hasDescription(card,modes))reused.push({type:card.type,cache_key:card.cache_key});
                  else cards.push(card);
                }
                if(reused.length){
                  delivered.node_types=cards;
                  delivered.reused_node_types=reused;
                  delivered.description_notice='Description already delivered. Use the earlier node card with the matching cache_key. If you no longer have it, repeat with the same node_types and modes and add refresh: true.';
                }
              }
              const content={content:[{type:'text',text:JSON.stringify(delivered)}]};
              const reply=userProfile?boundedUserToolReply(content,{tool:'dock_action_describe',modes,refresh}):content;
              if(userProfile&&reply.isError!==true&&delivered.node_types?.length){
                await recordExecution({phase:'node_types_described',node_types:delivered.node_types.map(card=>card.type),modes:modes??[],
                  receipts:delivered.node_types.map(({type,cache_key})=>({type,cache_key})),
                  skill_revision:(await skill.prepare()).detail.revision});
              }
              await logResult('dock_action_describe',reply.isError===true?JSON.parse(reply.content[0].text):delivered);
              if(userProfile&&reply.isError!==true)userWorkflows.rememberDescriptions(delivered,modes);
              return reply;
            };
            return await (userProfile?dockGate(request.params.name,invoke):invoke());
          }
          return await dockGate(request.params.name, async () => {
            extra.signal.throwIfAborted();
            const args = request.params.arguments ?? {};
            if(userProfile&&request.params.name==='dock_action_run'&&!['package.save_as','package.save_checkpoint'].includes(args.action_key))
              throw Error('Use dock_node_apply for supported nodes. Low-level actions require the diagnostic profile.');
            if(['dock_artifact_upload','dock_artifact_verify'].includes(request.params.name)) {
              const definition=actionRuntime.tools.find(tool=>tool.name===request.params.name);
              if(!definition)throw new Error('Artifact upload is unavailable in this session');
              validateActionParameters(definition.inputSchema,args);
            }
            if (!(request.params.name === 'dock_workspace_observe' && args.scope === 'bootstrap')) requirePreparedWorkspace(session.metadata);
            const saveRequest=request.params.name==='dock_action_run'
              &&['package.save_as','package.save_checkpoint'].includes(args.action_key);
            if(userProfile&&saveRequest&&args.action_key==='package.save_checkpoint'
              &&session.metadata.workspacePreparation?.state?.package_ref?.read_only===true){
              return actionReply({status:'NOT_APPLIED',action_key:args.action_key,action_revision:'1',
                operation_id:args.operation_id??null,phase:'preconditions',effect_possible:false,cleanup_complete:true,
                error:{code:'PACKAGE_READ_ONLY',message:'The original package is read-only'},output:{user_action:packageReadOnlyAdvice}},{userProfile});
            }
            const operationId=saveRequest&&args.operation_id===undefined?randomUUID():args.operation_id;
            const newSave=saveRequest&&!saveAdmissions.has(operationId);
            const saveAdmission=newSave?{
              sequence:packageSequence++,action_key:args.action_key,path:args.parameters?.path,
              document_id:session.metadata.workspacePreparation?.state?.document_id}:null;
            let outcome;
            if (request.params.name === 'dock_ui_action') {
              const uiActId = typeof args.operation_id === 'string' && args.operation_id;
              if (uiActId) directUiActOps.add(uiActId);
              try {
                outcome = await actionRuntime.uiAct(args.action, { observationId: args.observation_id,
                  operationId: args.operation_id, recoveryOperationId: args.recovery_operation_id, signal: extra.signal });
              } finally {
                if (uiActId) directUiActOps.delete(uiActId);
              }
            } else {
              outcome = request.params.name === 'dock_workspace_observe' ? await actionRuntime.observe({ signal: extra.signal, scope: args.scope, cursor: args.cursor, rootRef: args.root_ref, observationId: args.observation_id, storageName: args.storage_name })
                : request.params.name === 'dock_operation_inspect' ? await actionRuntime.inspect({ operationId: args.operation_id, signal: extra.signal })
                  : request.params.name === 'dock_operation_recover' ? await actionRuntime.recover(args.operation_id,
                    { strategy: args.strategy, recoveryOperationId: args.recovery_operation_id, observationId: args.observation_id, signal: extra.signal })
                  : request.params.name === 'dock_artifact_verify' ? await actionRuntime.verifyArtifact({operationId:args.operation_id,verificationId:args.verification_id,
                    observationId:args.observation_id,fileRef:args.file_ref,signal:extra.signal})
                    : request.params.name === 'dock_artifact_upload' ? await actionRuntime.upload({artifactId:args.artifact_id,grantId:args.upload_grant_id,
                      observationId:args.observation_id,operationId:args.operation_id,signal:extra.signal})
                      : await actionRuntime.run(args.action_key, args.parameters, { signal: extra.signal, operationId });
            }
            // Validation throws, earlier reconciliation and proven no-effect
            // refusals do not admit this Save. Bind only its returned receipt;
            // an ambiguous admitted result can still be confirmed by inspection.
            if(saveAdmission&&outcome.operation_id===operationId
              &&!(['NOT_APPLIED','FAILED'].includes(outcome.status)&&outcome.effect_possible===false))
              saveAdmissions.set(operationId,saveAdmission);
            await logResult(request.params.name,outcome);
            const normalization = outcome.trace?.find(e => e.event === 'rest_package_normalization');
            if(normalization)await recordExecution({phase:'rest_package_normalization',operation_id:outcome.operation_id,...normalization});
            if (outcome.status === 'SUCCEEDED' && ['package.save_as','package.save_checkpoint'].includes(outcome.action_key)
                && outcome.output?.package_ref?.path) savedPackages.set(outcome.output.package_ref.path, outcome.operation_id);
            const confirmedSave=saveRequest?outcome:request.params.name==='dock_operation_inspect'
              &&outcome.status==='SUCCEEDED'&&outcome.action_key==='operation.inspect'
              &&outcome.operation_id===args.operation_id&&outcome.output?.state==='resolved'
              &&outcome.output.cleanup_confirmed===true&&outcome.output.outcome?.operation_id===args.operation_id
                ?outcome.output.outcome:null;
            const admission=confirmedSave&&saveAdmissions.get(confirmedSave.operation_id);
            // Reconciliation confirms the original admission, not a new Save.
            // An older receipt can never supersede a later confirmed mutation.
            if(admission&&confirmedSave.status==='SUCCEEDED'&&confirmedSave.action_key===admission.action_key
              &&confirmedSave.output?.package_ref?.path===admission.path
              &&admission.document_id===session.metadata.workspacePreparation?.state?.document_id
              &&(!lastSavedPackage||admission.sequence>lastSavedPackage.sequence)) {
              savedPackages.set(admission.path,confirmedSave.operation_id);
              lastSavedPackage={path:admission.path,operation_id:confirmedSave.operation_id,
                document_id:admission.document_id,sequence:admission.sequence};
              for (const [id, entry] of saveRecoveries) {
                if (id !== confirmedSave.operation_id && entry.document_id === admission.document_id)
                  saveRecoveries.delete(id);
              }
              if(confirmedSave.output?.reopened===true||confirmedSave.trace?.some(e=>e.event==='save_continuations_observed'
                &&e.recovered_reopen===true&&e.native_identity_verified===true))
                reopenedSave={path:admission.path,preparation:session.metadata.workspacePreparation};
            }
            const savedOutcome = confirmedSave ?? outcome;
            let normalizedWorkspace = null;
            let workspaceBindingAdvice = null;
            const saveContinuations = savedOutcome.output?.workflow_continuations
              ?? savedOutcome.trace?.find(e => e.event === 'save_continuations_observed' && e.native_identity_verified === true)?.continuations ?? [];
            if (savedOutcome.status === 'SUCCEEDED' && ['package.save_as','package.save_checkpoint'].includes(savedOutcome.action_key)
                && savedOutcome.trace?.some(e => e.event === 'save_continuations_observed' && e.native_identity_verified === true
                  && (savedOutcome.output?.reopened === true && e.reopened === true || e.recovered_reopen === true))) {
              const beforeBinding = Object.fromEntries(['workspacePreparation','workspaceReady','targetIdentity','workflowRef']
                .map(key => [key,session.metadata[key]]));
              const previous = beforeBinding.workspacePreparation?.state;
              const bindingRequest = {intent:'open_package',package_path:savedOutcome.output.package_ref.path,operation_id:'rest-save-bind-'+randomUUID()};
              try {
                normalizedWorkspace = await prepareWorkspaceSession({metadata:session.metadata,request:bindingRequest,signal:extra.signal,
                  assertAllowed:() => actionRuntime.assertPreparationAllowed(),
                  prepare:async () => {
                    const code = makeWorkspacePrepareCode({loginomUrl:config.loginomUrl,compatibility:pinnedActions.compatibility,
                      sessionId:session.metadata.sessionId,operationId:bindingRequest.operation_id,intent:'open_package',
                      packagePath:bindingRequest.package_path,bindOpenOnly:true,timeoutMs:5000});
                    const state = parseWorkspacePreparation(await browser.callTool({name:'browser_run_code_unsafe',arguments:{code}},undefined,{timeout:6000}));
                    if(state.status!=='READY'||state.effect_possible!==false||state.document_id!==previous.document_id
                      ||state.loginom_account!==previous.loginom_account||state.package_ref?.path!==bindingRequest.package_path
                      ||state.workflow_ref.workflow_id!==previous.workflow_ref.workflow_id)
                      throw Error('Save succeeded, but its reopened workspace could not be bound');
                    return state;
                  },assertTarget:target=>assertCatalogTarget(pinnedActions,target),record:recordExecution,save:()=>session.save(catalog)});
                if(userProfile)userWorkflows.remember({...normalizedWorkspace,previous_workflow_ref:previous.workflow_ref});
              } catch {
                // The bind is read-only. Keep the prior preparation so an
                // explicit existing_workflow request can replace it normally.
                Object.assign(session.metadata,beforeBinding);
                try { await session.save(catalog); } catch {}
                normalizedWorkspace = null;
                const continuation = saveContinuations.find(c => c.document_id === previous?.document_id
                  && c.workflow_ref.workflow_id === previous?.workflow_ref.workflow_id);
                workspaceBindingAdvice = {kind:'dock_saved_package_workspace',state:'unbound',package_ref:savedOutcome.output.package_ref,
                  instruction:'Save succeeded. Do not repeat Save. Use dock_prepare existing_workflow to bind the saved workflow before continuing.',
                  next_step:{tool:'dock_prepare',arguments:{intent:'existing_workflow',operation_id:'rest-save-prepare-'+randomUUID(),
                    workflow_ref:{document_id:previous?.document_id,...(continuation?.workflow_ref??previous?.workflow_ref)}}}};
              }
            }
            if (userProfile && savedOutcome.status === 'SUCCEEDED' && ['package.save_as','package.save_checkpoint'].includes(savedOutcome.action_key))
              for (const continuation of saveContinuations) userWorkflows.remember(continuation);
            let verification = null;
            let verificationBlock;
            try {
              verification = outcomeVerification(outcome, pinnedActions.actions.get(outcome.action_key));
              verificationBlock = { type: 'text', text: JSON.stringify(verification) };
            } catch {
              verificationBlock = { type: 'text', text: 'Verification explanation unavailable; retain the original operation receipt. This does not establish goal completion.' };
            }
            const reply = actionReply(userProfile?compactActionResult(outcome,{
              wireSize:value=>{
                const base=actionReply(value,{userProfile});
                return Buffer.byteLength(JSON.stringify({...base,content:[...base.content,verificationBlock]}),'utf8');
              },
              targetType:outcome?.action_key==='operation.inspect'?actionRuntime.nodeApplyTargetType?.(outcome?.output?.operation_id??outcome?.operation_id):undefined,
            }):outcome, { observe: request.params.name === 'dock_workspace_observe', userProfile });
            if(normalizedWorkspace)reply.content.push({type:'text',text:JSON.stringify({kind:'dock_saved_package_workspace',
              document_id:normalizedWorkspace.document_id,workflow_ref:normalizedWorkspace.workflow_ref,package_ref:normalizedWorkspace.package_ref,
              instruction:'Save rebound the saved package. Issued document/workflow/node identities remain valid; this is their current tab and navigation.'})});
            if(workspaceBindingAdvice)reply.content.push({type:'text',text:JSON.stringify(workspaceBindingAdvice)});
            if(savedOutcome.status==='SUCCEEDED'&&['package.save_as','package.save_checkpoint'].includes(savedOutcome.action_key)&&savedOutcome.output?.package_ref?.path){
              // Save As can reopen a package that Loginom immediately marks
              // modified. Report this while the model can still checkpoint it,
              // rather than discovering it only during isolated shutdown.
              const fresh = newSave && savedOutcome.operation_id === operationId && admission === saveAdmission;
              try{
                const prepared=session.metadata.workspacePreparation?.state;
                const options={sessionId:session.metadata.sessionId,documentId:prepared?.document_id,
                  account:prepared?.loginom_account??config.replayLoginUser,packagePath:savedOutcome.output.package_ref.path,
                  loginomUrl:config.loginomUrl,loginomBuild:session.metadata.targetIdentity.loginom_build};
                const response=await browser.callTool({name:'browser_run_code_unsafe',arguments:{code:makeSavedPackageStateCode(options)}},undefined,{timeout:15000});
                const state=parseSavedPackageState(response,options);
                saveRecoveries.delete(savedOutcome.operation_id);
                const advice=savedPackageStateAdvice(state,savedOutcome,fresh);
                await recordExecution({phase:'saved_package_state_observed',operation_id:savedOutcome.operation_id,state,advice});
                reply.content.push({type:'text',text:JSON.stringify(advice)});
              }catch{
                // A read failure must not erase the completed save or invite
                // a retry of an uncertain save gesture.
                if(recovery.enabled)saveRecoveries.set(savedOutcome.operation_id,{path:savedOutcome.output.package_ref.path,
                  document_id:session.metadata.workspacePreparation?.state?.document_id,fresh});
                reply.content.push({type:'text',text:JSON.stringify({kind:'dock_saved_package_state',save_operation_id:savedOutcome.operation_id,
                  package_path:savedOutcome.output.package_ref.path,modified:null,state:'unavailable',
                  instruction:'The save receipt remains valid, but the current open package dirty state could not be verified. Do not claim that session cleanup is confirmed.',
                  ...(recovery.enabled?{next_step:{tool:'dock_browser_recovery',arguments:{action:'start',operation_id:savedOutcome.operation_id},
                    reason:'SAVE_STATE_UNCONFIRMED',instruction:'Start browser recovery for this save yourself; do not ask the user to act in the interface.'}}:{})})});
              }
            }
            if (verification !== null) {
              try {
                await recordExecution({ phase: 'verification_delivered', operation_id: outcome.operation_id, verification });
              } catch {
                verificationBlock = { type: 'text', text: 'Verification explanation unavailable; retain the original operation receipt. This does not establish goal completion.' };
              }
            }
            reply.content.push(verificationBlock);
            try {
              const context = userProfile ? null : await recoveryContext(outcome);
              if (context) {
                await recordExecution({ phase: 'knowledge_context_delivered', operation_id: outcome.operation_id, context });
                reply.content.push({ type: 'text', text: JSON.stringify(context) });
              }
            } catch {
              // Knowledge/journal failure cannot erase a completed browser receipt.
              reply.content.push({ type: 'text', text: 'Recovery context unavailable; keep the operation receipt and inspect the actual state.' });
            }
            return reply;
          });
        }
        if (owner === 'remote') return await remote.callTool(request.params, undefined, {
          signal: extra.signal, timeout: 360000,
        });
        return await browserGate(async () => {
          extra.signal.throwIfAborted();
          if (clipboardUncertain) throw new Error('Clipboard completion is uncertain; restart this Dock client before further browser operations');
          if (request.params.name !== 'dock_clipboard_transfer') {
            return browser.callTool(request.params, undefined, { signal: extra.signal, timeout: 360000 });
          }
          const { code, token } = makeClipboardCode(request.params.arguments);
          const confirmed = await runClipboardTransfer({
            token, leases: heldLeases, signal: extra.signal,
            onUncertain: () => { clipboardUncertain = true; },
            // Once copy starts, cancellation cannot free the host lease while
            // the browser may still paste. Shutdown releases retained leases.
            execute: () => browser.callTool({ name: 'browser_run_code_unsafe', arguments: { code } }, undefined, { timeout: 360000 }),
          });
          if (!confirmed) return { isError: true, content: [{ type: 'text', text: 'Paste was not confirmed. The clipboard lock is retained; restart this Dock client before further browser operations.' }] };
          return { content: [{ type: 'text', text: 'Copy and paste completed; the target DOM confirmed the result.' }] };
        });
      } catch (error) {
        const message = config.apiKey ? String(error.message).replaceAll(config.apiKey, '[redacted]') : String(error.message);
        if(localPackageUpload)return boundedUserToolReply({isError:true,content:[{type:'text',text:JSON.stringify({
          code:'LOCAL_PACKAGE_OPEN_UNCONFIRMED',message,prepared:false,local_package_upload:localPackageUpload,
          workspace:session.metadata.workspacePreparation?.state??null,
          next_step:{tool:'dock_prepare',arguments:{intent:'open_package',operation_id:request.params.arguments?.operation_id??'prepare',
            package_path:localPackageUpload.destination},
            instruction:'Continue with this confirmed server copy and the original operation ID. Reconcile the original opening receipt; never repeat an uncertain open or upload the local file again.'},
        })}]},{tool:'dock_prepare'});
        if(userProfile&&request.params.name==='dock_prepare'&&message.startsWith('UNKNOWN_PREPARED_WORKFLOW:')
          &&!clipboardUncertain&&heldLeases.size===0&&!actionRuntime?.hasUnsettledWork()) {
          const next_step={tool:'dock_prepare',arguments:{intent:'open_package',
            ...(lastSavedPackage?{package_path:lastSavedPackage.path}:{})},
            instruction:'The chat history does not prepare this runtime. Open the same saved package and use the freshly issued references. '
              +(lastSavedPackage?'The path is from this runtime\'s last confirmed Save.':
                'Supply the exact path from this chat\'s confirmed Save; this runtime does not know it. Do not guess a path or create a new draft.')};
          return {isError:true,content:[{type:'text',text:JSON.stringify({code:'UNKNOWN_PREPARED_WORKFLOW',message,next_step})}]};
        }
        if (owner === 'action') {
          const failure=actionRuntime.requestFailure(new Error(message,{cause:error}));
          if(userProfile)failure.output=userActionInventory(failure.output);
          if(userProfile&&isNodeApiTool(request.params.name)){
            const result=compactNodeRequestFailure(failure,request.params.arguments);
            if(!result.effect_possible&&result.next_step.tool==='dock_node_apply')result.next_step.tool=request.params.name==='dock_node_resume'?'dock_node_apply':request.params.name;
            return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
          }
          const reply=actionReply(failure,{userProfile});
          // A rejected request is not a job snapshot. Preserve its recovery data
          // as an MCP error; outputSchema applies to successful tool responses.
          if(isNodeApiTool(request.params.name)||isServerDownloadTool(request.params.name)||findStudioOp(request.params.name))reply.isError=true;
          return reply;
        }
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    };
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const reply=await callTool(request,extra);
      return userProfile && ['local','action'].includes(catalog.routes.get(request.params.name))
        ?boundedUserToolReply(reply,{tool:request.params.name,operationId:request.params.arguments?.operation_id}):reply;
    });
    return { server, catalog,
      applyWithScanReceipt(args,receipt,extra) {
        return callTool({params:{name:'dock_node_apply',arguments:args}},extra,null,receipt);
      },
      async prepareLocalPackage(args,pair,extra) {
        if(!userProfile||!actionRuntime||!config.storageDirectories||args?.intent!=='open_package'
          ||Object.hasOwn(args,'package_path')||Object.hasOwn(args,'workflow_ref'))
          throw Error('Private package preparation requires open_package with one admitted source');
        const artifact=session.artifactStore.getUploadGrant(pair?.artifactID,pair?.uploadGrantID);
        if(!/\.lgp$/i.test(artifact.name)||artifact.upload.overwrite!=='reject')
          throw Error('Private package preparation requires an admitted .lgp with reject upload policy');
        requireStorageDestination(artifact.upload.destination,config.storageDirectories,'packages');
        return callTool({params:{name:'dock_prepare',arguments:args}},extra,artifact);
      },
      hasActiveWork: () => !clipboardUncertain && (!!actionRuntime?.hasActiveWork() || recovery.unsettled()),
      toolTimeout: name => findStudioOp(name)?.action.timeout_ms,
      cancelArtifactDeliveries: () => actionRuntime?.cancelArtifactDeliveries(),
      hasUnsettledWork: () => !!actionRuntime?.hasUnsettledWork() || recovery.unsettled() || clipboardUncertain || heldLeases.size > 0, close() {
      shutdownStarted = true;
      closing ??= (async () => {
        let lifecycleCleanupFailed=false;
        for(const cleanup of [()=>actionRuntime?.closeArtifactDeliveries(),()=>actionRuntime?.closeNodeOperations?.(),
          ()=>actionRuntime?.cleanupServerCache(),()=>recovery.close()]){
          try{await cleanup();}catch{lifecycleCleanupFailed=true;}
        }
        if(config.storageDirectories&&actionRuntime){
          // Diagnostics are read without the connection guard, including after
          // a disconnect. They never certify package or transport cleanup.
          try{
            const response=await browser.callTool({name:'browser_run_code_unsafe',arguments:{
              code:`async page=>{
                const timeline=await page.evaluate(()=>{
                  const recorded=globalThis.__loginomConnectionTimelineV1;
                  if(!Array.isArray(recorded?.samples))return null;
                  return {resolution_ms:1000,dropped:Number.isSafeInteger(recorded.dropped)?recorded.dropped:0,
                    samples:recorded.samples.slice(0,128).filter(s=>Number.isSafeInteger(s?.at)).map(s=>({
                      at:s.at,connected:typeof s.connected==='boolean'?s.connected:null,reconnecting:s.reconnecting===true,
                      remote_session:s.remote_session===true,local_session:s.local_session===true,restore_prompt:s.restore_prompt===true,
                    }))};
                });
                return {status:'SUCCEEDED',action_key:'connection.timeline',action_revision:'1',phase:'observed',
                  effect_possible:false,trace:[],error:null,output:{timeline}};
              }`,
            }},undefined,{timeout:1000});
            const timeline=parseCapabilityResult(response,{redactor}).output.timeline;
            if(timeline)await recordExecution({phase:'native_connection_timeline',timeline});
          }catch{ /* Diagnostic availability cannot change shutdown. */ }
        }
        // MCP cancellation settles the caller before the admitted browser task.
        // Read its final receipt only after that task has left the shared gate.
        if (normalCleanup && session.metadata.workspaceReady !== true
          && session.metadata.workspacePreparation?.attempted && !session.metadata.workspacePreparation.state)
          await browserGate(async () => {});
        const prepared = session.metadata.workspacePreparation;
        const preparationRequest = prepared?.identity ? JSON.parse(prepared.identity) : null;
        const failedOpen = normalCleanup && !lastSavedPackage
          && preparationRequest?.intent === 'open_package' && prepared?.operation_id === preparationRequest.operation_id
          && prepared.state?.status === 'NOT_READY' && prepared.state.reason === 'PACKAGE_OPEN_REJECTED'
          && prepared.state.effect_possible === true && prepared.state.created_draft === false
          && prepared.state.operation_id === preparationRequest.operation_id
          && prepared.state.session_id === session.metadata.sessionId;
        const failedDraft = normalCleanup && !lastSavedPackage
          && preparationRequest?.intent === 'new_draft' && prepared?.operation_id === preparationRequest.operation_id
          && prepared.state?.status === 'NOT_READY' && prepared.state.reason === 'NATIVE_MESSAGE_BOX_BLOCKED'
          && prepared.state.phase === 'exact_workflow_ready' && prepared.state.created_draft === true
          && prepared.state.effect_possible === true && prepared.state.operation_id === preparationRequest.operation_id
          && prepared.state.session_id === session.metadata.sessionId;
        // A refused navigation did not move the page. Retain the last issued
        // draft identity for teardown only; workspaceReady remains false.
        const refusedDraftNavigation = normalCleanup && !lastSavedPackage
          && refusedNavigationFor(prepared, preparationRequest, ownedUnsavedDraft?.state, session.metadata.sessionId);
        const refusedOpenedState = refusedOpenedNavigation && !lastSavedPackage && !reopenedSave
          && prepared === refusedOpenedNavigation.preparation
          && prepared.identity === refusedOpenedNavigation.identity
          && prepared.state?.trace?.[0]?.control_tid === refusedOpenedNavigation.controlTid
          && refusedNavigationFor(prepared, preparationRequest, refusedOpenedNavigation.ready, session.metadata.sessionId)
          && refusedNavigationBeforeClick(prepared.state, preparationRequest) ? refusedOpenedNavigation.ready : null;
        const cleanupState = refusedOpenedState ?? (refusedDraftNavigation ? ownedUnsavedDraft.state : prepared?.state);
        const currentOpen = ownedOpens.get(openedPackageKey(cleanupState));
        const openedBinding = currentOpen ?? ownedOpenedPackage;
        const opens = [...ownedOpens.values()];
        const multipleOpens = opens.length > 1;
        // Native cleanup still verifies the exact package node, tab, account and server session.
        const openedPackage = normalCleanup && !lastSavedPackage && (session.metadata.workspaceReady === true || refusedOpenedState)
          && matchesOpenedPackage(openedBinding, cleanupState, session.metadata.sessionId) ? cleanupState.package_ref.path : null;
        const repreparedDraft = preparationRequest?.intent === 'existing_workflow' && !preparationRequest.graph_navigation
          && prepared.after_refused_navigation !== true && !!ownedUnsavedDraft?.tab_tid && !!ownedUnsavedDraft.account
          && cleanupState?.navigation_origin_tab_tid === ownedUnsavedDraft.tab_tid
          && cleanupState.session_id === session.metadata.sessionId
          && cleanupState.operation_id === preparationRequest.operation_id && prepared.operation_id === preparationRequest.operation_id;
        const unsavedDraft = failedDraft || normalCleanup && !lastSavedPackage
          && (preparationRequest?.intent === 'new_draft'&&cleanupState?.created_draft === true
            || preparationRequest?.intent === 'existing_workflow'&&(preparationRequest.graph_navigation||prepared?.after_refused_navigation===true||repreparedDraft)&&cleanupState?.status==='READY'
              &&!!ownedUnsavedDraft&&ownedUnsavedDraft.document_id===cleanupState.document_id
              &&ownedUnsavedDraft.tab_tid===(cleanupState.navigation_origin_tab_tid??cleanupState.workflow_ref?.tab_tid)
              &&ownedUnsavedDraft.account===cleanupState.loginom_account)
          && (refusedDraftNavigation || session.metadata.workspaceReady === true && cleanupState?.status === 'READY'
            || cleanupState?.status === 'NOT_READY' && cleanupState.reason === 'CANCELLED'
              && cleanupState.target_verified === true && cleanupState.ownership_verified === true)
          && cleanupState?.document_id && cleanupState.workflow_ref?.tab_tid
          && cleanupState.package_ref?.persisted === false
          && cleanupState.package_ref.path === null;
        const packagePath = config.acceptanceCleanupPackage ?? (normalCleanup ? lastSavedPackage?.path ?? openedPackage ?? (failedOpen ? preparationRequest.package_path : null) : userProfile && savedPackages.size === 1 ? savedPackages.keys().next().value : null);
        const saveOperationId = normalCleanup ? lastSavedPackage?.operation_id : savedPackages.get(packagePath);
        const checkCleanupAdmission = () => {
          // Draining a cancelled worker does not resolve an unknown effect.
          const unsettled = actionRuntime.hasUnsettledWork() || recovery.unsettled();
          const documentId=cleanupState?.document_id;
          const saveSequence=lastSavedPackage?.document_id===documentId?lastSavedPackage?.sequence??-1:-1;
          const uncertain=[...uncertainOperations.values()].some(entry=>entry.documentId===documentId&&entry.sequence>saveSequence);
          if (normalCleanup && (unsettled || uncertain)) return {status:'BLOCKED',reason:'AMBIGUOUS_OPERATION',logged_out:false};
          actionRuntime.assertPreparationAllowed();
          if (unsettled || clipboardUncertain || heldLeases.size > 0) throw Error('Unsettled work prevents package cleanup');
        };
        let cleanup;
        if (packagePath || normalCleanup) {
          if (lifecycleCleanupFailed) cleanup = {status:'BLOCKED', reason:'CLEANUP_OR_OPERATION_UNCONFIRMED'};
          else if (!prepared?.attempted) cleanup = {status:'SKIPPED_UNPREPARED', session_id:session.metadata.sessionId};
          else {
            try {
              const blocked = checkCleanupAdmission();
              if (blocked) cleanup = blocked;
              else if (multipleOpens && (session.metadata.workspaceReady !== true || !currentOpen || reopenedSave
                  || !opens.every(open =>
                    open.document_id === cleanupState.document_id && open.loginom_account === cleanupState.loginom_account
                    && open.session_id === session.metadata.sessionId)
                  || !opens.some(open => open.package_ref.path === packagePath))) {
                cleanup = {status:'BLOCKED', reason:'PACKAGE_INVENTORY_CHANGED'};
              } else if (session.metadata.workspaceReady !== true && !(openedPackage && refusedOpenedState) && !unsavedDraft && !failedOpen || !packagePath && !unsavedDraft || !saveOperationId && !openedPackage && !unsavedDraft && !failedOpen
                  || normalCleanup && lastSavedPackage && lastSavedPackage.document_id !== prepared.state?.document_id) {
                cleanup = {status:'BLOCKED', reason:'CONFIRMED_SAVE_REQUIRED'};
              } else cleanup = await browserGate(async () => {
                const blocked = checkCleanupAdmission();
                if (blocked) return blocked;
                if (failedOpen || failedDraft) {
                  const options = {sessionId:session.metadata.sessionId, operationId:preparationRequest.operation_id,
                    packagePath, ...(failedDraft ? {unsavedDraft:true} : {}),
                    loginomUrl:config.loginomUrl, loginomBuild:prepared.state.target?.loginom_build};
                  // NOT_READY has no account/document. Bind them inside the same
                  // browser gate to the original preparation and server session.
                  const binding = parseFailedOpenBinding(await browser.callTool({name:'browser_run_code_unsafe',
                    arguments:{code:makeFailedOpenCleanupCode({...options, bindOnly:true})}}, undefined, {timeout:30000}), options);
                  const cleanupOptions = {...options, documentId:binding.document_id, account:binding.account};
                  const response = await browser.callTool({name:'browser_run_code_unsafe',
                    arguments:{code:makeFailedOpenCleanupCode(cleanupOptions)}}, undefined, {timeout:30000});
                  return parsePackageCleanupResult(response, cleanupOptions);
                }
                let tabTid = cleanupState.workflow_ref?.tab_tid;
                if(unsavedDraft&&ownedUnsavedDraft)tabTid=ownedUnsavedDraft.tab_tid;
                if(openedPackage&&cleanupState.navigation_origin_tab_tid)
                  tabTid=openedBinding.package_tab_tid??openedBinding.workflow_ref?.tab_tid;
                if (!tabTid && cleanupState.package_ref?.path === packagePath) tabTid = cleanupState.package_tab_tid;
                // The reopened package is a new node in a new tab. Bind it like
                // open_package to an already active package: no gesture, same
                // document/account/path. The native tab guard stays unchanged.
                // Nothing to wait for on an active package: keep binding plus
                // cleanup (30 s) inside the host close budget (45 s).
                if (reopenedSave && reopenedSave.path === packagePath && reopenedSave.preparation === prepared
                    && !unsavedDraft && !openedPackage) {
                  let bound = null;
                  try {
                    const code = makeWorkspacePrepareCode({loginomUrl:config.loginomUrl, compatibility:pinnedActions.compatibility,
                      sessionId:session.metadata.sessionId, operationId:'cleanup-rebind-'+randomUUID(), intent:'open_package',
                      packagePath, timeoutMs:5000, bindOpenOnly:true});
                    bound = structuredClone(redactor.redact(parseWorkspacePreparation(await browser.callTool({name:'browser_run_code_unsafe',
                      arguments:{code}}, undefined, {timeout:6000}))));
                  } catch {}
                  const accepted = bound?.status === 'READY' && bound.effect_possible === false && bound.created_draft === false
                    && bound.document_id === prepared.state.document_id && bound.loginom_account === prepared.state.loginom_account
                    && bound.package_ref?.path === packagePath && bound.package_ref.persisted === true;
                  await recordExecution({phase:'reopened_package_cleanup_binding', package_path:packagePath, accepted, state:bound});
                  if (!accepted) return {status:'BLOCKED', reason:'REOPENED_PACKAGE_UNBOUND'};
                  tabTid = bound.workflow_ref.tab_tid;
                }
                if (!tabTid) return {status:'BLOCKED', reason:'TAB_IDENTITY_CHANGED'};
                const cleanupOptions = {
                  sessionId:session.metadata.sessionId, documentId:cleanupState.document_id,
                  // Managed runtimes have no replay login account; the cleanup
                  // binds to the account observed at workspace preparation.
                  tabTid, account:cleanupState.loginom_account??config.replayLoginUser,
                  packagePath, unsavedDraft, loginomUrl:config.loginomUrl,
                  // Reuse the last confirmed mode for this document and workflow (Open or dock_node_apply).
                  diagnosticReadOnly: !!openedPackage && cleanupState.package_ref.read_only === true,
                  loginomBuild:session.metadata.targetIdentity?.loginom_build ?? cleanupState.target?.loginom_build,
                };
                if(normalCleanup){
                  const edited=(mutationOrder.get(cleanupState.document_id)??-1)>(lastSavedPackage?.sequence??-1);
                  // A fresh draft is the baseline. An unexpected dirty read
                  // after our Save still requires positive mutation evidence.
                  cleanupOptions.cliDiscard=cleanupState.status!=='READY'||(!edited&&lastSavedPackage)?'require_clean':
                    edited?'unsaved_mutations':'no_mutations';
                }
                if (multipleOpens) {
                  // A multi-package discard needs a clean history across the whole session.
                  const cleanSession = normalCleanup && cleanupState.status === 'READY'
                    && !lastSavedPackage && !reopenedSave && savedPackages.size === 0 && saveAdmissions.size === 0
                    && mutationOrder.size === 0 && mutationReceipts.size === 0 && uncertainOperations.size === 0;
                  cleanupOptions.cliDiscard = cleanSession ? 'no_mutations' : 'require_clean';
                  cleanupOptions.ownedPackages=opens.map(open => ({
                    operationId:open.operation_id, packagePath:open.package_ref.path,
                    tabTid:open.package_tab_tid ?? open.workflow_ref.tab_tid, readOnly:open.package_ref.read_only === true,
                  }));
                }
                let code=makePackageCleanupCode(cleanupOptions);
                if(refusedOpenedState){
                  const {controlTid} = refusedOpenedNavigation;
                  const reservation = controlTid ? {id:preparationRequest.operation_id, controlTid,
                    request:{session:cleanupOptions.sessionId,ref:preparationRequest.workflow_ref,navigation:preparationRequest.graph_navigation}} : null;
                  code=withCleanupPreparation(code, openedBinding.operation_id, originalOpenSession, 'ORIGINAL_OPEN_SESSION_UNCONFIRMED', reservation);
                }else if(unsavedDraft&&repreparedDraft)
                  code=withCleanupPreparation(code, prepared.operation_id, repreparedDraftSession, 'DRAFT_PREPARATION_UNCONFIRMED');
                const response = await browser.callTool({name:'browser_run_code_unsafe', arguments:{code}}, undefined, {timeout:30000});
                return parsePackageCleanupResult(response, cleanupOptions);
              });
            } catch { cleanup = {status:'BLOCKED', reason:'CLEANUP_OR_OPERATION_UNCONFIRMED'}; }
          }
          cleanup = {...cleanup, session_id:session.metadata.sessionId,
            save_operation_id:saveOperationId ?? null,
            ...(normalCleanup ? {package_path:packagePath ?? null, policy:unsavedDraft?'unsaved_draft':openedPackage||failedOpen?'opened_saved_package':'last_confirmed_own_save'} : {})};
          if(normalCleanup&&cleanup.unsaved_mutations_discarded===true&&process.connected)
            await new Promise(resolve=>process.send({event:'package_unsaved_mutations_discarded'},resolve));
          try {
            await writeFile(join(session.directory,normalCleanup?'saved-package-cleanup.json':'package-cleanup.json'), JSON.stringify(cleanup,null,2)+'\n', {mode:0o600});
            await recordExecution({event:normalCleanup?'managed_saved_package_cleanup':config.acceptanceCleanupPackage?'isolated_package_cleanup':'saved_package_cleanup', cleanup});
          } catch (error) {
            if (config.acceptanceCleanupPackage) {
              if (error && typeof error === 'object') {
                try { error.acceptance_cleanup_refused = true; } catch {}
                if (error.acceptance_cleanup_refused === true) throw error;
              }
              throw Object.assign(Error('Acceptance package cleanup evidence write failed', { cause: error }), { acceptance_cleanup_refused: true });
            }
            cleanup = {...cleanup, status:'BLOCKED', reason:'CLEANUP_EVIDENCE_UNCONFIRMED'};
          }
          if (config.acceptanceCleanupPackage && !['SUCCEEDED','SKIPPED_UNPREPARED'].includes(cleanup.status)) return {
            browser_transport_closed:false, browser_process_terminated:false, clipboard_leases_retained:heldLeases.size,
            acceptance_cleanup_refused:true, package_cleanup:cleanup,
          };
        }
        await server.close(); const closed=await closeClients();
        if (closed[1].status === 'fulfilled') await awaitBrowserExit();
        const browserTransportClosed = closed[1].status === 'fulfilled' && browserProcessTerminated;
        if (browserTransportClosed) {
          await session.artifactStore.releaseUploads();
          await Promise.allSettled([...heldLeases].map(async lease => {
            await lease.release(); heldLeases.delete(lease);
          }));
        }
        // A failed transport close does not prove that an unconfirmed paste has
        // stopped. Retain leases while this process lives; process exit still
        // releases kernel locks and is not cross-process recovery evidence.
        if(lifecycleCleanupFailed&&!cleanup)throw Error('Runtime lifecycle cleanup is unconfirmed');
        return { browser_transport_closed: browserTransportClosed,
          browser_process_terminated: browserProcessTerminated, clipboard_leases_retained: heldLeases.size,
          ...(cleanup ? {package_cleanup:cleanup} : {}) };
      })();
      return closing;
    } };
  } catch (error) {
    await closeClients();
    throw error;
  }
}

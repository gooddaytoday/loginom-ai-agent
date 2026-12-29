import { actionReply } from './action-reply.mjs';
import {nodeResultReply} from './node-result-reply.mjs';
import {packageComparisons} from './package-comparison.mjs';
import { hiddenExports, nodeReadExports, readPackageGraph } from './node-read-exports.mjs';
import {boundedUserToolReply} from './user-response-budget.mjs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { catalogStartup, readCatalog, combineCatalogs, connectRemote, selectToolGroups } from './catalog.mjs';
import { makeClipboardCode, runClipboardTransfer, createSerialGate, clipboardTool } from './clipboard.mjs';
import { createSkillLoader, prepareTool } from './skill.mjs';
import { readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {isReadCall, savedPackagePath} from './write-outcome.mjs';
import { openArchive } from './archive.mjs';
import { diagnoseConnection } from './diagnostics.mjs';
import { browserDownloadEnvironment } from './browser-launch.mjs';
import { actionDescribeTool, pinActionCatalog, assertCatalogTarget, validateActionParameters, BUNDLED_CATALOG_RELEASES } from './action-catalog.mjs';
import { createActionRuntime, parseCapabilityResult, saveResultForDiagnostics } from './executor.mjs';
import { runBrowserCapability } from './browser-unload-dialog.mjs';
import { withCodeLibrary } from './browser-code-library.mjs';
import { sessionLossCode, sessionLostText } from './connection-recovery.mjs';
import {createCandidateNodeSupport} from './node-support.mjs';
import {NODE_ADD_ONLY_MODE,NODE_TYPES} from './node-contracts.mjs';
import {mutateGraph,readGraph} from './node-target-browser.mjs';
import {openPreparedOutputPort} from './node-port-open.mjs';
import {readNodePortOutput} from './node-port-output.mjs';
import {workspaceUiCapability} from './workspace-ui.mjs';
import {schemaRowCountEvent} from './schema-row-counts.mjs';
import {isNodeApiTool,dispatchNodeApi} from './node-api.mjs';
import { editedDraftAdvice, makeWorkspacePrepareCode, makeWorkspaceStepCode, parseWorkspacePreparation, prepareWorkspaceSession, requirePreparedWorkspace, workspaceObserveTool, packageReadOnlyAdvice } from './workspace.mjs';
import { makeBrowserGeometryCode, parseBrowserGeometry } from './browser-geometry.mjs';
import { createExecutionJournal } from './execution-journal.mjs';
import { discardAuditFiles, writeAuditFile } from './audit-file-writer.mjs';
import {createRedactor, maskKnownValues, technicalText} from './redact.mjs';
import {javascriptSourceReceiptSchema} from './javascript-source-read-schema.mjs';
import {javascriptContextReceiptSchema} from './javascript-context-read.mjs';
import { createRecoveryContext } from './recovery-context.mjs';
import { outcomeVerification } from './outcome-verification.mjs';
import { withLoginomMetadata } from './loginom-feed-metadata.mjs';
import { createHostArtifactAdmission, codexInputIdentity } from './host-artifacts.mjs';
import { compactActionResult, compactNodeRequestFailure, userResultSchema, compactKnowledgeBundle, loginomFeedMetadata, loginomSaveMetadata, createSaveTextMask, withSavedPackageGraph } from './user-results.mjs';
import { recordLocalDiagnostics } from './local-diagnostics.mjs';
import { createUserWorkflowBindings, userNodeTool, userActionTool, userActionInventory, userActionKeys } from './user-workflow.mjs';
import { makePackageCleanupCode, makeFailedOpenCleanupCode, parseFailedOpenBinding, parsePackageCleanupResult } from './package-cleanup.mjs';
import { makePackageSwitchCloseCode, parsePackageSwitchCloseResult } from './package-switch-close.mjs';
import { createPackageStateReader, ownsAllPages, packageQuitTarget, packageTarget, readPackageState as readOwnedPackage } from './package-state.mjs';
import {makeSavedPackageStateCode,parseSavedPackageState,readSavedPackageState,savedPackageStateAdvice} from './package-persistence.mjs';
import {compareSavedPackageGraph,makeSavedPackageGraphCode,makeSavedPackageReleaseCode,parseSavedPackageRead,readSavedPackageFacts,savedGraphMessage,savedNodeSettings,savedPackageReadRejected,savedPackageReleaseState} from './saved-package-graph.mjs';
import { createStorageBinding, requireStorageDestination, withStorageIdentity,isServerDownloadTool } from './storage-policy.mjs';
import { createBrowserRecovery, makeRecoveryPageProbeCode, parseRecoveryPageProbe } from './browser-recovery.mjs';
import {agentCopyAdvice, createPackageCopy, packageCopyPath, PackageCopyError} from './package-copy.mjs';
import {offersResume,createStepRetry,provesNoEffect,withStepFields} from './step-retry.mjs';
import {runtimeCallTimeout} from '../../src/call-timeout.mjs';
import {awaitDeliveryStep} from './artifact-delivery-timeout.mjs';

export { actionReply };

const diagnosticTool = {
  name: 'dock_diagnostics', description: 'Inspect the pinned Dock runtime and archive, and check Dock, sources, skill and Loginom connectivity. Does not activate archiving or log in to Loginom.',
  inputSchema: { type: 'object', properties: { checkConnections: { type: 'boolean', default: true } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
};

// The bare codes mislead: the agent would read "closed" as a package closed in Loginom.
const copyReviewSkips = {
  original_changed:'the original is no longer the version the copy was made from',
  original_missing:'the original file no longer exists',
  copy_missing:'the file of the copy no longer exists',
  unchanged:'both files are identical',
  too_large:'the original or the copy is larger than 2 MiB',
  busy:'an earlier operation on the copy is not settled',
  closed:'the copy was discarded or has replaced the original',
};

export function browserProcessEnvironment(browserRoot, { platform = process.platform, environment = process.env, profile } = {}) {
  const inherited = { ...getDefaultEnvironment(), PLAYWRIGHT_BROWSERS_PATH: browserRoot, ...browserDownloadEnvironment(profile, platform) };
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

export async function createBridge(config, session, { browserTransport: managedBrowserTransport, startup: startupOptions, lastLoginomReply, reauthenticateReload, packageCopy, presentCopyReview, presentNodeReply, protectOperation, browserSecrets = [], nodeOutputPages, personTouched } = {}) {
  if (config.closeSavedPackageOnShutdown !== undefined && typeof config.closeSavedPackageOnShutdown !== 'boolean'
      || config.closeSavedPackageOnShutdown === true && config.acceptanceCleanupPackage)
    throw Error('Invalid private saved-package cleanup policy');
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
  const deliverAction = (outcome, observe = false) => actionReply(userProfile ? compactActionResult(outcome, {
    wireSize: value => Buffer.byteLength(JSON.stringify(actionReply(value, { userProfile })), 'utf8'),
  }) : outcome, { observe, userProfile });
  const userWorkflows = createUserWorkflowBindings();
  let nativeStepDocument=null;
  let userBundleDelivered = false;
  // Identity of a READY new draft whose user-v1 reply this bridge refused.
  let undeliveredDraft = null;
  // The page keeps what first went under an ID for good, so a preparation without an operation_id gets one of its own:
  // under one default for all, the second package of a conversation never opened. Only the same request sent again keeps
  // its ID, and its receipt answers it. `unnamed` is the last of them as it was asked for.
  let unnamed = null;
  const unnamedPreparationId = (args, preparation) => {
    const { intent = 'new_draft', package_path = null, workflow_ref = null, graph_navigation, copy_for_edit = false } = args;
    const asked = { intent, package_path, workflow_ref, ...(graph_navigation ? { graph_navigation } : {}) };
    const { operation_id: heldId, ...held } = JSON.parse(preparation?.identity ?? '{}');
    // An agent copy is held under its own path, whichever way it was asked for.
    const repeated = /^prepare(-[0-9a-f-]{36})?$/.test(heldId) && (!copy_for_edit && isDeepStrictEqual(asked, held)
      || unnamed?.id === heldId && isDeepStrictEqual({ ...asked, copy_for_edit }, unnamed.asked));
    const id = repeated ? heldId : unnamed || preparation ? 'prepare-' + randomUUID() : 'prepare';
    if (id !== unnamed?.id) unnamed = { id, asked: { ...asked, copy_for_edit } };
    return id;
  };
  const logResult = async (tool, result) => {
    if (!userProfile || session.metadata.workspaceReady !== true) return;
    // The source receipt is delivered only to the caller. A diagnostics copy
    // would retain exact executable text outside the owned source-read record.
    if(tool==='dock_node_read'&&['source','context'].includes(result?.kind))return;
    try { await recordLocalDiagnostics(config.stateDir, 'dock:' + session.metadata.sessionId,
      [{ event: 'tool.full_result', tool_name: tool, dock_session_id: session.metadata.sessionId, host_pid: process.pid,
        result: saveResultForDiagnostics(result, redactor.text) }],
      { knownSecrets: [config.apiKey] }); }
    catch { session.metadata.localDiagnosticsIncomplete = true; }
  };
  let remote;
  const browser = withCodeLibrary(new Client({ name: 'loginom-dock-browser', version: session.metadata.client }),
    [workspaceUiCapability, readGraph, mutateGraph, openPreparedOutputPort, readNodePortOutput]);
  const remoteTransport = () => new StreamableHTTPClientTransport(new URL(config.endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${config.apiKey}` }, redirect: 'error' },
  });
  const browserTransport = managedBrowserTransport ?? new StdioClientTransport({
    command: process.execPath,
    args: [session.browserCli, '--config', session.browserConfig],
    env: browserProcessEnvironment(session.browserRoot, { profile: session.metadata.profile }),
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
  let receiptOrdinal = 0;
  const receiptSequence = {id:randomUUID(),next:()=>++receiptOrdinal};
  // A newly prepared package must never inherit confirmations from the previous one.
  let packageSaveFloor=0;
  let openedPackage=null;
  let createdWorkspace=null;
  const knownSecrets = [config.apiKey, ...browserSecrets];
  const maskSavedGraph = createSaveTextMask(knownSecrets);
  let savedFileRead;
  let interruptedOpen = false;
  const savedFileReleased = async () => {
    if (!savedFileRead) return true;
    try {
      const response=await browser.callTool({name:'browser_run_code_unsafe',
        arguments:{code:makeSavedPackageReleaseCode(savedFileRead.token)}},undefined,{timeout:2000});
      const state=savedPackageReleaseState(response);
      if (state==='released') {
        savedFileRead=undefined;
        return true;
      }
      if (state==='unavailable') savedFileRead.restartRequired=true;
    } catch {}
    return false;
  };
  const readSavedFile = async (options, operationId) => {
    if (savedFileRead && !(await savedFileReleased())) throw Error('Previous saved package stream release is unconfirmed');
    const token = randomUUID();
    const code = makeSavedPackageGraphCode({...options, token});
    savedFileRead = {token,operationId};
    try {
      const response = await browser.callTool({name:'browser_run_code_unsafe',arguments:{code}},undefined,{timeout:24000});
      if (savedPackageReadRejected(response)) savedFileRead = undefined;
      const file = parseSavedPackageRead(response);
      savedFileRead = undefined;
      return file;
    } catch (error) {
      if (error instanceof McpError && error.code === ErrorCode.MethodNotFound) savedFileRead = undefined;
      else await savedFileReleased();
      throw error;
    }
  };
  const savedFileCleanupError=()=>savedFileRead?.restartRequired?{code:'SAVED_PACKAGE_READ_RESTART_REQUIRED',
    message:'The previous saved package read could still hold an open stream. Restart the Loginom runtime before another Save. Do not repeat a confirmed Save.'}
    :{code:'SAVED_PACKAGE_READ_CLEANUP_PENDING',
    message:'The previous saved package read may still lock the file. Save is blocked until native release is confirmed. Do not repeat a confirmed Save.'};
  let lastSavedPackage = null;
  // The conversation retains Save evidence after the old document loses ownership.
  let lastConfirmedSave = null;
  let ownedUnsavedDraft = null;
  const uploadedPackages = new Set();
  // Save As closes the package and reopens it in a new tab. Until a new
  // preparation, the original receipt no longer owns that tab for cleanup.
  let reopenedSave = null;
  let closing, shutdownStarted = false;
  const skill = createSkillLoader({ resources: config.resources });
  let clipboardUncertain = false;
  let actionRuntime = null;
  let pinnedActions = null;
  let recoveryContext = null;
  const redactor=createRedactor(knownSecrets,{sanitizeNativeErrors:true});
  const nodeOutputRedactor=nodeOutputPages&&createRedactor(knownSecrets);
  const recordExecution = createExecutionJournal({ directory: session.directory,
    metadata: session.metadata, redactor });
  const startup = catalogStartup(startupOptions);
  const probePreparedPage = async (binding, { signal } = {}) => {
    const response = await browser.callTool({ name: 'browser_run_code_unsafe',
      arguments: { code: makeRecoveryPageProbeCode(binding) } }, undefined, { timeout: 15000, signal });
    return parseRecoveryPageProbe(response, binding);
  };
  // The session that this window was prepared in is gone for good, and its unsaved scheme with it.
  let workspaceLost = null;
  const provenLoss = async () => {
    const binding = session.metadata.storageBinding;
    if (!workspaceLost && !binding) return false;
    const response = await browser.callTool({ name: 'browser_run_code_unsafe', arguments: { code: sessionLossCode(binding ?? {}) } },
      undefined, { timeout: 20000 }).catch(() => null);
    const [, reason, alive] = /^### Result\n\{"lost":(?:"([a-z_]+)"|null),"alive":(true|false)\}/.exec(response?.content?.[0]?.text ?? '') ?? [];
    if (workspaceLost) workspaceLost.alive = alive === 'true';
    if (workspaceLost || !reason) return !!workspaceLost;
    workspaceLost = { reason, alive: alive === 'true' };
    await recordExecution({ phase: 'workspace_lost', reason });
    return true;
  };
  // No reference of the lost scheme is valid any more. The Host replaces the window, unless a person may be at work in it.
  const closeLostWorkspace = async ({ operationId, since }) => {
    if (!workspaceLost.next) {
      const state = session.metadata.workspacePreparation?.state, save = saveAdmissions.get(operationId);
      const saved = lastSavedPackage?.document_id === state?.document_id ? lastSavedPackage?.path
        : state?.package_ref?.persisted === true ? state.package_ref.path : undefined;
      const path = save?.path ?? saved;
      workspaceLost.next = { arguments: path ? { intent: 'open_package', package_path: path } : { intent: 'new_draft' }, instruction:
        (save ? 'The save to this file was under way when the session ended. Open the file and read its scheme first: if the last changes are there, the save was written; do not repeat it. '
          + (saved && saved !== path ? 'If the file does not exist, open ' + saved + '. ' : '')
          : path ? 'This is the last saved file of this work. ' : 'This work was never saved, so its draft is gone: build it again. ')
        + 'All earlier document_id, workflow_id and node_id are invalid. Repeat only what the opened scheme lacks, and tell the user which file you opened and what had to be repeated.' };
      await browser.callTool({ name: 'browser_run_code_unsafe', arguments: {
        code: 'async page=>page.evaluate(()=>{globalThis.__loginomDockPreparationV1=undefined;})' } }, undefined, { timeout: 5000 }).catch(() => {});
      Object.assign(session.metadata, { workspaceReady: false, workspacePreparation: undefined, storageBinding: undefined, workflowRef: null });
    }
    workspaceLost.replace = !workspaceLost.alive && await personTouched?.(since) === false;
    return { tool: 'dock_prepare', ...workspaceLost.next, instruction: (workspaceLost.replace || workspaceLost.alive ? ''
      : 'The user may be working in the Loginom window, so it stays open: ask them to finish there and to close it, or to sign in again there. Then make this call. ') + workspaceLost.next.instruction };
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
      openedPackage={documentID:opened.document_id,workflowID:opened.workflow_ref.workflow_id,path};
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
      actionRuntime = createActionRuntime({ pinned, receiptSequence,
        protectOperation,
        cacheDirectory:join(session.directory,'server-cache'),
        ...(replay?createCandidateNodeSupport({targetOrigin:config.loginomUrl?new URL(config.loginomUrl).origin:undefined,targetBuild:pinned.compatibility?.loginom_build,storageDirectories:config.storageDirectories,redactor}):{}),
        getStorageBinding: () => session.metadata.storageBinding ?? null,
        getPreparationReceipt: operationId => {
          const preparation=session.metadata.workspacePreparation;
          return operationId===preparation?.operation_id&&session.metadata.workspaceReady===true
            &&preparation.state?.status==='READY'&&preparation.state.operation_id===operationId?preparation.state:null;
        },
        getNodeContractPins: () => ({...pinned.pins, skillRevision:session.metadata.skillRevision, loginomProfile:session.metadata.targetIdentity ?? pinned.compatibility}),
        artifactStore:session.artifactStore, allowCandidate: replay, onRecord:recordExecution, redactor,
        browserRecovery: config.browserRecovery === true && userProfile,nodeOutputRedactor,nodeOutputPages,personTouched,lastLoginomReply,
        ...(userProfile && { provenLoss, closeLostWorkspace }),
        ...(userProfile&&managedBrowserTransport&&config.loginomUrl?{retainedWorkspace:{
          origin:new URL(config.loginomUrl).origin,pathname:new URL(config.loginomUrl).pathname,
          sessionId:session.metadata.sessionId,expectedBuild:pinned.compatibility?.loginom_build}}:{}),
        ...(userProfile ? { probePreparedPage } : {}),
        ...(userProfile && config.storageDirectories && reauthenticateReload ? {
          reopenNodePackage: input => reopenNodePackage({...input,saveWorkspace:()=>session.save(catalog)}),
        } : {}),
        targetOrigin: config.loginomUrl ? new URL(config.loginomUrl).origin : undefined, execute: async (code, { onPendingReconnect, onStorageIdentityRefusal, ...options } = {}) => {
        const binding=session.metadata.storageBinding;
        if(config.storageDirectories&&!binding&&onStorageIdentityRefusal)return onStorageIdentityRefusal;
        const response = await runBrowserCapability(browser,
          config.storageDirectories ? withStorageIdentity(code, binding, options.storageSession, onPendingReconnect, onStorageIdentityRefusal) : code,
          options, { onDeclined: ({ started }) => recordExecution({ phase: 'browser_leave_page_declined', started }) });
        try{return parseCapabilityResult(response,{redactor});}
        catch(error){
          if(error.message==='Pinned browser capability returned no typed result'){
            const cause=technicalText(redactor,error.cause?.message??'');
            await recordExecution({phase:'browser_capability_untyped',
              cause:Buffer.from(cause).subarray(0,2048).toString().replace(/�$/, '')});
          }
          throw error;
        }
      } });
    }
    const groups = selectToolGroups(config.mode ?? 'classic', {
      remoteTools, browserTools,
      commonLocalTools: [diagnosticTool, clipboardTool, prepareTool],
      executorLocalTools: [diagnosticTool, prepareTool, workspaceObserveTool, ...(actionRuntime?.tools ?? [])],
    });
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
    }
    await session.save(catalog);
    // The recovery lease is a temporary part of the catalog outside its hashed static tools.
    // T4 for saves: a confirmed Save whose package state could not be read. The
    // runtime rereads path and dirty state itself after the model's browser work.
    const saveRecoveries = new Map();
    let userCloseReceipt;
    let deferredClose;
    // The Save the user chose at quit for the bound package. Shutdown cleanup
    // closes it while it stays this document's last confirmed Save.
    let quitSavedPackage = null;
    const readPackageState = createPackageStateReader(session.metadata, config.loginomUrl, {
      runtimeId:receiptSequence.id,
      isPreparationBound(preparation) {
        // Keep the old preparation available for recovery. Its receipt belongs
        // to the package before Save, until another preparation binds the page.
        const previous = reopenedSave?.preparation;
        return !previous || previous.operation_id !== preparation.operation_id
          || previous.state?.document_id !== preparation.state?.document_id;
      },
    });
    const readDeferredClose = async (page, busy) => {
      const close = deferredClose;
      if (!close || close.page !== page || session.metadata.workspacePreparation !== close.preparation || !ownsAllPages(page)) return;
      const inventory = await readPackageState(page, lastConfirmedSave, busy, true, true);
      if (inventory?.open === false && deferredClose === close) return {inventory, receipt:close.receipt};
    };
    const readSavedState = async save => {
      const prepared = session.metadata.workspacePreparation?.state;
      const options = { sessionId: session.metadata.sessionId, documentId: prepared?.document_id,
        account: prepared?.loginom_account ?? config.replayLoginUser, packagePath: save.path,
        loginomUrl: config.loginomUrl, loginomBuild: session.metadata.targetIdentity.loginom_build };
      const response = await browser.callTool({ name: 'browser_run_code_unsafe',
        arguments: { code: makeSavedPackageStateCode(options) } }, undefined, { timeout: 15000 });
      return parseSavedPackageState(response, options);
    };
    const savedFileOptions = (admission, prepared, account) => ({
      origin:new URL(config.loginomUrl).origin,build:session.metadata.targetIdentity.loginom_build,
      path:admission.path,tabTid:prepared.workflow_ref.tab_tid,documentId:prepared.document_id,sessionId:session.metadata.sessionId,
      account,afterSave:true,
    });
    const readSaveGraph = async (admission, operationId, prepared, savedState, expectedVersion) => {
      const identity={save_operation_id:operationId,package_path:admission.path};
      if (admission.savedFile) admission.savedFile={fileExists:null};
      try {
        const before=actionRuntime.savedGraphBefore(operationId);
        if(!savedState||prepared?.document_id!==admission.document_id) throw Error('Saved graph binding unavailable');
        if(config.storageDirectories)requireStorageDestination(admission.path,config.storageDirectories,'packages');
        const intendedLabels=actionRuntime.saveNodeLabels(prepared.document_id,prepared.workflow_ref.workflow_id);
        admission.savedFile={fileExists:null};
        const file=await readSavedFile(savedFileOptions(admission,prepared,savedState.account),operationId);
        const {graphs,evidence,fileExists,packageGraphMatch}=await readSavedPackageFacts({file,before});
        if (expectedVersion && !isDeepStrictEqual(expectedVersion,evidence?.file)) throw Error('Saved package version changed after Save');
        admission.savedFile={fileExists,evidence,packageGraphMatch};
        if(!graphs||!before) throw Error('Saved graph comparison unavailable');
        if(evidence?.file) {
          await recordExecution({phase:'saved_package_node_settings_observed',operation_id:operationId,
            file_version:evidence.file,nodes:savedNodeSettings(graphs)}).catch(()=>{});
        }
        const graph=await compareSavedPackageGraph({bytes:file.bytes,graphs,before,intendedLabels});
        admission.savedGraph={...identity,status:'compared',...graph};
      } catch {
        admission.savedGraph={...identity,status:'unavailable'};
      }
    };
    function confirmedSavedFileVersion(admission) {
      const version = admission?.confirmedFileVersion;
      return version && isDeepStrictEqual(version,admission.savedFile?.evidence?.file) ? version : undefined;
    }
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
        // The agent's own clicks there are no touch of the person, and they can change the package.
        openedPackage?.changes?.push('dock_browser_recovery');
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
        return { status: receipt.status, facts: receipt.facts, receipt_id: receipt.id, state,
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
    async function observeStep(scope,signal,includeNativeLinks=false,continuation){
      const code=makeWorkspaceStepCode({loginomUrl:config.loginomUrl,build:session.metadata.targetIdentity.loginom_build,
        sessionId:session.metadata.sessionId,workflowRef:{...scope.workflow_ref,document_id:scope.document_id},
        readGraph,types:NODE_TYPES,inspectState:true,includeNativeLinks,continuation});
      return parseCapabilityResult(await browser.callTool({name:'browser_run_code_unsafe',arguments:{code}},
        undefined,{timeout:6000,signal}),{redactor}).output;
    }
    const stepRetry=userProfile&&managedBrowserTransport&&actionRuntime?createStepRetry({
      workspace:()=>session.metadata.workspaceReady===true?session.metadata.workspacePreparation?.state:null,
      observe:(scope,signal,id)=>observeStep(scope,signal,false,id&&actionRuntime.stepContinuationWindow(id)),
      busy:()=>recovery.unsettled()||clipboardUncertain||heldLeases.size>0||actionRuntime.stepCheckBusy(),
      unsettled:()=>actionRuntime.hasUnsettledWork(),
      receipt:id=>actionRuntime.stepReceipt(id),
      rebound:id=>actionRuntime.stepReboundScope(id),
      checkContinuation:(id,signal,graph)=>actionRuntime.checkStepContinuation(id,signal,graph),
      markEditedDraft:actionRuntime.markEditedDraft,isEditedDraft:actionRuntime.isEditedDraft,isAgentDraft:actionRuntime.isAgentDraft,
      manualGraphEditObserved:actionRuntime.manualGraphEditObserved,
      settleEditedDraft:actionRuntime.settleEditedDraft,
      settleQuietStep:actionRuntime.settleQuietStep,
      inspectReleasedDraft:async(id,signal)=>deliverAction(await actionRuntime.inspect({operationId:id,signal,observeOnly:true})),
      settleUnapplied:(id,graph,signal)=>actionRuntime.settleUnappliedStep(id,graph,{signal,deadline:Date.now()+6000}),
      confirmedSave:id=>lastSavedPackage?.operation_id===id?lastSavedPackage:null,
      label:(name,args)=>redactor.text((typeof args?.target?.label==='string'&&args.target.label?args.target.label:undefined)??NODE_TYPES[args?.target?.type]?.title
        ??(name==='dock_action_run'?'Сохранение пакета':name==='dock_node_delete'?'Удаление узла':name==='dock_node_group'?'Сборка шагов в подмодель':name==='dock_node_ungroup'?'Развёртывание подмодели':'Шаг Loginom')).slice(0,240),
    }):null;
    // The agent goes on past a stopped operation (owner decision look-and-continue): find out how it ended, release it
    // with proof, or release it because its window is closed. Manual edits in an open wizard stay the user's to finish.
    const goesOn=(name,args)=>name==='dock_prepare'||!isReadCall({name,arguments:args})
      &&['dock_node_apply','dock_node_delete','dock_node_group','dock_node_ungroup','dock_node_read','dock_action_run','dock_artifact_deliver'].includes(name);
    const resumeOffered=new Set();
    const settleStopped=async(args,signal)=>{
      const held=()=>stepRetry.blockedOperation()?.id??actionRuntime.stoppedOperation();
      const id=held();
      if(!id||id===args?.operation_id)return;
      const bounded=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
      const ask=async(name,request)=>{
        const reply=await callTool({params:{name,arguments:request}},{signal:bounded}).catch(()=>null);
        signal.throwIfAborted();
        await stepRetry.finish(name,request,reply,undefined,bounded);
        return reply;
      };
      const inspected=await ask('dock_operation_inspect',{operation_id:id});
      // The inspection releases manual edits once the user has closed that wizard; until then they stay the user's.
      if(actionRuntime.isEditedDraft(id)){
        const startedAt=stepRetry.startedAt(id);
        if(startedAt===undefined||await personTouched?.(startedAt)!==false)return;
        actionRuntime.disownDraft(id);
        stepRetry.disownDraft(id);
      }
      // The step can go on from where it stopped: say so once before giving it up.
      if(held()===id&&offersResume(inspected,id)&&!resumeOffered.has(id)){resumeOffered.add(id);return;}
      if(held()===id)await ask('dock_operation_recover',{operation_id:id,strategy:'abandon_operation',recovery_operation_id:'continue-'+randomUUID()});
      if(held()===id)await stepRetry.releaseQuiet(id,bounded);
      signal.throwIfAborted();
    };
    // A Dock request may wait in the gate while a recovery action settles: recheck the lease inside it.
    const dockGate = (name, operation) => browserGate(async () => {
      if (recovery.refusesDock(name))
        throw new Error('Browser recovery holds the page. Finish or stop dock_browser_recovery before further Dock actions.');
      return operation();
    });
    const server = new Server({ name: 'loginom-dock', version: session.metadata.client }, {
      capabilities: { tools: {} },
      instructions: 'To create, change or execute a scenario, first activate the bundled loginom-automation skill. Browser Loginom tools are available after activation. Help and diagnostics do not require dock_prepare. ' + (userProfile ? 'Call dock_prepare, then get the selected node parameter schema with dock_action_describe. Use dock_artifact_deliver for attachments and dock_node_apply for each complete node lifecycle. Keep issued identities and wait on the original operation_id. Follow next_step on failure; inspect uncertain effects before continuing. Save the package at the end. Low-level UI actions are unavailable in this profile.' : ['executor-preview', 'executor-replay'].includes(config.mode)
        ? `This process is pinned to ${config.mode}. Call dock_prepare. Plan and complete the user's goal using verified actions plus dock_workspace_observe and bounded dock_ui_action gestures. An action failure is feedback: inspect, diagnose, repair in this same session, verify and continue. For AMBIGUOUS call dock_operation_inspect; bind UI repairs to the pending operation or use dock_operation_recover. Never bypass uncertain in-flight work with a new ID. Raw JavaScript/browser tools are unavailable; the mode cannot change during this session.`
        : 'Call dock_prepare for scenario work after skill activation. It returns dynamic readiness, input artifacts and local skill pins. Dock provides shared knowledge and a local browser. Source files and live DOM take precedence over recalled context. All clipboard copy/paste must use dock_clipboard_transfer so other Dock sessions cannot overwrite it during the operation. The installed native adapter activates shared session archiving after successful preparation. Check dock_diagnostics for actual archive activation and delivery state.'),
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...structuredClone(catalog.tools), ...recovery.listTools(browserTools)] }));
    const stateCheck = () => new PackageCopyError('state_check_required');
    const notApplied = () => Object.assign(new PackageCopyError('not_applied'), {noEffect:true});
    const invokeCopyTool = (name, args, signal) => {
      if (signal?.aborted) throw notApplied();
      return callTool({params:{name,arguments:args}}, {signal}, null, undefined, undefined, true);
    };
    const forgetCopyPreparation = () => {
      session.metadata.workspaceReady = false;
      delete session.metadata.workspacePreparation;
      session.metadata.targetIdentity = null;
      session.metadata.workflowRef = null;
    };
    let schemaResetDocument;
    async function resetSchemaCounts(signal) {
      const documentId=session.metadata.workspacePreparation?.state?.document_id;
      if(!documentId)return;
      schemaResetDocument=documentId;
      const event={kind:'reset',documentId,origin:new URL(config.loginomUrl).origin,build:session.metadata.targetIdentity?.loginom_build};
      try{
        const code=`async page=>({status:'SUCCEEDED',phase:'observed',action_key:'workspace.schema_reset',action_revision:'1',
          effect_possible:false,error:null,trace:[],output:{reset:await page.evaluate(${schemaRowCountEvent.toString()},${JSON.stringify(event)})}})`;
        const response=await browser.callTool({name:'browser_run_code_unsafe',arguments:{
          code:config.storageDirectories?withStorageIdentity(code,session.metadata.storageBinding):code,
        }},undefined,{timeout:3000,signal});
        if(parseCapabilityResult(response,{redactor}).output?.reset===true&&schemaResetDocument===documentId)
          schemaResetDocument=undefined;
      }catch{ /* A lost reset reply must not expose old receipts. */ }
    }
    // A Save refused before it began leaves nothing else in the journal, and the next one is refused for the same reason.
    const recordSaveRefusal = async (args, reply) => {
      let outcome;
      try { outcome = JSON.parse(reply.content[0].text); } catch { outcome = {error:{message:String(reply?.content?.[0]?.text).slice(0,500)}}; }
      if (outcome.status === 'SUCCEEDED') return;
      await recordExecution({phase:'package_save_refused', operation_id:args?.operation_id ?? null, action_key:args?.action_key,
        status:outcome.status, effect_possible:outcome.effect_possible, error:outcome.error}).catch(() => {});
    };
    const executePackageSave = async (kind, path, operationId, signal) => {
      const response = await invokeCopyTool('dock_action_run', {
        operation_id:operationId, action_key:kind, parameters:{path, conflict_policy:'replace'},
      }, signal);
      const outcome = JSON.parse(response.content[0].text);
      if (outcome.effect_possible === false && outcome.cleanup_complete === true && outcome.status !== 'SUCCEEDED')
        throw notApplied();
      if (lastConfirmedSave?.operation_id !== operationId || lastConfirmedSave.path !== path
          || outcome.operation_id !== operationId
          || outcomeVerification(outcome, pinnedActions.actions.get(kind)).domain_effect.state !== 'verified')
        throw stateCheck();
    };
    const copyStorage = packageCopy?.storage;
    const comparisons = presentCopyReview && copyStorage && packageComparisons({
      storage:copyStorage, prepared:()=>session.metadata.workspacePreparation?.state,
    });
    let preparedCopy;
    let reviewingSaveID;
    function inspectReviewingSave(operationId, signal) {
      if (reviewingSaveID === undefined || operationId !== reviewingSaveID) return;
      requirePreparedWorkspace(session.metadata);
      return actionRuntime.inspect({operationId, signal, observeOnly:true}).then(outcome => deliverAction(outcome));
    }
    const copies = packageCopy && createPackageCopy({
      ...packageCopy,
      async record(event) {
        await recordExecution(event);
        if(event.phase==='package_copy_not_applied'&&event.reason==='staging_rolled_back')
          await resetSchemaCounts();
      },
      async checkpoint(path, signal, requireClean) {
        const state = await copyStorage.workspace(path);
        if (!state?.modified) return;
        if (requireClean) throw new PackageCopyError('copy_changed');
        if (state.running || state.readOnly || session.metadata.workspaceReady !== true
            || session.metadata.workspacePreparation?.state?.package_ref?.path !== path) throw notApplied();
        await executePackageSave('package.save_checkpoint', path, 'package-copy-checkpoint-' + randomUUID(), signal);
        if ((await copyStorage.workspace(path))?.modified !== false) throw stateCheck();
      },
    });
    function checkedCopyFailure(error) {
      const path=error.data.packagePath;
      const message=error.code==='checked_source_changed'
        ? 'Проверенный пакет изменился. Проверьте пакет заново. Путь: '+path
        : 'Откройте рабочую копию проверенного пакета через dock_prepare с copy_for_edit: true. Путь: '+path;
      return {isError:true,content:[{type:'text',text:JSON.stringify({
        status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,prepared:false,error:{code:error.code,message},
      })}]};
    }
    function ownsUnsavedWorkspace(prepared) {
      return !!ownedUnsavedDraft && prepared?.package_ref?.persisted === false
        && prepared.package_ref.path === null && prepared.document_id === ownedUnsavedDraft.document_id
        && prepared.workflow_ref?.tab_tid === ownedUnsavedDraft.tab_tid
        && prepared.loginom_account === ownedUnsavedDraft.account;
    }
    async function matchesCreatedPackageVersion(prepared) {
      const pkg = prepared?.package_ref;
      return pkg?.persisted === true && pkg.read_only !== true && packageCopyPath(pkg.path)
        && copies.matchesCreatedPackageVersion(pkg.path).catch(() => false);
    }
    function rememberCreatedWorkspace(prepared, sequence) {
      createdWorkspace = {sequence, path:prepared.package_ref.path, documentID:prepared.document_id,
        account:prepared.loginom_account, tabTid:prepared.workflow_ref.tab_tid};
    }
    function ownsCreatedWorkspace(prepared) {
      const pkg = prepared?.package_ref;
      return createdWorkspace && createdWorkspace.sequence > packageSaveFloor
        && pkg?.persisted === true && pkg.read_only !== true && pkg.path === createdWorkspace.path
        && prepared.document_id === createdWorkspace.documentID && prepared.loginom_account === createdWorkspace.account
        && prepared.workflow_ref?.tab_tid === createdWorkspace.tabTid;
    }
    async function packageEditAccess(prepared) {
      const path = prepared?.package_ref?.path;
      const access = await copies.editAccess(path);
      if (access === 'draft') return access;
      if (access !== 'unowned') return;
      if (ownsUnsavedWorkspace(prepared)) return 'new';
      if (uploadedPackages.has(path)) return 'upload';
      if (ownsCreatedWorkspace(prepared)) return 'created';
      const floor = packageSaveFloor;
      if (await matchesCreatedPackageVersion(prepared) && floor === packageSaveFloor
          && prepared === session.metadata.workspacePreparation?.state) {
        // Keep edit access on this tab even if a later overwrite check fails.
        rememberCreatedWorkspace(prepared, receiptSequence.next());
        return 'created_version';
      }
    }
    async function matchesDirtySaveVersion(prepared) {
      const save=saveAdmissions.get(lastConfirmedSave?.operation_id);
      const version=save?.confirmedFileVersion;
      return save?.followupPreparation === prepared && version
        && isDeepStrictEqual(version,await packageCopy.storage.verifiedVersion(save.path).catch(()=>null));
    }
    const recordCreatedPackage = async (path, operationId, version) => {
      const recorded=await copies.rememberCreatedPackage(path,version).catch(()=> 'write_failed');
      if(recorded!==true) await recordExecution({
        phase:recorded==='write_failed'?'created_package_ownership_not_recorded':'created_package_version_not_recorded',
        operation_id:operationId,reason:recorded==='write_failed'?'journal_write_failed'
          :version?'file_version_unverified':'save_unverified'}).catch(()=>{});
      return recorded===true;
    };
    async function copyForComparison() {
      const path = session.metadata.workspacePreparation?.state?.package_ref?.path;
      if (path && await copies?.draftFor(path)) return path;
    }
    // Execute runs the node and all that stands before it. A step on an export has its own question about that export.
    function runChain(request, step) {
      if (request.finish !== 'execute') return null;
      const { document_id, workflow_ref, target } = request, own = target.ref?.node_id;
      const sources = [...request.inputs ?? [], ...request.variable_inputs ?? []].map(({ source }) => source.node_id);
      return { document_id, workflow_ref, step, starts: [...new Set([...own ? [own] : [], ...sources])],
        own: step && own && target.type.startsWith('exports.') ? [{ guid: own, type: target.type }] : [] };
    }
    // Consent belongs to a package: its copies and versions share the ids of their nodes.
    const consentPackage = () => {
      const prepared = session.metadata.workspacePreparation?.state;
      return prepared?.package_ref?.path ?? prepared?.document_id;
    };
    // The exports the agent has executed itself, each after its own question.
    const ranExports = [];
    // Links of the scheme. An execution order has no typed ports, but the scheme names the nodes at its ends.
    const schemeLinks = graph => graph?.native_links ?? (graph?.links && (graph.foreign_links?.length ?? 0) === (graph.foreign_link_ends?.length ?? 0)
      ? [...graph.links, ...graph.variable_links ?? [], ...graph.foreign_link_ends ?? []] : undefined);
    // The exports that a run of the chain sets off and the person has not agreed to yet.
    async function plannedExports(chain, signal, agreed = []) {
      const { starts, own, step, ...read } = chain, path = await copyForComparison(), here = consentPackage();
      const approved = [...own, ...[...ranExports, ...agreed].filter(item => item.package === here)];
      if (!starts.length) return [];
      const refuse = async (code, facts) => {
        await recordExecution({ phase: 'export_plan_refused', code, ...facts }).catch(() => {});
        throw Error(code);
      };
      // The Host waits 20 s for the plan (host-port.ts), so all its looks share one deadline.
      const deadline = Date.now() + 17000, bounded = AbortSignal.any([AbortSignal.timeout(17000), ...(signal ? [signal] : [])]);
      // Loginom redraws the scheme after a step, so one unready look proves nothing.
      let graph, seen, drawn;
      for (let attempt = 0; attempt < 3 && !graph && Date.now() < deadline - 7000; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 700));
        const observation = await observeStep(read, bounded, true).catch(error => ({ failed: String(error?.message ?? error).slice(0, 200) }));
        signal?.throwIfAborted();
        const found = observation?.graph;
        seen = { failed: observation?.failed, status: observation?.status, reason: observation?.reason, same_package: !path || observation?.package_ref?.path === path,
          complete: found?.complete, interaction_ready: found?.interaction_ready, links: schemeLinks(found)?.length ?? null,
          same_workflow: found?.document_id === read.document_id && found?.workflow_ref?.workflow_id === read.workflow_ref.workflow_id };
        if (seen.status !== 'READY' || !seen.same_package || seen.complete !== true || seen.interaction_ready !== true || !seen.same_workflow) continue;
        drawn = found.nodes.map(({ ref, type, label, boundary_role }) => ({ guid: ref.node_id, type, label, boundary_role }));
        // A link the scheme cannot name stays unnamed, so another look at it would not help.
        if (seen.links === null) break;
        graph = found;
      }
      // A step on a node that is gone runs nothing and says so itself.
      if (step && drawn && !starts.every(start => drawn.some(({ guid }) => guid === start))) return [];
      // A scheme that cannot be read still leaves the package itself.
      let plan = { exports: [], hidden: starts.map(start => drawn?.find(({ guid }) => guid === start) ?? { guid: start, label: '' }) };
      if (graph) try { plan = nodeReadExports({ nodes: drawn, links: schemeLinks(graph) }, starts); }
      catch (error) { await refuse(error.message, { starts, nodes: drawn.map(({ type }) => type) }); }
      let found;
      if (plan.hidden.length) {
        const started = Date.now(), inside = await readOpenPackageGraph(read, deadline - started - 1000, bounded);
        signal?.throwIfAborted();
        found = inside.failed ? undefined : inside;
        await recordExecution({ phase: 'export_plan_looked_inside', starts, hidden: plan.hidden.map(({ guid, type }) => ({ guid, type })),
          failed: inside.failed ?? null, nodes: found?.nodes.length ?? null, links: found?.links.length ?? null, ms: Date.now() - started }).catch(() => {});
        // Nothing at all could be read. Where the scheme is there and only its links are not, the person decides about the node.
        if (!drawn && !starts.every(start => found?.nodes.some(({ guid }) => guid === start))) await refuse('LOGINOM_EXPORT_PLAN_UNREAD', { seen });
      }
      return hiddenExports(plan, starts, found, approved)
        .map(({ guid, label, type, once }) => ({ guid, label: redactor.text(label), type, package: here, ...(once && { once }) }));
    }
    const workInHand = () => actionRuntime.hasActiveWork() || actionRuntime.hasUnsettledWork();
    async function assertNoUnfinishedWork() {
      const work = { active: actionRuntime.hasActiveWork(), unsettled: actionRuntime.hasUnsettledWork(),
        recovery: recovery.unsettled(), clipboard: clipboardUncertain };
      if (!Object.values(work).some(Boolean)) return;
      await recordExecution({ phase: 'export_plan_refused', code: 'LOGINOM_EXPORT_PLAN_BUSY', work }).catch(() => {});
      throw Error('LOGINOM_EXPORT_PLAN_BUSY');
    }
    // A run may set off only what the person has agreed to; anything else is a new question. The call that follows a plan
    // without questions comes at once, so that plan still holds; the answer to a question takes the person's time.
    let quietPlan;
    const planKey = (chain, agreed = []) => JSON.stringify([chain.document_id, chain.workflow_ref.workflow_id, chain.starts, agreed.map(({ guid, type }) => [guid, type])]);
    async function verifyExports(chain, signal, approved) {
      const plan = quietPlan;
      quietPlan = undefined;
      if (plan?.key === planKey(chain, approved) && Date.now() - plan.at < 5000) return;
      if ((await plannedExports(chain, signal, approved)).length) throw Error('LOGINOM_EXPORT_PLAN_CHANGED');
    }
    async function readOpenPackageGraph({ document_id, workflow_ref }, budgetMs, signal) {
      const code = `async page=>({status:'SUCCEEDED',phase:'observed',action_key:'workspace.package_graph',action_revision:'1',effect_possible:false,error:null,trace:[],
        output:{found:await page.evaluate(${readPackageGraph.toString()},${JSON.stringify({ documentId: document_id, workflowId: workflow_ref.workflow_id, budgetMs })})}})`;
      const reply = await browser.callTool({ name: 'browser_run_code_unsafe', arguments: { code } }, undefined, { timeout: 15000, signal })
        .then(value => parseCapabilityResult(value, { redactor }).output).catch(error => ({ found: { failed: String(error?.message ?? error).slice(0, 200) } }));
      return reply?.found ?? { failed: 'No reply' };
    }
    const dispatchCall = async (request, extra, privatePackage=null, scanReceipt=undefined, projectSave, copyAction=false, quitSave) => {
      const requestStartedAt=Date.now();
      // Any other call may change what the plan saw.
      if (request.params.arguments?.operation_id !== quietPlan?.operationId) quietPlan = undefined;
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
      let copyStarted = false;
      let copyOpened = false;
      try {
        if (request.params.name === 'dock_prepare') {
          let args = request.params.arguments ?? {};
          validateActionParameters(prepareTool.inputSchema, args);
          // The package picker addresses the account folder («Моя папка») as /user; storage knows it as /<account>.
          if (config.userFolder && args.package_path?.startsWith('/user/'))
            args = { ...args, package_path: config.userFolder + args.package_path.slice('/user'.length) };
          if (args.copy_for_edit === true && (!copies || privatePackage || args.intent !== 'open_package' || !args.package_path))
            throw Error('copy_for_edit requires a managed existing server package');
          const packageDeadline=privatePackage?Date.now()+Math.min(args.timeout_ms??120000,runtimeCallTimeout('dock_prepare',args)-5000):null;
          const remaining=()=>{
            const ms=packageDeadline-Date.now();
            if(ms<1)throw Error('Local package preparation deadline elapsed');
            return ms;
          };
          if (args.operation_id === undefined)
            args = { ...args, operation_id: unnamedPreparationId(args, session.metadata.workspacePreparation) };
          if (userProfile) {
            const previous=session.metadata.workspacePreparation;
            const prior=previous?.identity&&JSON.parse(previous.identity);
            const old=prior?.workflow_ref,supplied=args.workflow_ref;
            const original=prior?.intent==='existing_workflow'&&args.intent===prior.intent
              &&args.operation_id===prior.operation_id
              &&(previous.state?.status==='READY'||previous.refreshVerified===true)
              &&['document_id','workflow_id','tab_tid','prefix'].every(key=>old?.[key]===supplied?.[key])
              &&old?.navigation_path?.length===supplied?.navigation_path?.length
              &&old?.navigation_path?.every((part,i)=>part.tid===supplied.navigation_path[i].tid&&part.label===supplied.navigation_path[i].label);
            args=original?{...args,workflow_ref:old}:userWorkflows.normalizePreparation(args);
          }
          await admitHostArtifacts(args.host_context_token, codexInputIdentity(request.params));
          let preparationRequest = { operation_id: args.operation_id, intent: args.intent ?? 'new_draft',
            package_path: privatePackage?.upload.destination??args.package_path??null, workflow_ref: args.workflow_ref ?? null,
            ...(args.graph_navigation?{graph_navigation:args.graph_navigation}:{}) };
          // The refused reply never issued this draft. A new_draft retry under
          // another ID reconciles it with the original receipt, not a second package.
          if (undeliveredDraft && undeliveredDraft === session.metadata.workspacePreparation?.identity
              && session.metadata.workspaceReady === true && preparationRequest.intent === 'new_draft'
              && preparationRequest.package_path === null) preparationRequest = JSON.parse(undeliveredDraft);
          const sharedSource = copies && !privatePackage && preparationRequest.intent === 'open_package'
            && packageCopyPath(preparationRequest.package_path) && preparationRequest.package_path.startsWith('/common/');
          if (config.storageDirectories && preparationRequest.package_path && !sharedSource)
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
            const preparation = await dockGate(request.params.name, async () => {
              const blocked = stepRetry?.blockedOperation();
              const requestedPreparation = preparationRequest;
              if (userProfile && !blocked && !actionRuntime.hasUnsettledWork() && await provenLoss()) {
                const next_step = await closeLostWorkspace({since:Date.now()-600000});
                if (!workspaceLost.alive) return {refusal:{isError:true,content:[{type:'text',text:JSON.stringify({status:'NOT_APPLIED',effect_possible:false,
                  cleanup_complete:true,prepared:false,code:'LOGINOM_SESSION_LOST',message:sessionLostText,next_step})}]}};
                // Somebody has signed in again in this window: the work goes on in it.
                workspaceLost = null;
              }
              const previous = session.metadata.workspacePreparation;
              const copyForEdit = args.copy_for_edit === true;
              const readOnly = isReadCall({name:'dock_prepare', arguments:args, packageArtifact:privatePackage});
              const held = blocked && JSON.parse(session.metadata.workspacePreparation?.identity ?? 'null');
              const boundCopyPreparation = preparedCopy && {...preparedCopy.request, package_path:preparedCopy.draft.path};
              // One open package at a time (owner decision 13.12.2026). prepareWorkspaceSession resets
              // readiness before prepare(), so capture the package this session holds now.
              const switchFrom = session.metadata.workspaceReady === true
                && session.metadata.workspacePreparation?.state?.status === 'READY'
                ? structuredClone(session.metadata.workspacePreparation.state) : null;
              // Reopening the package that is already open rebinds it without a second package; a saved draft is known by its Save.
              const opensAnother = ({intent, path}) => intent === 'new_draft' || intent === 'open_package'
                && ![switchFrom?.package_ref?.path, lastSavedPackage?.path].includes(path);
              const switchCloseOptions = dryRun => {
                const persisted = switchFrom.package_ref?.persisted === true;
                return {sessionId: session.metadata.sessionId, documentId: switchFrom.document_id,
                  account: switchFrom.loginom_account, packagePath: persisted ? switchFrom.package_ref.path : null,
                  unsavedDraft: !persisted, tabTid: switchFrom.workflow_ref?.tab_tid, loginomUrl: config.loginomUrl,
                  loginomBuild: session.metadata.targetIdentity?.loginom_build ?? switchFrom.target?.loginom_build, dryRun};
              };
              // Loginom calls a renamed or copied package modified as soon as it opens for writing. That is nothing to
              // lose if this conversation opened the file itself (bornModified, below), no call of the agent could change
              // it (changes) and the person has not touched the window since.
              let untouched = false;
              const openedHere = () => openedPackage?.path === switchFrom.package_ref?.path && openedPackage?.documentID === switchFrom.document_id;
              const nothingToLose = async () => openedHere() && openedPackage.bornModified !== undefined && !openedPackage.changes.length
                && await personTouched?.(openedPackage.bornModified) === false;
              const changeNote = async () => {
                if (!openedHere()) return '';
                if (openedPackage.changes?.length) return ' The first call of the agent that could change it was ' + openedPackage.changes[0] + '.';
                if (openedPackage.bornModified === undefined) return '';
                return ' Loginom marked it modified on opening, and ' + (await personTouched?.(openedPackage.bornModified) === true
                  ? 'the user worked in the Loginom window since then.' : 'Dock cannot tell whether the user changed it since then.');
              };
              // prepare() drops readiness and an agent copy is created before it: prove the current package closable
              // first, so a refused switch leaves no copy bound to this conversation (live j08) and the package that
              // still has to be saved stays prepared.
              const switchBlocked = async () => {
                if (!switchFrom) return null;
                const checkOptions = switchCloseOptions(true);
                let checked;
                try {
                  const response = await browser.callTool({name: 'browser_run_code_unsafe',
                    arguments: {code: makePackageSwitchCloseCode(checkOptions)}}, undefined, {timeout: 30000});
                  checked = parsePackageSwitchCloseResult(response, checkOptions);
                } catch { checked = {closed: false, reason: 'SWITCH_CHECK_UNAVAILABLE'}; }
                await recordExecution({phase: 'package_switch_check', operation_id: preparationRequest.operation_id,
                  package_path: checkOptions.packagePath, reason: checked.reason});
                if (['WOULD_CLOSE', 'NOTHING_OPEN'].includes(checked.reason)) return null;
                const unsaved = checked.reason === 'UNSAVED_CHANGES';
                if (unsaved && copies && (untouched = await nothingToLose())) return null;
                const foreign = unsaved && !!copies && !await packageEditAccess(session.metadata.workspacePreparation?.state);
                // Without a copy, only unsaved changes need the package kept prepared; prepare() reports the rest.
                if (!copyForEdit && !unsaved) return null;
                const noCopy = copyForEdit ? ' No agent copy was created.' : '';
                // The host settles a copy write only from a top-level NOT_APPLIED refusal without effect (live j08 #2).
                const refusal = {status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true, prepared: false,
                  code: unsaved ? 'PREVIOUS_PACKAGE_UNSAVED' : 'PREVIOUS_PACKAGE_OPEN', operation_id: preparationRequest.operation_id,
                  previous_package: {path: checkOptions.packagePath, closed: false},
                  message: unsaved
                    ? 'Only one package is open at a time, and the open package ' + (checkOptions.packagePath ?? '(unsaved draft)')
                      + ' has unsaved changes.' + await changeNote() + ' ' + (foreign ? 'It is not the agent copy, so you cannot save it: ask the user to save or close it in the Loginom window'
                        : 'Save them with dock_action_run package.save_checkpoint'
                          + (checkOptions.packagePath ? ' to its path' : ' to a path in the user folder')
                          + ', or ask the user to close it in the Loginom window without saving') + '; then call dock_prepare again.' + noCopy
                    : 'Only one package is open at a time, and the open package cannot be closed safely now (' + checked.reason
                      + '). Finish its open dialog or running work, then call dock_prepare again.' + noCopy};
                return {isError: true, content: [{type: 'text', text: JSON.stringify(refusal)}]};
              };
              const closePreviousPackage = async (options, recovering) => {
                if (recovering || !switchFrom || !opensAnother({intent: options.intent, path: options.packagePath})) return null;
                const persisted = switchFrom.package_ref?.persisted === true;
                const currentPath = persisted ? switchFrom.package_ref.path : null;
                const refuse = (reason, message, effectPossible = false) => ({refusal: {status: 'NOT_READY', reason,
                  effect_possible: effectPossible, created_draft: false, authenticated: true, operation_id: options.operationId,
                  session_id: session.metadata.sessionId, previous_package: {path: currentPath, closed: false}, message}});
                if (actionRuntime.hasUnsettledWork() || recovery.unsettled() || clipboardUncertain || heldLeases.size > 0)
                  return refuse('PREVIOUS_PACKAGE_BUSY', 'Only one package is open at a time, and the open package still has '
                    + 'unsettled work. Inspect or resolve that operation before opening another package.');
                const closeOptions = switchCloseOptions(false);
                let closed;
                try {
                  const response = await browser.callTool({name: 'browser_run_code_unsafe',
                    arguments: {code: makePackageSwitchCloseCode(closeOptions)}}, undefined, {timeout: 30000});
                  closed = parsePackageSwitchCloseResult(response, closeOptions);
                  if (closed.reason === 'UNSAVED_CHANGES' && untouched && await nothingToLose()) {
                    await copyStorage.close(currentPath, true);
                    closed = {closed: true, reason: null, effect_possible: true, discarded: true};
                  }
                } catch { closed = {closed: false, reason: 'SWITCH_CLOSE_UNCONFIRMED', effect_possible: true}; }
                await recordExecution({phase: 'package_switch_close', operation_id: options.operationId,
                  package_path: currentPath, unsaved_draft: !persisted, closed: closed.closed, reason: closed.reason ?? null,
                  effect_possible: closed.effect_possible, ...(closed.discarded && {discarded: true})});
                if (!closed.closed && closed.reason !== 'NOTHING_OPEN') {
                  if (closed.reason === 'UNSAVED_CHANGES')
                    return refuse('PREVIOUS_PACKAGE_UNSAVED', 'Only one package is open at a time, and the open package '
                      + (currentPath ?? '(unsaved draft)') + ' has unsaved changes. Save them with dock_action_run '
                      + 'package.save_checkpoint' + (currentPath ? ' to its path' : ' to a path in the user folder')
                      + ', or ask the user to close it in the Loginom window without saving; then call dock_prepare again.');
                  if (closed.effect_possible)
                    return refuse('PREVIOUS_PACKAGE_CLOSE_UNCONFIRMED', 'Closing the open package before the switch was not '
                      + 'confirmed. Do not open another package: observe the workspace with dock_workspace_observe and report '
                      + 'its state to the user.', true);
                  return refuse('PREVIOUS_PACKAGE_OPEN', 'Only one package is open at a time, and the open package cannot be '
                    + 'closed safely now (' + closed.reason + '). Finish its open dialog or running work, then call dock_prepare again.');
                }
                lastSavedPackage = null; openedPackage = null; ownedUnsavedDraft = null; deferredClose = null;
                return {closed: {path: currentPath, unsaved_draft: !persisted, status: 'closed', ...(closed.discarded && {discarded: true}),
                  instruction: 'Only one package is open at a time, so the previous package was closed'
                    + (closed.discarded ? ' without saving: Loginom marked it modified on opening, and nobody had changed it' : '') + '. Its workflow refs are '
                    + 'no longer valid; to return to it, open it again with dock_prepare(intent:"open_package", package_path).'}};
              };
              let edit;
              if (blocked && copyForEdit && preparedCopy && isDeepStrictEqual(requestedPreparation, preparedCopy.request)
                  && isDeepStrictEqual(boundCopyPreparation, held)) {
                actionRuntime.assertPreparationAllowed();
                edit = await copies.reusePrepared(preparedCopy.draft, extra.signal, extra.checkedCopySHA256);
              }
              if (blocked && !(copyForEdit ? edit : isDeepStrictEqual(requestedPreparation, held))) {
                const instruction = blocked.retainedDraftChanged
                  ? 'Ask the user to finish or cancel the step with manual edits in Loginom. Then inspect the original operation before preparing another workspace.'
                  : 'Inspect the original operation and resolve the blocked step before preparing another workspace.';
                return {refusal:{isError:true,content:[{type:'text',text:JSON.stringify({
                  status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,prepared:false,
                  code:blocked.retainedDraftChanged?'RETAINED_DRAFT_CHANGED':'OPERATION_STILL_PENDING',
                  message:'Workspace preparation is blocked by operation_id '+blocked.id+'.',
                  next_step:{tool:'dock_operation_inspect',arguments:{operation_id:blocked.id},instruction},
                })}]}};
              }
              if (copies && !copyAction) {
                if (copyForEdit) {
                  if (!edit) {
                    actionRuntime.assertPreparationAllowed();
                    const refused = await switchBlocked();
                    if (refused) return {refusal: refused};
                    copyStarted = true;
                    edit = await copies.execute('begin', {
                      originalPath:requestedPreparation.package_path,
                      checkedSHA256:extra.checkedCopySHA256,operationId:request.params.arguments?.operation_id ?? null,
                    }, extra.signal, packageCopy.copyWriteID?.(), undefined, packageCopy.reservedPaths?.() ?? []);
                  }
                  copyOpened = true;
                  preparationRequest = {...preparationRequest, package_path:edit.path};
                } else {
                  const path = preparationRequest.package_path ?? session.metadata.workspacePreparation?.state?.package_ref?.path;
                  const draft = await copies.guard(path, {readOnly});
                  if (draft && (preparationRequest.intent === 'new_draft' || path !== draft))
                    throw Error(agentCopyAdvice(draft));
                }
              }
              // A repeated preparation reconciles its own receipt; only another package needs the open one closed.
              if (!copyForEdit && opensAnother({intent: preparationRequest.intent, path: preparationRequest.package_path})
                  && !isDeepStrictEqual(preparationRequest, JSON.parse(session.metadata.workspacePreparation?.identity ?? 'null'))) {
                actionRuntime.assertPreparationAllowed();
                const refused = await switchBlocked();
                if (refused) return {refusal: refused};
              }
              const recoverInterruptedRead = userProfile && managedBrowserTransport && readOnly && !copyAction
                && preparationRequest.intent === 'open_package' && !actionRuntime.hasUnsettledWork()
                && !clipboardUncertain && heldLeases.size === 0;
              // A package that is open in the window already can hold the person's edits: only a file that was not open
              // before, in a window nobody touched meanwhile, was opened by this preparation.
              const openingPath = copies && preparationRequest.intent === 'open_package' ? preparationRequest.package_path : null;
              const openingSince = Date.now();
              const wasClosed = openingPath && await copyStorage.workspace(openingPath).then(open => open === null, () => false);
              const state = await prepareWorkspaceSession({ metadata: session.metadata,
              request: preparationRequest, signal: extra.signal, redactor,
              assertAllowed() {
                extra.signal.throwIfAborted(); actionRuntime.assertPreparationAllowed();
                // 11 (owner decision 15.12): cards survive transitions inside the package (existing_workflow,
                // Подмодель); new_draft and open_package change the package. document_id names the page, not the package.
                if (preparationRequest.intent !== 'existing_workflow') userWorkflows.resetDescriptions();
              },
              async prepare({ recoverOnly, refreshVerified, request: originalRequest }) {
                if (!config.loginomUrl) throw new Error('Workspace preparation requires the configured Loginom URL');
                const options = {...workspaceOptions(originalRequest),captureFailure:true,recoverInterruptedRead,
                  copySourcePath:edit?.originalPath??null};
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
                  extra.onUploadVerified?.(proof);
                  if(extra.signal.aborted||Date.now()>=packageDeadline)return {status:'NOT_READY',
                    reason:extra.signal.aborted?'CANCELLED':'DEADLINE',effect_possible:false,created_draft:false,authenticated:true,
                    operation_id:preparationRequest.operation_id,target:identity.target};
                }
                const switched = await closePreviousPackage(options, recoverOnly || refreshVerified);
                if (switched?.refusal) return switched.refusal;
                const code = makeWorkspacePrepareCode({ ...options, recoverOnly, refreshVerified,
                  storageBinding:privatePackage?session.metadata.storageBinding??null:null,
                  ...(privatePackage?{timeoutMs:remaining()}:{}) });
                const response = await browser.callTool({ name: 'browser_run_code_unsafe', arguments: {
                  code:privatePackage?withStorageIdentity(code,session.metadata.storageBinding):code,
                } }, undefined, { timeout: privatePackage?remaining()+1000:125000 });
                const {preparation_error, ...parsed} = parseWorkspacePreparation(response, document=>{nativeStepDocument=document;});
                const state = structuredClone(redactor.redact(parsed));
                if (preparation_error) state.preparation_error = preparation_error;
                if (switched?.closed) state.previous_package = switched.closed;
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
              if (state.status === 'READY' && preparationRequest.intent !== 'existing_workflow'
                  && (state.operation_id !== previous?.operation_id || state.document_id !== previous?.state?.document_id)) {
                packageSaveFloor = receiptOrdinal;
                if (state.created_draft === true || preparationRequest.intent === 'open_package') actionRuntime.notePackageChange?.();
                const path = preparationRequest.package_path;
                // Preparing the package that is still open again keeps what is known about it since its real opening.
                const { bornModified, changes = [] } = !wasClosed && openedPackage?.path === path
                  && openedPackage?.documentID === state.document_id ? openedPackage : {};
                openedPackage = preparationRequest.intent === 'open_package' && state.package_ref?.persisted === true
                  && path && state.package_ref.path === path
                  ? { documentID: state.document_id, workflowID: state.workflow_ref.workflow_id, path, bornModified, changes } : null;
                if (openedPackage && wasClosed && path === openingPath
                    && await copyStorage.workspace(path).then(open => open?.modified === true, () => false)
                    && await packageEditAccess(session.metadata.workspacePreparation?.state) !== 'draft'
                    && await personTouched?.(openingSince) === false)
                  openedPackage.bornModified = openingSince;
              }
              if(state.status==='READY'&&preparationRequest.intent==='new_draft'&&state.created_draft===true
                &&state.package_ref?.persisted===false&&state.package_ref.path===null)
                ownedUnsavedDraft={document_id:state.document_id,tab_tid:state.workflow_ref?.tab_tid,account:state.loginom_account};
              if(state.status==='READY'&&ownedUnsavedDraft?.document_id===state.document_id
                &&ownedUnsavedDraft.tab_tid===state.workflow_ref?.tab_tid&&ownedUnsavedDraft.account===state.loginom_account
                &&state.package_ref?.persisted===false&&state.package_ref.path===null)
                ownedUnsavedDraft.state=structuredClone(state);
              if (copies && !copyAction && state.status === 'READY') {
                const path = state.package_ref?.path;
                const draft = await copies.guard(path, {readOnly});
                if (draft && path !== draft) {
                  session.metadata.workspaceReady = false;
                  throw Error('Prepared workflow is outside this conversation\'s agent copy '+draft+'. Other packages, including '
                    +'the original, are not worked on here: continue in the copy with dock_prepare(intent:"open_package", package_path:"'
                    +draft+'"). The user saves the copy or replaces the original from the save card, or starts a new conversation.');
                }
                if (edit && path === edit.path) preparedCopy = {request:requestedPreparation,draft:edit};
                else if (path !== boundCopyPreparation?.package_path || !isDeepStrictEqual(requestedPreparation, boundCopyPreparation))
                  preparedCopy = undefined;
                const operationId=lastSavedPackage?.operation_id;
                const admission=saveAdmissions.get(operationId);
                const binding=admission?.pendingReadback;
                if (preparationRequest.intent === 'existing_workflow' && binding && admission.sequence > packageSaveFloor
                    && state.document_id === admission.document_id && state.loginom_account === binding.account
                    && state.workflow_ref.workflow_id === admission.workflow_id && state.workflow_ref.tab_tid === binding.tabTid
                    && path === admission.path && state.package_ref.persisted === true && state.package_ref.read_only !== true) {
                  rememberCreatedWorkspace(state,admission.sequence);
                  const version=admission.confirmedFileVersion;
                  const savedState=version && await readSavedState(admission).catch(()=>null);
                  if (savedState?.modified === false) {
                    await readSaveGraph(admission,operationId,state,savedState,version);
                    if (admission.savedFile?.packageGraphMatch === true && confirmedSavedFileVersion(admission)
                        && await recordCreatedPackage(path,operationId,version))
                      delete admission.pendingReadback;
                  }
                }
              }
              if (localPackageUpload && state.status === 'READY' && state.package_ref?.path === localPackageUpload.destination)
                uploadedPackages.add(localPackageUpload.destination);
              if (userProfile && session.metadata.workspaceReady === true) userWorkflows.remember({...state, skill_revision: session.metadata.skillRevision});
              return {workspace:state};
            });
            if (preparation.refusal) return preparation.refusal;
            workspace = preparation.workspace;
            if (workspace.reason === 'LOGINOM_DISCONNECTED') {
              interruptedOpen = true;
              return withLoginomMetadata({isError:true,content:[{type:'text',
                text:'Loginom lost its connection while opening the saved package. Retry the read after Loginom becomes reachable.'}]},
              {kind:'read',receipt:{operationId:workspace.operation_id,state:'settled',status:'FAILED',phase:'open_interrupted'}});
            }
            if(localPackageUpload&&workspace.status!=='READY')throw Error('Local package opening was not verified: '+workspace.reason);
          }
          if (!actionRuntime) await session.save(catalog);
          if (userProfile && actionRuntime) {
            const first = !userBundleDelivered && !copyAction;
            const ready = session.metadata.workspaceReady === true;
            const types = first ? actionRuntime.describe().available_node_types : [];
            const described = first ? actionRuntime.describe({action_keys:['package.save_checkpoint'],node_types:types.slice(0,32)}) : null;
            if(first&&types.length>32)for(let offset=32;offset<types.length;offset+=32)
              described.node_types.push(...actionRuntime.describe({node_types:types.slice(offset,offset+32)}).node_types);
            const bundle = first ? compactKnowledgeBundle(described) : null;
            const agentCopy = ready && await copies?.draftFor(workspace.package_ref?.path);
            actionRuntime.noteAgentCopy?.(!!agentCopy);
            const result = { prepared: ready, sessionId: session.metadata.sessionId, skillRevision: prepared.detail.revision,
              source: prepared.detail.source,
              loginomUrl: config.loginomUrl, workspace, result_version: 'user-v1', input_artifacts: session.artifactStore.list(),
              ...(workspace?.package_ref?.read_only===true?{next_step:{instruction:packageReadOnlyAdvice}}:{}),
              ...(localPackageUpload?{local_package_upload:localPackageUpload}:{}),
              ...(agentCopy ? {agent_copy:agentCopy} : {}),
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
            const structuredContent=localPackageUpload?{local_package_upload:localPackageUpload}:undefined;
            const budget={tool:'dock_prepare',operationId:preparationRequest.operation_id,retainedStructuredContent:structuredContent};
            const prepareReply=()=>boundedUserToolReply({content:[{type:'text',text:JSON.stringify(delivered)}],
              ...(structuredContent?{structuredContent}:{})},budget);
            let reply=prepareReply();
            if(first&&ready&&reply.isError===true){
              // Preparation is a discovery step. Node rules/schemas are still
              // required through describe before apply; do not let the number
              // of registered node cards crowd out readiness or input grants.
              delivered.knowledge={...bundle,node_types:bundle.node_types.map(node=>({
                type:node.type,candidate_node_apply_available:node.candidate_node_apply_available,modes:node.modes}))};
              delivered.next_step={tool:'dock_action_describe',instruction:'The preparation catalog lists types and modes only. Request selected node_types and modes for complete semantics, rules and parameter schemas before applying nodes.'};
              reply=prepareReply();
            }
            if (ready && reply.isError !== true && !copyAction) userBundleDelivered = true;
            undeliveredDraft = ready && reply.isError === true && workspace?.created_draft === true
              && preparationRequest.intent === 'new_draft' ? session.metadata.workspacePreparation.identity : null;
            if (agentCopy && reply.isError !== true) {
              const meta = reply._meta ??= {};
              const fields = meta.loginomFields ??= {};
              fields.agentCopy = agentCopy;
            }
            return ready && !reply.isError && preparationRequest.intent === 'open_package'
              && isReadCall({name:'dock_prepare',arguments:args,packageArtifact:privatePackage}) && !copyAction
              ? withLoginomMetadata(reply, {kind:'read',receipt:{operationId:workspace.operation_id,state:'settled',status:'SUCCEEDED'}})
              : reply;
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
          // A confirmed Save can be inspected from its receipt during the optional FileStorage review.
          if (request.params.name === 'dock_operation_inspect') {
            const receipt = inspectReviewingSave(request.params.arguments?.operation_id, extra.signal);
            if (receipt) return receipt;
          }
          if(isServerDownloadTool(request.params.name)) {
            requirePreparedWorkspace(session.metadata);
            let args=request.params.arguments??{};
            validateActionParameters(actionRuntime.tools.find(t=>t.name===request.params.name).inputSchema,args);
            // Storage tools share the picker's /user name for the account folder, as dock_prepare does.
            if(config.userFolder&&typeof args.path==='string'&&(args.path==='/user'||args.path.startsWith('/user/')))
              args={...args,path:config.userFolder+args.path.slice('/user'.length)};
            let workflowReturn;
            const result=await actionRuntime.serverDownload(args,request.params.name,{signal:extra.signal,
              onWorkflowReturn:state=>{workflowReturn=state;}});
            await logResult(request.params.name,result);
            const content=[{type:'text',text:JSON.stringify(result)}];
            if(workflowReturn==='restored')content.push({type:'text',text:'Returned to the original workflow tab.'});
            if(workflowReturn==='refused')content.push({type:'text',text:'The original workflow tab was not restored, so call dock_prepare(intent="existing_workflow") before Save.'});
            return {content,structuredContent:result};
          }
          if(isNodeApiTool(request.params.name)) {
            const invoke=async()=>{
              requirePreparedWorkspace(session.metadata);
              let args=request.params.arguments??{};
              if (copies && ['dock_node_apply','dock_node_resume','dock_node_delete','dock_node_group','dock_node_ungroup'].includes(request.params.name)) {
                const prepared = session.metadata.workspacePreparation?.state, active = prepared?.package_ref?.path;
                if (!await packageEditAccess(prepared)) {
                  const message = 'Prepare an agent copy with dock_prepare(copy_for_edit:true) before editing a server package';
                  if (!userProfile || typeof active !== 'string') throw Error(message);
                  // Nothing in the request is wrong: a file saved under a new name from this conversation's open agent
                  // copy is edited back in that copy, or in its next copy while another session holds it; any other
                  // server package gets a new agent copy.
                  const draft = await copies.namedSource(active);
                  const failure = actionRuntime.requestFailure(Error(message));
                  failure.next_step = {tool:'dock_prepare',
                    arguments:{intent:'open_package', package_path:draft?.path ?? active, ...(draft?.held === false ? {} : {copy_for_edit:true})},
                    instruction:'Open the agent copy with this call. Then repeat the request on the copy with the references from the new preparation and a NEW operation_id.'};
                  const result = compactNodeRequestFailure(failure, args, {tool:request.params.name});
                  return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
                }
              }
              if(userProfile && ['dock_node_apply','dock_node_resume','dock_node_read','dock_node_delete','dock_node_group','dock_node_ungroup'].includes(request.params.name)) {
                validateActionParameters(userNodeTool(actionRuntime.tools.find(tool=>tool.name===request.params.name)).inputSchema,args);
                if(request.params.name==='dock_node_apply')args=userWorkflows.expandNode(args);
                if(request.params.name==='dock_node_read')args=userWorkflows.expandNodeRead(args);
                if(['dock_node_delete','dock_node_group','dock_node_ungroup'].includes(request.params.name))args=userWorkflows.expandGraphChange(args);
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
              if(userProfile&&['dock_node_apply','dock_node_delete','dock_node_group','dock_node_ungroup','dock_node_resume'].includes(request.params.name)
                &&session.metadata.workspacePreparation?.state?.package_ref?.read_only===true){
                const result={result_version:'user-v1',operation_id:args.operation_id??null,status:'NOT_APPLIED',phase:'request_rejected',
                  request_rejected:true,effect_possible:false,cleanup_complete:true,
                  error:{code:'PACKAGE_READ_ONLY',message:'The open package is read-only'},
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
                  // A repeated ID and unfinished work get their own answer from the start below, which then runs nothing.
                  const chain=!prior&&!workInHand()&&admission.finish==='execute'&&runChain(actionRuntime.nodeApplyPlan(admission),true);
                  if(chain)await verifyExports(chain,extra.signal,extra.approvedReadExports);
                  if(chain)ranExports.push(...chain.own.map(item=>({...item,package:consentPackage()})));
                  return actionRuntime.startNodeApply(admission,options);
                },
              }:userProfile && request.params.name === 'dock_node_read' && args.execution === 'execute' ? {
                ...actionRuntime,
                startNodeRead(admission, options) {
                  return actionRuntime.startNodeRead(admission, {
                    ...options,
                    async verifyExports(read, signal) {
                      const chain = runChain(read, false);
                      if (!chain || actionRuntime.nodeApplyWorkflow(read.operation_id)) return;
                      await assertNoUnfinishedWork();
                      await verifyExports(chain, signal, extra.approvedReadExports);
                    },
                  });
                },
              }:actionRuntime;
              await comparisons?.start(request.params.name,args);
              const result=await dispatchNodeApi(runtime,request.params.name,args,{signal:extra.signal,scanReceipt,requestStartedAt,
                continuation:extra.checkedNodeContinuation});
              await comparisons?.finish(result);
              if(userProfile)userWorkflows.rememberDelivery(result,args);
              await logResult(request.params.name,result);
              const reply=nodeResultReply(result,{userProfile,tool:request.params.name});
              if(observedPackage&&!reply.isError){
                reply.content.push({type:'text',text:JSON.stringify({kind:'dock_package_observation',package_ref:observedPackage})});
                return boundedUserToolReply(reply,{tool:request.params.name,operationId:args.operation_id});
              }
              return reply;
            };
            // Local lifecycle calls must remain available while another request is
            // awaiting browser work. The runtime owns exclusion through cleanup.
            const local=['dock_node_status','dock_node_wait','dock_node_cancel','dock_node_stop','dock_artifact_delivery_status','dock_artifact_delivery_cancel'].includes(request.params.name);
            // A step that no longer waits has no worker to stop its run: that stop works in the browser itself.
            const stopsHere=request.params.name==='dock_node_stop'&&actionRuntime.stoppedOperation()===request.params.arguments?.operation_id;
            return await (local&&!stopsHere?invoke():dockGate(request.params.name,invoke));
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
            if (quitSave && !await quitSave.admit()) return;
            let args = request.params.arguments ?? {};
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
            let tracksCreatedPackage = false;
            let copyDraft = false;
            let nextCopy = false;
            // A user-confirmed quit Save checkpoints only the pinned native package.
            // Agent tool Saves still require an owned copy.
            if (copies && !copyAction && saveRequest) {
              const prepared = session.metadata.workspacePreparation?.state;
              const active = prepared?.package_ref?.path;
              const destination = args.parameters?.path;
              if (quitSave) {
                tracksCreatedPackage = active === destination && await matchesCreatedPackageVersion(prepared);
              } else {
                const access = await packageEditAccess(prepared);
                const created = access === 'created' || access === 'created_version';
                // The agent layer knows that the file of the open copy holds a result the person has read about. The work
                // after it goes on in the next copy, which a checkpoint under that name writes: the scenario stays open and calculated.
                if (access === 'draft' && packageCopy.keptResults?.()?.includes(active)) {
                  const changed = (await copyStorage.workspace(active))?.modified !== false;
                  const next = changed && await copies.nextCopy(destination);
                  nextCopy = destination === next && args.parameters?.conflict_policy === 'fail';
                  if (!nextCopy && (changed || destination === active)) return actionReply({status:'NOT_APPLIED',action_key:args.action_key,action_revision:'1',
                    operation_id:args.operation_id??null,phase:'preconditions',effect_possible:false,cleanup_complete:true,
                    error:{code:'RESULT_KEPT',message:'The file ' + active + ' holds the result of an earlier turn and stays as it is; '
                      + (changed ? 'the changes made since go to the next copy' : 'nothing has changed since, so there is nothing to save')},
                    output:{},...(changed && {next_step:{tool:'dock_action_run',
                      arguments:{action_key:'package.save_checkpoint',parameters:{path:next,conflict_policy:'fail'}},
                      instruction:'Save the open scenario with these arguments and a NEW operation_id: it stays open, and its references stay valid.'
                        + ([active, next].includes(destination) ? '' : ' Then repeat this package.save_as with a NEW operation_id.')}})},{userProfile});
                }
                // A draft gets the name of the result as a new package would: the scenario stays open and calculated.
                const separateCopy = nextCopy || created && (args.action_key === 'package.save_as' || / черновик(?: \d+)?\.lgp$/u.test(active))
                  && args.parameters?.conflict_policy === 'fail'
                  && packageCopyPath(destination) && destination.startsWith(packageCopy.root + '/');
                const overwritesCreated = created && active === destination;
                const retainedSave = overwritesCreated && saveAdmissions.get(args.operation_id);
                // The executor validates the fingerprint of a retained Save and only reconciles or replays it.
                const replay = retainedSave && retainedSave.path === destination
                  && actionRuntime.stepReceipt(args.operation_id)?.action_key === args.action_key;
                if (overwritesCreated && !replay && access !== 'created_version'
                    && !await matchesCreatedPackageVersion(prepared)
                    && !(args.action_key === 'package.save_checkpoint' && await matchesDirtySaveVersion(prepared))) {
                  return actionReply({status:'NOT_APPLIED',action_key:args.action_key,action_revision:'1',
                    operation_id:args.operation_id??null,phase:'preconditions',effect_possible:false,cleanup_complete:true,
                    error:{code:'SAVED_PACKAGE_VERSION_UNVERIFIED',
                      message:'Версия пакета после сохранения не подтверждена по содержимому файла. Сохраните пакет отдельной копией или проверьте файл.'},
                    output:{},next_step:{tool:'dock_action_run',
                      arguments:{action_key:'package.save_as',parameters:{conflict_policy:'fail'}},
                      instruction:'Укажите новый свободный путь .lgp в своей папке Loginom и новый operation_id.'}},{userProfile});
                }
                if (!access || (active && destination !== active && !separateCopy)) {
                  // D17(в), owner decision 3: the agent's own copy is saved under a new free name in the user's folder.
                  // The copy stays open with its card; the original and every existing file stay as they are.
                  if (access === 'draft' && destination !== active && packageCopyPath(destination)
                      && destination.startsWith(packageCopy.root + '/')) {
                    const refuse = (code, message, instruction, next = {action_key:'package.save_as',parameters:{conflict_policy:'fail'}}) =>
                      actionReply({status:'NOT_APPLIED',action_key:args.action_key,action_revision:'1',operation_id:args.operation_id??null,
                        phase:'preconditions',effect_possible:false,cleanup_complete:true,error:{code,message},output:{},
                        next_step:{tool:'dock_action_run',arguments:next,instruction}},{userProfile});
                    if (args.parameters?.conflict_policy !== 'fail')
                      return refuse('REQUEST_REJECTED', 'A copy saved under a new name never replaces a file',
                        'Use conflict_policy:"fail" with a free .lgp path in your folder and a NEW operation_id. Replacing the original is chosen in the package card.');
                    try {
                      const saved = await copies.execute('save-version', {path:destination, operationId:args.operation_id}, extra.signal);
                      return actionReply({status:'SUCCEEDED',action_key:args.action_key,action_revision:'1',
                        operation_id:args.operation_id??null,phase:'verified',effect_possible:true,cleanup_complete:true,
                        output:{package_ref:{kind:'package',path:saved.path,active_identity:active},reopened:false,
                          saved_copy:{path:saved.path,from:active,original_unchanged:true}}},{userProfile});
                    } catch (error) {
                      if (error?.code === 'destination_exists') return refuse('DESTINATION_EXISTS',
                        'This name is already used by a file or a copy of this package: ' + destination,
                        'Nothing was overwritten. Choose another free .lgp name with conflict_policy:"fail" and a NEW operation_id.');
                      if (error?.code === 'save_required') return refuse('SAVE_REQUIRED',
                        'The agent copy has unsaved changes; the copy is saved in place before it is saved under a new name',
                        'Save the agent copy in place with these arguments and a NEW operation_id, then repeat this package.save_as with a NEW operation_id.',
                        {action_key:'package.save_checkpoint',parameters:{path:active,conflict_policy:'replace'}});
                      if (error?.code === 'access_denied') return refuse('REQUEST_REJECTED',
                        'Save the copy under a new name in your Loginom folder or in the folder of the original package',
                        'Choose a free .lgp name there with conflict_policy:"fail" and a NEW operation_id.');
                      throw error;
                    }
                  }
                  const message = 'Save requires the owned agent copy. Use the package card to replace an original.';
                  // The agent's own package gets another name only as a separate copy: say so instead of leaving it a draft.
                  if (created && args.action_key === 'package.save_checkpoint' && packageCopyPath(destination)
                      && destination.startsWith(packageCopy.root + '/')) return actionReply({status:'NOT_APPLIED',action_key:'request.validate',
                    action_revision:'1',operation_id:null,phase:'request_rejected',request_rejected:true,effect_possible:false,cleanup_complete:true,
                    error:{code:'REQUEST_REJECTED',message:'package.save_checkpoint keeps the path of the open package: '+active},
                    next_step:{tool:'dock_action_run',
                      arguments:{action_key:'package.save_as',parameters:{path:destination,conflict_policy:'fail'}},
                      instruction:'This gives the package its new name; use a new operation_id. The file at the old path stays.'}},{userProfile});
                  // The copy file already exists, so only a checkpoint that replaces it saves it. A new name or the
                  // replacement of the original stays the user's choice in the package card.
                  if (access === 'draft') return actionReply({status:'NOT_APPLIED',action_key:'request.validate',action_revision:'1',
                    operation_id:null,phase:'request_rejected',request_rejected:true,effect_possible:false,cleanup_complete:true,
                    error:{code:'REQUEST_REJECTED',message},next_step:{tool:'dock_action_run',
                      arguments:{action_key:'package.save_checkpoint',parameters:{path:active,conflict_policy:'replace'}},
                      instruction:'Save the agent copy in place with these arguments and a new operation_id, or under a new free name in '
                        +'your Loginom folder with package.save_as and conflict_policy:"fail". Replacing the original is chosen in the package card.'}},{userProfile});
                  throw Error(message);
                }
                if (access === 'new') {
                  if (!packageCopyPath(destination) || !destination.startsWith(packageCopy.root + '/'))
                    throw Error('A new package must be saved within your own Loginom folder');
                  // A new draft can only create a previously unused destination.
                  args = {...args, parameters:{...args.parameters, conflict_policy:'fail'}};
                }
                tracksCreatedPackage = access === 'new' || created;
                copyDraft = access === 'draft';
              }
            }
            if(saveRequest&&savedFileRead&&args.operation_id!==savedFileRead.operationId&&!(await savedFileReleased()))
              return actionReply({status:'NOT_APPLIED',action_key:args.action_key,action_revision:'1',
                operation_id:args.operation_id??null,phase:'preconditions',effect_possible:false,cleanup_complete:true,
                error:savedFileCleanupError(),output:{blocked_by_operation_id:savedFileRead.operationId}},{userProfile});
            if(userProfile&&saveRequest&&args.action_key==='package.save_checkpoint'
              &&session.metadata.workspacePreparation?.state?.package_ref?.read_only===true){
              return actionReply({status:'NOT_APPLIED',action_key:args.action_key,action_revision:'1',
                operation_id:args.operation_id??null,phase:'preconditions',effect_possible:false,cleanup_complete:true,
                error:{code:'PACKAGE_READ_ONLY',message:'The open package is read-only'},output:{user_action:packageReadOnlyAdvice}},{userProfile});
            }
            const operationId=saveRequest&&args.operation_id===undefined?randomUUID():args.operation_id;
            const newSave=saveRequest&&!saveAdmissions.has(operationId);
            const saveAdmission=newSave?{
              sequence:receiptSequence.next(),action_key:args.action_key,path:args.parameters?.path,tracksCreatedPackage,copyDraft,nextCopy,quit:quitSave!==undefined,
              document_id:session.metadata.workspacePreparation?.state?.document_id,
              workflow_id:session.metadata.workspacePreparation?.state?.workflow_ref?.workflow_id}:null;
            if(quitSave)quitSave.dispatched=true;
            const outcome = request.params.name === 'dock_workspace_observe' ? await actionRuntime.observe({ signal: extra.signal, scope: args.scope, cursor: args.cursor, rootRef: args.root_ref, observationId: args.observation_id, storageName: args.storage_name })
              : request.params.name === 'dock_operation_inspect' ? await actionRuntime.inspect({ operationId: args.operation_id, signal: extra.signal })
                : request.params.name === 'dock_operation_recover' ? await actionRuntime.recover(args.operation_id,
                  { strategy: args.strategy, recoveryOperationId: args.recovery_operation_id, observationId: args.observation_id, signal: extra.signal })
                  : request.params.name === 'dock_artifact_verify' ? await actionRuntime.verifyArtifact({operationId:args.operation_id,verificationId:args.verification_id,
                    observationId:args.observation_id,fileRef:args.file_ref,signal:extra.signal})
                  : request.params.name === 'dock_artifact_upload' ? await actionRuntime.upload({artifactId:args.artifact_id,grantId:args.upload_grant_id,
                    observationId:args.observation_id,operationId:args.operation_id,signal:extra.signal})
                  : request.params.name === 'dock_ui_action' ? await actionRuntime.uiAct(args.action,
                    { observationId: args.observation_id, operationId: args.operation_id, recoveryOperationId: args.recovery_operation_id, signal: extra.signal })
                    : await actionRuntime.run(args.action_key, args.parameters, { signal: extra.signal, operationId,
                      deadlineAt: quitSave?.deadline, quitPackage: quitSave?.package,
                      ...(copyAction && args.action_key === 'package.save_as' && {sharedPackageDestination:args.parameters.path}),
                    });
            if (quitSave) quitSave.outcome = outcome;
            if (nextCopy && (outcome.status === 'NOT_APPLIED' || outcome.effect_possible === false))
              await copies.nextCopySaved(args.parameters.path, false);
            // Validation throws, earlier reconciliation and proven no-effect
            // refusals do not admit this Save. Bind only its returned receipt;
            // an ambiguous admitted result can still be confirmed by inspection.
            const admittedSave=saveAdmission&&outcome.operation_id===operationId&&outcome.action_key===saveAdmission.action_key
              &&!(['NOT_APPLIED','FAILED'].includes(outcome.status)&&outcome.effect_possible===false)?saveAdmission:null;
            if(admittedSave) saveAdmissions.set(operationId,admittedSave);
            const confirmedSave=saveRequest?(outcome.operation_id===operationId&&outcome.action_key===args.action_key?outcome:null):request.params.name==='dock_operation_inspect'
              &&outcome.status==='SUCCEEDED'&&outcome.action_key==='operation.inspect'
              &&outcome.operation_id===args.operation_id&&outcome.output?.state==='resolved'
              &&outcome.output.cleanup_confirmed===true&&outcome.output.outcome?.operation_id===args.operation_id
                ?outcome.output.outcome:null;
            const admission=confirmedSave&&saveAdmissions.get(confirmedSave.operation_id);
            const ownedConfirmation=admission?.document_id&&confirmedSave.status==='SUCCEEDED'
              &&confirmedSave.action_key===admission.action_key&&confirmedSave.output?.package_ref?.path===admission.path
              &&confirmedSave.output?.package_ref?.active_identity===admission.path;
            if(ownedConfirmation)admission.confirmed??=receiptSequence.next();
            // Reconciliation confirms the original admission, not a new Save.
            // An older receipt can never supersede a later confirmed mutation.
            const newlyConfirmed=ownedConfirmation
              &&admission.document_id===session.metadata.workspacePreparation?.state?.document_id
              &&admission.sequence>packageSaveFloor
              &&(!lastConfirmedSave||admission.sequence>lastConfirmedSave.sequence)
              &&(!admission.quit || confirmedSave.cleanup_complete === true && confirmedSave.output.package_ref.active_identity === admission.path);
            if(newlyConfirmed) {
              // The name is in the journal: what is not written now, the next call reads from the file.
              if(admission.nextCopy) await copies.nextCopySaved(admission.path, true).catch(() => {});
              if(admission.tracksCreatedPackage && ownsUnsavedWorkspace(session.metadata.workspacePreparation?.state))
                ownedUnsavedDraft=null;
              savedPackages.set(admission.path,confirmedSave.operation_id);
              lastSavedPackage={path:admission.path,operation_id:confirmedSave.operation_id,
                document_id:admission.document_id,workflow_id:admission.workflow_id,sequence:admission.sequence,confirmedAt:Date.now()};
              lastConfirmedSave=lastSavedPackage;
              if(confirmedSave.output?.reopened===true||confirmedSave.trace?.some(e=>e.event==='save_continuations_observed'
                &&e.recovered_reopen===true&&e.native_identity_verified===true))
                reopenedSave={path:admission.path,preparation:session.metadata.workspacePreparation};
            }
            const savedOutcome = confirmedSave ?? outcome;
            let normalizedWorkspace = null;
            let workspaceBindingAdvice = null;
            const verifiedContinuations = savedOutcome.trace?.filter(e => e.event === 'save_continuations_observed'
              && e.native_identity_verified === true) ?? [];
            const saveContinuations = savedOutcome.output?.workflow_continuations ?? verifiedContinuations[0]?.continuations ?? [];
            const verifiedReopen = verifiedContinuations.find(e => savedOutcome.output?.reopened === true && e.reopened === true
              || e.recovered_reopen === true);
            const verifiedInPlace = savedOutcome.output?.reopened === false && verifiedContinuations.some(e => e.reopened === false);
            const bindsNewPath = savedOutcome.output?.reopened === false
              && (savedOutcome.output.workflow_preserved === true || verifiedInPlace)
              && (admission?.tracksCreatedPackage || admission?.nextCopy) && savedOutcome.cleanup_complete === true
              && session.metadata.workspacePreparation?.state?.package_ref?.path !== admission.path;
            const rebind = verifiedReopen || bindsNewPath;
            const pendingVersionRelease = admission && actionRuntime.savedVersionRelease?.(savedOutcome.operation_id);
            if (pendingVersionRelease && !savedFileRead)
              savedFileRead={token:pendingVersionRelease,operationId:savedOutcome.operation_id};
            if (newlyConfirmed && savedOutcome.cleanup_complete === true)
              admission.confirmedFileVersion = actionRuntime.savedVersion?.(savedOutcome.operation_id);
            await logResult(request.params.name,outcome);
            const normalization = outcome.trace?.find(e => e.event === 'rest_package_normalization');
            if(normalization)await recordExecution({phase:'rest_package_normalization',operation_id:outcome.operation_id,...normalization});
            if (outcome.status === 'SUCCEEDED' && ['package.save_as','package.save_checkpoint'].includes(outcome.action_key)
                && outcome.output?.package_ref?.path) savedPackages.set(outcome.output.package_ref.path, outcome.operation_id);
            if (newlyConfirmed && rebind) {
              const beforeBinding = Object.fromEntries(['workspacePreparation','workspaceReady','targetIdentity','workflowRef']
                .map(key => [key,session.metadata[key]]));
              const previous = beforeBinding.workspacePreparation?.state;
              const continuation = saveContinuations.find(c => c.document_id === previous?.document_id
                && c.workflow_ref.workflow_id === previous?.workflow_ref.workflow_id);
              const bindingRequest = {intent:'open_package',package_path:savedOutcome.output.package_ref.path,operation_id:'rest-save-bind-'+randomUUID()};
              try {
                if(!continuation)throw Error('Current workflow missing from the verified Save receipt');
                const workflowRef = {document_id:continuation.document_id,...continuation.workflow_ref};
                normalizedWorkspace = await prepareWorkspaceSession({metadata:session.metadata,request:bindingRequest,signal:extra.signal,
                  assertAllowed:() => actionRuntime.assertPreparationAllowed(),
                  prepare:async () => {
                    const code = makeWorkspacePrepareCode({loginomUrl:config.loginomUrl,compatibility:pinnedActions.compatibility,
                      sessionId:session.metadata.sessionId,operationId:bindingRequest.operation_id,intent:'open_package',
                      packagePath:bindingRequest.package_path,bindOpenOnly:true,timeoutMs:5000,
                      ...(verifiedReopen || verifiedInPlace ? {saveOperationId:savedOutcome.operation_id,workflowRef} : {})});
                    const state = parseWorkspacePreparation(await browser.callTool({name:'browser_run_code_unsafe',arguments:{code}},undefined,{timeout:6000,signal:extra.signal}));
                    if(state.status!=='READY'||state.effect_possible!==false||state.document_id!==previous.document_id
                      ||state.loginom_account!==previous.loginom_account||state.package_ref?.path!==bindingRequest.package_path
                      ||!isDeepStrictEqual(state.workflow_ref,continuation.workflow_ref))
                      throw Error('Save succeeded, but its workspace could not be bound');
                    return state;
                  },assertTarget:target=>assertCatalogTarget(pinnedActions,target),record:recordExecution,save:()=>session.save(catalog)});
                if(userProfile)userWorkflows.remember({...normalizedWorkspace,previous_workflow_ref:previous.workflow_ref});
                if (quitSave?.close && lastConfirmedSave?.operation_id === operationId
                    && verifiedReopen?.continuations?.some(({document_id, workflow_ref}) =>
                      document_id === normalizedWorkspace.document_id
                      && workflow_ref.workflow_id === normalizedWorkspace.workflow_ref.workflow_id
                      && workflow_ref.tab_tid === normalizedWorkspace.workflow_ref.tab_tid)) {
                  const preparation = session.metadata.workspacePreparation;
                  const target = ownedPackage(quitSave.page);
                  const observed = await target?.page.evaluate(readOwnedPackage, target.owner).catch(() => null);
                  const id = target && packageQuitTarget(receiptSequence.id, target.owner.documentId, observed);
                  if (id && observed.path === admission.path)
                    quitSave.reopenedTarget = { preparation, id };
                }
              } catch {
                // The bind is read-only. Keep the prior preparation so an
                // explicit existing_workflow request can replace it normally.
                Object.assign(session.metadata,beforeBinding);
                try { await session.save(catalog); } catch {}
                normalizedWorkspace = null;
                if (continuation && admission.tracksCreatedPackage && savedOutcome.cleanup_complete === true)
                  admission.pendingReadback={account:previous.loginom_account,tabTid:continuation.workflow_ref.tab_tid};
                workspaceBindingAdvice = {kind:'dock_saved_package_workspace',state:'unbound',package_ref:savedOutcome.output.package_ref,
                  instruction:'Save succeeded. Do not repeat Save. Use dock_prepare existing_workflow to bind the saved workflow before continuing.',
                  next_step:{tool:'dock_prepare',arguments:{intent:'existing_workflow',operation_id:'rest-save-prepare-'+randomUUID(),
                    workflow_ref:{document_id:previous?.document_id,...(continuation?.workflow_ref??previous?.workflow_ref)}}}};
              }
            }
            if (newlyConfirmed && admission.tracksCreatedPackage && savedOutcome.cleanup_complete === true) {
              const bound = normalizedWorkspace ?? (!rebind && session.metadata.workspacePreparation?.state);
              if (bound?.package_ref?.path === admission.path)
                rememberCreatedWorkspace(bound,admission.sequence);
            }
            if (userProfile && newlyConfirmed)
              for (const continuation of saveContinuations) userWorkflows.remember(continuation);
            const saveNotes = [];
            if(normalizedWorkspace)saveNotes.push({type:'text',text:JSON.stringify({kind:'dock_saved_package_workspace',
              document_id:normalizedWorkspace.document_id,workflow_ref:normalizedWorkspace.workflow_ref,package_ref:normalizedWorkspace.package_ref,
              instruction:'Save rebound the saved package. Issued document/workflow/node identities remain valid; this is their current tab and navigation.'})});
            if(workspaceBindingAdvice)saveNotes.push({type:'text',text:JSON.stringify(workspaceBindingAdvice)});
            if(savedOutcome.status==='SUCCEEDED'&&['package.save_as','package.save_checkpoint'].includes(savedOutcome.action_key)&&savedOutcome.output?.package_ref?.path){
              let savedState;
              // Save As can reopen a package that Loginom immediately marks
              // modified. Report this while the model can still checkpoint it,
              // rather than discovering it only during isolated shutdown.
              try{
                const state=await readSavedState({path:savedOutcome.output.package_ref.path});
                const advice=savedPackageStateAdvice(state,savedOutcome);
                savedState=state;
                await recordExecution({phase:'saved_package_state_observed',operation_id:savedOutcome.operation_id,state,advice});
                saveNotes.push({type:'text',text:JSON.stringify(advice)});
              }catch{
                // A read failure must not erase the completed save or invite
                // a retry of an uncertain save gesture.
                if(recovery.enabled)saveRecoveries.set(savedOutcome.operation_id,{path:savedOutcome.output.package_ref.path,
                  document_id:session.metadata.workspacePreparation?.state?.document_id});
                saveNotes.push({type:'text',text:JSON.stringify({kind:'dock_saved_package_state',save_operation_id:savedOutcome.operation_id,
                  package_path:savedOutcome.output.package_ref.path,modified:null,state:'unavailable',
                  instruction:'The save receipt remains valid, but the current open package dirty state could not be verified. Do not claim that session cleanup is confirmed.',
                  ...(recovery.enabled?{next_step:{tool:'dock_browser_recovery',arguments:{action:'start',operation_id:savedOutcome.operation_id},
                    reason:'SAVE_STATE_UNCONFIRMED',instruction:'Start browser recovery for this save yourself; do not ask the user to act in the interface.'}}:{})})});
              }
              if(admission && savedOutcome.operation_id===lastSavedPackage?.operation_id) {
                const refreshVersion = request.params.name === 'dock_operation_inspect' && admission.confirmedFileVersion;
                if(!admission.savedGraph || refreshVersion) {
                  await readSaveGraph(admission,savedOutcome.operation_id,session.metadata.workspacePreparation?.state,
                    !workspaceBindingAdvice && savedOutcome.cleanup_complete===true ? savedState : undefined);
                } else if (savedFileRead) {
                  await savedFileReleased();
                }
                if (newlyConfirmed && admission.tracksCreatedPackage && savedOutcome.cleanup_complete === true) {
                  // A dirty reopen can finish saving on its verified binding in this runtime.
                  if (savedOutcome.action_key === 'package.save_as' && admission.confirmedFileVersion
                    && normalizedWorkspace?.package_ref?.persisted === true && normalizedWorkspace.package_ref.read_only !== true
                    && savedState?.modified === true)
                    admission.followupPreparation = normalizedWorkspace;
                  const version = savedState?.modified === false && admission.savedFile?.packageGraphMatch === true
                    ? confirmedSavedFileVersion(admission) : undefined;
                  await recordCreatedPackage(admission.path,savedOutcome.operation_id,version);
                }
                saveNotes.push({type:'text',text:admission.savedFile?.fileExists===false
                  ?'Перечитывание: в доступном каталоге файл по указанному пути не найден. Квитанция Save остаётся; не повторяйте Save без проверки.'
                  :savedGraphMessage(admission.savedGraph,maskSavedGraph)});
                if(savedFileRead)saveNotes.push({type:'text',text:JSON.stringify({status:'BLOCKED',
                  operation_id:savedFileRead.operationId,...savedFileCleanupError()})});
              }
            }
            // Keep the native operation receipt for reconciliation. The delivered
            // Save can also attest to the separately verified persisted graph.
            let delivered = outcome;
            if (userProfile && ownedConfirmation && !copyAction
                && savedOutcome.operation_id===lastSavedPackage?.operation_id && confirmedSavedFileVersion(admission)
                && admission.savedFile?.packageGraphMatch === true
                && admission.savedFile.evidence?.workflowGuidMatch === true && admission.savedGraph?.status === 'compared'
                && !admission.savedGraph.changes.length && !admission.savedGraph.unchecked_sorting.length) {
              const verified = {...savedOutcome, output:{...savedOutcome.output, persisted_content_verified:true}};
              delivered = outcome === savedOutcome ? verified : {...outcome, output:{...outcome.output, outcome:verified}};
            }
            const reply = copyAction ? actionReply(outcome, { userProfile })
              : deliverAction(delivered, request.params.name === 'dock_workspace_observe');
            reply.content.push(...saveNotes);
            try {
              const verification = outcomeVerification(outcome, pinnedActions.actions.get(outcome.action_key));
              await recordExecution({ phase: 'verification_delivered', operation_id: outcome.operation_id, verification });
              reply.content.push({ type: 'text', text: JSON.stringify(verification) });
            } catch {
              reply.content.push({ type: 'text', text: 'Verification explanation unavailable; retain the original operation receipt. This does not establish goal completion.' });
            }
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
            const retryCopyReview = request.params.name === 'dock_operation_inspect' && admission?.copyReviewRetry &&
              admission.sequence > packageSaveFloor && admission.document_id === session.metadata.workspacePreparation?.state?.document_id;
            const windowOnSave = session.metadata.workspacePreparation?.state?.package_ref?.path === admission?.path;
            if (presentCopyReview && copies && userProfile && !copyAction && ownedConfirmation &&
                (newlyConfirmed || retryCopyReview) && lastConfirmedSave?.operation_id === confirmedSave.operation_id &&
                // A Save confirmed after a lost reply lacks the events of the save flow. The review of a copy checks its files itself.
                (admission.copyDraft ? windowOnSave || newlyConfirmed : quitSave && windowOnSave &&
                  outcomeVerification(confirmedSave, pinnedActions.actions.get(confirmedSave.action_key)).domain_effect.state === 'verified')) {
              // Reserve time to project and deliver the already confirmed receipt.
              const deadlineAt = Math.min(requestStartedAt + runtimeCallTimeout(request.params.name, request.params.arguments),
                quitSave?.deadline ?? Infinity) - 5_000;
              let comparison = windowOnSave ? {status:'deferred', reason:'deadline'} : {status:'skipped', reason:'copy_not_open'};
              try {
                if (windowOnSave && Date.now() < deadlineAt && !extra.signal.aborted) {
                  reviewingSaveID = confirmedSave.operation_id;
                  const pending = copies.execute('review', {path:admission.path, deadlineAt}, extra.signal);
                  const review = await awaitDeliveryStep(pending, deadlineAt, Date.now) && await pending;
                  if (review && Date.now() < deadlineAt && !extra.signal.aborted) {
                    if (review.skipped) comparison = {status:'skipped', reason:review.skipped};
                    else if (review.cardKept) comparison = {status:'card_kept'};
                    else {
                      const measured = comparisons?.compare(review);
                      presentCopyReview({...review, ...(measured && {comparison:measured})});
                      comparison = {status:'delivered'};
                    }
                  }
                }
              } catch (error) {
                if (error?.code === 'package_too_large') comparison = {status:'skipped', reason:'too_large'};
                else if (error?.code !== 'deadline') comparison = {status:'deferred', reason:'comparison_failed'};
              } finally { reviewingSaveID = undefined; }
              if (extra.signal.aborted) comparison = {status:'cancelled'};
              // Not awaited: a slow disk must not hold the reply past its deadline. A quit Save also saves packages that are no copy.
              if (admission.copyDraft || comparison.reason !== 'closed')
                void recordExecution({phase:'saved_package_comparison', operation_id:confirmedSave.operation_id, ...comparison}).catch(() => {});
              const deferred = comparison.status === 'deferred', unsaved = comparison.reason === 'copy_unsaved';
              admission.copyReviewRetry = admission.copyDraft && (deferred || unsaved);
              if (admission.copyDraft && comparison.reason) {
                reply._meta = {...reply._meta, ...(deferred ? {loginomCopyReviewDeferred:true} : {loginomCopyReviewSkipped:comparison.reason})};
                const advice = deferred ? {next_step:{tool:'dock_operation_inspect', arguments:{operation_id:confirmedSave.operation_id},
                  instruction:'Save is confirmed. To retry the comparison of the saved copy, inspect this operation once on user request. Do not repeat Save.'}}
                  : unsaved ? {next_step:{tool:'dock_action_run',
                    arguments:{action_key:'package.save_checkpoint', parameters:{path:admission.path, conflict_policy:'replace'}},
                    instruction:'Loginom still reports unsaved changes in the copy, so it was not compared with the original. '
                      +'Save it once more with a NEW operation_id. If this repeats, tell the user.'}}
                  : comparison.reason === 'copy_not_open' ? {next_step:{
                    ...(workspaceBindingAdvice?.next_step ?? {tool:'dock_prepare', arguments:{intent:'open_package', package_path:admission.path}}),
                    instruction:'The copy is saved, but this window is not bound to it, so it was not compared with the original. '
                      +'First open the copy with this dock_prepare. After that, one new Save with a NEW operation_id compares it; it does not repeat the confirmed one.'}}
                  : {instruction:'Save is confirmed, but the copy was not compared with the original: '+copyReviewSkips[comparison.reason]
                    +'. Do not repeat Save; tell the user this reason.'};
                reply.content.push({type:'text', text:JSON.stringify({kind:'dock_saved_package_comparison', ...comparison, ...advice})});
              }
            }
            // Every own Save reply names its operation, so a busy snapshot can attach to it.
            if(userProfile&&admission?.document_id&&confirmedSave.action_key===admission.action_key
              &&(ownedConfirmation||confirmedSave.status==='AMBIGUOUS')){
              const start={runtimeId:receiptSequence.id,documentId:admission.document_id,startSequence:admission.sequence};
              projectSave?.(options=>loginomSaveMetadata(confirmedSave,{...options,
                verificationRequest:{kind:'save',original:admission===admittedSave,...start},
                receiptWindow:ownedConfirmation?{...start,confirmedSequence:admission.confirmed}:undefined,
                savedFile:ownedConfirmation?admission.savedFile:undefined}));
            }
            else if(userProfile&&saveRequest&&outcome.operation_id===operationId)
              projectSave?.(()=>({operationId:outcome.operation_id,state:'settled',status:outcome.status}));
            return userProfile&&ownedConfirmation
              ? withSavedPackageGraph(reply,savedOutcome,admission.savedGraph,maskSavedGraph):reply;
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
        const detail = String(error.message);
        const message = config.apiKey ? maskKnownValues(detail, [config.apiKey]) : detail;
        if (error instanceof PackageCopyError && error.code==='checked_source_changed') return checkedCopyFailure(error);
        if (error instanceof PackageCopyError && error.code === 'rollback_path_occupied')
          return {isError:true,content:[{type:'text',text:JSON.stringify({
            code:error.code, path:error.data.path, message:'Исходный путь временного файла копии занят. Оба файла сохранены.',
          })}]};
        if (!copyOpened && request.params.name === 'dock_prepare' && request.params.arguments?.copy_for_edit === true
            && (!copyStarted || error instanceof PackageCopyError && error.code !== 'state_check_required'))
          return {isError:true,content:[{type:'text',text:JSON.stringify({
            status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,prepared:false,
            error:{code:error instanceof PackageCopyError ? error.code : 'REQUEST_REJECTED',
              message},
          })}]};
        if(localPackageUpload){
          const structuredContent={local_package_upload:localPackageUpload,local_package_open:'unconfirmed'};
          return boundedUserToolReply({isError:true,structuredContent,content:[{type:'text',text:JSON.stringify({
            code:'LOCAL_PACKAGE_OPEN_UNCONFIRMED',message,prepared:false,local_package_upload:localPackageUpload,
            workspace:session.metadata.workspacePreparation?.state??null,
            next_step:{tool:'dock_prepare',arguments:{intent:'open_package',operation_id:request.params.arguments?.operation_id??unnamed.id,
              package_path:localPackageUpload.destination},
              instruction:'Continue with this confirmed server copy and the original operation ID. Reconcile the original opening receipt; never repeat an uncertain open or upload the local file again.'},
          })}]},{tool:'dock_prepare',retainedStructuredContent:structuredContent});
        }
        if(userProfile&&request.params.name==='dock_prepare'&&message.startsWith('UNKNOWN_PREPARED_WORKFLOW:')
          &&!clipboardUncertain&&heldLeases.size===0&&!actionRuntime?.hasUnsettledWork()) {
          const next_step={tool:'dock_prepare',arguments:{intent:'open_package',
            ...(lastSavedPackage?{package_path:lastSavedPackage.path}:{})},
            instruction:'The chat history does not prepare this runtime. Open the same saved package and use the freshly issued references. '
              +(lastSavedPackage?'The path is from this runtime\'s last confirmed Save.':
                'Supply the exact path from this chat\'s confirmed Save; this runtime does not know it. Do not guess a path'
                // Nothing was prepared here: a draft this chat never saved ended with the runtime that held it.
                +(session.metadata.workspacePreparation?' or create a new draft.':
                  '. If this chat never confirmed a Save, its draft is gone: tell the user and rebuild it after dock_prepare(intent="new_draft").'))};
          return {isError:true,content:[{type:'text',text:JSON.stringify({code:'UNKNOWN_PREPARED_WORKFLOW',message,next_step})}]};
        }
        if (owner === 'action') {
          const failure=actionRuntime.requestFailure(new Error(message,{cause:error}));
          if(userProfile)failure.output=userActionInventory(failure.output);
          if(userProfile&&isNodeApiTool(request.params.name)){
            const result=compactNodeRequestFailure(failure,request.params.arguments,{tool:request.params.name});
            return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
          }
          const reply=actionReply(failure,{userProfile});
          // A rejected request is not a job snapshot. Preserve its recovery data
          // as an MCP error; outputSchema applies to successful tool responses.
          if(isNodeApiTool(request.params.name)||isServerDownloadTool(request.params.name))reply.isError=true;
          return reply;
        }
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    };
    // Uploading a file and opening a package leave the open one as it is. Any other call that writes can change it, unless
    // its own answer proves that nothing happened.
    const callTool = async (request, ...rest) => {
      const {name, arguments: args} = request.params;
      const writes = name !== 'dock_prepare' && !name.startsWith('dock_artifact_') && !isReadCall(request.params);
      const changes = writes ? openedPackage?.changes : undefined, change = [name, args?.operation_id].filter(Boolean).join(' ');
      changes?.push(change);
      const reply = await dispatchCall(request, ...rest);
      if (changes && provesNoEffect(reply, args?.operation_id)) changes.splice(changes.indexOf(change), 1);
      return reply;
    };
    const presentDeliveredNode = (reply, tool) => {
      if(!presentNodeReply||!userProfile||!isNodeApiTool(tool)||reply.structuredContent?.result_version!=='user-v1')return reply;
      const operationId=reply.structuredContent.operation_id;
      const facts=actionRuntime?.nodeFeedFacts(operationId);
      const inputReceipt=port=>actionRuntime?.nodeOutputInput(operationId,port);
      return presentNodeReply(reply,options=>loginomFeedMetadata(reply,{...options,tool,facts,inputReceipt}));
    };
    async function deliverCall(request, extra) {
      let saveProjection;
      const reply=await callTool(request,extra,null,undefined,project=>{saveProjection=project;});
      const delivered=userProfile && ['local','action'].includes(catalog.routes.get(request.params.name))
        ?boundedUserToolReply(reply,{tool:request.params.name,operationId:request.params.arguments?.operation_id}):reply;
      if(saveProjection&&presentNodeReply)return presentNodeReply(delivered,saveProjection);
      return presentDeliveredNode(delivered,request.params.name);
    }
    server.setRequestHandler(CallToolRequestSchema, deliverCall);
    const packageBusy = () => userCloseReceipt || !actionRuntime || actionRuntime.hasUnsettledWork() || actionRuntime.hasActiveWork()
      || recovery.unsettled() || clipboardUncertain || heldLeases.size;
    const ownedPackage = page => packageTarget(session.metadata, page, config.loginomUrl && new URL(config.loginomUrl).origin);
    return { server, catalog,
      async planReadExports(name, args, approved, signal) {
        return dockGate(name, async () => {
          let chain;
          const reads = name === 'dock_node_read';
          // The call itself repeats these checks and answers in its own words.
          try {
            requirePreparedWorkspace(session.metadata);
            if (actionRuntime.nodeApplyWorkflow(args.operation_id) || !reads && workInHand()) return [];
            chain = runChain(reads ? actionRuntime.nodeReadPlan(args).read : actionRuntime.nodeApplyPlan(userWorkflows.expandNode(args)), !reads);
          } catch { return []; }
          if (!chain) return [];
          if (reads) await assertNoUnfinishedWork();
          const plan = await plannedExports(chain, signal, approved);
          quietPlan = plan.length ? undefined : { key: planKey(chain, approved), operationId: args.operation_id, at: Date.now() };
          const path = reads && await copyForComparison();
          if (path) comparisons?.forget(path);
          return plan;
        });
      },
      callWithApprovedExports(name, args, approvedReadExports, options) {
        return deliverCall({ params: { name, arguments: args } }, { ...options, approvedReadExports });
      },
      readNodeOutput(receipt,signal) {
        if(shutdownStarted||!nodeOutputRedactor||!userProfile||packageBusy())return null;
        return actionRuntime?.readNodeOutput(receipt,signal)??null;
      },
      hasUnconfirmedNodeOutputCleanup: () => actionRuntime?.hasUnconfirmedNodeOutputCleanup() === true,
      recheckNodeOutputCleanup: () => actionRuntime?.recheckNodeOutputCleanup() ?? true,
      async packageState(page, busy, inventory = false) {
        const save = lastSavedPackage?.sequence > packageSaveFloor ? lastSavedPackage : null;
        const state = await readPackageState(page, lastConfirmedSave, busy, inventory, false, { save, openedPackage });
        if (state && state.open !== null) return state;
        const closed = await readDeferredClose(page, busy);
        if (!closed) return state;
        return inventory ? closed.inventory : { ...state, open: false };
      },
      async packageAction(page, { decision, path, close, targetId }) {
        if (decision === 'discard' && !targetId) return { status: 'blocked' };
        let result = { status: 'clean' };
        let reopenedTarget;
        if (decision === 'save') {
          result = { status: 'not_attempted' };
          const operationId = randomUUID();
          const deadline = Date.now() + 40000;
          const directories = config.storageDirectories;
          const destination = path ?? (close && directories
            ? requireStorageDestination(`${directories.packages}/package-${operationId}.lgp`, directories, 'packages')
            : null);
          const quitSave = {
            deadline,
            close,
            page,
            async admit() {
              if (packageBusy()) return false;
              const target = ownedPackage(page);
              const observed = await target?.page.evaluate(readOwnedPackage, target.owner);
              if (close && observed?.open === false && observed.packageCount === 0) {
                result = { status: 'clean' };
                return false;
              }
              if (!targetId || !target || targetId !== packageQuitTarget(receiptSequence.id, target.owner.documentId, observed)
                || observed.path !== path) return false;
              if (observed.modified === false) {
                result = { status: 'clean' };
                return false;
              }
              if (observed.modified !== true) return false;
              if (destination !== null) {
                quitSave.package = { documentId: target.owner.documentId, packageId: observed.packageId, path };
                return true;
              }
              await page.bringToFront();
              result = { status: 'needs_destination' };
              return false;
            },
          };
          let saveProjection;
          await callTool({params:{name:'dock_action_run',arguments:{
            action_key:'package.save_checkpoint',
            parameters:{path:destination,conflict_policy:path===null?'fail':'replace'},operation_id:operationId,
          }}}, {signal:AbortSignal.timeout(40000)}, null, undefined, project=>{saveProjection=project;}, false, quitSave)
            .catch(() => undefined);
          const save = lastConfirmedSave;
          if (save?.operation_id === operationId) {
            result = {status:'saved',lastSave:{path:save.path,confirmedAt:save.confirmedAt}};
            reopenedTarget = quitSave.reopenedTarget;
            quitSavedPackage = save;
          } else if (quitSave.dispatched && !(quitSave.outcome?.effect_possible === false || quitSave.outcome?.operation_id
              && quitSave.outcome.operation_id !== operationId)) {
            result = {status:'unknown'};
          }
          if (saveProjection && ['saved', 'unknown'].includes(result.status)) {
            const receipt = saveProjection({knownSecrets});
            if (result.status === 'saved' || receipt?.status === 'AMBIGUOUS')
              result = withLoginomMetadata(result, {receipt});
          }
          if (!close || result.status !== 'saved') return result;
        }
        if (!close) return result;
        return browserGate(async () => {
          const blocked = { ...result, status: 'blocked' };
          if (packageBusy() || page && !ownsAllPages(page) || !(await savedFileReleased())) return blocked;
          if (decision === 'clean' && targetId === undefined) {
            const closed = await readDeferredClose(page, false);
            if (closed && (path === null || path === closed.receipt.package_path)) {
              userCloseReceipt = closed.receipt;
              return { status: 'closed' };
            }
          }
          const metadata = session.metadata;
          const target = ownedPackage(page);
          if (!target) {
            if (metadata.workspacePreparation) return blocked;
            // An unprepared window can still hold a package the user opened.
            const empty = !page || (await readPackageState(page, lastConfirmedSave, false, true))?.open === false;
            return empty ? { status: 'closed' } : blocked;
          }
          if (reopenedTarget && reopenedTarget.preparation !== metadata.workspacePreparation) return blocked;
          const observed = await target.page.evaluate(readOwnedPackage, target.owner);
          const packagePath = result.lastSave?.path ?? path;
          if (targetId !== undefined && (reopenedTarget?.id ?? targetId) !== packageQuitTarget(receiptSequence.id, target.owner.documentId, observed)) return blocked;
          const alreadyClosed = close && observed?.open === false && observed.packageCount === 0;
          if (!alreadyClosed && (observed?.open !== true || observed.path !== packagePath || typeof observed.modified !== 'boolean')) return blocked;
          if (decision !== 'discard' && observed?.modified) return blocked;
          const preparation = metadata.workspacePreparation;
          const prepared = preparation.state;
          const options = { ...target.owner, loginomUrl: config.loginomUrl, loginomBuild: target.owner.build,
            packagePath, tabTid: prepared.workflow_ref?.tab_tid, unsavedDraft: packagePath === null,
            diagnosticReadOnly: prepared.package_ref?.read_only === true, userDecision: decision,
            packageIdentity: observed.packageId };
          const response = await browser.callTool({name:'browser_run_code_unsafe',
            arguments:{code:makePackageCleanupCode(options)}}, undefined, {timeout:30000});
          const receipt = parsePackageCleanupResult(response, options);
          if (receipt.status !== 'SUCCEEDED') return blocked;
          // A tab opened during Close keeps the Runtime available for later work.
          if (page && !ownsAllPages(page)) {
            deferredClose = {page, preparation, receipt};
            return blocked;
          }
          userCloseReceipt = receipt;
          return { ...result, status: 'closed' };
        });
      },
      async graphSnapshot(signal) {
        const prepared=session.metadata.workspacePreparation?.state;
        if(!userProfile||!session.metadata.workspaceReady||prepared?.status!=='READY'
          ||nativeStepDocument!==prepared.document_id||actionRuntime?.hasUnsettledWork()||recovery.unsettled()||clipboardUncertain)
          return null;
        const state=await observeStep(prepared,signal,true);
        const graph=state?.graph;
        if(state?.status!=='READY'||graph?.complete!==true||graph.interaction_ready!==true||!graph.native_links)
          return null;
        const path=state.package_ref?.persisted===true&&savedPackagePath(state.package_ref.path);
        const account=state.loginom_account;
        const navigation=state.workflow_ref?.navigation_path;
        // The tab prefix and runtime-generated document/workflow IDs change on reopen.
        const savedWorkflow=path&&typeof account==='string'&&account&&Array.isArray(navigation)
          &&navigation.length>=3&&navigation.length<=32&&navigation.every(part=>typeof part?.label==='string'&&part.label)
          ?createHash('sha256').update(JSON.stringify([account,path,navigation.map(part=>part.label)])).digest('hex')
          :null;
        const snapshot=redactor.redact({
          name:state.package_ref?.name, navigation_path:navigation?.slice(3).map(crumb=>crumb.label),
          document:graph.document_id,workflow:graph.workflow_ref.workflow_id,
          nodes:graph.nodes.map(({ref,type,label,position,boundary_role})=>({
            guid:ref.node_id,type,label,position:boundary_role==='output'?{x:0,y:0}:position,
          })),
          links:graph.native_links,
        });
        return savedWorkflow?{...snapshot,savedWorkflow,matchesSaved:state.modified===false}:snapshot;
      },
      async schemaSnapshot(signal) {
        const prepared=session.metadata.workspacePreparation?.state;
        if(!userProfile||!session.metadata.workspaceReady||prepared?.status!=='READY'
          ||nativeStepDocument!==prepared.document_id||actionRuntime?.hasUnsettledWork()||actionRuntime?.hasActiveWork()
          ||recovery.unsettled()||clipboardUncertain||heldLeases.size>0)
          return null;
        if(schemaResetDocument===prepared.document_id)await resetSchemaCounts(signal);
        const code=makeWorkspaceStepCode({loginomUrl:config.loginomUrl,build:session.metadata.targetIdentity.loginom_build,
          sessionId:session.metadata.sessionId,workflowRef:{...prepared.workflow_ref,document_id:prepared.document_id},
          readGraph,types:NODE_TYPES,snapshotDetails:true});
        const response=await browser.callTool({name:'browser_run_code_unsafe',arguments:{
          code:config.storageDirectories?withStorageIdentity(code,session.metadata.storageBinding):code,
        }},undefined,{timeout:3000,signal});
        const snapshot=parseCapabilityResult(response,{redactor}).output?.snapshot;
        if(snapshot&&schemaResetDocument===snapshot.document)
          for(const link of snapshot.links)delete link.row_count_receipt;
        return snapshot?redactor.redact(snapshot):null;
      },
      async packageSchema(page, target, signal) {
        const snapshot = await this.schemaSnapshot(signal).catch(() => null);
        // The product already displays the package name ahead of branch breadcrumbs.
        const window = snapshot ? {...snapshot, navigation_path:snapshot.navigation_path.slice(3)} : null;
        // `stored` asks for the saved file even for the workflow on screen: only the file holds node settings.
        if (!target || !target.stored && window?.document === target.document_id && window.workflow === target.workflow_id) return window;
        const preparation = session.metadata.workspacePreparation;
        const prepared = preparation?.state;
        if (!userProfile || !config.storageDirectories || !session.metadata.workspaceReady || prepared?.status !== 'READY'
          || prepared.document_id !== target.document_id || nativeStepDocument !== prepared.document_id
          || actionRuntime?.hasUnsettledWork() || actionRuntime?.hasActiveWork() || recovery.unsettled()
          || clipboardUncertain || heldLeases.size > 0) return window;
        try {
          const current = await this.packageState(page, false);
          const path = current.copy?.path;
          if (target.stored && current.open === true && current.modified === true) return { source: 'save_required' };
          if (!path || current.open !== true || current.path !== path || session.metadata.workspacePreparation !== preparation)
            return window;
          if (!current.copy.workflow_ids?.includes(target.workflow_id)) return window;
          if (current.modified === true) return { source: 'save_required' };
          if (current.modified !== false) return window;
          signal.throwIfAborted();
          requireStorageDestination(path, config.storageDirectories, 'packages');
          const {bytes} = await readSavedFile({
            origin: new URL(config.loginomUrl).origin, build: session.metadata.targetIdentity.loginom_build,
            path, documentId: prepared.document_id,
            sessionId: session.metadata.sessionId, account: prepared.loginom_account,
            target: {preparationId: preparation.operation_id, workflowId: target.workflow_id},
            // A diagram read never clicks in the window, and an agent call that arrives meanwhile waits for it briefly:
            // at most this budget and the 2.5 s the native release is given.
            quiet: true, budgetMs: 2500,
          }, preparation.operation_id);
          signal.throwIfAborted();
          if (!bytes) return window;
          return session.metadata.workspacePreparation === preparation
            ? {source:'saved', name:path.split('/').at(-1), base64:bytes.toString('base64')}
            : null;
        } catch (error) {
          if (error?.code === 'PACKAGE_SCHEMA_SAVE_REQUIRED') return { source: 'save_required' };
          return window;
        }
      },
      async packageCopy(action, input, signal, onFileChanged) {
        if (!copies || !actionRuntime || shutdownStarted || recovery.unsettled() || actionRuntime.hasUnsettledWork())
          throw notApplied();
        const active = session.metadata.workspacePreparation?.state?.package_ref?.path;
        const closing = action === 'undo-save' && input.path === active
          || action === 'discard' && await copies.draftFor(active);
        const result = await copies.execute(action, input, signal, undefined, onFileChanged);
        const replacedActive = (action === 'replace-original' || action === 'restore-previous') && result.path === active;
        if (closing || replacedActive) await resetSchemaCounts(signal);
        if (action === 'open') {
          if (active && active !== result.path && (await copyStorage.workspace(active))?.modified) throw notApplied();
          const response = await invokeCopyTool('dock_prepare', {
            operation_id:'package-copy-view-' + randomUUID(), intent:'open_package', package_path:result.path,
          }, signal);
          const proof = JSON.parse(response.content[0].text);
          if (proof.prepared !== true || proof.workspace?.package_ref?.path !== result.path) throw notApplied();
        }
        if (closing || replacedActive) forgetCopyPreparation();
        return result;
      },
      acceptPackageCopyPublication(input, signal) {
        return copies ? copies.acceptPublication(input, signal) : false;
      },
      rollbackPackageCopy(input, signal) {
        if (!copies || !actionRuntime || shutdownStarted || recovery.unsettled() || actionRuntime.hasUnsettledWork())
          throw stateCheck();
        return copies.rollback(input, signal);
      },
      verifiedSavedCopyDigest(operationId) {
        const admission = saveAdmissions.get(operationId);
        if (admission?.savedFile?.packageGraphMatch === true) return confirmedSavedFileVersion(admission)?.hash;
      },
      knowsWriteOperation: id => stepRetry?.has(id) === true || actionRuntime?.knowsWriteOperation(id) === true,
      async inspectReviewingSave(operationId, signal) {
        const reply = await inspectReviewingSave(operationId, signal);
        if (reply) return boundedUserToolReply(reply, {tool:'dock_operation_inspect', operationId});
      },
      async trackedStep(name,args,dispatch,signal,checkedCopy){
        if(checkedCopy){
          try{
            if(name==='dock_prepare'){
              if(!copies||args?.copy_for_edit!==true||args.intent!=='open_package'||args.package_path!==checkedCopy.path)
                throw new PackageCopyError('checked_copy_required',{packagePath:checkedCopy.path});
            }else{
              if(!copies)throw new PackageCopyError('checked_copy_required',{packagePath:checkedCopy.path});
              const active=session.metadata.workspaceReady===true
                ? session.metadata.workspacePreparation?.state?.package_ref?.path : undefined;
              await copies.verifyCheckedDraft(checkedCopy,active,signal);
            }
          }catch(error){
            if(error instanceof PackageCopyError&&['checked_source_changed','checked_copy_required'].includes(error.code))
              return checkedCopyFailure(error);
            throw error;
          }
        }
        if(!stepRetry)return dispatch();
        if(goesOn(name,args))await settleStopped(args,signal);
        const admitted=stepRetry.admit(name,args);
        if(admitted?.blocked)return withStepFields({isError:true,content:[{type:'text',text:
          admitted.retainedDraftChanged
            ? 'Resume is unavailable for operation_id '+admitted.blocked.operationId+'. '+editedDraftAdvice
            : 'Call dock_operation_inspect with operation_id '+admitted.blocked.operationId
          +' and follow its offered step: dock_node_resume with the same operation_id, or dock_operation_recover with a new recovery_operation_id. '
          +'After confirmed cleanup, inspect the original operation again if the window was still changing. Wait for release before another mutation, including Save.'}]},
          admitted.blocked);
        let reply;
        try{reply=await dispatch(admitted?.continuation);}
        catch(error){
          await stepRetry.finish(name,args,null,admitted?.step,signal);
          throw error;
        }
        if(name==='dock_action_run')await recordSaveRefusal(args,reply);
        return stepRetry.finish(name,args,reply,admitted?.step,signal);
      },
      async resumeCheckedStep(args,continuation,extra){
        const tool='dock_node_resume';
        const reply=await callTool({params:{name:tool,arguments:args}},{...extra,checkedNodeContinuation:continuation});
        return presentDeliveredNode(boundedUserToolReply(reply,{tool,operationId:args.operation_id}),tool);
      },
      checkStepState:(id,signal)=>browserGate(()=>stepRetry?.check(id,signal)??{state:'unavailable',retryAvailable:false}),
      async applyWithScanReceipt(args,receipt,extra) {
        const tool='dock_node_apply';
        const reply=await callTool({params:{name:tool,arguments:args}},extra,null,receipt);
        return presentDeliveredNode(boundedUserToolReply(reply,{tool,operationId:args.operation_id}),tool);
      },
      async prepareCheckedPackage(args,checkedCopySHA256,extra) {
        return callTool({params:{name:'dock_prepare',arguments:args}},{...extra,checkedCopySHA256});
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
      cancelArtifactDeliveries: () => actionRuntime?.cancelArtifactDeliveries(),
      workspaceLost: () => workspaceLost?.replace === true,
      hasReadCleanupPending: () => !!savedFileRead || interruptedOpen,
      hasUnsettledWork: () => !!actionRuntime?.hasUnsettledWork() || recovery.unsettled() || clipboardUncertain || heldLeases.size > 0, close({deadline, closeOuterBrowser, inputLocked = false}={}) {
      shutdownStarted = true;
      closing ??= (async () => {
        const normalCleanup = config.closeSavedPackageOnShutdown === true;
        const closeBudget=normalCleanup||config.acceptanceCleanupPackage?45000:15000;
        const closeDeadline=performance.now()+Math.min(closeBudget,Number.isSafeInteger(deadline)?deadline-Date.now():Infinity);
        const publicationDeadline=closeDeadline-25;
        let auditDeadline=closeDeadline-100;
        // A stalled preparation must leave time to start the failure-receipt writer.
        const preparationDeadline=()=>Math.min(auditDeadline,closeDeadline-425);
        const writeBeforeDeadline=async (write, expiresAt)=>{
          const deadlineError=Error('CLEANUP_AUDIT_DEADLINE');
          const remaining=expiresAt-performance.now();
          if(remaining<=0)throw deadlineError;
          let timer;
          try {
            const result=await Promise.race([write(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(deadlineError),remaining);})]);
            if(performance.now()>=expiresAt)throw deadlineError;
            return result;
          } finally {clearTimeout(timer);}
        };
        const writeCloseAudit=event=>{
          // A stalled append must not outlive the cutoff and hold the process exit.
          const controller=new AbortController();
          return writeBeforeDeadline(()=>recordExecution(event,{signal:controller.signal}),preparationDeadline())
            .finally(()=>controller.abort());
        };
        const prepareTerminalAudit=async event=>{
          const controller=new AbortController();
          const staged=Promise.withResolvers(), decision=Promise.withResolvers();
          let publication,renameAcknowledged=false,prepared=false;
          const publish=(commit,confirm,project)=>{
            let renamed;
            publication=writeBeforeDeadline(()=>renamed=commit().then(()=>{
              renameAcknowledged=performance.now()<closeDeadline;
            }),auditDeadline).catch(async error=>{
              if(!renamed)throw error;
              // Keep the original acknowledgement eligible while the filesystem checks run.
              const committed=await Promise.any([renamed.then(()=>true),confirm()]).catch(()=>false);
              if(!committed)throw error;
            });
            staged.resolve(publication);
            // Keep the journal queue held while Bridge publishes the receipt and journal.
            return publication.then(async()=>{
              const finalize=await decision.promise;
              if(finalize)await project(finalize);
            });
          };
          let writing;
          try {
            await writeBeforeDeadline(()=>{
              writing=recordExecution(event,{terminal:true,signal:controller.signal,publish});
              return Promise.race([staged.promise,writing]);
            },preparationDeadline()).catch(async error=>{
              if(!publication)throw error;
              try { await writeBeforeDeadline(()=>publication,closeDeadline); }
              catch(error) {
                // Forwarding the acknowledgement through the journal queue
                // can cross the cutoff after the rename has been confirmed.
                if(!renameAcknowledged)throw error;
              }
            });
            prepared=true;
            return {writing,finalize:decision.resolve};
          } finally {
            if(!prepared)decision.resolve(null);
            controller.abort();
          }
        };
        let lifecycleCleanupFailed=false;
        let artifactVerificationExpired=false;
        let auditError=null;
        try {
          const delivery=await actionRuntime?.closeArtifactDeliveries({
            verifyCancelled:normalCleanup&&!recovery.unsettled()&&!clipboardUncertain&&heldLeases.size===0,
            closeDeadline,
          });
          artifactVerificationExpired=delivery?.verificationDeadlineElapsed===true;
          lifecycleCleanupFailed=artifactVerificationExpired;
          auditError=delivery?.auditError??null;
          if(auditError)auditDeadline=Math.min(auditDeadline,delivery.auditDeadline);
        } catch {lifecycleCleanupFailed=true;}
        for(const cleanup of [()=>actionRuntime?.closeNodeOperations?.(),()=>actionRuntime?.cleanupServerCache(),()=>recovery.close()]){
          try{await cleanup();}catch{lifecycleCleanupFailed=true;}
        }
        let timelineAudit, bindingAudit;
        if(config.storageDirectories&&actionRuntime&&!artifactVerificationExpired&&!auditError){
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
            if(timeline)timelineAudit={phase:'native_connection_timeline',timeline};
          }catch{ /* Diagnostic availability cannot change shutdown. */ }
        }
        const writeTimelineAudit=()=>timelineAudit&&writeCloseAudit(timelineAudit).catch(()=>{});
        // MCP cancellation settles the caller before the admitted browser task.
        // Read its final receipt only after that task has left the shared gate.
        if (normalCleanup && session.metadata.workspaceReady !== true
          && session.metadata.workspacePreparation?.attempted && !session.metadata.workspacePreparation.state)
          await browserGate(async () => {});
        const prepared = session.metadata.workspacePreparation;
        const preparationRequest = prepared?.identity ? JSON.parse(prepared.identity) : null;
        // A refusal in a fresh continuation has no Save receipt. Its confirmed
        // Open can still identify the package; native cleanup must prove it clean
        // and retain every account/node/tab guard before closing without Save.
        const openedPackage = normalCleanup && !lastSavedPackage && session.metadata.workspaceReady === true
          && preparationRequest?.intent === 'open_package' && prepared.state?.status === 'READY'
          && prepared.state.created_draft === false && prepared.state.package_ref?.persisted === true
          && prepared.state.package_ref.path === preparationRequest.package_path ? prepared.state.package_ref.path : null;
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
        const refusedDraftNavigation = normalCleanup && !lastSavedPackage && ownedUnsavedDraft?.state
          && preparationRequest?.intent==='existing_workflow' && preparationRequest.graph_navigation
          && prepared.operation_id===preparationRequest.operation_id
          && prepared.state?.operation_id===preparationRequest.operation_id
          && prepared.state.session_id===session.metadata.sessionId
          && prepared.state.status==='NOT_READY' && prepared.state.phase==='graph_navigation'
          && prepared.state.authenticated===true && prepared.state.created_draft===false
          && prepared.state.effect_possible===false && prepared.effect_possible===false
          && prepared.state.verification_required!==true
          && preparationRequest.workflow_ref?.document_id===ownedUnsavedDraft.state.document_id
          && ['workflow_id','tab_tid','prefix'].every(key=>preparationRequest.workflow_ref[key]===ownedUnsavedDraft.state.workflow_ref[key])
          && JSON.stringify(preparationRequest.workflow_ref.navigation_path)===JSON.stringify(ownedUnsavedDraft.state.workflow_ref.navigation_path);
        const cleanupState = refusedDraftNavigation ? ownedUnsavedDraft.state : prepared?.state;
        const unsavedDraft = failedDraft || normalCleanup && !lastSavedPackage
          && (preparationRequest?.intent === 'new_draft'&&cleanupState?.created_draft === true
            || preparationRequest?.intent === 'existing_workflow'&&(preparationRequest.graph_navigation||prepared?.after_refused_navigation===true)&&cleanupState?.status==='READY'
              &&ownedUnsavedDraft&&ownedUnsavedDraft.document_id===cleanupState.document_id
              &&ownedUnsavedDraft.tab_tid===cleanupState.workflow_ref?.tab_tid
              &&ownedUnsavedDraft.account===cleanupState.loginom_account)
          && (refusedDraftNavigation || session.metadata.workspaceReady === true && cleanupState?.status === 'READY'
            || cleanupState?.status === 'NOT_READY' && cleanupState.reason === 'CANCELLED'
              && cleanupState.target_verified === true && cleanupState.ownership_verified === true)
          && cleanupState?.document_id && cleanupState.workflow_ref?.tab_tid
          && cleanupState.package_ref?.persisted === false
          && cleanupState.package_ref.path === null;
        // Without the user's quit Save, several saved paths stay ambiguous.
        const quitSaved = userProfile && quitSavedPackage && quitSavedPackage === lastSavedPackage
          && quitSavedPackage.document_id === prepared?.state?.document_id ? quitSavedPackage : null;
        const packagePath = config.acceptanceCleanupPackage ?? (normalCleanup ? lastSavedPackage?.path ?? openedPackage ?? (failedOpen ? preparationRequest.package_path : null) : quitSaved?.path ?? (userProfile && savedPackages.size === 1 ? savedPackages.keys().next().value : null));
        const saveOperationId = normalCleanup ? lastSavedPackage?.operation_id : quitSaved?.operation_id ?? savedPackages.get(packagePath);
        let cleanup = userCloseReceipt ?? (await readDeferredClose(deferredClose?.page, false))?.receipt;
        const auditUserClose = normalCleanup && cleanup;
        let persistCleanup;
        if (auditError || normalCleanup || !cleanup && packagePath) {
          if (auditError) cleanup = {status:'BLOCKED', reason:'CLEANUP_EVIDENCE_UNCONFIRMED'};
          else if (lifecycleCleanupFailed) cleanup = {status:'BLOCKED', reason:'CLEANUP_OR_OPERATION_UNCONFIRMED'};
          else if (!cleanup && !prepared?.attempted) cleanup = {status:'SKIPPED_UNPREPARED', session_id:session.metadata.sessionId};
          else if (!cleanup) {
            try {
              // Draining a locally cancelled worker does not resolve an unknown
              // effect. Keep every unsettled-work and native dirty-state guard.
              actionRuntime.assertPreparationAllowed();
              if (actionRuntime.hasUnsettledWork() || recovery.unsettled() || clipboardUncertain || heldLeases.size > 0) throw Error('Unsettled work prevents package cleanup');
              if (session.metadata.workspaceReady !== true && !unsavedDraft && !failedOpen || !packagePath && !unsavedDraft || !saveOperationId && !openedPackage && !unsavedDraft && !failedOpen
                  || normalCleanup && lastSavedPackage && lastSavedPackage.document_id !== prepared.state?.document_id) {
                cleanup = {status:'BLOCKED', reason:'CONFIRMED_SAVE_REQUIRED'};
              } else cleanup = await browserGate(async () => {
                if (!(await savedFileReleased())) return {status:'BLOCKED', reason:savedFileCleanupError().code};
                actionRuntime.assertPreparationAllowed();
                if (actionRuntime.hasUnsettledWork() || recovery.unsettled() || clipboardUncertain || heldLeases.size > 0) throw Error('Unsettled work prevents package cleanup');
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
                let tabTid = cleanupState.workflow_ref.tab_tid;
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
                  bindingAudit={phase:'reopened_package_cleanup_binding', package_path:packagePath, accepted, state:bound};
                  if (!accepted) return {status:'BLOCKED', reason:'REOPENED_PACKAGE_UNBOUND'};
                  tabTid = bound.workflow_ref.tab_tid;
                }
                const cleanupOptions = {
                  sessionId:session.metadata.sessionId, documentId:cleanupState.document_id,
                  // Managed runtimes have no replay login account; the cleanup
                  // binds to the account observed at workspace preparation.
                  tabTid, account:cleanupState.loginom_account??config.replayLoginUser,
                  packagePath, unsavedDraft, inputLocked, loginomUrl:config.loginomUrl,
                  // Reuse the last confirmed mode for this document and workflow (Open or dock_node_apply).
                  diagnosticReadOnly: !!openedPackage && cleanupState.package_ref.read_only === true,
                  loginomBuild:session.metadata.targetIdentity?.loginom_build ?? cleanupState.target?.loginom_build,
                };
                const response = await browser.callTool({name:'browser_run_code_unsafe', arguments:{code:makePackageCleanupCode(cleanupOptions)}}, undefined, {timeout:30000});
                return parsePackageCleanupResult(response, cleanupOptions);
              });
            } catch { cleanup = {status:'BLOCKED', reason:'CLEANUP_OR_OPERATION_UNCONFIRMED'}; }
          }
          const boundSave = !auditUserClose || (lastSavedPackage?.path === auditUserClose.package_path
            && lastSavedPackage?.document_id === auditUserClose.document_id);
          cleanup = {...cleanup, session_id:session.metadata.sessionId,
            save_operation_id:boundSave ? saveOperationId ?? null : null,
            ...(auditUserClose ? {package_path:auditUserClose.package_path, policy:'user_confirmed_close'}
              : normalCleanup ? {package_path:packagePath ?? null, policy:unsavedDraft?'unsaved_draft':openedPackage||failedOpen?'opened_saved_package':'last_confirmed_own_save'} : {})};
          // The browser can report native cleanup, but only the host records its audit verdict.
          delete cleanup.audit_error;
          if(auditError)cleanup.audit_error=auditError;
          persistCleanup=async()=>{
            const receiptPath=join(session.directory,normalCleanup?'saved-package-cleanup.json':'package-cleanup.json');
            const stageReceipt=async expiresAt=>{
              const draft=receiptPath+'.'+randomUUID()+'.tmp';
              const controller=new AbortController();
              let writing;
              try {
                await writeBeforeDeadline(()=>writing=writeAuditFile({operation:'stage-receipt',
                  paths:[receiptPath,draft],data:JSON.stringify(cleanup,null,2)+'\n',signal:controller.signal}),expiresAt);
                return draft;
              } catch(error) {
                if(writing)void writing.catch(()=>{}).then(()=>discardAuditFiles(draft));
                throw error;
              } finally {controller.abort();}
            };
            const failAudit=error=>{
              if (config.acceptanceCleanupPackage) throw error;
              auditError??={code:error.message==='CLEANUP_AUDIT_DEADLINE'?'CLEANUP_AUDIT_DEADLINE':'CLEANUP_AUDIT_WRITE_FAILED'};
              cleanup={...cleanup,status:'BLOCKED',reason:'CLEANUP_EVIDENCE_UNCONFIRMED',audit_error:auditError};
            };
            const publishReceipt=async (destination,expiresAt)=>{
              const draft=await stageReceipt(expiresAt);
              try {await writeBeforeDeadline(()=>rename(draft,destination),expiresAt);}
              catch(error){discardAuditFiles(draft);throw error;}
            };
            const receiptCandidate=receiptPath+'.'+randomUUID()+'.ready';
            const moves=[];
            const projectFile=async (source,destination,{observe,restore=()=>unlink(destination),release=()=>{}}={})=>{
              let writing;
              try {
                await writeBeforeDeadline(()=>{
                  writing=rename(source,destination);
                  moves.push({source,writing,observe,restore,release});
                  return writing;
                },publicationDeadline);
              } finally {
                if(!writing){discardAuditFiles(source);release();}
              }
            };
            const retract=async ({source,writing,observe,restore,release})=>{
              // Acknowledgement or inode identity can prove the move even if
              // unlink is stalled. ENOENT also proves the source was consumed.
              const witnesses=[writing.then(()=>true),unlink(source).then(()=>false,error=>{
                if(error.code==='ENOENT')return true;
                throw error;
              })];
              if(observe)witnesses.push(observe());
              if(await Promise.any(witnesses))await restore();
              release();
            };
            let prepared;
            const writeFailureReceipt=()=>publishReceipt(receiptPath,closeDeadline);
            try {
              await writeTimelineAudit();
              // Expired verification or terminal audit can still occupy the queue.
              if(!artifactVerificationExpired&&auditError?.code!=='ARTIFACT_DELIVERY_AUDIT_DEADLINE'){
                if(bindingAudit)await writeCloseAudit(bindingAudit);
                await publishReceipt(receiptCandidate,preparationDeadline());
                prepared=await prepareTerminalAudit({event:normalCleanup?'managed_saved_package_cleanup':config.acceptanceCleanupPackage?'isolated_package_cleanup':'saved_package_cleanup', cleanup});
              }
              if(prepared){
                // A failed receipt must leave the published journal untouched.
                await projectFile(receiptCandidate,receiptPath);
                prepared.finalize(projectFile);
                await writeBeforeDeadline(()=>prepared.writing,publicationDeadline);
                for(const move of moves)move.release();
                return;
              }
            } catch (error) {
              prepared?.finalize(null);
              const [receiptMove,journalMove]=moves;
              if(!receiptMove)discardAuditFiles(receiptCandidate);
              const receiptRetracted=receiptMove&&retract(receiptMove);
              const journalRetracted=journalMove&&retract(journalMove);
              const repaired=Promise.allSettled([
                config.acceptanceCleanupPackage?receiptRetracted:Promise.resolve(receiptRetracted).then(writeFailureReceipt),
                journalRetracted,
              ]);
              try { failAudit(error); }
              finally {
                // Even if repair is unavailable, the original error is final.
                await writeBeforeDeadline(()=>repaired,closeDeadline).catch(()=>{});
              }
              return;
            }
            try { await writeFailureReceipt(); }
            catch (error) { failAudit(error); }
          };
          if (!normalCleanup) await persistCleanup();
          if (config.acceptanceCleanupPackage && !['SUCCEEDED','SKIPPED_UNPREPARED'].includes(cleanup.status)) return {
            browser_transport_closed:false, browser_process_terminated:false, clipboard_leases_retained:heldLeases.size,
            package_cleanup:cleanup,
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
        if (normalCleanup) {
          // Timeline and binding evidence must not delay native or window cleanup.
          if (browserTransportClosed && heldLeases.size === 0) await closeOuterBrowser?.();
          await (persistCleanup ?? writeTimelineAudit)();
        } else if (!persistCleanup) await writeTimelineAudit();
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

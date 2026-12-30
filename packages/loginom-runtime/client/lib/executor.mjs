import {runsBackward, schemeFacts} from './node-layout.mjs';
import {browserFailureCategory,browserFailureDetails,operationFailureDiagnostic,downloadFailureDiagnostic} from './browser-failure.mjs';
import {createRedactor,technicalText} from './redact.mjs';
import {browserDownloadsPath,checkDownloadStorage,downloadStorageFailure,DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE} from './browser-downloads.mjs';
import {journalCopy} from './execution-journal.mjs';
import {findSaveOutcome,readSavedPackageState} from './package-persistence.mjs';
import {nativeSaveVersionReaderCode,readSaveGraph} from './saved-package-graph.mjs';
import {requireStorageDestination,requireExportDestination,storageTidSuffix,createServerSourceRegistry,createServerDownloadRegistry,requireServerDownloadFormat,serverDownloadTools,storageListPattern,listStorageDirectory,readStorageDestination} from './storage-policy.mjs';
import {preflightExcelExportDestination} from './exports-excel-procedure.mjs';
import {planNodeRead,NODE_READ_MODE} from './node-read-contract.mjs';
import {resolveArtifactUploadConflict} from './artifact-upload-conflict.mjs';
import {artifactVerificationExtensions,makeArtifactDiscoveryDownloadCode,verifiedDiscoveryReference,completePackageUpload,waitArtifactDiscoveryReady,makeLargeUploadCode,guardUploadDebugDialog} from './artifact-discovery.mjs';
import {createArtifactDelivery} from './artifact-delivery.mjs';
import {awaitDeliveryStep} from './artifact-delivery-timeout.mjs';
import {findNativeStorageRow} from './text-export-output.mjs';
import { prepareNodeTarget, inspectNodeTarget, releaseNodeTarget, refusedBeforeAct, sourceCheckKnown, verifyPendingWorkflowReceipt, proveReloadedNode, sameDomainGraph, sameObservedNodeGraph, normalizeGraphRefusal } from './node-target.mjs';
import {isRecoverableInputOpening,settledRecoverableInputOpening,releasePendingNode,endSourceRun,launchedNodeGone,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';
import {launchGoesOn} from './node-execution-procedure.mjs';
import { createNodeTargetBrowserAdapter } from './node-target-browser.mjs';
import {samePlacementGraph} from './node-placement.mjs';
import {normalizeVariablesToTableLinkGraph} from './variables-vartodata-target.mjs';
import { NODE_ADD_ONLY_MODE, validateNodeTargetRequest } from './node-contracts.mjs';
import { describeNodeTypes } from './node-contracts.mjs';
import { randomUUID, createHash } from 'node:crypto';
import {dirname,join} from 'node:path';
import { requireCapability } from './capability-registry.mjs';
import { actionDescribeTool, actionRunTool, assertActionOutcome, validateActionParameters } from './action-catalog.mjs';
import { makeWorkspaceUiCode, validateUiAction, uiActionSchema } from './workspace-ui.mjs';
import { createObservationPages } from './observation-pages.mjs';
import { editedDraftAdvice, makeWorkspaceBootstrapCode, packageReadOnlyAdvice, retainedDraftCaptureCode, verifyRetainedDraft, verifyRetainedStep } from './workspace.mjs';
import {readPreparedNodeContext} from './node-context.mjs';
import { createNodeProcedure,launchDenied,launchMade } from './node-procedure.mjs';
import {collectRunCode} from './browser-unload-dialog.mjs';
import {connectionBackText,connectionLostText,createConnectionWatch,sessionLostText} from './connection-recovery.mjs';
import {answerClientError,withClientErrors} from './client-error-window.mjs';
import {cancelNodePortOutput,makeNodePortOutputCode,nodePortOutputCleanupConfirmed} from './node-port-output.mjs';
import {nodeOutputReadBudget,nodeOutputCleanupAllowance} from '../../src/call-timeout.mjs';
import {readQualityPortOutput} from './quality-moda.mjs';
import {linkedInputReceipt} from './user-results.mjs';
import {confirmedTablePort,sampleFromReceipt} from './node-output-view.mjs';
import { applyNode, validateNodeApplyRequest, reconcileNodeWorkflow, releaseNodeApply, nodePhaseMayHaveLaunched, NodeVariableInputError } from './node-apply.mjs';
import { captionOnlyRename } from './node-read-contract.mjs';
import {reconcileOutputMappingPhase} from './node-output-mapping-recovery.mjs';
import {reconcileInputMappingPhase} from './node-input-mapping-recovery.mjs';
import { createNodeOperationRunner } from './node-operation-runner.mjs';
import {nodeApiTools,deliveryApiTools} from './node-api.mjs';
import {createJavascriptSourceReadRegistry} from './javascript-source-read-registry.mjs';
import {createJavascriptSourceReadSession,validateJavascriptSourceReadRequest} from './javascript-source-read-session.mjs';
import {createJavascriptContextReadSession,validateJavascriptContextReadRequest} from './javascript-context-read.mjs';
import {createJavascriptManagedSourceAdapter} from './javascript-managed-source-adapter.mjs';
import { configureTextImportDraft, validateTextImportRequest } from './text-import-procedure.mjs';
import selectorCatalog from '../../executor/catalog/selectors.json' with { type: 'json' };

const arrangementSelector = selectorCatalog.native_save_arrangement;

const isSaveAction = key => ['package.save_as', 'package.save_checkpoint'].includes(key);


// Saved graph keys percent-encode native captions for exact comparison, which
// hides URLs and assignments from journal redaction. Mask each caption first.
const maskSavedGraphKeys = (value, maskText) => value.replace(/(^|\|)@([A-Za-z0-9-]{1,128}):((?:[\w.!~*'()-]|%[0-9A-F]{2})*)(?=$|[;|])/g,
  (key, separator, guid, caption) => separator + '@' + guid + ':'
    + encodeURIComponent(maskText(new URLSearchParams('c=' + caption).get('c'))));

function maskSavedGraphCaptions(graph, maskText) {
  const mask = value => maskSavedGraphKeys(value, maskText);
  return { nodes: graph.nodes.map(mask),
    ports: graph.ports.map(port => ({ node_label: mask(port.node_label), tids: port.tids.map(mask) })),
    // Snapshot links are [from, output, to, input] (D12); older ones are strings.
    links: graph.links.map(link => Array.isArray(link) ? link.map(mask) : mask(link)) };
}

function maskSaveOutcomeCaptions(outcome, maskText) {
  for (const event of outcome.trace ?? []) {
    if (event.graph) event.graph = maskSavedGraphCaptions(event.graph, maskText);
    // D49: accepted caption changes carry the same saved graph keys.
    if (event.event === 'reopened_node_captions_changed')
      event.captions = event.captions.map(pair => pair.map(key => maskSavedGraphKeys(key, maskText)));
  }
  const output = outcome.output;
  if (output?.expected_graph) output.expected_graph = maskSavedGraphCaptions(output.expected_graph, maskText);
  if (output?.actual_graph) output.actual_graph = maskSavedGraphCaptions(output.actual_graph, maskText);
}

// D49b: the saved file keeps the default caption that the reopened node shows (D49),
// not the caption Loginom drew from its settings before Save. The pre-save graph of
// that Save expects it for the same GUID, so any other saved name stays a rename.
function acceptReopenedCaptions(graph, captions) {
  const caption = key => decodeURIComponent(key.slice(key.indexOf(':') + 1));
  const changed = new Map(captions.map(([from, to]) => [from.slice(1, from.indexOf(':')).toLowerCase(), [caption(from), caption(to)]]));
  const node = entry => {
    const [from, to] = changed.get(String(entry.id).toLowerCase()) ?? [];
    return { ...entry, ...(from !== undefined && entry.label === from ? { label: to } : {}),
      ...(entry.workflow ? { workflow: workflow(entry.workflow) } : {}) };
  };
  const workflow = flow => ({ ...flow, nodes: flow.nodes.map(node), serviceNodes: flow.serviceNodes?.map(node) });
  return { ...graph, nodes: graph.nodes.map(node),
    ...(graph.modules ? { modules: graph.modules.map(unit => ({ ...unit, workflow: workflow(unit.workflow) })) } : {}) };
}

export function saveResultForDiagnostics(result, maskText) {
  if (!findSaveOutcome(result)) return result;
  const copy = structuredClone(result);
  maskSaveOutcomeCaptions(findSaveOutcome(copy), maskText);
  return copy;
}

const identifier = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' };
const operationInspectTool = { name: 'dock_operation_inspect',
  description: 'Inspect or reconcile a Dock operation from its actual browser receipt and current UI. Read-only; explains partial effects and available recovery. A tool failure does not terminate the task.',
  inputSchema: { type: 'object', properties: { operation_id: identifier }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } };
const operationRecoverTool = { name: 'dock_operation_recover',
  description: 'Recover in the same session: complete_link connects the existing added input; restore_control confirms cleanup of a completed call; accept_observed_state resolves an uncertain generic UI gesture after a fresh observation. abandon_operation explicitly stops pursuing a completed operation after inspecting its fresh state, so a mistaken request or changed goal can be corrected with new actions. Its original outcome remains unsuccessful; it does not undo effects or verify the goal. Both observation strategies require observation_id and confirmed browser completion/cleanup. For a stopped dock_node_apply operation, abandon_operation is the only strategy and takes no observation_id: Dock itself proves that the node rests unlocked on an unchanged quiet graph (it may cancel only that node\'s own wizard draft or output Table view), never repeats the stopped gesture, and returns the node with its configuration/execution status and next_step. operation_id is the original pending ID; recovery_operation_id is a NEW unique request ID (for example repair-001). Inspect first, verify and continue.',
  inputSchema: { type: 'object', properties: { operation_id: identifier, recovery_operation_id: identifier,
    observation_id: identifier, strategy: { type: 'string', enum: ['complete_link', 'restore_control', 'accept_observed_state', 'abandon_operation'] } }, required: ['operation_id', 'recovery_operation_id', 'strategy'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } };
const uiActionTool = { name: 'dock_ui_action',
  description: 'Perform one bounded UI gesture on a fresh ref from dock_workspace_observe: click, double_click, right_click, fill, press, drag, scroll, set_checked, replace_expression, set_wizard_field, wizard_step or select_wizard_option. right_click sends one right mouse click; observe the resulting menu before selecting an item. action uses verb, e.g. {verb:"click",ref:"<observed ui-ref>"}, {verb:"drag",source_ref:"<observed ui-ref>",target_ref:"<observed ui-ref>"} or {verb:"scroll",ref:"<observed ui-ref>",delta_y:300}. Scroll requires allowed_actions including scroll and targets only its observed scroll owner; delta_y is a nonzero integer within -1000..1000. For horizontal scrolling use the offered scroll_horizontal with delta_x in the same bounds; its horizontal_scroll identifies the exact owner. Import definition grids scroll through their observed data-preview scroller. For a checkbox/radio use {verb:"set_checked",ref:"<observed ui-ref>",checked:true}; check_state is read before/after and an already satisfied request does not click. Radio options can only be selected, not independently unchecked. replace_expression uses {verb:"replace_expression",ref:"<editor ui-ref>",text:"Quantity * UnitPrice"} only when explicitly offered by the Calculator editor. It replaces the selected expression through keyboard input and confirms exact LF text (max 2048 characters/128 lines) via its bound document. It does not apply wizard settings or prove valid syntax; inspect errors and apply separately. For an import format input or an output column name/label input offering set_wizard_field, use {verb:"set_wizard_field",ref:"<field ui-ref>",text:"<exact value>"}. text is literal input, not a dropdown option label. Observed native maxlength is enforced before input. This checks the observed wizard and original values, writes through the keyboard, and confirms the exact draft value (max 256 characters, no line breaks). wizard_field identifies its current form and setting; this does not establish node ownership or applied settings. Prefer this contract over generic fill when offered. For Next/Previous buttons offering wizard_step, use {verb:"wizard_step",ref:"<button ui-ref>",expected_stage:"<recognized destination stage>"}. It clicks once and waits a bounded time for that exact different stage in the same form. An unconfirmed transition remains pending; inspect before retrying. It does not apply settings, confirm syntax, execute nodes or auto-confirm dialogs. For import dropdowns, click an observed wizard_combo picker once, then observe the opened list (discover its boundlist root if it floats outside the wizard). Choose an offered option with {verb:"select_wizard_option",ref:"<observed option ui-ref>"}; its exact E2E owner/list identity binds the selection to the field, whose displayed value is read back. Never type an option label such as Точка с запятой as a raw delimiter. Selection confirms displayed UI state only, not applied settings. For an observed output column editor, apply_output_column confirms all five resulting row properties after one Apply click; cancel_output_column confirms the unchanged original row after one Cancel click. Both require separate port saving and readback. For a field-parameters editor offering apply_reform_column or cancel_reform_column, these confirm all seven row properties, including caching and exclusion, after one click; node saving and reopened readback remain separate. For observed Calculator expression parameters, use offered apply_expression_parameters or cancel_expression_parameters to confirm the resulting selected row. select_wizard_option also handles the observed expression type list. For graph settings offering open_wizard, prefer that one-click node/path-bound opening contract. For the last wizard page offering finish_wizard, it confirms Done and return to the expected graph node, but requires separate reopened settings readback and does not prove package save. Never use fill or press to bypass an unavailable editor contract. Read the new observation after scrolling; old refs/pages are invalid. Use for settings, execution, inspection and repairs outside the ready-made actions. No JavaScript or selectors. A successful gesture is not proof of task completion: inspect its result. operation_id is a NEW unique UI request ID; for a pending partial action, recovery_operation_id is that ORIGINAL pending operation ID.',
  inputSchema: { type: 'object', properties: { observation_id: identifier, operation_id: identifier, recovery_operation_id: identifier,
    action: uiActionSchema },
    required: ['observation_id', 'operation_id', 'action'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } };
const artifactUploadTool = {name:'dock_artifact_upload',
  description:'Submit an operator-authorized input artifact to its exact Loginom destination. Requires artifact_id and upload_grant_id from dock_prepare plus a fresh observation with file_storage.status=observed and file_storage.directory equal to the grant directory. First open the main Файлы (Files) workspace using its observed control and enter that exact directory. Then call this artifact tool directly; do not press the Upload toolbar button or open a native file chooser. The import wizard file-selection dialog only selects existing server files; it is not the upload workspace. Cancel that dialog through its observed control before opening Files. Upload and verify the artifact before selecting it in the import wizard. This candidate supports only explicitly authorized replace; reject is unavailable and never silently changed. Submission is not upload completion: the operation remains pending for server verification. Read the original upload with dock_operation_inspect before verification to confirm pending state, confirmed cleanup and its immutable receipt; after successful verification inspect it again to confirm resolved state before scenario changes. A repeated operation_id never sends the file again. No local paths, selectors, or overwrite choices are accepted.',
  inputSchema:{type:'object',additionalProperties:false,required:['artifact_id','upload_grant_id','observation_id','operation_id'],
    properties:{artifact_id:identifier,upload_grant_id:identifier,observation_id:identifier,operation_id:identifier}},
  annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}};
const artifactVerifyTool={name:'dock_artifact_verify',
  description:'Download and verify the exact authorized CSV/TSV for a pending upload. operation_id is the ORIGINAL upload; verification_id is a new unique verification request. Supply observation_id and file_ref from a fresh detailed file-row observation. If that exact CSV/TSV is vertically outside its viewport, verification may reveal it with one checked scroll of its original observed owner, at most 1000 pixels, before a fresh checked download gesture. It cannot navigate folders or reveal another file. An unconfirmed reveal remains an effect and does not verify bytes. Public UI repair remains unavailable while upload verification is pending. This checks downloaded name, size and SHA, without resubmitting the upload. Repeat the same verification_id or inspect the original operation after a lost response; never bypass uncertainty with a new ID. Confirmed submission plus matching destination bytes, cleanup and durable receipts complete the original transfer. Inspect it and obtain fresh UI refs before continuing.',
  inputSchema:{type:'object',additionalProperties:false,required:['operation_id','verification_id','observation_id','file_ref'],
    properties:{operation_id:identifier,verification_id:identifier,observation_id:identifier,file_ref:identifier}},
  annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}};
export const executorTools = [actionDescribeTool, actionRunTool, operationInspectTool, operationRecoverTool, uiActionTool];

async function browserArtifactUpload(page,task,observe,resolveConflict,guardDialog) {
  let phase='preconditions',effect=false,input;
  const trace=[];
  const outcome=(status,code,output={})=>({status,action_key:'artifact.upload',action_revision:'1',operation_id:task.operation_id,
    phase,effect_possible:effect,cleanup_complete:true,output,error:code?{code,message:code}:null,trace});
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const remaining=limit=>{
    const ms=task.deadline_at===undefined?limit:Math.min(limit,task.deadline_at-Date.now());
    if(ms<=0)throw Error('UPLOAD_DEADLINE');return ms;
  };
  try {
    remaining(15000);
    if(task.artifact.upload.overwrite!=='replace'&&!(task.decide_conflicts&&task.artifact.upload.overwrite==='reject'))return outcome('NOT_APPLIED','UPLOAD_POLICY_UNAVAILABLE');
    let current,prefix,expectedEpoch=task.snapshot.dom_epoch,refreshes=0;
    const refresh=next=>{
      if(!task.decide_conflicts||refreshes>=2||next?.document!==task.snapshot.dom_epoch?.document)return false;
      trace.push({event:'upload_precondition_refreshed',status:'NOT_APPLIED',effect_possible:false,
        reason:'UPLOAD_CONTEXT_CHANGED',attempt:++refreshes,before:expectedEpoch,after:next,destination:task.artifact.upload.destination});
      expectedEpoch=next;return true;
    };
    while(true) {
    const read=await observe(page);current=read.output;
    if(read.status!=='SUCCEEDED')return outcome('NOT_APPLIED','UPLOAD_OBSERVATION_FAILED');
    if(!current.authenticated || current.origin!==task.expected_origin || current.loginom_build!==task.expected_build
      || !same(current.workflow_ref,task.snapshot.workflow_ref) || current.dom_epoch?.document!==task.snapshot.dom_epoch?.document)
      return outcome('NOT_APPLIED','UPLOAD_CONTEXT_CHANGED');
    if(current.file_storage?.status!=='observed' || current.file_storage.directory!==task.artifact.upload.directory
      || current.ui.dialogs.length || current.ui.masks.length)return outcome('NOT_APPLIED','UPLOAD_DESTINATION_UNAVAILABLE');
    if(!same(current.dom_epoch,expectedEpoch)&&!refresh(current.dom_epoch))return outcome('NOT_APPLIED','UPLOAD_CONTEXT_CHANGED');
    prefix=current.workflow_ref?.prefix;
    if(typeof prefix!=='string' || !/^MF;TF(?:-\d+)?$/.test(prefix))return outcome('NOT_APPLIED','UPLOAD_CONTEXT_CHANGED');
    // E2E bg/helpers/filestorage.UploadFiles uses this hidden native input.
    const toolbar=page.locator(`[data-tid="${prefix};FileStorageForm;tbrActions"]`);
    const target=toolbar.locator('input[type="file"]');
    if(await toolbar.count()!==1 || !await toolbar.isVisible() || !await toolbar.isEnabled()
      || await target.count()!==1 || !await target.isEnabled())return outcome('NOT_APPLIED','UPLOAD_INPUT_UNAVAILABLE');
    input=await target.elementHandle();
    if(!input || !await input.evaluate(element=>element.isConnected && element.tagName==='INPUT' && element.type==='file'))
      return outcome('NOT_APPLIED','UPLOAD_INPUT_UNAVAILABLE');
    const epoch=await page.evaluate(()=>{
      const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
      if(!state?.observer)return null;
      state.revision+=state.observer.takeRecords().length;return {document:state.epoch,revision:state.revision};
    });
    if(same(epoch,current.dom_epoch))break;
    if(!refresh(epoch))return outcome('NOT_APPLIED','UPLOAD_CONTEXT_CHANGED');
    await input.dispose();input=null;
    }
    if(task.decide_conflicts) {
      const admissible=await input.evaluate((element,task)=>{
        const f=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController,s=f?.FFileSenderManager;
        return f?.constructor?.name==='FileStorageForm'&&f.FFileInput===element&&element.files?.length===0
          &&s?.constructor?.name==='FileSenderManager'&&s.FLastConflictResult===undefined&&s.FActiveLoadersCount===0
          &&s.CurrentDirectory===task.artifact.upload.directory.replace(/\/?$/,'/')
          &&Object.keys(s.FCurrentUploadFilePaths??{}).length===0;
      },task);
      if(!admissible)return outcome('NOT_APPLIED','UPLOAD_SENDER_NOT_IDLE');
    }
    remaining(15000);
    await guardDialog(page,task,'install');
    const inputTimeout=remaining(15000);
    trace.push({event:'upload_preconditions_verified',destination:task.artifact.upload.destination});
    phase='submitting';effect=true;
    await input.setInputFiles(task.upload_path,{timeout:inputTimeout});
    phase='submitted';trace.push({event:'upload_input_submitted'});
    if(task.large_upload)return outcome('AMBIGUOUS','UPLOAD_SERVER_VERIFICATION_REQUIRED',{upload_submitted:true,destination:task.artifact.upload.destination,bytes:task.artifact.bytes});
    if(task.decide_conflicts) {
      const decisionTask={operation_id:task.operation_id,overwrite:task.artifact.upload.overwrite,
        expected_origin:task.expected_origin,expected_build:task.expected_build,document:current.dom_epoch.document,prefix,
        directory:task.artifact.upload.directory,destination:task.artifact.upload.destination,name:task.artifact.name,bytes:task.artifact.bytes,
        ...(task.deadline_at===undefined?{}:{deadline_at:task.deadline_at})};
      const deadline=Math.min(Date.now()+15000,task.deadline_at??Infinity);let settled=false;
      while(Date.now()<deadline) {
        const state=await input.evaluate((element,task)=>{
          const f=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController,s=f?.FFileSenderManager;
          if(f?.constructor?.name!=='FileStorageForm'||f.FFileInput!==element||!element.isConnected
            ||s?.CurrentDirectory!==task.artifact.upload.directory.replace(/\/?$/,'/'))return 'foreign';
          const titles=[...document.querySelectorAll('[data-tid$=";p.h;p.t"]')].filter(e=>{const r=e.getBoundingClientRect();return /^msgbox(?:-\d+)?;p\.h;p\.t$/.test(e.getAttribute('data-tid')??'')&&r.x>=0&&r.y>=0&&r.width>0&&r.height>0;});
          if(titles.length)return 'dialog';
          return element.files?.length===0&&s.FLastConflictResult===undefined&&s.FActiveLoadersCount===0?'settled':'waiting';
        },task);
        if(state==='foreign')return outcome('AMBIGUOUS','UPLOAD_SENDER_CHANGED');
        if(state==='dialog') {
          const decision=await resolveConflict(page,decisionTask);trace.push(...decision.trace);
          if(decision.status!=='SUCCEEDED'||!decision.cleanup_complete)return {...outcome('AMBIGUOUS','UPLOAD_CONFLICT_UNRESOLVED'),cleanup_complete:decision.cleanup_complete===true};
          if(decision.output.disposition==='rejected')return outcome('FAILED','UPLOAD_PATH_CONFLICT',{
            upload_submitted:false,conflict_rejected:true,destination:task.artifact.upload.destination});
          settled=true;break;
        }
        if(state==='settled'){settled=true;break;}
        await page.waitForTimeout(Math.min(100,Math.max(0,deadline-Date.now())));
      }
      if(!settled)return outcome('AMBIGUOUS','UPLOAD_DECISION_UNKNOWN');
      trace.push({event:'upload_native_input_settled',policy:task.artifact.upload.overwrite});
    }
    // Native input completion does not establish completion of Loginom's
    // asynchronous server transfer. Keep the operation pending, even on receipt.
    return outcome('AMBIGUOUS','UPLOAD_SERVER_VERIFICATION_REQUIRED',{upload_submitted:true,
      artifact_id:task.artifact.artifact_id,upload_grant_id:task.artifact.upload.grant_id,destination:task.artifact.upload.destination,
      bytes:task.artifact.bytes,sha256:task.artifact.sha256,verification_required:true});
  } catch {return outcome(effect?'AMBIGUOUS':'NOT_APPLIED',effect?'UPLOAD_SUBMISSION_UNCERTAIN':'UPLOAD_PREFLIGHT_FAILED');}
  finally {
    if(!task.large_upload||!effect){const dialog=await guardDialog(page,task,'release');if(dialog.dismissed)trace.push({event:'upload_debug_dialog_dismissed',count:dialog.dismissed});}
    if(input)try{await input.dispose();}catch{}
  }
}

export function makeArtifactUploadCode(options) {
  const observe=makeWorkspaceUiCode({mode:'observe',root_ref:options.snapshot?.observation_root?.ref,
    expected_build:options.expected_build,expected_origin:options.expected_origin});
  return `async (page) => (${browserArtifactUpload.toString()})(page,${JSON.stringify(options)},${observe},${resolveArtifactUploadConflict.toString()},${guardUploadDebugDialog.toString()})`;
}

async function browserArtifactReveal(page,task,snapshot) {
  return page.evaluate(({task,snapshot})=>{
    const reject=code=>({applied:false,code});
    const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
    state?.captureMutations?.(state.observer.takeRecords());
    if(!state || state.epoch!==snapshot.dom_epoch?.document || state.revision!==snapshot.dom_epoch?.revision)return reject('DOWNLOAD_REVEAL_EPOCH_CHANGED');
    const row=snapshot.ui.elements.find(e=>e.ref===task.file_ref),scroll=row?.scroll;
    const file=state.refs?.get(task.file_ref)?.deref(),owner=state.refs?.get(scroll?.ref)?.deref();
    if(!file?.isConnected || !owner?.isConnected || !owner.contains(file)
      || file.getAttribute('data-tid')!==row.tid || file.textContent.trim()!==task.artifact.name)return reject('DOWNLOAD_REVEAL_TARGET_CHANGED');
    let nearest=null;
    for(let parent=file.parentElement;parent;parent=parent.parentElement) {
      if(parent.scrollHeight>parent.clientHeight && ['auto','scroll'].includes(getComputedStyle(parent).overflowY)){nearest=parent;break;}
    }
    if(nearest!==owner || owner.scrollTop!==scroll.top || owner.scrollHeight-owner.clientHeight!==scroll.max_top)
      return reject('DOWNLOAD_REVEAL_OWNER_CHANGED');
    const f=file.getBoundingClientRect(),o=owner.getBoundingClientRect(),style=getComputedStyle(owner);
    const top=Math.max(0,o.top??o.y),bottom=Math.min(innerHeight,(o.top??o.y)+owner.clientHeight);
    const left=Math.max(0,o.left??o.x),right=Math.min(innerWidth,(o.left??o.x)+owner.clientWidth);
    const fy=f.top??f.y,fx=f.left??f.x;
    if(style.display==='none' || style.visibility==='hidden' || bottom<=top || right<=left
      || f.height<=0 || f.height>bottom-top || fx<left || fx+f.width>right)return reject('DOWNLOAD_REVEAL_NOT_VERTICAL');
    const point=document.elementFromPoint((left+right)/2,(top+bottom)/2);
    if(!point || !owner.contains(point))return reject('DOWNLOAD_REVEAL_OWNER_BLOCKED');
    const delta=Math.ceil(fy<top?fy-top:fy+f.height>bottom?fy+f.height-bottom:0);
    const target=Math.min(scroll.max_top,Math.max(0,scroll.top+delta));
    if(!delta || Math.abs(delta)>1000 || target-scroll.top!==delta)return reject('DOWNLOAD_REVEAL_LIMIT');
    owner.scrollTop=target;
    return {applied:true,file_ref:task.file_ref,owner_ref:scroll.ref,from:scroll.top,to:owner.scrollTop,
      max_top:scroll.max_top,delta,document:state.epoch};
  },{task:{file_ref:task.file_ref,artifact:{name:task.artifact.name}},snapshot});
}

// Listen on the existing authenticated context. Keep Playwright's configured
// download directory and behavior; only enable CDP events for this listener.
export async function browserServerDownloadProgress(page,task) {
  // Chromium resets the context's download permission when the session that
  // set it detaches. Reuse one Page-owned session until the context closes;
  // per-transfer close removes listeners and native handles only.
  const key=Symbol.for('loginom-dock.download-progress-session.v1');
  const session=page[key]??=await page.context().newCDPSession(page);
  let native,closed=false,chromiumBytes=0,onBegin,onProgress;
  try {
    // Loginom receives the file into native Blob chunks over its WebSocket
    // before emitting Download. Retain this controller privately, without
    // replacing handlers or writing anything into the application.
    if(task.server_source_binding.account&&typeof page.evaluateHandle==='function')native=await page.evaluateHandle(task=>{
      const main=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
      if(!main)return null;
      const controller=main.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
      const manager=controller?.FFileSenderManager;
      if(!manager||main.FMapTree?.FServerConnection?.UserName!==task.server_source_binding.account)
        throw Error('Server download native owner differs');
      const loaders=manager.FDownloadViewController?.FFileLoaders??[];
      if(!Array.isArray(loaders)||loaders.some(l=>l.FFullFileName===task.server_source_binding.destination))
        throw Error('Server download already has a native receiver');
      return {controller,manager,loader:null,bytes:0};
    },task);
    const {targetInfo}=await session.send('Target.getTargetInfo');
    const {frameTree}=await session.send('Page.getFrameTree');
    const progress={bytes:0,guid:null,url:null,failed:false,
      sample:async()=>{
        if(closed||!native||progress.failed)return;
        try{
          const bytes=await native.evaluate((owner,task)=>{
            if(!owner)return 0;
            const main=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
            const controller=main?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
            if(location.origin!==task.expected_origin||controller!==owner.controller
              ||controller.FFileSenderManager!==owner.manager
              ||main.FMapTree?.FServerConnection?.UserName!==task.server_source_binding.account)
              throw Error('Server download native owner changed');
            const loaders=owner.manager.FDownloadViewController?.FFileLoaders??[];
            if(!Array.isArray(loaders))throw Error('Server download native receivers unavailable');
            const matching=loaders.filter(l=>l.FFullFileName===task.server_source_binding.destination);
            if(matching.length>1)throw Error('Server download native receiver ambiguous');
            if(!matching.length)return owner.bytes;
            const loader=matching[0];
            if(owner.loader&&owner.loader!==loader||loader.FFileName!==task.artifact.name
              ||loader.FFileDirectory!==task.server_source_binding.directory+'/'
              ||loader.FFileSize!==task.server_source_binding.bytes||!Array.isArray(loader.FFileBlobs))
              throw Error('Server download native receiver changed');
            owner.loader=loader;
            const bytes=loader.FFileBlobs.reduce((sum,blob)=>{
              if(!(blob instanceof Blob)||!Number.isSafeInteger(blob.size)||blob.size<0)
                throw Error('Server download native chunk invalid');
              return sum+blob.size;
            },0);
            if(!Number.isSafeInteger(bytes)||bytes<owner.bytes||bytes>task.server_source_binding.bytes)
              throw Error('Server download native bytes invalid');
            owner.bytes=bytes;return bytes;
          },task);
          progress.bytes=Math.max(progress.bytes,bytes);
        }catch{if(!closed)progress.failed=true;}
      },
      close:async()=>{if(closed)return;closed=true;
        session.off('Browser.downloadWillBegin',onBegin);session.off('Browser.downloadProgress',onProgress);
        await native?.dispose();}};
    onBegin=event=>{
      if(event.frameId!==frameTree.frame.id||event.suggestedFilename!==task.artifact.name)return;
      if(!(event.url.startsWith(task.expected_origin+'/')||event.url.startsWith('blob:'+task.expected_origin+'/')))return;
      if(progress.guid){progress.failed=true;return;}
      progress.guid=event.guid;progress.url=event.url;
    };
    onProgress=event=>{
      if(event.guid!==progress.guid||progress.failed)return;
      if(!Number.isSafeInteger(event.receivedBytes)||event.receivedBytes<chromiumBytes
        ||event.receivedBytes>task.server_source_binding.bytes){progress.failed=true;return;}
      chromiumBytes=event.receivedBytes;progress.bytes=Math.max(progress.bytes,chromiumBytes);
    };
    session.on('Browser.downloadWillBegin',onBegin);session.on('Browser.downloadProgress',onProgress);
    await session.send('Browser.setDownloadBehavior',{behavior:'allowAndName',
      browserContextId:targetInfo.browserContextId,downloadPath:task.browser_downloads_path,eventsEnabled:true});
    return progress;
  }catch(error){
    if(onBegin)session.off('Browser.downloadWillBegin',onBegin);
    if(onProgress)session.off('Browser.downloadProgress',onProgress);
    await native?.dispose();throw error;
  }
}

const UNRESOLVED_UPLOAD_VERIFICATION='Server-copy verification of this upload ended without a confirmed download; '
  +'the upload stays unconfirmed. Do not recover, resume, verify, upload or download it again; report it as a blocker.';
const UNCONFIRMED_UPLOAD_CLEANUP='The browser upload call finished but its cleanup is unconfirmed; uploads cannot be restored '
  +'or abandoned. Do not recover, upload or download it again; report it as a blocker.';

async function browserArtifactDownload(page,task,observe,act,reveal,track) {
  let browserStep='preconditions';
  const failureEvidence=error=>{
    const causes=[];const seen=new Set();
    for(let current=error;current&&causes.length<3&&!seen.has(current);current=current.cause){
      seen.add(current);const message=String(current.message??'');
      causes.push({kind:['Error','TimeoutError','TargetClosedError','AbortError'].includes(current.name)?current.name:'OtherError',
        target_closed:/Target page, context or browser has been closed/i.test(message),
        crashed:/crash/i.test(message),timeout:/timeout|timed out/i.test(message),cancelled:/cancel|abort/i.test(message)});
    }
    return {step:browserStep,causes,page_closed:typeof page.isClosed==='function'?page.isClosed():null};
  };
  let phase='preconditions',gesture=false,download=null,completed=false,event,revealed=false,progress,retained=false;
  const trace=[],destination=task.server_source_binding??task.output_binding??task.artifact.upload;
  const captureFailure=async error=>{
    const causes=[],seen=new Set();
    for(let current=error;current&&causes.length<3&&!seen.has(current);current=current.cause){
      seen.add(current);causes.push({name:String(current.name??'Error'),message:String(current.message??current),stack:current.stack??null});
    }
    let failure={state:'missing'},native={state:'unavailable'};
    if(download)try{
      // failure() waits for completion. A broken copy/transport must not leave
      // diagnostics waiting on a still-running download before cancellation.
      failure=await Promise.race([
        download.failure().then(value=>({state:'read',value})),
        page.waitForTimeout(100).then(()=>({state:'pending'})),
      ]);
    }catch{failure={state:'unavailable'};}
    try{native=await page.evaluate(function downloadFailureReceipt(task){
      if(location.origin!==task.origin)return {state:'owner_changed'};
      const identity=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
      if(identity&&identity.document!==document)return {state:'owner_changed'};
      const main=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
      const tab=main?.Items?.Workspace?.getActiveTab?.();
      const loaders=tab?.Controller?.FController?.FFileSenderManager?.FDownloadViewController?.FFileLoaders;
      if(!Array.isArray(loaders))return {state:'unavailable'};
      const matching=loaders.filter(l=>l.FFullFileName===task.destination);
      if(matching.length!==1)return {state:matching.length?'ambiguous':'missing'};
      const loader=matching[0],blobs=loader.FFileBlobs;
      if(loader.FFileName!==task.name||!Array.isArray(blobs)
        ||blobs.some(blob=>!(blob instanceof Blob)||!Number.isSafeInteger(blob.size)||blob.size<0))return {state:'unverified'};
      const bytes=blobs.reduce((sum,blob)=>sum+blob.size,0);
      return {state:'observed',expected_bytes:Number.isSafeInteger(loader.FFileSize)?loader.FFileSize:null,
        received_bytes:Number.isSafeInteger(bytes)?bytes:null,chunks:blobs.length};
    },{origin:task.expected_origin,destination:destination.destination,name:task.artifact.name});}catch{}
    return {operation_id:task.operation_id,...causes[0],causes,
      ...(browserStep==='download.saveAs'&&typeof error?.code==='string'?{save_error_code:error.code}:{}),
      failure_state:failure.state,download_failure:failure.value??null,
      cancelled:/cancel|abort/i.test(failure.value??'')||causes.some(c=>/cancel|abort/i.test(c.message)),
      received_bytes:progress?.bytes??native.received_bytes??null,native_receipt:native};
  };
  const result=(status,code,output={})=>({status,action_key:'artifact.download',action_revision:'1',operation_id:task.operation_id,
    phase,effect_possible:gesture,cleanup_complete:!gesture || completed,output,
    error:code?{code,message:code}:null,trace});
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const contextMatches=(current,allowBlockers=false)=>current.authenticated && current.origin===task.expected_origin
    && current.loginom_build===task.expected_build && same(current.workflow_ref,task.snapshot.workflow_ref)
    && current.dom_epoch?.document===task.snapshot.dom_epoch?.document
    && current.active_tab_ref===task.snapshot.active_tab_ref && same(current.package_identity,task.snapshot.package_identity)
    && current.file_storage?.status==='observed' && current.file_storage.directory===destination.directory
    && Array.isArray(current.ui?.dialogs)&&Array.isArray(current.ui?.masks)
    && (allowBlockers||current.ui.dialogs.length===0&&current.ui.masks.length===0);
  try {
    let before=await observe(page);
    if(before.status!=='SUCCEEDED' || !contextMatches(before.output)
      || !same(before.output.dom_epoch,task.snapshot.dom_epoch)) {
      const current=before.output??{};
      trace.push({event:'download_context_refused',checks:{observation:before.status==='SUCCEEDED',
        authenticated:current.authenticated===true,origin:current.origin===task.expected_origin,
        build:current.loginom_build===task.expected_build,workflow:same(current.workflow_ref,task.snapshot.workflow_ref),
        epoch:same(current.dom_epoch,task.snapshot.dom_epoch),tab:current.active_tab_ref===task.snapshot.active_tab_ref,
        package:same(current.package_identity,task.snapshot.package_identity),
        storage:current.file_storage?.status==='observed'&&current.file_storage.directory===destination.directory,
        dialogs:current.ui?.dialogs?.length===0,masks:current.ui?.masks?.length===0}});
      return result('NOT_APPLIED','DOWNLOAD_CONTEXT_CHANGED');
    }
    const original=task.snapshot.ui.elements.find(e=>e.ref===task.file_ref);
    const target=current=>current.ui.elements.find(e=>e.ref===task.file_ref && e.tid===original.tid && e.label===task.artifact.name);
    if(task.server_source_binding){
      const entry=target(before.output)?.storage_entry;
      if(entry?.bytes_source!=='native_file_store'||entry.path!==destination.destination
        ||entry.bytes!==destination.bytes||entry.mtime!==destination.mtime)return result('NOT_APPLIED','LOGINOM_FILE_CHANGED');
    }
    if(['outside_viewport','point_not_observed'].includes(original.interaction?.state)) {
      if(!original.scroll?.ref)return result('NOT_APPLIED','DOWNLOAD_REVEAL_OWNER_MISSING');
      const fresh=target(before.output);
      if(!fresh || !same(fresh.scroll,original.scroll))return result('NOT_APPLIED','DOWNLOAD_REVEAL_TARGET_CHANGED');
      phase='revealing';
      // The synchronous helper performs at most one owner-only scroll. Once
      // invoked, an uncertain response must conservatively retain its effect.
      gesture=true;
      const moved=await reveal(page,task,before.output);
      gesture=moved.applied===true;
      if(!gesture)return result('NOT_APPLIED',moved.code);
      revealed=true;completed=true;
      trace.push({event:'download_file_revealed',...moved});
      if(moved.to!==moved.from+moved.delta)return result('AMBIGUOUS','DOWNLOAD_REVEAL_NOT_CONFIRMED');
      let file,quiet=0,previous=null;
      const settleDeadline=Date.now()+2000;
      // Scrolling changes layout asynchronously. Observe only: never repeat
      // the owner scroll, and stop immediately if its binding changes.
      for(let attempt=0;attempt<12 && Date.now()<settleDeadline;attempt++) {
        if(attempt)await page.waitForTimeout(Math.min(100,Math.max(1,settleDeadline-Date.now())));
        before=await observe(page);
        file=before.status==='SUCCEEDED' && target(before.output);
        // Buffered Loginom rows can round the scroll extent by one CSS pixel
        // on repaint. The owner, exact scrollTop and target still must agree.
        const extentMatches=Number.isSafeInteger(file?.scroll?.max_top)&&file.scroll.max_top>=moved.to
          &&Math.abs(file.scroll.max_top-moved.max_top)<=1;
        if(!file || !contextMatches(before.output) || file.scroll?.ref!==original.scroll.ref
          || file.scroll.top!==moved.to || !extentMatches) {
          trace.push({event:'download_reveal_refused',checks:{file:!!file,context:before.status==='SUCCEEDED'&&contextMatches(before.output),
            owner:file?.scroll?.ref===original.scroll.ref,top:file?.scroll?.top===moved.to,max_top:extentMatches},
            observed_scroll:file?.scroll?{top:file.scroll.top,max_top:file.scroll.max_top}:null});
          return result('AMBIGUOUS','DOWNLOAD_REVEAL_NOT_CONFIRMED');
        }
        const stamp={epoch:before.output.dom_epoch,interaction:file.interaction,scroll:file.scroll,box:file.bounding_box};
        quiet=file.interaction?.state==='point_observed'?(same(stamp,previous)?quiet+1:1):0;
        previous=stamp;
        if(quiet>=3)break;
      }
      if(quiet<3 || Date.now()>settleDeadline){trace.push({event:'download_reveal_unsettled',quiet,interaction:file?.interaction?.state});return result('AMBIGUOUS','DOWNLOAD_REVEAL_NOT_CONFIRMED');}
      trace.push({event:'download_reveal_confirmed',file_ref:task.file_ref,owner_ref:file.scroll.ref,
        max_top_before:moved.max_top,max_top_after:file.scroll.max_top,
        document:before.output.dom_epoch.document,interaction:'point_observed',file_tid:file.tid,
        origin:before.output.origin,loginom_build:before.output.loginom_build,workflow_ref:before.output.workflow_ref,
        active_tab_ref:before.output.active_tab_ref,package_identity:before.output.package_identity,directory:before.output.file_storage.directory});
    }
    if(task.output_binding && target(before.output)?.storage_entry?.bytes!==task.expected_bytes)
      return result(gesture?'AMBIGUOUS':'NOT_APPLIED','DOWNLOAD_OUTPUT_SIZE_CHANGED');
    // Register BEFORE the checked gesture; native download may fire before
    // the click promise settles. Only this Page's event is eligible.
    if(task.server_source_binding&&task.browser_downloads_path){
      progress=await track(page,task);
      const job=page[Symbol.for('loginom-dock.server-downloads.v1')]?.get(task.operation_id);
      if(job)job.progress=progress;
    }
    let eventPending=true;
    // Large server files can emit the event after the small artifact window.
    // Consume the host job's existing deadline; do not start a new allowance.
    // Upload verification reads one tiny file, but Loginom can emit its event
    // ~30 s after the gesture (LAB-2054). Use its own deadline minus a reserve
    // for save and post-download settlement; never less than the old window.
    const eventTimeout=task.server_source_binding?task.deadline_at-Date.now()
      :task.shutdown_verification?Math.min(5000,task.deadline_at-Date.now())
      :!task.output_binding&&Number.isFinite(task.deadline_at)?Math.max(15000,task.deadline_at-Date.now()-15000):15000;
    if(eventTimeout<=0)return result(gesture?'AMBIGUOUS':'NOT_APPLIED','LOGINOM_DOWNLOAD_DEADLINE');
    event=page.waitForEvent('download',{timeout:eventTimeout}).then(value=>{
      eventPending=false;
      const job=page[Symbol.for('loginom-dock.server-downloads.v1')]?.get(task.operation_id);
      if(job){job.download=value;if(job.cancel_requested)value.cancel().catch(()=>{});}
      return value;
    },error=>{
      eventPending=false;
      trace.push({event:'download_event_failure',...failureEvidence(error),step:'download.event'});return null;
    });
    phase='requesting';gesture=true;
    completed=false;
    browserStep='download.gesture';
    let action;const epochRefreshes=[];
    for(let attempt=0;attempt<3;attempt++) {
      action=await act(page,before.output);
      // Reobserve only after the checked action proves its epoch refusal
      // happened before applying, including when the file was already visible.
      // Keep the single listener/deadline and never repeat reveal or a gesture.
      if(!task.output_binding||attempt===2||!eventPending||action.phase!=='preconditions'
        ||action.status!=='NOT_APPLIED'||action.effect_possible!==false||action.cleanup_complete!==true
        ||action.error?.code!=='UI_EPOCH_CHANGED') {
        if(action.error?.code==='UI_EPOCH_CHANGED')trace.push({event:'download_epoch_refresh_refused',stage:'eligibility',
          checks:{output_bound:!!task.output_binding,attempt_available:attempt<2,event_pending:eventPending,
            preconditions:action.phase==='preconditions',not_applied:action.status==='NOT_APPLIED',
            no_effect:action.effect_possible===false,cleanup_complete:action.cleanup_complete===true}});
        break;
      }
      const previous=target(before.output),fresh=await observe(page);
      const file=fresh.status==='SUCCEEDED'&&contextMatches(fresh.output)&&target(fresh.output);
      // A visible file need not have a scrollable ancestor. In that case
      // require its original DOM row, issued by the same native file read.
      const owner=!!previous?.scroll?.ref||(!previous?.scroll&&!file?.scroll
        &&typeof previous?.storage_entry?.row_ref==='string'&&previous.storage_entry.row_ref.length>0
        &&file?.storage_entry?.row_ref===previous.storage_entry.row_ref);
      if(!eventPending||!file||!owner||!same(file.scroll,previous.scroll)
        ||!same(file.identity,previous.identity)||!same(file.signature,previous.signature)
        ||file.storage_entry?.kind!=='file'||file.storage_entry.bytes!==task.expected_bytes
        ||file.interaction?.state!=='point_observed'||!file.allowed_actions?.includes('double_click')) {
        trace.push({event:'download_epoch_refresh_refused',stage:'observation',checks:{event_pending:eventPending,
          observation:fresh.status==='SUCCEEDED',context:fresh.status==='SUCCEEDED'&&contextMatches(fresh.output),
          file:!!file,owner,scroll:!!file&&same(file.scroll,previous?.scroll),
          identity:!!file&&same(file.identity,previous?.identity),signature:!!file&&same(file.signature,previous?.signature),
          file_kind:file?.storage_entry?.kind==='file',bytes:file?.storage_entry?.bytes===task.expected_bytes,
          point_observed:file?.interaction?.state==='point_observed',double_click:file?.allowed_actions?.includes('double_click')===true}});
        break;
      }
      epochRefreshes.push({from:before.output.dom_epoch.revision,to:fresh.output.dom_epoch.revision,
        mutation_delta:Object.fromEntries(['cursor_style','other_style','attributes','child_list','text','other','unclassified','ignored_cursor_blink']
          .map(key=>[key,(fresh.output.scan?.mutation_counts?.[key]??0)-(before.output.scan?.mutation_counts?.[key]??0)]))});
      before=fresh;
    }
    gesture=revealed || action.effect_possible===true;
    const refusal=action.trace?.find(e=>e.event==='ui_reference_precondition_refused')?.checks;
    const referenceChecks=refusal?Object.fromEntries(['present','identity_matches','signature_matches','action_allowed']
      .filter(key=>typeof refusal[key]==='boolean').map(key=>[key,refusal[key]])):null;
    const referenceReasons={
      'The observed control changed; observe the workspace again':'control_changed_or_action_denied',
      'Observed control is no longer unique':'not_unique','Observed control is detached':'detached',
      'Observed control is detached, hidden, disabled, or replaced':'not_live_visible_enabled',
      'Observed control geometry changed':'geometry_changed'};
    trace.push({event:'download_gesture_result',status:action.status,effect_possible:action.effect_possible===true,
      cleanup_complete:action.cleanup_complete===true,
      ...(epochRefreshes.length?{epoch_refreshes:epochRefreshes}:{}),
      error_code:/^[A-Z][A-Z0-9_]{0,79}$/.test(action.error?.code??'')?action.error.code:null,
      ...(action.error?.code==='UI_REFERENCE_STALE'?{reference_reason:referenceReasons[action.error.message]??'unclassified',
        ...(referenceChecks?{reference_checks:referenceChecks}:{})}:{})});
    browserStep='download.event';
    // A gesture refused before any click cannot emit a download (LAB-2054):
    // bound that wait by the former 15 s window, not the verification deadline.
    const unclicked=action.effect_possible===false&&action.cleanup_complete===true;
    download=unclicked&&eventTimeout>15000?await Promise.race([event,page.waitForTimeout(15000).then(()=>null)]):await event;
    if(action.status!=='SUCCEEDED' || action.output?.gesture_applied!==true) {
      if(download) {gesture=true;await download.cancel();completed=true;}
      else if(action.effect_possible===false && action.cleanup_complete===true)completed=true;
      return result(gesture?'AMBIGUOUS':'NOT_APPLIED','DOWNLOAD_GESTURE_NOT_CONFIRMED');
    }
    gesture=true;
    if(!download)return result('AMBIGUOUS','DOWNLOAD_EVENT_MISSING');
    // Do not persist the URL (it may carry credentials); compare only origin.
    browserStep='download.metadata';
    const url=download.url(),originPrefix=task.expected_origin+'/';
    if(typeof url!=='string' || !(url.startsWith(originPrefix) || url.startsWith('blob:'+originPrefix))) {
      await download.cancel();completed=true;
      return result('AMBIGUOUS','DOWNLOAD_ORIGIN_MISMATCH');
    }
    const name=download.suggestedFilename();
    if(name!==task.artifact.name) {
      await download.cancel();completed=true;
      return result('AMBIGUOUS','DOWNLOAD_FILENAME_MISMATCH');
    }
    if(progress&&(progress.failed||!progress.guid||progress.url!==url)){
      await download.cancel();completed=true;
      return result('AMBIGUOUS','DOWNLOAD_PROGRESS_BINDING_MISMATCH');
    }
    phase='downloading';
    browserStep='download.saveAs';
    if(task.server_source_binding) {
      const key=Symbol.for('loginom-dock.server-downloads.v1');
      const jobs=page[key]??=(new Map());
      const retainedJob=jobs.get(task.operation_id);
      if(retainedJob?.accepted){
        retained=true;
        if(retainedJob.cancel_requested){await download.cancel();completed=true;return result('AMBIGUOUS','DOWNLOAD_CANCELLED');}
        await download.saveAs(task.download_path);
        completed=true;
        if(await download.failure()!==null){
          trace.push({event:'download_browser_failure',step:browserStep,private_download:await captureFailure()});
          return result('AMBIGUOUS','DOWNLOAD_FAILED');
        }
        return result('SUCCEEDED',null,{download_completed:true});
      }
      if(retainedJob)throw Error('Server download already started');
      const entry={download,state:'running',failed:false,progress};jobs.set(task.operation_id,entry);retained=true;
      // This promise belongs to the retained runtime job. It never carries bytes
      // over MCP; Chromium and saveAs stream the file to their disk destinations.
      // MCP's unsafe-code VM provides page, but no Node timer globals. The
      // host registry owns the original deadline and drains this job on abort.
      entry.completion=(async()=>{
        try{await download.saveAs(task.download_path);if(await download.failure()!==null)entry.failed=true;}
        catch(error){entry.failed=true;entry.failure={reason:'save_failed',private_download:await captureFailure(error),
          ...( ['EACCES','EPERM','ENOSPC','ENOENT','EISDIR'].includes(error.code)?{code:error.code}:{})};}
        finally{
          try{await progress?.close();}catch{entry.failed=true;}
          entry.state='settled';
        }
      })();
      completed=true;
      return result('SUCCEEDED',null,{download_started:true});
    }
    await download.saveAs(task.download_path);
    browserStep='download.failure';
    if(await download.failure()!==null){
      trace.push({event:'download_browser_failure',step:browserStep,private_download:await captureFailure()});
      return result('AMBIGUOUS','DOWNLOAD_FAILED');
    }
    completed=true;
    browserStep='post_download_observation';
    let after=await observe(page),toastRefused=false;
    const downloadToast=current=>current.ui?.dialogs?.length===1
      &&same(current.ui.dialogs[0].identity,{anchor_tid:'toast',path:[]});
    const ownedToast=after.status==='SUCCEEDED'&&downloadToast(after.output);
    const settledContext=current=>contextMatches({...current,ui:{...current.ui,dialogs:[]}})
      &&(!task.output_binding||target(current)?.storage_entry?.bytes===task.expected_bytes);
    if(after.status==='SUCCEEDED'&&downloadToast(after.output)&&settledContext(after.output)
      &&Number.isFinite(task.deadline_at)&&Date.now()<task.deadline_at){
      // Loginom's completed-download notification is an Ext window, so the
      // global dialog guard still sees it until its own close timer fires.
      // Bind that exact native toast; never dismiss it or repeat the download.
      const binding=await page.evaluateHandle(function bindDownloadToast(observed){
        const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
        const matches=document.querySelectorAll('[data-tid="toast"]'),element=state?.refs?.get(observed.ref)?.deref();
        // Keep the observed incarnation, including after its close timer detached
        // it. An absent selector alone cannot prove that an unknown toast closed.
        const refused=predicate=>({refused:predicate,diagnostic:{count:matches.length,
          class_name:typeof (matches[0]??element)?.className==='string'?(matches[0]??element).className.slice(0,512):null,
          text:typeof (matches[0]??element)?.textContent==='string'?(matches[0]??element).textContent.slice(0,512):null}});
        if(state?.document!==document||!element)return refused('observed_element');
        if(typeof observed.class_name!=='string'||typeof element.className!=='string'
          ||!['x-window','bg-notify-msg-color-info'].every(c=>observed.class_name.split(/\s+/).includes(c)
            &&element.className.split(/\s+/).includes(c)))return refused('download_classes');
        if(typeof observed.text!=='string'||observed.text.replace(/\s/g,'')!=='СкачиваниефайловОтменитьвсе')return refused('download_text');
        // LAB-625: Loginom clears the detached toast's text before binding.
        // Its observed text and native classes still belong to this exact ref.
        if(!element.isConnected&&matches.length===0
          &&element.className.split(/\s+/).some(c=>c==='x-hidden-offsets'||c==='x-hidden'))return {document,element,classes:element.className};
        if(element.textContent.replace(/\s/g,'')!=='СкачиваниефайловОтменитьвсе')return refused('download_text');
        if(matches.length!==1||matches[0]!==element||!element.isConnected)return refused('same_element');
        const box=element.getBoundingClientRect(),style=getComputedStyle(element);
        if(box.width<=0||box.height<=0||style.visibility==='hidden'||style.display==='none')return refused('visible');
        return {document,element,classes:element.className};
      },after.output.ui.dialogs[0]);
      const inspect=()=>page.evaluate(function inspectDownloadToast(b){
        const changed=predicate=>({state:'changed',predicate});
        if(!b)return changed('binding_present');
        if(b.refused)return {...changed(b.refused),diagnostic:b.diagnostic};
        if(document!==b.document)return changed('same_document');
        const matches=document.querySelectorAll('[data-tid="toast"]');
        if(!b.element.isConnected&&matches.length===0)return {state:'closed'};
        if(matches.length!==1)return changed('unique_toast');
        if(matches[0]!==b.element)return changed('same_element');
        if(b.element.className!==b.classes)return changed('same_classes');
        if(b.element.textContent.replace(/\s/g,'')!=='СкачиваниефайловОтменитьвсе')return changed('download_text');
        const box=b.element.getBoundingClientRect(),style=getComputedStyle(b.element);
        return {state:box.width<=0||box.height<=0||style.visibility==='hidden'||style.display==='none'?'closed':'waiting'};
      },binding);
      const refused=(guard,predicate,observed)=>trace.push({event:'download_toast_guard_refused',guard,predicate,observed});
      try{
        const initial=await inspect();
        if(initial.state==='waiting'||initial.state==='closed'){
          toastRefused=true;
          const ref=after.output.ui.dialogs[0].ref;
          trace.push({event:'download_toast_wait_started',tid:'toast',deadline_at:task.deadline_at});
          while(Date.now()<task.deadline_at){
            await page.waitForTimeout(Math.min(100,task.deadline_at-Date.now()));
            after=await observe(page);
            if(Date.now()>task.deadline_at){refused('deadline','within_original_deadline',false);break;}
            if(after.status!=='SUCCEEDED'){refused('observation','observation_succeeded',false);break;}
            if(!settledContext(after.output)){refused('context','same_context_without_dialogs',false);break;}
            const state=await inspect();
            if(after.output.ui.dialogs.length===0&&state.state==='closed'){
              toastRefused=false;
              trace.push({event:'download_toast_settled',tid:'toast'});break;
            }
            if(!downloadToast(after.output)){refused('dialogs','only_owned_download_toast',false);break;}
            if(after.output.ui.dialogs[0].ref!==ref){refused('dialog_reference','same_dialog_ref',false);break;}
            // The bound native toast can close after observe captured it.
            // Keep reading until both reads confirm closure; its disappearance
            // is settlement, while replacement or another dialog still refuses.
            if(state.state==='changed'){refused('native_toast',state.predicate,state.state);break;}
          }
        }else {
          refused('native_toast_initial',initial.predicate??'state_is_waiting',initial.state);
          if(initial.diagnostic)trace.push({event:'download_toast_binding_diagnostic',...initial.diagnostic});
        }
      }finally{await binding.dispose();}
    }
    if(toastRefused)trace.push({event:'download_toast_unsettled',deadline_elapsed:Date.now()>=task.deadline_at});
    const postStarted=Date.now(),postDeadline=task.deadline_at??postStarted+15000;
    // The owned native toast has its stricter DOM binding/closure proof above.
    // Other post-copy blockers settle through unchanged workspace observations.
    let quiet=0,previousEpoch=null;
    for(let sample=0;sample<100&&!ownedToast&&Date.now()<postDeadline;sample++){
      if(after.status!=='SUCCEEDED'||!contextMatches(after.output,true)
        ||task.output_binding&&target(after.output)?.storage_entry?.bytes!==task.expected_bytes)break;
      const ready=contextMatches(after.output),epoch=after.output.dom_epoch;
      quiet=ready?(same(epoch,previousEpoch)?quiet+1:1):0;previousEpoch=epoch;
      if(quiet>=2){trace.push({event:'download_post_observation_settled',samples:sample+1,elapsed_ms:Date.now()-postStarted});break;}
      await page.waitForTimeout(Math.min(200,Math.max(1,postDeadline-Date.now())));
      after=await observe(page);
    }
    if(toastRefused || !ownedToast&&quiet<2 || Date.now()>=postDeadline || after.status!=='SUCCEEDED' || !contextMatches(after.output)
      ||task.output_binding&&target(after.output)?.storage_entry?.bytes!==task.expected_bytes){
      const current=after.output??{};
      trace.push({event:'download_post_context_refused',observation_status:after.status,
        observation_error:/^[A-Z][A-Z0-9_]{1,100}$/.test(after.error?.code??'')?after.error.code:null,
        checks:{authenticated:current.authenticated===true,origin:current.origin===task.expected_origin,
          build:current.loginom_build===task.expected_build,workflow:same(current.workflow_ref,task.snapshot.workflow_ref),
          document:current.dom_epoch?.document===task.snapshot.dom_epoch?.document,tab:current.active_tab_ref===task.snapshot.active_tab_ref,
          package:same(current.package_identity,task.snapshot.package_identity),
          storage:current.file_storage?.status==='observed'&&current.file_storage.directory===destination.directory,
          dialogs:current.ui?.dialogs?.length===0,masks:current.ui?.masks?.length===0,
          output_bytes:!task.output_binding||Array.isArray(current.ui?.elements)&&target(current)?.storage_entry?.bytes===task.expected_bytes},
        masks:(current.ui?.masks??[]).map(m=>({kind:m.kind,target_tid:m.target_tid}))});
      return result('AMBIGUOUS','DOWNLOAD_CONTEXT_CHANGED');
    }
    phase='downloaded';
    return result('SUCCEEDED',null,{artifact_id:task.artifact.artifact_id,...(task.output_binding?{output_binding:task.output_binding}:{upload_grant_id:task.artifact.upload.grant_id,upload_operation_id:task.upload_operation_id}),destination:destination.destination,
      suggested_name:name,download_completed:true,bytes_verification_required:true,
      file_ref:task.file_ref,observation_id:task.observation_id});
  } catch(error) {
    const evidence={event:'download_browser_failure',...failureEvidence(error)};
    // An unexpected gesture exception may have emitted a download already.
    // Drain the bounded listener and cancel any captured transfer before exit.
    if(event && !download)try{download=await event;}catch{}
    evidence.private_download=await captureFailure(error);trace.push(evidence);
    const cancelled=browserStep==='download.saveAs'&&evidence.private_download.failure_state==='read'
      &&evidence.private_download.download_failure==='canceled';
    if(download && !completed)try{
      await download.cancel();completed=true;
      if(cancelled)trace.push({event:'download_cancelled_confirmed'});
    }catch(error){
      browserStep='download.cancel';trace.push({event:'download_cleanup_failure',...failureEvidence(error)});
    }
    return result(gesture || event?'AMBIGUOUS':'NOT_APPLIED','DOWNLOAD_BROWSER_CALL_FAILED');
  }finally{if(progress&&!retained)await progress.close();}
}

// These controls retain Playwright's Download in its owning Page, never in
// Loginom JS. Cancellation drains saveAs before the local partial is removed.
export async function browserServerDownloadControl(page,task) {
  const jobs=page[Symbol.for('loginom-dock.server-downloads.v1')],job=jobs?.get(task.operation_id);
  const base={action_key:'storage.download',action_revision:'1',operation_id:task.operation_id,
    phase:'downloading',effect_possible:false,trace:[],cleanup_complete:true};
  if(!job)return {...base,status:'FAILED',output:{},error:{code:'LOGINOM_DOWNLOAD_MISSING',message:'Original browser download is missing'}};
  if(task.mode==='status'&&job.state==='running')await job.progress?.sample?.();
  if(task.mode==='cancel'){
    job.cancel_requested=true;
    if(job.download){await job.download.cancel();await job.completion;}
  }
  const output={state:job.state,failed:job.failed||job.progress?.failed===true,bytes:job.progress?.bytes??0,
    expired:job.expired===true,...(job.failure?{failure:job.failure}:{}),...(job.outcome?{outcome:job.outcome}:{})};
  if(task.mode==='release'){
    if(job.state!=='settled')throw Error('Cannot release a running download');
    await job.download?.delete();jobs.delete(task.operation_id);
  }
  return {...base,status:'SUCCEEDED',output,error:null};
}

export function makeServerSourceDownloadCode(options) {
  const b=options.server_source_binding,s=options.snapshot,m=s?.ui?.elements?.filter(e=>e.ref===options.file_ref)??[];
  const name=options.artifact?.name;
  if(!b||!Number.isSafeInteger(b.bytes)||b.bytes<0||typeof b.mtime!=='string'||!b.mtime
    ||!Number.isSafeInteger(options.deadline_at)||options.deadline_at<=Date.now()
    ||!name||!/\.(csv|tsv|txt|xlsx|lgd)$/i.test(name)||b.destination!==b.directory+'/'+name
    ||s.file_storage?.directory!==b.directory||m.length!==1||m[0].label!==name
    ||m[0].tid!==s.workflow_ref?.prefix+';FileStorageForm;colName_'+storageTidSuffix(name)
    ||m[0].storage_entry?.bytes!==b.bytes||m[0].storage_entry?.mtime!==b.mtime
    ||m[0].storage_entry?.path!==b.destination||m[0].storage_entry?.bytes_source!=='native_file_store')
    throw Error('Server download requires its exact native file row');
  const shared={expected_build:options.expected_build,expected_origin:options.expected_origin};
  const observe=makeWorkspaceUiCode({mode:'observe',root_ref:options.file_ref,...shared},{downloadToastObservation:true});
  const act=makeWorkspaceUiCode({mode:'act',snapshot:s,action:{verb:'double_click',ref:options.file_ref},...shared},{snapshotArgument:true});
  const transfer=`(${browserArtifactDownload.toString()})(page,${JSON.stringify(options)},${observe},${act},${browserArtifactReveal.toString()},${browserServerDownloadProgress.toString()})`;
  if(!options.browser_downloads_path)return `async page=>${transfer}`;
  return `async page=>{
    const jobs=page[Symbol.for('loginom-dock.server-downloads.v1')]??=new Map();
    if(jobs.has(${JSON.stringify(options.operation_id)}))throw Error('Server download already started');
    const job={accepted:true,state:'running',failed:false,download:null};
    jobs.set(${JSON.stringify(options.operation_id)},job);
    job.completion=(async()=>{
      try{job.outcome=await ${transfer};job.failed=job.outcome.status!=='SUCCEEDED';}
      catch{job.failed=true;}
      finally{try{await job.progress?.close();}catch{job.failed=true;}job.state='settled';}
    })();
    return {status:'SUCCEEDED',action_key:'artifact.download',action_revision:'1',operation_id:${JSON.stringify(options.operation_id)},
      phase:'requesting',effect_possible:true,cleanup_complete:false,output:{download_started:true},error:null,trace:[]};
  }`;
}

// Host-owned native export only; shares the exact download gesture and cleanup.
export function makeNativeOutputDownloadCode(options){
 const b=options?.output_binding,a=options?.artifact,s=options?.snapshot;
 const matches=s?.ui?.elements?.filter(e=>e.ref===options.file_ref)??[];
 if(!b||!b.execution_id||!b.node_id||!b.session_id||b.destination!==b.directory+'/'+a?.name
   ||matches.length!==1||matches[0].label!==a.name||matches[0].tid!==s.workflow_ref?.prefix+';FileStorageForm;colName_'+storageTidSuffix(a.name)
   ||!Number.isSafeInteger(options.expected_bytes)||options.expected_bytes<0||options.expected_bytes>16777216
   ||matches[0].storage_entry?.bytes!==options.expected_bytes||s.file_storage?.directory!==b.directory)throw Error('Native output download binding differs');
 requireExportDestination(b.destination,options.storage_directories);
 const shared={expected_build:options.expected_build,expected_origin:options.expected_origin};
 const observe=makeWorkspaceUiCode({mode:'observe',root_ref:options.file_ref,...shared},{downloadToastObservation:true});
 const act=makeWorkspaceUiCode({mode:'act',snapshot:s,action:{verb:'double_click',ref:options.file_ref},...shared},{snapshotArgument:true});
 return `async page=>(${browserArtifactDownload.toString()})(page,${JSON.stringify(options)},${observe},${act},${browserArtifactReveal.toString()})`;
}

// Trusted adapter only: every public reference must additionally be checked
// against createObservationPages.assertIssued before this code is constructed.
// This adapter covers admitted double-click downloads; package files require
// an explicit download command instead of opening their scenario.
export function makeArtifactDownloadCode(options) {
  const artifact=options?.artifact,snapshot=options?.snapshot;
  const matches=snapshot?.ui?.elements?.filter(item=>item.ref===options.file_ref) ?? [];
  const suffix=artifact?.name?.replace(/\s/g,'_').replace(/,/g,'');
  if(!artifact?.upload || !artifactVerificationExtensions.test(artifact.name) || matches.length!==1
    || matches[0].label!==artifact.name || matches[0].tid!==snapshot.workflow_ref?.prefix+';FileStorageForm;colName_'+suffix)
    throw new Error('Download requires the exact observed authorized CSV/TSV/TXT/XLS/XLSX/LGD/DB/JSON/WSDL/XSD/XSL/XSLT/XML file');
  const shared={expected_build:options.expected_build,expected_origin:options.expected_origin};
  // Upload may have observed the folder tree. Verification owns the separately
  // issued exact file ref, so its narrow reads must follow that file, not the
  // earlier upload region. Global context/blocker guards remain in native reads.
  const observe=makeWorkspaceUiCode({mode:'observe',root_ref:options.file_ref,...shared},{downloadToastObservation:true});
  const act=makeWorkspaceUiCode({mode:'act',snapshot,action:{verb:'double_click',ref:options.file_ref},...shared},{snapshotArgument:true});
  return `async (page) => (${browserArtifactDownload.toString()})(page,${JSON.stringify(options)},${observe},${act},${browserArtifactReveal.toString()})`;
}

export function rebindNodeTargetLinkEpochs(context,observed,sameGraph=samePlacementGraph) {
  if(!context.graph_baseline||observed?.complete!==true||!sameGraph(context.graph_baseline,observed))
    throw Error('Node target link graph changed before gesture');
  return context.nodes.map(expected=>{
    const matches=observed.nodes.filter(n=>n.ref.node_id===expected.id);
    if(matches.length!==1||!Number.isSafeInteger(matches[0].dom_epoch))throw Error('Node target link identity changed');
    return {...expected,dom_epoch:matches[0].dom_epoch};
  });
}

// Cached UI state only: calling Loginom's validation methods here would start
// another server request. The held native drag owns that request and its cache.
export async function readNodeTargetLinkValidation(page, context, parameters, endpointsOnly=false) {
  return page.evaluate(({context,parameters,endpointsOnly})=>{
    const preparation=globalThis.__loginomDockPreparationV1,request=context.request;
    const receipt=preparation&&[...preparation.receipts.values()].find(r=>r.workflowId===request.workflow_ref.workflow_id&&r.phase==='verified');
    const roots=document.querySelectorAll('[data-tid='+JSON.stringify(request.workflow_ref.prefix+';ModelForm;cmpDiagram')+']');
    const diagram=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FDiagram;
    const graph=diagram?.FmxGraph;
    if(preparation?.document!==document||preparation.id!==request.document_id||!receipt||roots.length!==1||graph?.container!==roots[0]
      ||preparation.nodeTargetDomEpochs?.objects.get(roots[0])!==context.dom_epoch)throw Error('Link validation workflow changed');
    const bind=(expected,direction,port)=>{
      const nodes=diagram.FNodes.FCollection.filter(n=>n.FGuid===expected.id);
      if(nodes.length!==1)throw Error('Link validation node changed');
      const node=nodes[0],tid=request.workflow_ref.prefix+';Graph;'+expected.tid+';'+direction+'_'+(port.kind==='control_var'?'ControlVar':port.kind==='add'?'Add':(port.kind==='var'?'Var-':port.kind==='connection'?'Connection-':port.kind==='tree'?'DataTree-':'Data-')+port.index);
      const ports=node.FPorts.flatMap(p=>p.FCollection).filter(p=>p.parent===node&&p.FCell?.parent===node.FCell
        &&(graph.view.getState(p.FCell)?.shape?.node?.getAttribute('data-tid')===tid||receipt.nodeTargetPortIdentities?.get(p)?.tid===tid));
      const elements=[...roots[0].querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
      if(ports.length!==1||elements.length!==1)throw Error('Link validation port changed');
      if(['var','control_var'].includes(port.kind)&&(!ports[0].FGuid||!ports[0].data||ports[0].FType!==(direction==='Input'?0:1)
        ||ports[0].FSubType!==(port.kind==='var'?3:4)))throw Error('Link validation variable native kind changed');
      return {port:ports[0],element:elements[0]};
    };
    const source=bind(context.nodes[0],'Output',parameters.source_port),target=bind(context.nodes[1],'Input',parameters.target_port);
    if(endpointsOnly){
      const blocked_ports={};
      const point=(role,{element})=>{
        const box=element.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2;
        const hit=document.elementFromPoint(x,y);
        if(box.width>0&&box.height>0&&hit&&(element===hit||element.contains(hit)))return {x,y};
        blocked_ports[role]=hit?{tag:hit.tagName.toLowerCase().slice(0,24),tid:hit.getAttribute('data-tid')?.slice(0,96)??null,
          class:hit.getAttribute('class')?.slice(0,96)??null}:null;
        return null;
      };
      return {source:point('source',source),target:point('target',target),blocked_ports};
    }
    const handler=graph.connectionHandler;
    const ownership={graph_mouse_down:!!graph.isMouseDown,connection_first:!!handler.first,source_cell:handler.previous?.cell===source.port.FCell,
      delegation_mouse_down:diagram.FHandlers?.FConnectionHandler?.FDelegationHandler?.FMouseDown===true};
    const failed=Object.keys(ownership).filter(key=>!ownership[key]);
    if(failed.length){
      const flag=value=>typeof value==='boolean'||value===null?value:typeof value;
      const observed={...ownership,graph_mouse_down_value:flag(graph.isMouseDown),
        delegation_mouse_down_value:flag(diagram.FHandlers?.FConnectionHandler?.FDelegationHandler?.FMouseDown)};
      throw Error('Link validation drag owner changed: '+failed.join(',')+'; observed='+JSON.stringify(observed));
    }
    const value=diagram.FValidatedConnectionsCache?.FCache?.[source.port.FCell.id]?.[target.port.FCell.id];
    if(value!==undefined&&value!==null&&typeof value!=='boolean')throw Error('Unknown link validation state');
    const box=target.element.getBoundingClientRect();
    if(!(box.width>0&&box.height>0))throw Error('Link validation target is hidden');
    const cellId=cell=>typeof cell?.id==='string'&&/^[0-9a-f_-]{1,128}$/i.test(cell.id)?cell.id:null;
    return {state:value===true?'ready':value===false?'rejected':'pending',
      point:{x:box.x+box.width/2,y:box.y+box.height/2},
      marker_cell:{id:cellId(handler.marker?.validState?.cell),target:handler.marker?.validState?.cell===target.port.FCell},
      native_target:!!handler.marker?.validState?.cell,
      target_cell_id:cellId(target.port.FCell),
      target_ready:handler.error==null&&handler.marker?.validState?.cell===target.port.FCell};
  },{context,parameters,endpointsOnly});
}

function browserCapability(page, task, readNodeTargetGraph, rebindTargetEpochs, readLinkValidation, normalizeVariablesToTableLinkGraph, readSavedState, readSaveGraph, sameNodeTargetGraph, watchSaveVersion) {
  const started = Date.now();
  const deadline = task.deadline_at ?? started + task.action.timeout_ms;
  const trace = [];
  let phase = 'preconditions';
  let effectPossible = false;
  let mouseHeld = false;
  let transientEditor = null;
  let transientDialog = false;
  let restoreViewport = null;
  let workflow = task.checkpoint?.workflow_ref ?? null;
  let loginomBuild = null;
  let saveGraph, saveVersion, versionArmed;
  const versionKey = task.receipt_namespace && task.receipt_namespace+'/'+task.operation_id;
  const observeSaveVersion = async (command, path) => {
    if (!versionKey || !task.storage_binding || !watchSaveVersion) return null;
    return page.evaluate(watchSaveVersion, {command,key:versionKey,path,deadline,
      operationId:task.operation_id,binding:task.storage_binding}).catch(() => null);
  };
  const armSaveVersion = async path => {
    if (!saveGraph?.workflowPath?.length || !saveGraph.modules?.length) return;
    const armed = await observeSaveVersion('arm',path);
    if (armed?.blocked) throw Error('Previous saved package stream release is unconfirmed');
    versionArmed = armed?.armed === true;
  };
  const takeSaveVersion = async () => {
    if (versionArmed) saveVersion = await observeSaveVersion('take');
    versionArmed = false;
    if (saveVersion?.pendingRelease) throw Error('Saved package stream release is unconfirmed');
  };
  let saveStage = 'preflight';
  const savingPackage = ['packageSaveAs', 'packageSaveCheckpoint'].includes(task.handler);
  const saveMutation = savingPackage && (!task.mode || task.mode === 'apply');
  let graphBinding=task.checkpoint?.graph_binding??null;
  const record = (event, detail = {}) => trace.push({ at_ms: Date.now() - started, event, ...detail });
  const remaining = () => Math.max(0, deadline - Date.now());
  const wait = ms => page.waitForTimeout(Math.min(ms, remaining()));
  const result = (status, output = {}, error = null) => ({ status, action_key: task.action.action_key,
    action_revision: task.action.revision, operation_id: task.operation_id, phase, effect_possible: effectPossible, output, error, trace });
  const safeMessage = error => String(error?.message ?? error ?? 'unknown failure').slice(0, 1000);
  const ensureDeadline = () => { if(task.node_target_cancellation_id && page[Symbol.for('loginom-dock.node-target-cancel')]?.has(task.node_target_cancellation_id))throw new Error('Node target cancelled');if (Date.now() >= deadline) throw new Error('Action deadline exceeded'); };
  const interact = async (operation, effect = false) => {
    ensureDeadline();
    if(task.node_target_context&&!effectPossible&&readNodeTargetGraph){
      // Hover controls may repaint after a delay, including between the move
      // and mouse.down. Rebind only after a complete unchanged graph proof;
      // the immediate DOM guard below still rejects a race after this read.
      const context=task.node_target_context;
      const rebound=rebindTargetEpochs(context,await readNodeTargetGraph(page,context.graph_probe),sameNodeTargetGraph);
      if(JSON.stringify(rebound)!==JSON.stringify(context.nodes))record('node_target_link_dom_rebound',{before:context.nodes,after:rebound,full_graph_unchanged:true});
      context.nodes=rebound;
    }
    if(task.node_target_context)await page.evaluate(({context,beforeEffect})=>{
      const p=globalThis.__loginomDockPreparationV1,r=context.request;
      const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
      const tab=exact(r.workflow_ref.tab_tid),root=exact(r.workflow_ref.prefix+';ModelForm;cmpDiagram');
      const receipt=p&&[...p.receipts.values()].find(v=>v.workflowId===r.workflow_ref.workflow_id&&v.phase==='verified');
      if(p?.document!==document||p.id!==r.document_id||!receipt||tab.length!==1||tab[0]!==receipt.tab||!tab[0].classList.contains('x-tab-active')||root.length!==1||p.nodeTargetDomEpochs?.objects.get(root[0])!==context.dom_epoch)throw new Error('Node target link context changed');
      const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
      for(const expected of context.nodes){const matches=d.FNodes.FCollection.filter(n=>n.FGuid===expected.id);if(matches.length!==1)throw new Error('Node target link identity changed');const e=d.FmxGraph.view.getState(matches[0].FCell)?.shape?.node;
        if(e?.getAttribute('data-tid')!==r.workflow_ref.prefix+';Graph;'+expected.tid||(beforeEffect&&p.nodeTargetDomEpochs.objects.get(e)!==expected.dom_epoch))throw new Error('Node target link DOM binding changed');}
    },{context:task.node_target_context,beforeEffect:!effectPossible});
    if (effect) { effectPossible = true; phase = 'applying'; }
    return operation(Math.max(1, remaining()));
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const sorted = values => [...values].sort();

  const cssString = value => JSON.stringify(value).replaceAll('\u2028', '\\2028 ').replaceAll('\u2029', '\\2029 ');
  const tid = (modifier, value, suffix = '') => page.locator(`[data-tid${modifier}=${cssString(value)}]${suffix}`);
  const visible = async locator => {
    const count = await locator.count();
    const matches = [];
    for (let index = 0; index < count; index++) if (await locator.nth(index).isVisible()) matches.push(locator.nth(index));
    return matches;
  };
  const encode = (value, encoder, graphNames) => {
    if (encoder === 'integer') {
      if (!Number.isInteger(value) || value < 0 || value > 999) throw new Error('Unsafe selector integer');
      return String(value);
    }
    if (typeof value !== 'string' || !value || value.length > 200 || /[<>"'\\\r\n]/.test(value)) {
      throw new Error('Unsafe Loginom selector parameter');
    }
    const encoded = value.replace(/\s/g, '_').replace(/,/g, '');
    // Automatic node titles contain semicolons. Admit their full literal TID
    // only from the current owned graph; callers cannot append a port/path.
    // Automatic captions can also contain '|' (D12: «Замена (перем.): limit|Единственный»);
    // link TIDs are split against observed captions, so admit it the same way.
    if (/[;|]/.test(value) && !graphNames?.includes(encoded)) throw new Error('Unsafe Loginom selector parameter');
    return encoded;
  };
  const activePrefix = async () => {
    const tabs = await visible(tid('^', 'MF;cntMain;cntWorkspace;Workspace;t.br;tb', '.x-tab-active'));
    if (tabs.length !== 1) throw new Error('Exactly one selected Loginom workspace tab is required');
    const tabTid = await tabs[0].getAttribute('data-tid');
    const match = /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-(\d+))?$/.exec(tabTid ?? '');
    if (!match) throw new Error('Selected Loginom workspace tab has an unknown identity');
    const prefix = match[1] ? `MF;TF-${match[1]}` : 'MF;TF';
    if (workflow && (workflow.tab_tid !== tabTid || workflow.prefix !== prefix)) {
      throw new Error('Active workflow changed since the operation was prepared');
    }
    return prefix;
  };
  const interpolate = (definition, bindings, graph) => definition.value.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, name) => {
    if (!(name in bindings)) throw new Error(`Missing selector binding ${name}`);
    return encode(bindings[name], definition.parameters[name], name === 'node_label' ? graph?.nodes.map(node => node.label) : undefined);
  });
  const inspectCapabilityGraph = (target, scanOptions) => {
    // A '|' in a node caption is data (D12: «Замена (перем.): limit|Единственный»).
    // A link TID splits only where both ends are a known node caption and its own
    // port, and exactly one such split exists. '|'-free TIDs keep the plain form.
    const linkEnds=(body,known)=>{const parts=body.split('|');
      if(parts.length===4)return /^[^|]+\|Output_[^;|]+\|[^|]+\|Input_[^;|]+$/.test(body)?parts:null;
      const found=[];
      for(let i=body.indexOf('|Output_');i>0;i=body.indexOf('|Output_',i+1))for(let j=body.indexOf('|Input_',i+1);j>0;j=body.indexOf('|Input_',j+1)){
        const out=/^(Output_[^;|]+)\|(.+)$/.exec(body.slice(i+1,j)),input=body.slice(j+1);
        if(out&&/^Input_[^;|]+$/.test(input)&&known(body.slice(0,i),out[1])&&known(out[2],input))found.push([body.slice(0,i),out[1],out[2],input]);}
      return found.length===1?found[0]:null;};
    const scan = (element,{ownerPrefix,saveSnapshot,redraw})=>{
      const started=Date.now();let work=0;
      const charge=()=>{if(++work>250000 || Date.now()-started>500)throw new Error('Graph scan budget exceeded');};
      const visible=e=>{
        for(let p=e;p;p=p.parentElement){charge();const style=getComputedStyle(p);if(style.display==='none' || style.visibility==='hidden' || style.visibility==='collapse')return false;}
        const b=e.getBoundingClientRect();return b.width>=0 && b.height>=0 && (b.width>0 || b.height>0);
      };
      for(let p=element.parentElement;p;p=p.parentElement){charge();const owner=/^(MF;TF(?:-\d+)?)(?:;|$)/.exec(p.getAttribute?.('data-tid')??'')?.[1];if(owner && owner!==ownerPrefix)throw new Error('Graph container belongs to another workflow');}
      const all=[],walker=element.ownerDocument.createTreeWalker(element,1);let next;
      while((next=walker.nextNode())){charge();if(all.length>=6000)throw new Error('Graph scan element budget exceeded');all.push(next);}
      const graph=all.filter(e=>{charge();return /^MF;TF(?:-\d+)?;Graph;/.test(e.getAttribute('data-tid')??'') && visible(e);});
      const prefixes=[...new Set(graph.map(e=>/^(MF;TF(?:-\d+)?;Graph;)/.exec(e.getAttribute('data-tid'))[1]))];
      if(prefixes.length>1)throw new Error('Multiple native graph namespaces in the active container');
      const native=prefixes[0]??null,tids=graph.map(e=>e.getAttribute('data-tid')),tidSet=new Set(tids);
      const linkedVariables=tids.some(t=>t.startsWith(native+'Переменные_сценария|Output_Var-'));
      const diagram=saveSnapshot&&globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FDiagram;
      // The nodes of a submodel are linked to its two border nodes, which Loginom draws without captions.
      const borders=diagram?.FIsSubmodel===true&&diagram.FmxGraph?.container===element
        ?[diagram.GenericInputNode,diagram.GenericOutputNode].map(node=>node&&diagram.FmxGraph.view?.getState?.(node.FCell)?.shape?.node?.getAttribute('data-tid'))
          .filter(t=>t?.startsWith(native)&&tids.includes(t)):[];
      const labels=[...new Set([
        ...tids.filter(t=>t.endsWith(';Label;Label')).map(t=>t.slice(native.length).replace(/;Label;Label$/,''))
          .filter(t=>t && t!=='Переменные_сценария'),
        ...(linkedVariables && tids.includes(native+'Переменные_сценария')?['Переменные_сценария']:[]),
        ...borders.map(t=>t.slice(native.length))
      ])].sort();
      const portsByLabel=new Map(labels.map(label=>[label,[]])),links=[];
      const actionable=tids.filter(t=>{
        charge();
        const body=t.slice(native.length);
        if(portsByLabel.has(body)||portsByLabel.has(body.replace(/(?:;Label;Label|;Setting)$/,'')))return true;
        if(linkEnds(body,(label,port)=>portsByLabel.has(label)&&tidSet.has(native+label+';'+port))){
          links.push(t);
          return true;
        }
        // Captions can contain semicolons. The final separator delimits the port.
        if(!/;(?:Input|Output)_[^;]+$/.test(body))return false;
        const ports=portsByLabel.get(body.slice(0,body.lastIndexOf(';')));
        if(!ports)return false;
        ports.push(t);
        return true;
      });
      const seen=new Set(),duplicates=[];for(const t of actionable){if(seen.has(t)&&!duplicates.includes(t))duplicates.push(t);seen.add(t);}
      // Name the first duplicates with owner chain, geometry and style so a
      // live refusal is diagnosable from the journal alone. Still a refusal.
      if(duplicates.length){
        const describe=e=>{const b=e.getBoundingClientRect(),s=getComputedStyle(e),chain=[];
          for(let p=e.parentElement;p && p!==element && chain.length<3;p=p.parentElement){charge();const t=p.getAttribute?.('data-tid');if(t)chain.push(t.startsWith(native)?'~'+t.slice(native.length):t);}
          return `${String(e.tagName??'?').toLowerCase()}@${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)}x${Math.round(b.height)} ${s.display}/${s.visibility}/${s.opacity??''} <${chain.join('<')}`;};
        throw new Error(('Duplicate actionable graph identifiers: '+duplicates.slice(0,3).map(t=>{const items=graph.filter(e=>e.getAttribute('data-tid')===t);
          return t+' x'+items.length+' {'+items.slice(0,2).map(describe).join('; ')+'}';}).join(' | ')).slice(0,1600));
      }
      const nodeKeys=[];
      if(diagram?.FmxGraph?.container===element&&Array.isArray(diagram.FNodes?.FCollection)){
        // Open can add or remove suffixes of rendered node TIDs. Keep the
        // cached label and GUID of each node we can bind to this graph's DOM.
        for(const node of diagram.FNodes.FCollection){
          charge();
          const label=node.FLabel;
          if(typeof label?.FRawValue!=='string'||label.parent!==node||!node.FCell||label.FCell?.parent!==node.FCell
            ||typeof node.FGuid!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(node.FGuid))continue;
          const dom=diagram.FmxGraph.view?.getState?.(node.FCell)?.shape?.node,tid=dom?.getAttribute('data-tid');
          const key='@'+node.FGuid+':'+encodeURIComponent(label.FRawValue);
          if(graph.includes(dom)&&tid?.startsWith(native)&&labels.includes(tid.slice(native.length)))
            nodeKeys.push([tid.slice(native.length),key]);
          else if(redraw)redraw.nodeKeys.push([label.FRawValue.replace(/\s/g,'_').replace(/,/g,''),key]);
        }
      }
      return {native_prefix:native,node_keys:nodeKeys,nodes:labels.map(label=>({label,ports:portsByLabel.get(label).sort()})),links:links.sort()};
    };
    const snapshot = (captured,endpointDiagnostics) => {
      const sorted = values => [...values].sort();
      const nodeKeys=new Map(captured.node_keys);
      if(nodeKeys.size!==captured.node_keys.length)throw Error('Saved graph native node binding is ambiguous');
      const key=node=>nodeKeys.get(node)??node;
      const nodes=captured.nodes.map(node=>node.label);
      if(new Set(nodes.map(key)).size!==nodes.length)throw Error('Saved graph node keys are ambiguous');
      const mappings = new Map();
      const canonicalPorts = new Map();
      for (const {label:node,ports} of captured.nodes) {
        const rawPorts = ports.map(value => value.slice(value.lastIndexOf(';')+1));
        const groups = new Map(), mapping = new Map();
        for (const port of rawPorts) {
          const match = /^(.*)-(\d+)$/.exec(port);
          if (!match) { mapping.set(port, port); continue; }
          const kind = match[1], list = groups.get(kind) ?? [];
          list.push({ raw: port, index: Number(match[2]) }); groups.set(kind, list);
        }
        for (const [kind, group] of groups) {
          group.sort((left, right) => left.index - right.index);
          group.forEach((port, ordinal) => mapping.set(port.raw, `${kind}[${ordinal}]`));
        }
        mappings.set(node, mapping);
        canonicalPorts.set(key(node),{ node_label: key(node), tids: sorted([...mapping.values()].map(port => `${key(node)};${port}`)) });
      }
      // Loginom recreates live port indices on reopen (observed 0,1,3 -> 0,1,2).
      // Preserve type/direction/count and ordinal, and remap each link endpoint
      // through the same bijection. A different ordinal still changes the graph.
      const canonicalLinks = captured.links.map(value => {
        const body=value.slice(captured.native_prefix.length);
        const [source, output, target, input] = linkEnds(body,(label,port)=>!!mappings.get(label)?.has(port))??body.split('|');
        const sourcePorts=mappings.get(source),targetPorts=mappings.get(target);
        const sourcePort=sourcePorts?.get(output),targetPort=targetPorts?.get(input);
        if (!sourcePort || !targetPort) {
          if(!endpointDiagnostics)throw Error('Graph link endpoint is absent from its node port snapshot');
          endpointDiagnostics.missingEndpoints=true;
        }
        const from=key(source),to=key(target);
        const outputKey=sourcePort??output,inputKey=targetPort??input;
        // Only redraw detection may use a link's names for nodes absent from the snapshot.
        endpointDiagnostics?.comparisonLinks?.push([from,outputKey,to,inputKey]);
        return [sourcePorts?from:'',outputKey,targetPorts?to:'',inputKey];
      });
      const ordered=sorted(nodes.map(key));
      const byJson=(a,b)=>{const x=JSON.stringify(a),y=JSON.stringify(b);return x<y?-1:x>y?1:0;};
      return {graph:{nodes:ordered,ports:ordered.map(node=>canonicalPorts.get(node)),links:[...canonicalLinks].sort(byJson)},
        bound_node_keys:sorted(nodeKeys.values())};
    };
    if(scanOptions){
      const data=scan(target,scanOptions);
      if(!scanOptions.saveSnapshot)return data;
      const endpoints=scanOptions.allowIncompleteSnapshot?{missingEndpoints:false}:null;
      const {graph,bound_node_keys}=snapshot(data,endpoints);
      return {...data,snapshot:graph,bound_node_keys,incomplete_link_endpoints:endpoints?.missingEndpoints===true};
    }
    const snapshotMismatch=(element,ownerPrefix,expectedGraph,nativePrefix,{allowPartialRedraw,allowIncompleteSnapshot})=>{
      const redraw=allowPartialRedraw?{nodeKeys:[],comparisonLinks:[],missingEndpoints:false}:null;
      const endpoints=redraw??(allowIncompleteSnapshot?{missingEndpoints:false}:null);
      const current=scan(element,{ownerPrefix,saveSnapshot:true,redraw});
      const {graph:actualGraph,bound_node_keys}=snapshot(current,endpoints);
      if(!endpoints?.missingEndpoints&&(nativePrefix===null||current.native_prefix===nativePrefix)
        &&JSON.stringify(actualGraph)===JSON.stringify(expectedGraph))return null;
      return {graph_mismatch:{expected_graph:expectedGraph,actual_graph:actualGraph,
        expected_native_prefix:nativePrefix,actual_native_prefix:current.native_prefix,
        ...(endpoints?.missingEndpoints?{incomplete_link_endpoints:true}:{})},bound_node_keys,redraw};
    };
    if(target.reopen){
      const {current,path,binding,mode,operationId,graph:expectedGraph,nativePrefix,deferNavigationChange,restNormalization,allowPartialRedraw}=target.reopen;
      let {previous,nativeNodes}=target.reopen;
      const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
      if(!binding)return [];
      const pending=prep?.savedPackageReopen;
      if(mode==='recover'){
        if(!pending)return [];
        if(JSON.stringify(binding)!==JSON.stringify(pending.binding)||path!==pending.path
          ||current.tab_tid!==pending.current.tab_tid||current.prefix!==pending.current.prefix)
          throw Error('Saved reopen binding changed');
        previous=pending.previous;nativeNodes=pending.nativeNodes;
      }
      if(location.origin!==binding.origin||prep?.document!==document||prep.id!==binding.document_id
        ||app?.Application.FInstance.FMainForm.FMapTree.FServerConnection.UserName!==binding.loginom_account)throw Error('Saved workflow document/account changed');
      const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
      const tabs=exact(current.tab_tid),card=app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab();
      const diagram=card.Controller.FController.FDiagram,graph=exact(current.prefix+';ModelForm;cmpDiagram');
      const observed=diagram.FNodes.FCollection.map(n=>[n.FGuid,n.FIconCls]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
      if(tabs.length!==1||!tabs[0].classList.contains('x-tab-active')||graph.length!==1||diagram.FmxGraph.container!==graph[0]
        ||JSON.stringify(observed)!==JSON.stringify(nativeNodes))throw Error('Saved workflow native graph changed');
      let node=card.Controller.Node.data.node,workflowNode,packageNode;const seen=new Set();
      while(node&&!seen.has(node)&&seen.size<32){seen.add(node);
        if(!workflowNode&&node instanceof app.WorkFlowTreeNode)workflowNode=node;
        if(node instanceof app.PackageTreeNode){packageNode=node;break;}node=node.ParentNode;}
      if(!workflowNode||!packageNode||'/'+packageNode.PackageFileName.replaceAll('\\','/').replace(/^\/+/, '')!==path)throw Error('Saved workflow package changed');
      const elements=[...document.querySelectorAll('[data-tid^='+JSON.stringify(current.prefix+';cnrNaviMode;b.s_')+']')];
      const ends=elements.filter(e=>{const c=globalThis.Ext?.getCmp(e.id);return c?.el?.dom===e&&c?._node?.data?.node===workflowNode;});
      if(ends.length!==1)throw Error('Saved workflow breadcrumb unavailable');
      const crumbs=elements.slice(0,elements.indexOf(ends[0])+1).map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
      if(crumbs.length<3)throw Error('Saved workflow continuation unavailable');
      const connection=app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
      if(mode==='remember'&&(!connection.Session||connection.Connected!==true))throw Error('Saved reopen session unavailable');
      if((mode==='recover'||restNormalization)&&(pending?.packageNode!==packageNode||pending.workflowNode!==workflowNode
        ||pending.tab!==tabs[0]||pending.connection!==connection||pending.serverSession!==connection.Session
        ||restNormalization&&connection.Connected!==true
        ||pending.records.some(p=>![...prep.receipts.values()].includes(p.record)||p.record.tab!==p.tab
          ||p.record.packageNode!==p.packageNode||p.record.request!==p.request
          ||p.record.nodeTargetWorkflowNode!==p.workflowNode)))throw Error('Saved reopen native owner changed');
      const recordsBefore=[];
      for(const prior of previous){
        const old=exact(prior.workflow_ref.tab_tid);
        if(prior.document_id!==prep.id||old.length&&(mode!=='reconcile'||old.length!==1||old[0]!==tabs[0]))throw Error('Saved workflow close was not confirmed');
        const records=[...prep.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===prior.workflow_ref.workflow_id);
        if(!records.length||records.some(r=>JSON.parse(r.request).session!==binding.session_id))throw Error('Original saved workflow receipt unavailable');
        if(mode==='recover'&&records.some(r=>!pending.records.some(p=>p.record===r)))throw Error('Saved reopen receipt inventory changed');
        for(const record of records)recordsBefore.push({record,tab:record.tab,packageNode:record.packageNode,request:record.request,workflowNode:record.nodeTargetWorkflowNode});
      }
      if(mode==='remember'){
        // Evidence only: an ambiguous Save cannot transfer the issued ownership.
        prep.savedPackageReopen={previous,current,path,nativeNodes,binding,packageNode,workflowNode,tab:tabs[0],
          connection,serverSession:connection.Session,records:recordsBefore};
        return [];
      }
      try {
        const mismatch=snapshotMismatch(graph[0],current.prefix,expectedGraph,nativePrefix,{allowPartialRedraw});
        if(mismatch)return mismatch;
      } catch(error) {
        if(mode==='recover')return null;
        throw error;
      }
      const rebound=previous.map(prior=>({document_id:prep.id,previous_workflow_ref:prior.workflow_ref,
        workflow_ref:{...current,workflow_id:prior.workflow_ref.workflow_id,navigation_path:crumbs}}));
      // Publish the binding only after the refreshed navigation passes its graph check.
      if(deferNavigationChange&&previous.some(prior=>JSON.stringify(prior.workflow_ref.navigation_path)!==JSON.stringify(crumbs)))
        return rebound;
      for(const {record:r} of recordsBefore){
        const replaced=r.tab!==tabs[0]||r.packageNode!==packageNode||r.nodeTargetWorkflowNode!==workflowNode;
        r.tab=tabs[0];r.packageNode=packageNode;r.nodeTargetWorkflowNode=workflowNode;r.crumbs=crumbs;
        if(replaced){delete r.nodeTargetPortIdentities;delete r.navigationParentWorkflow;delete r.navigationParentReceipt;}
      }
      delete prep.savedPackageReopen;
      prep.savedWorkspaceBinding={operationId,path,packageNode,workflowNode,tab:tabs[0],nativeNodes,connection,
        serverSession:connection.Session,account:connection.UserName};
      return rebound;
    }
    const {binding,publication}=target,previous=publication?.previous;
    const preparation=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
    if(!preparation || preparation.document!==document){
      if(previous?.length)throw Error('Saved continuation identities changed');
      return [];
    }
    const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    const tabs=exact(binding.tab_tid);
    if(tabs.length!==1 || !tabs[0].classList.contains('x-tab-active'))throw Error('Saved continuation tab changed');
    const card=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
    let node=card?.Controller?.Node?.data?.node,packageNode,workflowNode;
    const seen=new Set();for(let i=0;node&&i<32&&!seen.has(node);i++,node=node.ParentNode){seen.add(node);
      if(!workflowNode&&app.WorkFlowTreeNode&&node instanceof app.WorkFlowTreeNode)workflowNode=node;
      if(app.PackageTreeNode&&node instanceof app.PackageTreeNode){packageNode=node;break;}}
    const graph=exact(binding.prefix+';ModelForm;cmpDiagram');
    if(!(card?.Controller?.FController instanceof app.ModelForm)||graph.length!==1
        ||card.Controller.FController.FDiagram?.FmxGraph?.container!==graph[0])throw Error('Saved continuation graph changed');
    const elements=[...document.querySelectorAll('[data-tid^='+JSON.stringify(binding.prefix+';cnrNaviMode;b.s_')+']')];
    if(elements.length<3||elements.length>32)throw Error('Saved continuation navigation unavailable');
    const workflowCrumbs=elements.filter(element=>{
      const component=globalThis.Ext?.getCmp?.(element.id);
      return component?.el?.dom===element&&component?._node?.data?.node===workflowNode;
    });
    const crumbs=elements.slice(0,elements.indexOf(workflowCrumbs[0])+1).map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
    const result=new Map(),records=[];
    for(const record of preparation.receipts.values()) {
      if(record.phase!=='verified'||record.tab!==tabs[0]||typeof record.workflowId!=='string')continue;
      // An opened package may be copied before any node read populates this
      // cache. Bind it against the original prepared path before Save, so the
      // existing navigation refresh is not skipped for that workflow.
      if(!record.nodeTargetWorkflowNode) {
        if(record.packageNode!==packageNode||!workflowNode||(record.stepWorkflowNode&&record.stepWorkflowNode!==workflowNode)
            ||JSON.stringify(record.crumbs)!==JSON.stringify(crumbs))
          throw Error('Saved continuation initial native identity changed');
        record.nodeTargetWorkflowNode=workflowNode;
      }
      if(record.packageNode!==packageNode||record.nodeTargetWorkflowNode!==workflowNode)throw Error('Saved continuation native identity changed');
      if(workflowCrumbs.length!==1||crumbs.length<3)throw Error('Saved continuation workflow breadcrumb unavailable');
      records.push(record);
      result.set(record.workflowId,{document_id:preparation.id,workflow_ref:{...binding,workflow_id:record.workflowId,navigation_path:crumbs}});
      if(result.size>32)throw Error('Saved continuation bound exceeded');
    }
    const continuations=[...result.values()];
    if(!publication)return continuations;
    const identity=({document_id,workflow_ref:{workflow_id,tab_tid,prefix}})=>({document_id,workflow_id,tab_tid,prefix});
    if(JSON.stringify(previous.map(identity))!==JSON.stringify(continuations.map(identity)))throw Error('Saved continuation identities changed');
    const path=packageNode?.PackageFileName;
    if(typeof path!=='string'||!path.trim()||('/'+path.replaceAll('\\','/')).replace(/\/+/g,'/')!==publication.path)
      throw Error('Saved destination changed while refreshing navigation');
    const mismatch=snapshotMismatch(graph[0],binding.prefix,publication.graph,publication.nativePrefix,{allowIncompleteSnapshot:true});
    if(mismatch)return mismatch;
    for(const record of records)record.crumbs=crumbs;
    return continuations.map((value,index)=>({...value,previous_workflow_ref:previous[index].workflow_ref}));
  };
  const captureOwnedGraph = async (prefix, {saveSnapshot=false,allowIncompleteSnapshot=false} = {}) => {
    if(await activePrefix()!==prefix)throw new Error('Graph workflow changed');
    const containerTid=prefix+';ModelForm;cmpDiagram',container=tid('',containerTid);
    if(await container.count()!==1 || !(await container.isVisible()))throw new Error('Unique visible owned graph container is required');
    const box=await container.boundingBox(),viewport=page.viewportSize();
    if(!box || box.x+box.width<=0 || box.y+box.height<=0 || viewport && (box.x>=viewport.width || box.y>=viewport.height))throw new Error('Graph container is outside the visible viewport');
    const data=await container.evaluate(inspectCapabilityGraph,{ownerPrefix:prefix,saveSnapshot,allowIncompleteSnapshot});
    const binding={container_tid:containerTid,native_prefix:data.native_prefix};
    return {container,binding,nodes:data.nodes,links:data.links,snapshot:data.snapshot,bound_node_keys:data.bound_node_keys,
      incomplete_link_endpoints:data.incomplete_link_endpoints};
  };
  const matchesGraphBinding = binding => !graphBinding || (graphBinding.container_tid===binding.container_tid
    && (graphBinding.native_prefix===null || graphBinding.native_prefix===binding.native_prefix));
  const ownedGraph = async (prefix, saveSnapshot = false) => {
    const graph=await captureOwnedGraph(prefix,{saveSnapshot});
    if(!matchesGraphBinding(graph.binding))throw Error('Native graph binding changed after preflight');
    graphBinding=graph.binding;
    return graph;
  };
  const graphPrefixFor=async prefix=>{const native=(await ownedGraph(prefix)).binding.native_prefix;if(!native)throw new Error('No observed native graph namespace');return native;};
  const resolve = async (symbol, bindings = {}, options = {}) => {
    ensureDeadline();
    const definition = task.selectors[symbol];
    if (!definition || !task.action.selector_symbols.includes(symbol)) throw new Error(`Selector ${symbol} is not allowed by the action`);
    const graph = ['activeTab', 'activeWorkflow'].includes(definition.scope) && definition.value.startsWith('Graph;')
      ? options.graphCapture ?? await ownedGraph(await activePrefix()) : null;
    let value = interpolate(definition, bindings, graph);
    let match = definition.match,ownedContainer=null;
    if (['activeTab', 'activeWorkflow'].includes(definition.scope)) {
      const prefix = await activePrefix();
      if(value.startsWith('Graph;')) {
        if(!graph.binding.native_prefix)throw new Error('Graph selector has no observed namespace');
        value=graph.binding.native_prefix+value.slice('Graph;'.length);ownedContainer=graph.container;
      } else value = `${prefix};${value}`;
      match = 'exact';
    }
    const operator = { exact: '', prefix: '^', suffix: '$' }[match];
    const classSuffix = definition.required_class ? `.${definition.required_class}` : '';
    const all = ownedContainer?ownedContainer.locator(`[data-tid${operator}=${cssString(value)}]${classSuffix}`):tid(operator, value, classSuffix);
    let matches = [...Array(await all.count()).keys()].map(index => all.nth(index));
    if (definition.visibility !== 'any') {
      const visibility = await Promise.all(matches.map(locator => locator.isVisible()));
      matches = matches.filter((_, index) => visibility[index] === (definition.visibility === 'visible'));
    }
    const expected = options.cardinality ?? definition.cardinality;
    if ((expected === 'one' && matches.length !== 1) || (expected === 'zeroOrOne' && matches.length > 1)) {
      throw new Error(`Selector ${symbol} cardinality ${matches.length}, expected ${expected}`);
    }
    if (expected === 'many') return matches;
    if (matches.length === 0) return null;
    const locator = matches[0];
    if (definition.state.includes('enabled') && !(await locator.isEnabled())) throw new Error(`Selector ${symbol} is disabled`);
    if (options.stable !== false) {
      const first = await locator.boundingBox();
      if (!first) throw new Error(`Selector ${symbol} has no interaction geometry`);
      await wait(50);
      const second = await locator.boundingBox();
      if (!second || ['x', 'y', 'width', 'height'].some(key => Math.abs(first[key] - second[key]) > 0.75)) {
        throw new Error(`Selector ${symbol} geometry is unstable`);
      }
      const point = { x: second.x + second.width / 2, y: second.y + second.height / 2 };
      const viewport = page.viewportSize();
      if (viewport && (point.x < 0 || point.y < 0 || point.x > viewport.width || point.y > viewport.height)) {
        throw new Error(`Selector ${symbol} is outside the viewport`);
      }
    }
    return locator;
  };
  const poll = async (probe, interval = 100) => {
    for (;;) {
      ensureDeadline();
      const value = await probe();
      if (value) return value;
      await wait(interval);
    }
  };
  const waitForNoMask = async (maxWaitMs = 10000) => {
    const waitDeadline = Math.min(deadline, Date.now() + maxWaitMs);
    while (Date.now() < waitDeadline) {
      const masks = await visible(page.locator('.bg-mask-message'));
      if (!masks.length) return;
      await wait(100);
    }
    throw new Error('Loginom is masked by an in-progress operation');
  };
  const ensureReady = async () => {
    await resolve('loginom.ready_avatar', {}, { stable: false });
    loginomBuild = await page.evaluate(() => globalThis.bg?.app?.Version ?? null);
    if (task.expected_build && loginomBuild !== task.expected_build) throw new Error('Loginom build differs from the verified executor target');
    const prefix = await activePrefix();
    await waitForNoMask();
    const tab = await resolve('workspace.active_tab', {}, { stable: false });
    workflow ??= { tab_tid: await tab.getAttribute('data-tid'), prefix };
    record('preconditions_verified', { active_tab: prefix });
    return prefix;
  };
  const graphNodes=async prefix=>(await ownedGraph(prefix)).nodes.map(node=>node.label);
  const ports=async(prefix,nodeLabel)=>(await ownedGraph(prefix)).nodes.find(node=>node.label===nodeLabel)?.ports??[];
  const graphLinks=async prefix=>(await ownedGraph(prefix)).links;
  const rawGraph=async prefix=>{const graph=await ownedGraph(prefix);return {nodes:graph.nodes,links:graph.links};};
  const graphSnapshot = async prefix => (await ownedGraph(prefix,true)).snapshot;
  const nodeRef = nodeLabel => ({ kind: 'node', node_label: nodeLabel, workflow_ref: { ...workflow } });
  const checkNodeRef = node => {
    if (!node.workflow_ref || node.workflow_ref.tab_tid !== workflow.tab_tid || node.workflow_ref.prefix !== workflow.prefix) throw new Error('Node reference belongs to a different workflow');
  };
  const nodeDropGeometry = async () => {
    const workareaBox = await (await resolve('workflow.workarea')).boundingBox();
    if (!workareaBox) throw new Error('Workflow has no interaction geometry');
    const point = { x: workareaBox.x + task.parameters.target_position.x, y: workareaBox.y + task.parameters.target_position.y };
    const graph = await resolve('workflow.graph', {}, { stable: false });
    return graph.evaluate((element, point) => {
      // Pinned, read-only local probe. ModelForm.js:2483-2500 subtracts cntDiagram,
      // Graph.js:808-813 adds scroll and divides by scale; mouseup snaps to grid.
      // SVG rect x/y are painted in view coordinates, not pnlWorkarea coordinates.
      const app = globalThis.bg?.app;
      const card = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
      const model = card?.Controller?.FController;
      if (!app?.ModelForm || !(model instanceof app.ModelForm) || !model.View?.getEl()?.dom?.contains(element)) {
        throw new Error('Pinned ModelForm geometry probe does not match the active DOM');
      }
      const diagram = model.FDiagram, mxGraph = diagram?.FmxGraph, view = mxGraph?.view;
      if (mxGraph?.container !== element || mxGraph.gridSize !== 8 || !(diagram.FInitialScale > 0) || !(view?.scale > 0)) {
        throw new Error('Pinned graph geometry profile is unavailable');
      }
      const box = model.Items.cntDiagram.getBox();
      const scale = view.scale / diagram.FInitialScale;
      const logical = { x: Math.round((point.x - box.x + element.scrollLeft) / scale),
        y: Math.round((point.y - box.y + element.scrollTop) / scale) };
      const snapped = { x: Math.round(logical.x / 8) * 8, y: Math.round(logical.y / 8) * 8 };
      if (snapped.x < 0 || snapped.y < 0) throw new Error('Requested drop lies outside the diagram');
      return { point, snapped,
        svg: { x: (snapped.x + view.translate.x) * view.scale, y: (snapped.y + view.translate.y) * view.scale },
        scale, view_scale: view.scale, origin: { x: box.x, y: box.y }, scroll: { x: element.scrollLeft, y: element.scrollTop } };
    }, point);
  };
  const verifyNodePosition = async (nodeLabel, expected) => {
    if (!expected?.svg) throw new Error('Node position has no pre-mutation geometry checkpoint');
    const created = await resolve('workflow.node', { node_label: nodeLabel });
    const rectangle = created.locator('rect').first();
    const x = await rectangle.getAttribute('x'), y = await rectangle.getAttribute('y');
    const actual = { x: Number(x), y: Number(y) };
    if (x === null || y === null || !Number.isFinite(actual.x) || !Number.isFinite(actual.y)) {
      throw new Error('Created node has no verified SVG rectangle coordinates');
    }
    // mxGraph rounds SVG drawing coordinates to pixels. No extra grid-cell
    // tolerance is accepted: the grid calculation was performed before mutation.
    if (Math.abs(actual.x - expected.svg.x) > 0.75 || Math.abs(actual.y - expected.svg.y) > 0.75) {
      throw new Error(`Created node position differs from the expected SVG grid position (${actual.x}, ${actual.y}; expected ${expected.svg.x}, ${expected.svg.y})`);
    }
    return { actual_svg: actual, expected_svg: expected.svg, logical: expected.snapped };
  };
  const drag = async (source, targetPoint, { sourcePoint, steps = 20, beforeRelease, scroll } = {}) => {
    const box = await source.boundingBox();
    if (!box) throw new Error('Drag source lost its geometry');
    const start = sourcePoint ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await interact(() => page.mouse.move(start.x, start.y));
    // mouse.down itself can be applied before the transport reports an error.
    mouseHeld = true;
    try {
      await interact(() => page.mouse.down(), true);
      if (scroll) {
        // The pair is wider than the canvas at minimum zoom. Start the native
        // connection preview, scroll the held drag by the planned delta, then
        // aim at the target where it now is; the viewport is restored later.
        await interact(() => page.mouse.move(start.x + Math.sign(scroll.delta.x) * 16, start.y + Math.sign(scroll.delta.y) * 16, { steps: 4 }), true);
        await interact(() => scroll.container.evaluate((element, delta) => { element.scrollLeft += delta.x; element.scrollTop += delta.y; }, scroll.delta), true);
        const moved = await (await scroll.target()).boundingBox();
        if (!moved) throw new Error('Drag target lost its geometry after scroll');
        Object.assign(targetPoint, { x: moved.x + moved.width / 2 + scroll.correction.x, y: moved.y + moved.height / 2 + scroll.correction.y });
        record('port_drag_scrolled', { delta: scroll.delta, target_point: { ...targetPoint } });
      }
      await interact(() => page.mouse.move(targetPoint.x, targetPoint.y, { steps }), true);
      if(beforeRelease)await beforeRelease();
    } finally {
      await page.mouse.up();
      mouseHeld = false;
      record('mouse_released');
    }
  };
  const nodeCheckpoint = async () => {
    const prefix = await ensureReady();
    await resolve(`component.${task.parameters.component_key}`);
    const box = await (await resolve('workflow.workarea')).boundingBox();
    const position = task.parameters.target_position;
    if (!box || position.x < 8 || position.y < 8 || position.x > box.width - 8 || position.y > box.height - 8) {
      throw new Error('Target position is outside the workflow');
    }
    const before = await graphNodes(prefix);
    if (task.parameters.expected_label && before.includes(encode(task.parameters.expected_label, 'loginom_tid'))) {
      throw new Error('Expected node label already exists before this operation');
    }
    return { workflow_ref: { ...workflow }, nodes: before, graph: await rawGraph(prefix), geometry: await nodeDropGeometry(),graph_binding:{...graphBinding} };
  };
  const reconcileNode = async before => {
    const prefix = await ensureReady();
    // Loginom hides the label while its inline editor is open. An empty
    // label snapshot then cannot prove that the node was never created.
    const graph = await resolve('workflow.graph', {}, { stable: false });
    if ((await visible(graph.locator('textarea'))).length) {
      return result('AMBIGUOUS', { reason: 'node rename editor is still open' });
    }
    const after = await graphNodes(prefix);
    const added = after.filter(value => !before.nodes.includes(value));
    const removed = before.nodes.filter(value => !after.includes(value));
    if (!added.length && !removed.length) {
      if (before.graph && !same(await rawGraph(prefix), before.graph)) return result('AMBIGUOUS', {
        reason: 'unrelated graph changed', added_labels: [], removed_labels: [] });
      return result('NOT_APPLIED');
    }
    if (added.length !== 1 || removed.length) return result('AMBIGUOUS', { added_labels: added, removed_labels: removed });
    const label = added[0];
    let autoCreatedLinks = [];
    if (before.graph) {
      const current = await rawGraph(prefix);
      const nodePorts=new Map(current.nodes.map(node=>[node.label,node.ports]));
      current.nodes = current.nodes.filter(node => node.label !== label);
      if (!same(current, before.graph)) {
        const addedLinks = current.links.filter(link => !before.graph.links.includes(link));
        // A '|' in a node caption is data (D12: «Замена (перем.): limit|Единственный»).
        // A link TID splits only where both ends are a known node caption and its own
        // port, and exactly one such split exists. '|'-free TIDs keep the plain form.
        const linkEnds=(body,known)=>{const parts=body.split('|');
          if(parts.length===4)return /^[^|]+\|Output_[^;|]+\|[^|]+\|Input_[^;|]+$/.test(body)?parts:null;
          const found=[];
          for(let i=body.indexOf('|Output_');i>0;i=body.indexOf('|Output_',i+1))for(let j=body.indexOf('|Input_',i+1);j>0;j=body.indexOf('|Input_',j+1)){
            const out=/^(Output_[^;|]+)\|(.+)$/.exec(body.slice(i+1,j)),input=body.slice(j+1);
            if(out&&/^Input_[^;|]+$/.test(input)&&known(body.slice(0,i),out[1])&&known(out[2],input))found.push([body.slice(0,i),out[1],out[2],input]);}
          return found.length===1?found[0]:null;};
        const ownedLinks = addedLinks.filter(link => {
          const at=link.indexOf(';Graph;')+7,graphPrefix=link.slice(0,at);
          const parts = linkEnds(link.slice(at),(node,port)=>!!nodePorts.get(node)?.includes(graphPrefix+node+';'+port));
          return !!parts && (parts[0] === label || parts[2] === label);
        });
        const withoutOwnedLinks = { ...current, links: current.links.filter(link => !ownedLinks.includes(link)) };
        if (!same(withoutOwnedLinks, before.graph)) return result('AMBIGUOUS', {
          added_label: label, added_links: addedLinks, repairable_links: [], reason: 'unrelated graph changed' });
        // Loginom can connect nearby nodes on drop. These fully observed incident
        // links are a normal effect of adding a node, not an uncertain operation.
        // The agent must still decide whether they satisfy the scenario goal.
        autoCreatedLinks = ownedLinks;
      }
    }
    if (task.parameters.expected_label && encode(task.parameters.expected_label, 'loginom_tid') !== label) {
      return result('AMBIGUOUS', { added_label: label, auto_created_links: autoCreatedLinks,
        repairable_links: autoCreatedLinks, reason: 'requested rename is not confirmed' });
    }
    const position = await verifyNodePosition(label, before.geometry);
    const reportsAutoLinks = !!task.action.output_schema.properties?.auto_created_links
      && !!task.action.output_schema.properties?.goal_verified;
    if (autoCreatedLinks.length && !reportsAutoLinks) return result('AMBIGUOUS', {
      added_label: label, added_links: autoCreatedLinks, repairable_links: autoCreatedLinks,
      reason: 'This legacy catalog cannot report automatic links; inspect their suitability before completing the node operation' });
    phase = 'verified';
    record('postcondition_verified', { added_count: 1, node_label: label, position, auto_created_links: autoCreatedLinks });
    return result('SUCCEEDED', { node_ref: nodeRef(label), ...(reportsAutoLinks
      ? { auto_created_links: autoCreatedLinks, goal_verified: false } : {}) });
  };
  const runNodeAdd = async () => {
    const before = await nodeCheckpoint();
    if (task.checkpoint && !same(before, task.checkpoint)) throw new Error('Workflow changed after node preflight');
    const prefix = workflow.prefix;
    const component = await resolve(`component.${task.parameters.component_key}`);
    record('node_snapshot_before', { count: before.nodes.length, geometry: before.geometry });
    await drag(component, before.geometry.point);
    record('component_dragged', { component_key: task.parameters.component_key });
    let after;
    try { after = await poll(async () => {
      const snapshot = await graphNodes(prefix);
      return !same(snapshot, before.nodes) ? snapshot : null;
    }); } catch { after = await graphNodes(prefix); }
    const added = after.filter(value => !before.nodes.includes(value));
    const removed = before.nodes.filter(value => !after.includes(value));
    if (!added.length && !removed.length) return reconcileNode(before);
    if (added.length !== 1 || removed.length) return result('AMBIGUOUS', { added_labels: added, removed_labels: removed });
    let label = added[0];
    if (task.parameters.expected_label) {
      const expectedLabel = encode(task.parameters.expected_label, 'loginom_tid');
      if (expectedLabel !== label) {
        const existing = await resolve('workflow.node', { node_label: expectedLabel }, { cardinality: 'zeroOrOne', stable: false });
        if (existing) return result('AMBIGUOUS', { added_label: label, reason: 'expected label already exists' });
        await interact(timeout => resolve('workflow.node_label', { node_label: label }, { stable: false }).then(item => item.dblclick({ timeout })), true);
        const graph = await resolve('workflow.graph', {}, { stable: false });
        const editors = await visible(graph.locator('textarea'));
        if (editors.length !== 1) return result('AMBIGUOUS', { added_label: label, reason: 'rename editor cardinality' });
        transientEditor = editors[0];
        await interact(timeout => transientEditor.click({ timeout }));
        await interact(timeout => transientEditor.press('ControlOrMeta+A', { timeout }));
        await interact(() => page.keyboard.type(task.parameters.expected_label, { delay: 20 }), true);
        await interact(timeout => transientEditor.press('Enter', { timeout }), true);
        await poll(() => resolve('workflow.node', { node_label: expectedLabel }, { cardinality: 'zeroOrOne', stable: false }));
        transientEditor = null;
        label = expectedLabel;
      }
      record('node_renamed', { node_label: label });
    }
    return reconcileNode(before);
  };
  const portSymbol = (direction, port) => `workflow.port.${direction}.${port.kind}`;
  const portBindings = (node, port) => ({ node_label: node.node_label, port_index: port.index ?? 0 });
  const linkCheckpoint = async () => {
    const prefix = await ensureReady();
    const { source_node: sourceNode, target_node: targetNode, source_port: sourcePort, target_port: targetPort } = task.parameters;
    checkNodeRef(sourceNode); checkNodeRef(targetNode);
    const source = await resolve(portSymbol('output', sourcePort), portBindings(sourceNode, sourcePort));
    // A planned drag scroll brings the target into the viewport only mid-drag.
    const target = await resolve(portSymbol('input', targetPort), portBindings(targetNode, targetPort),
      task.node_target_context?.drag_scroll ? { stable: false } : undefined);
    return { workflow_ref: { ...workflow },
      source_tid: await source.getAttribute('data-tid'), target_tid: await target.getAttribute('data-tid'),
      links: await graphLinks(prefix), ports: await ports(prefix, targetNode.node_label), graph: await rawGraph(prefix),graph_binding:{...graphBinding} };
  };
  const reconcileLink = async (before, context = null) => {
    const prefix = await ensureReady();
    const { source_node: sourceNode, target_node: targetNode, target_port: targetPort } = task.parameters;
    checkNodeRef(sourceNode); checkNodeRef(targetNode);
    const bound=task.node_target_context;
    if(effectPossible&&readNodeTargetGraph&&bound?.request?.target?.kind==='new'
      &&['variables.to_table','variables.column_union'].includes(bound.request.target.type)&&task.parameters.source_port.kind==='var'&&targetPort.kind==='var'){
      const baseline=bound.graph_baseline,source=baseline.nodes.filter(n=>n.ref.node_id===bound.nodes[0].id),target=baseline.nodes.filter(n=>n.ref.node_id===bound.nodes[1].id);
      const outputs=source[0]?.variable_outputs?.filter(p=>p.kind==='variables'&&p.native_index===task.parameters.source_port.index);
      const inputs=target[0]?.variable_inputs?.filter(p=>p.kind==='variables'&&p.native_index===targetPort.index);
      if(source.length===1&&target.length===1&&outputs?.length===1&&inputs?.length===1){
        const edge={source:source[0].ref.node_id,output:outputs[0].port,target:target[0].ref.node_id,input:inputs[0].port,kind:'variables'};
        const native=await readNodeTargetGraph(page,{...bound.graph_probe,read_bindings:true});
        if(normalizeVariablesToTableLinkGraph(baseline,native,edge)!==native){
          const bindings=native.native_bindings?.filter(n=>n.node_id===edge.target),original=bound.nodes[1].tid;
          if(bindings?.length!==1)throw Error('VarToData caption binding disappeared');
          const label=bindings[0].label,graphPrefix=await graphPrefixFor(prefix);
          const exact=graphPrefix+sourceNode.node_label+'|Output_Var-'+task.parameters.source_port.index+'|'+label+'|Input_Var-'+targetPort.index;
          const links=await graphLinks(prefix),actualPorts=await ports(prefix,label),oldPrefix=graphPrefix+original+';',newPrefix=graphPrefix+label+';';
          if(!before.ports.every(p=>p.startsWith(oldPrefix))||links.filter(l=>l===exact).length!==1
            ||!(bound.request.target.type==='variables.column_union'
              ?same(sorted(links.filter(l=>l!==exact)),sorted(before.links.map(l=>l.replace('|'+original+'|','|'+label+'|'))))
              :same(links.filter(l=>l!==exact),before.links))
            ||!same(sorted(actualPorts),sorted(before.ports.map(p=>newPrefix+p.slice(oldPrefix.length)))))throw Error('VarToData caption DOM differs from its native graph');
          bound.nodes=bound.nodes.map(n=>{const b=native.native_bindings.filter(b=>b.node_id===n.id),v=native.nodes.filter(v=>v.ref.node_id===n.id);if(b.length!==1||v.length!==1)throw Error('VarToData link endpoint disappeared');return {id:n.id,tid:b[0].label,dom_epoch:v[0].dom_epoch};});
          phase='verified';record('variables_to_table_link_caption_verified',{node_id:edge.target,before:target[0].label,after:native.nodes.find(n=>n.ref.node_id===edge.target).label});
          return result('SUCCEEDED',{link_ref:{kind:'link',tid:exact},variable_target_label_transition:{node_id:edge.target},reconciled:false});
        }
      }
    }
    const currentLinks = await graphLinks(prefix);
    const currentPorts = await ports(prefix, targetNode.node_label);
    const addedLinks = currentLinks.filter(value => !before.links.includes(value));
    const removedLinks = before.links.filter(value => !currentLinks.includes(value));
    const addedPorts = currentPorts.filter(value => !before.ports.includes(value));
    const removedPorts = before.ports.filter(value => !currentPorts.includes(value));
    const sourceInfo = before.source_tid.split(';').at(-1);
    const targetInfo = before.target_tid.split(';').at(-1);
    const linkPrefix = `${await graphPrefixFor(prefix)}${sourceNode.node_label}|${sourceInfo}|${targetNode.node_label}|`;
    if (before.graph) {
      const current = await rawGraph(prefix);
      current.links = current.links.filter(link => !addedLinks.includes(link) || !link.startsWith(linkPrefix));
      current.nodes = current.nodes.map(node => node.label === targetNode.node_label
        ? { ...node, ports: node.ports.filter(port => !addedPorts.includes(port)) } : node);
      if (!same(current, before.graph)) return result('AMBIGUOUS', { reason: 'unrelated graph changed', added_links: addedLinks, added_ports: addedPorts });
    }
    if (context) record('link_observation', { ...context,
      baseline: { ports: before.ports, links: before.links },
      current: { ports: currentPorts, links: currentLinks },
      delta: { added_ports: addedPorts, removed_ports: removedPorts, added_links: addedLinks, removed_links: removedLinks } });
    if (removedLinks.length || removedPorts.length) return result('AMBIGUOUS', { removed_links: removedLinks, removed_ports: removedPorts });
    if (targetPort.kind === 'add') {
      const targetTid = addedPorts[0];
      const exact = targetTid && linkPrefix + targetTid.split(';').at(-1);
      if (addedPorts.length === 1 && addedLinks.length === 1 && addedLinks[0] === exact) {
        phase = 'verified';
        record('postcondition_verified', { add_port_created: true, exact_link: true });
        return result('SUCCEEDED', { link_ref: { kind: 'link', tid: exact }, target_port_tid: targetTid });
      }
    } else {
      const exact = linkPrefix + targetInfo;
      if (currentLinks.includes(exact) && !addedPorts.length && addedLinks.every(link => link === exact)) {
        phase = 'verified';
        record('postcondition_verified', { exact_link: true, reconciled: before.links.includes(exact) });
        return result('SUCCEEDED', { link_ref: { kind: 'link', tid: exact }, reconciled: before.links.includes(exact) });
      }
    }
    if (addedLinks.length || addedPorts.length) return result('AMBIGUOUS', { added_links: addedLinks, added_ports: addedPorts });
    return result('NOT_APPLIED');
  };
  const runLinkCreate = async () => {
    const before = await linkCheckpoint();
    if (task.checkpoint && !same(before, task.checkpoint)) throw new Error('Workflow changed after link preflight');
    const initial = await reconcileLink(before, { stage: 'initial', attempt: 0 });
    if (initial.status !== 'NOT_APPLIED') return initial;
    const graph = await resolve('workflow.graph', {}, { stable: false });
    const viewportState = await graph.evaluate(element => ({ scrollLeft: element.scrollLeft, scrollTop: element.scrollTop }));
    const restoreStart = () => graph.evaluate((element, state) => { element.scrollLeft = state.scrollLeft; element.scrollTop = state.scrollTop; }, viewportState);
    // A scrolled drag ends at its target: keep that view, as an unscrolled link
    // keeps both ends visible. The source view would hide the target (e.g.
    // under the palette) from the following node steps.
    restoreViewport = task.node_target_context?.drag_scroll ? null : restoreStart;
    const { source_node: sourceNode, target_node: targetNode, source_port: sourcePort, target_port: targetPort } = task.parameters;
    for (let attempt = 0; attempt <= task.action.retry_budget; attempt++) {
      // Any partial port/link mutation stops retries, even a single unlinked port.
      const prior = await reconcileLink(before, { stage: 'before_drag', attempt: attempt + 1 });
      if (prior.status !== 'NOT_APPLIED') return prior;
      // A scrolled attempt left the source off the canvas; start again from it.
      if (attempt > 0 && task.node_target_context?.drag_scroll) await restoreStart();
      const freshSource = await resolve(portSymbol('output', sourcePort), portBindings(sourceNode, sourcePort));
      // A planned drag scroll reaches the target only while the drag is held;
      // the stable in-viewport check then runs on the scrolled target.
      const retarget = () => resolve(portSymbol('input', targetPort), portBindings(targetNode, targetPort));
      const freshTarget = task.node_target_context?.drag_scroll
        ? await resolve(portSymbol('input', targetPort), portBindings(targetNode, targetPort), { stable: false })
        : await retarget();
      const sourceBox = await freshSource.boundingBox(), targetBox = await freshTarget.boundingBox();
      if (!sourceBox || !targetBox) throw new Error('Port geometry disappeared');
      const corrections = [{ x: 0, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 }, { x: -1, y: 1 }, { x: 1, y: 1 }];
      const correction = corrections[attempt % corrections.length];
      const sourcePoint = { x: sourceBox.x + sourceBox.width / 2, y: sourceBox.y + sourceBox.height / 2 };
      const targetPoint = { x: targetBox.x + targetBox.width / 2 + correction.x, y: targetBox.y + targetBox.height / 2 + correction.y };
      record('port_drag_attempt', { attempt: attempt + 1, correction, source_point: sourcePoint, target_point: targetPoint });
      const dragScroll = task.node_target_context?.drag_scroll;
      await drag(freshSource, targetPoint, { sourcePoint, steps: 10 + attempt * 4,
        scroll: dragScroll && { delta: dragScroll, container: graph, target: retarget, correction },
        beforeRelease:task.node_target_context?async()=>{
          // Port compatibility is asynchronous. Keep this one drag held until
          // its exact native cache settles, within the original action deadline.
          let validation;
          do{
            validation=await interact(()=>readLinkValidation(page,task.node_target_context,task.parameters));
            if(validation.state==='rejected')throw Error('Link validation rejected the requested ports');
            if(validation.state==='pending')await wait(50);
          }while(validation.state==='pending');
          await ensureReady();
          // Validation can enlarge the SVG. Recenter only when needed: another
          // move at the already-ready center can clear mxGraph's valid marker.
          if(!validation.target_ready||validation.point.x!==targetPoint.x||validation.point.y!==targetPoint.y)
            await interact(()=>page.mouse.move(validation.point.x,validation.point.y),true);
          const settled=await interact(()=>readLinkValidation(page,task.node_target_context,task.parameters));
          if(settled.state!=='ready'||!settled.target_ready){
            // Private, single-entry evidence; never add native IDs to the reply.
            page[Symbol.for('loginom-dock.node-target-link-diagnostic')]={operation_id:task.operation_id,before:validation,after:settled};
            record('link_target_not_ready',{state:settled.state,native_target:settled.native_target});
            throw Error('Validated link target is no longer ready');
          }
          record('link_validation_settled',{attempt:attempt+1});
        }:undefined });
      await wait(150);
      await waitForNoMask();
      const observed = await reconcileLink(before, { stage: 'after_drag', attempt: attempt + 1 });
      if (observed.status !== 'NOT_APPLIED') return observed;
      // Require another settled observation before permitting a new attempt.
      await wait(150);
      await waitForNoMask();
      const settled = await reconcileLink(before, { stage: 'settled_after_drag', attempt: attempt + 1 });
      if (settled.status !== 'NOT_APPLIED') return settled;
    }
    return reconcileLink(before, { stage: 'retry_exhausted', attempt: task.action.retry_budget + 1 });
  };
  const recoverLink = async () => {
    const before = task.checkpoint;
    if (!before?.graph || task.parameters.target_port.kind !== 'add') throw new Error('Recovery requires an Input_Add graph checkpoint');
    const observed = await reconcileLink(before, { stage: 'before_recovery', attempt: 1 });
    if (observed.status !== 'AMBIGUOUS' || observed.output.reason || observed.output.added_links?.length !== 0
        || observed.output.added_ports?.length !== 1) return observed;
    const targetTid = observed.output.added_ports[0];
    if (!targetTid.startsWith((await graphPrefixFor(before.workflow_ref.prefix)) + task.parameters.target_node.node_label + ';Input_Data-')) {
      throw new Error('The observed partial port is not an input data port of the requested target');
    }
    const owner=(await ownedGraph(before.workflow_ref.prefix)).container;
    const source = owner.locator(`[data-tid=${cssString(before.source_tid)}]`), target = owner.locator(`[data-tid=${cssString(targetTid)}]`);
    if (await source.count() !== 1 || await target.count() !== 1) throw new Error('Recovery ports are no longer unique');
    const box = await target.boundingBox();
    if (!box) throw new Error('Recovery target has no geometry');
    record('partial_link_recovery', { target_port_tid: targetTid, creates_port: false });
    const graph = await resolve('workflow.graph', {}, { stable: false });
    const viewport = await graph.evaluate(element => ({ scrollLeft: element.scrollLeft, scrollTop: element.scrollTop }));
    restoreViewport = () => graph.evaluate((element, state) => { element.scrollLeft = state.scrollLeft; element.scrollTop = state.scrollTop; }, viewport);
    await drag(source, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await wait(200); await waitForNoMask();
    return reconcileLink(before, { stage: 'after_recovery', attempt: 1 });
  };
  const normalizedPackagePath = () => {
    if(task.action.effect.destination_policy==='session_storage'){
      if(!task.storage_binding || task.parameters.path!==task.storage_destination)throw Error('Session package destination is not bound');
      return task.storage_destination;
    }
    let value = task.parameters.path.trim().replaceAll('\\', '/').replace(/\/+/g, '/');
    if (!value.startsWith('/')) value = '/' + value;
    if (!value.toLowerCase().endsWith('.lgp')) value += '.lgp';
    if (value.includes('/../') || value.endsWith('/..') || value.includes('/./') || /[\0\r\n]/.test(value)) throw new Error('Unsafe package path');
    const roots = task.action.effect.allowed_roots;
    if (!Array.isArray(roots) || !roots.some(root => value === root || value.startsWith(root + '/'))) throw new Error('Package path is outside the allowed Loginom storage root');
    return value;
  };
  const packageIdentity = async expected => page.evaluate(expected => {
    // Pinned read-only probe of cached navigation records. PackageFileName is a
    // local getter (MapTree.js:2151-2154), not a server proxy or RPC operation.
    const app = globalThis.bg?.app;
    let node = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.Node?.data?.node;
    const seen = new Set();
    for (let depth = 0; node && depth < 32 && !seen.has(node); depth++) {
      seen.add(node);
      if (app.PackageTreeNode && node instanceof app.PackageTreeNode) {
        const path = node.PackageFileName;
        if (expected) {
          const preparation = globalThis.__loginomDockPreparationV1;
          const openPath = typeof path === 'string' && path ? '/' + path.replaceAll('\\', '/').replace(/^\/+/, '') : null;
          if (preparation?.document !== document || preparation.id !== expected.documentId
            || preparation.packageStateIdentity?.id !== expected.packageId || preparation.packageStateIdentity.node !== node
            || openPath !== expected.path)
            throw Error('Package no longer matches the confirmed Save target');
        }
        const diagrams = [app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController?.FDiagram];
        const pending = [node], seen = new Set();
        while (pending.length) {
          const current = pending.pop();
          if (seen.has(current)) continue;
          if (seen.size >= 10000) throw Error('Package reference inventory exceeds bound');
          seen.add(current);
          diagrams.push(current.FCustomForm?.FDiagram);
          pending.push(...(current.FSubNodes?.FItems ?? []));
        }
        // Cold Open can dirty these observed node types; Save normalizes once.
        let restReference;
        try {
          restReference=diagrams.some(diagram=>{
            const nodes=diagram?.FNodes?.FCollection;
            if(!nodes)return false;
            if(nodes.some(n=>['bg-vendor-icon-restclientconnection','bg-vendor-icon-linregression','bg-vendor-icon-clusterization','bg-vendor-icon-condition','bg-vendor-icon-datatovariables'].includes(n.FIconCls)))return true;
            const unverifiedGroups=new Set(nodes.filter(n=>n.FIconCls==='bg-vendor-icon-groupdata'));
            if(!unverifiedGroups.size)return false;
            const links=diagram.FLinks?.FCollection;
            if(!Array.isArray(links))return true;
            const owners=new Set(nodes);
            for(const link of links){
              const source=link?.FSourcePort?.parent,target=link?.FTargetPort?.parent;
              if(!owners.has(source)||!owners.has(target))return true;
              if(target.FIconCls==='bg-vendor-icon-groupdata'){
                // LAB-2096 cold-open probes verified Text Import → Grouping.
                if(source.FIconCls!=='bg-vendor-icon-importtextfile')return true;
                unverifiedGroups.delete(target);
              }
            }
            return unverifiedGroups.size>0;
          });
        } catch { restReference=true; }
        const nativeNodes=diagrams[0]?.FNodes?.FCollection?.map(n=>[n.FGuid,n.FIconCls]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))??null;
        if(restReference&&(!nativeNodes?.length||nativeNodes.some(n=>typeof n[0]!=='string'||!n[0])||new Set(nativeNodes.map(n=>n[0])).size!==nativeNodes.length))throw Error('Saved REST graph native identities unavailable');
        return { path: typeof path === 'string' ? path : null, name: node.PackageName ?? null, read_only: node.ReadOnly === true,
          running: node.HasRunningNodes?.() === true,
          rest_reference: restReference,submodel:diagrams[0]?.FIsSubmodel===true,...(nativeNodes?{native_nodes:nativeNodes}:{}) };
      }
      node = node.ParentNode;
    }
    throw new Error('Active navigation has no verified cached package identity. Call dock_prepare with intent:"existing_workflow" and the latest runtime workflow_ref including document_id (use saved workflow_continuations after Save), then retry Save with a new operation_id. After LOGINOM_FILE_CHANGED this restores navigation only; full-source execution still requires a new download and exact scan.');
  }, expected);
  const normalizeStoredPath = value => {
    if (typeof value !== 'string' || !value.trim()) return null;
    value = value.replaceAll('\\', '/').replace(/\/+/g, '/');
    return value.startsWith('/') ? value : '/' + value;
  };
  const partialSavedGraph = ({graph_mismatch:mismatch,redraw}) => {
    const {expected_graph:expected,actual_graph:actual,
      expected_native_prefix:expectedPrefix,actual_native_prefix:actualPrefix}=mismatch;
    if(actualPrefix===null)return expected.nodes.length>0;
    if(actualPrefix!==expectedPrefix)return false;
    const expectedPorts=new Map(expected.ports.map(port=>[port.node_label,port.tids]));
    const actualPorts=new Map(actual.ports.map(port=>[port.node_label,port.tids]));
    const aliases=new Map();
    for(const [label,key] of redraw.nodeKeys){
      if(!expectedPorts.has(key))continue;
      const keys=aliases.get(label)??[];
      keys.push(key);
      aliases.set(label,keys);
    }
    // Loginom suffixes duplicate captions. Native names can only guide another read.
    const nativeCandidates=label=>expectedPorts.has(label)?[label]
      : aliases.get(label)??aliases.get(label.replace(/@\d+(?:-\d+)?$/,''))??[];
    const compatibleNodes=new Map();
    for(const [label,tids] of actualPorts){
      const keys=nativeCandidates(label).filter(key=>tids.every(tid=>expectedPorts.get(key).includes(key+tid.slice(label.length))));
      if(!keys.length)return false;
      compatibleNodes.set(label,keys);
    }
    if(new Set([...compatibleNodes.values()].flat()).size<actualPorts.size)return false;
    const nodeCandidates=label=>compatibleNodes.get(label)??nativeCandidates(label);
    const countPorts=(ports,label,kind)=>(ports.get(label)??[]).filter(tid=>tid.startsWith(label+';'+kind+'[')).length;
    const portCouldMatch=(label,key,port,expectedPort)=>{
      if(port===expectedPort)return true;
      const saved=/^(.+)\[(\d+)\]$/.exec(expectedPort);
      if(!saved)return false;
      const visible=/^(.+)\[(\d+)\]$/.exec(port);
      if(!visible)return redraw.missingEndpoints&&/^(.*)-\d+$/.exec(port)?.[1]===saved[1];
      if(visible[1]!==saved[1])return false;
      // Earlier ports may still be missing from the visible ordinal sequence.
      const shift=Number(saved[2])-Number(visible[2]);
      return shift>=0&&shift<=countPorts(expectedPorts,key,saved[1])-countPorts(actualPorts,label,visible[1]);
    };
    const expectedLinks=new Map();
    // Snapshot links are [from,output,to,input]; captions may contain '|'.
    for(const link of expected.links){
      const [source,output,target,input]=Array.isArray(link)?link:link.split('|');
      const pair=JSON.stringify([source,target]),pairs=expectedLinks.get(pair)??[];
      pairs.push([output,input]);
      expectedLinks.set(pair,pairs);
    }
    return redraw.comparisonLinks.every(([source,output,target,input])=>{
      return nodeCandidates(source).some(from=>nodeCandidates(target).some(to=>
        expectedLinks.get(JSON.stringify([from,to]))?.some(([fromPort,toPort])=>
          portCouldMatch(source,from,output,fromPort)&&portCouldMatch(target,to,input,toPort))));
    });
  };
  const inspectSavedContinuations = async (target, redrawDeadline = 0) => {
    let observed=await page.evaluate(inspectCapabilityGraph,target);
    // Loginom can render only part of the diagram while its native owner and
    // nodes still match. Each new probe rechecks those identities.
    while(Date.now()+100<redrawDeadline&&observed?.graph_mismatch&&partialSavedGraph(observed)){
      await wait(100);
      ensureDeadline();
      observed=await page.evaluate(inspectCapabilityGraph,target);
    }
    if(!observed?.graph_mismatch)return observed;
    const stage=target.reopen?.mode??'publication';
    recordSavedGraphMismatch(stage,observed.graph_mismatch,(target.reopen??target.publication)?.boundNodeKeys,observed.bound_node_keys);
    if(stage==='recover')return null;
    if(stage==='publication'&&observed.graph_mismatch.incomplete_link_endpoints)throw Error('Graph link endpoint is absent from its node port snapshot');
    throw Error(stage==='publication'?'Saved graph changed while refreshing navigation':'Saved graph changed before rebinding');
  };
  const packageContinuations = (binding, publication = null) => inspectSavedContinuations({binding,publication});
  const bindSavedContinuations = (before, previous, mode, {deferNavigationChange=false,redrawDeadline,restNormalization} = {}) => inspectSavedContinuations({reopen:{
    previous,current:workflow,path:before.path,nativeNodes:before.package_identity.native_nodes,binding:task.storage_binding,mode,deferNavigationChange,operationId:task.operation_id,
    graph:before.graph,boundNodeKeys:before.graph_bound_node_keys,nativePrefix:graphBinding?.native_prefix??null,
    restNormalization,allowPartialRedraw:!!redrawDeadline}},redrawDeadline);

  const recordSavedGraphMismatch = (stage,mismatch,expectedKeys,actualKeys) => {
    // Share aliases across both graphs so a diagnostic retains the graph topology.
    const aliases=new Map();
    const diagnosticGraph=(graph,boundNodeKeys)=>{
      const bound=new Set(boundNodeKeys);
      const labels=new Map(graph.nodes.map(key=>{
        if(bound.has(key))return [key,key];
        if(!aliases.has(key))aliases.set(key,`[node ${aliases.size+1}]`);
        return [key,aliases.get(key)];
      }));
      const label=key=>labels.get(key)??'[redacted]';
      return {
        nodes:graph.nodes.map(label),
        ports:graph.ports.map(({node_label,tids})=>({node_label:label(node_label),
          tids:tids.map(tid=>label(node_label)+tid.slice(node_label.length))})),
        links:graph.links.map(link=>{
          const [source,output,target,input]=Array.isArray(link)?link:link.split('|');
          return `${label(source)}|${output}|${label(target)}|${input}`;
        }),
      };
    };
    record('saved_graph_mismatch',{stage,...mismatch,
      expected_graph:diagnosticGraph(mismatch.expected_graph,expectedKeys),
      actual_graph:diagnosticGraph(mismatch.actual_graph,actualKeys)});
  };
  const verifyRefreshedSavedGraph = async before => {
    const {graph:expectedGraph,graph_bound_node_keys:expectedKeys}=before;
    const {binding,snapshot:actualGraph,bound_node_keys:actualKeys,incomplete_link_endpoints:incomplete}=await captureOwnedGraph(workflow.prefix,
      {saveSnapshot:true,allowIncompleteSnapshot:true});
    const bindingMatches=matchesGraphBinding(binding);
    if(!incomplete&&bindingMatches&&same(actualGraph,expectedGraph)){
      graphBinding=binding;
      return;
    }
    recordSavedGraphMismatch('navigation_refresh',{expected_graph:expectedGraph,actual_graph:actualGraph,
      expected_native_prefix:graphBinding?.native_prefix??null,actual_native_prefix:binding.native_prefix,
      ...(incomplete?{incomplete_link_endpoints:true}:{})},expectedKeys,actualKeys);
    if(incomplete)throw Error('Graph link endpoint is absent from its node port snapshot');
    throw Error(bindingMatches?'Saved graph changed while refreshing navigation':'Native graph binding changed after preflight');
  };
  const refreshSavedNavigation = async current => {
    const crumbs=current.workflow_ref.navigation_path, binding=current.workflow_ref;
    const parent=crumbs.at(-2),last=crumbs.at(-1);
    if(!last.tid.startsWith(parent.tid+'>'))throw Error('Saved workflow parent is not addressable');
    const suffix=last.tid.slice(parent.tid.length);
    const control=page.locator('[data-tid='+cssString(parent.tid)+']');
    const count=await control.count(),visible=count===1&&await control.isVisible();
    const label=count===1?(visible?(await control.innerText()).trim():await control.evaluate(e=>e.textContent.trim())):null;
    record('saved_navigation_parent_observed',{parent_tid:parent.tid,count,visible,label_matches:label===parent.label});
    if(count!==1||label!==parent.label)throw Error('Saved workflow parent changed');
    if(visible)await interact(timeout=>control.click({timeout}));
    else {
      // A long saved name can hide this ancestor in the navigation overflow.
      // Rebind the native workflow before using its visible, one-level Up control.
      const rebound=await packageContinuations(binding);
      if(!rebound.some(value=>same(value,current)))throw Error('Saved workflow navigation changed');
      const up=page.locator('[data-tid='+cssString(binding.prefix+';up')+']');
      if(await up.count()!==1||!await up.isVisible()||!await up.isEnabled()
        ||!await up.evaluate((e,binding)=>{
          const component=globalThis.Ext?.getCmp?.(e.id),app=globalThis.bg?.app;
          const active=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.Node?.data?.node;
          const last=document.querySelectorAll('[data-tid='+JSON.stringify(binding.navigation_path.at(-1).tid)+']');
          if(!app?.WorkFlowTreeNode||!(active instanceof app.WorkFlowTreeNode)||last.length!==1
            ||globalThis.Ext?.getCmp?.(last[0].id)?._node?.data?.node!==active)return false;
          return component?.el?.dom===e&&component.disabled!==true&&e.getAttribute('data-qtip')==='Вверх'
            &&!!e.closest('[data-tid='+JSON.stringify(binding.prefix+';NavigationBar')+']')
            &&e.querySelectorAll('.navigation-icon-up').length===1;
        },binding))throw Error('Saved workflow Up control unavailable');
      await interact(timeout=>up.click({timeout}));
    }
    record('saved_navigation_parent_entered',{parent_tid:parent.tid,workflow_id:binding.workflow_id,via:visible?'breadcrumb':'up'});
    const updated=await poll(async()=>{
      const rows=await page.evaluate(prefix=>[...document.querySelectorAll('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')]
        .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()})),binding.prefix);
      return rows.length===crumbs.length-1&&rows.every((r,i)=>r.label===crumbs[i].label)?rows:null;
    });
    const path=updated.at(-1).tid.split(';cnrNaviMode;b.s_')[1];
    if(!path)throw Error('Saved workflow parent path unavailable');
    const treeTid=binding.prefix+';ListViewForm;MapTreeForm;colNavigation_'+path+suffix+';TreeText';
    const tree=await poll(async()=>{
      const item=page.locator('[data-tid='+cssString(treeTid)+']');
      return await item.count()===1&&await item.isVisible()?item:null;
    });
    if((await tree.innerText()).trim()!==last.label)throw Error('Saved workflow entry differs');
    await interact(timeout=>tree.dblclick({timeout}));
    await poll(async()=>{
      const graph=page.locator('[data-tid='+cssString(binding.prefix+';ModelForm;cmpDiagram')+']');
      return await graph.count()===1&&await graph.isVisible();
    });
    record('saved_navigation_workflow_returned',{workflow_id:binding.workflow_id,tree_tid:treeTid});
  };
  const packageCheckpoint = async () => {
    const prefix = await ensureReady();
    const tab = await resolve('workspace.active_tab', {}, { stable: false });
    const workflow_ref={...workflow},path=normalizedPackagePath();
    const identity=(await tab.innerText()).trim(),package_identity=await packageIdentity(task.quit_package);
    const {snapshot:graph,bound_node_keys:graph_bound_node_keys}=await ownedGraph(prefix,true);
    return { workflow_ref, path, identity, package_identity, graph, graph_bound_node_keys,
      continuations: await packageContinuations(workflow) };
  };
  // D49: Loginom draws some captions from node settings («В столбцы: …») and shows
  // the default caption after reopen, before the node runs. With equal native nodes,
  // accept changed captions of the same GUIDs in an otherwise identical graph.
  // A changed caption that another node shows before or after could redirect a
  // node label reference, so it remains a mismatch. Returns [expected, actual] keys.
  const reopenedCaptionChanges = (before, {snapshot:graph,bound_node_keys:keys}, nativeNodes) => {
    const expected = before.graph_bound_node_keys, native = before.package_identity.native_nodes;
    if (!Array.isArray(native) || !same(nativeNodes, native) || !Array.isArray(expected) || !Array.isArray(keys)
      || before.graph.links.some(link => !Array.isArray(link))) return null;
    const guid = key => /^@([A-Za-z0-9-]{1,128}):/.exec(key)?.[1];
    const was = new Map(expected.map(key => [guid(key), key])), now = new Map(keys.map(key => [guid(key), key]));
    if (was.has(undefined) || now.has(undefined) || was.size !== expected.length || now.size !== keys.length
      || was.size !== now.size || [...was.keys()].some(id => !now.has(id))) return null;
    const renamed = new Map([...was].filter(([id, key]) => now.get(id) !== key).map(([id, key]) => [key, now.get(id)]));
    // Node TIDs render a caption without whitespace and commas.
    const text = key => decodeURIComponent(key.slice(key.indexOf(':') + 1)).replace(/\s/g, '_').replace(/,/g, '');
    const shown = (nodes, bound) => new Set(nodes.map(key => bound.includes(key) ? text(key) : key));
    const shownBefore = shown(before.graph.nodes, expected), shownAfter = shown(graph.nodes, keys);
    if (!renamed.size || [...renamed].some(([from, to]) => shownAfter.has(text(from)) || shownBefore.has(text(to)))) return null;
    const key = value => renamed.get(value) ?? value, nodes = before.graph.nodes.map(key).sort();
    const ports = new Map(before.graph.ports.map(({node_label, tids}) => [key(node_label),
      { node_label: key(node_label), tids: tids.map(tid => key(node_label) + tid.slice(node_label.length)) }]));
    const byJson = (a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; };
    const links = before.graph.links.map(([from, output, to, input]) => [key(from), output, key(to), input]).sort(byJson);
    return same({ nodes, ports: nodes.map(node => ports.get(node)), links }, graph) ? [...renamed] : null;
  };
  // Loginom keeps drawing the control variable input of a node whose link is gone and drops it on reopen. Without a
  // link it is no part of the scenario; a linked one, or any other missing port, stays a mismatch.
  const withoutIdleControls = (graph, reopened) => {
    const owner = key => /^@([A-Za-z0-9-]{1,128}):/.exec(key)?.[1] ?? key, idle = ({node_label}) => node_label + ';Input_ControlVar';
    const drawn = new Set(reopened.ports.filter(port => port.tids.includes(idle(port))).map(port => owner(port.node_label)));
    const linked = new Set(graph.links.filter(Array.isArray).map(([, , to, input]) => to + ';' + input));
    return { ...graph, ports: graph.ports.map(port => drawn.has(owner(port.node_label)) || linked.has(idle(port)) ? port
      : { ...port, tids: port.tids.filter(tid => tid !== idle(port)) }) };
  };
  const verifyReopenedPackage = async before => {
    const prefix = await ensureReady();
    const activeTab = await resolve('workspace.active_tab', {}, { stable: false });
    const identity = (await activeTab.innerText()).trim();
    const reopenedIdentity = await packageIdentity();
    const normalizedPath = normalizeStoredPath(reopenedIdentity.path);
    const captured = await ownedGraph(prefix, true), signature = captured.snapshot;
    before.graph = withoutIdleControls(before.graph, signature);
    const captions = same(signature, before.graph) ? [] : reopenedCaptionChanges(before, captured, reopenedIdentity.native_nodes);
    const pathMatches = normalizedPath === before.path, graphMatches = !!captions
      &&(!before.package_identity.native_nodes||same(reopenedIdentity.native_nodes,before.package_identity.native_nodes));
    record('reopened_package_observed', { requested_path: before.path, actual_path: normalizedPath,
      tab_caption: identity, path_matches: pathMatches, graph_matches: graphMatches, graph: signature });
    if (!pathMatches || !graphMatches) {
      return result('AMBIGUOUS', { path: before.path, actual_path: normalizedPath, tab_caption: identity,
        path_matches: pathMatches, graph_matches: graphMatches, expected_graph: before.graph, actual_graph: signature,
        reason: 'reopened package path or graph differs' });
    }
    if (captions.length) {
      // D49: later rebinding checks the reopened graph accepted here.
      record('reopened_node_captions_changed', { captions });
      Object.assign(before, { graph: signature, graph_bound_node_keys: captured.bound_node_keys });
    }
    phase = 'verified';
    record('postcondition_verified', { reopened: true, package_path: normalizedPath, tab_caption: identity, graph: signature });
    return result('SUCCEEDED', { package_ref: { kind: 'package', path: normalizedPath, active_identity: normalizedPath }, reopened: true });
  };
  const writeFileName = async (field, value) => {
    const input = field.locator('input');
    await interact(timeout => input.click({ timeout }));
    await interact(timeout => input.press('ControlOrMeta+A', { timeout }));
    await interact(() => page.keyboard.type(value, { delay: 10 }));
    await interact(timeout => input.press('Tab', { timeout }));
    if (await input.inputValue() !== value) throw new Error('Loginom file name editor did not commit the requested path');
  };
  // The module inventory is read object by object over RPC. 2 s expired even on a two-node draft, and a
  // Save without module evidence keeps no file version, so every later overwrite of the agent's own package
  // was refused. Give it a bounded share of the Save deadline instead.
  const captureSaveGraph = async () => {
    try { saveGraph = await page.evaluate(readSaveGraph, Math.min(30000, Math.max(0, remaining() - 1000))); }
    catch { saveGraph = null; }
  };
  const nativeSaveButton = () => {
    const definition = task.normalization_selector;
    if (definition?.strategy !== 'data_tid' || definition.match !== 'exact') throw Error('Native Save selector unavailable');
    return tid('', definition.value);
  };
  const readSaveDialogState = async () => {
    const visibleSelector = async symbol => {
      const { match, value } = task.selectors[symbol];
      return (await visible(tid(match === 'suffix' ? '$' : '', value))).length > 0;
    };
    const [filePicker, message, error, masks] = await Promise.all([
      visibleSelector('file_dialog.file_name'), visibleSelector('message.text'),
      visibleSelector('message.error'), visible(page.locator('.bg-mask-message')),
    ]);
    return { file_picker: filePicker, message, error, busy_mask: masks.length > 0 };
  };
  const saveWindowIsQuiet = async () => {
    const blockers = '[role="dialog"],.x-window,.bg-dialog,.x-message-box,.x-mask-msg,[data-tid$=";WizrdMCF"]';
    return !Object.values(await readSaveDialogState()).some(Boolean)
      && !(await resolve('packages.save_as', {}, { cardinality: 'zeroOrOne', stable: false }))
      && !(await visible(page.locator(blockers))).length;
  };
  const readSaveReconnectPrompt = async () => {
    const title = page.locator('[data-tid^="msgbox"][data-tid$=";p.h;p.t"]:visible');
    return await title.count() === 1 && await title.isVisible()
      && /^msgbox(?:-\d+)?;p\.h;p\.t$/.test(await title.getAttribute('data-tid') ?? '')
      && (await title.innerText()).trim() === 'Восстановление сессии';
  };
  const captureSaveDeadline = async (lastStage, checkReconnect = false) => {
    // The MCP execution context provides Playwright's page but no global timers.
    const expired = page.waitForTimeout(1000).then(() => null, () => null);
    const [dialogState, reconnect] = await Promise.all([
      Promise.race([readSaveDialogState().catch(() => null), expired]),
      checkReconnect && Promise.race([readSaveReconnectPrompt().catch(() => false), expired]),
    ]);
    return { details: { last_stage: lastStage, dialog_state: dialogState }, reconnect: reconnect === true };
  };
  const verifyOpenCheckpoint = async (before, continuationsBefore) => {
    saveStage = 'readback';
    const prefix = await ensureReady();
    const actualPath = normalizeStoredPath((await packageIdentity()).path);
    const graph = await graphSnapshot(prefix);
    const workflowMatches = same(workflow, before.workflow_ref);
    const pathMatches = actualPath === before.path, graphMatches = same(graph, before.graph);
    record('open_saved_package_observed', { requested_path: before.path, actual_path: actualPath,
      workflow_ref: workflow, workflow_matches: workflowMatches, path_matches: pathMatches,
      graph_matches: graphMatches, graph });
    if (!workflowMatches || !pathMatches || !graphMatches)
      return result('AMBIGUOUS', { reason: 'Saved destination, workflow or graph changed' });
    let recovered=[];
    try { recovered=await bindSavedContinuations(before,[],'recover'); }
    catch { record('saved_reopen_recovery_refused'); }
    if(recovered===null)throw Error('Saved graph changed during reopen recovery');
    const continuationsAfter = await packageContinuations(before.workflow_ref);
    if(continuationsBefore.length && continuationsAfter.length
        && !same(continuationsBefore[0].workflow_ref.navigation_path,continuationsAfter[0].workflow_ref.navigation_path)) {
      await refreshSavedNavigation(continuationsAfter[0]);
      await ensureReady();
      await verifyRefreshedSavedGraph(before);
    }
    const continuations=recovered.length?recovered:await packageContinuations(before.workflow_ref,
      {previous:continuationsBefore,path:before.path,graph:before.graph,boundNodeKeys:before.graph_bound_node_keys,nativePrefix:graphBinding.native_prefix});
    record('save_continuations_observed', { continuations,...(recovered.length?{recovered_reopen:true,native_identity_verified:true}:{}) });
    transientDialog = false; phase = 'verified';
    record('postcondition_verified', { proof: 'awaited_save_flow_same_open_workflow', package_path: actualPath,
      workflow_ref: workflow, graph, reopened: false, persisted_content_verified: false });
    return result('SUCCEEDED', { package_ref: { kind: 'package', path: actualPath, active_identity: actualPath },
      reopened: false, workflow_preserved: true, save_completed: true, persisted_content_verified: false, workflow_continuations: continuations });
  };
  // Loginom's own ordering of the nodes, by its toolbar button. Optional: a Save never fails because of it.
  const arrangeOwned = async (before, { first }) => {
    saveStage = 'arrange_package';
    let arrangement = { status: 'skipped', reason: 'ownership_unconfirmed' };
    try {
      const admission = await page.evaluate(binding => {
        const prep = globalThis.__loginomDockPreparationV1, app = globalThis.bg?.app;
        if (!binding.session_id || !binding.document_id || prep?.document !== document || prep.id !== binding.document_id)
          return { reason: 'ownership_unconfirmed' };
        const card = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
        let node = card?.Controller?.Node?.data?.node;
        const seen = new Set();
        while (node && seen.size < 32 && !seen.has(node) && !(node instanceof app.PackageTreeNode)) {
          seen.add(node); node = node.ParentNode;
        }
        const tabs = document.querySelectorAll('[data-tid='+JSON.stringify(binding.tab_tid)+']');
        const creation = node instanceof app.PackageTreeNode && tabs.length === 1 && tabs[0].classList.contains('x-tab-active')
          && [...prep.receipts.values()].some(receipt => {
            if (receipt.phase !== 'verified' || receipt.packageNode !== node || receipt.tab !== tabs[0]) return false;
            try {
              const request = JSON.parse(receipt.request);
              return (request.intent === 'new_draft' || binding.agent_copy === true && request.intent === 'open_package')
                && request.session === binding.session_id;
            } catch { return false; }
          });
        if (!creation) return { reason: 'ownership_unconfirmed' };
        if (node.HasRunningNodes() !== false) return { reason: 'package_running' };
        const visible = element => !!element.getBoundingClientRect().width && !!element.getBoundingClientRect().height
          && getComputedStyle(element).visibility !== 'hidden';
        if ([...document.querySelectorAll('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]')].some(visible))
          return { reason: 'dialog_or_wizard_open' };
        return null;
      }, { ...before.workflow_ref, session_id: task.storage_binding?.session_id, document_id: task.storage_binding?.document_id,
        agent_copy: task.arrangement_copy === true });
      if (admission?.reason) arrangement.reason = admission.reason;
      // The one ordering of a new diagram belongs to the Save the agent makes, when there is more to order.
      else if (task.autosave === true) arrangement.reason = 'autosave';
      // 6б: a draft's first Save, and only without explicit node positions. A later Save, also of an agent copy, only
      // after the agent inserted a node and left a link running backward (owner decision 22.12, D76).
      else if (!first && task.arrangement_backward !== true) arrangement.reason = 'saved_before';
      else if (task.arrangement_positioned === true) arrangement.reason = 'explicit_positions';
      else if (remaining() < 3000) arrangement.reason = 'save_deadline_near';
      else {
        // This optional native step uses the bundled, resource-pinned selector;
        // an older remote Save catalog need not expose a new public action.
        const definition = task.arrangement_selector;
        if (!definition || definition.strategy !== 'data_tid' || definition.scope !== 'activeWorkflow')
          throw Error('Bundled layout selector unavailable');
        const buttons = await visible(tid('', before.workflow_ref.prefix+';'+definition.value));
        const button = buttons.length === 1 && await buttons[0].isEnabled() ? buttons[0] : null;
        if (!button) arrangement.reason = 'button_unavailable';
        else {
          arrangement = { status: 'attempted', reason: 'result_unconfirmed' };
          await interact(timeout => button.click({ timeout: Math.min(timeout, 1000) }), true);
        }
      }
    } catch { arrangement.reason = 'arrangement_unconfirmed'; }
    record('package_arrangement', { ...arrangement, warning: true });
  };
  const saveCurrentCheckpoint = async (before, workflowIds) => {
    const binding = task.storage_binding;
    const read = async (cleanDeadline, confirmationDeadline) => (await page.evaluate(readSavedState, {
      sessionId:binding.session_id, documentId:binding.document_id, account:binding.loginom_account,
      origin:binding.origin, loginomBuild, packagePath:before.path, cleanDeadline, confirmationDeadline,
      checkpointOwner:{tabTid:before.workflow_ref.tab_tid, workflowIds},
    })).modified;
    await read();
    const arranged = task.arrangement_backward === true && task.autosave !== true;
    if (arranged) await arrangeOwned(before, { first: false });
    // A changed graph is refused before the package menu opens: Escape does not close that menu, and its cleanup would
    // hold the Save until its deadline. After the ordering, wait until the redraw shows the same graph twice in a row;
    // the first Save spends that time in its file dialog.
    const settled = Math.min(deadline, Date.now() + (arranged ? 8000 : 0));
    for (let equal = 0; equal < (arranged ? 2 : 1);) {
      equal = await packageCheckpoint().then(current => same(current, before), () => false) ? equal + 1 : 0;
      ensureDeadline();
      if (!equal && Date.now() >= settled) throw Error('Package changed after save preflight');
      if (arranged && equal < 2) await wait(150);
    }
    saveStage = 'open_save_menu';
    const button = nativeSaveButton();
    transientDialog = true;
    if (!await button.isVisible() && !await resolve('packages.save_as', {}, {cardinality:'zeroOrOne', stable:false})) {
      const menu = await resolve('packages.menu');
      await interact(timeout => menu.click({timeout}));
    }
    saveStage = 'verify_before_save';
    const staged = await packageCheckpoint();
    if (!same(staged, before)) throw Error('Package changed after save preflight');
    if (await button.count() !== 1 || !await button.isVisible() || !await button.isEnabled())
      throw Error('Native Save control unavailable for the prepared package');
    await captureSaveGraph();
    await read();
    if (task.quit_package) await packageIdentity(task.quit_package);
    saveStage = 'submit_save';
    await armSaveVersion(before.path);
    await interact(timeout => button.click({timeout}), true);
    record('save_requested', {path:before.path, mode:'current'});
    saveStage = 'wait_save_result';
    const assertNoSaveDialog = async () => {
      for (const selector of ['message.text', 'message.error', 'file_dialog.file_name']) {
        if (await resolve(selector, {}, {cardinality:'zeroOrOne', stable:false}))
          throw Error('Native Save opened an unexpected dialog');
      }
    };
    await poll(async () => {
      await assertNoSaveDialog();
      return !await button.isVisible();
    });
    await waitForNoMask(60000);
    await takeSaveVersion();
    saveStage = 'readback';
    const cleanDeadline = Math.min(deadline, Date.now()+5000);
    if (await read(cleanDeadline, Math.min(deadline, cleanDeadline+500)) !== false)
      throw Error('Native Save did not clear the modified state');
    await assertNoSaveDialog();
    record('save_flow_completed', {path:before.path, mode:'current'});
    return verifyOpenCheckpoint(before, before.continuations);
  };
  const runPackageSaveAs = async ({ keepOpen = false } = {}) => {
    const before = await packageCheckpoint();
    if (before.package_identity.running)
      throw new Error('Cannot save the package while a process is running or its nodes are locked. Wait for the process to finish or stop it before requesting a new Save. No save request was sent.');
    if (task.checkpoint && !same(before, task.checkpoint)) throw new Error('Package changed after save preflight');
    if (before.package_identity.read_only && normalizeStoredPath(before.package_identity.path) === before.path)
      throw new Error('The active package is read-only. Save a copy to an explicitly different package path.');
    const binding = task.storage_binding;
    if (keepOpen && binding && normalizeStoredPath(before.package_identity.path) === before.path) {
      const workflowIds = before.continuations.filter(item => item.document_id === binding.document_id)
        .map(item => item.workflow_ref.workflow_id);
      if (workflowIds.length) return saveCurrentCheckpoint(before, workflowIds);
    }
    // Another name rebuilds the navigation of the open scheme, and a reopened package shows the root one.
    if (before.package_identity.submodel)
      throw new Error('A submodel is open: from here the package '
        + (normalizeStoredPath(before.package_identity.path) === before.path
          ? 'can only be saved in place, with package.save_checkpoint to its current path. To reopen it, first' : 'cannot get another name. First')
        + ' leave the submodel with dock_prepare(intent:"existing_workflow", graph_navigation:{direction:"leave"}). No save request was sent.');
    // Closing the package loses its calculated outputs: too much for a draft nobody asked for.
    const normalizeRest = task.autosave !== true && before.package_identity.rest_reference === true
      && ['packages.close','packages.open'].every(symbol => task.action.selector_symbols.includes(symbol));
    const continuationsBefore = await packageContinuations(before.workflow_ref);
    if (normalizeRest && !continuationsBefore.length) throw Error('Saved workflow continuation unavailable before Save');
    if((!keepOpen||normalizeRest)&&continuationsBefore.length&&(!Array.isArray(before.package_identity.native_nodes)
      ||before.package_identity.native_nodes.some(n=>typeof n[0]!=='string'||!n[0])
      ||new Set(before.package_identity.native_nodes.map(n=>n[0])).size!==before.package_identity.native_nodes.length))
      throw Error('Saved workflow native identities unavailable before Save');
    await arrangeOwned(before, { first: normalizeStoredPath(before.package_identity.path) === null });
    ensureDeadline();
    const click = async (symbol, effect = false) => interact(timeout => resolve(symbol).then(item => item.click({ timeout })), effect);
    const submit = async symbol => {
      if (!task.quit_package) return click(symbol, true);
      const control = await resolve(symbol);
      await packageIdentity(task.quit_package);
      return interact(timeout => control.click({ timeout }), true);
    };
    transientDialog = true;
    saveStage = 'open_save_menu';
    if (!(await resolve('packages.save_as', {}, { cardinality: 'zeroOrOne' }))) await click('packages.menu');
    saveStage = 'open_save_dialog';
    await click('packages.save_as');
    saveStage = 'wait_save_dialog';
    const input = await poll(() => resolve('file_dialog.file_name', {}, { cardinality: 'zeroOrOne', stable: false }));
    saveStage = 'stage_filename';
    await writeFileName(input, before.path);
    // Keep the original graph; inspect it after staging the dialog, beyond the
    // layout repaint, and before the gesture that writes the package.
    saveStage = 'verify_before_save';
    const staged = await packageCheckpoint();
    if (staged.package_identity.running)
      throw new Error('Cannot save the package while a process is running or its nodes are locked. No save request was sent.');
    if (!same(staged, before)) throw Error('Package changed after save preflight');
    await captureSaveGraph();
    saveStage = 'submit_save';
    await armSaveVersion(before.path);
    await submit('file_dialog.confirm');
    record('save_requested', { path: before.path });
    saveStage = 'wait_save_result';
    const expectedConflict = '"' + before.path + '" уже существует. Вы хотите заменить его?';
    const saved = await poll(async () => {
      const message = await resolve('message.text', {}, { cardinality: 'zeroOrOne', stable: false });
      if (message) {
        const text = (await message.innerText()).trim();
        if (text !== expectedConflict) throw new Error('Save confirmation does not match the exact destination');
        record('save_conflict_observed', { path: before.path, message: text });
        return 'conflict';
      }
      const errorMessage = await resolve('message.error', {}, { cardinality: 'zeroOrOne', stable: false });
      if (errorMessage) throw new Error((await errorMessage.innerText()).slice(0, 500));
      const dialog = await resolve('file_dialog.file_name', {}, { cardinality: 'zeroOrOne', stable: false });
      const masks = await visible(page.locator('.bg-mask-message'));
      return !dialog && !masks.length ? 'saved' : null;
    });
    if (saved === 'conflict') {
      saveStage = 'confirm_overwrite';
      const message = await resolve('message.text', {}, { stable: false });
      if ((await message.innerText()).trim() !== expectedConflict) throw new Error('Save confirmation changed before answer');
      const yes = await resolve('message.yes', {}, { stable: false });
      const noButton = await resolve('message.no', {}, { stable: false });
      if ((await yes.innerText()).trim() !== 'Да' || (await noButton.innerText()).trim() !== 'Нет')
        throw new Error('Save confirmation answer labels differ');
      if (task.parameters.conflict_policy === 'replace') {
        await captureSaveGraph();
        await submit('message.yes');
        record('overwrite_confirmed');
      } else {
        const no = await resolve('message.no', {}, { cardinality: 'zeroOrOne', stable: false });
        if (!no) return result('AMBIGUOUS', { path: before.path, reason: 'overwrite cancellation is unavailable' });
        await interact(timeout => no.click({ timeout }));
        record('conflict_rejected');
        return result('NOT_APPLIED', { path: before.path, conflict: true });
      }
    }
    saveStage = 'wait_save_result';
    await waitForNoMask(60000);
    await poll(async () => !(await resolve('file_dialog.file_name', {}, { cardinality: 'zeroOrOne', stable: false })));
    const errorMessage = await resolve('message.error', {}, { cardinality: 'zeroOrOne', stable: false });
    if (errorMessage) throw new Error((await errorMessage.innerText()).slice(0, 500));
    // Both save modes await the native Save As completion before a menu click.
    // Its handler awaits DoSavePackage before hiding the menu; clicking earlier
    // can toggle that still-visible menu closed instead of opening Close.
    await poll(async () => !(await resolve('packages.save_as', {}, { cardinality: 'zeroOrOne', stable: false })));
    const saveError = await resolve('message.error', {}, { cardinality: 'zeroOrOne', stable: false });
    if (saveError) throw new Error((await saveError.innerText()).slice(0, 500));
    await takeSaveVersion();
    record('save_flow_completed', { path: before.path });
    const normalizationStarted = Date.now();
    if (keepOpen && !normalizeRest) return verifyOpenCheckpoint(before, continuationsBefore);
    saveStage = 'close_saved_package';
    transientDialog = false;
    await click('packages.menu');
    await poll(() => resolve('packages.close', {}, { cardinality: 'zeroOrOne', stable: false }));
    record('package_close_command_ready');
    await click('packages.close', true);
    // Closing and reopening necessarily changes the selected tab identity.
    const closedTabTid = workflow.tab_tid;
    workflow = null;graphBinding=null;
    await poll(async () => {
      const unsaved = await resolve('message.text', {}, { cardinality: 'zeroOrOne', stable: false });
      if (unsaved && (await unsaved.innerText()).toLocaleLowerCase('ru').includes('сохранить изменения')) {
        transientDialog = true;
        throw new Error('Package remained dirty after save');
      }
      return await tid('', closedTabTid).count() === 0;
    });
    record('saved_package_closed');
    saveStage = 'reopen_saved_package';
    const previousTab=await resolve('workspace.active_tab', {}, {cardinality:'zeroOrOne',stable:false});
    const previousTabTid=previousTab?await previousTab.getAttribute('data-tid'):null;
    // Closing the package can remove its tab before the old Packages menu
    // finishes hiding. Wait for that transition before one new menu click.
    await poll(async () => !(await resolve('packages.open', {}, { cardinality: 'zeroOrOne', stable: false })));
    transientDialog = true;
    await click('packages.menu');
    await poll(() => resolve('packages.open', {}, { cardinality: 'zeroOrOne', stable: false }));
    record('package_open_command_ready');
    await click('packages.open');
    const openInput = await poll(() => resolve('file_dialog.file_name', {}, { cardinality: 'zeroOrOne', stable: false }));
    await writeFileName(openInput, before.path);
    await click('file_dialog.confirm', true);
    await poll(async () => {
      const errorMessage = await resolve('message.error', {}, { cardinality: 'zeroOrOne', stable: false });
      if (errorMessage) throw new Error((await errorMessage.innerText()).slice(0, 500));
      try {
        const graph=await resolve('workflow.graph', {}, { cardinality: 'zeroOrOne', stable: false });
        if(!graph)return null;
        // An older open package may remain visible while the requested file is
        // loading. Do not pin that intermediate workspace as the reopened one.
        const selectedTab=await resolve('workspace.active_tab', {}, {cardinality:'zeroOrOne',stable:false});
        if(previousTabTid&&selectedTab&&await selectedTab.getAttribute('data-tid')===previousTabTid){workflow=null;graphBinding=null;return null;}
        return graph;
      }
      catch (error) {
        if (/selected Loginom workspace tab|unknown identity/.test(error.message)) return null;
        throw error;
      }
    });
    await waitForNoMask(60000);
    transientDialog = false;
    saveStage = 'readback';
    const verified = await verifyReopenedPackage(before);
    // Keep the native relationship even if graph verification or normalization
    // subsequently remains ambiguous. It authorizes no action until another Save.
    if(continuationsBefore.length)try { await bindSavedContinuations(before,continuationsBefore,'remember'); }
    catch { record('saved_reopen_binding_refused'); }
    if (verified.status !== 'SUCCEEDED' || !continuationsBefore.length || !normalizeRest&&!task.storage_binding) return verified;
    let modifiedBefore = null, modifiedAfter = null, additionalSave = false;
    if (normalizeRest) saveStage = 'normalize_reopened_package';
    if(normalizeRest)try {
      const binding = task.storage_binding;
      if (!binding) throw Error('REST package normalization requires its prepared session storage identity');
      const read = async (cleanDeadline, confirmationDeadline) => (await page.evaluate(readSavedState, {
        sessionId: binding.session_id, documentId: binding.document_id, account: binding.loginom_account,
        packagePath: before.path, origin: binding.origin, loginomBuild, cleanDeadline, confirmationDeadline, restNormalization: true,
      })).modified;
      modifiedBefore = await read();
      modifiedAfter = modifiedBefore;
      if (modifiedBefore) {
        await click('packages.menu');
        const button = nativeSaveButton();
        if (await button.count() !== 1 || !await button.isVisible() || !await button.isEnabled()
          || normalizeStoredPath((await packageIdentity()).path) !== before.path) throw Error('REST normalization Save owner changed');
        additionalSave = true;
        transientDialog = true;
        saveVersion = undefined;
        await armSaveVersion(before.path);
        await interact(timeout => button.click({ timeout }), true);
        await poll(async () => !await button.isVisible());
        await waitForNoMask(60000);
        await takeSaveVersion();
        transientDialog = false;
        ensureDeadline();
        // Poll and confirm within the same budget, leaving five seconds for binding.
        const bindingReserveStart = deadline - 5000;
        const cleanDeadline = Math.min(bindingReserveStart, Date.now() + 5000);
        modifiedAfter = await read(cleanDeadline, Math.min(bindingReserveStart, cleanDeadline + 500));
      }
      if (modifiedAfter !== false) throw Error('REST_PACKAGE_NORMALIZATION_STILL_MODIFIED: package is still modified after the one additional Save; no retry was sent');
      if (additionalSave) await ensureReady();
      ensureDeadline();
    } finally {
      record('rest_package_normalization', { path: before.path, modified_before: modifiedBefore,
        modified_after: modifiedAfter, additional_save: additionalSave,
        started_at_ms: normalizationStarted, finished_at_ms: Date.now(), duration_ms: Date.now() - normalizationStarted });
    }
    // Only our verified Save roundtrip may replace native objects behind an
    // issued logical workflow. Node GUID/type and complete graph checks above
    // preserve source ownership; subsequent operations still observe fresh links.
    saveStage = 'readback';
    const continuations=await bindSavedContinuations(before,continuationsBefore,'rebind',
      {restNormalization:normalizeRest,redrawDeadline:additionalSave?Math.min(deadline,Date.now()+5000):0});
    record('save_continuations_observed',{continuations,reopened:true,native_identity_verified:true});
    if(normalizeRest)record('postcondition_verified', { proof: 'rest_package_normalized', package_path: before.path });
    return keepOpen ? result('SUCCEEDED', { ...verified.output, workflow_preserved: false, save_completed: true,
      persisted_content_verified: false, workflow_continuations: continuations }) : verified;
  };
  const reconcilePackageSave = async () => {
    const before = task.checkpoint, receipt = task.save_receipt, binding = task.storage_binding;
    effectPossible = receipt?.effect_possible === true;
    const expiredStage = receipt?.output?.save_deadline?.last_stage;
    const expired = !!expiredStage && expiredStage !== 'cleanup';
    if (receipt?.effect_possible === false && expired) {
      if (!await saveWindowIsQuiet() || !same(await packageCheckpoint(), before) || !await saveWindowIsQuiet())
        return result('AMBIGUOUS');
      ensureDeadline();
      phase = 'verified';
      record('save_cleanup_verified');
      return result('NOT_APPLIED', receipt.output, receipt.error);
    }
    if (!binding || receipt?.status !== 'AMBIGUOUS' || receipt.effect_possible !== true
        || !receipt.trace?.some(e => e.event === 'save_requested' && e.path === before?.path)
        || !before?.continuations?.length || !Array.isArray(before.package_identity.native_nodes)
        || before.package_identity.native_nodes.some(n => typeof n[0] !== 'string' || !n[0])
        || new Set(before.package_identity.native_nodes.map(n => n[0])).size !== before.package_identity.native_nodes.length)
      return result('AMBIGUOUS', {}, { code: 'SAVE_RECEIPT_MISSING', message: 'The original Save request and native workflow proof are required; no Save was repeated' });
    const readOptions = { sessionId: binding.session_id, documentId: binding.document_id, account: binding.loginom_account,
      packagePath: before.path, origin: binding.origin, loginomBuild: binding.loginom_build, saveOwnerId: task.save_owner_id };
    const verifySaveOwner = () => page.evaluate(readSavedState, { ...readOptions, checkSaveOwnerOnly: true });
    await verifySaveOwner();
    const unsettledUI = () => result('AMBIGUOUS', {}, { code: 'SAVE_UI_UNSETTLED', message: 'The original Save UI is still open; no Save was repeated' });
    if (expired && !await saveWindowIsQuiet()) return unsettledUI();
    // Only this admitted Save may replace the tab/native objects. Reuse the
    // normal Save As proof before rebinding any previously issued identities.
    workflow = null; graphBinding = null;
    const prefix = await ensureReady(), actual = await packageIdentity(), captured = await ownedGraph(prefix, true), graph = captured.snapshot;
    const pathMatches = normalizeStoredPath(actual.path) === before.path;
    before.graph = withoutIdleControls(before.graph, graph);
    const captions = same(graph, before.graph) ? [] : reopenedCaptionChanges(before, captured, actual.native_nodes);
    const graphMatches = !!captions && same(actual.native_nodes, before.package_identity.native_nodes);
    record('save_result_observed', { requested_path: before.path, actual_path: normalizeStoredPath(actual.path),
      path_matches: pathMatches, graph_matches: graphMatches });
    if (!pathMatches || !graphMatches) {
      await verifySaveOwner();
      phase = 'verified';
      return result('NOT_APPLIED', { reason: 'Saved destination or graph does not match the original request' },
        { code: 'SAVE_RESULT_MISMATCH', message: 'The saved result does not match the original request. Do not repeat this Save.' });
    }
    if (captions.length) {
      // D49: the same caption tolerance as a completed Save; later checks use this graph.
      record('reopened_node_captions_changed', { captions });
      Object.assign(before, { graph, graph_bound_node_keys: captured.bound_node_keys });
    }
    if (await resolve('file_dialog.file_name', {}, { cardinality: 'zeroOrOne', stable: false })
        || await resolve('message.text', {}, { cardinality: 'zeroOrOne', stable: false })
        || await resolve('message.error', {}, { cardinality: 'zeroOrOne', stable: false }))
      return unsettledUI();
    const state = await page.evaluate(readSavedState, readOptions);
    if (state.modified !== false)
      return result('AMBIGUOUS', {}, { code: 'SAVE_RESULT_UNVERIFIED', message: 'The package still has unsaved changes; no Save was repeated' });
    if (!same(await graphSnapshot(prefix), before.graph)) throw Error('Saved graph changed during reconciliation');
    if (expired && !await saveWindowIsQuiet()) return unsettledUI();
    await verifySaveOwner();
    const reopened = workflow.tab_tid !== before.workflow_ref.tab_tid;
    let continuations = await bindSavedContinuations(before, before.continuations, 'reconcile', {deferNavigationChange:!reopened});
    if (!reopened && continuations.some(c => !same(c.previous_workflow_ref.navigation_path, c.workflow_ref.navigation_path))) {
      // The saved caption can precede the native NavigationBar key rebuild.
      // Settle it through the same owned UI transition as ordinary Save before
      // a variable wizard returns to the graph and rebuilds those keys itself.
      await refreshSavedNavigation(continuations[0]);
      await ensureReady();
      await verifyRefreshedSavedGraph(before);
      continuations = await bindSavedContinuations(before, before.continuations, 'reconcile');
    }
    await verifySaveOwner();
    record('save_continuations_observed', { continuations, reopened, native_identity_verified: true });
    phase = 'verified'; effectPossible = true;
    record('postcondition_verified', { proof: 'save_receipt_and_unmodified_native_package', package_path: before.path, reopened });
    const output = { package_ref: { kind: 'package', path: before.path, active_identity: before.path }, reopened };
    return result('SUCCEEDED', task.handler === 'packageSaveCheckpoint'
      ? { ...output, workflow_preserved: !reopened, save_completed: true, persisted_content_verified: false, workflow_continuations: continuations }
      : output);
  };
  const observe = async () => {
    const prefix = await ensureReady();
    const captured=await ownedGraph(prefix),labels=captured.nodes.map(node=>node.label);
    const nodes = [];
    for (const label of labels) {
      const locator = await resolve('workflow.node', { node_label: label }, { stable: false,graphCapture:captured });
      const nodePorts = [];
      for (const portTid of captured.nodes.find(node=>node.label===label).ports) {
        const owner=captured.container;
        const locator = owner.locator(`[data-tid=${cssString(portTid)}]`);
        if (await locator.count() !== 1) throw new Error('Observed port has ambiguous identity');
        nodePorts.push({ tid: portTid, bounding_box: await locator.boundingBox() });
      }
      nodes.push({ node_ref: nodeRef(label), bounding_box: await locator.boundingBox(), ports: nodePorts });
    }
    const tab = await resolve('workspace.active_tab', {}, { stable: false });
    const workarea = await (await resolve('workflow.workarea', {}, { stable: false })).boundingBox();
    const observedPackage = await packageIdentity();
    return result('SUCCEEDED', { authenticated: true, loginom_build: loginomBuild, workflow_ref: { ...workflow },
      active_identity: (await tab.innerText()).trim(), package_identity: { path: normalizeStoredPath(observedPackage.path), name: observedPackage.name },
      nodes, links: captured.links, workarea });
  };
  return (async () => {
    record('action_started', { capability: task.action.capability, mode: task.mode ?? 'apply' });
    const handlers = {
      nodeAdd: { prepare: nodeCheckpoint, apply: runNodeAdd, reconcile: () => reconcileNode(task.checkpoint) },
      linkCreate: { prepare: linkCheckpoint, apply: runLinkCreate, reconcile: () => reconcileLink(task.checkpoint), recover_link: recoverLink },
      packageSaveCheckpoint: { prepare: packageCheckpoint, apply: () => runPackageSaveAs({ keepOpen: true }),
        reconcile: reconcilePackageSave },
      packageSaveAs: { prepare: packageCheckpoint, apply: runPackageSaveAs,
        reconcile: reconcilePackageSave },
    };
    let outcome, saveTimeout;
    try {
      const handler = handlers[task.handler];
      if (!handler) throw new Error('Unknown local capability handler');
      if (task.mode === 'observe') outcome = await observe();
      else if (task.mode === 'prepare') {
        const checkpoint = await handler.prepare();
        phase = 'prepared';
        outcome = { ...result('NOT_APPLIED'), checkpoint };
      } else if (task.mode === 'reconcile') {
        phase = 'reconciling';
        outcome = await handler.reconcile();
      } else if (task.mode === 'recover_link') {
        if (!handler.recover_link) throw new Error('Recovery is unavailable for this handler');
        outcome = await handler.recover_link();
      } else if (!task.mode || task.mode === 'apply') outcome = await handler.apply();
      else throw new Error('Unknown capability execution mode');
    } catch (error) {
      record('action_failed', { phase, effect_possible: effectPossible, message: safeMessage(error) });
      outcome = result(effectPossible || task.mode === 'reconcile' ? 'AMBIGUOUS' : 'FAILED', {}, { code: 'CAPABILITY_ERROR', message: safeMessage(error) });
      if (saveMutation && !remaining()) {
        saveTimeout = await captureSaveDeadline(saveStage,
          transientDialog && trace.some(entry => entry.event === 'save_requested'));
      }
    } finally {
      const cleanup = async (name, operation) => {
        try { if (await operation() !== false) record('cleanup_completed', { resource: name }); }
        catch (error) {
          const cleanupError = { code: 'CLEANUP_FAILED', message: safeMessage(error) };
          record('cleanup_failed', { resource: name, ...cleanupError });
          // Keep Loginom's Save refusal visible even when dismissing its dialog
          // exhausts the deadline. Neither observation is a save receipt.
          outcome = savingPackage && outcome.error
            ? { ...outcome, status: 'AMBIGUOUS', output: { ...outcome.output, cleanup_error: { resource: name, ...cleanupError } } }
            : result('AMBIGUOUS', {}, cleanupError);
          if (saveMutation && !saveTimeout && !remaining()) saveTimeout = await captureSaveDeadline('cleanup');
        }
      };
      if (mouseHeld) await cleanup('mouse', () => page.mouse.up());
      if (transientEditor) await cleanup('rename_editor', async () => {
        if (await transientEditor.isVisible()) await transientEditor.press('Escape', { timeout: 3000 });
      });
      if (transientDialog) await cleanup('transient_dialog', async () => {
        if (saveTimeout ? saveTimeout.reconnect : savingPackage && await readSaveReconnectPrompt()) {
          // Escape answers No to this native prompt and logs out the account.
          // Leave it to the original-session guard on the next inspection.
          outcome.output.connection_recovery_pending = true;
          record('cleanup_deferred', { resource: 'connection_recovery' });
          return false;
        }
        if (saveTimeout) {
          record('cleanup_deferred', { resource: 'transient_dialog', reason: 'save_deadline' });
          return false;
        }
        await page.keyboard.press('Escape');
        if (savingPackage) {
          await poll(async () => !(await resolve('file_dialog.file_name', {}, { cardinality: 'zeroOrOne', stable: false }))
            && !(await resolve('message.text', {}, { cardinality: 'zeroOrOne', stable: false }))
            && !(await resolve('packages.save_as', {}, { cardinality: 'zeroOrOne', stable: false })));
        }
      });
      if (restoreViewport) await cleanup('viewport', restoreViewport);
      if (versionArmed) {
        const abandoned = await observeSaveVersion('cancel');
        if (abandoned?.pendingRelease) saveVersion = abandoned;
      }
    }
    outcome.cleanup_complete = !trace.some(entry => ['cleanup_failed', 'cleanup_deferred'].includes(entry.event));
    if (saveTimeout) outcome.output.save_deadline = saveTimeout.details;
    if (saveGraph !== undefined && task.receipt_namespace) outcome.private_save_graph = saveGraph;
    if (saveVersion) outcome.private_save_version = saveVersion;
    return outcome;
  })();
}

export function makeCapabilityCode(action, selectors, parameters, options = {}) {
  if(action.effect?.destination_policy==='session_storage'){
    const binding=options.storage_binding;
    if(!binding || !binding.document_id || !binding.loginom_account)throw Error('Session storage is not prepared');
    const {sharedPackageDestination, ...capabilityOptions} = options;
    const shared = action.action_key === 'package.save_as' && typeof sharedPackageDestination === 'string'
      && sharedPackageDestination === parameters.path && sharedPackageDestination.startsWith('/common/');
    const directories = shared ? {...binding.directories, packages:'/common'} : binding.directories;
    options={...capabilityOptions,storage_destination:requireStorageDestination(parameters.path,directories,'packages')};
  }
  const {node_target_graph_reader:readNodeTargetGraph,...serializableOptions}=options;
  if(readNodeTargetGraph!==undefined&&(typeof readNodeTargetGraph!=='function'||!options.node_target_context))throw Error('Internal node graph reader requires a bound context');
  const handler = requireCapability(action).handler;
  const allowedSelectors = Object.fromEntries(action.selector_symbols.map(symbol => [symbol, selectors.get(symbol)]));
  const task = { action: structuredClone(action), selectors: structuredClone(allowedSelectors), parameters: structuredClone(parameters), ...structuredClone(serializableOptions), handler,
    ...(['packageSaveAs','packageSaveCheckpoint'].includes(handler) ? { arrangement_selector: structuredClone(arrangementSelector),
      normalization_selector: structuredClone(selectorCatalog.native_rest_save) } : {}) };
  const body = `(${browserCapability.toString()})(page, ${JSON.stringify(task)}, ${readNodeTargetGraph?readNodeTargetGraph.toString():'undefined'}, ${rebindNodeTargetLinkEpochs.toString()}, ${readNodeTargetLinkValidation.toString()}, ${normalizeVariablesToTableLinkGraph.toString()}, ${readSavedPackageState.toString()}, ${readSaveGraph.toString()}, ${readNodeTargetGraph?samePlacementGraph.toString():'undefined'}, ${['packageSaveAs','packageSaveCheckpoint'].includes(handler)?nativeSaveVersionReaderCode():'undefined'})`;
  return ['apply', 'recover_link'].includes(task.mode) && task.receipt_namespace
    ? withBrowserReceipt(body, task) : `async (page) => ${body}`;
}

// The receipt lives on the Playwright Page in the local browser server, outside
// the web application's JS world. Losing an MCP response does not lose proof
// that this exact operation finished its finally/cleanup block.
function browserReceipt(page, task, perform, verifyRetained, captureDraft) {
  const symbol = Symbol.for('loginom-dock.operation-receipts.v1');
  const ledger = page[symbol] ??= new Map();
  const key = task.receipt_namespace + '/' + (task.receipt_id ?? task.operation_id);
  // Kept as text: an object would keep the vm context of its call, with the whole program, for as long as the receipt lives.
  const saved = ledger.get(key), previous = saved && JSON.parse(saved);
  const envelope = (state, output = {}) => ({ status: 'SUCCEEDED', action_key: 'operation.inspect', action_revision: '1',
    operation_id: task.operation_id, phase: 'observed', effect_possible: false, output: { state, ...output }, error: null, trace: [] });
  if (task.receipt_read) {
    if (!previous) return envelope('missing');
    if (previous.signature !== task.receipt_signature) return envelope('identity_mismatch');
    return envelope(previous.state, previous.outcome ? { receipt: previous.outcome } : {});
  }
  if (previous) {
    if (previous.signature !== task.receipt_signature) throw new Error('Browser operation receipt identity mismatch');
    if (previous.state === 'completed') return previous.outcome;
    throw new Error('Browser operation already started; inspect its receipt before retrying');
  }
  for (const [oldKey, value] of ledger) {
    if (ledger.size < 128) break;
    if (value.startsWith('{"state":"completed"') && oldKey !== key) ledger.delete(oldKey);
  }
  if (ledger.size >= 128) throw new Error('Browser receipt capacity reached');
  const keep = (state, outcome) => { ledger.set(key, JSON.stringify({ state, signature: task.receipt_signature, outcome })); };
  keep('running');
  return (async () => {
    const guardKey=Symbol.for('loginom-dock.retained-step-gesture.v1');
    const proof=task.retained_step??task.release_draft;
    const guard=proof&&(async()=>{
      const checked=await page.evaluate(verifyRetained,proof.ticket).catch(()=>false);
      return task.release_draft&&checked!==true?'RETAINED_DRAFT_CHANGED':checked;
    });
    let outcome;
    try {
      const checked=guard?await guard():true;
      if(checked!==true){
        outcome={status:'NOT_APPLIED',action_key:proof.action_key,action_revision:'1',
          operation_id:task.receipt_id,phase:'preconditions',effect_possible:false,cleanup_complete:true,output:{},trace:[],
          error:{code:checked==='RETAINED_DRAFT_CHANGED'?checked:'RETAINED_STEP_CHANGED',
            message:'The checked Loginom window or draft changed before continuation'}};
      }else{
        if(guard)page[guardKey]=guard;
        try{outcome=await perform();}
        finally{if(guard)delete page[guardKey];}
        if(captureDraft)await captureDraft(page,task.retained_workspace,outcome,key).catch(()=>{});
      }
      keep('completed', outcome);
      return outcome;
    }
    catch (error) { keep('unknown', outcome); throw error; }
  })();
}
export function withBrowserReceipt(body, options) {
  const guard=options.retained_step?verifyRetainedStep.toString():options.release_draft?verifyRetainedDraft.toString():'undefined';
  const capture=options.retained_workspace&&!options.receipt_read?retainedDraftCaptureCode():'undefined';
  return `async (page) => (${browserReceipt.toString()})(page, ${JSON.stringify(options)}, () => ${body}, ${guard}, ${capture})`;
}

export function parseCapabilityResult(response,{redactor}={}) {
  if (response?.isError) {
    const details=browserFailureDetails(response);
    // Keep the original cause private while callers retain the fixed public
    // refusal. Mask before bounding so a cut cannot expose a secret prefix.
    const message=(response.content??[]).filter(block=>block.type==='text'&&typeof block.text==='string')
      .map(block=>block.text.replace(/(?:^|\n)### Ran Playwright code\n[\s\S]*?(?=\n### |$)/g,'')).join('\n');
    throw Object.assign(new Error('Pinned browser capability call failed ['+browserFailureCategory(response)+']'+(details?' ('+details+')':''),
      {cause:new Error(Buffer.from(technicalText(redactor,message)).subarray(0,2048).toString().replace(/�$/, ''))}),{code:browserFailureCategory(response)});
  }
  for (const block of response?.content ?? []) {
    if (block.type !== 'text') continue;
    const match = block.text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/);
    const source = match?.[1] ?? block.text;
    try { return assertActionOutcome(JSON.parse(source)); } catch {}
  }
  const message=(response?.content??[]).filter(block=>block.type==='text'&&typeof block.text==='string')
    // Generated source can precede the modal state and exhaust the diagnostic
    // allowance. Retain browser feedback, never the echoed capability code.
    .map(block=>block.text.replace(/(?:^|\n)### Ran Playwright code\n[\s\S]*?(?=\n### |$)/g,'')).join('\n');
  const error=new Error('Pinned browser capability returned no typed result',
    {cause:new Error(Buffer.from(technicalText(redactor,message)).subarray(0,2048).toString().replace(/�$/, ''))});
  if(browserFailureCategory(response)==='UPLOAD_DEBUG_DIALOG')error.code='UPLOAD_DEBUG_DIALOG';
  throw error;
}

export function createActionRuntime({ pinned, execute, artifactStore, allowCandidate = false, onRecord = async () => {}, redactor, now = Date.now, targetBuild = pinned?.compatibility?.loginom_build, targetOrigin, retainedWorkspace, personTouched, getNodeContractPins = () => pinned.pins, nodeTargetAdapterFactory = createNodeTargetBrowserAdapter,
  javascriptSourceAdapterFactory = createJavascriptManagedSourceAdapter,
  nodeApplyHandlers = new Map(), nodeApplyDriverFactory, getStorageBinding = () => null, getPreparationReceipt = () => null,
  browserRecovery = false, probePreparedPage, reopenNodePackage, cacheDirectory, serverSourceCache = true, receiptSequence, protectOperation, nodeOutputRedactor, nodeOutputPages, lastLoginomReply, provenLoss, closeLostWorkspace }) {
  if (!pinned?.actions || !pinned?.selectors) throw new Error('A verified pinned action catalog is required');
  const downloadDirectory=cacheDirectory&&browserDownloadsPath(dirname(cacheDirectory));
  let nextNodeOutputRead=0;
  let nodeOutputCleanupUnconfirmed;
  const executeBrowser=execute;
  execute=async(...args)=>{
    let result;
    try{result=await executeBrowser(...args);}
    catch(error){
      // Export and delivery callers can replace the exception during recovery.
      // Persist its cause here while the original transport error still exists.
      if(args[0].includes('async function browserArtifactDownload('))try{
        await onRecord({phase:'browser_capability_failed',cause:operationFailureDiagnostic(error,{downloadCause:true,redactor})});
      }catch{}
      throw error;
    }
    const diagnostics=[];
    const consume=value=>{
      if(!value||typeof value!=='object')return;
      if((value.event==='download_browser_failure'||value.reason==='save_failed')&&Object.hasOwn(value,'private_download')){
        const cause=value.private_download;delete value.private_download;
        const storageFailure=downloadStorageFailure({code:cause?.save_error_code});
        if(storageFailure)value.storage_failure=storageFailure;
        diagnostics.push({phase:'download_browser_diagnostic',operation_id:cause?.operation_id,step:value.step,
          cause:downloadFailureDiagnostic(cause,redactor)});
      }
      // Receipt inspection can return an earlier download nested in output.
      for(const child of Object.values(value))consume(child);
    };
    consume(result);
    for(const diagnostic of diagnostics)try{await onRecord(diagnostic);}catch{}
    return result;
  };
  const connection=createConnectionWatch({execute,lastReply:lastLoginomReply,provenLoss,now});
  // An operation that stopped because Loginom could not be reached says exactly that, and what to do.
  const withConnectionLoss=async(result,operationId,known)=>{
    if(result?.status==='SUCCEEDED')return result;
    let state=known??await connection.look();
    const outage=connection.outageSince(operations.get(operationId)?.startedAt??Infinity);
    // After an outage the window may answer without the original session, as its sign-in page does: ask the guard.
    if(state==='here'&&outage)state=await connection.look({force:true});
    const said=(code,message)=>({...result,error:{code,message,cause:{code:result.error?.code??null,message:String(result.error?.message??'').slice(0,300)}}});
    const recover=instruction=>({tool:'dock_operation_recover',arguments:{operation_id:operationId,strategy:'abandon_operation'},required_fields:['recovery_operation_id'],instruction});
    const open=result.status==='AMBIGUOUS'||!!(result.pending_phase??result.output?.pending_phase);
    if(state==='gone')return {...said('LOGINOM_SESSION_LOST',sessionLostText),next_step:!open?{tool:'dock_prepare',instruction:'It names the saved package to open.'}
      :recover('The scheme that was not saved no longer exists. dock_operation_recover with a NEW recovery_operation_id closes this step and names the saved package to open.')};
    if(state!=='lost')return outage?said('LOGINOM_CONNECTION_LOST',connectionBackText(outage)):result;
    return {...said('LOGINOM_CONNECTION_LOST',connectionLostText(connection.since())),
      next_step:open?recover('Tell the user the sentence of this error. Do not start other work in Loginom. dock_operation_recover with a NEW recovery_operation_id waits up to a minute for the connection, restores the session and releases this step from what the scheme shows; repeat it later while the connection is away. Then read the scheme before you go on.')
        :{tool:'dock_workspace_observe',instruction:'Tell the user the sentence of this error. Nothing of this request was applied. Try dock_workspace_observe in a minute; when it answers from Loginom again, repeat the request with a NEW operation_id.'}};
  };
  let pending = null;
  const settlePending = operation => {
    if(pending!==operation)return;
    pending=null;
    operation.endProtection?.();
  };
  let running = false;
  const operations = new Map();
  // 6б (owner decision 15.12, A12): a draft is laid out only at its first Save and only if no
  // node apply of the current package asked for an explicit target.position. The bridge clears
  // this when it creates a draft or opens a package (notePackageChange).
  let explicitPositions = false, packageEpoch = 0;
  // The agent inserted a node into a chain and the new link runs backward (D76): the next Save lets Loginom order the
  // nodes again, in the agent's own draft or in the agent copy of a package. So does one after the product's own Save.
  let backwardLinks = false, agentCopyOpen = false;
  const auxiliary = new Map();
  const observations = createObservationPages();
  const serverSources=createServerSourceRegistry({getBinding:getStorageBinding});
  const currentSource=ref=>{
    const source=serverSources.peek(ref);
    if(JSON.stringify(source.binding)!==JSON.stringify(getStorageBinding()))throw Error('LOGINOM_FILE_CHANGED: storage source account or session changed');
    return source;
  };
  let storageNavigating=false;
  const waitDownloadConnection=async(call,{signal,deadline,operation_id})=>{
    let recorded=false;
    while(true){
      signal?.throwIfAborted();
      if(deadline!==undefined&&now()>=deadline)throw Error('LOGINOM_DOWNLOAD_DEADLINE');
      try{return await call();}catch(error){
        const diagnostic=operationFailureDiagnostic(error);
        // Only the existing guard's bounded, same-session recovery is retryable.
        // Identity loss, a missing job and unknown browser effects remain fatal.
        if(deadline===undefined||diagnostic.code!=='LOGINOM_DISCONNECTED'
          ||!['reason=dialog','reason=attempted','reason=awaiting_original_attempt'].includes(diagnostic.detail))throw error;
        if(!recorded){await onRecord({phase:'storage_download_connection_wait',operation_id,error:diagnostic,deadline_at:deadline});recorded=true;}
        await new Promise(resolve=>setTimeout(resolve,Math.min(250,Math.max(1,deadline-now()))));
      }
    }
  };
  const inspectServerSource=(ref,{signal,deadline,storageSession,operation_id}={})=>waitDownloadConnection(()=>serverSources.inspect(ref,options=>{
    signal?.throwIfAborted();const timeout=Math.min(35000,deadline===undefined?35000:deadline-now());
    if(timeout<=0)throw Error('LOGINOM_DOWNLOAD_DEADLINE');
    return execute(makeWorkspaceUiCode({mode:'observe',operation_id:randomUUID(),
      expected_origin:targetOrigin,expected_build:targetBuild,...options}),{signal,timeout,storageSession});
  }),{signal,deadline,operation_id}).catch(async error=>{
    if(operation_id)await onRecord({phase:'storage_download_failed',operation_id,error:operationFailureDiagnostic(error)});
    throw error;
  });
  const controlServerDownload=(operation_id,mode,options)=>execute(`async page=>(${browserServerDownloadControl.toString()})(page,${JSON.stringify({operation_id,mode})})`,{storageSession:'download-control',...options});
  const drainServerDownload=async(id,options={})=>{
    const cancelled=await controlServerDownload(id,'cancel',options);
    if(cancelled.status!=='SUCCEEDED'||cancelled.output?.state!=='settled')throw Error('Original browser download cleanup is unconfirmed');
    const released=await controlServerDownload(id,'release',options);
    if(released.status!=='SUCCEEDED')throw Error('Original browser download cleanup is unconfirmed');
  };
  const serverDownloads=cacheDirectory?createServerDownloadRegistry({directory:cacheDirectory,inspect:inspectServerSource,now,recover:drainServerDownload,
    navigationPending:id=>pending?.id===id,
    withSource:async(ref,{signal,onWorkflowReturn},read)=>{
      const source=currentSource(ref);
      requireServerDownloadFormat(source.path);
      if(!source.reopen)return read();
      return runtime.serverDownload({operation_id:randomUUID(),path:source.path},'dock_storage_source',{
        signal,downloadOperation:true,consume:read,onWorkflowReturn,
      });
    },
    download:async({source,path,operation_id,signal,deadline,onProgress})=>{
      const roots=await runtime.observe({scope:'roots',storageName:source.destination.slice(source.destination.lastIndexOf('/')+1)});
      const row=roots.output.ui.elements.find(e=>e.tid===roots.output.workflow_ref.prefix+';FileStorageForm;colName_'+storageTidSuffix(source.destination.slice(source.destination.lastIndexOf('/')+1)));
      if(!row)throw Error('LOGINOM_FILE_CHANGED');
      const observed=await runtime.observe({rootRef:row.ref,observationId:roots.output.observation_id});
      const snapshot=observations.get(observed.output.observation_id);
      const file=snapshot?.ui?.elements?.find(e=>e.storage_entry?.path===source.destination);
      if(!file)throw Error('LOGINOM_FILE_CHANGED');
      const options={operation_id,snapshot,file_ref:file.ref,artifact:{name:source.destination.slice(source.destination.lastIndexOf('/')+1)},
        server_source_binding:{...source,directory:source.destination.slice(0,source.destination.lastIndexOf('/'))},
        download_path:path,browser_downloads_path:downloadDirectory,
        deadline_at:deadline,expected_origin:targetOrigin,expected_build:targetBuild};
      signal.throwIfAborted();
      const code=makeServerSourceDownloadCode(options);
      let started;
      try{started=await execute(code,{signal,timeout:Math.max(1,deadline-now()),storageSession:'verify'});}
      catch(error){await onRecord({phase:'storage_download_failed',operation_id,error:operationFailureDiagnostic(error)});error.cleanupUnconfirmed=true;throw error;}
      await onRecord({phase:'storage_download_started',operation_id,outcome:started});
      if(started.status!=='SUCCEEDED'||started.output?.download_started!==true){
        const error=Error('LOGINOM_DOWNLOAD_FAILED');error.cleanupUnconfirmed=started.cleanup_complete!==true;
        error.details={reason:'browser_start_refused',code:/^[A-Z_]{1,80}$/.test(started.error?.code??'')?started.error.code:'UNKNOWN'};throw error;
      }
      let primary,connectionWaiting=false;
      try {
        while(true) {
          signal.throwIfAborted();
          if(now()>=deadline)throw Error('LOGINOM_DOWNLOAD_DEADLINE');
          let current;
          try{
            current=await controlServerDownload(operation_id,'status',
              {signal,timeout:Math.max(1,deadline-now()),storageSession:'verify'});
            connectionWaiting=false;
          }catch(error){
            const diagnostic=operationFailureDiagnostic(error);
            if(diagnostic.code!=='LOGINOM_DISCONNECTED'
              ||!['reason=dialog','reason=attempted','reason=awaiting_original_attempt'].includes(diagnostic.detail))throw error;
            if(!connectionWaiting)await onRecord({phase:'storage_download_connection_wait',operation_id,error:diagnostic,deadline_at:deadline});
            connectionWaiting=true;
            // Keep the normal recovery attempt even mid-transfer, but always
            // account for already received bytes while that attempt is pending.
            current=await controlServerDownload(operation_id,'status',{signal,timeout:Math.max(1,deadline-now())});
          }
          if(current.status!=='SUCCEEDED')throw Error('LOGINOM_DOWNLOAD_FAILED');
          onProgress(current.output.bytes);
          if(current.output.state==='settled'){
            if(current.output.outcome)await onRecord({phase:'storage_download_transfer',operation_id,outcome:current.output.outcome});
            if(current.output.failed||current.output.expired)throw Object.assign(Error(current.output.expired?'LOGINOM_DOWNLOAD_DEADLINE':'LOGINOM_DOWNLOAD_FAILED'),
              {details:current.output.failure??{reason:'browser_transfer_failed'}});
            break;
          }
          await new Promise(resolve=>setTimeout(resolve,250));
        }
      }catch(error){
        primary=error;await onRecord({phase:'storage_download_failed',operation_id,error:operationFailureDiagnostic(error)});throw error;
      }finally{
        try{await drainServerDownload(operation_id);}
        catch(error){
          await onRecord({phase:'storage_download_cleanup_failed',operation_id,error:operationFailureDiagnostic(error)});
          if(primary)primary.cleanupUnconfirmed=true;
          else{error.cleanupUnconfirmed=true;throw error;}
        }
      }
    } }):null;
  // Browser recovery lease: while set, only read-only facade calls run.
  let leased = null;
  let recoverySequence = 0;
  const recoveryReceipts = new Map();
  const recoveredSteps = new Map();
  const receiptNamespace = randomUUID();
  const checkId = id => { if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) throw new Error('A stable operation identifier is required'); };
  const fingerprint = (actionKey, parameters) => {
    const canonical = value => value && typeof value === 'object'
      ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    return createHash('sha256').update(JSON.stringify([actionKey, canonical(parameters)])).digest('hex');
  };
  const find = actionKey => {
    if (typeof actionKey !== 'string' || !actionKey.trim()) throw new Error('action_key is required');
    const action = pinned.actions.get(actionKey);
    if (!action) throw new Error(`Action ${actionKey} is not present in the pinned catalog`);
    requireCapability(action);
    const accepted = pinned.acceptanceVerified === true && pinned.pins?.catalogLifecycleStatus === 'production';
    if (action.status !== 'production' && !(action.status === 'candidate' && (allowCandidate || accepted))) {
      throw new Error(`Action ${actionKey} is not executable in this session (${action.status})`);
    }
    return action;
  };
  const failed = (operation, code, message, status = 'AMBIGUOUS') => ({ status,
    action_key: operation.action.action_key, action_revision: operation.action.revision,
    operation_id: operation.id, phase: 'unverified', effect_possible: status === 'AMBIGUOUS', output: {}, error: { code, message }, trace: [] });
  const receiptOptions = (operation, id, key, signature) => {
    const state=operation.nodeApply;
    operation.lastReceipt = { id, signature, action_key: key, operation_id: id };
    // D60: recent step references let a stopped release prove that no gesture after its own console menu right click changed the menu.
    operation.sourceCheck?.steps.add(key);
    (operation.stepKeys??=new Set()).add(key);
    operation.receiptTrail = [...operation.receiptTrail ?? [], operation.lastReceipt].slice(-24);
    return { receipt_namespace: receiptNamespace, receipt_id: id, receipt_signature: signature,
      ...(retainedWorkspace&&['ui.act','node.input_port.open.internal','node.output_port.open.internal'].includes(key)&&state?.node&&!operation.releaseDraftKey?{retained_workspace:{...retainedWorkspace,
        binding:{document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node}}}:{}),
      ...(operation.releaseDraftKey&&key==='ui.act'?{release_draft:{ticket:operation.releaseDraftKey,action_key:key}}:{}),
      ...(operation.retainedContinuation?{retained_step:{ticket:operation.retainedContinuation.ticket,action_key:key}}:{}) };
  };
  const saveStorageSession = (operation, mode) => ({ mode, saveId: receiptNamespace + '/' + operation.id });
  const invoke = async (operation, mode, { receiptId, stopSignal, ...options } = {}) => {
    if (operation.action.capability === 'node.configure_text_import.v1') {
      const result = (status, phase, output, error = null) => ({ status, phase, output, error,
        action_key: operation.action.action_key, action_revision: operation.action.revision,
        operation_id: operation.id, effect_possible: operation.nodeEffectPossible === true || operation.transportUncertain === true,
        cleanup_complete: operation.cleanupConfirmed === true, trace: [] });
      if (mode === 'prepare') {
        validateTextImportRequest(operation.parameters.settings);
        const transfer = operations.get(operation.parameters.source_transfer_operation_id);
        const proof = transfer?.outcome?.output?.server_copy_verification;
        if (transfer?.action.capability !== 'artifact.upload' || transfer.outcome?.status !== 'SUCCEEDED'
          || proof?.upload_completion_verified !== true || proof.destination !== operation.parameters.settings.source.source_path) {
          throw new Error('Text import requires the completed verified upload for its exact source path');
        }
        const raw = await execute(makeWorkspaceUiCode({ mode: 'observe', operation_id: operation.id,
          expected_origin: targetOrigin, expected_build: targetBuild }), { ...options, timeout: 35000 });
        const state = raw.output, node = operation.parameters.node_ref, owner = state?.wizard?.owner_context;
        if (raw.status !== 'SUCCEEDED' || JSON.stringify(state.workflow_ref) !== JSON.stringify(node.workflow_ref)
          || !state.dom_epoch?.document || state.wizard?.stage !== 'text_import_file' || owner?.status !== 'observed'
          || owner.node?.tid !== owner.path?.at(-3)?.tid + '>' + node.node_label) {
          throw new Error('Open the exact target text-import wizard at its source page before configuring it');
        }
        return { ...result('NOT_APPLIED', 'prepared', {}), checkpoint: { workflow_ref: state.workflow_ref,
          document_id: state.dom_epoch.document, owner: structuredClone(owner),
          source_transfer_operation_id: transfer.id, original_source: structuredClone(state.wizard.import_source) } };
      }
      if (mode === 'reconcile') {
        // A completed child receipt is never proof of the whole configuration.
        // Inspection cannot restart a partial wizard or click Done again.
        return { ...structuredClone(operation.outcome), cleanup_complete: operation.cleanupConfirmed === true,
          output: { ...structuredClone(operation.outcome?.output), partial_configuration: true, automatic_resume_available: false } };
      }
      if (mode !== 'apply') throw new Error('Unsupported text import procedure mode');
      operation.cleanupConfirmed = true;
      const channel = createNodeProcedure({ operation, execute, record: onRecord, targetOrigin, targetBuild, now, signal: stopSignal,
        wrapMutation: (code, reference) => {
          const receipt = receiptOptions(operation, reference.id, reference.action_key, reference.signature);
          return withBrowserReceipt('(' + code + ')(page)', { ...receipt, operation_id: reference.id });
        } });
      try {
        const configured = await configureTextImportDraft(channel, operation.parameters.settings, operation.checkpoint.owner);
        const outcome = result('SUCCEEDED', 'settings_verified', {
          node_ref: { ...operation.parameters.node_ref, node_label: configured.node_label },
          settings_readback_verified: true, package_saved: false, execution_started: false, internal_steps: channel.steps });
        outcome.trace.push({ event: 'postcondition_verified', proof: 'text_import_settings_roundtrip', internal_steps: channel.steps });
        validateActionParameters(operation.action.output_schema, outcome.output, 'output');
        return outcome;
      } catch (error) {
        return result(operation.nodeEffectPossible || operation.transportUncertain ? 'AMBIGUOUS' : 'NOT_APPLIED',
          'procedure_stopped', { internal_steps: channel.steps, settings_readback_verified: false,
            partial_configuration: operation.nodeEffectPossible === true, automatic_resume_available: false },
          { code: 'NODE_PROCEDURE_STOPPED', message: String(error?.message ?? error).slice(0, 1000) });
      }
    }
    const mutation = ['apply', 'recover_link'].includes(mode);
    const saveReconciliation = mode === 'reconcile' && isSaveAction(operation.action.action_key);
    if (saveReconciliation) operation.saveReceipt ??= structuredClone(operation.outcome);
    const unappliedSaveRead = saveReconciliation && saveTimedOut(operation) && operation.outcome.effect_possible === false;
    // This budget is for fresh cleanup evidence after the Save deadline.
    const cleanupReadDeadline = unappliedSaveRead ? now() + 10000 : undefined;
    // The original write deadline stays fixed. Reconnect and readback use the normal reconciliation budget.
    const submittedAfterDeadline = saveReconciliation && submittedSaveTimedOut(operation);
    const storageSession = unappliedSaveRead ? 'save-cleanup-read' : saveStorageSession(operation,
      submittedAfterDeadline ? 'save-reconcile-original' : 'save-reconcile');
    const receipt = mutation ? receiptOptions(operation, receiptId ?? operation.id, operation.action.action_key,
      fingerprint(mode, [operation.action.action_key, operation.parameters, operation.checkpoint])) : {};
    // Recovery receipts retain the original action identity; their storage ID is
    // distinct so repeating recovery never performs another physical gesture.
    if (mutation) operation.lastReceipt.operation_id = operation.id;
    const outcome = await execute(makeCapabilityCode(operation.action, pinned.selectors, operation.parameters, {
      operation_id: operation.id, mode, checkpoint: operation.checkpoint, expected_build: targetBuild,
      ...((['prepare', 'apply'].includes(mode) || unappliedSaveRead) && operation.quitPackage ? { quit_package: operation.quitPackage } : {}),
      ...(saveReconciliation ? { save_receipt: operation.saveReceipt, save_owner_id: storageSession.saveId } : {}),
      ...(operation.action.effect?.destination_policy==='session_storage'||['package.save_as','package.save_checkpoint'].includes(operation.action.action_key)
        ?{storage_binding:getStorageBinding()}:{}),
      ...(isSaveAction(operation.action.action_key)
        ?{arrangement_positioned:explicitPositions,arrangement_backward:backwardLinks,arrangement_copy:agentCopyOpen,
          autosave:operation.id.startsWith('autosave:')}:{}),
      ...(operation.sharedPackageDestination && {sharedPackageDestination:operation.sharedPackageDestination}),
      ...receipt, ...(mutation ? { deadline_at: mode === 'apply' ? operation.deadline : now() + operation.action.timeout_ms }
        : unappliedSaveRead ? { deadline_at: cleanupReadDeadline }
        : !submittedAfterDeadline && operation.parentDeadline !== undefined ? { deadline_at: operation.deadline } : {}),
    }), { timeout: unappliedSaveRead ? 15000 : operation.parentDeadline !== undefined && ['prepare', 'apply'].includes(mode)
      ? Math.max(1, Math.min(operation.action.timeout_ms, operation.deadline - now())) + 5000
      : operation.action.timeout_ms + 5000, ...options,
      ...(saveReconciliation ? { storageSession } : mode === 'apply' && isSaveAction(operation.action.action_key)
        ? { storageSession: saveStorageSession(operation, 'save-apply') } : {}) });
    assertActionOutcome(outcome);
    if (outcome.action_key !== operation.action.action_key || outcome.action_revision !== operation.action.revision) {
      throw new Error('Dock capability outcome identity does not match the pinned action');
    }
    if (outcome.operation_id !== operation.id) throw new Error('Dock capability operation identity does not match');
    if (mode !== 'prepare' && outcome.status === 'SUCCEEDED') validateActionParameters(operation.action.output_schema, outcome.output, 'output');
    retainSaveEvidence(operation, outcome, mode === 'apply');
    maskSavedGraphMismatch(outcome);
    return outcome;
  };
  const retainSaveEvidence = (operation, outcome, acceptVersion = false) => {
    const {private_save_graph:graph, private_save_version:observed} = outcome;
    delete outcome.private_save_graph;
    delete outcome.private_save_version;
    if (!isSaveAction(outcome.action_key)) return;
    if (outcome.trace?.some(event => event.event === 'package_arrangement' && event.status === 'attempted')) backwardLinks = false;
    if (outcome.trace?.some(event => event.event === 'package_arrangement' && event.reason === 'autosave')) backwardLinks = true;
    if (graph !== undefined) operation.saveGraph = graph;
    if (graph) outcome.trace?.push({event: 'package_scheme', ...schemeFacts({nodes: graph.nodes, links: graph.links.map(([source, , target]) => [source, target])})});
    const captions = outcome.trace?.findLast(event => event.event === 'reopened_node_captions_changed')?.captions;
    if (operation.saveGraph && captions?.length) operation.saveGraph = acceptReopenedCaptions(operation.saveGraph, captions);
    if (observed?.pendingRelease === true) operation.saveVersionRelease = receiptNamespace+'/'+operation.id;
    const version = observed?.version;
    const file = version?.file;
    // The native write may finish before a later step leaves Save ambiguous.
    const writeCompleted = outcome.status === 'SUCCEEDED' && outcome.cleanup_complete === true
      || outcome.status === 'AMBIGUOUS' && outcome.effect_possible === true
        && outcome.trace.some(event => event.event === 'save_flow_completed' && event.path === operation.parameters.path);
    if (acceptVersion && writeCompleted && observed?.pendingRelease !== true
      && version?.operationId === operation.id && version.path === operation.parameters.path
      && file && Number.isSafeInteger(file.size) && file.size > 0
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(file.mtime)
      && /^[a-f0-9]{64}$/.test(file.hash))
      operation.saveVersion = file;
  };
  const maskSaveCaption = (redactor ?? createRedactor()).text;
  const maskSavedGraphMismatch = outcome => {
    for (const event of outcome.trace)
      if (event.event === 'saved_graph_mismatch')
        Object.assign(event, { expected_graph: maskSavedGraphCaptions(event.expected_graph, maskSaveCaption),
          actual_graph: maskSavedGraphCaptions(event.actual_graph, maskSaveCaption) });
  };
  const remember = async (operation, phase, outcome, options) => {
    const record = { operation_id: operation.id, action_key: operation.action.action_key, action_revision: operation.action.revision,
      phase, parameters: structuredClone(operation.parameters), checkpoint: structuredClone(operation.checkpoint ?? null),
      deadline_at: operation.deadline ?? null, ...(outcome ? { outcome: structuredClone(outcome) } : {}) };
    if (isSaveAction(record.action_key)) {
      // Reconciliation still sends the exact live checkpoint to the browser.
      if (record.checkpoint?.graph) {
        delete record.checkpoint.graph_bound_node_keys;
        record.checkpoint.graph = maskSavedGraphCaptions(record.checkpoint.graph, maskSaveCaption);
      }
      if (record.outcome) maskSaveOutcomeCaptions(record.outcome, maskSaveCaption);
    }
    return onRecord(record, options);
  };
  const rememberBeforeDeadline = (operation,phase,outcome,deadlineAt) => {
    const recorded=remember(operation,phase,outcome);
    return deadlineAt===undefined?recorded:awaitDeliveryStep(recorded,deadlineAt,now);
  };
  const refusedUpload = (outcome,decideConflicts=true) => outcome?.status==='NOT_APPLIED'
    || decideConflicts&&outcome?.status==='FAILED'&&outcome.output?.conflict_rejected===true;
  const finishRefusedUpload = async (operation,deadlineAt,record) => {
    const release=operation.uploadRelease??={removed:false};
    let completion=release.completion;
    if(!completion){
      operation.cleanupConfirmed=false;
      const recorded=record();
      const remove=async()=>{
        // For synchronous delivery the browser has confirmed its refusal.
        // Remove the owned copy while the ordered journal writes drain.
        if(deadlineAt===undefined)await recorded;
        release.removal??=Promise.resolve().then(()=>operation.uploadLease?.release());
        await release.removal;
        release.removed=true;
      };
      completion=release.completion=Promise.all([recorded,remove()])
        .then(()=>{
          operation.cleanupConfirmed=true;
          operation.uploadRelease=undefined;
          settlePending(operation);
        }).finally(()=>{
          // A failed append can be reconciled against the retained refusal.
          // The next inspection joins the original removal.
          release.completion=undefined;
        });
      void completion.catch(()=>{});
      await recorded.catch(()=>completion);
      if(release.removed)deadlineAt=undefined;
    }
    if(await awaitDeliveryStep(completion,deadlineAt,now))return operation.outcome;
    return failed(operation,'OPERATION_STILL_PENDING','The local upload copy is still being removed. Inspect the original receipt.');
  };
  const readReceipt = async (operation,reference=operation.lastReceipt,signal,deadlineAt) => {
    if (!reference) return { state: 'missing' };
    const code = `async (page) => (${browserReceipt.toString()})(page, ${JSON.stringify({ receipt_namespace: receiptNamespace,
      receipt_id: reference.id, receipt_signature: reference.signature, receipt_read: true, operation_id: operation.id })})`;
    // Leave time for the original Loginom reconnect guard to return its verdict.
    const timeout = Math.min(filterReconnectPending(operation) ? 20000 : 10000, (deadlineAt ?? Infinity) - now());
    if(timeout<1)throw Error('Browser receipt deadline elapsed');
    const value = await execute(code, { timeout, ...(signal?{signal}:{}),
      ...(isSaveAction(operation.action.action_key)
        ? { storageSession: saveStorageSession(operation, now() >= operation.deadline ? 'save-reconcile-original' : 'save-reconcile') } : {}) });
    assertActionOutcome(value);
    const state = value.output;
    if (state?.state === 'completed') {
      const receipt = assertActionOutcome(state.receipt);
      if (receipt.operation_id !== reference.operation_id || receipt.action_key !== reference.action_key) throw new Error('Recovered browser receipt has a different identity');
      if (receipt.action_key === operation.action.action_key && receipt.status === 'SUCCEEDED' && operation.action.output_schema) {
        validateActionParameters(operation.action.output_schema, receipt.output, 'output');
      }
      const originalWrite = reference.id === operation.id && reference.action_key === operation.action.action_key;
      retainSaveEvidence(operation, receipt, originalWrite);
      maskSavedGraphMismatch(receipt);
    }
    return state;
  };
  const finishArtifactVerification=async (operation,attempt,raw) => {
    assertActionOutcome(raw);
    if(raw.action_key!=='artifact.download' || raw.action_revision!=='1' || raw.operation_id!==attempt.id)
      throw new Error('Downloaded artifact receipt identity mismatch');
    attempt.raw=structuredClone(raw);
    // Shutdown uses one absolute cutoff through readback, hashing, cleanup and
    // durable delivery acknowledgement. Receipt recovery uses it as well.
    const checkDeadline=()=>{
      if(!attempt.acknowledgeShutdown)return;
      attempt.shutdownSignal?.throwIfAborted();
      if(now()>=attempt.deadline)throw Error('Artifact verification deadline elapsed');
    };
    checkDeadline();
    if(!attempt.rawRecorded) {
      await remember(attempt,'download_completed',raw);attempt.rawRecorded=true;
      checkDeadline();
    }
    const artifact=operation.checkpoint.artifact;
    let outcome=attempt.byteOutcome ?? {...structuredClone(raw),action_key:'artifact.verify'};
    if(!attempt.byteOutcome&&raw.error?.code==='DOWNLOAD_BROWSER_CALL_FAILED') {
      const transfer=raw.trace.find(entry=>entry.event==='download_browser_failure'&&entry.step==='download.saveAs');
      if(transfer){
        const failure=transfer.storage_failure
          ?? (downloadDirectory&&await checkDownloadStorage(downloadDirectory).catch(()=>null))
          ?? await checkDownloadStorage(dirname(attempt.lease.path)).catch(()=>null);
        if(failure)outcome.error=failure;
      }
    }
    if(!attempt.byteOutcome && raw.status==='SUCCEEDED') {
      const expected={artifact_id:artifact.artifact_id,upload_grant_id:artifact.upload.grant_id,
        upload_operation_id:operation.id,destination:artifact.upload.destination,suggested_name:artifact.name,
        download_completed:true,bytes_verification_required:true,file_ref:attempt.checkpoint.discovery?verifiedDiscoveryReference(artifact,attempt.checkpoint.discovery,raw,!!attempt.acknowledgeShutdown):attempt.parameters.file_ref,
        observation_id:attempt.parameters.observation_id};
      if(fingerprint('download.output',raw.output)!==fingerprint('download.output',expected) || raw.cleanup_complete!==true
        || raw.phase!=='downloaded' || raw.effect_possible!==true || raw.error!==null)
        throw new Error('Downloaded artifact metadata differs from the original upload');
      try {
        await attempt.lease.verify(raw.output.suggested_name);
        outcome={...outcome,phase:'verified',output:{...expected,bytes_verification_required:false,bytes_verified:true,
          bytes:artifact.bytes,sha256:artifact.sha256,upload_completion_verified:false}};
      } catch {
        outcome={...outcome,status:'FAILED',phase:'verification_failed',output:{upload_operation_id:operation.id,
          destination:artifact.upload.destination,bytes_verified:false,upload_completion_verified:false},
          error:{code:'DOWNLOADED_ARTIFACT_MISMATCH',message:'Downloaded bytes do not match the admitted artifact'}};
      }
    }
    checkDeadline();
    attempt.byteOutcome=structuredClone(outcome);
    if(!attempt.byteRecorded) {await remember(attempt,'download_verified',outcome);attempt.byteRecorded=true;checkDeadline();}
    if(outcome.output.bytes_verified===true && (operation.outcome.output.upload_submitted===true||attempt.checkpoint.existing_file_check===true)
      && operation.outcome.cleanup_complete===true && raw.cleanup_complete===true) {
      // The transfer contract's postcondition is exact destination bytes/size/
      // digest, not a visible filename or a network-idle heuristic. Both native
      // calls have completed; retain the proof across cleanup/journal failures.
      try {
        await attempt.lease.release();await operation.uploadLease.release();
      } catch {
        attempt.outcome={...structuredClone(outcome),status:'AMBIGUOUS',phase:'cleanup',cleanup_complete:false,
          error:{code:'TRANSFER_CLEANUP_FAILED',message:'Transfer proof is retained; temporary file cleanup is unconfirmed'}};
        operation.cleanupConfirmed=false;
        return attempt.outcome;
      }
      checkDeadline();
      const summary={verification_id:attempt.id,status:'SUCCEEDED',bytes_verified:true,upload_completion_verified:true,
        destination:artifact.upload.destination,bytes:artifact.bytes,sha256:artifact.sha256};
      const completedUpload={...structuredClone(operation.outcome),status:'SUCCEEDED',phase:'verified',error:null,
        cleanup_complete:true,output:{...structuredClone(operation.outcome.output),verification_required:false,
          ...(attempt.checkpoint.existing_file_check?{existing_file_reused:true,artifact_id:artifact.artifact_id,bytes:artifact.bytes,sha256:artifact.sha256}:{}),
          transfer_postcondition:'destination_bytes_digest_and_size',server_copy_verification:summary}};
      const completedVerification={...structuredClone(outcome),output:{...outcome.output,upload_completion_verified:true}};
      let publishShutdown;
      if(attempt.acknowledgeShutdown){
        publishShutdown=await attempt.acknowledgeShutdown(summary);
        checkDeadline();
      } else {
        if(!attempt.transferRecorded) {await remember(operation,'transfer_completed',completedUpload);attempt.transferRecorded=true;}
        await remember(attempt,'verification_completed',completedVerification);
      }
      operation.outcome=completedUpload;operation.transportUncertain=false;operation.cleanupConfirmed=true;
      attempt.outcome=completedVerification;attempt.settled=true;
      auxiliary.set(attempt.id,{signature:attempt.signature,outcome:structuredClone(completedVerification)});
      if(pending===operation)pending=null;
      if(publishShutdown){
        // Settlement rests on the durable proof. Close still has to confirm
        // the terminal audit within the remaining shutdown budget.
        const terminalRecord=async (operation,phase,outcome)=>{
          const saved=await remember(operation,phase,outcome);
          if(saved?.phase!==phase||saved.operation_id!==operation.id)throw Error('Terminal artifact evidence was not durably acknowledged');
        };
        await publishShutdown([
          ['transfer_completed',()=>terminalRecord(operation,'transfer_completed',completedUpload)],
          ['verification_completed',()=>terminalRecord(attempt,'verification_completed',completedVerification)],
        ]);
      }
      return completedVerification;
    }
    if(attempt.checkpoint.existing_file_check&&raw.cleanup_complete===true){
      try{await attempt.lease.release();}
      catch{
        operation.cleanupConfirmed=false;
        attempt.outcome={...structuredClone(outcome),status:'AMBIGUOUS',phase:'cleanup',cleanup_complete:false,
          error:{code:'TRANSFER_CLEANUP_FAILED',message:'Existing file was not accepted; temporary file cleanup is unconfirmed'}};
        return attempt.outcome;
      }
      if(pending===operation)pending=null;
    }
    attempt.outcome=outcome;attempt.settled=true;
    auxiliary.set(attempt.id,{signature:attempt.signature,outcome:structuredClone(outcome)});
    operation.transportUncertain=false;operation.cleanupConfirmed=raw.cleanup_complete===true;
    operation.outcome.output.server_copy_verification={verification_id:attempt.id,status:outcome.status,
      bytes_verified:outcome.output.bytes_verified===true,upload_completion_verified:false,
      ...(outcome.error?.code===DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE?{error:outcome.error}:{}),
      ...(outcome.output.bytes_verified ? {destination:artifact.upload.destination,bytes:artifact.bytes,sha256:artifact.sha256} : {})};
    if(!attempt.checkpoint.existing_file_check&&raw.status==='NOT_APPLIED' && raw.cleanup_complete===true)await attempt.lease.release();
    return outcome;
  };
  const canVerifyCancelledDelivery = (operationId, deliveryId) => {
    const attempt = pending?.verification;
    const raw = attempt?.raw;
    // This is the original, identity-checked browser receipt. Playwright
    // reported cancellation before our cleanup ran and the cleanup finished.
    return !running && !leased && !storageNavigating && !serverDownloads?.unsettled
      && !nodeJobs.unsettled && !sourceReads.unsettled
      && pending?.id === operationId && pending.deliveryOperationId === deliveryId
      && pending.action.capability === 'artifact.upload' && pending.cleanupConfirmed === true && !pending.transportUncertain
      && pending.outcome?.status === 'AMBIGUOUS' && pending.outcome.error?.code === 'UPLOAD_SERVER_VERIFICATION_REQUIRED'
      && pending.outcome.output?.upload_submitted === true
      && attempt?.id === deliveryId+':verify' && attempt.settled === true && attempt.checkpoint.discovery
      && raw?.status === 'AMBIGUOUS' && raw.phase === 'downloading' && raw.effect_possible === true && raw.cleanup_complete === true
      && raw.error?.code === 'DOWNLOAD_BROWSER_CALL_FAILED'
      && raw.trace.some(entry => entry.event === 'download_cancelled_confirmed');
  };
  const nodeTargetOutcome=(operation,result)=>({status:result.status,action_key:operation.action.action_key,action_revision:'1',operation_id:operation.id,
    phase:result.phase,effect_possible:operation.targetPhase?.effect_possible===true,cleanup_complete:result.cleanup_complete===true,
    output:result,error:result.error?{code:result.error_code??'NODE_TARGET_INCOMPLETE',message:result.error}:null,trace:[]});
  const nodeTargetRecord=event=>onRecord({...event,action_key:'node.target.internal',action_revision:'1'});
  // A public tool that changes the graph by one target phase: a busy session refuses before any gesture, and the same
  // operation ID after an interruption reconciles and goes on.
  // What was collapsed or expanded here before: those results are dropped too, and the last reply answers for all of them.
  const regrouped=args=>[...operations.values()].filter(o=>['node.group','node.ungroup'].includes(o.action.action_key)&&o.id!==args.operation_id&&o.parameters.document_id===args.document_id)
    .flatMap(o=>o.targetPhase?.ungroup?.nodes??o.targetPhase?.targetId??[]);
  const calculateAfter=recalculation=>recalculation.allowed
    ?'Then calculate once: dock_node_apply with finish:"execute" and unchanged settings on each node of output.block.recalculation.results of the last reply, and compare the rows with those read before.'
    :'Do not calculate it again on your own: that would also run '+recalculation.because.map(n=>'«'+n.label+'»').join(', ')+'. Tell the user that the results will be calculated at the next run.';
  const runTargetTool=async({id,request,actionKey,signal,refused,blocks})=>{
    const known=operations.get(id),active=nodeJobs.active;
    const settled=(outcome,next)=>({operation_id:id,attempt:1,state:'settled',
      outcome:{...outcome,output:withClientErrors(operations.get(id),outcome.output),action_key:actionKey,...(next?{next_step:next}:{})}});
    if(nodeJobs.busy||sourceReads.busy||sourceReads.unsettled||delivery.busy||delivery.blocksMutations||running
      ||nodeJobs.unsettled||pending&&pending!==known||storageNavigating||serverDownloads?.unsettled)
      return {settled,outcome:{status:'NOT_APPLIED',operation_id:id,phase:'preconditions',effect_possible:false,cleanup_complete:true,
        output:{node:null,package_saved:false,warnings:[refused+': the node graph was not touched.']},
        error:{code:'NODE_OPERATION_RUNNING',message:(active?'Node operation '+active.operation_id+' is still running':'Another Dock operation is running or unresolved')
          +'; this change is refused while it runs and was not attempted.'},
        next_step:{tool:'dock_node_wait',...(active?{arguments:{operation_id:active.operation_id}}:{}),
          instruction:'Do not retry while the operation runs. Report the refusal; ask again only if it is still wanted after it settles, with a NEW operation_id.'}}};
    let outcome=await runtime.runNodeTarget(request,{operationId:id,signal,actionKey,blocks});
    const operation=operations.get(id);
    if(known&&outcome.status==='AMBIGUOUS'&&operation&&pending===operation&&!operation.targetPhase?.pending&&operation.cleanupConfirmed)
      outcome=await runtime.runNodeTarget(request,{operationId:id,signal,resume:true,actionKey,blocks});
    return {settled,outcome,operation};
  };
  const nativeRead=operation=>async(code,options)=>{
    const wrapped='async page => {const base={action_key:"node.target.transport",action_revision:"1",operation_id:'+JSON.stringify(operation.id)+',phase:"observed",effect_possible:false,trace:[]};try{return {...base,status:"SUCCEEDED",error:null,output:{value:await ('+code+')(page)}};}catch(error){return {...base,status:"FAILED",output:{},error:{code:"NODE_TARGET_TRANSPORT",message:String(error.message).slice(0,500)}};}}';
    const response=await connection.during(()=>execute(wrapped,options));if(response.status!=='SUCCEEDED')throw new Error(response.error?.message??'Node target transport failed');return response.output.value;
  };
  const closeClientError=(operation,options)=>answerClientError(operation,{origin:targetOrigin,build:targetBuild,record:onRecord,
    run:code=>nativeRead(operation)(code,{timeout:5000}),...options});
  // Loginom's own client can fail after the last step has ended: its window is closed before the next look at the scheme.
  const closeClientErrorBetween=async(operation,moment,signal)=>{
    running=true;
    try{await closeClientError(operation,{moment,fresh:true});}finally{running=false;}
    signal?.throwIfAborted();
  };
  const targetAdapter=operation=>nodeTargetAdapterFactory({execute:nativeRead(operation),answerClientError:()=>closeClientError(operation),
    pinned,origin:targetOrigin,build:targetBuild,record:nodeTargetRecord,
    requireNoNativeWindow:operation.parameters?.mode===NODE_ADD_ONLY_MODE});
  const nodeApplyOutcome=(operation,result)=>({status:result.status,action_key:'node.apply',
    action_revision:operation.action.revision,operation_id:operation.id,
    phase:result.status==='SUCCEEDED'?'node_ready':result.checkpoint_kind==='local_node_released'?'node_released':result.pending_phase??'node_incomplete',
    effect_possible:result.effect_possible,cleanup_complete:result.cleanup_complete,
    output:withClientErrors(operation,structuredClone(result)),error:result.error??null,trace:[]});
  const hasPendingPreflightClose=operation=>!!operation.preflightCloseReceipt&&operation.preflightCloseReceipt===operation.lastReceipt;
  // Nothing was launched after all: this step has no run.
  const forgetLaunch=operation=>{
    if(!operation.launchedRun.source)operation.nodeApply.execution={status:'not_requested',execution_id:null};
    delete operation.launchedRun;
  };
  const inspectNodeReleaseReceipt=async(operation,signal)=>{
    // The watch of the connection may have collected the lost answer already; what it says about the launch is still to be read.
    const run=operation.launchedRun,launch=!!run?.unanswered&&run.unanswered===operation.lastReceipt?.operation_id;
    if(!operation.transportUncertain&&!launch)return;
    const close=hasPendingPreflightClose(operation);
    if(!close&&!launch&&!isRecoverableInputOpening(operation))return;
    running=true;
    try{
      // A lost MCP reply can leave a completed browser receipt. Inspection
      // settles transport only; release still has to prove the quiet graph and
      // rebind and close the port wizard if it is open.
      const state=await readReceipt(operation,operation.lastReceipt,signal).catch(()=>null);
      signal?.throwIfAborted();
      if(state?.state!=='completed'||!close&&!launch&&!settledRecoverableInputOpening(operation,state.receipt))return;
      await remember(operation,'receipt_recovered',state.receipt);
      operation.transportUncertain=false;
      operation.cleanupConfirmed=state.receipt.cleanup_complete===true;
      if(launch){
        delete run.unanswered;run.made=launchMade(state.receipt);
        if(launchDenied(state.receipt))forgetLaunch(operation);
      }
    }finally{running=false;}
  };
  // A call that a lost connection stopped is judged by its own end, never by a repeat: the page keeps the run, and Loginom
  // finishes the waiting request once its session is restored.
  const settleLostCalls=async(operation,signal)=>{
    if(!operation.lostCalls?.length||!operation.transportUncertain)return;
    let clean=true;
    for(let lost;(lost=operation.lostCalls[0]);operation.lostCalls.shift()){
      let value;
      if(!lost.notStarted){
        const response=await execute(collectRunCode(lost.id),{timeout:25000,...(signal?{signal}:{})}).catch(error=>({error:operationFailureDiagnostic(error)}));
        value=response.output?.value;
        if(response.status!=='SUCCEEDED'||(lost.gesture?value?.operation_id!==lost.gesture.id:value?.cleanup_complete!==true)){
          await remember(operation,'lost_call_open',{status:response.status??null,error:response.error??null,reason:value?.reason??null,cleanup_complete:value?.cleanup_complete??null});
          return;
        }
        clean&&=value.cleanup_complete===true;
        if(!lost.gesture&&operation.portReadCleanupComplete!==undefined)operation.portReadCleanupComplete=true;
      }else if(lost.gesture&&operation.lastReceipt===lost.gesture){
        operation.receiptTrail=(operation.receiptTrail??[]).filter(reference=>reference!==lost.gesture);
        operation.lastReceipt=operation.receiptTrail.at(-1);
        if(operation.launchedRun?.unanswered===lost.gesture.id)forgetLaunch(operation);
      }
      await remember(operation,'lost_call_settled',{status:'SUCCEEDED',not_started:lost.notStarted,receipt:lost.gesture&&value?value:null,
        read_verified:!lost.gesture&&value?value.verified===true:null});
    }
    operation.transportUncertain=false;operation.cleanupConfirmed=clean;
  };
  const restoreConnection=async(operation,signal,waitMs=0)=>{
    running=true;
    try{
      const state=await connection.restored({waitMs,signal});
      if(state!=='lost')await settleLostCalls(operation,signal);
      return state;
    }finally{running=false;}
  };
  // The workspace of this operation no longer exists: nothing is left to prove, and nothing that a repeat could damage.
  const closeLost=async(operation,{strategy,recoveryOperationId,signature})=>{
    const next_step=await closeLostWorkspace({operationId:operation.id,since:operation.startedAt??0}),path=next_step.arguments.package_path;
    const message=sessionLostText+(path?' Работа продолжится с файла '+path+'.':'');
    const outcome={...structuredClone(operation.outcome),operation_id:operation.id,status:'FAILED',phase:'workspace_lost',effect_possible:isSaveAction(operation.action.action_key),
      cleanup_complete:true,error:{code:'LOGINOM_SESSION_LOST',message},next_step};
    await remember(operation,'operation_abandoned',outcome);
    Object.assign(operation,{outcome,transportUncertain:false,cleanupConfirmed:true,lostCalls:undefined});
    if(operation.nodeApply)Object.assign(operation.nodeApply,{pending:null,cleanup_complete:true});
    settlePending(operation);if(nodeJobs.has(operation.id))nodeJobs.settle(operation.id,outcome);observations.clear();
    const returned={status:'SUCCEEDED',action_key:'operation.recover',action_revision:'1',operation_id:operation.id,phase:'resolved',effect_possible:false,
      error:null,trace:[],recovery_operation_id:recoveryOperationId,message,next_step,
      output:{resolution:'workspace_lost',goal_verified:false,original_outcome:structuredClone(outcome)}};
    await remember({...operation,id:recoveryOperationId,parameters:{original_operation_id:operation.id,strategy}},'recovery_completed',returned);
    auxiliary.set(recoveryOperationId,{signature,outcome:structuredClone(returned)});
    return returned;
  };
  const reloadLoss='Unsaved changes made before reloading were lost.';
  const reloadObserved=operation=>operation.reloadObserved===true||Number.isFinite(operation.reloadProgress?.timeOrigin);
  const refuseChangedNodeIdentity=(operation,message)=>{
    const instruction=operation.reloadAwaitingLogin
      ?'Sign in to the original Loginom account, then ask Dock to recover the original operation.'
      :'Ask the user to open the original scenario in Loginom under the original account and complete this step there.';
    operation.releaseRefused={message,identityChanged:true,
      ui_blocker:instruction+(reloadObserved(operation)?' '+reloadLoss:'')};
  };
  const canReleaseAfterReload=operation=>reopenNodePackage&&!operation.reloadAttempted&&operation.targetPhase?.completed===true
    &&operation.nodeApply?.pending?.phase==='configure'&&operation.nodeApply.request.target.type==='transform.filter_data';
  const inspectChangedNodeDocument=async(operation,signal)=>{
    if(operation.releaseRefused?.identityChanged)return true;
    const state=operation.nodeApply;
    if(!probePreparedPage||nodeJobs.busy||state?.pending?.phase!=='configure'
      ||!operation.transportUncertain&&!canReleaseAfterReload(operation))return false;
    // A reload can interrupt the browser reply before the connection guard
    // returns its identity error. This read can only explain a refusal.
    running=true;
    try{
      const observed=await probePreparedPage({origin:targetOrigin,documentId:state.request.document_id},{signal}).catch(()=>null);
      signal?.throwIfAborted();
      if(observed?.ok!==false||observed.reason!=='prepared document changed')return false;
      if(observed.reloaded===true)operation.reloadObserved=true;
      refuseChangedNodeIdentity(operation,'Original prepared Loginom document changed [LOGINOM_IDENTITY_CHANGED]');
      return true;
    }finally{running=false;}
  };
  const inspectApply=async(operation,signal,{graphConflict=false,checkedGraph,expiresAt=Infinity}={})=>{
    // An inspection never calls configuration, execution or generic action
    // reconciliation. Unknown phases keep the gate until a phase-specific
    // verifier is available. A durable node checkpoint is safe to redeliver.
    if(running)return failed(operation,'OPERATION_STILL_PENDING','The original node operation is not yet confirmed. Inspect its operation_id after the active Dock call completes; do not repeat effects.');
    if(operation.retainedDraftChanged)return structuredClone(operation.outcome);
    if(await inspectChangedNodeDocument(operation,signal))return structuredClone(operation.outcome);
    if(!nodeJobs.busy)await inspectNodeReleaseReceipt(operation,signal);
    if(operation.storageAdmissionChild?.transportUncertain){
      const child=operation.storageAdmissionChild;
      running=true;
      try{
        const state=await readReceipt(child).catch(()=>null);
        if(state?.state==='completed'){
          await remember(child,'receipt_recovered',state.receipt);
          child.outcome=state.receipt;child.cleanupConfirmed=state.receipt.cleanup_complete===true;
          child.transportUncertain=operation.transportUncertain=false;
        }
      }finally{running=false;}
    }
    if(operation.nodeApply?.pending?.phase==='configure'&&operation.nodeApply.request.target.type==='transform.date_time'
      &&typeof operation.nodeApplyDrivers?.inspectConfigure==='function'){
      running=true;
      try{await operation.nodeApplyDrivers.inspectConfigure(operation.nodeApply);}
      finally{running=false;}
      // A verified flag is not a completed configure phase. Retain the original
      // pending boundary; explicit resume performs the remaining configuration.
    }
    if(operation.nodeApply?.pending?.phase==='input_mapping'&&operation.nodeApplyDrivers?.inspectInputMapping){
      running=true;
      try{operation.inputMappingRecovery=await operation.nodeApplyDrivers.inspectInputMapping({readReceipt:ref=>readReceipt(operation,ref),signal});}
      catch(error){operation.inputMappingRecovery={available:false,phase:'input_mapping',reason:String(error.message).slice(0,1000)};}
      finally{running=false;}
    }
    if(operation.nodeApply?.pending?.phase==='output_mapping'&&operation.nodeApplyDrivers?.inspectOutputMapping){
      running=true;
      try{operation.outputMappingRecovery=await operation.nodeApplyDrivers.inspectOutputMapping({readReceipt:ref=>readReceipt(operation,ref),signal});}
      catch(error){operation.outputMappingRecovery={available:false,phase:'output_mapping',reason:String(error.message).slice(0,1000)};}
      finally{running=false;}
    }
    if(operation.nodeApply?.pending?.phase==='workflow'){
      running=true;
      try{
        if(await reconcileNodeWorkflow({operation,adapter:operation.nodeTargetAdapter,record:onRecord,now})){
          const state=operation.nodeApply;
          operation.outcome=nodeApplyOutcome(operation,{...operation.outcome.output,
            phases:state.phases.map(({value,...p})=>p),pending_phase:null,
            effect_possible:state.effect_possible,cleanup_complete:true,
            error:{code:'NODE_PHASE_RECOVERED',message:'Original workflow receipt verified; explicit resume required'}});
          operation.cleanupConfirmed=true;
          // The enclosing node is incomplete: retain its gate and original ID.
          await remember(operation,'reconciled',operation.outcome);
        }
      }finally{running=false;}
    }
    if(operation.nodeApply?.pending?.phase==='target'&&!operation.nodeApply.pending.boundary_settled&&operation.targetPhase){
      running=true;
      try{
        const state=operation.nodeApply;
        const {graph}=validateNodeApplyRequest(state.request,nodeApplyHandlers);
        const result=await inspectNodeTarget({request:graph,operation,adapter:operation.nodeTargetAdapter,
          record:nodeTargetRecord,deadline:Math.min(expiresAt,now()+15000),signal,graphConflict,checkedGraph});
        if(result.status==='FAILED'&&result.cleanup_complete===true&&operation.targetPhase.move_mismatch&&!operation.targetPhase.pending){
          const outcome={...operation.outcome.output,status:'FAILED',pending_phase:null,cleanup_complete:true,
            error:{code:'NODE_APPLY_STOPPED',message:result.error}};
          const event={operation_id:operation.id,action_key:'node.apply',action_revision:state.request.contract_revision,
            phase:'node_checkpoint',signature:state.signature,result:outcome};
          const ack=await onRecord(event);
          if(!ack||fingerprint('ack',ack.result)!==fingerprint('ack',journalCopy(event,ack).result))throw Error('Node target failure journal acknowledgement differs');
          state.pending=null;state.cleanup_complete=true;state.result=structuredClone(outcome);
        }
        if(result.cleanup_complete===true && !operation.targetPhase.pending
          && (result.resume_available===true || result.status==='SUCCEEDED')){
          // Only child effects have been reconciled. The node remains pending
          // under its original ID; inspection must not finish the graph phase
          // or open/configure a wizard. Resume rechecks this exact checkpoint.
          const event={operation_id:operation.id,action_key:'node.apply',action_revision:state.request.contract_revision,
            phase:'node_target_reconciled',signature:state.signature,result:structuredClone(result)};
          const ack=await onRecord(event);
          if(!ack || fingerprint('ack',Object.fromEntries(Object.keys(event).map(k=>[k,ack[k]])))!==fingerprint('ack',journalCopy(event,ack)))
            throw Error('Node target recovery journal acknowledgement differs');
          state.pending=null;state.cleanup_complete=true;state.target_reconciled=true;
          operation.outcome=nodeApplyOutcome(operation,{...operation.outcome.output,pending_phase:null,cleanup_complete:true,
            error:{code:'NODE_PHASE_RECOVERED',message:'Original graph effects and cleanup verified; explicit resume required'}});
          operation.cleanupConfirmed=true;
          await remember(operation,'reconciled',operation.outcome);
        }
      }catch(error){
        if(error.code!=='NODE_ADD_ONLY_GRAPH_BLOCKED')throw error;
      }finally{running=false;}
    }
    if(operation.nodeApply?.result){
      const outcome=nodeApplyOutcome(operation,operation.nodeApply.result);
      await remember(operation,'completed',outcome);
      operation.outcome=outcome;operation.cleanupConfirmed=true;
      settlePending(operation);
      // A release whose delivery journal failed is redelivered here; its job
      // must not keep the earlier AMBIGUOUS outcome as unsettled work.
      if(nodeJobs.has(operation.id)&&nodeJobs.status(operation.id).state==='settled')nodeJobs.settle(operation.id,outcome);
      return outcome;
    }
    return structuredClone(operation.outcome??failed(operation,'NODE_PHASE_UNRESOLVED','The original node phase requires its own verified receipt'));
  };
  const inspectTarget=async operation=>{
    if(running)return failed(operation,'OPERATION_STILL_PENDING','The node graph phase is still running');
    const result=await inspectNodeTarget({request:operation.parameters,operation,adapter:operation.nodeTargetAdapter,record:nodeTargetRecord,deadline:now()+15000});
    const outcome=nodeTargetOutcome(operation,result);await remember(operation,'reconciled',outcome);
    operation.outcome=outcome;operation.cleanupConfirmed=outcome.cleanup_complete;
    if(result.status!=='AMBIGUOUS'&&result.cleanup_complete===true)settlePending(operation);
    return outcome;
  };
  const reconcilePending = async (signal, { deadlineAt, inspectSave = false } = {}) => {
    const operation = pending;
    const uploadDeadline=operation.action.capability==='artifact.upload'?deadlineAt:undefined;
    const recordReconciled=()=>rememberBeforeDeadline(operation,'reconciled',operation.outcome,uploadDeadline);
    if(operation.action.capability==='node.apply')return inspectApply(operation,signal);
    if(operation.action.capability==='node.target.internal'){try{return await inspectTarget(operation);}catch(error){return failed(operation,'RECONCILIATION_FAILED',String(error.message));}}
    if (running && operation.action.capability === 'node.configure_text_import.v1') {
      return failed(operation, 'OPERATION_STILL_PENDING', 'The bounded node procedure is still running');
    }
    try {
      if(operation.uploadRelease)return await finishRefusedUpload(operation,uploadDeadline,recordReconciled);
      const verification=operation.verification;
      if(operation.action.capability==='artifact.upload' && verification && !verification.settled) {
        if(running)return failed(operation,'OPERATION_STILL_PENDING','The verification request is still running');
        const state=verification.raw ? {state:'completed',receipt:verification.raw} : await readReceipt(operation,undefined,signal,deadlineAt);
        if(state.state!=='completed')return failed(operation,'OPERATION_STILL_PENDING','The download receipt has not confirmed browser completion');
        await finishArtifactVerification(operation,verification,state.receipt);
      }
      if (operation.transportUncertain) {
        const state = await readReceipt(operation,undefined,signal,deadlineAt);
        if (state?.state !== 'completed') return failed(operation, 'OPERATION_STILL_PENDING',
          `Browser receipt is ${state?.state ?? 'unavailable'}; only observation is available until actual completion is established`);
        operation.transportUncertain = false;
        operation.cleanupConfirmed = state.receipt.cleanup_complete === true;
        const recordRecovery=()=>rememberBeforeDeadline(operation,'receipt_recovered',state.receipt,uploadDeadline);
        if(operation.action.capability==='artifact.upload'&&operation.cleanupConfirmed&&!operation.storageDownloadNavigation
          &&state.receipt.action_key===operation.action.action_key&&refusedUpload(state.receipt)){
          operation.outcome=state.receipt;
          return await finishRefusedUpload(operation,uploadDeadline,recordRecovery);
        }
        await recordRecovery();
        if (auxiliary.has(operation.lastReceipt.id)) {
          const cached = auxiliary.get(operation.lastReceipt.id);
          cached.outcome = { ...structuredClone(state.receipt), ...(cached.outcome.recovery_operation_id
            ? { recovery_operation_id: cached.outcome.recovery_operation_id } : {}) };
        }
        if (state.receipt.action_key === operation.action.action_key) operation.outcome = state.receipt;
        if (operation.cleanupConfirmed && operation.outcome.status !== 'AMBIGUOUS' && !operation.storageDownloadNavigation) {
          settlePending(operation); return operation.outcome;
        }
      }
      if(operation.cleanupConfirmed===false && operation.verification?.byteOutcome?.output?.bytes_verified===true)
        return failed(operation,'TRANSFER_FINALIZATION_PENDING','Verified bytes are retained; transfer cleanup has not completed');
      if (operation.cleanupConfirmed === false && saveTimedOut(operation)) {
        const submitted = submittedSaveTimedOut(operation);
        const unapplied = operation.outcome.effect_possible === false;
        if (!(inspectSave && (submitted || unapplied) || submitted && saveConnectionPending(operation)))
          return operation.outcome;
        const outcome = await invoke(operation, 'reconcile', { signal });
        signal?.throwIfAborted();
        if (outcome.cleanup_complete === true && (submitted ? outcome.status === 'SUCCEEDED'
          : outcome.status === 'NOT_APPLIED' && outcome.effect_possible === false)) {
          await remember(operation, 'reconciled', outcome);
          operation.outcome = outcome;
          operation.cleanupConfirmed = true;
          settlePending(operation);
          return outcome;
        }
        if (!submitted) return operation.outcome;
        const unresolved = { ...outcome, status: 'AMBIGUOUS', effect_possible: true, cleanup_complete: false,
          output: { ...outcome.output, save_deadline: operation.saveReceipt.output.save_deadline } };
        await remember(operation, 'reconciled', unresolved);
        return unresolved;
      }
      if (['package.save_as', 'package.save_checkpoint'].includes(operation.action.action_key)
          && operation.outcome?.error && operation.outcome.output?.cleanup_error)
        return { ...operation.outcome, cleanup_complete: operation.cleanupConfirmed === true };
      if (operation.storageDownloadNavigation) return operation.cleanupConfirmed===true ? operation.outcome
        : failed(operation, 'CLEANUP_RECEIPT_MISSING', 'The original storage navigation has no confirmed browser cleanup.');
      // A settled server-copy download without confirmed cleanup cannot be
      // restored or abandoned (LAB-2054). Name the one terminal step instead.
      if (operation.cleanupConfirmed === false && operation.action.capability === 'artifact.upload' && operation.verification?.settled === true)
        return failed(operation, 'TRANSFER_VERIFICATION_UNRESOLVED', UNRESOLVED_UPLOAD_VERIFICATION);
      // Recovery refuses every strategy for uploads; never advise restore_control.
      if (operation.cleanupConfirmed === false && operation.action.capability === 'artifact.upload')
        return failed(operation, 'CLEANUP_RECEIPT_MISSING', UNCONFIRMED_UPLOAD_CLEANUP);
      if (operation.cleanupConfirmed === false && !saveConnectionPending(operation)) return failed(operation, 'CLEANUP_RECEIPT_MISSING',
        'The browser call finished but cleanup is unconfirmed. Inspect and restore_control before further mutations.');
      if (['ui.act','artifact.upload'].includes(operation.action.capability)) {
        if(operation.action.capability==='artifact.upload'&&refusedUpload(operation.outcome))
          return await finishRefusedUpload(operation,uploadDeadline,recordReconciled);
        await recordReconciled();
        if (operation.outcome.status !== 'AMBIGUOUS') pending = null;
        return operation.outcome;
      }
      const outcome = await invoke(operation, 'reconcile');
      await remember(operation, 'reconciled', outcome);
      operation.outcome = outcome;
      operation.cleanupConfirmed = outcome.cleanup_complete === true;
      if (outcome.status === 'SUCCEEDED' || outcome.status === 'NOT_APPLIED') settlePending(operation);
      return outcome;
    } catch (error) { return failed(operation, 'RECONCILIATION_FAILED', String(error?.message ?? error).slice(0, 1000)); }
  };
  // Release never continues the stopped phase. Its driver proves that the node
  // rests unlocked on a quiet unchanged graph and reports unverified settings or
  // execution as unknown; no observation_id is taken from the caller.
  const earlyNodePhase=operation=>!operation?.nodeApply?.node&&!operation?.nodeApply?.result
    &&(['source','workflow','target'].includes(operation?.nodeApply?.pending?.phase)
      ||operation?.nodeApply?.target_reconciled===true);
  const filterConfigure=operation=>operation.nodeApply?.pending?.phase==='configure'
    &&operation.nodeApply.request.target.type==='transform.filter_data';
  const filterReconnectPending=operation=>filterConfigure(operation)
    &&operation.outcome?.error?.cause?.code==='LOGINOM_RECONNECT_PENDING';
  const earlyRelease=(operation,signal)=>earlyNodePhase(operation)?async()=>{
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    const failure=await endSourceRun(operation,{signal,deadline});
    await operation.nodeApplyDrivers?.releaseBeforeTarget?.({signal,deadline});
    const proof=await releaseNodeTarget({operation,adapter:operation.nodeTargetAdapter,
      record:nodeTargetRecord,readReceipt:ref=>readReceipt(operation,ref,signal,deadline),
      settleChild:operation.nodeApplyDrivers?.settleBeforeTarget,deadline,signal,now,
      ...(operation.launchedRun?.gone&&{deletedSource:operation.launchedRun.node.node_id})});
    return failure?{...proof,failure}:proof;
  }:undefined;
  // A step of a source check that was refused before the act did nothing, and every step before it is confirmed. The same reads
  // that release a stopped check then prove the scheme as it was, and the request ends here with nothing left to release.
  // The same holds when the check gave up before sending its next step: all it had sent is confirmed, and nothing was run.
  const settleRefusedCheck=async(operation,error,ctx)=>{
    if(error.nodePhaseRefusal||ctx.signal?.aborted||operation.transportUncertain||operation.lostCalls?.length)return;
    const deadline=Math.min(ctx.deadline,now()+15000);
    try{
      const last=operation.lastReceipt?await readReceipt(operation,operation.lastReceipt,ctx.signal,deadline):null;
      if(last?last.state!=='completed'||!sourceCheckKnown(operation,last.receipt):operation.lastReceipt||operation.nodeEffectPossible===true)return;
      // The menu that a right click opened may still be there, and the scheme read below does not show it.
      if(last?.receipt.trace?.some(e=>e.event==='ui_gesture_applied'&&e.verb==='right_click'))return;
      await releaseNodeTarget({operation,adapter:operation.nodeTargetAdapter,record:nodeTargetRecord,readReceipt:async()=>last,deadline,signal:ctx.signal,now});
      delete operation.groupingPreview;
      const ran=operation.sourcesRun?.length?'The source node «'+operation.sourcesRun.join('», «')+'» was run for this check and stays calculated. ':'';
      const instruction=ran+'Nothing was created or changed'+(ran?' beside that':'')+', so no inspection or release is needed. Repeat this request with a NEW operation_id.';
      error.message=(refusedBeforeAct(last?.receipt)?'The check of the inputs stopped at a gesture that was refused before it acted'
        +(last.receipt.error?.message?': '+String(last.receipt.error.message).slice(0,400):''):'The check of the inputs stopped before its next gesture: '+String(error.message).slice(0,400))
        +'. The scheme is unchanged. '+instruction;
      error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction};
    }catch{ /* Without that proof the stopped check stays as it is, for the inspection and the release. */ }
  };
  const nodeReleaseStep=operation=>!operation.transportUncertain&&!nodeJobs.busy&&(earlyNodePhase(operation)
    ||operation.nodeApply?.pending&&(!operation.nodeApplyDrivers?.releasePendingPhases||operation.nodeApplyDrivers.releasePendingPhases.includes(operation.nodeApply.pending.phase))
    &&operation.nodeApply.node&&typeof operation.nodeApplyDrivers?.releasePending==='function')?{tool:'dock_operation_recover',
      arguments:{operation_id:operation.id,strategy:'abandon_operation'},required_fields:['recovery_operation_id'],
      id_roles:{operation_id:'original_pending_operation',recovery_operation_id:'new_unique_request'},
      requires:['runtime_release_proof'],provides:['released_node_operation','unblocked_workspace'],
      instruction:operation.releaseRefused?.userOnly?operation.releaseRefused.ui_blocker
        :earlyNodePhase(operation)?'Release this early source/workflow/target failure with a NEW recovery_operation_id. Dock only reads the original receipts and quiet graph, proving that the target was not created or finding its exact partial node. Unknown effects remain blocked. Follow the released next_step; do not replay creation.'
        :'Release this stopped node operation with a NEW recovery_operation_id; observation_id is not used. Dock itself proves that the node rests unlocked on an unchanged quiet graph. It may cancel only this node\'s own wizard draft or output Table view and never repeats the stopped gesture. Then follow next_step of the released outcome.'
          +(filterReconnectPending(operation)?' Release requires the original Loginom session to reconnect. If it cannot reconnect, report the operation as blocked.':'')}:null;
  const stopRunStep=operation=>({tool:'dock_node_stop',arguments:{operation_id:operation.id},required_fields:[],
    requires:['own_launch_identified_in_process_console'],provides:['cancelled_run','released_node_operation','unblocked_workspace'],
    instruction:'The calculation launched by this step is still running and keeps its node locked. No window is open and there is nothing to close. '
      +'Stop it with dock_node_stop if its result is not needed: the step is then released and other edits may go on. Otherwise release it with dock_operation_recover after the calculation ends.'});
  // A launch, its own or of a source, whose end this step has not confirmed.
  const retainedRun=operation=>operation&&pending===operation&&!nodeJobs.busy&&operation.nodeApply&&!operation.nodeApply.result?operation.launchedRun:undefined;
  const notStopped='. The calculation is not confirmed as stopped. Ask the user to look at it in the Loginom process console and cancel it there, then ';
  // The step no longer waits, but the run it launched goes on: stop that run and release the step in one call.
  const stopRetainedRun=async(operation,signal)=>{
    if(operation.stopSignal)throw Error('This calculation is already being stopped. Wait for that reply; do not repeat the request.');
    const state=operation.nodeApply,run=operation.launchedRun;
    operation.stopSignal=AbortSignal.abort();
    // The wait of a script can be paused for a continuation; its stop gives that up.
    const paused=!state.pending&&state.execution_wait;
    if(paused)state.pending=structuredClone(paused);
    try{
      const settled=await Promise.race([Promise.resolve(operation.nodeApplyDrivers?.launchSettled?.()).then(()=>true),new Promise(resolve=>setTimeout(resolve,5000,false))]);
      if(!settled)throw Error('The launch of this step has not returned yet. Nothing was stopped: repeat dock_node_stop in a few seconds.');
      const reply=await runtime.recover(operation.id,{strategy:'abandon_operation',recoveryOperationId:'stop-'+randomUUID(),signal}).catch(error=>({error}));
      if(reply.status!=='SUCCEEDED')throw Error(String(reply.error.message).replace(/\.$/,'')+(run.over?'. The calculation is over; repeat dock_node_stop to release the step.'
        :notStopped+'repeat dock_node_stop for this operation: it releases the step once the calculation is over.'));
      return nodeJobs.status(operation.id);
    }finally{
      delete operation.stopSignal;
      if(paused&&!state.result&&!run.over)state.pending=null;
    }
  };
  // Release through the channel that launched the run: a driver may leave its launch out of what it releases itself.
  const releaseLaunched=operation=>async(state,{signal})=>{
    const {channel,source}=operation.launchedRun,deadline=now()+NODE_RELEASE_BUDGET_MS;
    operation.deadline=deadline;
    // The channel of another node cannot release this one: its own driver does, once that run is over.
    if(source)return operation.nodeApplyDrivers.releasePending(state,{signal});
    return channel.withSignal(signal,()=>releasePendingNode({operation,channel,deadline,now,readReceipt:ref=>readReceipt(operation,ref,signal,deadline)}));
  };
  const releaseAfterReload=async(operation,signal)=>{
    const state=operation.nodeApply, request=state.request;
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    const reload=operation.reloadProgress??={};
    signal?.throwIfAborted();
    let reopened;
    try{reopened=await reopenNodePackage({documentId:request.document_id,deadline,signal,reload});}
    catch{signal?.throwIfAborted();}
    signal?.throwIfAborted();
    if(reopened?.reloaded===true)operation.reloadObserved=true;
    operation.reloadAwaitingLogin=reopened?.reason==='RELOAD_LOGIN_UNVERIFIED'&&reloadObserved(operation)&&!reload.openDispatched;
    const proof=proveReloadedNode(operation,reopened?.first,reopened?.second,{readOnly:reopened?.readOnly===true});
    if(!proof||now()>=deadline){
      operation.reloadAttempted=!operation.reloadAwaitingLogin;
      const reason=reopened?.reason??'REOPENED_GRAPH_UNVERIFIED';
      throw Object.assign(new Error('The original saved graph could not be verified after reloading ['+reason+']'),{code:'LOGINOM_IDENTITY_CHANGED'});
    }
    const {ref}=reopened;
    const target=proof.node?{kind:'existing',type:request.target.type,ref:proof.node}:request.target;
    const inputs=proof.node?[]:request.inputs.map(input=>({...input,
      source:{document_id:ref.document_id,workflow_id:ref.workflow_ref.workflow_id,node_id:input.source.node_id}}));
    const result={operation_id:operation.id,status:'FAILED',effect_possible:state.effect_possible,cleanup_complete:true,
      node:proof.node,configuration:{status:'unknown'},execution:state.execution,output:state.output,
      phases:state.phases.map(({value,...phase})=>phase),warnings:[reloadLoss],package_saved:false,persisted_package_verified:false,
      checkpoint_kind:'local_node_released',pending_phase:null,released_phase:'configure',
      error:{code:'NODE_OPERATION_RELEASED',message:'The original saved graph was verified in a new Loginom session. The stopped configuration was abandoned.'},
      next_step:reopened.readOnly?{instruction:packageReadOnlyAdvice}:{
        tool:'dock_node_apply',arguments:{document_id:ref.document_id,workflow_ref:{workflow_id:ref.workflow_ref.workflow_id},
          target,inputs,contract_revision:request.contract_revision,mode:request.mode},
        instruction:'Follow the original user request with a NEW operation_id, the verified references below, and the full intended filter settings. Use the retained input links when the target already exists. Read the node card before applying.'}};
    const event={operation_id:operation.id,action_key:'node.apply',action_revision:request.contract_revision,
      phase:'node_operation_released',signature:state.signature,receipt:{...state.pending,proof},result};
    return {result,ref,publish:recordRelease=>reopened.publish(async()=>{
      const ack=await onRecord(event);
      if(!ack||fingerprint('ack',Object.fromEntries(Object.keys(event).map(k=>[k,ack[k]])))!==fingerprint('ack',journalCopy(event,ack)))
        throw Error('Node phase journal acknowledgement differs');
      await recordRelease();
    })};
  };
  const addOnlyWindowStep=operation=>{
    if(operation?.releaseRefused?.identityChanged)return null;
    const effect=operation?.targetPhase?.pending,receipt=effect?.receipt;
    if(effect?.kind!=='create'||effect.parameters.add_only!==true||receipt?.add_only_window_pending!==true
      ||!receipt.add_only_window_node_id||receipt.cleanup_complete!==false)return null;
    return {tool:'dock_operation_inspect',arguments:{operation_id:operation.id},
      instruction:'Ask the user to close the window for this node and wait for the graph to settle. Then inspect this same operation and use abandon_operation with a new recovery_operation_id.'};
  };
  const markEditedDraft=(id,check='step_window_check')=>{
    const operation=operations.get(id);
    if(operation&&!operation.agentDraft)operation.retainedDraftChanged??=check;
  };
  const draftReceiptKey=reference=>receiptNamespace+'/'+reference.id;
  const readRetainedDraft=(key,signal,state,actionKey)=>{
    const inputOpening=actionKey==='node.input_port.open.internal';
    const outputOpening=actionKey==='node.output_port.open.internal';
    const binding=state?.node?{document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node}:null;
    const code=`async page=>{
      let draft=await page.evaluate(${verifyRetainedDraft.toString()},${JSON.stringify({key})});
      const binding=${JSON.stringify(binding)};
      if(binding&&(draft===false||draft==='window_identity'&&${inputOpening})){
        const node=await (${readPreparedNodeContext.toString()})(page,binding);
        const quietGraph=node?.verified===true&&node.surface==='graph'&&node.locked===false;
        if(draft===false&&node?.verified===true&&node.surface==='wizard')draft='snapshot_missing';
        // A manual Close can leave the original input opening ready for graph-only release.
        else if(draft==='window_identity'&&quietGraph)draft=false;
        else if(${outputOpening}&&!quietGraph)draft=undefined;
      }
      return {status:'SUCCEEDED',action_key:'workspace.step',action_revision:'1',
        phase:'observed',effect_possible:false,error:null,trace:[],output:{draft}};
    }`;
    return execute(code,{timeout:6000,signal}).catch(()=>null);
  };
  // The snapshot of a wizard also changes when Loginom redraws it. Once nobody touched the window since the step began,
  // the half-done draft is the agent's own and its release may close it.
  const disownDraft=id=>{
    const operation=operations.get(id);
    if(operation){operation.agentDraft=true;delete operation.retainedDraftChanged;}
  };
  // Asked again before every release: the person can come to the window after an inspection.
  const untouchedDraft=async operation=>{
    if(operation.startedAt===undefined)return operation.agentDraft===true;
    if(await personTouched?.(operation.startedAt)===false){disownDraft(operation.id);return true;}
    delete operation.agentDraft;
    return false;
  };
  const checkDraftBeforeRelease=async(operation,signal)=>{
    if(await untouchedDraft(operation))return;
    const reference=operation.inputOpeningRelease?.reference??operation.lastReceipt;
    const actionKey=reference?.action_key;
    if(!operation.retainedDraftChanged&&retainedWorkspace&&['ui.act','node.input_port.open.internal','node.output_port.open.internal'].includes(actionKey)){
      const key=draftReceiptKey(reference);
      const checked=await readRetainedDraft(key,signal,operation.nodeApply,actionKey);
      signal?.throwIfAborted();
      const draft=checked?.output?.draft;
      if(checked?.status!=='SUCCEEDED'||draft===undefined)throw Error('The retained Loginom draft could not be checked before release');
      if(typeof draft==='string')markEditedDraft(operation.id,draft);
      if(draft===true&&!operation.retainedDraftChanged)return key;
    }
    if(operation.retainedDraftChanged)throw Error(editedDraftAdvice);
  };
  // A quiet graph after the user's own action releases the stopped phase.
  // Never run the normal release driver here: it can dismiss the wizard.
  const settleEditedDraft=async(id,graph,signal,verifyWindow)=>{
    const operation=pending,state=operation?.nodeApply,node=state?.node;
    if(operation?.id!==id||!node||!state.pending||running||leased||nodeJobs.busy
      ||operation.transportUncertain||operation.releaseRefused?.identityChanged
      ||graph.document_id!==node.document_id||graph.workflow_ref?.workflow_id!==node.workflow_id)return false;
    const nodeRemoved=!graph.nodes.some(n=>n.ref.document_id===node.document_id
      &&n.ref.workflow_id===node.workflow_id&&n.ref.node_id===node.node_id);
    if(!nodeRemoved&&!operation.retainedDraftChanged)return false;
    running=true;
    try{
      const browser=await readReceipt(operation);
      if(browser?.state!=='completed'
        ||browser.receipt.cleanup_complete!==true&&!settledRecoverableInputOpening(operation,browser.receipt)
        ||!await verifyWindow()||signal.aborted)return false;
      const releasePending=operation.inputOpeningRelease||isRecoverableInputOpening(operation)
        ?operation.nodeApplyDrivers?.recoveryReleasePending
        :()=>({verified:true,cleanup_complete:true,node_context:node,cleanup:{},
          ...(nodeRemoved?{node_removed:true}:{})});
      if(!releasePending)return false;
      const result=await releaseNodeApply({operation,handlers:nodeApplyHandlers,record:onRecord,signal,editedDraft:true,
        failure:{code:'RETAINED_DRAFT_CHANGED',message:nodeRemoved?'The original step stopped and its node is absent from the current Loginom scenario.'
          :'The original step stopped and the edited Loginom window was resolved by the user.'},
        drivers:{releasePending}});
      operation.outcome=nodeApplyOutcome(operation,result);
      operation.cleanupConfirmed=true;
      settlePending(operation);
      nodeJobs.settle(id,operation.outcome);
      return result.node===null?'node_removed':'partial_effect';
    }finally{running=false;}
  };
  // The agent goes on past a stopped operation whose outcome nothing can prove any more (owner decision
  // look-and-continue, 2026-12-23). A quiet graph has no wizard or dialog of that operation left, so releasing it loses
  // nothing; what it changed stays reported as unconfirmed.
  // A background upload, a download or a read still works for its operation: nothing has stopped then.
  const stoppedOperation=()=>pending&&!(running||leased||nodeJobs.busy||delivery.busy||sourceReads.busy||storageNavigating
    ||serverDownloads?.unsettled)?pending.id:undefined;
  const settleQuietStep=async(id,graph,signal,verifyWindow)=>{
    const operation=pending,state=operation?.nodeApply,node=state?.node;
    if(stoppedOperation()!==id||operation.retainedDraftChanged||operation.releaseRefused?.identityChanged)return false;
    const whole=isSaveAction(operation.action.action_key)||['artifact.upload','node.target.internal'].includes(operation.action.capability);
    const known=node&&state.pending&&!state.result&&graph.nodes.some(n=>n.ref.document_id===node.document_id
      &&n.ref.workflow_id===node.workflow_id&&n.ref.node_id===node.node_id);
    // Stopped before its target was confirmed (a source check): there is no node to name yet, only what the graph shows.
    const early=!node&&!!state?.pending&&!state.result&&['source','workflow','target'].includes(state.pending.phase);
    if(!whole&&!known&&!early)return false;
    running=true;
    try{
      // A browser call that may still run keeps the page.
      const browser=operation.lastReceipt?await readReceipt(operation,undefined,signal):null;
      if(browser&&browser.state!=='completed'||!await verifyWindow()||signal.aborted)return false;
      // The scheme shows no lock on a node that is calculated itself, so the launch of this step is asked directly.
      const run=operation.launchedRun;
      if(run&&!run.over&&!launchedNodeGone(run,graph)){
        operation.deadline=now()+30000;
        if(await run.channel.withSignal(signal,()=>launchGoesOn(run)))return false;
      }
      const failure={code:'STEP_OUTCOME_UNCONFIRMED',message:'The step stopped and its window is closed, but its result is not confirmed. '
        +'Observe the current scenario and do only what is missing, with a NEW operation_id.'};
      if(known)operation.outcome=nodeApplyOutcome(operation,await releaseNodeApply({operation,handlers:nodeApplyHandlers,record:onRecord,signal,
        editedDraft:true,failure,drivers:{releasePending:()=>({verified:true,cleanup_complete:true,node_context:node,cleanup:{}})}}));
      else{
        let outcome={...operation.outcome,status:'FAILED',effect_possible:true,cleanup_complete:true,error:failure};
        if(early){
          const request=state.request,id=request.target.ref?.node_id??operation.targetPhase?.targetId;
          const result={...operation.outcome?.output,operation_id:operation.id,status:'FAILED',effect_possible:true,cleanup_complete:true,
            node:graph.nodes.find(n=>n.ref.node_id===id)?.ref??null,pending_phase:null,released_phase:state.pending.phase,
            checkpoint_kind:'local_node_released',configuration:{status:'unknown'},error:failure,
            next_step:{tool:'dock_workspace_observe',original_operation_id:operation.id,instruction:failure.message}};
          outcome=nodeApplyOutcome(operation,result);
          await remember(operation,'released_unconfirmed',outcome);
          Object.assign(state,{pending:null,cleanup_complete:true,effect_possible:true,result:structuredClone(result)});
        }else await remember(operation,'released_unconfirmed',outcome);
        operation.outcome=outcome;
      }
      operation.transportUncertain=false;operation.cleanupConfirmed=true;
      settlePending(operation);
      if(nodeJobs.has(id))nodeJobs.settle(id,operation.outcome);
      return true;
    }finally{running=false;}
  };
  const releaseApply=async(operation,{strategy,recoveryOperationId,signature,signal})=>{
    if(strategy!=='abandon_operation')throw new Error('Only abandon_operation can release a stopped node operation; every other strategy is refused for it. If abandon_operation is refused too, follow its next_step instead of another strategy');
    if(running||nodeJobs.busy)throw new Error('Another Dock action is still running');
    if(lastLoginomReply){
      const state=await restoreConnection(operation,signal,60000);
      if(state==='gone'&&closeLostWorkspace&&!canReleaseAfterReload(operation))return closeLost(operation,{strategy,recoveryOperationId,signature});
      if(state==='lost')return withConnectionLoss({status:'AMBIGUOUS',action_key:'operation.recover',action_revision:'1',operation_id:operation.id,phase:'release_refused',
        effect_possible:true,trace:[],recovery_operation_id:recoveryOperationId,output:{original_operation_pending:true},error:{code:'NODE_RELEASE_REFUSED',message:'No connection to Loginom'}},operation.id,state);
    }
    const draftKey=await checkDraftBeforeRelease(operation,signal);
    if(running||nodeJobs.busy||pending!==operation)throw new Error('The stopped Dock operation is no longer available for release');
    if(operation.launchedRun?.unanswered||operation.transportUncertain&&(hasPendingPreflightClose(operation)||isRecoverableInputOpening(operation))){
      await inspectNodeReleaseReceipt(operation,signal);
      signal?.throwIfAborted();
      if(running||nodeJobs.busy||pending!==operation)throw new Error('The stopped Dock operation is no longer available for release');
    }
    const stopping=!!operation.launchedRun&&operation.stopSignal?.aborted===true&&!operation.transportUncertain;
    const releaseAvailable=nodeReleaseStep(operation)??stopping;
    if(!releaseAvailable){
      if(!await inspectChangedNodeDocument(operation,signal))
        throw new Error('Release proof unavailable: inspect the operation; its last browser call is unconfirmed or its stopped phase has no node release verifier'
          +(operation.launchedRun?'. This step has launched a calculation: end it and release the step with dock_node_stop':''));
      if(running||nodeJobs.busy||pending!==operation)throw new Error('The stopped Dock operation is no longer available for release');
    }
    running=true;
    operation.releaseDraftKey=draftKey;
    try{
      const record={...operation,id:recoveryOperationId,parameters:{original_operation_id:operation.id,strategy}};
      await remember(record,'recovery_prepared');
      observations.clear();
      let returned;
      try{
        let reload, result;
        if(operation.releaseRefused?.identityChanged&&canReleaseAfterReload(operation))reload=await releaseAfterReload(operation,signal);
        else{
          try{
            if(!releaseAvailable)throw Object.assign(new Error(operation.releaseRefused.message),{code:'LOGINOM_IDENTITY_CHANGED'});
            result=await releaseNodeApply({operation,handlers:nodeApplyHandlers,record:onRecord,signal,
              drivers:stopping&&operation.nodeApply.node?{...operation.nodeApplyDrivers,releasePending:releaseLaunched(operation)}:operation.nodeApplyDrivers,
              releaseBeforeTarget:earlyRelease(operation,signal)});
          }catch(error){
            if(error?.code!=='LOGINOM_IDENTITY_CHANGED'||!canReleaseAfterReload(operation))throw error;
            reload=await releaseAfterReload(operation,signal);
          }
        }
        const outcome=nodeApplyOutcome(operation,reload?.result??result);
        if(reload){
          try{await reload.publish(()=>remember(operation,'operation_abandoned',outcome));}
          catch{
            signal?.throwIfAborted();
            operation.reloadAttempted=true;
            throw Object.assign(new Error('The verified saved graph could not be bound to the Dock workspace'),{code:'LOGINOM_IDENTITY_CHANGED'});
          }
          Object.assign(operation.nodeApply,{pending:null,cleanup_complete:true,result:structuredClone(reload.result)});
          operation.transportUncertain=false;
          // The Dock workspace now names the verified original package in its new tab.
          operation.reboundScope=structuredClone(reload.ref);
        }else await remember(operation,'operation_abandoned',outcome);
        operation.outcome=outcome;operation.cleanupConfirmed=true;
        settlePending(operation);nodeJobs.settle(operation.id,operation.outcome);
        returned={status:'SUCCEEDED',action_key:'operation.recover',action_revision:'1',operation_id:operation.id,phase:'resolved',
          effect_possible:false,error:null,trace:[],recovery_operation_id:recoveryOperationId,
          output:{resolution:'released_after_proof',goal_verified:false,original_outcome:structuredClone(operation.outcome)}};
      }catch(error){
        if(operation.retainedDraftChanged)throw Error(editedDraftAdvice);
        // The original operation keeps its gate. A blocker the user can clear is
        // named explicitly instead of leaving an empty recovery list.
        const message=String(error?.message??error).slice(0,1000);
        const reloaded=error?.code==='LOGINOM_IDENTITY_CHANGED'||signal?.aborted&&operation.reloadProgress;
        const diagnostic=operationFailureDiagnostic(error);
        const waitingForLoginom=!reloaded&&filterReconnectPending(operation)&&diagnostic.code==='LOGINOM_DISCONNECTED'
          &&diagnostic.detail==='reason=awaiting_original_attempt';
        if(reloaded)refuseChangedNodeIdentity(operation,message);
        else if(!waitingForLoginom)operation.releaseRefused={message,ui_blocker:error?.userAction??null,userOnly:error?.userOnly===true,...(error?.running===true?{running:true}:{})};
        const retry=reloaded&&canReleaseAfterReload(operation)?dockRecoveryAdvice(operation):null;
        const userAction=waitingForLoginom?error?.userAction:operation.releaseRefused.ui_blocker;
        const trigger=retry||waitingForLoginom?null:browserRecoveryTrigger(operation,null);
        const windowStep=addOnlyWindowStep(operation);
        const nextStep=windowStep??(waitingForLoginom?{
          instruction:'Wait for the original Loginom session to reconnect. Then call dock_operation_recover with abandon_operation for the original operation_id and a NEW recovery_operation_id. If the original session cannot reconnect, report the operation as blocked.'
        }:operation.releaseRefused?.running?stopRunStep(operation):trigger?browserRecoveryNext(operation,trigger)
          :earlyNodePhase(operation)&&operation.releaseRefused?.userOnly?{instruction:userAction}:null);
        returned={status:'AMBIGUOUS',action_key:'operation.recover',action_revision:'1',operation_id:operation.id,phase:'release_refused',
          effect_possible:true,trace:[],recovery_operation_id:recoveryOperationId,
          error:{code:'NODE_RELEASE_REFUSED',message},
          // With browser recovery the agent clears the blocker itself; the user is not asked to.
          output:{original_operation_pending:pending===operation,...(retry
            ?{next_step:retry.next_steps[0],
              ...(retry.user_action?{user_action:retry.user_action}:{}),...(retry.warnings?{warnings:retry.warnings}:{})}
            :{...(userAction?trigger?{ui_blocker:userAction}:{user_action:userAction}:{}),
              ...(nextStep?{next_step:nextStep}:{})})}};
      }
      returned.output=withClientErrors(operation,returned.output,returned.output.original_outcome?.output?.warnings);
      await remember(record,'recovery_completed',returned);
      auxiliary.set(recoveryOperationId,{signature,outcome:structuredClone(returned)});
      return structuredClone(returned);
    }finally{delete operation.releaseDraftKey;running=false;}
  };
  const saveConnectionPending=operation=>!operation?.transportUncertain
    &&['package.save_as','package.save_checkpoint'].includes(operation?.action.action_key)
    &&operation.outcome?.output?.connection_recovery_pending===true;
  const saveTimedOut = operation => {
    const stage = (operation.saveReceipt ?? operation.outcome)?.output?.save_deadline?.last_stage;
    return isSaveAction(operation.action.action_key) && !!stage && stage !== 'cleanup';
  };
  const submittedSaveTimedOut = operation => {
    const receipt = operation.saveReceipt ?? operation.outcome;
    return saveTimedOut(operation) && receipt.status === 'AMBIGUOUS' && receipt.effect_possible === true
      && receipt.trace.some(entry => entry.event === 'save_requested' && entry.path === operation.checkpoint?.path);
  };
  const dockRecoveryAdvice = operation => {
    const base = [{ tool: 'dock_workspace_observe', arguments: {}, required_fields: [],
      requires: [], provides: ['observation_id', 'fresh_ui_refs'] }];
    if (!operation || pending !== operation) return { recovery_options: [], next_steps: base };
    if (running && isSaveAction(operation.action.action_key)) return { recovery_options: [], next_steps: base };
    if(operation.retainedDraftChanged)return {recovery_options:[],next_steps:[],internal_resume_available:false,
      retained_draft_check:{status:'changed',check:operation.retainedDraftChanged},
      next_step:{instruction:editedDraftAdvice}};
    if(operation.releaseRefused?.identityChanged){
      if(canReleaseAfterReload(operation))return {recovery_options:['abandon_operation'],next_steps:[{
        tool:'dock_operation_recover',arguments:{operation_id:operation.id,strategy:'abandon_operation'},
        required_fields:['recovery_operation_id'],instruction:'Use a new recovery_operation_id. Dock can verify the original saved graph before abandoning this configuration.'}],
        ...(operation.reloadAwaitingLogin?{user_action:operation.releaseRefused.ui_blocker}
          :reloadObserved(operation)?{warnings:[reloadLoss]}:{})};
      return {recovery_options:[],next_steps:[],user_action:operation.releaseRefused.ui_blocker};
    }
    base.unshift({ tool: 'dock_operation_inspect', arguments: { operation_id: operation.id },
      required_fields: [], requires: [], provides: ['completion_receipt', 'cleanup_state'] });
    if(!operation.cleanupConfirmed && submittedSaveTimedOut(operation))return {recovery_options:[],next_steps:[{...base[0],
      instruction:'The Save deadline expired after submission. Inspect this SAME operation_id to check the original session and read back its result. Inspection can wait up to 10 seconds for native reconnect. Do not repeat Save or dismiss its dialog.'}]};
    if(saveConnectionPending(operation))return {recovery_options:[],next_steps:[{...base[0],
      instruction:'The original Save awaits native session recovery. Repeat dock_operation_inspect with this SAME operation_id; each inspection waits up to 10 seconds for the original reconnect. '
        +(saveTimedOut(operation)?'The Save deadline has elapsed. Inspection verifies the result of the original request after reconnect. ':'Continue inspecting while connection recovery is pending within the original operation deadline. ')
        +'Do not repeat Save, use workspace observation or stop after the first reconnect timeout. Save completion and cleanup must be reconciled from the original receipt.'}]};
    if(operation.action.capability==='node.apply'&&operation.nodeApply?.pending?.phase==='open'
      &&typeof operation.nodeApplyDrivers?.verifyPendingOpen==='function'&&!operation.transportUncertain){
      // Release stays available if the opening proof is refused on resume.
      const release=nodeReleaseStep(operation);
      return {recovery_options:['resume',...(release?['abandon_operation']:[])],next_steps:[{tool:'dock_node_resume',arguments:{operation_id:operation.id},required_fields:[],
        requires:['fresh_same_node_and_settled_open_receipt'],provides:['continuation_of_original_operation'],
        instruction:'Reobserve the original node; retry only opening if no wizard is open, otherwise continue its owned wizard.'},...(release?[release]:[])],internal_resume_available:true};
    }
    if(operation.action.capability==='node.apply'&&operation.nodeApply?.pending?.phase==='finish'&&!operation.nodeApply.finish_resume_refused&&operation.nodeApply.execution.status!=='pending'
      &&typeof operation.nodeApplyDrivers?.verifyPendingFinish==='function'&&!operation.transportUncertain){
      const release=nodeReleaseStep(operation);
      return {recovery_options:['resume',...(release?['abandon_operation']:[])],next_steps:[{tool:'dock_node_resume',arguments:{operation_id:operation.id},required_fields:[],
        requires:['settled_finish_receipts_refused_before_launch'],provides:['continuation_of_original_operation'],
        instruction:'Resume retries the graph finish only if every launch or deactivation gesture of the stopped finish was refused before taking effect. If resume is refused, release the operation.'},...(release?[release]:[])],internal_resume_available:true};
    }
    if(operation.action.capability==='node.apply'&&operation.nodeApply?.pending?.phase==='input_mapping'&&operation.inputMappingRecovery){
      const recovery=operation.inputMappingRecovery;
      if(recovery.available)base.push({tool:'dock_node_resume',arguments:{operation_id:operation.id},required_fields:[],
        requires:['original_completed_input_done','same_prepared_graph','live_mapping_probe'],provides:['verified_input_mapping','continuation_of_original_operation']});
      const release=!recovery.available&&nodeReleaseStep(operation);
      return {recovery_options:release?['abandon_operation']:[],next_steps:release?[release,...base]:base,input_mapping_recovery:structuredClone(recovery),internal_resume_available:false};
    }
    if(operation.action.capability==='node.apply'&&operation.nodeApply?.pending?.phase==='output_mapping'&&operation.outputMappingRecovery){
      const recovery=operation.outputMappingRecovery;
      if(recovery.available)base.push({tool:'dock_node_resume',arguments:{operation_id:operation.id},required_fields:[],
        requires:['original_completed_output_done','same_prepared_graph','live_mapping_probe'],provides:['verified_output_mapping','continuation_of_original_operation']});
      const release=!recovery.available&&nodeReleaseStep(operation);
      return {recovery_options:release?['abandon_operation']:[],next_steps:recovery.available?[base.at(-1)]:release?[release,base[0]]:[base[0]],output_mapping_recovery:structuredClone(recovery),internal_resume_available:false};
    }
    if (operation.lostCalls?.length&&operation.transportUncertain&&!filterConfigure(operation)) return { recovery_options: [], next_steps: [{...base[0],
      tool:'dock_operation_inspect',arguments:{operation_id:operation.id},instruction:'The reply to the last browser call was lost and the page has not finished it yet. Do not repeat this step; inspect it again in a minute. If it stays so, report this step as blocked. Everything saved before is in place.'}]};
    if (operation.transportUncertain) return { recovery_options: [], next_steps: filterConfigure(operation)?[{...base[0],
      instruction:'The browser did not confirm whether the Filter gesture ran. Keep the original operation_id. If its receipt is still unconfirmed after inspection, report this operation as blocked and leave the wizard and package untouched.'}]:base };
    if(operation.action.capability==='node.apply'){
      const release=nodeReleaseStep(operation);
      return {recovery_options:release?['abandon_operation']:[],next_steps:release?[release,...base]:base,
        internal_resume_available:operation.cleanupConfirmed===true&&!operation.nodeApply?.pending};
    }
    if(operation.action.capability==='node.target.internal')return {recovery_options:[],next_steps:base,internal_resume_available:operation.cleanupConfirmed===true&&!operation.targetPhase?.pending};
    if(operation.action.capability==='artifact.upload') {
      if(operation.deliveryOperationId){
        if(operation.cleanupConfirmed && !operation.verification)base.push({tool:'dock_artifact_delivery_resume',
          arguments:{operation_id:operation.deliveryOperationId},required_fields:['resume_id','budget_ms'],
          requires:['confirmed_browser_completion','same_delivery_context','original_deadline'],provides:['server_copy_byte_verification']});
        return {recovery_options:[],next_steps:base};
      }
      if(operation.cleanupConfirmed && (!operation.verification || operation.verification.settled))base.push({
        tool:'dock_artifact_verify',arguments:{operation_id:operation.id},required_fields:['verification_id','observation_id','file_ref'],
        requires:['fresh_observed_authorized_csv_ref','confirmed_browser_completion'],provides:['server_copy_byte_verification']});
      return {recovery_options:[],next_steps:base};
    }
    if (!operation.cleanupConfirmed && saveTimedOut(operation)) return { recovery_options: [], next_steps: [base[0], {
      ...base[1], instruction: operation.outcome.effect_possible === false
        ? 'Save stopped before a possible effect. Inspect the same operation once the original workflow is clear of dialogs and menus. Inspection can verify cleanup and release the operation.'
        : 'The Save deadline expired and browser cleanup is unconfirmed. Observe the current workspace and check the original Save outcome. Do not repeat Save or dismiss its dialog.',
    }] };
    const strategies = operation.storageDownloadNavigation && !operation.cleanupConfirmed ? []
      : operation.cleanupConfirmed === false ? ['restore_control']
      : ['abandon_operation', ...(operation.action.capability === 'ui.act' ? ['accept_observed_state'] : []),
        ...(operation.action.capability === 'link.create.v1' && operation.parameters.target_port.kind === 'add'
          && !operation.outcome?.output?.reason && operation.outcome?.output?.added_ports?.length === 1
          && operation.outcome?.output?.added_links?.length === 0 ? ['complete_link'] : [])];
    for (const strategy of strategies) {
      const observed = ['abandon_operation', 'accept_observed_state'].includes(strategy);
      base.push({ tool: 'dock_operation_recover', arguments: { operation_id: operation.id, strategy },
        required_fields: ['recovery_operation_id', ...(observed ? ['observation_id'] : [])],
        id_roles: { operation_id: 'original_pending_operation', recovery_operation_id: 'new_unique_request' },
        requires: ['confirmed_browser_completion', ...(strategy === 'restore_control' ? [] : ['confirmed_cleanup']),
          ...(observed ? ['fresh_observation_id'] : [])], provides: ['recovery_receipt'] });
    }
    if (operation.cleanupConfirmed === true && !operation.storageDownloadNavigation) base.push({ tool: 'dock_ui_action',
      arguments: { recovery_operation_id: operation.id }, required_fields: ['operation_id', 'observation_id', 'action'],
      id_roles: { operation_id: 'new_unique_request', recovery_operation_id: 'original_pending_operation' },
      requires: ['fresh_observation_id', 'observed_owned_ui_ref', 'confirmed_browser_completion', 'confirmed_cleanup'],
      provides: ['gesture_receipt', 'reconciliation'] });
    return { recovery_options: strategies, next_steps: base };
  };
  // Browser recovery follows exhausted Dock recovery only (design 2026-10-19 §5):
  // a refused release (T1), no remaining Dock option (T2) or the same phase of
  // the same node failing again after a recovery (T3). Unconfirmed calls never qualify.
  const recoveryAdvice = operation => {
    const advice = dockRecoveryAdvice(operation);
    if(operation?.retainedDraftChanged)return advice;
    if(operation&&pending===operation&&operation.releaseRefused?.running||retainedRun(operation)&&!nodeReleaseStep(operation))return {...advice,next_steps:[stopRunStep(operation),...advice.next_steps]};
    const manualStep=addOnlyWindowStep(operation);
    if(manualStep)return {...advice,next_steps:[manualStep,...advice.next_steps.filter(step=>step.tool!==manualStep.tool)]};
    const trigger = browserRecoveryTrigger(operation, advice);
    if (trigger) return { ...advice, browser_recovery: trigger.reason,
      next_steps: [browserRecoveryNext(operation, trigger), ...advice.next_steps] };
    if (operation && pending === operation && !operation.transportUncertain && !nodeJobs.busy
      && operation.nodeApply?.request.target.type === 'exports.text'
      && operation.nodeApply.pending?.phase === 'input_mapping'
      && advice.internal_resume_available === false && !advice.recovery_options.length
      && !advice.next_steps.some(next => next.tool === 'dock_node_resume')) return { ...advice,
      next_step: { instruction: 'Report that this exports.text operation is blocked in input_mapping, citing its operation_id and error. '
        + 'No dock_node_resume or dock_operation_recover strategy is available for this checkpoint. '
        + 'Do not retry either tool, reapply the export with a new operation_id, use generic UI gestures, or save through the pending operation. '
        + 'Read-only observation can describe the UI but cannot release this operation. Settings, execution, file output and package persistence remain unverified; do not report success.' } };
    return advice;
  };
  const nodeRecoveryStep = operation => {
    const state = operation?.nodeApply;
    if(earlyNodePhase(operation))return {key:['pretarget',state.request.document_id,state.request.workflow_ref.workflow_id,operation.id,
      state.pending?.phase??'target'].join('|'),kind:'node_target',document_id:state.request.document_id,
      workflow_id:state.request.workflow_ref.workflow_id,node_id:null,node_type:state.request.target.type,phase:state.pending?.phase??'target'};
    if (!state?.node || !state.pending) return null;
    return { key: ['node', state.node.document_id, state.node.workflow_id, state.node.node_id, state.pending.phase].join('|'),
      kind: 'node', document_id: state.node.document_id, workflow_id: state.node.workflow_id, node_id: state.node.node_id,
      node_type: state.request.target.type, phase: state.pending.phase };
  };
  const failureCode = operation => operation?.outcome?.error?.cause?.code ?? operation?.outcome?.error?.code ?? null;
  function exportRecoveryTrigger(operation) {
    const state = operation?.nodeApply;
    if (!browserRecovery || !operation || pending || operation.action.capability !== 'node.apply' || operation.transportUncertain
      || !state?.export_download_refusal || !state.node || operation.exportRecovered
      || typeof operation.nodeApplyDrivers?.recoveryReadExport !== 'function' || laterExportToSameFile(operation)) return null;
    return { reason: 'EXPORT_DOWNLOAD_UNCONFIRMED', step: { key: ['export', state.node.document_id, state.node.workflow_id,
      state.node.node_id, state.execution?.execution_id].join('|'), kind: 'export', document_id: state.node.document_id,
      workflow_id: state.node.workflow_id, node_id: state.node.node_id, node_type: state.request.target.type, phase: 'read' } };
  }
  // A file read after another export to the same destination could attribute that
  // export's bytes to this execution; such an export stays unconfirmed.
  function laterExportToSameFile(operation) {
    const destination = operation.nodeApply.request.parameters?.destination;
    const ordered = [...operations.values()];
    return ordered.slice(ordered.indexOf(operation) + 1).some(other => other.action.capability === 'node.apply'
      && other.nodeApply?.request?.target?.type === 'exports.text' && other.outcome?.status !== 'NOT_APPLIED'
      && (destination === undefined || other.nodeApply.request.parameters?.destination === undefined
        || other.nodeApply.request.parameters.destination === destination));
  }
  function browserRecoveryTrigger(operation, advice) {
    if (operation?.retainedDraftChanged||operation?.releaseRefused?.identityChanged||operation?.releaseRefused?.userOnly||operation?.releaseRefused?.running
      ||retainedRun(operation)&&!nodeReleaseStep(operation)) return null;
    const exported = exportRecoveryTrigger(operation);
    if (exported) return exported;
    if (!browserRecovery || !operation || addOnlyWindowStep(operation) || pending !== operation || operation.action.capability !== 'node.apply'
      || operation.transportUncertain || !earlyNodePhase(operation)&&typeof operation.nodeApplyDrivers?.releasePending !== 'function') return null;
    // Export draft release must not hand an unsettled file-read lease to the
    // generic node route. Its settled download refusal has the separate T4 path.
    if (operation.nodeApply?.request.target.type === 'exports.text'
      && operation.nodeApply.pending?.phase === 'read') return null;
    const step = nodeRecoveryStep(operation);
    if (!step) return null;
    if (step.kind === 'node' && operation.nodeApplyDrivers.releasePendingPhases
      && !operation.nodeApplyDrivers.releasePendingPhases.includes(step.phase)
      && typeof operation.nodeApplyDrivers.recoveryReleasePending !== 'function') return null;
    if (operation.releaseRefused) return { reason: 'NODE_RELEASE_REFUSED', step };
    const prior = recoveredSteps.get(step.key);
    if (prior && prior.operation_id !== operation.id && prior.code === failureCode(operation))
      return { reason: 'REPEATED_PHASE_FAILURE', step };
    if (advice && !advice.recovery_options.length && !advice.next_steps.some(next => next.tool === 'dock_node_resume'))
      return { reason: 'NO_RECOVERY_OPTION', step };
    return null;
  }
  function browserRecoveryNext(operation, trigger) {
    return { tool: 'dock_browser_recovery', arguments: { action: 'start', operation_id: operation.id },
      reason: trigger.reason, step: structuredClone(trigger.step),
      instruction: 'Dock recovery for this step is exhausted. Start browser recovery for this operation and complete only this '
        + 'step yourself in the same Loginom tab. Do not ask the user to close wizards or fix the interface. If '
        + 'dock_browser_recovery refuses start for this step, the operation stays blocked: do not repeat dock_operation_recover or start; '
        + 'report it as a blocker.' };
  }
  const browserRecoveryApi = {
    browserRecoveryBasis(operationId) {
      if (!browserRecovery) throw new Error('Browser recovery is unavailable in this session');
      const operation = operations.get(operationId);
      if (!operation) throw new Error('Operation is not known in this session');
      if (running || nodeJobs.busy) throw new Error('Another Dock action is still running; wait for it before browser recovery');
      const trigger = browserRecoveryTrigger(operation, dockRecoveryAdvice(operation));
      if (!trigger) throw new Error('No browser recovery trigger for this operation; follow its Dock next_step');
      operation.browserRecoveryReason = trigger.reason;
      const request = operation.nodeApply.request;
      if (trigger.step.kind === 'export') return { ...trigger, goal: { node: structuredClone(operation.nodeApply.node),
        node_type: request.target.type, destination: operation.nodeApply.request.parameters?.destination ?? null,
        execution: structuredClone(operation.nodeApply.execution),
        required_result: 'The export already completed; its download was not confirmed. Remove what blocks the file storage '
          + 'view or download (dialogs, masks, notifications) and return to the scenario graph. Do not export again; the '
          + 'runtime repeats only the file read and verifies its bytes.' } };
      if(trigger.step.kind==='node_target')return {...trigger,goal:{document_id:request.document_id,workflow_ref:structuredClone(request.workflow_ref),
        target:structuredClone(request.target),partial_node_id:operation.targetPhase?.targetId??null,
        stopped_phase:trigger.step.phase,required_result:'Return to the original prepared scenario graph, with no wizard, dialog or mask and all nodes unlocked. '
          +'Do not create, delete, rename, move, connect, configure or execute nodes. Preserve all partial target effects; the runtime must reconcile their original receipts and find the exact target before release. '
          +'Do not cancel a foreign draft or close workspace tabs or the package; stop if ownership is unknown. Unknown effects remain blocked; restoring the graph does not verify the failed request.'}};
      return { ...trigger, goal: { node: structuredClone(operation.nodeApply.node), node_type: request.target.type,
        stopped_phase: trigger.step.phase, verified_phases: operation.nodeApply.phases.map(p => p.phase),
        requested_finish: request.finish, error: structuredClone(operation.outcome?.error ?? null),
        ...(operation.releaseRefused ? { ui_blocker: operation.releaseRefused.ui_blocker ?? operation.releaseRefused.message } : {}),
        how: 'Leave node views and visualizers through the scenario breadcrumb (Сценарий); never close workspace tabs or the package.',
        required_result: 'Leave this node unlocked on the quiet graph with no wizard, dialog or mask open.'
          + (trigger.reason === 'REPEATED_PHASE_FAILURE'
            ? nodePhaseMayHaveLaunched(trigger.step.phase, request.finish)
              ? ' The original execution may already have started. Do not click Execute or start this node again.'
              : ' Complete the settings and ports in the original request before returning to the graph.'
            : '') } };
    },
    async browserRecoveryHandoff(operationId) {
      const operation = operations.get(operationId);
      if (!operation || operation.storageDownloadNavigation || pending !== operation && !exportRecoveryTrigger(operation))
        return { stopped: false, reason: 'The operation is no longer eligible for browser recovery' };
      if (running || nodeJobs.busy || delivery.busy || delivery.blocksMutations || sourceReads.busy) return { stopped: false, reason: 'A Dock action is still running' };
      if (operation.transportUncertain) return { stopped: false, reason: 'The last browser call of this operation is unconfirmed' };
      if(operation.releaseRefused?.userOnly)return {stopped:false,reason:operation.releaseRefused.ui_blocker};
      try{await checkDraftBeforeRelease(operation);}
      catch(error){return {stopped:false,reason:error.message};}
      if(operation.nodeApply?.pending?.phase==='workflow'){
        try{await verifyPendingWorkflowReceipt({operation,adapter:operation.nodeTargetAdapter,deadline:now()+10000,now});}
        catch(error){return {stopped:false,reason:String(error.message).slice(0,1000)};}
      }
      const windowStep=addOnlyWindowStep(operation);
      if(windowStep)return {stopped:false,reason:windowStep.instruction};
      if(operation.targetPhase?.pending){
        // Target gestures use their own page ledger, not parent lastReceipt.
        // Read only that original effect; graph repair cannot settle its call.
        try{
          const deadline=now()+10000;
          const receipt=await operation.nodeTargetAdapter.reconcile(operation.targetPhase.pending,null,deadline);
          if(now()>=deadline||receipt?.completed!==true||receipt.cleanup_complete!==true)
            return {stopped:false,reason:'The original target receipt has no confirmed completion and cleanup'};
        }catch(error){return {stopped:false,reason:String(error.message).slice(0,1000)};}
      }
      // A sent abort or an expired timeout is not proof: only the page ledger is.
      const state = operation.lastReceipt ? await readReceipt(operation) : { state: 'none' };
      // Completion stops the callback; UI cleanup is proved afresh after browser recovery.
      if (state?.state !== 'none' && state?.state !== 'completed')
        return { stopped: false, reason: 'The last browser receipt is ' + (state?.state ?? 'unavailable') };
      leased = operation.id;
      return { stopped: true, proof: { receipt_id: operation.lastReceipt?.id ?? null, receipt_state: state.state,
        cleanup_complete: state.receipt?.cleanup_complete ?? null } };
    },
    async verifyBrowserRecovery({ operationId, step, attested, signal }) {
      const operation = operations.get(operationId);
      if (!operation || leased !== operationId) throw new Error('The browser lease does not belong to this operation');
      if (step.kind === 'export') return verifyRecoveredExport(operation, step, attested, signal);
      if (pending !== operation) throw new Error('The browser lease does not belong to this pending operation');
      const code = failureCode(operation), reason = operation.browserRecoveryReason;
      running = true;
      let result;
      const receiptBefore = operation.lastReceipt;
      const journal = { started: false };
      try {
        observations.clear();
        // Release-proof runs even when the stopped phase has no own verifier;
        // the stopped procedure and its predicate are not called again (§8).
        const drivers = operation.nodeApplyDrivers;
        result = await releaseNodeApply({ operation, handlers: nodeApplyHandlers, signal,
          record: event => { journal.started = true; return onRecord(event); },
          releaseBeforeTarget:earlyRelease(operation,signal),
          drivers: { ...drivers, releasePending: drivers.recoveryReleasePending ?? drivers.releasePending } });
      } catch (error) {
        // Only a refusal before any gesture, or after gestures whose own receipts settled with cleanup,
        // is a settled unresolved result; anything else leaves the release outcome unknown.
        const gestured = operation.lastReceipt !== receiptBefore;
        const receipt = gestured && !operation.transportUncertain ? await readReceipt(operation).catch(() => null) : null;
        const uncertainRelease = operation.transportUncertain === true || journal.started
          || gestured && (receipt?.state !== 'completed' || receipt.receipt?.cleanup_complete !== true);
        return { status: 'unresolved', facts: [], reason: String(error?.message ?? error).slice(0, 1000), uncertain: uncertainRelease };
      } finally { running = false; }
      const request = operation.nodeApply.request;
      const readable = step.kind!=='node_target'&&reason === 'REPEATED_PHASE_FAILURE' && !['programming.javascript', 'exports.text'].includes(request.target.type);
      const receipt = { id: operation.id + ':br' + (++recoverySequence), kind: 'browser_recovery', status: 'continuable',
        source_operation_id: operation.id, step: structuredClone(step), reason,
        facts: [step.kind==='node_target'?'pretarget_released_on_quiet_graph':'node_released_on_quiet_graph', 'no_wizard_dialog_or_mask'], attested_by_model: structuredClone(attested),
        node: structuredClone(result.node), request: structuredClone(request),
        configuration: structuredClone(result.configuration), execution: structuredClone(result.execution) };
      receipt.next_step = readable ? { tool: 'dock_node_read', original_operation_id: operation.id,
        instruction: 'The runtime verified that the same node rests unlocked on the quiet graph. To read an already active result '
          + 'or wait for an already running execution, call dock_node_read with a NEW operation_id and source_operation_id:"'
          + receipt.id + '" and use the default execution policy. Do not re-apply the failed procedure.' } : result.next_step;
      const event = { operation_id: operation.id, action_key: 'node.apply', action_revision: request.contract_revision,
        phase: 'browser_recovery_receipt', receipt };
      const ack = await onRecord(event);
      if (!ack || fingerprint('ack', Object.fromEntries(Object.keys(event).map(k => [k, ack[k]]))) !== fingerprint('ack', journalCopy(event, ack)))
        throw new Error('Browser recovery receipt journal acknowledgement differs');
      // The lock is released only after the receipt is durable.
      operation.outcome = nodeApplyOutcome(operation, result); operation.cleanupConfirmed = true;
      // Redelivery of the original request reports its own failure and the linked recovery.
      operation.outcome.output.browser_recovery = { receipt_id: receipt.id, status: receipt.status, facts: receipt.facts };
      await remember(operation, 'operation_abandoned', operation.outcome);
      settlePending(operation); nodeJobs.settle(operation.id, operation.outcome);
      recoveryReceipts.set(receipt.id, receipt);
      recoveredSteps.set(step.key, { operation_id: operation.id, code, receipt_id: receipt.id });
      leased = null;
      return { status: 'continuable', facts: receipt.facts, receipt_id: receipt.id, next_step: receipt.next_step,
        original_operation: { operation_id: operation.id, status: operation.outcome.status, phase: operation.outcome.phase,
          configuration: receipt.configuration, execution: receipt.execution } };
    },
    async stopBrowserRecovery({ operationId, uncertain }) {
      if (uncertain) return { state: 'retained_uncertain', reason: 'A browser recovery action has an unknown outcome; Dock mutations stay blocked.' };
      if (leased === operationId) leased = null;
      // Unknown effects are never discarded to clear the journal (§9).
      return { state: 'retained', reason: 'The original operation keeps its gate; inspect it for the next Dock step.' };
    },
  };
  // The original export stays FAILED; the recovery receipt carries the byte-verified file.
  async function verifyRecoveredExport(operation, step, attested, signal) {
    running = true;
    let file;
    try {
      observations.clear();
      file = await operation.nodeApplyDrivers.recoveryReadExport(operation.nodeApply, { signal });
    } catch (error) {
      // Only a refusal that restored the quiet graph is settled; any other failure leaves storage gestures unknown.
      return { status: 'unresolved', facts: [], reason: String(error?.message ?? error).slice(0, 1000),
        uncertain: error?.nodePhaseRefusal?.cleanup_complete !== true };
    } finally { running = false; }
    const receipt = { id: operation.id + ':br' + (++recoverySequence), kind: 'browser_recovery', status: 'completed',
      source_operation_id: operation.id, step: structuredClone(step), reason: operation.browserRecoveryReason,
      facts: ['export_file_storage_row_observed', 'export_file_bytes_verified'], attested_by_model: structuredClone(attested),
      node: structuredClone(operation.nodeApply.node), file_artifacts: [structuredClone(file)] };
    receipt.next_step = { tool: 'dock_action_run', original_operation_id: operation.id,
      instruction: 'The exported file is now downloaded and byte-verified (file_artifacts). Do not export again. Save the '
        + 'package with package.save_checkpoint and a NEW operation_id if it is not saved yet, then report the file.' };
    const event = { operation_id: operation.id, action_key: 'node.apply', action_revision: operation.nodeApply.request.contract_revision,
      phase: 'browser_recovery_receipt', receipt };
    const ack = await onRecord(event);
    if (!ack || fingerprint('ack', Object.fromEntries(Object.keys(event).map(k => [k, ack[k]]))) !== fingerprint('ack', journalCopy(event, ack)))
      throw new Error('Browser recovery receipt journal acknowledgement differs');
    operation.exportRecovered = true;
    if (operation.outcome?.output) {
      operation.outcome.output.browser_recovery = { receipt_id: receipt.id, status: receipt.status, facts: receipt.facts,
        file_artifacts: structuredClone(receipt.file_artifacts) };
      // The recovered export no longer offers browser recovery as its next step.
      operation.outcome.output.next_step = receipt.next_step;
      nodeJobs.settle(operation.id, operation.outcome);
    }
    recoveryReceipts.set(receipt.id, receipt);
    leased = null;
    return { status: 'completed', facts: receipt.facts, receipt_id: receipt.id, file_artifacts: receipt.file_artifacts,
      next_step: receipt.next_step, original_operation: { operation_id: operation.id, status: operation.outcome?.status } };
  }
  const view = (operation, outcome, draftCheckUnavailable = false) => ({ status: 'SUCCEEDED', action_key: 'operation.inspect', action_revision: '1',
    operation_id: operation?.id, phase: 'observed', effect_possible: false, error: null, trace: [], output: withClientErrors(operation, {
      operation_id: operation?.id ?? null, state: !operation ? 'idle' : pending === operation ? 'pending' : 'resolved',
      outcome: outcome ?? operation?.outcome ?? null, cleanup_confirmed: operation ? operation.cleanupConfirmed === true : true,
      effect_state: !operation ? 'none' : operation.transportUncertain ? 'unknown' : pending === operation ? 'partial_or_unverified'
        : operation.outcome?.resolution ? 'observed_unverified' : 'verified',
      ...(draftCheckUnavailable?{recovery_options:[],internal_resume_available:false,
        retained_draft_check:{status:'unavailable',check:'browser_read'},next_steps:[{
          tool:'dock_operation_inspect',arguments:{operation_id:operation.id},required_fields:[],
          instruction:'The retained Loginom draft could not be checked. Inspect this operation again before attempting recovery.',
        }]}:recoveryAdvice(operation)),
    },(outcome??operation?.outcome)?.output?.warnings) });
  const retainObservation = (outcome, options) => {
    try { return observations.retain(outcome, options); }
    catch {
      // Delivery failure after a gesture must not become a pre-action rejection.
      // The immutable browser receipt remains in the journal/operation record.
      return { ...outcome, output: { observation_required: true, verification_required: true,
        ...(outcome.output?.gesture_applied === undefined ? {} : { gesture_applied: outcome.output.gesture_applied }),
        observation_error: 'Observation could not fit a page; request a narrower workspace scope and inspect the operation.' } };
    }
  };
  const inspect = async ({ operationId, signal, observeOnly, deadlineAt } = {}) => {
    signal?.throwIfAborted();
    const operation = operationId ? operations.get(operationId) : pending;
    if(operationId&&!operation&&!auxiliary.has(operationId)&&!nodeJobs.has(operationId)&&!sourceReads.has(operationId)){
      const receipt=getPreparationReceipt(operationId);
      if(receipt)return {status:'SUCCEEDED',action_key:'operation.inspect',action_revision:'1',operation_id:operationId,
        phase:'retained_preparation_receipt',effect_possible:false,output:{state:'resolved',receipt:structuredClone(receipt),
          next_steps:[{tool:'dock_action_describe',instruction:'Request selected node_types and modes for complete rules. This is the retained preparation receipt, not a fresh workspace observation.'}]},error:null,trace:[]};
    }
    if (operationId && !operation) throw new Error('Operation is not known in this session');
    if (!operation || pending !== operation) return view(operation);
    if(!running&&!leased&&!nodeJobs.busy){
      let state=!canReleaseAfterReload(operation)&&await provenLoss?.()?'gone':'here';
      if(state==='here'&&operation.nodeApply&&(connection.since()!==null||operation.lostCalls?.length))state=await restoreConnection(operation,signal);
      if(state==='lost'||state==='gone'){
        const seen=view(operation),{error,next_step}=await withConnectionLoss({status:'AMBIGUOUS'},operation.id,state);
        return {...seen,output:{...seen.output,recovery_options:['abandon_operation'],next_steps:[next_step],connection:{status:state==='gone'?'session_lost':'lost',message:error.message}}};
      }
    }
    if(!observeOnly&&!running&&!leased&&!nodeJobs.busy)await closeClientErrorBetween(operation,'inspect',signal);
    if (isSaveAction(operation.action.action_key)) {
      if (observeOnly || running) return view(operation);
      running = true;
      let outcome;
      try { outcome = await reconcilePending(signal, { deadlineAt, inspectSave: true }); }
      finally { running = false; }
      return view(operation, outcome);
    }
    if(retainedWorkspace&&operation.nodeApply?.pending&&!running&&!leased&&!nodeJobs.busy)await untouchedDraft(operation);
    // The browser receipt can settle transport while the host write is still pending.
    if(observeOnly&&operation.transportUncertain&&!running&&!leased&&!nodeJobs.busy)
      await inspectNodeReleaseReceipt(operation,signal);
    const outcome=observeOnly?undefined:await reconcilePending(signal,{ deadlineAt });
    if(!retainedWorkspace||pending!==operation||operation.action.capability!=='node.apply'||operation.transportUncertain
      ||operation.releaseRefused?.identityChanged||operation.retainedDraftChanged)return view(operation,outcome);
    if(running||leased||nodeJobs.busy)
      return view(operation,outcome,operation.lastReceipt?.action_key==='node.output_port.open.internal');
    running=true;
    try{
      await checkDraftBeforeRelease(operation,signal);
      return view(operation,outcome);
    }catch{
      signal?.throwIfAborted();
      return view(operation,outcome,!operation.retainedDraftChanged);
    }finally{running=false;}
  };
  const nodeResumeRefusal='Resume requires the original inspected node checkpoint without an unresolved phase';
  const nodeResumeBlocked=operation=>{
    const configureContinuation=operation?.nodeApply?.pending?.phase==='configure'
      &&operation.nodeApply.request.target.type==='transform.date_time'&&typeof operation.nodeApplyDrivers?.verifyPendingConfigure==='function';
    const openContinuation=operation?.nodeApply?.pending?.phase==='open'&&!operation.transportUncertain
      &&typeof operation.nodeApplyDrivers?.verifyPendingOpen==='function';
    const finishContinuation=operation?.nodeApply?.pending?.phase==='finish'&&!operation.transportUncertain
      &&!operation.nodeApply.finish_resume_refused&&typeof operation.nodeApplyDrivers?.verifyPendingFinish==='function';
    return !operation||pending!==operation||!configureContinuation&&!openContinuation&&!finishContinuation&&(!!operation.nodeApply?.pending||!operation.cleanupConfirmed);
  };
  const nodeJobs=createNodeOperationRunner({async run(request,options){
      const {continuation}=options;
      if(!continuation)return runtime.runNodeApply(request,options);
      const operation=operations.get(request.operation_id);
      if(!options.resume||pending!==operation||!operation||now()>=continuation.expiresAt)
        throw Error('The checked Loginom continuation is no longer available');
      const code=`async page=>({status:'SUCCEEDED',action_key:'workspace.step',action_revision:'1',
        phase:'observed',effect_possible:false,error:null,trace:[],output:{
          unchanged:await page.evaluate(${verifyRetainedStep.toString()},${JSON.stringify(continuation.ticket)})}})`;
      const checked=await execute(code,{timeout:6000,signal:options.signal}).catch(()=>null);
      const changed=checked?.status==='SUCCEEDED'&&checked.output?.unchanged!==true;
      if(changed)continuation.refuseDraft();
      options.signal.throwIfAborted();
      if(changed)
        throw Error('The checked Loginom window or draft changed before continuation');
      if(now()>=continuation.expiresAt||checked?.status!=='SUCCEEDED')
        throw Error('The checked Loginom continuation is no longer available');
      operation.retainedContinuation=continuation;
      try{return await runtime.runNodeApply(request,options);}
      finally{delete operation.retainedContinuation;}
    },
    admitResume:id=>{
      const operation=operations.get(id),phase=operation?.nodeApply?.pending?.phase,drivers=operation?.nodeApplyDrivers;
      if(operation?.retainedDraftChanged)throw Error(editedDraftAdvice);
      if(operation?.nodeApply?.result?.checkpoint_kind==='local_node_released')
        throw new Error('The original node operation was released; follow its next_step with a NEW operation_id');
      // Эти фазы сначала сверяют собственные квитанции; итоговую проверку делает runNodeApply.
      if(phase==='input_mapping'&&drivers?.recoverInputMapping||phase==='output_mapping'&&drivers?.recoverOutputMapping
        ||['workflow','target'].includes(phase))return;
      if(nodeResumeBlocked(operation))throw new Error(nodeResumeRefusal);
    },
    validate:(request,{fresh})=>{
      const {handler}=validateNodeApplyRequest(request,nodeApplyHandlers,{fresh:fresh&&!operations.has(request.operation_id)});
      return handler.output_wizard==='separate'?JSON.stringify({revision:handler.revision,output_wizard:'separate'}):handler.revision;
    },
    progress:id=>{
      const state=operations.get(id)?.nodeApply;
      const run=operations.get(id)?.launchedRun;
      const execution=state?.pending?.phase==='target'&&run?.label!==undefined?{status:'pending',execution_id:null,source_node:run.node,started_at:run.started_at}:state?.execution;
      return state?structuredClone({node:state.node,execution:execution.started_at
          ?{...execution,waited_ms:Math.max(0,Math.floor(now()-Date.parse(execution.started_at)))}:execution,
        accepted_phases:state.phases.map(p=>p.phase),pending_phase:state.pending?.phase??null,
        effect_possible:state.effect_possible,cleanup_complete:state.cleanup_complete,
        ...(connection.since()===null?{}:{connection:{status:'lost',message:connectionLostText(connection.since()),
          instruction:'The step waits for the connection by itself and goes on when it returns. Keep waiting with dock_node_wait; tell the user the message.'}})}):null;
    }});
  const sourceReads=createJavascriptSourceReadRegistry({
    validateRequest:request=>request?.kind==='context'?validateJavascriptContextReadRequest(request):validateJavascriptSourceReadRequest(request),
    openSession:async request=>{
    if(!redactor || typeof redactor.text!=='function' || typeof redactor.redact!=='function'
      || typeof targetOrigin!=='string' || typeof targetBuild!=='string')
      throw Error('JavaScript source read host dependencies unavailable');
    if(operations.has(request.operation_id)||auxiliary.has(request.operation_id)||nodeJobs.has(request.operation_id))
      throw Error('JavaScript source operation ID conflicts with another operation');
    if(request.kind==='context'&&targetBuild!=='7.4.2')throw Error('JavaScript context is not validated for observed Loginom build');
    const deadline=Date.now()+(request.budget_ms??(request.kind==='context'?600000:300000));
    const uiEpoch=Date.now();
    const operation={id:request.operation_id,action:{action_key:request.kind==='context'?'node.context':'node.source',revision:'1'},
      checkpoint:{document_id:request.document_id,workflow_ref:request.workflow_ref},deadline};
    const prepared={document_id:request.document_id,workflow_ref:request.workflow_ref,node:request.node};
    const executeSourceScript=async (code,options)=>{
      const wrapped='async page => {const base={action_key:"node.source.transport",action_revision:"1",operation_id:'
        +JSON.stringify(operation.id)+',phase:"transport",effect_possible:true,trace:[]};try{return {...base,status:"SUCCEEDED",error:null,output:{value:await ('
        +code+')(page)}};}catch(error){return {...base,status:"FAILED",cleanup_complete:false,output:{},error:{code:"NODE_SOURCE_TRANSPORT",message:String(error.message).slice(0,500)}};}}';
      const response=await execute(wrapped,{timeout:Math.max(1,deadline-Date.now()),...options});
      if(response.status!=='SUCCEEDED')throw Error(response.error?.message??'JavaScript source transport failed');
      return response.output.value;
    };
    const adapter=javascriptSourceAdapterFactory({page:{},prepared,node:request.node,
      uiEpoch,deadline,targetOrigin,execute:executeSourceScript,record:onRecord,
      receiptOptions:(id,key,signature)=>receiptOptions(operation,id,key,signature),
      channel:()=>createNodeProcedure({operation,execute:executeSourceScript,record:onRecord,
        targetOrigin,targetBuild,preparedNodeContext:prepared,
        wrapMutation:(code,reference)=>withBrowserReceipt('('+code+')(page)',{
          ...receiptOptions(operation,reference.id,reference.action_key,reference.signature),
          operation_id:reference.id})})});
    const contextChannel=(until,{signal}={})=>{
      if(until!==deadline)throw Error('JavaScript context original deadline changed');
      return createNodeProcedure({operation,execute:executeSourceScript,record:onRecord,
      targetOrigin,targetBuild,preparedNodeContext:prepared,maxSteps:4096,signal,
      wrapMutation:(code,reference)=>withBrowserReceipt('('+code+')(page)',{
        ...receiptOptions(operation,reference.id,reference.action_key,reference.signature),operation_id:reference.id})});
    };
    const graphRequest={document_id:request.document_id,workflow_ref:request.workflow_ref,
      target:{kind:'existing',type:'programming.javascript',ref:request.node},inputs:[]};
    // Source-only requests need the same initial native graph binding as context
    // reads. Observing never activates, executes or changes the requested node.
    if(request.kind==='source')await targetAdapter(operation).observe(graphRequest,deadline);
    const session=request.kind==='context'?createJavascriptContextReadSession({request,uiEpoch,deadline,adapter,redactor,record:onRecord,
      channel:contextChannel,observeGraph:()=>targetAdapter(operation).observe(graphRequest,deadline)}):
      createJavascriptSourceReadSession({request,uiEpoch,deadline,adapter,redactor,record:onRecord});
    auxiliary.set(request.operation_id,{signature:'node.'+request.kind+':'+fingerprint('node.'+request.kind,request)});
    return session;
  }});
  function nodeReadPlan(args) {
    if(args.execution==='execute'){
      // Reading an active output preserves its execution and cannot settle an earlier unknown launch.
      let sourceId=args.source_operation_id;
      while(sourceId){
        const operation=operations.get(sourceId), recovery=recoveryReceipts.get(sourceId);
        if(operation&&recovery)throw Error('Cannot execute from an ambiguous source operation ID');
        if(recovery?.execution?.status==='unknown')throw Error('Cannot execute after recovery with unknown execution');
        const request=operation?.parameters??recovery?.request;
        if(request?.mode!==NODE_READ_MODE||request.parameters.execution_policy!=='existing')break;
        sourceId=request.parameters.source_operation_id;
      }
    }
    const {request:read,defaults}=planNodeRead(args,operations.get(args.source_operation_id)??recoveryReceipts.get(args.source_operation_id),{saves:[...operations.values()]});
    // Completed node receipts retain their original navigation. Follow our
    // verified Save chain, including a native-identity-verified reopen.
    for(const save of operations.values()){
      const outcome=save.outcome;
      const rebound=outcome?.trace?.find(e=>e.event==='save_continuations_observed'&&e.reopened===true&&e.native_identity_verified===true);
      const normalized=rebound&&outcome.output?.reopened===true;
      if(!['package.save_checkpoint','package.save_as'].includes(save.action.action_key)||outcome?.action_key!==save.action.action_key
        ||outcome.status!=='SUCCEEDED'||outcome.cleanup_complete!==true||save.cleanupConfirmed!==true
        ||!normalized&&(outcome.output?.save_completed!==true||outcome.output.workflow_preserved!==true||outcome.output.reopened!==false))continue;
      for(const continuation of outcome.output.workflow_continuations??rebound?.continuations??[]){
        const previous=continuation.previous_workflow_ref,next=continuation.workflow_ref,current=read.workflow_ref;
        if(continuation.document_id!==read.document_id||!previous||!next
          ||previous.workflow_id!==current.workflow_id||next.workflow_id!==current.workflow_id
          ||!['tab_tid','prefix'].every(key=>previous[key]===current[key]&&(normalized||next[key]===current[key]))
          ||previous.navigation_path?.length!==current.navigation_path.length
          ||!previous.navigation_path.every((part,i)=>part.tid===current.navigation_path[i].tid&&part.label===current.navigation_path[i].label))continue;
        read.workflow_ref=structuredClone(next);
      }
    }
    return {read,defaults};
  }
  const runtime=Object.freeze({
    serverDownload(request,name,{signal,sourceOperation,deadlineAt,consume,downloadOperation=false,onWorkflowReturn,exportDestination=false,soapSource=false}={}) {
      if(!serverDownloads&&!exportDestination)throw Error('Server download cache is unavailable');
      if(name==='dock_storage_source'||name==='dock_storage_list'||exportDestination)return (async()=>{
        if(storageNavigating||serverDownloads?.unsettled&&!downloadOperation||running||pending
          ||nodeJobs.unsettled&&!(sourceOperation&&nodeJobs.active?.operation_id===sourceOperation)||sourceReads.unsettled||delivery.unsettled)
          throw Error('Resolve the pending Dock operation before locating a server source');
        checkId(request.operation_id);
        // A folder listing reads the same native Files rows; it never uploads,
        // imports, creates or deletes anything on the server.
        const listing=name==='dock_storage_list',storage=getStorageBinding(),directories=storage?.directories;
        // LAB-1468 stage 0: folder and `<folder>/*.csv` paths were refused only
        // after navigation. Name the listing tool before any browser action.
        if(!listing&&typeof request.path==='string'&&(request.path.endsWith('/')||/[*?]/.test(request.path)||!/\.[^./]{1,8}$/.test(request.path)))
          throw Error('dock_storage_source needs one exact file path, not a folder or mask; to see a server folder\'s files call dock_storage_list with the folder path and pattern');
        const path=exportDestination?requireExportDestination(request.path,directories)
          :listing?requireStorageDestination(typeof request.path==='string'&&request.path.length>1?request.path.replace(/\/$/,''):request.path,directories,'inputs',{directory:true})
          :requireStorageDestination(request.path,directories,'inputs');
        if(!listing&&!downloadOperation&&!/\.(csv|tsv|txt|xlsx|lgd)$/i.test(path)
          &&!(sourceOperation&&soapSource&&/\.(wsdl|xslt?)$/i.test(path)))throw Error('Server source must be CSV/TSV/TXT/XLSX/LGD');
        if(listing)storageListPattern(request.pattern);
        const id=request.operation_id,signature=exportDestination?'storage.export_destination:'+path
          :listing?'storage.list:'+JSON.stringify([path,request.pattern??null]):'storage.source:'+path;
        if(operations.has(id)||nodeJobs.has(id)||sourceReads.has(id))throw Error('Storage source operation ID conflicts');
        if(auxiliary.has(id)){
          const previous=auxiliary.get(id);
          if(previous.signature!==signature||!previous.outcome)throw Error('Original storage navigation requires inspection; do not repeat');
          if(previous.workflowReturn)onWorkflowReturn?.(previous.workflowReturn);
          return structuredClone(previous.outcome);
        }
        const entry={signature};auxiliary.set(id,entry);storageNavigating=true;
        const started=now();
        let deadline=Math.min(started+90000,deadlineAt??Infinity),step=0;
        const guard=()=>{signal?.throwIfAborted();if(now()>=deadline)throw Error('Server storage navigation deadline elapsed');};
        const readPages=async options=>{
          const original=options.rootRef?observations.get(options.observationId):null;
          const scrollOnly=original?.ui.elements.some(e=>e.ref===options.rootRef
            &&e.tid===original.workflow_ref.prefix+';FileStorageForm;pnlFileStorage;tbl');
          const hasScrollAnchor=output=>scrollOnly&&output.file_storage?.status==='observed'
            &&output.ui.elements.some(e=>e.tid?.startsWith(output.workflow_ref.prefix+';FileStorageForm;colName_')
              &&e.scroll&&e.allowed_actions.includes('scroll')&&e.interaction?.state==='point_observed');
          // One browser read per navigation observation (LAB-1843): a whole internal
          // page with row geometry instead of ~5 rows per fresh paged read.
          guard();const result=await runtime.observe({...options,whole:true,signal,deadlineAt:deadline});
          if(result.status!=='SUCCEEDED')throw Object.assign(Error(result.error?.message??'Server storage observation failed'),{code:result.error?.code});
          const output=structuredClone(result.output);let cursor=output.page?.next_cursor;
          for(let page=0;cursor;page++){
            // The table probe needs a delivered scroll owner, not every row.
            // Targeted row reads still consume all pages for their witness.
            if(!options.allPages&&hasScrollAnchor(output))break;
            if(page>=32)throw Error('Server storage observation page limit');
            const next=await runtime.observe({cursor,signal,deadlineAt:deadline});
            if(next.status!=='SUCCEEDED'||next.output.observation_id!==output.observation_id)throw Error('Server storage observation changed');
            output.ui.elements.push(...next.output.ui.elements);cursor=next.output.page?.next_cursor;
          }
          return output;
        };
        const read=async options=>{
          const original=options.rootRef?observations.get(options.observationId):null;
          const root=original?.ui.elements.find(e=>e.ref===options.rootRef);
          for(let attempt=0;;attempt++){
            guard();
            if(attempt&&root){
              const fresh=await read({scope:'roots',...(options.storageName?{storageName:options.storageName}:{})});
              const matches=fresh.ui.elements.filter(e=>e.tid===root.tid);
              if(fresh.dom_epoch.document!==original.dom_epoch.document
                ||JSON.stringify(fresh.workflow_ref)!==JSON.stringify(original.workflow_ref)||matches.length!==1)
                throw Object.assign(Error('Server storage observation root changed'),{code:'UI_ROOT_STALE'});
              options={...options,rootRef:matches[0].ref,observationId:fresh.observation_id};
            }
            try{return await readPages(options);}catch(error){
              if(!String(error.message).startsWith('Workspace changed between observation pages;'))throw error;
              guard();await new Promise(resolve=>setTimeout(resolve,100));
            }
          }
        };
        const roots=()=>read({scope:'roots'});
        const one=(entries,control='storage_control')=>{if(entries.length!==1)throw Object.assign(Error('Server storage control is missing or ambiguous'),
          {code:'STORAGE_CONTROL_UNAVAILABLE',storageControl:control});return entries[0];};
        const detail=(s,e)=>read({rootRef:e.ref,observationId:s.observation_id});
        const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
        const owner=state=>[state.origin,state.loginom_build,state.dom_epoch?.document,state.workflow_ref];
        const binding=state=>[...owner(state),state.active_tab_ref,state.package_identity,state.file_storage?.directory??null];
        const quiet=state=>state?.authenticated===true&&!state.ui?.masks?.length&&!state.ui?.dialogs?.length;
        const strip='MF;cntMain;cntWorkspace;Workspace;t.br';
        const filesButtonTid='MF;cntMain;tlbMainToolbar;btnFilestorage';
        const tabStrip=state=>detail(state,one(state.ui.elements.filter(e=>e.tid===strip)));
        const tabMatches=(tab,state)=>tab.tid===state.workflow_ref.tab_tid&&tab.ref===state.active_tab_ref;
        const sameTab=(a,b)=>a.active_tab_ref&&a.active_tab_ref===b.active_tab_ref&&same(owner(a),owner(b));
        let workflowBeforeFiles,verifiedFilesOwner,filesCheckpoint,navigationUncertain=false;
        let tabsBeforeFiles=[];
        const noGesture=result=>result.status==='NOT_APPLIED'&&result.phase==='preconditions'&&result.effect_possible===false
          &&result.cleanup_complete===true&&Array.isArray(result.trace)
          &&!result.trace.some(t=>['ui_preconditions_verified','ui_gesture_applied','ui_scroll_applied'].includes(t.event));
        const perform=async(s,e,verb,extra,whole=false)=>{
          guard();const operationId=id+':nav'+(++step);
          navigationUncertain=true;
          const result=await runtime.uiAct({verb,ref:e.ref,...extra},{observationId:s.observation_id,operationId,signal,deadlineAt:deadline,whole});
          const matched=result.operation_id===operationId&&result.action_key==='ui.act';
          const succeeded=matched&&result.status==='SUCCEEDED'&&result.cleanup_complete===true;
          const refused=matched&&noGesture(result);
          navigationUncertain=!succeeded&&!refused;
          return {result,succeeded,refused,retry:refused&&result.error?.code==='UI_EPOCH_CHANGED',
            unconfirmed:()=>Error('Server storage navigation requires inspection: '+operationId)};
        };
        const act=async(s,e,verb='click',extra={},exactRef=null)=>{
          if(verb==='scroll'){
            // Reissue within the original grid. Virtual rows can detach after
            // the gesture, so a row cannot own its post-scroll observation.
            const context=binding(s),filesOwner=owner(s),root=s.observation_root,tableTid=s.workflow_ref.prefix+';FileStorageForm;pnlFileStorage;tbl';
            const target=observations.get(s.observation_id)?.ui.elements.find(item=>item.ref===e.ref);
            const match=page=>{
              const state=observations.get(page?.observation_id);
              if(!target||!quiet(state)||state.file_storage?.status!=='observed'||!same(binding(state),context)
                ||!same(state.observation_root,root))return null;
              const matches=state.ui.elements.filter(item=>item.tid===target.tid);
              const item=matches[0];
              return matches.length===1&&item.ref===target.ref&&same(item.identity,target.identity)&&same(item.signature,target.signature)
                &&same(item.scroll,target.scroll)&&item.storage_entry?.row_ref===target.storage_entry?.row_ref
                &&item.interaction?.state==='point_observed'&&item.allowed_actions.includes('scroll')
                ?page.ui.elements.find(e=>e.ref===item.ref):null;
            };
            for(let attempt=0;attempt<3;attempt++){
              const {result,succeeded,retry,unconfirmed}=await perform(s,e,verb,extra,true);
              if(succeeded)return result.output;
              if(!retry||attempt===2||root?.identity?.anchor_tid!==tableTid||!match(result.output))throw unconfirmed();
              let previous=null,settled=false;
              s=await ready(async()=>{
                const discovered=await roots();
                if(!same(owner(discovered),filesOwner))throw unconfirmed();
                const tables=discovered.ui.elements.filter(item=>item.tid===tableTid);
                if(tables.length!==1||tables[0].ref!==root.ref)throw unconfirmed();
                const fresh=await detail(discovered,tables[0]),item=match(fresh);
                if(!item)throw unconfirmed();
                const stamp=[fresh.dom_epoch,item.bounding_box,item.interaction];
                settled=same(stamp,previous);previous=stamp;
                return fresh;
              },()=>settled);
              e=match(s);
            }
          }
          const original=binding(s),rootIdentity=s.observation_root?.identity??e.identity??{anchor_tid:e.tid,path:[]};let settled=null;
          const workflowContext=e.tid===filesButtonTid&&s.navigation_context?.kind==='workflow'&&s.navigation_context.status==='observed'
            ?s.navigation_context:null;
          const matchesBinding=fresh=>same(binding(fresh),original)&&(!workflowContext||same(fresh.navigation_context,workflowContext));
          const matchesTarget=item=>item.tid===e.tid&&(!exactRef||item.ref===exactRef)&&same(item.identity,e.identity)&&same(item.signature,e.signature);
          for(let attempt=0;attempt<3;attempt++){
            let previous=null;
            s=await ready(async()=>{
              const fresh=await read({rootRef:e.ref,observationId:s.observation_id});
              const matches=fresh.ui.elements.filter(matchesTarget);
              if(!matchesBinding(fresh)||matches.length!==1)throw Error('Server storage navigation target changed');
              const item=matches[0],stamp=[fresh.dom_epoch,item.bounding_box,item.interaction];
              const interaction=item.interaction?.state;
              const canSettle=interaction==='point_observed'||exactRef&&['outside_viewport','point_not_observed'].includes(interaction);
              settled=canSettle&&same(stamp,previous);previous=stamp;
              return fresh;
            },()=>settled===true);
            e=one(s.ui.elements.filter(item=>item.tid===e.tid));
            if(exactRef&&e.interaction?.state!=='point_observed')return null;
            const {succeeded,refused,retry,unconfirmed}=await perform(s,e,verb,extra);
            if(succeeded)return s;
            if(attempt===2||!retry){
              if(exactRef&&refused)return null;
              throw unconfirmed();
            }
            // uiAct consumes the issued observation even for a no-effect
            // refusal. Reissue the same owner/target before the next read.
            const discovered=await read({scope:'roots',...(e.storage_entry?{storageName:e.label}:{})});
            if(!same(binding(discovered).slice(0,4),original.slice(0,4)))throw Error('Server storage owner changed');
            const root=one(discovered.ui.elements.filter(item=>same(item.identity??{anchor_tid:item.tid,path:[]},rootIdentity)));
            const fresh=await detail(discovered,root);
            const matches=fresh.ui.elements.filter(matchesTarget);
            if(!matchesBinding(fresh)||matches.length!==1)throw Error('Server storage navigation target changed');
            s=fresh;e=matches[0];
          }
        };
        const ready=async(probe,predicate)=>{
          const end=Math.min(deadline,now()+15000);
          for(let attempt=0;attempt<100&&now()<end;attempt++){
            const state=await probe();if(state&&predicate(state)&&!(state.ui.masks??[]).length&&!(state.ui.dialogs??[]).length)return state;
            await new Promise(resolve=>setTimeout(resolve,100));
          }
          throw Error('Server storage UI is not ready');
        };
        const directory=(expected,previous)=>ready(async()=>{
          const s=await roots();
          // The confirmed Files click can precede its tab/region mounting.
          // Reading the previous graph's NavigationPanel races its detach.
          if(!s.ui.elements.some(e=>e.tid?.includes(';FileStorageForm;')))return null;
          const bars=s.ui.elements.filter(e=>e.tid===s.workflow_ref.prefix+';NavigationBar;NavigationPanel');
          if(bars.length!==1)return null;
          let fresh;
          try{fresh=await detail(s,bars[0]);}catch(error){if(error.code==='UI_ROOT_STALE')return null;throw error;}
          // Loginom can replace the newly mounted Files tab with the previous
          // one after a confirmed click. Its route belongs to a different tab;
          // stop waiting for that route and plan from the restored breadcrumbs.
          if(previous&&fresh.file_storage?.status==='observed'
            &&fresh.dom_epoch.document===previous.dom_epoch.document
            &&!same(fresh.workflow_ref,previous.workflow_ref)){
            if(workflowBeforeFiles){
              let tabs;
              try{tabs=await tabStrip(s);}catch(error){if(error.code==='UI_ROOT_STALE')return null;throw error;}
              if(!quiet(tabs)||!same(binding(tabs),binding(fresh))||!sameTab(previous,verifiedFilesOwner)
                ||!same(owner(fresh).slice(0,3),owner(workflowBeforeFiles).slice(0,3))
                ||tabsBeforeFiles.filter(tab=>tabMatches(tab,fresh)).length!==1
                ||tabs.ui.elements.filter(tab=>tabMatches(tab,fresh)).length!==1
                ||tabsBeforeFiles.some(tab=>(tab.tid===previous.workflow_ref.tab_tid||tab.ref===previous.active_tab_ref)
                  &&!tabMatches(tab,previous)))
                throw Error('Original Files owner could not be verified');
              verifiedFilesOwner=fresh;
            }
            throw Object.assign(Error('Files tab restored'),{storageRestored:fresh});
          }
          return fresh;
        },s=>s.file_storage?.status==='observed'&&(expected===undefined||s.file_storage.directory===expected));
        const restoreWorkflow=async()=>{
          if(!filesCheckpoint||!verifiedFilesOwner||!sameTab(filesCheckpoint,verifiedFilesOwner)
            ||!same(owner(filesCheckpoint).slice(0,3),owner(workflowBeforeFiles).slice(0,3)))
            throw Error('Original Files owner could not be verified');
          // Reserve bounded cleanup after lookup expiry and leave five seconds
          // to deliver a public receipt before the 105 s IPC timeout.
          deadline=Math.min(now()+15000,deadlineAt??Infinity,consume?Infinity:started+100000);
          const tabs=await tabStrip(await roots());
          if(!quiet(tabs)||!same(binding(tabs),binding(filesCheckpoint)))throw Error('Files owner changed before return');
          const tab=one(tabs.ui.elements.filter(e=>e.tid===workflowBeforeFiles.workflow_ref.tab_tid&&e.ref===workflowBeforeFiles.active_tab_ref));
          if(!await act(tabs,tab,'click',{},tab.ref))return 'refused';
          navigationUncertain=true;
          await ready(async()=>{
            const r=await roots();
            if(!same(owner(r),owner(workflowBeforeFiles)))return null;
            return detail(r,one(r.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar')));
          },s=>quiet(s)&&same(binding(s),binding(workflowBeforeFiles))&&same(s.navigation_context,workflowBeforeFiles.navigation_context));
          navigationUncertain=false;
          return 'restored';
        };
        let sourceObservation;
        const locate=async()=>{
          const initial=await roots();
          if(!initial.ui.elements.some(e=>e.tid?.includes(';FileStorageForm;'))){
            const toolbar=await detail(initial,one(initial.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar'),'main_toolbar'));
            if(toolbar.navigation_context?.kind==='workflow'&&toolbar.navigation_context.status==='observed'
              &&toolbar.active_tab_ref&&toolbar.package_identity){
              let tabs;
              try{tabs=await tabStrip(initial);}catch(error){
                if(error.code!=='UI_ROOT_STALE')throw error;
                const fresh=await roots();
                if(!same(owner(fresh),owner(toolbar)))throw Error('Original workflow owner could not be verified');
                tabs=await tabStrip(fresh);
              }
              if(!quiet(tabs)||!same(binding(tabs),binding(toolbar))||!same(tabs.navigation_context,toolbar.navigation_context)
                ||tabs.ui.elements.filter(tab=>tabMatches(tab,toolbar)).length!==1)
                throw Error('Original workflow owner could not be verified');
              tabsBeforeFiles=tabs.ui.elements.filter(tab=>tab.tid?.startsWith(strip+';tb'));
            }
            const before=await act(toolbar,one(toolbar.ui.elements.filter(e=>e.tid===filesButtonTid),'files_button'));
            if(before.navigation_context?.kind==='workflow'&&before.navigation_context.status==='observed'
              &&before.active_tab_ref&&before.package_identity){
              workflowBeforeFiles=before;
            }
          }
          let current=await directory();const destination=listing?path:path.slice(0,path.lastIndexOf('/'));
          verifiedFilesOwner=filesCheckpoint=current;
          const row=async name=>{
            const parent=current;let last;
            return findNativeStorageRow({name,guard,roots:async()=>{last=await roots();return last;},
              read:async options=>{
                const state=options.root_ref?await read({rootRef:options.root_ref,observationId:last.observation_id}):await read({scope:'roots',storageName:options.storage_name});
                if(state.dom_epoch.document!==parent.dom_epoch.document||JSON.stringify(state.workflow_ref)!==JSON.stringify(parent.workflow_ref))throw Error('Server storage owner changed');
                last=state;return state;
              },ready:(probe,predicate)=>ready(probe,predicate),act});
          };
          while(current.file_storage.directory!==destination){
            try{
              if(!destination.startsWith(current.file_storage.directory.replace(/\/$/,'')+'/')){
                await act(current,one(current.ui.elements.filter(e=>e.tid===current.workflow_ref.prefix+';cnrNaviMode;b.s_Сервер>Файлы'),'files_root'));
                current=filesCheckpoint=await directory('/',current);continue;
              }
              const part=destination.slice(current.file_storage.directory==='/'?1:current.file_storage.directory.length+1).split('/')[0];
              const state=await row(part),folder=one(state.ui.elements.filter(e=>e.label===part&&e.storage_entry?.kind==='folder'&&e.allowed_actions.includes('double_click')),'folder');
              await act(state,folder,'double_click');current=filesCheckpoint=await directory((current.file_storage.directory==='/'?'':current.file_storage.directory)+'/'+part,current);
            }catch(error){
              if(!error.storageRestored)throw error;
              current=filesCheckpoint=error.storageRestored;
            }
          }
          if(current.file_storage.directory!==destination)throw Error('Server storage directory differs');
          if(exportDestination){
            const task={binding:storage,workflow:current.workflow_ref,directory:destination,destination:path};
            guard();
            const response=await execute(`async page=>({status:'SUCCEEDED',action_key:'storage.export_destination',action_revision:'1',
              operation_id:${JSON.stringify(id)},phase:'inspect',effect_possible:false,cleanup_complete:true,trace:[],error:null,
              output:await (${readStorageDestination.toString()})(page,${JSON.stringify(task)})})`,{timeout:Math.max(1,deadline-now())});
            guard();
            if(response.status!=='SUCCEEDED'||response.operation_id!==id||response.action_key!=='storage.export_destination'
              ||response.cleanup_complete!==true||response.effect_possible!==false)
              throw Error('Exact Excel destination could not be verified in Files');
            return response.output;
          }
          if(listing)return listStorageDirectory({destination,pattern:request.pattern,guard,ready,roots,read,act});
          const state=await row(path.slice(path.lastIndexOf('/')+1));
          const file=one(state.ui.elements.filter(e=>e.storage_entry?.path===path&&e.storage_entry?.server_source_ref),'source_file');
          sourceObservation=structuredClone(state);
          return {source:file.storage_entry};
        };
        try{
          let output,consumed,error;
          try{
            output=await locate();
            if(consume){
              if(!same(binding(sourceObservation),binding(filesCheckpoint)))throw Error('Server storage owner changed before reading the file');
              consumed=await consume(sourceObservation);
            }
          }catch(cause){error=cause;}
          if(workflowBeforeFiles&&!navigationUncertain&&!error?.cleanupUnconfirmed){
            try{
              entry.workflowReturn=await restoreWorkflow();
            }catch(cause){
              await onRecord({phase:'storage_workflow_restore_failed',operation_id:id,error:{message:String(cause.message).slice(0,500)}});
              error??=Object.assign(cause,{storageReturn:true});
            }
            if(entry.workflowReturn){
              await onRecord({phase:'storage_workflow_'+(entry.workflowReturn==='restored'?'restored':'restore_refused'),
                operation_id:id,workflow_ref:workflowBeforeFiles.workflow_ref});
              if(entry.workflowReturn==='restored'||!error)onWorkflowReturn?.(entry.workflowReturn);
              else delete entry.workflowReturn;
            }
          }
          const action_key=exportDestination?'storage.export_destination':listing?'storage.list':'storage.source';
          if(exportDestination&&entry.workflowReturn==='refused')
            error??=Error('Return to the original workflow was refused during Excel destination check');
          if(!error){
            if(entry.workflowReturn&&!consume&&!exportDestination)
              for(const source of listing?output.entries:[output.source])
                if(source.server_source_ref)serverSources.markReopen(source.server_source_ref);
            entry.outcome={result_version:'user-v1',operation_id:id,status:'SUCCEEDED',action_key,cleanup_complete:true,effect_possible:step>0,output};
            if(sourceObservation){entry.sourceObservation=sourceObservation;entry.sourceSequence=operations.size;}
            await onRecord({phase:exportDestination?'storage_export_destination_observed':listing?'storage_directory_listed':'storage_source_located',operation_id:id,outcome:entry.outcome});
            return consume?consumed:structuredClone(entry.outcome);
          }
          await onRecord({phase:listing?'storage_list_failed':'storage_source_failed',operation_id:id,error:{code:'STORAGE_SOURCE_REFUSED',message:String(error.message).slice(0,500)}});
          if(consume||exportDestination){
            if(navigationUncertain){
              const navigationId=id+':nav'+step;
              if(!downloadOperation&&!exportDestination)error.storageNavigationOperationId=navigationId;
              else{
                const navigation=operations.get(navigationId);
                // Keep the exact UI receipt even if the click completed but
                // its resulting workflow could not be verified.
                if(navigation&&(!pending||pending===navigation)){
                  navigation.storageDownloadNavigation=true;
                  pending=navigation;
                  error.storageNavigationOperationId=navigationId;
                }
              }
            }
            // Excel's native wizard remains the destination authority when
            // the optional Files lookup fails with settled navigation.
            if(consume||navigationUncertain||error.cleanupUnconfirmed||pending||running)throw error;
          }
          // Keep a bounded diagnostic in the tool result. Throwing through the
          // IPC boundary can collapse an observation refusal to CALL_UNCERTAIN.
          const reason=error.code==='UI_ROOT_STALE'?'observation_root_changed'
            :String(error.message).startsWith('Workspace changed between observation pages;')?'observation_changed'
            :String(error.message).includes('deadline')?'navigation_deadline'
            :String(error.message).startsWith('Server storage navigation requires inspection:')?'navigation_unconfirmed'
            :'storage_observation_refused';
          const unsettled=!!pending||running||navigationUncertain;
          const result={result_version:'user-v1',operation_id:id,status:unsettled?'AMBIGUOUS':'FAILED',
            action_key,cleanup_complete:!unsettled,effect_possible:step>0,
            output:{},error:{code:'STORAGE_SOURCE_REFUSED',message:error.storageReturn?'Return to the original workflow was not confirmed':'Server storage navigation did not complete',details:{reason,
              ...(/^[A-Z_]{1,80}$/.test(error.code??'')?{code:error.code}:{}),
              ...(['main_toolbar','files_button','files_root','folder','source_file','storage_control'].includes(error.storageControl)?{control:error.storageControl}:{})}}};
          entry.outcome=structuredClone(result);return result;
        }finally{storageNavigating=false;}
      })();
      if(name==='dock_storage_download_start'){
        if(!serverSourceCache){
          checkId(request.operation_id);
          return {result_version:'user-v1',operation_id:request.operation_id,status:'FAILED',action_key:'storage.download',
            phase:'admission',effect_possible:false,cleanup_complete:true,output:{},
            error:{code:'SERVER_CACHE_DISABLED',message:'Автоматическое скачивание серверного источника в cache отключено: для серверного файла точная сверка N недоступна. Доступны ограниченный preview и выбор существующего серверного источника без upload. Цикл sample→full не начат.'}};
        }
        if(storageNavigating||running||pending||nodeJobs.unsettled||sourceReads.unsettled||delivery.unsettled)
          throw Error('Resolve the pending Dock operation before downloading');
        if(operations.has(request.operation_id)||auxiliary.has(request.operation_id)&&auxiliary.get(request.operation_id).signature!=='storage.download:'+request.server_source_ref
          ||nodeJobs.has(request.operation_id)||sourceReads.has(request.operation_id))
          throw Error('Server download ID conflicts with another operation');
        const result=serverDownloads.start(request,{onWorkflowReturn});
        auxiliary.set(request.operation_id,{signature:'storage.download:'+request.server_source_ref});
        return result;
      }
      if(name==='dock_storage_download_status')return serverDownloads.status(request.operation_id,{onWorkflowReturn});
      if(name==='dock_storage_download_wait')return serverDownloads.wait(request.operation_id,{timeoutMs:request.timeout_ms??1000,signal,onWorkflowReturn});
      if(name==='dock_storage_download_cancel')return serverDownloads.cancel(request.operation_id,{onWorkflowReturn});
      if(name==='dock_storage_download_cleanup')return serverDownloads.cleanup(request.operation_id);
      throw Error('Unknown server download tool');
    },
    cleanupServerCache:()=>serverDownloads?.cleanup(),
    notePackageChange:()=>{packageEpoch++;explicitPositions=false;backwardLinks=false;agentCopyOpen=false;},
    noteAgentCopy:open=>{agentCopyOpen=open===true;},
    startNodeApply:(request,options)=>{
      if(sourceReads.busy||sourceReads.unsettled)throw Error('JavaScript source read retains the Dock browser');
      if(sourceReads.has(request.operation_id))throw Error('Operation ID belongs to a JavaScript read');
      return nodeJobs.start(request,options);
    },
    nodeReadPlan,
    // Wrong arguments answer in their own words before anything is read from the browser.
    nodeApplyPlan:request=>{validateNodeApplyRequest(request,nodeApplyHandlers,{fresh:true});return request;},
    startNodeRead:async (args,options)=>{
      if(!['source','context'].includes(args.kind)){
        if(sourceReads.busy||sourceReads.unsettled)throw Error('JavaScript source read retains the Dock browser');
        if(sourceReads.has(args.operation_id))throw Error('Operation ID belongs to a JavaScript read');
        const {read,defaults}=nodeReadPlan(args);
        if(options?.verifyExports){
          await options.verifyExports(read,options.signal);
          options.signal?.throwIfAborted();
        }
        return nodeJobs.start(read,{readDefaults:defaults});
      }
      if(!sourceReads.has(args.operation_id)
        &&(operations.has(args.operation_id)||auxiliary.has(args.operation_id)||nodeJobs.has(args.operation_id)))
        throw Error('JavaScript source operation ID conflicts with another operation');
      if(sourceReads.busy)return sourceReads.read(args,options);
      if(running||pending||nodeJobs.unsettled||delivery.unsettled||sourceReads.unsettled)
        throw Error('Resolve the pending Dock operation before JavaScript source reading');
      running=true;
      try{return await sourceReads.read(args,options);}
      finally{running=false;}
    },
    nodeApplyStatus:id=>sourceReads.has(id)?sourceReads.status(id):nodeJobs.status(id),
    nodeOutputInput(operationId,port) {
      const operation=operations.get(operationId);
      const witness=operation?.nodeOutputWitnesses?.get(port.port_guid);
      if(!witness?.input||witness.request.execution.execution_id!==port.execution_id)return;
      if(!operation.nodeInputLink)return;
      for(const source of operations.values()){
        const receipt=linkedInputReceipt(witness.input,source,witness.binding.node,operation.nodeInputLink);
        if(receipt)return receipt;
      }
    },
    async readNodeOutput(receipt,signal) {
      if(!nodeOutputRedactor||nodeOutputCleanupUnconfirmed||signal?.aborted||running||pending||nodeJobs.unsettled||sourceReads.unsettled||delivery.unsettled)return null;
      const operation=operations.get(receipt.operationId),outcome=operation?.outcome,node=outcome?.output;
      if(outcome?.status!=='SUCCEEDED'||outcome.cleanup_complete!==true||node?.execution?.status!=='completed'
        ||node.execution.execution_id!==receipt.executionId)return null;
      const port=node.output?.ports?.find(port=>port.port_guid===receipt.portGuid&&confirmedTablePort(port,receipt.executionId));
      const witness=port&&operation.nodeOutputWitnesses?.get(port.port_guid);
      if(!witness||witness.request.execution.execution_id!==receipt.executionId)return null;
      const {captureInput,rowOffset,...original}=witness.request;
      const request={...original,sampleRows:100,expectedPortGuid:port.port_guid};
      const options={origin:targetOrigin,build:targetBuild,deadline:now()+nodeOutputReadBudget,cancelId:++nextNodeOutputRead};
      const cancel=async()=>cancelNodePortOutput(nodeOutputPages(),witness.binding.document_id,options.cancelId);
      const abort=()=>{void cancel().catch(()=>undefined);};
      const envelope={status:'SUCCEEDED',action_key:'node.output.read',action_revision:'1',operation_id:operation.id,
        phase:'read',effect_possible:false,cleanup_complete:true,trace:[],error:null};
      const onStorageIdentityRefusal={...envelope,status:'NOT_APPLIED',phase:'storage_identity',
        output:{value:{verified:false,cleanup_complete:true,reason:'storage_identity'}}};
      const dispatch=async(code,{timeout=Infinity}={})=>{
        const remaining=options.deadline-now();
        const response=await execute('async page=>({...'+JSON.stringify(envelope)+',output:{value:await ('+code+')(page)}})',{
          timeout:Math.min(timeout,remaining+nodeOutputCleanupAllowance),storageSession:'node-output-read',onStorageIdentityRefusal});
        if(response?.action_key!==envelope.action_key||response.operation_id!==operation.id)return;
        if(response.status==='NOT_APPLIED'&&response.phase===onStorageIdentityRefusal.phase
          &&response.effect_possible===false&&response.cleanup_complete===true)return onStorageIdentityRefusal.output.value;
        if(response.status==='SUCCEEDED'&&response.phase===envelope.phase)return response.output?.value;
      };
      const read=async(code,settings)=>{
        if(signal?.aborted||now()>=options.deadline)return;
        const result=await dispatch(code,settings).catch(()=>undefined);
        if(result?.cleanup_complete!==true){
          nodeOutputCleanupUnconfirmed={documentId:witness.binding.document_id,cancelId:options.cancelId,origin:options.origin};
          return;
        }
        return result;
      };
      running=true;
      signal?.addEventListener('abort',abort,{once:true});
      try{
        const result=operation.parameters.target.type==='research.quality'&&request.port===4?
          await readQualityPortOutput(dispatch,witness.binding,request,options,read):
          await read(makeNodePortOutputCode(witness.binding,request,options));
        return signal?.aborted?null:sampleFromReceipt(port,result,nodeOutputRedactor);
      }finally{signal?.removeEventListener('abort',abort);running=false;}
    },
    nodeApplyWorkflow:id=>nodeJobs.workflow(id),
    savedGraphBefore: id => operations.get(id)?.saveGraph,
    savedVersion: id => operations.get(id)?.saveVersion,
    savedVersionRelease: id => operations.get(id)?.saveVersionRelease,
    saveNodeLabels(documentId, workflowId) {
      const intendedLabels=new Map();
      for(const operation of operations.values()) {
        const {result,request}=operation.nodeApply??{};
        const node=result?.node;
        if(result?.status!=='SUCCEEDED'||result.cleanup_complete!==true||request?.finish==='close'
          ||node?.document_id!==documentId||node.workflow_id!==workflowId)continue;
        const id=node.node_id.toLowerCase();
        if(typeof request?.target?.label==='string')intendedLabels.set(id,request.target.label);
      }
      return intendedLabels;
    },
    waitNodeApply:(id,options)=>sourceReads.has(id)?sourceReads.wait(id,options):nodeJobs.wait(id,options),
    cancelNodeApply:id=>sourceReads.has(id)?sourceReads.cancel(id):nodeJobs.cancel(id),
    stopNodeApply:(id,{signal}={})=>{
      const operation=operations.get(id);
      if(retainedRun(operation))return stopRetainedRun(operation,signal);
      // An old outcome would read as an answer to the stop, while the calculation may go on.
      if(operation&&pending===operation&&!nodeJobs.busy&&operation.nodeApply?.execution?.status==='pending')
        throw Error('This step has no launch that can be stopped here'+notStopped+'inspect this operation with dock_operation_inspect and follow its next step.');
      try{return nodeJobs.stop(id);}
      catch(error){
        if(operation?.launchedRun)throw Error('This step has to run a node before it can set its own, and it waits for that calculation without a way to stop it. '
          +'Cancel the step with dock_node_cancel, wait until it settles, then repeat dock_node_stop: it ends the calculation and releases the step.');
        throw error;
      }
    },
    tools: [...executorTools,...(allowCandidate&&serverDownloads?serverDownloadTools.map(tool=>!serverSourceCache&&tool.name==='dock_storage_download_start'
      ?{...tool,description:'Server source cache is disabled in this release. No download or sample→full cycle starts. For a server file exact N verification is unavailable; use bounded preview and the existing storage source without upload. Native exports.text file_artifacts are downloaded by their ordinary export path.'}:tool):[]),...(allowCandidate && artifactStore ? [artifactUploadTool,artifactVerifyTool,...deliveryApiTools] : []),
      ...(allowCandidate&&nodeApplyHandlers.has('imports.text')&&nodeApplyDriverFactory?nodeApiTools:[])],
    assertPreparationAllowed() {
      if (running || pending || sourceReads.unsettled) throw new Error('Dock preparation cannot run while an action is running or its effect remains uncertain');
    },
    describe(actionKey) {
      if (actionKey && typeof actionKey === 'object') {
        const query = actionKey;
        if (Object.keys(query).some(k => !['action_key', 'action_keys', 'node_types'].includes(k))
          || query.action_key !== undefined && (query.action_keys !== undefined || query.node_types !== undefined)) throw new Error('Choose a single action or a batch description');
        if (query.action_key !== undefined) return this.describe(query.action_key);
        if (query.action_keys === undefined && query.node_types === undefined) return this.describe();
        if (query.action_keys !== undefined && (!Array.isArray(query.action_keys) || !query.action_keys.length
          || query.action_keys.length > 16 || new Set(query.action_keys).size !== query.action_keys.length)) throw new Error('Select distinct action keys');
        return { actions: (query.action_keys ?? []).map(key => structuredClone(find(key))),
          node_types: query.node_types === undefined ? [] : describeNodeTypes(query.node_types, getNodeContractPins(), pinned.actions,
            allowCandidate&&nodeApplyDriverFactory?nodeApplyHandlers:new Map(),targetBuild),
          session_manifest: structuredClone(pinned.pins) };
      }
      if (actionKey === undefined) return { available_actions: [...pinned.actions.keys()],
        available_node_types: allowCandidate && nodeApplyDriverFactory ? [...nodeApplyHandlers.keys()] : [],
        candidate_operation_tools:runtime.tools.filter(t=>nodeApiTools.includes(t)||deliveryApiTools.includes(t)).map(t=>t.name),
        ...(allowCandidate && artifactStore ? {artifact_upload_tool:'dock_artifact_upload',artifact_verify_tool:'dock_artifact_verify',input_artifacts:artifactStore.list()} : {}),
        ui_action_tool: 'dock_ui_action', observation_tool: 'dock_workspace_observe', session_manifest: structuredClone(pinned.pins) };
      const action = find(actionKey);
      return { action: structuredClone(action), session_manifest: structuredClone(pinned.pins) };
    },
    requestFailure(error) {
      const variableError=error?.cause instanceof NodeVariableInputError?error.cause:error;
      const variableInputRefusal=!pending&&!nodeJobs.active&&variableError instanceof NodeVariableInputError;
      return { status: pending ? 'AMBIGUOUS' : variableInputRefusal ? 'NOT_APPLIED' : 'FAILED', action_key: pending?.action.action_key ?? 'request.validate',
        action_revision: pending?.action.revision ?? '1', operation_id: pending?.id ?? null,
        phase: 'request_rejected', effect_possible: !!pending, request_rejected: true,
        output: { available_actions: pending ? [] : [...pinned.actions.keys()], ui_action_tool: 'dock_ui_action', operation: view(pending).output,
          ...(nodeJobs.active?{active_node_job:nodeJobs.active}:{}),
          ...(error?.code==='ARTIFACT_GRANT_NOT_FOUND' && allowCandidate && artifactStore ? {input_artifacts:artifactStore.list()} : {}) },
        ...(!pending&&!nodeJobs.active&&error?.message==='Choose a single action or a batch description'
          ?{next_step:{tool:'dock_action_describe',instruction:'Use action_key alone for one action, OR action_keys:[...] with optional node_types:[...] for a batch. For example: {"action_keys":["package.save_checkpoint"],"node_types":["imports.text","transform.join_data","exports.text"]}. Remove action_key from the batch request; do not combine it with action_keys or node_types. This is a description request; no browser mutation or recovery is needed.'}}:{}),
        ...(variableInputRefusal?{cleanup_complete:true,next_step:variableError.nextStep}:{}),
        error: { code: 'REQUEST_REJECTED', message: String(error?.message ?? error).slice(0, 1000) }, trace: [] };
    },
    inspect,
    async recover(operationId, { strategy, recoveryOperationId, observationId, signal } = {}) {
      signal?.throwIfAborted(); checkId(operationId); checkId(recoveryOperationId);
      const signature = fingerprint('recover', [operationId, strategy, observationId ?? null]);
      if (auxiliary.has(recoveryOperationId)) {
        const previous = auxiliary.get(recoveryOperationId);
        if (previous.signature !== signature) throw new Error('Recovery operation ID was already used with different parameters');
        return structuredClone(previous.outcome);
      }
      if (operations.has(recoveryOperationId)) throw new Error('Recovery ID conflicts with an existing operation');
      const operation = operations.get(operationId);
      if (!operation || pending !== operation) throw new Error('Recovery requires the pending operation of this session');
      if(operation.action.capability==='node.target.internal')throw new Error('Use the enclosing node procedure to resume this internal phase');
      if(!running&&!leased&&!nodeJobs.busy){
        // A filter that a reload stopped has its own way back to the verified saved graph.
        if(!canReleaseAfterReload(operation)&&await provenLoss?.())return closeLost(operation,{strategy,recoveryOperationId,signature});
        await closeClientErrorBetween(operation,'release',signal);
      }
      if(operation.action.capability==='node.apply')return releaseApply(operation,{strategy,recoveryOperationId,signature,signal});
      if(operation.action.capability==='artifact.upload')throw new Error(operation.cleanupConfirmed!==false
        ?'Upload requires server transfer verification before recovery or abandonment'
        :operation.verification?.settled===true?UNRESOLVED_UPLOAD_VERIFICATION:UNCONFIRMED_UPLOAD_CLEANUP);
      if (!['complete_link', 'restore_control', 'accept_observed_state', 'abandon_operation'].includes(strategy)) throw new Error('Unsupported recovery strategy');
      if (operation.storageDownloadNavigation && !['accept_observed_state', 'abandon_operation'].includes(strategy))
        throw new Error('Inspect the pending download navigation and resolve it with a fresh observation');
      if (strategy === 'complete_link' && operation.action.capability !== 'link.create.v1') throw new Error('complete_link requires a pending link.create operation');
      if (strategy === 'accept_observed_state' && operation.action.capability !== 'ui.act') throw new Error('Only a generic UI gesture can accept an observed state; domain actions require verified postconditions');
      if (running) throw new Error('Another Dock action is still running');
      running = true;
      try {
        const reconciled=await reconcilePending();
        if (!pending) return { ...structuredClone(operation.outcome), recovery_operation_id: recoveryOperationId };
        if(strategy==='restore_control'&&saveConnectionPending(operation)){
          // A connection guard refusal happens before restore_control exists in
          // the browser. Keep the original Save receipt and its known effects;
          // replacing it with that missing recovery receipt makes pending final.
          const returned={...structuredClone(reconciled),recovery_operation_id:recoveryOperationId};
          await remember({...operation,id:recoveryOperationId,parameters:{original_operation_id:operationId,strategy}},'recovery_completed',reconciled);
          auxiliary.set(recoveryOperationId,{signature,outcome:structuredClone(returned)});
          return returned;
        }
        if (operation.transportUncertain) throw new Error('The browser operation has not confirmed completion; inspect before recovery');
        if (strategy === 'restore_control' && saveTimedOut(operation))
          throw new Error('Save deadline expired; inspect the original Save and observe the workspace');
        if (strategy !== 'restore_control' && !operation.cleanupConfirmed) throw new Error('Restore browser control before repairing the graph');
        if (strategy === 'accept_observed_state' || strategy === 'abandon_operation') {
          const snapshot = observations.get(observationId);
          if (!snapshot) throw new Error('Observe the current UI before accepting its state');
          const current = await execute(makeWorkspaceUiCode({ mode: 'observe',
            root_ref:snapshot.observation_root?.ref,discover_roots:snapshot.observation_kind==='roots',
            storage_name:snapshot.observation_filter?.storage_name,
            expected_build: targetBuild, expected_origin: targetOrigin }), { signal, timeout: 35000 });
          const identity = value => [value.origin, value.loginom_build, value.workflow_ref, value.package_identity,
            value.observation_root,value.observation_kind,value.observation_filter,value.wizard,value.nodes,value.links,value.ui];
          if (current.status !== 'SUCCEEDED' || fingerprint('ui-state', identity(snapshot)) !== fingerprint('ui-state', identity(current.output))) {
            throw new Error('Observed state changed before acceptance; inspect the fresh UI');
          }
          const resolution = strategy === 'abandon_operation' ? 'abandoned_after_observation' : 'accepted_observed_state';
          const resolved = { ...structuredClone(operation.outcome), resolution, goal_verified: false,
            recovery_operation_id: recoveryOperationId, observation_id: observationId };
          await remember(operation, strategy === 'abandon_operation' ? 'operation_abandoned' : 'observed_state_accepted', resolved);
          operation.outcome = resolved; settlePending(operation); observations.clear();
          const result = { status: 'SUCCEEDED', action_key: 'operation.recover', action_revision: '1', operation_id: operationId,
            phase: 'resolved', effect_possible: false, error: null, trace: [], output: { resolution,
              goal_verified: false, original_outcome: resolved }, recovery_operation_id: recoveryOperationId };
          auxiliary.set(recoveryOperationId, { signature, outcome: structuredClone(result) });
          return result;
        }
        if ((operation.recoveryAttempts ?? 0) >= 12) throw new Error('Recovery budget exhausted; inspect and report the unresolved state');
        operation.recoveryAttempts = (operation.recoveryAttempts ?? 0) + 1;
        const record = { ...operation, id: recoveryOperationId, parameters: { original_operation_id: operationId, strategy } };
        await remember(record, 'recovery_prepared');
        observations.clear();
        let outcome;
        try {
          if (strategy === 'complete_link') outcome = await invoke(operation, 'recover_link', { receiptId: recoveryOperationId });
          else {
            const receipt = receiptOptions(operation, recoveryOperationId, 'operation.restore_control', signature);
            const body = `(async () => { const outcome = {status:'SUCCEEDED', action_key:'operation.restore_control',action_revision:'1',operation_id:${JSON.stringify(recoveryOperationId)},phase:'cleanup',effect_possible:true,output:{},error:null,trace:[]}; try { await page.mouse.up({button:'left'}); await page.mouse.up({button:'right'}); await page.keyboard.press('Escape'); outcome.cleanup_complete=true; } catch(error) { outcome.status='AMBIGUOUS';outcome.cleanup_complete=false;outcome.error={code:'CLEANUP_FAILED',message:String(error.message).slice(0,500)}; } return outcome; })()`;
            const restored = await execute(withBrowserReceipt(body, receipt), { timeout: 15000 });
            if (!restored.cleanup_complete) { operation.cleanupConfirmed = false; outcome = failed(operation, 'CLEANUP_FAILED', 'Browser cleanup failed'); }
            else { operation.cleanupConfirmed = true; outcome = operation.action.capability === 'ui.act'
              || ['package.save_as', 'package.save_checkpoint'].includes(operation.action.action_key)
                && operation.outcome?.error && operation.outcome.output?.cleanup_error
              ? { ...operation.outcome, cleanup_complete: true } : await invoke(operation, 'reconcile'); }
          }
        } catch (error) {
          operation.transportUncertain = true;
          outcome = failed(operation, 'BROWSER_CALL_UNCERTAIN', String(error?.message ?? error).slice(0, 1000));
        }
        if (!operation.transportUncertain && outcome.status === 'FAILED' && outcome.cleanup_complete === true) {
          const attempt = outcome;
          outcome = await invoke(operation, 'reconcile');
          outcome.recovery_attempt = attempt;
        }
        operation.outcome = outcome;
        if (!operation.transportUncertain) operation.cleanupConfirmed = outcome.cleanup_complete === true;
        await remember(record, 'recovery_completed', outcome);
        const returned = { ...outcome, recovery_operation_id: recoveryOperationId };
        auxiliary.set(recoveryOperationId, { signature, outcome: structuredClone(returned) });
        if (!operation.transportUncertain && operation.cleanupConfirmed && ['SUCCEEDED', 'NOT_APPLIED'].includes(outcome.status)) settlePending(operation);
        return returned;
      } finally { running = false; }
    },
    async observe({ signal, scope, cursor, rootRef, observationId, storageName, deadlineAt, whole } = {}) {
      signal?.throwIfAborted();
      const browserOptions=(limit=35000)=>{
        signal?.throwIfAborted();const timeout=Math.min(limit,deadlineAt===undefined?limit:deadlineAt-now());
        if(timeout<1)throw Error('Observation deadline elapsed');return {signal,timeout};
      };
      if (scope !== undefined && !['bootstrap', 'all', 'palette', 'graph', 'dialogs', 'roots', 'wizard'].includes(scope)) throw new Error('Unknown observation scope');
      if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || scope !== undefined)) throw new Error('Use cursor alone to continue the original observation scope');
      if (cursor !== undefined && (rootRef !== undefined || observationId !== undefined)) throw new Error('Use cursor alone to continue the original root');
      if ((rootRef===undefined)!==(observationId===undefined) || (['bootstrap','roots','wizard'].includes(scope) && rootRef!==undefined)) throw new Error('Root requires root_ref and observation_id in a prepared workspace');
      if (rootRef!==undefined) {
        if (typeof rootRef!=='string' || !/^ui-[a-zA-Z0-9-]{1,124}$/.test(rootRef)) throw new Error('Root requires an observed opaque reference');
        observations.assertIssued(observationId,{ref:rootRef});
      }
      if (storageName!==undefined && (scope!=='roots' || cursor!==undefined || typeof storageName!=='string'
          || !storageName || storageName.length>200 || /[\\/\x00-\x1f\x7f]/.test(storageName))) throw new Error('storage_name requires roots scope and one filename');
      const selectedStorageName=cursor===undefined ? storageName : observations.filterForCursor(cursor)?.storage_name;
      let selectedRoot = cursor===undefined ? rootRef : observations.rootForCursor(cursor);
      if (scope === 'bootstrap') return execute(makeWorkspaceBootstrapCode({ origin: targetOrigin, build: targetBuild }), browserOptions(5000));
      const observationOperationId=randomUUID();
      let outcome,deliveredScope=scope,selection;
      if(scope==='wizard') {
        const discovery=await execute(makeWorkspaceUiCode({mode:'observe',operation_id:observationOperationId,
          discover_roots:true,expected_build:targetBuild,expected_origin:targetOrigin}),browserOptions());
        const state=discovery.output,wizard=state?.wizard;
        const candidates=(state?.ui?.elements??[]).filter(e=>e.kind==='region'
          && e.ref===wizard?.root_ref && e.tid===state?.workflow_ref?.prefix+';WizrdMCF');
        if(discovery.status==='SUCCEEDED' && wizard?.status==='observed' && candidates.length===1) {
          selectedRoot=candidates[0].ref;deliveredScope='all';
          selection={event:'observation_scope_selected',requested_scope:'wizard',delivered_scope:'all',
            root_ref:selectedRoot,reason:'unique_observed_wizard'};
        } else {
          outcome=discovery;deliveredScope='roots';
          selection={event:'observation_scope_selected',requested_scope:'wizard',delivered_scope:'roots',reason:'unique_wizard_not_observed'};
        }
      }
      signal?.throwIfAborted();
      if(!outcome)outcome = await execute(makeWorkspaceUiCode({ mode: 'observe', operation_id:observationOperationId, ...(selectedRoot===undefined&&(cursor===undefined?scope:observations.scopeForCursor(cursor))==='graph'?{omit_table_cells:true}:{}), root_ref:selectedRoot, storage_name:selectedStorageName, discover_roots:scope==='roots' || (cursor!==undefined && observations.kindForCursor(cursor)==='roots'), expected_build: targetBuild, expected_origin: targetOrigin }), browserOptions());
      if(selection)outcome.trace.push(selection);
      if(cursor===undefined && selectedRoot===undefined && !['roots','wizard'].includes(scope)
          && outcome.status==='NOT_APPLIED' && outcome.error?.code==='UI_SCAN_LIMIT') {
        signal?.throwIfAborted();
        // Keep which budget the refused scan exceeded; the roots read replaces its receipt.
        const limit=outcome.trace?.find(t=>t.event==='ui_scan_limit');
        outcome=await execute(makeWorkspaceUiCode({mode:'observe',operation_id:observationOperationId,
          discover_roots:true,expected_build:targetBuild,expected_origin:targetOrigin}),browserOptions());
        deliveredScope='roots';
        outcome.trace.push({event:'observation_scope_fallback',requested_scope:scope??'all',
          delivered_scope:'roots',reason:'UI_SCAN_LIMIT',
          ...(limit?{limit_kind:limit.limit_kind,scan_stage:limit.scan_stage}:{})});
      }
      // Empty nodes/links without an observed active graph (e.g. the Files tab)
      // are not a complete graph: deliver roots, as for UI_SCAN_LIMIT above.
      if(cursor===undefined && selectedRoot===undefined && scope==='graph' && deliveredScope==='graph'
          && outcome.status==='SUCCEEDED' && outcome.output?.graph_identity?.status!=='observed') {
        signal?.throwIfAborted();
        outcome=await execute(makeWorkspaceUiCode({mode:'observe',operation_id:observationOperationId,
          discover_roots:true,expected_build:targetBuild,expected_origin:targetOrigin}),browserOptions());
        deliveredScope='roots';
        outcome.trace.push({event:'observation_scope_fallback',requested_scope:'graph',
          delivered_scope:'roots',reason:'graph_unobserved'});
      }
      serverSources.retain(outcome);
      await onRecord({operation_id:observationOperationId,phase:'observation_completed',outcome:structuredClone(outcome)});
      outcome.output.operation = view(pending).output;
      return cursor === undefined ? observations.retain(outcome, { scope:deliveredScope, whole:whole===true }) : observations.next(cursor, outcome);
    },
    // `whole` is internal (storage navigation); dock_ui_action never passes it.
    async uiAct(action, { observationId, operationId, recoveryOperationId, signal, deadlineAt, whole = false } = {}) {
      signal?.throwIfAborted(); checkId(operationId);
      const signature = fingerprint('ui.act', [observationId, action, recoveryOperationId ?? null]);
      if (auxiliary.has(operationId)) {
        const previous = auxiliary.get(operationId);
        if (previous.signature !== signature) throw new Error('UI operation ID was already used with different parameters');
        return structuredClone(previous.outcome);
      }
      if (operations.has(operationId)) throw new Error('UI operation ID conflicts with an existing operation');
      if(pending?.action.capability==='node.apply')throw new Error('The original node phase must be verified before any UI repair');
      if(pending?.action.capability==='artifact.upload') {
        if(running || pending.transportUncertain || !pending.cleanupConfirmed)
          throw new Error('Upload is pending server verification; only observation and inspection are available');
        // This attempted request never enters the browser. Preserve the
        // original upload's uncertainty separately from this explicit refusal.
        const outcome={status:'FAILED',action_key:'request.validate',action_revision:'1',operation_id:null,
          phase:'request_rejected',effect_possible:false,cleanup_complete:true,request_rejected:true,
          output:{request_refusal:{operation_id:operationId,pending_operation_id:pending.id,
            reason:'upload_pending',browser_invoked:false},operation:view(pending).output},
          error:{code:'REQUEST_REJECTED',message:'Upload is pending server verification; UI actions are not invoked'},trace:[]};
        await onRecord({operation_id:operationId,action_key:'request.validate',phase:'ui_request_rejected',
          parameters:{action:structuredClone(action),observation_id:observationId,recovery_operation_id:recoveryOperationId??null},
          pending_operation_id:pending.id,outcome:structuredClone(outcome)});
        auxiliary.set(operationId,{signature,outcome:structuredClone(outcome)});
        return outcome;
      }
      const snapshot = observations.get(observationId);
      if (!snapshot) throw new Error('Observation is stale or belongs to another session; observe again');
      validateUiAction(action, snapshot);
      observations.assertIssued(observationId, action);
      if (running) throw new Error('Another Dock action is still running');
      if (recoveryOperationId && pending?.id !== recoveryOperationId) throw new Error('Recovery binding does not match the pending operation');
      if (pending && (!recoveryOperationId || pending.transportUncertain || !pending.cleanupConfirmed)) {
        throw new Error('Inspect the pending operation and confirm browser completion/cleanup before UI repair');
      }
      if (pending && (pending.recoveryAttempts ?? 0) >= 12) throw new Error('Recovery budget exhausted; report the unresolved state');
      const original = pending;
      // While a domain action is pending, repair only its known created node,
      // target node, or the corresponding editor/dialog. Unrelated graph items
      // remain protected by both ref scope and the original graph checkpoint.
      if (original) {
        const output = original.outcome?.output ?? {};
        const label = original.action.capability === 'node.add.v1'
          ? output.added_label ?? (output.added_labels?.length === 1 ? output.added_labels[0] : null)
          : original.action.capability === 'link.create.v1' ? original.parameters.target_node.node_label : null;
        const binding=original.checkpoint.graph_binding,identity=snapshot.graph_identity;
        const boundGraph=binding && identity?.status==='observed' && identity.container_tid===binding.container_tid
          && (binding.native_prefix===null || identity.native_prefix===binding.native_prefix)
          && snapshot.workflow_ref?.prefix===original.checkpoint.workflow_ref?.prefix
          && snapshot.workflow_ref?.tab_tid===original.checkpoint.workflow_ref?.tab_tid;
        const nativePrefix=boundGraph?identity.native_prefix:null;
        const references = [action.ref, action.source_ref, action.target_ref].filter(Boolean);
        for (const ref of references) {
          const element = snapshot.ui.elements.find(item => item.ref === ref);
          const tidValue = element?.tid ?? element?.identity?.anchor_tid ?? '';
          const owned = boundGraph && element?.scope==='graph' && label && (tidValue === `${nativePrefix}${label}` || tidValue.startsWith(`${nativePrefix}${label};`));
          const source = boundGraph && element?.scope==='graph' && original.action.capability === 'link.create.v1' && tidValue === original.checkpoint.source_tid
            && action.verb === 'drag' && action.source_ref === ref;
          const uiOwned = original.action.capability === 'ui.act' && original.checkpoint.target_tids?.includes(tidValue);
          const createdLink = boundGraph && element?.scope==='graph' && original.action.capability === 'node.add.v1' && output.repairable_links?.includes(tidValue);
          const linkPrefix = `${nativePrefix}${original.parameters.source_node?.node_label}|${original.checkpoint.source_tid?.split(';').at(-1)}|${original.parameters.target_node?.node_label}|`;
          const misplacedLink = boundGraph && element?.scope==='graph' && original.action.capability === 'link.create.v1' && !output.reason
            && original.checkpoint.graph && output.added_links?.includes(tidValue)
            && !original.checkpoint.links.includes(tidValue) && tidValue.startsWith(linkPrefix)
            && !output.removed_links?.length && !output.removed_ports?.length;
          const editor = boundGraph && element?.kind === 'field' && element?.scope === 'graph_editor';
          const dialog = element?.scope === 'dialog' || !!element?.signature?.dialog_ref;
          if (!owned && !source && !uiOwned && !createdLink && !misplacedLink && !editor && !dialog) throw new Error('UI repair target is outside the pending operation; inspect its actual partial result');
        }
      }
      running = true;
      const uiOperation = { id: operationId, signature, action: { action_key: 'ui.act', revision: '1', capability: 'ui.act' },
        parameters: { action, observation_id: observationId, recovery_operation_id: recoveryOperationId ?? null },
        checkpoint: { workflow_ref: snapshot.workflow_ref, target_tids: [action.ref, action.source_ref, action.target_ref].filter(Boolean)
          .map(ref => snapshot.ui.elements.find(item => item.ref === ref)).map(item => item.tid ?? item.identity?.anchor_tid) }, deadline: Math.min(now() + 30000,deadlineAt??Infinity) };
      const owner = original ?? uiOperation;
      try {
        await remember(uiOperation, 'prepared');
        if (original) original.recoveryAttempts = (original.recoveryAttempts ?? 0) + 1;
        else { operations.set(operationId, uiOperation); pending = uiOperation; }
        const receipt = receiptOptions(owner, operationId, 'ui.act', signature);
        observations.clear();
        let outcome;
        try {
          const code = makeWorkspaceUiCode({ mode: 'act', expected_build: targetBuild, expected_origin: targetOrigin,
            operation_id: operationId, action, snapshot,...(deadlineAt===undefined?{}:{deadline_at:deadlineAt}) });
          outcome = await execute(withBrowserReceipt(`(${code})(page)`, receipt), deadlineAt===undefined
            ?{timeout:35000}:{signal,timeout:Math.max(1,Math.min(35000,deadlineAt-now()))});
        } catch (error) { owner.transportUncertain = true; outcome = failed(uiOperation, 'BROWSER_CALL_UNCERTAIN', String(error?.message ?? error).slice(0, 1000)); }
        if (!owner.transportUncertain) owner.cleanupConfirmed = outcome.cleanup_complete === true;
        uiOperation.outcome = outcome;
        await remember(uiOperation, 'completed', outcome);
        if (original && !owner.transportUncertain && owner.cleanupConfirmed) {
          const resolved = await reconcilePending();
          outcome.output.recovery = view(original, resolved).output;
        } else if (!original && !owner.transportUncertain && owner.cleanupConfirmed && outcome.status !== 'AMBIGUOUS') pending = null;
        outcome = retainObservation(outcome, whole ? { whole: true } : undefined);
        auxiliary.set(operationId, { signature, outcome: structuredClone(outcome) });
        return outcome;
      } finally { running = false; }
    },
    async upload({artifactId,grantId,observationId,operationId,signal,decideConflicts=false,deliveryOperationId,packageCompletion=false,largeUpload=false,deadline,deadlineAt,uploadLease,
      onDispatched,onPreparationCleanup,deferAudit}={}) {
      signal?.throwIfAborted();checkId(operationId);
      if(!allowCandidate || !artifactStore)throw new Error('Artifact upload is available only in an authorized candidate session');
      const artifact=artifactStore.getUploadGrant(artifactId,grantId);
      const packageBinding=packageCompletion?getStorageBinding():null;
      if(packageCompletion&&(!/\.lgp$/i.test(artifact.name)||artifact.upload.overwrite!=='reject'||!packageBinding
        ||!Number.isSafeInteger(deadline)||deadline<=now()))throw Error('Private package upload requires its binding and original deadline');
      const signature=fingerprint(decideConflicts?'artifact.upload.delivery':'artifact.upload',[artifactId,grantId,observationId]);
      if(auxiliary.has(operationId))throw new Error('Upload operation ID conflicts with another request');
      if(operations.has(operationId)) {
        const previous=operations.get(operationId);
        if(previous.signature!==signature || previous.action.capability!=='artifact.upload')throw new Error('Upload operation ID was already used with different parameters');
        return previous.outcome ? structuredClone(previous.outcome) : failed(previous,'OPERATION_STILL_PENDING','The browser operation is still running');
      }
      if(running || pending)throw new Error('Resolve the pending Dock operation before uploading');
      if(artifact.upload.overwrite!=='replace'&&!(decideConflicts&&artifact.upload.overwrite==='reject'))throw new Error('reject upload policy is not implemented; it cannot be replaced implicitly');
      const snapshot=observations.get(observationId);
      if(!snapshot || snapshot.file_storage?.status!=='observed' || snapshot.file_storage.directory!==artifact.upload.directory)
        throw new Error('Observe the exact authorized Loginom storage directory before uploading. Open the main Файлы (Files) workspace and enter the directory from the upload grant; require file_storage.status=observed and an exact directory match. The import file-selection dialog cannot receive this upload: cancel that dialog through its observed control, then open Files and observe again. No file was staged or submitted.');
      running=true;
      try {
        // Leave the native operation time to close its dialog and return a receipt.
        const browserDeadline=deadlineAt===undefined?undefined:deadlineAt-1000;
        const operation={id:operationId,signature,action:{action_key:'artifact.upload',revision:'1',capability:'artifact.upload'},
          deliveryOperationId,parameters:{artifact_id:artifactId,upload_grant_id:grantId,observation_id:observationId,destination:artifact.upload.destination,overwrite:artifact.upload.overwrite},
          checkpoint:{workflow_ref:snapshot.workflow_ref,file_storage:snapshot.file_storage,storage_root_ref:snapshot.observation_root?.ref ?? null,artifact}};
        const expired=Error('Artifact upload deadline elapsed before submission');
        const preparation=browserDeadline===undefined?undefined:new AbortController();
        const checkPreparation=()=>{
          preparation?.signal.throwIfAborted();
          if(now()>=(browserDeadline??Infinity))throw expired;
          signal?.throwIfAborted();
        };
        let timer,cleanupComplete=false;
        const timeout=preparation&&new Promise((_,reject)=>{
          timer=setTimeout(()=>{reject(expired);preparation.abort(expired);},Math.max(0,browserDeadline-now()));
        });
        // A filesystem operation can finish after the client gets its refusal.
        // Keep ownership of any late lease here until it can be safely released.
        const prepare=async()=>{
          let lease=uploadLease;
          try {
            checkPreparation();
            lease??=await artifactStore.stageUpload(artifactId);
            checkPreparation();
            operation.deadline=packageCompletion||largeUpload?deadline:Math.min(now()+30000,deadlineAt??Infinity);
            await lease.verify();
            checkPreparation();
            await remember(operation,'prepared',undefined,preparation&&{signal:preparation.signal});
            checkPreparation();
            return lease;
          } catch(error) {
            await lease?.release();
            cleanupComplete=true;
            if(error===expired||preparation?.signal.aborted){onPreparationCleanup?.();throw expired;}
            throw error;
          }
        };
        let lease;
        try {lease=await (timeout?Promise.race([prepare(),timeout]):prepare());}
        catch(error){
          if(error!==expired)throw error;
          return {...failed(operation,'UPLOAD_DEADLINE',expired.message,'NOT_APPLIED'),
            phase:'preconditions',effect_possible:false,cleanup_complete:cleanupComplete};
        } finally {clearTimeout(timer);}
        operation.uploadLease=lease;
        operations.set(operationId,operation);pending=operation;observations.clear();
        let outcome,recovered=false;
        try {
          const receipt=receiptOptions(operation,operationId,'artifact.upload',signature);
          const code=makeArtifactUploadCode({operation_id:operationId,artifact,upload_path:lease.path,snapshot,decide_conflicts:decideConflicts,...(largeUpload?{large_upload:true}:{}),
            expected_build:targetBuild,expected_origin:targetOrigin,deadline_at:packageCompletion||largeUpload?deadline:browserDeadline});
          const submission=withBrowserReceipt(`(${code})(page)`,receipt);
          const dispatched=packageCompletion
            ? `async page=>(${completePackageUpload.toString()})(page,${JSON.stringify({operation_id:operationId,artifact,snapshot,binding:packageBinding,
                expected_build:targetBuild,expected_origin:targetOrigin,deadline_at:deadline})},${submission},${waitArtifactDiscoveryReady.toString()})`
            : submission;
          const timeout=packageCompletion?deadline-now():Math.min(35000,(deadlineAt??Infinity)-now());
          onDispatched?.();
          const raw=assertActionOutcome(await execute(dispatched,{timeout:Math.max(1,timeout)}));
          if(packageCompletion){
            if(raw.action_key!=='artifact.package_completion'||raw.operation_id!==operationId||raw.action_revision!=='1')throw Error('Package completion receipt identity mismatch');
            operation.packageCompletion=structuredClone(raw);
            outcome=assertActionOutcome(raw.output.upload??{...raw,action_key:'artifact.upload',phase:'preconditions',output:{}});
          }else outcome=raw;
          if(outcome.operation_id!==operationId || outcome.action_key!=='artifact.upload' || outcome.action_revision!=='1')
            throw new Error('Upload receipt identity mismatch');
        } catch(error) {
          const diagnostic=()=>onRecord({phase:'artifact_upload_transport_failed',operation_id:operationId,
            cause:operationFailureDiagnostic(error,{uploadCause:true})});
          if(deferAudit)deferAudit(diagnostic);
          else try{await diagnostic();}catch{}
          // MCP can return early when the owned toast confirm appears. The
          // exact-dialog guard dismisses it; read the original receipt only.
          // Never resend the upload or give it a new deadline.
          if(error.code==='UPLOAD_DEBUG_DIALOG'){
            const receiptDeadline=deadlineAt===undefined?undefined:operation.deadline;
            for(let attempt=0;attempt<20&&now()<operation.deadline;attempt++){
              await new Promise(resolve=>setTimeout(resolve,Math.min(100,(receiptDeadline??Infinity)-now())));
              try{
                const state=await readReceipt(operation,undefined,undefined,receiptDeadline);
                if(state.state==='completed'){
                  outcome=state.receipt;
                  recovered=true;
                  break;
                }
                if(state.state!=='running')break;
              }catch(recoveryError){if(recoveryError.code!=='UPLOAD_DEBUG_DIALOG')break;}
            }
          }
          if(!outcome){operation.transportUncertain=true;outcome=failed(operation,'BROWSER_CALL_UNCERTAIN','Inspect the upload receipt before any further mutation');}
        }
        operation.cleanupConfirmed=!operation.transportUncertain && outcome.cleanup_complete===true;
        operation.outcome=outcome;
        const recordCompletion=async()=>{
          if(recovered)await rememberBeforeDeadline(operation,'upload_receipt_recovered',outcome,deadlineAt);
          await rememberBeforeDeadline(operation,'completed',outcome,deadlineAt);
        };
        if(operation.cleanupConfirmed&&refusedUpload(outcome,decideConflicts))
          return structuredClone(await finishRefusedUpload(operation,deadlineAt,recordCompletion));
        await recordCompletion();
        return structuredClone(outcome);
      } finally {running=false;}
    },
    async uploadLargeArtifact(options) {
      const {artifactId,grantId,operationId,deadline,signal,onProgress}=options;
      const artifact=artifactStore.getUploadGrant(artifactId,grantId),binding=getStorageBinding(),snapshot=observations.get(options.observationId);
      if(!binding||!snapshot||artifact.bytes<=16*1024*1024||artifact.upload.overwrite!=='reject')throw Error('LOGINOM_INPUT_INVALID');
      const task={operation_id:operationId,artifact,snapshot,binding,expected_build:targetBuild,expected_origin:targetOrigin,deadline_at:deadline};
      const key=fingerprint('large-file-reuse',[binding.loginom_account,targetOrigin,artifact.upload.directory,artifact.name,artifact.bytes,artifact.sha256]);
      const state={task,submitted:false,bound:false,settled:false,verified:false};largeTasks.set(operationId,state);
      const native=async(mode,extra={})=>{
        const result=await execute(makeLargeUploadCode({...task,mode,...extra}),{timeout:10000});
        const owned=result?.operation_id===operationId&&result.action_key==='artifact.large.native'&&result.action_revision==='1'&&result.phase===mode;
        if(result?.status!=='SUCCEEDED'||!owned){
          await onRecord({phase:'large_upload_native_refused',operation_id:operationId,mode,error_code:/^[A-Z][A-Z0-9_]{1,100}$/.test(result?.error?.code??'')?result.error.code:'LARGE_UPLOAD_RECEIPT_INVALID',cause:result?.output?.failure??null});
          if(owned&&mode==='bind'&&result.status==='FAILED'&&result.error?.code==='UPLOAD_PATH_CONFLICT'
            &&result.effect_possible===false&&result.cleanup_complete===true&&result.output?.conflict_rejected===true&&result.output.upload_submitted===false)
            throw Object.assign(Error('UPLOAD_PATH_CONFLICT'),{code:'UPLOAD_PATH_CONFLICT'});
          throw Error('LOGINOM_UPLOAD_UNCERTAIN');
        }
        return result.output;
      };
      try {
        signal?.throwIfAborted();
        state.sourceLease=await artifactStore.stageUpload(artifactId);
        await state.sourceLease.verify();
        const bound=await native('bind',{receipt:artifact.sha256===null?undefined:largeReceipts.get(key)});state.bound=true;
        if(bound.reused){
          await state.sourceLease.verify();signal?.throwIfAborted();
          const result={status:'SUCCEEDED',artifact_id:artifactId,upload_operation_id:operationId,destination:artifact.upload.destination,bytes:artifact.bytes,source_sha256:artifact.sha256,source_unchanged_verified:true,bytes_source:'native_file_store',upload_completion_verified:true,cleanup_complete:true,reused:true};
          const saved=await onRecord({phase:'large_upload_reused',operation_id:operationId,result});
          if(saved?.phase!=='large_upload_reused'||saved.operation_id!==operationId)throw Error('LOGINOM_UPLOAD_UNCERTAIN');
          const outcome={status:'SUCCEEDED',action_key:'artifact.upload',action_revision:'1',operation_id:operationId,phase:'completed',effect_possible:false,cleanup_complete:true,
            output:{artifact_id:artifactId,destination:artifact.upload.destination,bytes:artifact.bytes,sha256:artifact.sha256,upload_completion_verified:true,native_size_verification:result},error:null,trace:[]};
          if(operations.has(operationId)||auxiliary.has(operationId))throw Error('Upload operation ID already used');
          operations.set(operationId,{id:operationId,signature:fingerprint('artifact.upload.delivery',[artifactId,grantId,options.observationId]),
            action:{action_key:'artifact.upload',revision:'1',capability:'artifact.upload'},deliveryOperationId:options.deliveryOperationId,
            parameters:{artifact_id:artifactId,upload_grant_id:grantId,observation_id:options.observationId,destination:artifact.upload.destination,overwrite:'reject'},
            checkpoint:{artifact,workflow_ref:snapshot.workflow_ref,file_storage:snapshot.file_storage},deadline,outcome,cleanupConfirmed:true});
          await state.sourceLease.release();state.settled=true;state.verified=true;return result;
        }
        signal?.throwIfAborted();state.submitted=true;
        const upload=await runtime.upload({...options,largeUpload:true,decideConflicts:true,uploadLease:state.sourceLease});
        await state.sourceLease.verify();
        if(upload.output?.upload_submitted!==true||upload.cleanup_complete!==true){
          try{await onRecord({phase:'large_upload_submission_refused',operation_id:operationId,status:upload.status,
            upload_submitted:upload.output?.upload_submitted===true,cleanup_complete:upload.cleanup_complete===true,
            cause:operationFailureDiagnostic({code:upload.error?.code})});}catch{}
          throw Error('LOGINOM_UPLOAD_UNCERTAIN');
        }
        state.operation=operations.get(operationId);
        while(now()<deadline){
          signal?.throwIfAborted();
          await state.sourceLease.verify();
          const progress=await native('poll');
          onProgress?.({bytes:progress.bytes,phase:progress.quiet?'verifying_size':'uploading'});
          if(progress.error)throw Error('LOGINOM_UPLOAD_FAILED');
          if(progress.quiet){
            await native('refresh');
            let proof=await native('verify');
            while(proof.waiting&&now()<deadline){signal?.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,100));proof=await native('verify');}
            if(proof.waiting)throw Error('LOGINOM_UPLOAD_DEADLINE');
            await state.operation.uploadLease.verify();signal?.throwIfAborted();
            if(now()>=deadline)throw Error('LOGINOM_UPLOAD_DEADLINE');
            const result={status:'SUCCEEDED',artifact_id:artifactId,upload_operation_id:operationId,destination:artifact.upload.destination,bytes:proof.bytes,source_sha256:artifact.sha256,source_unchanged_verified:true,bytes_source:'native_file_store',upload_completion_verified:true,cleanup_complete:true};
            const saved=await onRecord({phase:'large_upload_completed',operation_id:operationId,result,native_row:proof.row,account:binding.loginom_account,origin:targetOrigin,directory:artifact.upload.directory});
            if(saved?.phase!=='large_upload_completed'||saved.operation_id!==operationId)throw Error('LOGINOM_UPLOAD_UNCERTAIN');
            await state.operation.uploadLease.release();
            state.operation.outcome={...state.operation.outcome,status:'SUCCEEDED',phase:'completed',cleanup_complete:true,error:null,output:{...state.operation.outcome.output,artifact_id:artifactId,destination:artifact.upload.destination,bytes:artifact.bytes,sha256:artifact.sha256,upload_completion_verified:true,native_size_verification:result}};
            state.operation.cleanupConfirmed=true;pending=null;observations.clear();state.settled=true;state.verified=true;
            largeReceipts.set(key,{row:proof.row,account:binding.loginom_account,origin:targetOrigin,directory:artifact.upload.directory,sha256:artifact.sha256});
            return result;
          }
          await new Promise(resolve=>{const timer=setTimeout(done,1000);function done(){signal?.removeEventListener('abort',done);clearTimeout(timer);resolve();}signal?.addEventListener('abort',done,{once:true});});
        }
        throw Error('LOGINOM_UPLOAD_DEADLINE');
      }catch(error){
        try{await onRecord({phase:'large_upload_failed',operation_id:operationId,cause:operationFailureDiagnostic(error,{uploadCause:true})});}catch{}
        state.sourceChanged=error.message==='LOGINOM_FILE_CHANGED';if(!state.bound&&!state.submitted){await state.sourceLease?.release();state.settled=true;}throw error;
      }
    },
    async cancelLargeArtifact({operationId,deadline}) {
      const state=largeTasks.get(operationId);
      if(!state)return false;
      if(state.settled)return state.verified!==true;
      if(!state.submitted){await state.sourceLease?.release();state.settled=true;return true;}
      const task={...state.task,deadline_at:deadline,source_changed:state.sourceChanged===true};
      const native=async mode=>{const result=await execute(makeLargeUploadCode({...task,mode}),{timeout:Math.max(1,Math.min(10000,deadline-now()))});if(result?.status!=='SUCCEEDED'||result.operation_id!==operationId||result.action_key!=='artifact.large.native'||result.phase!==mode){await onRecord({phase:'large_upload_native_refused',operation_id:operationId,mode,error_code:/^[A-Z][A-Z0-9_]{1,100}$/.test(result?.error?.code??'')?result.error.code:'LARGE_UPLOAD_RECEIPT_INVALID',cause:result?.output?.failure??null});throw Error('LOGINOM_UPLOAD_UNCERTAIN');}return result.output;};
      while(now()<deadline){
        const progress=await native('cancel');
        if(progress.gesture||progress.quiet)await onRecord({phase:'large_upload_cleanup_step',operation_id:operationId,
          active:progress.active,quiet:progress.quiet,gesture:progress.gesture?.kind??null,server_delete_confirmed:progress.server_delete_confirmed===true});
        if(progress.quiet)break;
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      if(now()>=deadline)return false;
      await native('refresh');
      let cleanup=await native('cleanup');
      while(cleanup.waiting&&now()<deadline){await new Promise(resolve=>setTimeout(resolve,100));cleanup=await native('cleanup');}
      if(cleanup.gesture?.kind==='select'){
        await native('delete');await native('confirm_delete');await native('refresh');
        cleanup=await native('cleanup');
        while(cleanup.waiting&&now()<deadline){await new Promise(resolve=>setTimeout(resolve,100));cleanup=await native('cleanup');}
      }
      if(!cleanup.clean||now()>=deadline)return false;
      const operation=operations.get(operationId);
      if(operation){await operation.uploadLease.release();operation.cleanupConfirmed=true;operation.outcome={...operation.outcome,status:'FAILED',cleanup_complete:true,error:{code:'LOGINOM_UPLOAD_CANCELLED',message:'Upload stopped and owned destination removed'}};if(pending===operation)pending=null;}
      else await state.sourceLease?.release();
      const saved=await onRecord({phase:'large_upload_cleanup',operation_id:operationId,cleanup_complete:true});
      if(saved?.phase!=='large_upload_cleanup'||saved.operation_id!==operationId)return false;
      state.settled=true;observations.clear();return true;
    },
    uploadPackageArtifact:options=>runtime.upload({...options,decideConflicts:true,packageCompletion:true}),
    async completePackageArtifact({operationId}={}) {
      const operation=operations.get(operationId),native=operation?.packageCompletion,artifact=operation?.checkpoint.artifact,proof=native?.output.completion;
      if(running||pending!==operation||!operation||operation.transportUncertain||!operation.cleanupConfirmed
        ||native?.status!=='SUCCEEDED'||native.cleanup_complete!==true||native.action_key!=='artifact.package_completion'
        ||operation.outcome?.status!=='AMBIGUOUS'||operation.outcome.error?.code!=='UPLOAD_SERVER_VERIFICATION_REQUIRED'
        ||fingerprint('package-upload',native.output.upload)!==fingerprint('package-upload',operation.outcome)
        ||proof?.artifact_id!==artifact.artifact_id||proof.destination!==artifact.upload.destination||proof.bytes!==artifact.bytes
        ||proof.bytes_source!=='native_file_store'||proof.upload_completion_verified!==true
        ||proof.files_entry?.document_id!==getStorageBinding()?.document_id||proof.files_entry?.tab_tid!==operation.checkpoint.workflow_ref.tab_tid
        ||proof.files_entry?.directory!==artifact.upload.directory)throw Error('Native package upload completion remains unconfirmed');
      await operation.uploadLease.release().catch(error=>{operation.cleanupConfirmed=false;throw error;});
      const result={status:'SUCCEEDED',...structuredClone(proof),source_sha256:artifact.sha256,cleanup_complete:true};
      const recorded=await onRecord({phase:'package_upload_completed',operation_id:operationId,result});
      if(recorded?.phase!=='package_upload_completed'||recorded.operation_id!==operationId)throw Error('Package completion was not durably acknowledged');
      pending=null;observations.clear();return result;
    },
    canVerifyCancelledDelivery,
    async verifyArtifact({operationId,verificationId,observationId,fileRef,signal,discover=false,compareExisting=false,onDispatched,deadlineAt,shutdownDeadline,acknowledgeShutdown}={}) {
      signal?.throwIfAborted();checkId(operationId);checkId(verificationId);
      if(!allowCandidate || !artifactStore)throw new Error('Artifact verification is available only in a candidate session');
      const signature=fingerprint(discover?'artifact.verify.discovery':'artifact.verify',[operationId,observationId,fileRef,compareExisting]);
      const operation=operations.get(operationId);
      // Only the private delivery's confirmed Skip can compare a pre-existing
      // file. The admitted current-session artifact still owns the exact path
      // and byte identity; uncertain submission never enters this branch.
      const existingFile=compareExisting&&operation?.deliveryOperationId&&operation.parameters.overwrite==='reject'
        &&operation.outcome?.status==='FAILED'&&operation.outcome.error?.code==='UPLOAD_PATH_CONFLICT'
        &&operation.outcome.output?.conflict_rejected===true&&operation.outcome.output.upload_submitted===false
        &&operation.outcome.output.destination===operation.parameters.destination;
      if(operations.has(verificationId))throw new Error('Verification ID conflicts with an existing operation');
      if(auxiliary.has(verificationId)) {
        const previous=auxiliary.get(verificationId);
        if(previous.signature!==signature)throw new Error('Verification ID was already used with different parameters');
        return structuredClone(previous.outcome);
      }
      if(operation?.verification?.id===verificationId) {
        if(operation.verification.signature!==signature)throw new Error('Verification ID was already used with different parameters');
        return structuredClone(operation.verification.outcome ?? failed(operation.verification,'OPERATION_STILL_PENDING','Inspect the original upload to reconcile its download'));
      }
      if(running || !operation || (pending!==operation&&!(existingFile&&!pending)) || operation.action.capability!=='artifact.upload'
        || operation.transportUncertain || !operation.cleanupConfirmed || (operation.verification && !operation.verification.settled))
        throw new Error('Inspect and confirm the pending upload browser receipt before verifying its file');
      const duringShutdown=shutdownDeadline!==undefined;
      if(duringShutdown && (!discover || typeof acknowledgeShutdown!=='function' || !canVerifyCancelledDelivery(operationId,operation.deliveryOperationId)
        || !Number.isSafeInteger(shutdownDeadline) || now()>=shutdownDeadline))
        throw Error('Cancelled delivery verification is unavailable');
      const snapshot=observations.get(observationId);
      if(!snapshot)throw new Error('Observe the authorized file row before verifying');
      if(duringShutdown){
        const original=operation.verification.checkpoint.discovery;
        if(snapshot.dom_epoch.document!==original.document || snapshot.active_tab_ref!==original.active_tab_ref
          || fingerprint('workflow',snapshot.workflow_ref)!==fingerprint('workflow',original.workflow_ref))
          throw Error('Original verification browser context changed');
      }
      if(!discover)observations.assertIssued(observationId,{ref:fileRef});
      const options={operation_id:verificationId,upload_operation_id:operationId,observation_id:observationId,file_ref:fileRef,
        snapshot,artifact:operation.checkpoint.artifact,storage_root_ref:operation.checkpoint.storage_root_ref,
        expected_build:targetBuild,expected_origin:targetOrigin,...(duringShutdown?{shutdown_verification:true}:{})};
      // Validate exact file identity before allocating any download lease.
      const buildDownload=discover?o=>makeArtifactDiscoveryDownloadCode(o,{download:browserArtifactDownload,reveal:browserArtifactReveal}):makeArtifactDownloadCode;
      buildDownload(options);
      running=true;
      try {
        if(duringShutdown){await operation.verification.lease.release();signal?.throwIfAborted();}
        const attempt={id:verificationId,signature,...(duringShutdown?{acknowledgeShutdown,shutdownSignal:signal}:{}),action:{action_key:'artifact.verify',revision:'1',capability:'artifact.verify'},
          parameters:{upload_operation_id:operationId,observation_id:observationId,file_ref:fileRef},checkpoint:{artifact:options.artifact,
            ...(existingFile?{existing_file_check:true}:{}),
            ...(discover?{discovery:{workflow_ref:snapshot.workflow_ref,document:snapshot.dom_epoch.document,active_tab_ref:snapshot.active_tab_ref}}:{})}};
        const refuse=failure=>({...failed(attempt,failure.code,failure.message,'NOT_APPLIED'),phase:'preconditions',cleanup_complete:true});
        const storageFailure=downloadDirectory&&await checkDownloadStorage(downloadDirectory);
        if(storageFailure)return refuse(storageFailure);
        signal?.throwIfAborted();
        // Let the browser return its original receipt before the inner call expires.
        const browserDeadline=deadlineAt===undefined?Infinity:deadlineAt-1000;
        if(now()>=browserDeadline)throw Error('Artifact verification deadline elapsed');
        let lease;
        try{lease=await artifactStore.stageDownload(operation.parameters.artifact_id);}
        catch(error){const failure=downloadStorageFailure(error);if(failure)return refuse(failure);throw error;}
        Object.assign(attempt,{lease,deadline:shutdownDeadline??Math.min(now()+60000,browserDeadline)});
        try {signal?.throwIfAborted();await remember(attempt,'download_prepared');signal?.throwIfAborted();
          if((duringShutdown||deadlineAt!==undefined)&&now()>=attempt.deadline)throw Error('Artifact verification deadline elapsed');}
        catch(error){await lease.release();throw error;}
        let code;
        try {signal?.throwIfAborted();code=buildDownload({...options,download_path:lease.path,deadline_at:attempt.deadline});}
        catch(error){await lease.release();throw error;}
        operation.verification=attempt;pending=operation;observations.clear();
        const receipt=receiptOptions(operation,verificationId,'artifact.download',signature);
        let raw;
        try {
          const dispatched=withBrowserReceipt(`(${code})(page)`,receipt);
          onDispatched?.();
          const timeout=duringShutdown?shutdownDeadline-now():Math.min(65000,(deadlineAt??Infinity)-now());
          raw=await execute(dispatched,{timeout:Math.max(1,timeout)});
        } catch(error) {
          try{await onRecord({phase:'artifact_download_transport_failed',operation_id:verificationId,
            cause:operationFailureDiagnostic(error,{downloadCause:true,redactor})});}catch{}
          operation.transportUncertain=true;operation.cleanupConfirmed=false;
          attempt.outcome=failed(attempt,'BROWSER_CALL_UNCERTAIN','Inspect the original upload before any repeated download');
          await remember(attempt,'download_transport_uncertain',attempt.outcome);
          return structuredClone(attempt.outcome);
        }
        return structuredClone(await finishArtifactVerification(operation,attempt,raw));
      } finally {running=false;}
    },
    preflightDeliveredArtifact(artifact,snapshot) {
      if(!artifactVerificationExtensions.test(artifact?.name??''))throw Object.assign(Error('Server-copy verification supports admitted CSV/TSV/TXT/XLS/XLSX/LGD/DB/JSON/WSDL/XSD/XSL/XSLT/XML files; no upload was submitted'),{code:'ARTIFACT_VERIFICATION_UNSUPPORTED'});
      if(snapshot)makeArtifactDiscoveryDownloadCode({artifact,snapshot},{download:browserArtifactDownload,reveal:browserArtifactReveal});
    },
    uploadDeliveredArtifact:options=>runtime.upload({...options,decideConflicts:true}),
    verifyDeliveredArtifact:options=>runtime.verifyArtifact({...options,discover:true,compareExisting:true}),
    // Private entry point for the node.apply shell (03). No new public MCP
    // action: the graph phase shares this runtime's gate, IDs and journal.
    async runNodeTarget(request,{operationId,signal,resume=false,actionKey='node.target.internal',blocks}={}) {
      signal?.throwIfAborted();checkId(operationId);validateNodeTargetRequest(request);
      if(running)throw new Error('Another Dock action is still running');
      const signature=fingerprint('node.target.internal',request);
      if(auxiliary.has(operationId))throw new Error('Operation ID conflicts with a recovery or UI operation');
      let operation=operations.get(operationId);
      if(operation&&operation.signature!==signature)throw new Error('operation_id was already used with different parameters');
      if(pending&&pending!==operation)throw new Error('Another Dock operation remains pending');
      if(operation&&!resume){await inspectTarget(operation);return {...structuredClone(operation.outcome),output:{...structuredClone(operation.outcome.output),replayed:operation.outcome.status==='SUCCEEDED'}};}
      if(resume){
        if(!operation||pending!==operation)throw new Error('Resume requires the original pending node target');
        await inspectTarget(operation);
        if(!pending)return structuredClone(operation.outcome);
        if(operation.targetPhase.pending||!operation.cleanupConfirmed)throw new Error('Inspect must verify the pending effect and cleanup before resume');
        if((operation.resumeAttempts??0)>=3)throw new Error('Node target resume budget exhausted');
        operation.resumeAttempts=(operation.resumeAttempts??0)+1;
      }
      running=true;
      try{
        if(!operation){operation={id:operationId,signature,parameters:structuredClone(request),action:{action_key:actionKey,capability:'node.target.internal',revision:'1'}};
          operation.nodeTargetAdapter=targetAdapter(operation);
          operation.checkpoint={workflow_ref:request.workflow_ref,document_id:request.document_id};
        }
        await closeClientError(operation,{moment:'start',fresh:true});signal?.throwIfAborted();
        operation.deadline=now()+60000;
        await remember(operation,resume?'node_target_resume_prepared':'prepared');signal?.throwIfAborted();
        if(protectOperation)operation.endProtection??=await protectOperation(operationId);
        operations.set(operation.id,operation);pending=operation;observations.clear();
        const result=await prepareNodeTarget({request:operation.parameters,operation,adapter:operation.nodeTargetAdapter,record:nodeTargetRecord,signal,now,blocks});
        // A settled child receipt is needed even after cancellation. Never infer
        // cleanup from a model summary or release the gate on transport timeout.
        result.cleanup_complete=!operation.targetPhase?.pending || operation.targetPhase.pending.receipt?.cleanup_complete===true;
        const outcome=nodeTargetOutcome(operation,result);operation.outcome=outcome;operation.cleanupConfirmed=outcome.cleanup_complete;
        try{await remember(operation,'completed',outcome);}catch(error){operation.outcome=failed(operation,'EVIDENCE_WRITE_FAILED',String(error.message));return operation.outcome;}
        if(result.status!=='AMBIGUOUS'&&operation.cleanupConfirmed)settlePending(operation);
        return structuredClone(outcome);
      }finally{running=false;}
    },
    // Public deletion of one node of the prepared workflow. It reuses the
    // journaled node target phase; a busy session refuses before any gesture.
    async deleteNode(args,{signal}={}) {
      signal?.throwIfAborted();checkId(args.operation_id);
      const request={document_id:args.document_id,workflow_ref:args.workflow_ref,
        target:{kind:'delete',ref:args.node,...(args.label!==undefined?{label:args.label}:{})},inputs:[]};
      validateNodeTargetRequest(request);
      const {outcome,settled,operation}=await runTargetTool({id:args.operation_id,request,actionKey:'node.delete',signal,refused:'Nothing was deleted'});
      if(outcome.phase==='preconditions')return settled(outcome);
      const result=outcome.output??{};
      const deleted=result.deleted_node;
      // LAB-1904: a deleted REST leaves its connection reference on the graph.
      // Name it only when no other REST still uses it in the final graph.
      const finalGraph=operation?.targetPhase?.final_graph;
      const unused=outcome.status==='SUCCEEDED'&&deleted?.type==='integration.rest_request'&&finalGraph
        ?[...new Set((result.removed_service_links??[]).map(e=>e.source))].filter(id=>finalGraph.nodes.some(n=>n.ref.node_id===id&&n.type==='bg-vendor-icon-restclientconnection')
          &&!(finalGraph.rest_connection_links??[]).some(e=>e.source===id||e.target===id)&&!finalGraph.links.some(e=>e.source===id||e.target===id)):[];
      return settled({...outcome,output:{node:null,package_saved:false,
        warnings:outcome.status==='SUCCEEDED'&&deleted?['Deleted node '+JSON.stringify(deleted.label)+' ('+deleted.type+') with '
          +(result.removed_links.length+result.removed_variable_links.length+result.removed_service_links.length)
          +' own link(s); other nodes and links are unchanged. The package is not saved: use package.save_checkpoint.',
          ...unused.map(id=>'Its connection reference '+JSON.stringify(finalGraph.nodes.find(n=>n.ref.node_id===id).label)+' ('+id+') is now unused by any REST. '
            +'When this REST was replaced, delete that reference too with dock_node_delete (NodeRef only, no label).')]
          :outcome.status==='NOT_APPLIED'?['Nothing was deleted: '+String(result.error??'precondition refused')]:[],
        ...(deleted?{output:{status:'deleted'},deleted_node:deleted}:{})}},
        outcome.status==='SUCCEEDED'?null:outcome.status==='NOT_APPLIED'
          ?{tool:'dock_node_delete',instruction:'Nothing was deleted. Read the reason: observe the graph again, correct the node ref or label, or wait until the node is idle, then ask once more with a NEW operation_id. If it is refused again, go on without the deletion and name the node to the user.'}
          :{tool:'dock_node_delete',instruction:'Deletion is unresolved. Repeat dock_node_delete with the SAME operation_id and arguments to reconcile; never start a new deletion of this node.'});
    },
    // Finished nodes of the prepared workflow become one named submodel, on the same journaled target phase as a deletion.
    async groupNodes(args,{signal}={}) {
      signal?.throwIfAborted();checkId(args.operation_id);
      const request={document_id:args.document_id,workflow_ref:args.workflow_ref,target:{kind:'group',refs:args.nodes,label:args.label},inputs:[]};
      validateNodeTargetRequest(request);
      const {outcome,settled}=await runTargetTool({id:args.operation_id,request,actionKey:'node.group',signal,refused:'Nothing was collapsed',blocks:regrouped(args)});
      if(outcome.phase==='preconditions')return settled(outcome);
      const {node,nodes,ports,closed_outputs,recalculation,message,error}=outcome.output??{};
      if(outcome.status==='SUCCEEDED')return settled({...outcome,output:{node:node.ref,package_saved:false,output:{status:'grouped',block:{label:node.label,nodes,ports,...(closed_outputs.length?{closed_outputs}:{}),recalculation}},
        warnings:['The nodes were moved, not rebuilt: their identifiers, their links to each other and every link to the rest of the scenario were checked. Loginom dropped the results of the submodel and of everything below it. The package is not saved: use package.save_checkpoint.',
          ...(message?['Loginom showed a message: '+message]:[]),
          ...(closed_outputs.length?['These outputs had no consumer and can only be opened inside the submodel: '+closed_outputs.map(o=>'«'+o.label+'», output '+o.output).join(', ')+'.']:[])]}},
        {instruction:'If more blocks are to be collapsed, do that first. '+calculateAfter(recalculation)});
      return settled({...outcome,output:{node:null,package_saved:false,warnings:outcome.status==='NOT_APPLIED'?['Nothing was collapsed: '+String(error??'precondition refused')]:[]}},
        outcome.status==='NOT_APPLIED'&&!/^Graph gesture refused before effect|^Loginom did not collapse/.test(String(error))?{tool:'dock_node_group',instruction:'Nothing was collapsed. Correct the choice of nodes as the reason says and ask once more with a NEW operation_id. If it is refused again, leave these nodes as they are and name the reason to the user.'}
          :outcome.status==='NOT_APPLIED'?{tool:'dock_node_group',instruction:'Nothing was collapsed, and the choice of nodes is not the reason. Ask once more with a NEW operation_id. If it is refused again, leave these nodes as they are and name the reason to the user.'}
          :outcome.status==='FAILED'?{tool:'dock_workspace_observe',instruction:'The scenario has changed, but not as asked: read the reason, observe the graph and repair what it names. Do not collapse these nodes again. If it cannot be repaired, tell the user; an agent copy can be opened again from its last save.'}
          :{tool:'dock_node_group',instruction:'The collapse is unresolved. Repeat dock_node_group with the SAME operation_id and arguments to reconcile; never start a new one for these nodes.'});
    },
    // The reverse: one submodel is expanded by the same button, and its nodes return to the scenario.
    async ungroupNode(args,{signal}={}) {
      signal?.throwIfAborted();checkId(args.operation_id);
      const request={document_id:args.document_id,workflow_ref:args.workflow_ref,target:{kind:'ungroup',ref:args.node,label:args.label},inputs:[]};
      validateNodeTargetRequest(request);
      const {outcome,settled}=await runTargetTool({id:args.operation_id,request,actionKey:'node.ungroup',signal,refused:'Nothing was expanded',blocks:regrouped(args)});
      if(outcome.phase==='preconditions')return settled(outcome);
      const {label,nodes,recalculation,message,error}=outcome.output??{};
      if(outcome.status==='SUCCEEDED')return settled({...outcome,output:{node:null,package_saved:false,output:{status:'ungrouped',block:{label,nodes,recalculation}},
        warnings:['The submodel is gone and its nodes are in the scenario again, with the same identifiers and settings; every link was checked. Loginom dropped their results and those of everything below. The package is not saved: use package.save_checkpoint.',
          ...(message?['Loginom showed a message: '+message]:[])]}},
        {instruction:'If more submodels are to be collapsed or expanded, do that first. '+calculateAfter(recalculation)});
      return settled({...outcome,output:{node:null,package_saved:false,warnings:outcome.status==='NOT_APPLIED'?['Nothing was expanded: '+String(error??'precondition refused')]:[]}},
        outcome.status==='NOT_APPLIED'?{tool:'dock_node_ungroup',instruction:'Nothing was expanded. Correct what the reason names and ask once more with a NEW operation_id. If it is refused again, leave the submodel as it is and name the reason to the user.'}
          :outcome.status==='FAILED'?{tool:'dock_workspace_observe',instruction:'The scenario has changed, but not as asked: read the reason, observe the graph and repair what it names. If it cannot be repaired, tell the user; an agent copy can be opened again from its last save.'}
          :{tool:'dock_node_ungroup',instruction:'The expansion is unresolved. Repeat dock_node_ungroup with the SAME operation_id and arguments to reconcile; never start a new one for this submodel.'});
    },
    // Host-only until the complete real drivers pass admission. All child
    // phases own the same runtime gate; they cannot re-enter public run/act.
    async runNodeApply(request,{signal,stopSignal,resume=false,scanReceipt}={}) {
      request=structuredClone(request);
      signal?.throwIfAborted();
      const operationId=request.operation_id;
      checkId(operationId);
      const positionsBefore=explicitPositions;
      if(request.target?.position!==undefined)explicitPositions=true;
      let operation=operations.get(operationId);
      const {handler}=validateNodeApplyRequest(request,nodeApplyHandlers,{fresh:!operation&&!resume});
      const addOnly=request.mode===NODE_ADD_ONLY_MODE;
      // beta-stabilize 1a: a link removal is graph-only like add_only, and so is a caption-only rename. Type drivers,
      // their source preflights and the node wizard are never involved.
      const graphOnly=addOnly||request.remove_inputs?.length>0||captionOnlyRename(request);
      if(!graphOnly&&typeof nodeApplyDriverFactory!=='function')throw new Error('Local node drivers are not installed');
      if(running)throw new Error('Another Dock action is still running');
      const signature=fingerprint('node.apply',{request,handler_revision:handler.revision,...(handler.output_wizard==='separate'?{output_wizard:'separate'}:{})});
      if(auxiliary.has(operationId))throw new Error('Operation ID conflicts with a recovery or UI operation');
      if(operation&&operation.signature!==signature)throw new Error('operation_id was already used with different parameters or handler');
      if(pending&&pending!==operation)throw new Error('Another Dock operation remains pending');
      if(resume&&operation?.retainedDraftChanged)throw Error(editedDraftAdvice);
      if(operation&&!resume)return inspectApply(operation);
      if(resume&&operation?.nodeApply?.pending?.phase==='input_mapping'&&operation.nodeApplyDrivers?.recoverInputMapping){
        running=true;
        try{
          await reconcileInputMappingPhase({operation,readReceipt:ref=>readReceipt(operation,ref),record:onRecord,now,signal});
          operation.inputMappingRecovery=null;
        }catch(error){
          operation.inputMappingRecovery={available:false,phase:'input_mapping',reason:String(error.message).slice(0,1000)};
          operation.outcome=nodeApplyOutcome(operation,{...operation.outcome.output,status:'AMBIGUOUS',
            cleanup_complete:operation.nodeApply.cleanup_complete,pending_phase:operation.nodeApply.pending?.phase??null,
            error:{code:'INPUT_MAPPING_RECOVERY_UNVERIFIED',message:operation.inputMappingRecovery.reason}});
          await remember(operation,'recovery_unverified',operation.outcome);return structuredClone(operation.outcome);
        }finally{running=false;}
      }
      if(resume&&operation?.nodeApply?.pending?.phase==='output_mapping'&&operation.nodeApplyDrivers?.recoverOutputMapping){
        running=true;
        try{
          await reconcileOutputMappingPhase({operation,readReceipt:ref=>readReceipt(operation,ref),record:onRecord,now,signal});
          operation.outputMappingRecovery=null;
        }catch(error){
          operation.outputMappingRecovery={available:false,phase:'output_mapping',reason:String(error.message).slice(0,1000)};
          operation.outcome=nodeApplyOutcome(operation,{...operation.outcome.output,status:'AMBIGUOUS',
            cleanup_complete:operation.nodeApply.cleanup_complete,pending_phase:operation.nodeApply.pending?.phase??null,
            error:{code:'OUTPUT_MAPPING_RECOVERY_UNVERIFIED',message:operation.outputMappingRecovery.reason}});
          await remember(operation,'recovery_unverified',operation.outcome);return structuredClone(operation.outcome);
        }finally{running=false;}
      }
      if(resume&&['workflow','target'].includes(operation?.nodeApply?.pending?.phase))await inspectApply(operation);
      if(resume&&nodeResumeBlocked(operation))throw new Error(nodeResumeRefusal);
      const admissionDeadline=operation?.deadline??now()+request.budgets.total_ms;
      const starting=operation??{id:operationId,checkpoint:{document_id:request.document_id}};
      await closeClientErrorBetween(starting,'start',signal);
      const nodeHistory=()=>[...operations.values()].map((o,sequence)=>({o,sequence})).filter(({o})=>o!==operation&&o.action.capability==='node.apply')
        .map(({o,sequence})=>structuredClone({sequence,request:o.parameters,outcome:o.outcome,cleanup_confirmed:o.cleanupConfirmed,
          source:o.nodeApply?.phases.find(p=>p.phase==='source')?.value?.source,scan_receipt:o.scanReceipt}));
      let admissionSources=null,admissionFailure=null,admissionUncertainty=null;
      const checkExcelDestination=request.target.type==='exports.excel'&&getStorageBinding()?.document_id===request.document_id;
      if(!operation&&!graphOnly&&(serverDownloads||checkExcelDestination)){
        const proofs=new Map(),deadline=Math.min(admissionDeadline,now()+request.budgets.configure_ms);
        const prove=async(ref,soapSource=false)=>{
          if(!proofs.has(ref)){
            // Restore Files before claiming the node gate. Compare the old
            // witness; a new reference from navigation cannot approve drift.
            const source=currentSource(ref);
            const proof=await runtime.serverDownload({operation_id:randomUUID(),path:source.path},'dock_storage_source',
              {signal,sourceOperation:operationId,deadlineAt:deadline,soapSource,consume:state=>serverSources.resolve(ref,{status:'SUCCEEDED',output:state})});
            proofs.set(ref,proof);
          }
          return proofs.get(ref);
        };
        const resolve=async(ref,receipt=scanReceipt,soapSource=false)=>serverDownloads.bind(await prove(ref,soapSource),receipt);
        try{
          if(checkExcelDestination){
            const proof=await preflightExcelExportDestination(request,async path=>{
              const result=await runtime.serverDownload({operation_id:randomUUID(),path},null,
                {signal,sourceOperation:operationId,deadlineAt:deadline,exportDestination:true});
              return result.status==='SUCCEEDED'?result.output:null;
            });
            if(proof)await onRecord({operation_id:operationId,phase:'excel_export_destination_preflight_completed',proof});
          }
          if(serverDownloads){
            const history=nodeHistory();
            if(request.finish==='execute'&&history.some(e=>e.request.parameters?.source_switch)){
              const {verifyDeferredTextImportSources}=await import('./text-import-node.mjs');
              await verifyDeferredTextImportSources(request,history,resolve);
            }
            if(request.parameters.source?.kind==='storage')await resolve(request.parameters.source.server_source_ref);
            // D28: a Done switch to a delivered file needs its native Files row. Read it here, like a storage
            // source, rather than in whatever view is active at the source phase (after a wizard: the graph).
            if(request.target.type==='imports.text'&&request.finish==='done'&&request.parameters.source_switch
              &&request.parameters.source&&request.parameters.source.kind!=='storage'&&typeof request.parameters.settings?.source?.source_path==='string')
              await prove(serverSources.referenceForPath(request.parameters.settings.source.source_path));
            if(['imports.text','imports.excel'].includes(request.target.type)&&request.parameters.source?.kind==='verified_sources')
              for(const source of request.parameters.source.sources)if(source.kind==='storage')await resolve(source.server_source_ref);
            if(request.target.type==='integration.soap_request'){
              const c=request.parameters.soap?.connection;
              for(const source of [c?.wsdl,c?.reserve_wsdl?.source,c?.wsdl_xslt?.source])
                if(source?.kind==='file'&&source.source?.kind==='storage')await resolve(source.source.server_source_ref,undefined,true);
            }
          }
        }catch(error){
          if(running||pending&&pending.id!==error.storageNavigationOperationId)throw error;
          if(error.storageNavigationOperationId){
            // Carry the original gesture ledger into the unresolved source
            // phase. No second gesture can settle it.
            admissionUncertainty={error,deadline,child:pending};
          }else{
            error.nodePhaseRefusal??={phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
            admissionFailure=error;
          }
        }
        admissionSources=proofs;
      }
      running=true;
      try {
        if(!operation){
          operation={id:operationId,signature,parameters:request,scanReceipt:structuredClone(scanReceipt),nativeErrorRedactor:redactor,
            action:{action_key:'node.apply',capability:'node.apply',revision:request.contract_revision},
            checkpoint:{document_id:request.document_id,workflow_ref:request.workflow_ref},deadline:admissionDeadline,
            ...(starting.clientErrors?{clientErrors:starting.clientErrors}:{})};
          if(nodeOutputRedactor)operation.nodeOutputWitnesses=new Map();
          if(admissionUncertainty?.child){
            const child=admissionUncertainty.child;
            operation.lastReceipt=child.lastReceipt;
            operation.storageAdmissionChild=child;
            operation.transportUncertain=child.transportUncertain===true;
          }
          // Private attestation of the existing session gate, including cleanup.
          operation.exclusiveNodeExecution=()=>running===true&&pending===operation;
          // While the step still runs, the wizard it opened holds only its own draft unless a person reached the window
          // since the step began. An unknown answer leaves an open wizard to the person, as before.
          operation.startedAt??=Date.now();
          if(retainedWorkspace)operation.releaseOwnDraft=async release=>{
            if(operation.agentDraft)return release();
            if(await personTouched?.(operation.startedAt)!==false){
              operation.draftNotOwned=true;
              try{return await release();}finally{delete operation.draftNotOwned;}
            }
            operation.agentDraft=true;
            try{return await release();}
            catch(error){delete operation.agentDraft;throw error;}
          };
          if(retainedWorkspace)operation.requireReleaseDraft=()=>{
            if(operation.agentDraft||operation.releaseDraftKey&&!operation.retainedDraftChanged)return;
            // Nothing shows that a person edited it either: the later inspection compares the draft and decides.
            if(operation.draftNotOwned)throw Error(editedDraftAdvice);
            markEditedDraft(operation.id,'release_wizard_snapshot');
            throw Error(editedDraftAdvice);
          };
          // A procedure whose own configuration changed around its last gesture
          // refuses the snapshot taken after that gesture.
          if(retainedWorkspace)operation.refuseRetainedDraft=check=>markEditedDraft(operation.id,check);
          operation.nodeTargetAdapter=targetAdapter(operation);
          operation.packageEpoch??=packageEpoch;
          // Configured since this package was opened, so Loginom knows its fields without a run. A new caption, a dropped link and
          // Close configure nothing; Save As that reopened the package brought everything back as saved.
          const configuredHere=matches=>{
            let configured=false;
            for(const done of operations.values()){
              const step=done.nodeApply,request=step?.request;
              if(done.outcome?.output?.reopened===true)configured=false;
              else if(done!==operation&&done.packageEpoch===operation.packageEpoch&&done.outcome?.status==='SUCCEEDED'&&step?.node&&matches(step)
                &&request.finish!=='close'&&!request.remove_inputs?.length&&!captionOnlyRename(request)
                &&![NODE_READ_MODE,NODE_ADD_ONLY_MODE].includes(request.mode))configured=true;
            }
            return configured;
          };
          operation.configuredHere=id=>configuredHere(step=>step.node.node_id===id);
          operation.submodelConfiguredHere=()=>configuredHere(step=>step.request.target.type==='control.supernode');
          // Only trusted host code supplies drivers, never a tool request.
          // Internal node readers return both typed action outcomes and plain
          // native observations. The real bridge accepts typed envelopes only;
          // unwrap their value locally, preserving the driver's original data.
          const executeNodeScript=async(code,{fillOperationId,inputCloseOperationId,...options}={})=>{
            const wrap=script=>'async page => {const base={action_key:"node.apply.transport",action_revision:"1",operation_id:'+JSON.stringify(operation.id)+',phase:"transport",effect_possible:true,trace:[]};try{return {...base,status:"SUCCEEDED",error:null,output:{value:await ('+script+')(page)}};}catch(error){return {...base,status:"FAILED",cleanup_complete:false,output:{},error:{code:"NODE_APPLY_TRANSPORT",message:String(error.message).slice(0,500)}};}}';
            const reference=operation.lastReceipt;
            if(fillOperationId&&filterConfigure(operation)&&reference?.id===fillOperationId&&reference.action_key==='ui.act'){
              // The bridge invokes this fallback only when the native guard
              // stops before calling the gesture. A lost browser reply remains uncertain.
              const refusal={status:'NOT_APPLIED',action_key:'ui.act',action_revision:'1',operation_id:fillOperationId,
                phase:'preconditions',effect_possible:false,cleanup_complete:true,output:{},trace:[],
                error:{code:'LOGINOM_RECONNECT_PENDING',message:'The original Loginom session is still reconnecting. The filter value was not sent.'}};
              options.onPendingReconnect=wrap(withBrowserReceipt('('+JSON.stringify(refusal)+')',{receipt_namespace:receiptNamespace,
                receipt_id:reference.id,receipt_signature:reference.signature,operation_id:reference.operation_id}));
            }
            let result;
            const runId=randomUUID(),gesture=!!reference&&code.includes(JSON.stringify(reference.id))?reference:undefined;
            let answered=false;
            try{
              const response=await connection.during(()=>execute(wrap(code),{...options,runId}));
              answered=true;if(!operation.transportUncertain)delete operation.lostCalls;
              if(response.status!=='SUCCEEDED')throw new Error(response.error?.message??'Node driver transport failed');
              result=response.output.value;
            }catch(error){
              // What the unanswered call was, for its release: one that never started, or one that the page may still finish.
              if(!answered)(operation.lostCalls??=[]).push({id:runId,gesture,notStarted:error?.notStarted===true});
              const target=operation.targetPhase;
              if(!inputCloseOperationId||reference?.id!==inputCloseOperationId||reference.action_key!=='ui.act'
                ||request.target.kind!=='existing'||!target?.last_graph||target.baseline)throw error;
              // Look up this Close before the procedure treats its transport as uncertain.
              operation.preflightCloseReceipt=reference;
              const state=await readReceipt(operation,reference,signal,operation.deadline).catch(()=>null);
              signal?.throwIfAborted();
              if(state?.state!=='completed')throw error;
              result=state.receipt;
            }
            if(result?.operation_id===reference?.id&&result?.action_key===reference?.action_key){
              if(['RETAINED_DRAFT_CHANGED','RETAINED_STEP_CHANGED'].includes(result?.error?.code)){
                if(operation.releaseDraftKey)markEditedDraft(operation.id,'release_gesture_guard');
                operation.retainedContinuation?.refuseDraft();
              }else if(result?.effect_possible===true)delete operation.retainedContinuation;
            }
            return result;
          };
          operation.nodeApplyDrivers=graphOnly?{
            verifySource:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
            verifyContinuation:async state=>state.target_reconciled===true,
          }:nodeApplyDriverFactory({operation,execute:executeNodeScript,onRecord,now,artifactStore,scanReceipt,
            resolveStorageSource:async(ref,receipt=scanReceipt)=>{
              const source=admissionSources?.get(ref)??await inspectServerSource(ref,{signal,deadline:operation.deadline});
              return serverDownloads?serverDownloads.bind(source,receipt):source;
            },
            isBoundFileInput:path=>{
              if(!/\.(csv|tsv|txt|xlsx|lgd)$/i.test(path))return false;
              try{requireStorageDestination(path,getStorageBinding()?.directories,'inputs');return true;}
              catch{return false;}
            },
            resolveBoundFileSource:path=>{
              // Hand the original native Files witness to this one Import
              // request. Its later graph preflight must not navigate Files or
              // inspect an inactive storage view while holding the node gate.
              const entry=[...auxiliary.values()].findLast(e=>e.signature==='storage.source:'+path);
              if(!['imports.text','imports.excel'].includes(request.target.type)||entry?.outcome?.status!=='SUCCEEDED'||!entry?.sourceObservation
                ||entry.boundImportOperation&&entry.boundImportOperation!==operation.id)
                throw Error('BINDING_SOURCE_UNVERIFIED: observe the current input file with dock_storage_source before Execute');
              const ref=entry.outcome.output.source.server_source_ref;
              const laterUpload=[...operations.values()].slice(entry.sourceSequence).some(o=>o.action.capability==='artifact.upload'&&o.parameters.destination===path
                &&!(o.outcome?.status==='NOT_APPLIED'&&o.outcome.effect_possible===false));
              if(laterUpload||serverSources.referenceForPath(path)!==ref)throw Error('BINDING_SOURCE_UNVERIFIED: input file witness changed');
              const source=serverSources.resolve(ref,{status:'SUCCEEDED',output:entry.sourceObservation});
              if(source.document_id!==request.document_id)throw Error('BINDING_SOURCE_UNVERIFIED: file document changed');
              entry.boundImportOperation=operation.id;return source;
            },
            resolveDeliveredSource:path=>admissionSources?.get(serverSources.referenceForPath(path))
              ??inspectServerSource(serverSources.referenceForPath(path),{signal,deadline:operation.deadline}),
            verifySourceSwitchSave:id=>{
              const saved=operations.get(id),outcome=saved?.outcome;
              if(!saved||saved.action.action_key!=='package.save_checkpoint'||outcome?.status!=='SUCCEEDED'
                ||saved.cleanupConfirmed!==true||outcome.output?.save_completed!==true
                ||!outcome.output.workflow_continuations?.some(c=>c.document_id===operation.parameters.document_id
                  &&c.workflow_ref.workflow_id===operation.parameters.workflow_ref.workflow_id))
                throw Error('Full source switch requires a completed package.save_checkpoint receipt for this prepared workflow');
              return {operation_id:id,package_path:outcome.output.package_ref.path};
            },
            receiptOptions:(id,key,signature)=>receiptOptions(operation,id,key,signature),
            readReceipt:reference=>readReceipt(operation,reference),
            nodeHistory,
            uploadHistory:()=>({complete:true,records:[...operations.values()].map((o,sequence)=>({o,sequence})).filter(({o})=>o.action.capability==='artifact.upload')
              .map(({o,sequence})=>structuredClone({sequence,operation_id:o.id,destination:o.parameters.destination,artifact:o.checkpoint.artifact,outcome:o.outcome,cleanup_confirmed:o.cleanupConfirmed===true,transport_uncertain:o.transportUncertain===true}))}),
            exclusiveNodeOperation:()=>running===true&&pending===operation&&operation.nodeApply?.pending?.phase==='read',
            verifiedUploads:()=>[...operations.values()].filter(o=>o.action.capability==='artifact.upload'
              && o.outcome?.status==='SUCCEEDED'&&o.cleanupConfirmed===true)
              .map(o=>structuredClone({operation_id:o.id,artifact:o.checkpoint.artifact,outcome:o.outcome}))});
          for(const name of graphOnly?[]:['verifySource','mapPorts','openWizard','finish','waitExecution','readOutput','verifyContinuation'])
            if(typeof operation.nodeApplyDrivers?.[name]!=='function')throw new Error('Local node driver missing: '+name);
          // Reuse the accepted graph driver directly, under this operation ID.
          const originalContinuation=operation.nodeApplyDrivers.verifyContinuation;
          const originalSource=operation.nodeApplyDrivers.verifySource;
          operation.nodeApplyDrivers={...operation.nodeApplyDrivers,
            noteSchemaSettingsChange:ctx=>operation.nodeTargetAdapter.noteSchemaSettingsChange?.(ctx.node,ctx.deadline),
            ...(request.target.type==='variables.user'&&typeof operation.nodeTargetAdapter.needsWorkflowActivation==='function'?{
              needsWorkflowActivation:ctx=>operation.nodeTargetAdapter.needsWorkflowActivation(
                {document_id:request.document_id,workflow_ref:request.workflow_ref},ctx)}:{}),
            verifySource:async(...args)=>{
              try{if(admissionFailure)throw admissionFailure;return await originalSource(...args);}
              // Admission observations are valid for this initial source phase
              // only. Resume/continuation must obtain fresh native evidence.
              finally{admissionSources=null;admissionFailure=null;}
            },
            verifyContinuation:async(state,ctx)=>{
              if(state.target_reconciled && !state.phases.some(p=>p.phase==='target')){
                const {graph}=validateNodeApplyRequest(state.request,nodeApplyHandlers);
                await inspectNodeTarget({request:graph,operation,adapter:operation.nodeTargetAdapter,
                  record:nodeTargetRecord,deadline:Math.min(state.deadline,state.configure_deadline,now()+15000)});
              }
              if(state.phases.at(-1)?.phase!=='workflow')return originalContinuation(state,ctx);
              if(state.pending||state.node||state.cleanup_complete!==true||state.phases.length!==2
                ||state.phases[0].phase!=='source'||now()>=Math.min(state.deadline,state.configure_deadline)
                ||typeof operation.nodeTargetAdapter.verifyWorkflow!=='function')return false;
              const current=await operation.nodeTargetAdapter.verifyWorkflow(
                {document_id:request.document_id,workflow_ref:request.workflow_ref},
                {...ctx,deadline:Math.min(state.deadline,state.configure_deadline,now()+15000)});
              if(current?.status!=='SUCCEEDED'||current.verified!==true||current.cleanup_complete!==true
                ||current.effect_possible!==false||current.document_id!==request.document_id
                ||fingerprint('workflow',current.workflow_ref)!==fingerprint('workflow',request.workflow_ref))return false;
              const source=await operation.nodeApplyDrivers.verifySource(request.parameters,
                {...ctx,operation_id:operation.id,document_id:request.document_id,workflow_ref:request.workflow_ref,
                  deadline:Math.min(state.deadline,state.configure_deadline)});
              const verified=fingerprint('source',source)===fingerprint('source',state.phases[0].value);
              await onRecord({operation_id:operation.id,action_key:'node.apply',action_revision:request.contract_revision,
                phase:'node_continuation_checked',boundary:'workflow',verified,current,source});
              return verified;
            },
            ...(typeof operation.nodeTargetAdapter.activateWorkflow==='function'?{activateWorkflow:ctx=>operation.nodeTargetAdapter.activateWorkflow(
              {document_id:request.document_id,workflow_ref:request.workflow_ref},ctx)}:{}),prepareTarget:async(graph,ctx)=>{
            const overallDeadline=operation.deadline;operation.deadline=ctx.deadline;
            let result,preflight;
            const sourcePreflight=async()=>{
              if(operation.nodeApplyDrivers.beforeTarget){
                const current=await operation.nodeTargetAdapter.verifyWorkflow({document_id:graph.document_id,workflow_ref:graph.workflow_ref},ctx);
                if(current?.status!=='SUCCEEDED'||current.verified!==true||current.cleanup_complete!==true
                  ||current.effect_possible!==false||current.document_id!==graph.document_id
                  ||JSON.stringify(current.workflow_ref)!==JSON.stringify(graph.workflow_ref))throw Error('Workflow ownership changed before node preflight');
                // Bind the freshly reopened native graph before a schema
                // preflight reads its source port. Workflow activation alone
                // does not establish the embedded node-context identity.
                const existingRead=request.mode===NODE_READ_MODE&&request.parameters.execution_policy==='existing';
                if(existingRead)preflight=await operation.nodeApplyDrivers.beforeTarget(ctx);
                const sourceGraph=await operation.nodeTargetAdapter.observe(graph,ctx.deadline,ctx.signal);
                if(sourceGraph?.complete!==true||sourceGraph.document_id!==graph.document_id
                  ||JSON.stringify(sourceGraph.workflow_ref)!==JSON.stringify(graph.workflow_ref))
                  throw Error('Complete owned graph required before node preflight');
                if(!existingRead){
                  operation.sourceCheck={graph:structuredClone(sourceGraph),steps:new Set()};
                  try{preflight=await operation.nodeApplyDrivers.beforeTarget(ctx);}
                  catch(error){await settleRefusedCheck(operation,error,ctx);throw error;}
                }
              }
            };
            try{
              const checkpointPreflight=(graph.target.kind==='new'&&['transform.cross_table','transform.calculator','preprocessing.data_recovery'].includes(graph.target.type)
                ||graph.target.kind==='existing'&&['transform.union_data','transform.col_union_data','transform.enrich_data',
                  'transform.replace_columns','transform.join_data','transform.ungroup_data'].includes(graph.target.type))
                &&!operation.targetPhase?.baseline&&typeof operation.nodeApplyDrivers.beforeTarget==='function';
              if(!checkpointPreflight)await sourcePreflight();
              // D44: a preflight may restate a link the graph already holds, so the target verifies it as if requested.
              const targetRequest=preflight?.target_inputs||preflight?.target_variable_inputs?{...graph,
                ...(preflight.target_inputs?{inputs:preflight.target_inputs}:{}),
                ...(preflight.target_variable_inputs?{variable_inputs:preflight.target_variable_inputs}:{})}:graph;
              result=await prepareNodeTarget({request:targetRequest,operation,adapter:operation.nodeTargetAdapter,
                record:onRecord,signal:ctx.signal,now,...(checkpointPreflight?{beforeTarget:async()=>{
                  await sourcePreflight();
                  if(preflight?.target_inputs||preflight?.target_variable_inputs)throw Error('Checkpointed source preflight cannot replace target inputs');
                }}:{})});
              // The layout did not keep the place named for this new node (D74), so it does not hold the draft's layout either.
              const named=targetRequest.target.kind==='new'&&targetRequest.target.position,placed=operation.targetPhase?.newPosition;
              if(named&&placed&&(placed.x!==named.x||placed.y!==named.y))explicitPositions=positionsBefore;
              const drawn=operation.targetPhase;
              if(drawn?.final_graph&&drawn.receipts.some(e=>e.kind==='connect'&&runsBackward(drawn.final_graph,e.parameters.edge)))backwardLinks=true;
              const checkpoint=operation.targetPhase?.final_graph,nodeId=result.node?.ref?.node_id;
              if(result.status==='SUCCEEDED'&&!result.replayed&&request.finish==='execute'&&operation.nodeOutputWitnesses
                &&checkpoint?.links.filter(link=>link.target===nodeId).length===1&&ctx.deadline-now()>2000){
                const observed=await operation.nodeTargetAdapter.observeInputLink?.(targetRequest,nodeId,now()+2000).catch(()=>undefined);
                if(observed?.input_link){
                  const {input_link,...observedGraph}=observed;
                  if(sameDomainGraph(checkpoint,observedGraph))operation.nodeInputLink=input_link;
                }
              }
            }finally{operation.deadline=overallDeadline;}
            if(result.status!=='SUCCEEDED'){
              const error=Object.assign(new Error(result.error??'Node target is not verified'),{code:result.error_code});
              if(result.status==='AMBIGUOUS'&&result.cleanup_complete===true&&!operation.targetPhase?.pending&&error.message.startsWith('Graph gesture refused before effect'))error.refusedStep=true;
              if(result.status==='FAILED'&&result.cleanup_complete===true&&operation.targetPhase?.move_mismatch&&!operation.targetPhase.pending)
                error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,
                  settings_unchanged:true,verification:'node_move_position_mismatch'};
              if(result.status==='NOT_APPLIED' && result.partial_effect===false && result.cleanup_complete===true
                && operation.targetPhase?.effect_possible===false && !operation.targetPhase?.pending){
                if(preflight?.effect_possible!==true)
                  error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
                else if(preflight.verified===true&&preflight.cleanup_complete===true&&preflight.settings_changed===false
                  &&typeof operation.nodeApplyDrivers.refuseUnappliedTarget==='function')
                  await operation.nodeApplyDrivers.refuseUnappliedTarget(ctx,error.message);
                else if(preflight.verified===true && preflight.cleanup_complete===true && preflight.settings_changed===false
                  && ['missing_values_preflight_completed','crosstable_preflight_completed'].includes(preflight.target_refusal?.verification))
                  // Source inspection has a known activity effect, but no
                  // target gesture was applied. Preserve that effect and use
                  // the existing verified-refusal path instead of stranding
                  // a clean operation behind the uncertainty gate.
                  error.nodePhaseRefusal=structuredClone(preflight.target_refusal);
              }
              throw error;
            }
            return {verified:true,cleanup_complete:!operation.targetPhase?.pending,
              effect_possible:operation.targetPhase?.effect_possible===true||preflight?.effect_possible===true,
              node:result.node.ref,target:result};
          }};
        }
        await remember(operation,resume?'node_apply_resume_prepared':'prepared');
        if(!admissionUncertainty)signal?.throwIfAborted();
        if(protectOperation)operation.endProtection??=await protectOperation(operationId);
        operations.set(operation.id,operation);pending=operation;observations.clear();
        let result;
        operation.stopSignal=stopSignal;
        try{result=await applyNode({request,operation,handlers:nodeApplyHandlers,drivers:operation.nodeApplyDrivers,
          record:onRecord,signal,stopSignal,now,resume,releaseStoppedTarget:()=>earlyRelease(operation,signal)?.(),deadlineAt:admissionDeadline,admissionUncertainty,
          nextReceiptSequence:receiptSequence?.next});}
        catch(error){
          // Keep the claimed ID even if the first phase could not be started.
          // A reused ID must never silently acquire a different request.
          result={operation_id:operation.id,status:operation.nodeApply?'AMBIGUOUS':'NOT_APPLIED',
            phases:(operation.nodeApply?.phases??[]).map(({value,...phase})=>structuredClone(phase)),
            node:structuredClone(operation.nodeApply?.node??null),
            execution:structuredClone(operation.nodeApply?.execution??{status:'not_requested',execution_id:null}),
            output:structuredClone(operation.nodeApply?.output??{status:'not_refreshed',evidence_ref:null,ports:[]}),package_saved:false,warnings:[],
            effect_possible:operation.nodeApply?.effect_possible===true,
            cleanup_complete:operation.nodeApply?operation.nodeApply.cleanup_complete===true:true,
            pending_phase:operation.nodeApply?.pending?.phase??null,
            error:{code:'NODE_APPLY_STOPPED',message:String(error.message).slice(0,1000)}};
        }finally{delete operation.stopSignal;}
        result=await withConnectionLoss(result,operation.id);
        operation.outcome=nodeApplyOutcome(operation,result);operation.cleanupConfirmed=result.cleanup_complete===true;
        try{await remember(operation,'completed',operation.outcome);}
        catch(error){
          // Failure to journal delivery must retain the configured node, accepted
          // phases and execution identity. Inspect can redeliver the durable
          // node checkpoint; neither an empty output nor another run is needed.
          operation.outcome=nodeApplyOutcome(operation,{...result,status:result.effect_possible?'AMBIGUOUS':'NOT_APPLIED',
            error:{code:'EVIDENCE_WRITE_FAILED',message:String(error.message).slice(0,1000)}});
          return structuredClone(operation.outcome);
        }
        if(result.status!=='AMBIGUOUS'&&operation.cleanupConfirmed)settlePending(operation);
        // T4: an unconfirmed export download is offered to browser recovery first;
        // the plain save-and-report continuation stays available as the alternative.
        const exported=exportRecoveryTrigger(operation);
        if(exported&&operation.outcome.output)operation.outcome.output.next_step={...browserRecoveryNext(operation,exported),
          alternative_next_step:operation.outcome.output.next_step??null};
        return structuredClone(operation.outcome);
      }finally{running=false;}
    },
    async run(actionKey, parameters, { signal, operationId, deadlineAt, quitPackage, sharedPackageDestination } = {}) {
      signal?.throwIfAborted();
      // Host-only ceiling: preflight and evidence writes consume the caller's
      // original budget. No new full action allowance at mutation admission.
      if (deadlineAt !== undefined && (!Number.isSafeInteger(deadlineAt) || deadlineAt <= now()))
        throw new Error('Action parent deadline must be a future safe integer');
      const action = find(actionKey);
      validateActionParameters(action.input_schema, parameters);
      if (quitPackage !== undefined && (actionKey !== 'package.save_checkpoint'
        || typeof quitPackage?.documentId !== 'string' || !quitPackage.documentId
        || !Number.isSafeInteger(quitPackage.packageId) || quitPackage.packageId < 1
        || (quitPackage.path === null ? parameters.conflict_policy !== 'fail' : quitPackage.path !== parameters.path)))
        throw Error('Invalid quit Save target');
      if (operationId !== undefined && (typeof operationId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(operationId))) {
        throw new Error('operation_id must be a stable identifier with at most 128 characters');
      }
      if (running) throw new Error('Another Dock action is still running');
      const bindings = [quitPackage, sharedPackageDestination].filter(Boolean);
      const signature = fingerprint(actionKey, bindings.length ? [parameters, ...bindings] : parameters);
      if (operationId && auxiliary.has(operationId)) throw new Error('Operation ID conflicts with a recovery or UI operation');
      if (operationId && operations.has(operationId) && operations.get(operationId).signature !== signature) {
        throw new Error('operation_id was already used with different parameters');
      }
      if (operationId && operations.has(operationId) && operations.get(operationId).parentDeadline !== deadlineAt)
        throw new Error('operation_id was already used with a different parent deadline');
      // inspectApply сам захватывает шлюз только на время своих фазовых чтений;
      // под чужим захватом он принял бы этот вызов за активную операцию.
      if (pending?.action.capability === 'node.apply') {
        const reconciled = await inspectApply(pending);
        if (pending || (operationId && operationId === reconciled.operation_id)) return reconciled;
        if (running) throw new Error('Another Dock action is still running');
      }
      running = true;
      try {
        if (pending) {
          const reconciled = await reconcilePending();
          if (pending || (operationId && operationId === reconciled.operation_id) || signature === operations.get(reconciled.operation_id)?.signature) return reconciled;
        }
        if (operationId && operations.has(operationId)) {
          const previous = operations.get(operationId);
          if (previous.signature !== signature) throw new Error('operation_id was already used with different parameters');
          return structuredClone(previous.outcome);
        }
        const operation = { id: operationId ?? randomUUID(), action, signature, parameters: structuredClone(parameters),
          ...(quitPackage ? { quitPackage: structuredClone(quitPackage) } : {}),
          ...(sharedPackageDestination && {sharedPackageDestination}),
          ...(deadlineAt !== undefined ? {parentDeadline: deadlineAt, deadline: Math.min(deadlineAt, now() + action.timeout_ms)} : {}) };
        if (deadlineAt !== undefined && now() >= operation.deadline) throw new Error('Action parent deadline expired');
        // A Save of the person's own window, which outlives the steps, starts like any other step.
        if (retainedWorkspace && isSaveAction(actionKey)) await closeClientError(operation, { moment: 'start', fresh: true });
        signal?.throwIfAborted();
        let prepared;
        try { prepared = await invoke(operation, 'prepare', { signal }); }
        catch (error) { return failed(operation, 'PREFLIGHT_FAILED', String(error?.message ?? error).slice(0, 1000), 'FAILED'); }
        if (prepared.status !== 'NOT_APPLIED' || prepared.phase !== 'prepared' || !prepared.checkpoint?.workflow_ref) return prepared;
        operation.checkpoint = prepared.checkpoint;
        signal?.throwIfAborted();
        operation.deadline ??= now() + action.timeout_ms;
        await remember(operation, 'prepared');
        signal?.throwIfAborted();
        if (deadlineAt !== undefined && now() >= operation.deadline) throw new Error('Action parent deadline expired before mutation');
        if(protectOperation&&['package.save_as','package.save_checkpoint'].includes(actionKey)){
          operation.endProtection=await protectOperation(operation.id);
          if(signal?.aborted||now()>=operation.deadline){
            operation.endProtection();
            signal?.throwIfAborted();
            throw Error('Save deadline expired before mutation');
          }
        }
        operations.set(operation.id, operation);
        pending = operation;
        observations.clear();
        let outcome;
        try {
          // Keep the browser gate until the bounded mutation reports completion,
          // even when its caller cancels. Cancellation never frees a live action.
          outcome = await invoke(operation, 'apply', { stopSignal: signal });
        } catch (error) {
          operation.transportUncertain = true;
          outcome = failed(operation, 'BROWSER_CALL_UNCERTAIN', String(error?.message ?? error).slice(0, 1000));
        }
        if (operation.clientErrors) outcome = { ...outcome, output: withClientErrors(operation, outcome.output) };
        operation.outcome = outcome;
        operation.cleanupConfirmed = outcome.cleanup_complete === true;
        try { await remember(operation, 'completed', outcome); }
        catch (error) {
          operation.outcome = failed(operation, 'EVIDENCE_WRITE_FAILED', String(error?.message ?? error).slice(0, 1000));
          return operation.outcome;
        }
        if (outcome.status !== 'AMBIGUOUS' && operation.cleanupConfirmed) settlePending(operation);
        return outcome;
      } finally { running = false; }
    },
  });
  const largeReceipts=new Map();
  const largeTasks=new Map();
  const delivery=createArtifactDelivery({runtime,artifactStore,record:onRecord,now,
    admit:(id,signature)=>{
      if(!allowCandidate||!artifactStore)throw Error('Artifact delivery requires an authorized candidate session');
      if(nodeJobs.busy||running||pending)throw Error('Resolve the pending Dock operation before delivery');
      if(operations.has(id)||auxiliary.has(id)||operations.has(id+':upload')||auxiliary.has(id+':verify'))
        throw Error('Artifact delivery ID conflicts with an existing operation');
      auxiliary.set(id,{signature:'delivery:'+signature});
    },admitResume:(uploadId,resumeId,signature,checkpoint)=>{
      if(!allowCandidate||!artifactStore)throw Error('Delivery resume requires an authorized candidate session');
      if(nodeJobs.busy||running||pending&&pending.id!==uploadId)throw Error('Another Dock operation prevents delivery resume');
      if(checkpoint?.preUpload){
        if(pending||operations.has(uploadId)||!auxiliary.get(checkpoint.deliveryId)?.signature?.startsWith('delivery:'))
          throw Error('Pre-upload continuation lacks a settled original delivery');
      }else if(operations.get(uploadId)?.action.capability!=='artifact.upload')throw Error('Original upload is absent from this session');
      if(operations.has(resumeId)||auxiliary.has(resumeId))throw Error('Resume ID conflicts with an existing operation');
      auxiliary.set(resumeId,{signature:'delivery-resume:'+signature});
    }});
  // Internal delivery calls retain the original runtime methods. The returned
  // facade prevents a second caller from changing UI between transfer stages.
  const readOnly=new Set(['describe','requestFailure','nodeApplyStatus','nodeApplyWorkflow','savedGraphBefore','savedVersion','savedVersionRelease','nodeReadPlan','nodeApplyPlan','saveNodeLabels','waitNodeApply','nodeOutputInput']);
  const nodeControls=new Set([...readOnly,'startNodeApply','startNodeRead','cancelNodeApply','stopNodeApply','deleteNode','groupNodes','ungroupNode']);
  const exposed=Object.fromEntries(Object.entries(runtime).map(([name,value])=>[name,typeof value!=='function'||readOnly.has(name)?value:
    (...args)=>{
      if((storageNavigating||serverDownloads?.unsettled)&&!['serverDownload','cleanupServerCache'].includes(name)){
        const error=Error('Server download retains the browser; use download status/wait/cancel');
        if(value.constructor.name==='AsyncFunction')return Promise.reject(error);throw error;
      }
      if(pending?.storageDownloadNavigation&&!['serverDownload','cleanupServerCache','inspect','observe','recover'].includes(name)){
        const error=Error('Inspect and resolve the pending download navigation before further Dock actions');
        if(value.constructor.name==='AsyncFunction')return Promise.reject(error);throw error;
      }
      if(leased&&!readOnly.has(name)){const error=Error('Browser recovery holds the page; finish or stop it before further Dock actions');
        if(value.constructor.name==='AsyncFunction')return Promise.reject(error);throw error;}
      if(delivery.busy||delivery.blocksMutations){const error=Error('Artifact delivery is in progress or uncertain');
        if(value.constructor.name==='AsyncFunction')return Promise.reject(error);throw error;}
      if((nodeJobs.busy||sourceReads.busy||sourceReads.unsettled)&&!nodeControls.has(name)){const error=Error('A background node operation is running');
        if(value.constructor.name==='AsyncFunction')return Promise.reject(error);throw error;}
      return value(...args);
    }]));
  return Object.freeze({...exposed,...browserRecoveryApi,
    nodeFeedFacts:id=>{
      const admission={verificationRequest:nodeJobs.verificationRequest(id),readSelection:nodeJobs.readSelection(id)};
      const operation=operations.get(id),state=operation?.nodeApply;
      const observed=state?.phases.find(phase=>phase.phase==='target')?.value?.target?.node;
      if(!observed||observed.ref?.node_id!==state.node?.node_id)return admission;
      const finish=state.phases.find(phase=>phase.phase==='finish')?.value;
      const label=finish?.node_label??observed.label;
      const request=state.request;
      const kind=request.mode===NODE_READ_MODE?'read':request.mode==='add_only'?'add':request.finish==='execute'
        ?observed.type?.startsWith('exports.')?'export':'execute'
        :request.finish==='done'?'configure':undefined;
      return {...admission,node:{ref:observed.ref,label,type:observed.type},kind,configuration:operation.outcome?.output?.configuration,
        launchedExecutionId:finish?.mode==='execute'?finish.execution_id:undefined,
        executionWindow:receiptSequence&&{runtimeId:receiptSequence.id,documentId:observed.ref.document_id,
          startSequence:state.execution_started,confirmedSequence:state.execution_confirmed}};
    },
    // Host lifecycle cleanup must bypass the user mutation facade. A retained
    // node/recovery gate still blocks package cleanup; it cannot block draining
    // the owned worker or removing its private local download cache.
    closeNodeOperations:()=>nodeJobs.close(),
    // An operation that stopped without an outcome and holds the window.
    stoppedOperation,settleQuietStep,
    disownDraft,markEditedDraft,settleEditedDraft,isEditedDraft:id=>!!operations.get(id)?.retainedDraftChanged,isAgentDraft:id=>operations.get(id)?.agentDraft===true,
    manualGraphEditObserved:id=>operations.get(id)?.targetPhase?.manualEditObserved===true,
    stepReceipt:id=>operations.get(id)?.outcome,
    stepReboundScope:id=>operations.get(id)?.reboundScope,
    stepContinuationWindow(id){
      const state=pending?.nodeApply,ref=pending?.lastReceipt;
      if(pending?.id!==id||!state?.node||ref?.action_key!=='ui.act'||pending.transportUncertain)return;
      const advice=dockRecoveryAdvice(pending);
      if(!advice.internal_resume_available&&!advice.next_steps.some(next=>next.tool==='dock_node_resume'))return;
      return {binding:{document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node},
        reference:{key:receiptNamespace+'/'+ref.id,id:ref.id,signature:ref.signature}};
    },
    async checkStepContinuation(id,signal,checkedGraph){
      const operation=pending;
      if(operation?.id!==id||running||nodeJobs.busy)return;
      const state=operation.nodeApply;
      if(!state)return;
      const phase=state.pending?.phase;
      const expiresAt=Math.min(state.deadline,state.configure_deadline??Infinity,state.pending?.deadline??Infinity);
      if(now()>=expiresAt)return;
      const graphConflict=phase==='target'&&operation.outcome?.error?.code==='NODE_GRAPH_CONFLICT';
      const drivers=operation.nodeApplyDrivers;
      const mapping=phase==='input_mapping'&&typeof drivers?.inspectInputMapping==='function'
        ||phase==='output_mapping'&&typeof drivers?.inspectOutputMapping==='function';
      if(graphConflict||mapping)await inspectApply(operation,signal,{graphConflict,checkedGraph,expiresAt});
      else if(state.target_reconciled&&!phase&&!state.node&&operation.targetPhase){
        running=true;
        try{
          const {graph}=validateNodeApplyRequest(state.request,nodeApplyHandlers);
          const result=await inspectNodeTarget({request:graph,operation,adapter:operation.nodeTargetAdapter,
            record:nodeTargetRecord,deadline:Math.min(expiresAt,now()+8000),signal,
            graphConflict:operation.targetPhase.graph_conflict_reconciled===true,checkedGraph});
          if(result.resume_available!==true&&result.status!=='SUCCEEDED')return;
        }finally{running=false;}
      }
      signal?.throwIfAborted();
      const current=operation.outcome;
      // The step guard admits exactly the continuation that inspection offers.
      // Resume reverifies its phase receipt and may still refuse before any effect.
      const advice=dockRecoveryAdvice(operation);
      const offered=advice.internal_resume_available===true||advice.next_steps.some(next=>next.tool==='dock_node_resume');
      if(pending===operation&&now()<expiresAt&&(current?.error?.code==='NODE_PHASE_RECOVERED'&&current.cleanup_complete===true
        ||offered))return {receipt:current,expiresAt};
    },
    stepCheckBusy:()=>!!(running||nodeJobs.busy||leased||storageNavigating||serverDownloads?.unsettled||delivery.unsettled||sourceReads.unsettled),
    async settleUnappliedStep(id,graph,{signal,deadline}){
      const operation=pending;
      if(operation?.id!==id||running||nodeJobs.busy||operation.transportUncertain)return false;
      const target=operation.targetPhase,effect=target?.pending,state=operation.nodeApply;
      if(state?.target_preflight_effect_possible===true)return false;
      // The workflow activation can have an acknowledged UI effect. Here the
      // target stopped before preparing any graph gesture, with its cleanup proved.
      const preCreateConflict=operation.outcome?.error?.code==='NODE_GRAPH_CONFLICT'
        &&state?.pending?.phase==='target'&&state.cleanup_complete===true&&state.request.target.kind==='new'
        &&state.phases.every(phase=>phase.effect_possible===false||phase.phase==='workflow')
        &&target?.baseline&&!target.effect_possible&&!effect&&!target.targetId&&!target.receipts.length
        &&!sameObservedNodeGraph(graph,target.baseline);
      if(!preCreateConflict&&(!effect||target.receipts.length
        ||state&&(state.pending?.phase!=='target'||state.phases.some(p=>p.effect_possible!==false))
        ||!sameDomainGraph(effect.before,graph)))return false;
      running=true;
      try{
        let after;
        if(preCreateConflict){
          const proof=await releaseNodeTarget({operation,adapter:operation.nodeTargetAdapter,
            record:nodeTargetRecord,readReceipt:ref=>readReceipt(operation,ref),deadline,signal,now,checkedPreCreateGraph:graph});
          if(proof.target_state!=='not_created')return false;
          after=proof.graph;
        }else{
          // Inspect the exact native receipt. An equal graph alone cannot disprove a write.
          const result=await operation.nodeTargetAdapter.reconcile(effect,graph,deadline,signal);
          const receipt=normalizeGraphRefusal(effect,result?.receipt);
          if(result?.completed!==true||result.cleanup_complete!==true||receipt?.status!=='NOT_APPLIED'
            ||receipt.effect_possible!==false)return false;
          const request=state?validateNodeApplyRequest(state.request,nodeApplyHandlers).graph:operation.parameters;
          after=await operation.nodeTargetAdapter.observe(request,deadline,signal);
          signal?.throwIfAborted();
          if(!after.interaction_ready||!sameDomainGraph(graph,after))return false;
        }
        const outcome={...operation.outcome,status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,phase:'checked',
          error:{code:'NODE_WRITE_NOT_APPLIED',message:preCreateConflict
            ?'The original step stopped before creating the node.':'The original graph gesture was confirmed not applied.'}};
        if(state)outcome.output={...outcome.output,status:outcome.status,effect_possible:false,cleanup_complete:true,pending_phase:null,error:outcome.error};
        await remember(operation,'reconciled_without_effect',outcome);
        target.pending=null;target.effect_possible=false;target.last_graph=after;
        if(state)Object.assign(state,{pending:null,effect_possible:false,cleanup_complete:true,result:outcome.output});
        operation.outcome=outcome;operation.cleanupConfirmed=true;
        if(nodeJobs.has(id))nodeJobs.settle(id,outcome);
        settlePending(operation);
        return true;
      }finally{running=false;}
    },
    cleanupServerCache:runtime.cleanupServerCache,
    // Retained ambiguous jobs are active recovery work even while no worker is
    // running. Keep the same host lease so the next model turn can use the
    // explicitly bounded status/resume tools instead of dead-ending in global
    // recovery mode.
    hasActiveWork:()=>!!(storageNavigating||serverDownloads?.unsettled||running||pending||leased||nodeJobs.unsettled||delivery.unsettled||sourceReads.unsettled),
    knowsWriteOperation: id => operations.has(id) || auxiliary.has(id) || nodeJobs.has(id),
    hasUnconfirmedNodeOutputCleanup:()=>nodeOutputCleanupUnconfirmed!==undefined,
    async recheckNodeOutputCleanup(){
      const receipt=nodeOutputCleanupUnconfirmed;
      if(receipt&&await nodePortOutputCleanupConfirmed(nodeOutputPages(),receipt))nodeOutputCleanupUnconfirmed=undefined;
      return nodeOutputCleanupUnconfirmed===undefined;
    },
    hasUnsettledWork:()=>!!(storageNavigating||serverDownloads?.unsettled||running||pending||leased||nodeJobs.unsettled||delivery.unsettled||sourceReads.unsettled),
    deliverArtifact:(request,options)=>delivery.deliver(request,options),
    deliverPackageArtifact:(request,options)=>delivery.deliver(request,{...options,packageUpload:true}),
    resumeArtifactDelivery:(request,options)=>delivery.resume(request,options),
    artifactDeliveryStatus:id=>delivery.status(id),
    cancelArtifactDelivery:id=>delivery.cancel(id),
    cancelArtifactDeliveries:()=>delivery.interrupt(),
    closeArtifactDeliveries:options=>delivery.close(options)});
}

import {journalCopy} from './execution-journal.mjs';
import {makeLoopConfigureCode,makeLoopInspectCode,makeLoopVendorCode} from './loop-procedure.mjs';
import {makeVariablesReplaceConfigureCode} from './variables-replace-procedure.mjs';
import {makeConditionConfigureCode} from './control-condition-procedure.mjs';
import {makeVariablesColumnUnionContextCode} from './variables-coluniondatavar-context.mjs';
import {makeSupernodeContextCode} from './supernode-context.mjs';
import {makeSupernodeConfigureCode} from './supernode-procedure.mjs';
import {makeVariablesCalculatorContextCode} from './variables-calculator-context.mjs';
import {makeVariablesCalculatorConfigureCode} from './variables-calculator-procedure.mjs';
import {makeVariablePortMappingCode,makeVariablePortCancelCode} from './variable-port-mapping.mjs';
import {readQualityPortOutput} from './quality-moda.mjs';
import {makeColUnionContextCode} from './col-union-context.mjs';
import {makeCoarseClassesContextCode} from './coarse-classes-context.mjs';
import {makeAssnRulesContextCode} from './assn-rules-context.mjs';
import {makeBinningContextCode} from './binning-context.mjs';
import {makeSamplingContextCode} from './sampling-context.mjs';
import {makeLogRegressionContextCode} from './log-regression-context.mjs';
import {makeLinRegressionContextCode} from './linregression-context.mjs';
import {makeAutoCorrelationContextCode} from './auto-correlation-context.mjs';
import {makeCorrAnalysisContextCode} from './corr-analysis-context.mjs';
import {makePythonContextCode} from './python-context.mjs';
import {makePythonColumnsCode} from './python-columns.mjs';
import {makeElimOutlierContextCode} from './elim-outlier-context.mjs';
import {makeFactorAnalysisContextCode} from './factor-analysis-context.mjs';
import {makeClusteringContextCode} from './clustering-context.mjs';
import {observeLinkGraph,readGraph} from './node-target-browser.mjs';
import {NODE_TYPES} from './node-contracts.mjs';
import {isPreparedNodeCut,showCutNode} from './node-graph-selection.mjs';
import {revealPreparedGraphNode,revealNodePlacement,nodePlacementViewport,nodePlacementPoint,samePlacementGraph} from './node-placement.mjs';
import {makeJavascriptOutputPreviewCode} from './javascript-output-preview.mjs';
import {makeCrossTableContextCode} from './crosstable-context.mjs';
import {makeCrossTableVariablesCode,makeCrossTableBindingsCode,makeUserVariablesSnapshotCode,makeUserVariablesConfigureCode} from './crosstable-variables.mjs';
import {makeNodeProcessControlCode} from './node-process-control.mjs';
import {makeReplacementContextCode} from './replacement-context.mjs';
import {makeSmoothingContextCode} from './smoothing-context.mjs';
import {makeSlidingWindowContextCode} from './sliding-window-context.mjs';
import {makeDateTimeContextCode} from './date-time-context.mjs';
import {makeMissingValuesContextCode} from './missing-values-context.mjs';
import {makeCollapseContextCode} from './collapse-context.mjs';
import { createHash } from 'node:crypto';
import {makeVariablesColumnUnionConfigureCode} from './variables-column-union-procedure.mjs';
import { makeWorkspaceUiCode, validateNodeUiAction, makeBlockingWindowDiagnosticCode } from './workspace-ui.mjs';
import {validatePreparedNodeContext} from './node-context.mjs';
import {makeNodeMappingContextCode} from './node-mapping-context.mjs';
import {makeNodePreviewSchemaCode} from './node-preview-schema.mjs';
import {makeVariablesToTableContextCode} from './variables-vartodata-context.mjs';
import {makeSortingContextCode} from './sorting-context.mjs';
import {makeEnrichContextCode} from './enrich-context.mjs';
import {makeUnionContextCode} from './union-context.mjs';
import {makeUngroupContextCode} from './ungroup-context.mjs';
import {makeJoinContextCode} from './join-context.mjs';
import {makeFilterContextCode,nameFilterVariables} from './filter-context.mjs';
import {controlVariableMapping} from './variable-binding-parameters.mjs';
import {makeDuplicatesContextCode} from './duplicates-context.mjs';
import {makeReformContextCode} from './reform-context.mjs';
import {makeGroupingContextCode} from './grouping-context.mjs';
import {makeDataToVarContextCode} from './variables-datatovar-context.mjs';
import {makeCalculatorContextCode} from './calculator-context.mjs';
import {makeJavascriptSchemaContextCode} from './javascript-schema-context.mjs';
import {makePreparedOutputPortOpenCode,makePreparedInputPortOpenCode,makePreparedInputPortReconcileCode,makeImportVariableInputReleaseCode} from './node-port-open.mjs';
import {makeNodeProcessContextCode} from './node-process-context.mjs';
import {makeNodeOutputContextCode,makeTreeWizardContextCode} from './node-output-context.mjs';
import {captureExecutionBaseline,failedExecutionChildError,identifyNewExecution,selectFailedExecutionChild,verifyFailedExecution} from './node-execution-evidence.mjs';
import {nativeErrorText} from './node-failure.mjs';
import {answerClientError,clientErrorNote,lastKnownScheme,sameScheme} from './client-error-window.mjs';
import {makeNodeVariableOutputCode,makeBuiltinVariablesPreviewCode,makeNodePortOutputCode} from './node-port-output.mjs';
import {makeExcelSourceReadCode} from './imports-excel-procedure.mjs';
import {makeNodeTableContextCode} from './node-table-context.mjs';
import {boundWizardCloseConfirmation,wizardCloseDialogOwner,wizardCloseBinding,boundInputMappingConflict,boundNativeError} from './node-wizard-close.mjs';
import {boundWizardDeactivationConfirmation,wizardDeactivationDialogOwner,boundOpeningNotice} from './node-wizard-open.mjs';
import {isUnchangedTransformExecution} from './node-read-contract.mjs';
const boundWizardConfirmation=(...args)=>boundWizardCloseConfirmation(...args)||boundWizardDeactivationConfirmation(...args)||boundInputMappingConflict(...args)||boundNativeError(...args)||boundOpeningNotice(...args);
// A person finds the window by what is written in it.
const windowWords=snapshot=>(snapshot?.windows??[]).filter(w=>w.status==='observed'&&(w.text||w.title)).map(w=>'«'+(w.text||w.title).slice(0,200)+'»'
  +(w.buttons?.length?' with the buttons '+w.buttons.map(b=>'«'+b+'»').join(', '):'')).join('; ');
const wizardConfirmationOwner=(...args)=>wizardCloseDialogOwner(...args)||wizardDeactivationDialogOwner(...args);

export class NodeReadinessTimeout extends Error {
  constructor(condition,unread='') {
    super('Node procedure readiness timeout: '+condition+'; no mutation was authorized'+(unread&&'; could not read '+unread));
    this.name='NodeReadinessTimeout';this.condition=condition;
  }
}

// The field searches of node procedures scroll a grid by a fixed 350 or 400 pixels. A short window shows only a few of its
// rows, so such a step jumps over the wanted one back and forth. Never scroll further than the rows visible now.
export function withinVisibleRows(state,action) {
  if(action.verb!=='scroll'||![350,400].includes(Math.abs(action.delta_y)))return action;
  const elements=state.ui?.elements??[],owner=elements.find(e=>e.ref===action.ref)?.scroll?.ref;
  const tops=elements.filter(e=>owner&&e.scroll?.ref===owner&&e.interaction?.state==='point_observed'&&Number.isFinite(e.bounding_box?.y))
    .map(e=>e.bounding_box.y);
  if(!tops.length)return action;
  const span=Math.max(24,Math.floor(Math.max(...tops)-Math.min(...tops)));
  return Math.abs(action.delta_y)<=span?action:{...action,delta_y:Math.sign(action.delta_y)*span};
}

export class NodeProcedureStepError extends Error {
  constructor(receipt) {
    super(receipt?.error?.code==='WIZARD_PAGE_REFUSED'?receipt.error.message
      :'Node procedure step did not confirm completion; inspect before retry'
      +(typeof receipt?.error?.message==='string'?': '+receipt.error.message.slice(0,500):''));
    this.name = 'NodeProcedureStepError';
    this.receipt = structuredClone(receipt);
  }
}

// Остаток бюджета наблюдения бывает короче самого чтения; обрезанный до него
// таймаут выдаёт исчерпание ожидания за потерю транспорта.
const MIN_OBSERVATION_READ_MS = 5000;
const OUTPUT_SETTLEMENT_READ_MS = 35000;

const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

// Private transport for fixed, client-pinned node procedures. No recipes, UI
// selectors or step arrays are accepted from the caller. The enclosing action
// runtime owns its mutation gate for the whole procedure, including observations.
export function createNodeProcedure({ operation, execute, record, wrapMutation, onLaunch,
  targetOrigin, targetBuild, settleReportedErrorToast = false, now = Date.now, monotonicNow = now === Date.now ? () => performance.now() : now, maxSteps = 96, signal, preparedNodeContext,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let sequence = 0;
  const nextStep=()=>{sequence++;return operation.nodeStepSequence=(operation.nodeStepSequence??0)+1;};
  let snapshot = null;
  let lastPreparedStep = null;
  // Bounded identities of prepared gestures. A recovery reads their own
  // browser receipts; the log never authorizes a gesture by itself.
  const preparedSteps = [];
  let preparedStepsTrimmed = false;
  let evidenceSnapshot = null;
  let snapshotTableDialog = null;
  let snapshotWizardConfirmation = null;
  // Regions of this node's page that a scan refused as too large.
  const tooLarge = new Set();
  // A launch of the prepared node was sent: its process may be under way and the console repaints.
  let launchIssued = false;
  let executionBaseline,launchEvidence,ownedErrorToast,reportedErrorToast;
  let launchConsoleControl;
  const rememberConsoleControl = state => {
    if(launchIssued||!preparedNodeContext||state.prepared_node_context?.surface!=='graph')return;
    const buttons=state.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar;btnProgress');
    if(buttons.length===1&&buttons[0].ref&&buttons[0].signature&&buttons[0].enabled===true
      &&buttons[0].allowed_actions.includes('click'))
      launchConsoleControl={ref:buttons[0].ref,signature:structuredClone(buttons[0].signature)};
  };
  if(preparedNodeContext)validatePreparedNodeContext(preparedNodeContext);
  const boundOptions=preparedNodeContext?{prepared_node_context:structuredClone(preparedNodeContext)}:{};
  let uiContext=preparedNodeContext?null:operation.checkpoint;
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const checkBudget = () => {
    signal?.throwIfAborted();
    if (sequence >= maxSteps || now() >= operation.deadline) {
      throw new Error('Node procedure budget exhausted; inspect the partial result');
    }
  };
  const entry = (phase, details) => record({ operation_id: operation.id,
    action_key: operation.action.action_key, action_revision: operation.action.revision,
    phase, internal_provenance: 'client_node_procedure_v1', ...details });
  const noteTargetPreflightEffect = () => {
    const state=operation.nodeApply;
    if(state?.pending?.phase==='target')state.target_preflight_effect_possible=true;
  };
  const allowedDialog=(d,dialog)=>dialog && d.identity?.anchor_tid===dialog.table.table_tid+';ModalWindow_Browse'+(dialog.kind==='format'?'Format':'Filter');
  const allowedOutputEditor=(dialog,state)=>['output_mapping','input_mapping'].includes(state.wizard?.stage)
    &&state.wizard.column_parameters?.status==='observed'&&state.wizard.column_parameters.portal_bound===true
    &&state.wizard.column_parameters.root_tid===(state.wizard.stage==='input_mapping'?'EditTuneColumnDefForm':'EditColumnDefForm')
    &&state.wizard.column_parameters.selected_column?.status==='observed'
    &&dialog.ref===state.wizard.column_parameters.root_ref&&dialog.identity?.anchor_tid===state.wizard.column_parameters.root_tid;
  const allowedExpressionEditor=(dialog,state)=>state.wizard?.stage==='calculator'
    &&state.wizard.expression_parameters?.status==='observed'&&state.wizard.expression_selection?.status==='observed'
    &&state.wizard.expression_parameters.selected_expression?.tid===state.wizard.root_tid+';CalcDataWizard;colExpressionName_'+state.wizard.expression_selection.name
    &&dialog.ref===state.wizard.expression_parameters.root_ref&&dialog.identity?.anchor_tid===state.wizard.root_tid+';ExprDataEditForm';
  const allowedFactorEditor=(dialog,state)=>state.wizard?.stage==='grouping'
    &&state.wizard.factor_editor?.status==='rendered_factor_options'
    &&state.wizard.factor_editor.selected_field?.status==='rendered_selected'
    &&dialog.ref===state.wizard.factor_editor.dialog_ref
    &&dialog.identity?.anchor_tid===state.wizard.root_tid+';FactorEditDialog';
  const allowedDataToVarFactorEditor=(dialog,state)=>{
    const native=state.node_datatovar,editor=state.wizard?.factor_editor,selected=native?.selections?.selected;
    return state.wizard?.stage==='datatovar'&&native?.verified===true&&native.inventory_complete===true
      &&native.node_context?.verified===true&&['document_id','workflow_id','node_id'].every(k=>native.node_context[k]===state.prepared_node_context?.[k])
      &&editor?.status==='rendered_factor_options'&&editor.selected_field?.status==='rendered_selected'
      &&selected?.length===1&&native.fields?.filter(f=>f.record_id===selected[0]&&f.name===editor.selected_field.field_key&&f.role==='selected').length===1
      &&dialog.ref===editor.dialog_ref&&dialog.identity?.anchor_tid===state.wizard.root_tid+';FactorEditDialog';
  };
  const allowedSamplingFactorEditor=(dialog,state)=>{
    const n=state.node_sampling,field=n?.bias_fields?.rows?.filter(r=>r.selected),category=n?.bias?.rows?.filter(r=>r.selected);
    return ['sampling','data_partition'].includes(state.wizard?.stage)&&n?.kind===state.wizard.stage
      &&n.verified===true&&n.inventory_complete===true&&n.method==='Отбор со смещением'
      &&n.node_context?.verified===true&&n.bias_fields?.verified===true&&n.bias?.verified===true
      &&field?.length===1&&typeof field[0].values.Name==='string'&&category?.length===1
      &&typeof category[0].values.Value==='string'&&Number.isFinite(category[0].values.Factor)
      &&category[0].values.Factor>=0&&category[0].values.Factor<=1
      &&dialog.identity?.anchor_tid===state.wizard.root_tid+';FactorEditDialog';
  };
  // A second, hidden preview window in the page (that of the scenario around a submodel) leaves the shown one without a unique
  // name in the observation. Its own Close button then tells which dialog it is.
  const previewDialog=(dialog,state,root)=>dialog.identity?.anchor_tid===root||dialog.identity?.anchor_tid===null
    &&state.ui.elements?.filter(e=>e.tid===root+';p.h;close'&&e.signature?.dialog_ref===dialog.ref).length===1;
  const allowedPreview=(dialog,state)=>state.node_preview_schema?.verified===true
    &&previewDialog(dialog,state,state.node_preview_schema.root_tid)
    &&state.node_preview_schema.node_id===preparedNodeContext?.node.node_id;
  const allowedCalculatorPreview=(dialog,state)=>state.prepared_node_context?.surface==='wizard'
    &&state.wizard?.stage==='calculator'&&state.wizard.calculator_preview?.status==='observed'
    &&dialog.ref===state.wizard.calculator_preview.root_ref
    &&dialog.identity?.anchor_tid===state.wizard.root_tid+';CalcPreviewForm';
  const pendingPreviewDialog=(dialog,state)=>{
    const root=preparedNodeContext?.workflow_ref.prefix+';ModelForm;PreviewWindow';
    return !!preparedNodeContext&&state.prepared_node_context?.surface==='graph'
      &&state.node_preview_schema?.verified===false&&previewDialog(dialog,state,root)
      &&state.ui.masks?.some(m=>m.kind==='busy'&&m.dialog_ref===dialog.ref
        &&[root+';PreviewForm',root+';PreviewForm;DataSetForm'].includes(m.target_tid));
  };
  const allowedReformEditor=(dialog,state)=>state.wizard?.stage==='field_parameters'
    &&state.wizard.reform_parameters?.status==='observed'&&state.wizard.reform_parameters.portal_bound===true
    &&state.wizard.reform_parameters.selected_column?.status==='observed'
    &&dialog.ref===state.wizard.reform_parameters.root_ref&&dialog.identity?.anchor_tid===state.wizard.reform_parameters.root_tid;
  const allowedFilterEditor=(dialog,state)=>state.wizard?.stage==='row_filter'&&state.node_filter?.verified===true
    &&state.node_filter.dialogs?.length===1&&state.node_filter.dialogs[0].root_tid===dialog.identity?.anchor_tid;
  const allowedMissingValuesEditor=(dialog,state)=>state.wizard?.stage==='missing_values'
    &&state.node_missing_values?.verified===true&&state.node_missing_values.method_context
    &&dialog.title==='Редактирование значения замены для пропусков'
    &&state.node_missing_values.fields.some(f=>f.record_id===state.node_missing_values.method_context.record_id&&f.name===state.node_missing_values.method_context.field_name&&f.used&&f.method==='constant'&&f.type==='string')
    &&['msgbox;cnt;cnt;txt','msgbox;tlb;ok','msgbox;tlb;cancel'].every(tid=>state.ui.elements.some(e=>(e.tid?.replace(/^msgbox-\d+;/,'msgbox;')===tid||e.identity?.anchor_tid?.replace(/^msgbox-\d+;/,'msgbox;')===tid)&&e.signature?.dialog_ref===dialog.ref));
  // An owned filter modal may paint its loading mask before its native editor
  // record is available. This permits waiting only; it cannot satisfy readiness.
  const pendingFilterDialog=(dialog,state)=>{
    const filter=state.node_filter,wizard=state.wizard,tid=dialog.identity?.anchor_tid;
    const codes=tid===wizard?.root_tid+';ModalWindow_BetweenValuesEditor'?[8,9]
      :tid===wizard?.root_tid+';ModalWindow_ValueListEditor'?[10,11]:[];
    return wizard?.stage==='row_filter'&&filter?.verified===true&&codes.length>0
      &&filter.selection?.length===1&&filter.rows?.some(r=>r.record_id===filter.selection[0]&&codes.includes(r.operator_code))
      &&state.ui.masks?.some(m=>m.kind==='busy'&&m.ref===dialog.ref&&m.dialog_ref===dialog.ref&&m.target_tid===tid);
  };
  const allowedCrossTableEditor=(dialog,state)=>{
    const c=state.node_crosstable,name=dialog.identity?.anchor_tid?.split(';').at(-1);
    return state.wizard?.stage==='crosstable'&&c?.verified===true&&c.selected_used?.length===1
      &&c.input_fields.some(f=>f.record_id===c.selected_used[0]&&f.disposition===(name==='FactorEditDialog'?3:name==='ColumnEditDialog'?1:-1))
      &&c.dialogs?.filter(d=>d.tid===dialog.identity.anchor_tid&&d.name===name).length===1
      &&dialog.identity.anchor_tid===state.wizard.root_tid+';'+name;
  };
  const allowedClusteringEditor=(dialog,state)=>state.wizard?.stage==='normalization'&&state.node_clustering?.verified===true
    &&state.node_clustering.kind==='normalization'&&state.node_clustering.editor?.root_tid===state.wizard.root_tid+';ColumnsEditForm'
    &&dialog.identity?.anchor_tid===state.node_clustering.editor.root_tid
    &&state.node_clustering.editor.record_ids.length>0&&state.node_clustering.editor.record_ids.every(id=>state.node_clustering.selected.includes(id));
  const allowedLogRegressionEditor=(dialog,state)=>state.wizard?.stage==='normalization'&&state.node_logregression?.verified===true
    &&state.node_logregression.kind==='normalization'&&state.node_logregression.editor?.root_tid===state.wizard.root_tid+';ColumnsEditForm'
    &&dialog.identity?.anchor_tid===state.node_logregression.editor.root_tid
    &&state.node_logregression.editor.record_ids.length>0&&state.node_logregression.editor.record_ids.every(id=>state.node_logregression.selected.includes(id));
  const allowedTreeConversionEditor=(dialog,state)=>{const c=state.node_tree,portal=c?.editor??c?.delete_confirmation;return state.wizard?.stage==='table_tree'&&c?.verified===true&&portal&&c.selected.length===1&&c.selected[0]===portal.selected_record_id&&(/^msgbox(?:-\d+)?$/.test(portal.root_tid??'')?state.ui.elements.some(e=>e.tid===portal.root_tid+';tlb;yes'&&e.signature?.dialog_ref===dialog.ref):dialog.identity?.anchor_tid===portal.root_tid);};
  const allowedNodeEditor=(dialog,state)=>allowedLogRegressionEditor(dialog,state)||allowedSamplingFactorEditor(dialog,state)||allowedTreeConversionEditor(dialog,state)||allowedClusteringEditor(dialog,state)||allowedCrossTableEditor(dialog,state)||allowedMissingValuesEditor(dialog,state)||allowedFilterEditor(dialog,state)||allowedExpressionEditor(dialog,state)||allowedFactorEditor(dialog,state)||allowedDataToVarFactorEditor(dialog,state)||allowedPreview(dialog,state)||allowedCalculatorPreview(dialog,state)||allowedReformEditor(dialog,state);
  const assertContext = (state, allowTransient = false, tableDialog = null, rootsOnly = false, wizardConfirmation = null) => {
    if(preparedNodeContext) {
      const b=state.prepared_node_context;
      if(b?.verified!==true || b.document_id!==preparedNodeContext.document_id
        || b.workflow_id!==preparedNodeContext.workflow_ref.workflow_id || b.node_id!==preparedNodeContext.node.node_id)
        throw new Error('Prepared node binding is missing or changed');
      uiContext??={workflow_ref:structuredClone(state.workflow_ref),document_id:state.dom_epoch?.document};
    }
    const expected = uiContext;
    if (state.origin !== targetOrigin || state.loginom_build !== targetBuild
      || JSON.stringify(canonical(state.workflow_ref)) !== JSON.stringify(canonical(expected.workflow_ref))
      || !expected.document_id || state.dom_epoch?.document !== expected.document_id) {
      throw new Error('Node procedure document or workflow changed');
    }
    // Root discovery carries identity but deliberately omits blocker details.
    // A rediscovery never authorizes a gesture; its next full read checks them.
    if(rootsOnly)return;
    const closing=boundWizardConfirmation(state,wizardConfirmation,false);
    const expressionModal=state.ui?.dialogs?.length===1&&allowedNodeEditor(state.ui.dialogs[0],state);
    const expressionMask=m=>expressionModal&&m.kind==='modal_background'&&m.target_tid===state.wizard.root_tid&&m.ref===state.wizard.root_ref;
    if (!Array.isArray(state.ui?.masks) || !Array.isArray(state.ui?.dialogs)
      || (!allowTransient && !closing && state.ui.masks.some(m=>!expressionMask(m)))
      || !closing && state.ui.dialogs.some(d => !(ownedErrorToast&&d.ref===ownedErrorToast.ref
        &&JSON.stringify(d.error_toast)===JSON.stringify(ownedErrorToast.error_toast)) && !allowedDialog(d,tableDialog) && !allowedOutputEditor(d,state) && !allowedNodeEditor(d,state) && (!allowTransient || d.identity?.anchor_tid !== 'toast' && !pendingFilterDialog(d,state) && !pendingPreviewDialog(d,state)))
      || ['dialogs','masks'].some(key => state.ui.truncated?.[key] !== false)
      || state.scan?.complete !== true) {
      throw new Error('Node procedure is blocked by a mask or dialog');
    }
  };
  // A failure of Loginom's client may have broken off its own work, so a step goes on only over the scheme it knew.
  const clientErrorStop=async state=>{
    const stop=reason=>'The step stopped here because '+reason+'; inspect it before anything is repeated.';
    if(state.wizard?.status!=='absent'||state.prepared_node_context?.surface!=='graph')return stop('the scheme cannot be read under the open wizard or view');
    let current;
    try{current=await operation.nodeTargetAdapter?.observe({document_id:preparedNodeContext.document_id,workflow_ref:preparedNodeContext.workflow_ref},
      Math.min(operation.deadline,now()+15000),{releaseNode:preparedNodeContext.node});}
    catch(error){return stop('the scheme could not be read again: '+String(error.message).slice(0,300));}
    return sameScheme(lastKnownScheme(operation),current)?null:stop('the scheme has changed or could not be compared');
  };
  const crossTableOwnedStep=async(verb,payload,makeCode,shown=false)=>{
    checkBudget();
    if(!preparedNodeContext)throw Error('Prepared CrossTable owner required');
    const step=nextStep(),id=operation.id+':n'+step,actionKey=(verb.startsWith('variable_')||verb.startsWith('user_')?'node.variables.':'node.crosstable.')+verb+'.internal',action={verb,...payload};
    const signature=digest([id,action,preparedNodeContext]);snapshot=null;evidenceSnapshot=null;
    const prepared=await entry('node_step_prepared',{step,internal_operation_id:id,action,signature});
    if(prepared?.signature!==signature||JSON.stringify(prepared.action)!==JSON.stringify(action))throw Error('CrossTable step was not durably prepared');
    checkBudget();
    const deadline=operation.deadline,code=makeCode(preparedNodeContext,{...payload,origin:targetOrigin,build:targetBuild,operation_id:id,deadline}),unnamed='The step '+verb+' ended unconfirmed and named no reason';
    const envelope=`async page=>{const r=await (${code})(page);if(r.status!=='SUCCEEDED')r.error||=${JSON.stringify(unnamed)};return {status:r.status,action_key:${JSON.stringify(actionKey)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:${JSON.stringify(verb)},effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:${JSON.stringify(verb==='loop_group_rows'||verb==='condition')}?r.error_code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:r.error}:null,trace:[]}}`;
    let result;
    try{result=await execute(wrapMutation(envelope,{id,signature,action_key:actionKey}),{timeout:Math.max(5000,deadline-now()+5000)});}
    catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
    if(result.operation_id!==id||result.action_key!==actionKey){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error('CrossTable step receipt differs');}
    operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
    const completed=await entry('node_step_completed',{step,internal_operation_id:id,outcome:structuredClone(result)});
    if(JSON.stringify(completed?.outcome)!==JSON.stringify(result))throw Error('CrossTable outcome was not durably preserved');
    // Such a step opens its port inside one browser call, past openPort. Refused without any effect because the port is out
    // of sight, it runs once more after the node is shown.
    if(!shown&&result.status==='NOT_APPLIED'&&result.effect_possible===false&&operation.cleanupConfirmed
      &&/Port has no observed interaction point|Variable read target covered/.test(result.error?.message)){
      const graph=await channel.observe({condition:'prepared graph after a port out of sight',ready:s=>s.prepared_node_context?.surface==='graph'&&s.prepared_node_context.locked===false});
      if(isPreparedNodeCut(graph)){
        await channel.revealGraphNode({scroll:true});
        return crossTableOwnedStep(verb,payload,makeCode,true);
      }
    }
    if(result.status!=='SUCCEEDED'||!operation.cleanupConfirmed||result.output?.verified!==true
      ||!['document_id','workflow_id','node_id'].every(k=>result.output.node_context?.[k]===(k==='document_id'?preparedNodeContext.document_id:k==='workflow_id'?preparedNodeContext.workflow_ref.workflow_id:preparedNodeContext.node.node_id)))throw new NodeProcedureStepError(result);
    return structuredClone(result.output);
  };
  const channel = {
    // Private cleanup proofs must use the same clock as this procedure's deadline.
    now,
    // A source of this node was not run: its input, and so its output list, may show only a part of the fields.
    get inputIncomplete(){return operation.skippedSource===true;},
    nativeErrorText:message=>nativeErrorText(message,operation.nativeErrorRedactor),
    async readExistingProcesses() {
      checkBudget();
      if(!preparedNodeContext)throw Error('Prepared node required for existing execution read');
      const result=await execute(makeNodeProcessContextCode(preparedNodeContext,{existingOutput:true}),
        {timeout:Math.max(5000,operation.deadline-now()+5000)});
      await entry('node_existing_execution_observed',{outcome:structuredClone(result)});
      return result;
    },
    async readOutputPort(request) {
      checkBudget();
      const readType=(operation.nodeApply?.request??operation.parameters)?.target?.type;
      if(['trees.from_json','trees.from_table'].includes(readType))request={...request,treePreview:true};
      if(['variables.to_table','imports.lgd','imports.text'].includes(readType))request={...request,typedVariants:true};
      // Exact reads of these ports refused Variant cells as unverified_precision; ordinary reads keep their envelope.
      if(request.requireExactNumbers===true&&['transform.collapse_columns','transform.replace_columns','transform.group_data','transform.sorting','trees.to_table'].includes(readType))
        request={...request,typedVariants:true,...(readType==='transform.replace_columns'?{variantEmptyIsNull:true}:{})};
      if(!preparedNodeContext)throw Error('Prepared node required for direct output read');
      const finish=operation.nodeOutputWitnesses&&operation.nodeApply?.phases.find(phase=>phase.phase==='finish')?.value;
      if(finish?.mode==='execute'&&finish.execution_id===request.execution.execution_id)request={...request,captureInput:true};
      const options={
        origin:targetOrigin,build:targetBuild,deadline:operation.deadline,
      };
      const code=makeNodePortOutputCode(preparedNodeContext,request,options);
      snapshot=null;evidenceSnapshot=null;
      // Only an actual dispatch invalidates the previous read's cleanup proof.
      operation.portReadCleanupComplete=false;
      operation.cleanupConfirmed=false;
      let result;
      try{result=(operation.nodeApply?.request??operation.parameters)?.target?.type==='research.quality'&&request.port===4
       ?await readQualityPortOutput(execute,preparedNodeContext,request,options)
       :await execute(code,{timeout:Math.max(5000,operation.deadline-now()+5000)});}
      catch(error){operation.transportUncertain=true;throw error;}
      const context=result?.node_context;
      const owner=context?.verified===true&&context.document_id===preparedNodeContext.document_id
        &&context.workflow_id===preparedNodeContext.workflow_ref.workflow_id&&context.node_id===preparedNodeContext.node.node_id;
      const valid=!!result&&typeof result.verified==='boolean'&&typeof result.cleanup_complete==='boolean'
        &&(result.verified?owner&&result.output?.port===request.port&&result.output.fresh===true
          &&result.output.execution_id===request.execution.execution_id&&result.output.freshness_basis==='completed_execution_port_source'
          :typeof result.reason==='string');
      operation.portReadCleanupComplete=operation.cleanupConfirmed=valid&&result.cleanup_complete===true;
      checkBudget();
      if(valid&&!result.verified&&result.read_diagnostic)await entry('node_port_output_read_refused',{reason:result.reason,diagnostic:structuredClone(result.read_diagnostic),cleanup_complete:result.cleanup_complete});
      if(!valid||!result.verified||!operation.cleanupConfirmed){
        const error=Error('Direct output read refused'+(valid&&!result.verified?': '+result.reason:''));
        if(valid&&!result.verified&&operation.cleanupConfirmed
          &&operation.parameters?.mode==='read_existing_output'&&operation.parameters.parameters?.execution_policy==='existing'){
          error.code='NODE_OUTPUT_READ_REFUSED';
          error.message+='. No Execute was sent.';
          error.nodePhaseRefusal={phase:'read',status:'FAILED',effect_possible:false,cleanup_complete:true,
            verification:'existing_output_read_only',node:preparedNodeContext.node};
        }
        throw error;
      }
      const {input_source,...outputRead}=result;
      if(operation.nodeOutputWitnesses&&result.output.port_kind!=='tree')operation.nodeOutputWitnesses.set(result.output.port_guid,{
        binding:structuredClone(preparedNodeContext),request:structuredClone(request),input:input_source,
      });
      await entry('node_port_output_read',{outcome:structuredClone(outputRead)});
      checkBudget();
      return structuredClone(outputRead);
    },
    async openJavascriptPreview(port){
      checkBudget();
      if(!preparedNodeContext||!['transform.group_data','transform.sorting','transform.calculator','transform.filter_data','transform.join_data','transform.enrich_data'].includes(operation.parameters?.target?.type))
        throw Error('Managed preview is restricted to native Group, Sort, Calculator, Filter, Join and Enrich preflight');
      const task={operation_id:operation.id+':preview'+nextStep(),owner:preparedNodeContext.node,
        workflow_ref:{prefix:preparedNodeContext.workflow_ref.prefix,tab_tid:preparedNodeContext.workflow_ref.tab_tid},
        output:{index:port.index,native_index:port.native_index,active:port.active,port_guid:port.port_guid},
        targetOrigin,targetBuild,deadline:operation.deadline};
      const read=mode=>execute(makeJavascriptOutputPreviewCode({...task,mode}),{timeout:Math.max(5000,operation.deadline-now()+5000)});
      const captureKey='node.javascript.preview.capture.internal',captureSignature=digest([task,'capture']);
      let expected;
      try{expected=await execute(wrapMutation(makeJavascriptOutputPreviewCode({...task,mode:'capture'}),
        {id:task.operation_id,signature:captureSignature,action_key:captureKey}),
        {timeout:Math.max(5000,operation.deadline-now()+5000)});}
      catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
      if(expected?.status==='NOT_APPLIED'){
        if(expected.operation_id!==task.operation_id||expected.action_key!==captureKey||expected.action_revision!=='1'
          ||expected.phase!=='capture'||expected.effect_possible!==false||expected.cleanup_complete!==true
          ||expected.output?.lease_disposed!==true||expected.output.execution_started!==false
          ||expected.output.port_guid!==port.port_guid
          ||!['document_id','workflow_id','node_id'].every(k=>expected.output.node_context?.[k]===task.owner[k]))
          throw Error('Managed preview capture receipt identity differs');
        const event={lease_operation_id:task.operation_id,owner:task.owner,port_guid:port.port_guid,
          reference:structuredClone(operation.lastReceipt),receipt:structuredClone(expected)};
        const saved=await entry('node_preview_capture_refused',event);
        if(JSON.stringify(Object.fromEntries(Object.keys(event).map(k=>[k,saved?.[k]])))!==JSON.stringify(event))
          throw Error('Managed preview capture refusal was not durably acknowledged');
        if(operation.groupingPreview?.managed===true)Object.assign(operation.groupingPreview,
          {failed:true,capture_refused:true,lease_disposed:true,reference:event.reference,receipt:event.receipt});
        throw Error(expected.error?.message??'Managed preview capture refused');
      }
      snapshot=null;evidenceSnapshot=null;
      try{
        for(const mode of ['select','open']){
          checkBudget();
          const step=nextStep(),id=operation.id+':n'+step,actionKey='node.javascript.preview.'+mode+'.internal';
          const action={verb:'javascript_preview_'+mode,lease_operation_id:task.operation_id,owner:task.owner,port_guid:port.port_guid,expected};
          const signature=digest([id,action,task]);
          const prepared=await entry('node_step_prepared',{step,internal_operation_id:id,action,signature});
          if(prepared?.signature!==signature||JSON.stringify(prepared.action)!==JSON.stringify(action))
            throw Error('Managed preview step was not durably prepared');
          checkBudget();
          const code=makeJavascriptOutputPreviewCode({...task,mode,gesture_id:id,expected});
          let result;
          try{result=await execute(wrapMutation(code,{id,signature,action_key:actionKey}),{timeout:Math.max(5000,operation.deadline-now()+5000)});}
          catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
          if(result?.operation_id!==id||result.action_key!==actionKey||result.action_revision!=='1'){
            operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error('Managed preview receipt identity differs');
          }
          operation.cleanupConfirmed=false;operation.nodeEffectPossible ||= result.effect_possible===true;
          const completed=await entry('node_step_completed',{step,internal_operation_id:id,outcome:structuredClone(result)});
          if(JSON.stringify(completed?.outcome)!==JSON.stringify(result)){
            operation.cleanupConfirmed=false;throw Error('Managed preview outcome was not durably preserved');
          }
          if(result.status!=='SUCCEEDED'||result.effect_possible!==true||result.cleanup_complete!==(mode==='select')
            ||result.output?.verified!==true||result.output.execution_started!==false||result.output.port_guid!==port.port_guid
            ||!['document_id','workflow_id','node_id'].every(k=>result.output.node_context?.[k]===task.owner[k]))
            throw new NodeProcedureStepError(result);
          operation.cleanupConfirmed=mode==='select';
          if(mode==='select'){
            do{checkBudget();expected=await read('inspect');if(!expected.selected)await wait(100);}while(!expected.selected);
          }
        }
      }finally{if(!operation.transportUncertain){
        const disposed=await read('dispose');
        if(operation.groupingPreview?.managed===true&&disposed?.disposed===true){
          const saved=await entry('node_preview_lease_disposed',{lease_operation_id:task.operation_id,
            owner:task.owner,port_guid:port.port_guid,disposed:true});
          if(saved?.lease_operation_id!==task.operation_id||saved.port_guid!==port.port_guid||saved.disposed!==true
            ||JSON.stringify(saved.owner)!==JSON.stringify(task.owner))throw Error('Preview disposal was not durably acknowledged');
          operation.groupingPreview.lease_disposed=true;
        }
      }}
      return {verified:true,port_guid:port.port_guid,execution_started:false};
    },
    async readVariablePort({port,execution}) {return crossTableOwnedStep('variable_output',{port,execution},makeNodeVariableOutputCode);},
    async probeUserVariables({allowDirty=false}={}) {return crossTableOwnedStep('user_probe',{probe_only:true,allow_dirty:allowDirty},makeUserVariablesSnapshotCode);},
    async configureUserVariables(variables,finish,remove) {return crossTableOwnedStep('user_values',{variables,finish,...(remove?.length?{remove}:{})},makeUserVariablesConfigureCode);},
    async mapVariablePort(mapping){return crossTableOwnedStep('variable_mapping',{mapping},makeVariablePortMappingCode);},
    async readVariablePortMapping(mapping){return crossTableOwnedStep('variable_mapping_read',{mapping,read_only:true},makeVariablePortMappingCode);},
    async cancelVariablePortMapping(mapping,opening_operation_id){return crossTableOwnedStep('variable_mapping_cancel',{mapping,opening_operation_id},makeVariablePortCancelCode);},
    async releaseImportMappingRead(opening){
      checkBudget();
      if(!preparedNodeContext||!['document_id','workflow_id','node_id'].every(k=>opening.node?.[k]===preparedNodeContext.node[k]))
        throw Error('Import mapping read owner changed');
      const {opening_operation_id,port_guid}=opening;
      const code=makeImportVariableInputReleaseCode(preparedNodeContext,{operation_id:opening_operation_id,port_guid,
        origin:targetOrigin,build:targetBuild,deadline:operation.deadline});
      const proof=await execute(code,{timeout:Math.max(1,operation.deadline-now())});
      checkBudget();
      if(proof?.status!=='SUCCEEDED'||proof.verified!==true||proof.cleanup_complete!==true
        ||proof.opening_operation_id!==opening_operation_id||proof.port_guid!==port_guid)
        throw Error(proof?.error??'Original Import mapping read has no confirmed graph return');
      return proof;
    },
    async readBuiltinVariablesPreview({port_guid}) {return crossTableOwnedStep('user_runtime_read',{port:4,port_guid},makeBuiltinVariablesPreviewCode);},
    async readExcelImportSource() {return crossTableOwnedStep('excel_source_read',{},makeExcelSourceReadCode);},
    async readUserVariables() {return crossTableOwnedStep('user_snapshot',{},makeUserVariablesSnapshotCode);},
    async configureVariablesReplace(settings){return crossTableOwnedStep('variable_replace',settings,makeVariablesReplaceConfigureCode);},
    async configureCondition(settings){return crossTableOwnedStep('condition',settings,makeConditionConfigureCode);},
    async configureVariablesColumnUnion(settings){return crossTableOwnedStep('variable_column_union',{...settings,source_fields:operation.variablesColumnUnionPreflight?.outputs.flatMap((o,input)=>o.variables.map(v=>({input,name:v.name,label:v.label,type:v.type})))??[]},makeVariablesColumnUnionConfigureCode);},
    async configureLoop(parameters){return crossTableOwnedStep('loop_group_rows',{parameters,source:operation.loopSource},makeLoopConfigureCode);},
    async inspectLoopVendor(parameters){return crossTableOwnedStep('loop_vendor',{parameters,source:operation.loopSource},makeLoopVendorCode);},
    async inspectLoop(parameters){return crossTableOwnedStep('loop_ports',{parameters,source:operation.loopSource},makeLoopInspectCode);},
    async configureSupernode(parameters){return crossTableOwnedStep('supernode_boundary',{parameters},makeSupernodeConfigureCode);},
    async configureVariablesCalculator(plan){return crossTableOwnedStep('calculator_expressions',{plan},makeVariablesCalculatorConfigureCode);},
    async configurePythonColumns(columns) {return crossTableOwnedStep('python_columns',{columns},makePythonColumnsCode);},
    async configureCrossTableVariables(variables) {return crossTableOwnedStep('local_variables',{variables},makeCrossTableVariablesCode);},
    async bindCrossTableVariables(bindings) {return crossTableOwnedStep('bindings',{bindings},makeCrossTableBindingsCode);},
    async revealGraphNode({target='drawing',scroll=false}={}) {
      if(!['drawing','body'].includes(target))throw Error('Unknown node viewport target');
      checkBudget();
      if(!preparedNodeContext)throw Error('Viewport navigation requires a prepared node');
      const before=await channel.observe({condition:'prepared graph before node viewport navigation',
        ready:s=>s.prepared_node_context?.surface==='graph'&&s.prepared_node_context.locked===false&&s.wizard?.status==='absent'});
      assertContext(before);checkBudget();
      const step=nextStep(),id=operation.id+':n'+step,action={verb:'reveal_prepared_node',target},actionKey='node.viewport.reveal.internal';
      const signature=digest([id,action,evidenceSnapshot]),observationHash=digest(evidenceSnapshot);
      snapshot=null;evidenceSnapshot=null;
      const prepared=await entry('node_step_prepared',{step,internal_operation_id:id,action,observation_sha256:observationHash,signature});
      if(prepared?.signature!==signature||JSON.stringify(prepared.action)!==JSON.stringify(action))throw Error('Node viewport navigation was not durably prepared');
      signal?.throwIfAborted();checkBudget();
      const code=`async page=>(${revealPreparedGraphNode.toString()})(page,${JSON.stringify({binding:preparedNodeContext,origin:targetOrigin,build:targetBuild,deadline:operation.deadline,types:NODE_TYPES,target,scroll})},${readGraph.toString()},${revealNodePlacement.toString()},${nodePlacementViewport.toString()},${nodePlacementPoint.toString()},${samePlacementGraph.toString()},${observeLinkGraph.toString()})`;
      const envelope=`async page=>{const r=await (${code})(page);return {status:r.status,action_key:${JSON.stringify(actionKey)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:'node_viewport',effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.status==='SUCCEEDED'?null:{code:'NODE_VIEWPORT_NOT_REVEALED',message:'Prepared node viewport: node not revealed'},trace:[]}}`;
      let result;
      // The native code stops at the operation deadline; leave time to deliver that receipt (D50).
      try{result=await execute(wrapMutation(envelope,{id,signature,action_key:actionKey}),{timeout:Math.max(1,operation.deadline-now())+5000});}
      catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
      if(result.operation_id!==id||result.action_key!==actionKey){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error('Node viewport receipt identity differs');}
      operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
      const completed=await entry('node_step_completed',{step,internal_operation_id:id,outcome:structuredClone(result)});
      if(JSON.stringify(completed?.outcome)!==JSON.stringify(result))throw Error('Node viewport outcome was not durably preserved');
      if(result.status!=='SUCCEEDED'||!operation.cleanupConfirmed||result.output?.verified!==true
        ||result.output.graph_unchanged!==true||result.output.fully_visible!==true||result.output.settings_applied!==false
        ||['document_id','workflow_id','node_id'].some(k=>result.output.node?.[k]!==preparedNodeContext.node[k]))throw new NodeProcedureStepError(result);
      return structuredClone(result);
    },
    async openOutputPort(port) {return channel.openPort('output',port);},
    async openInputPort(port) {return channel.openPort('input',port);},
    async reconcileInputPortOpening(reference,{port,native_index,port_guid,surface},{release=false}={}) {
      checkBudget();
      if(!preparedNodeContext||reference.action_key!=='node.input_port.open.internal'
        ||reference.id!==reference.operation_id||!reference.operation_id?.startsWith(operation.id+':n'))
        throw Error('The original input opening receipt is required');
      const code=makePreparedInputPortReconcileCode(preparedNodeContext,{port,operation_id:reference.operation_id,
        origin:targetOrigin,build:targetBuild,deadline:operation.deadline},release?{native_index,port_guid,surface}:undefined);
      const owner=await execute(code,{timeout:Math.max(1,operation.deadline-now())});
      checkBudget();
      await entry('node_port_opening_reconciled',{reference:structuredClone(reference),outcome:structuredClone(owner)});
      if(owner?.status!=='SUCCEEDED'||owner.verified!==true||owner.cleanup_complete!==true
        ||owner.opening_operation_id!==reference.operation_id||owner.direction!=='input'||owner.port!==port||owner.native_index!==native_index
        ||owner.port_guid!==port_guid||owner.surface!==(release?'graph':surface)||release&&owner.phase!=='released'
        ||owner.document_id!==preparedNodeContext.document_id||owner.workflow_id!==preparedNodeContext.workflow_ref.workflow_id
        ||owner.node_id!==preparedNodeContext.node.node_id)throw Error('The stopped input opening owner could not be reconciled');
      return structuredClone(owner);
    },
    async openPort(direction,port) {
      if(!['input','output'].includes(direction))throw Error('Explicit port direction required');
      checkBudget();
      if(!preparedNodeContext||!Number.isInteger(port)||port<0||port>99)throw Error('A prepared output port index is required');
      let before=await channel.observe({condition:'prepared graph before opening output port',
        ready:s=>s.prepared_node_context?.surface==='graph'&&s.prepared_node_context.locked===false&&s.wizard?.status==='absent'});
      assertContext(before);
      before=await showCutNode(channel,before,()=>channel.observe({condition:'prepared graph node revealed before opening port',
        ready:s=>s.prepared_node_context?.surface==='graph'&&s.prepared_node_context.locked===false&&s.wizard?.status==='absent'
          &&s.ui.elements.some(e=>e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body'&&e.interaction?.state!=='outside_viewport')}));
      assertContext(before);
      checkBudget();
      const step=nextStep(),id=operation.id+':n'+step,action={verb:'open_'+direction+'_port',port},actionKey='node.'+direction+'_port.open.internal';
      const signature=digest([id,action,evidenceSnapshot]),observationHash=digest(evidenceSnapshot);
      snapshot=null;evidenceSnapshot=null;
      const prepared=await entry('node_step_prepared',{step,internal_operation_id:id,action,observation_sha256:observationHash,signature});
      if(prepared?.signature!==signature||JSON.stringify(prepared.action)!==JSON.stringify(action))throw Error('Port opening was not durably prepared');
      signal?.throwIfAborted();
      if(now()>=operation.deadline)throw Error('Port opening deadline elapsed before mutation');
      const code=(direction==='input'?makePreparedInputPortOpenCode:makePreparedOutputPortOpenCode)(preparedNodeContext,{port,operation_id:id,origin:targetOrigin,build:targetBuild,
        deadline:operation.deadline});
      const envelope=`async page=>{const r=await (${code})(page);return {status:r.status,action_key:${JSON.stringify(actionKey)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:'port_open',effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:r.error}:null,trace:r.trace}}`;
      let result;
      // Leave time for input opening cleanup and receipt delivery at the native deadline. Without it an output
      // opening stopped by its deadline lost its receipt to the transport timeout at the same instant (D50).
      try{result=await execute(wrapMutation(envelope,{id,signature,action_key:actionKey}),{timeout:Math.max(1,operation.deadline-now())+5000});}
      catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
      if(result.operation_id!==id||result.action_key!==actionKey){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error('Port opening receipt identity differs');}
      operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
      // The port wizard can leave the node inactive after its draft is discarded.
      if(result.trace?.some(event=>event.event===direction+'_port_deactivation_issued'))noteTargetPreflightEffect();
      const completed=await entry('node_step_completed',{step,internal_operation_id:id,outcome:structuredClone(result)});
      if(completed?.outcome?.operation_id!==id||JSON.stringify(completed.outcome)!==JSON.stringify(result))throw Error('Port opening outcome was not durably preserved');
      const owner=result.output;
      if(result.status!=='SUCCEEDED'||!operation.cleanupConfirmed||owner?.verified!==true||owner.direction!==direction||owner.port!==port
        ||owner.opening_operation_id!==id||owner.document_id!==preparedNodeContext.document_id
        ||owner.workflow_id!==preparedNodeContext.workflow_ref.workflow_id||owner.node_id!==preparedNodeContext.node.node_id)
        throw new NodeProcedureStepError(result);
      return structuredClone(result);
    },
    async observe({ condition, ready, confirmIdentity, timeoutMs = 15000, importColumnPage, outputColumnPage, readAssnRules = false, readLogRegression = false, readLinRegression = false, readAutoCorrelation = false, readCorrAnalysis = false, readPython = false, readFactorAnalysis = false, readClustering = false, readTraining = false, readProcesses = false, pollExecution = false, readProcessControls = false, readOutputs = false, readMappings = false, mappingEditor, readVariablesColumnUnion = false, readVariablesCalculator = false, readCalculator = false, readSupernode = false, readJavascript = false, readGrouping = false, readDataToVar = false, readCrossTable = false, readSampling = false, readTrees = false, readSlidingWindow = false, readDateTime = false, readElimOutlier = false, readCoarseClasses = false, readBinning = false, readSmoothing = false, readCollapse = false, readMissingValues = false, readVariablesToTable = false, readSorting = false, readReplacement = false, readDuplicates = false, readReform = false, readFilter = false, readUngroup = false, readJoin = false, readUnion = false, readEnrich = false, readColUnion = false, readPreview = false, readNavigation = false, tablePage, tableDialog, tableFormatPage, wizardConfirmation, settleOutputPort, settleProcessConsole, releaseWizard = false, settleWizard, quietGraph = false } = {}) {
      checkBudget();
      if (typeof condition !== 'string' || !condition.trim() || typeof ready !== 'function'
        || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 15000) {
        throw new Error('A named, bounded readiness condition is required');
      }
      if(settleOutputPort!==undefined&&(!readOutputs||!preparedNodeContext||tablePage||tableDialog
        ||typeof settleOutputPort!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(settleOutputPort)))
        throw Error('Output settlement requires a prepared native port');
      if(settleProcessConsole!==undefined&&(!readProcessControls||readProcesses||!preparedNodeContext
        ||typeof settleProcessConsole.ref!=='string'||!settleProcessConsole.signature))
        throw Error('Process console settlement requires its prepared control');
      if(settleProcessConsole?.quiet&&!launchIssued)throw Error('Console epoch settlement requires a launch');
      if(pollExecution&&(!readProcesses||settleOutputPort||settleWizard))
        throw Error('Execution polling requires a bounded process observation');
      readOutputs ||= !!tablePage || !!tableDialog;
      if(wizardConfirmation && (!preparedNodeContext || !['close','deactivation'].includes(wizardConfirmation.kind)))throw Error('A prepared wizard confirmation binding is required');
      if((releaseWizard||quietGraph)&&!preparedNodeContext)throw Error('Node release requires its prepared node');
      if(settleWizard&&(!releaseWizard||!Number.isFinite(settleWizard.deadline)||settleWizard.deadline>operation.deadline
        ||!settleWizard.root_ref&&settleWizard.graph_only!==true||!settleWizard.node))throw Error('Wizard settlement requires its original receipt and deadline');
      if(settleWizard?.union_opening&&(operation.nodeApply?.request?.target?.type!=='variables.column_union'
        ||operation.nodeApply.pending?.phase!=='open'))throw Error('Union opening release requires its stopped phase');
      if(tableDialog && (!['format','filter'].includes(tableDialog.kind)||!tableDialog.table))throw new Error('A typed Table dialog binding is required');
      if(tablePage)makeNodeTableContextCode(preparedNodeContext,tablePage.table,tablePage.page);
      if(tableDialog)makeNodeTableContextCode(preparedNodeContext,tableDialog.table,{row_offset:0,row_limit:0,column_offset:0,column_limit:1});
      if ((readAssnRules || readLogRegression || readLinRegression || readProcesses || readProcessControls || readOutputs || readMappings || readVariablesColumnUnion || readVariablesCalculator || readCalculator || readSupernode || readJavascript || readGrouping || readDataToVar || readCrossTable || readSampling || readTrees || readSlidingWindow || readDateTime || readElimOutlier || readCoarseClasses || readBinning || readSmoothing || readCollapse || readMissingValues || readVariablesToTable || readSorting || readReplacement || readDuplicates || readReform || readFilter || readUngroup || readJoin || readUnion || readEnrich || readColUnion || readPreview) && !preparedNodeContext) throw new Error('Native process/output reads require a prepared node');
      if(mappingEditor!==undefined){
        if(!readMappings||!preparedNodeContext)throw Error('Owned input editor requires a prepared full mapping read');
        makeNodeMappingContextCode(preparedNodeContext,mappingEditor);
      }
      const mappingEditorBinding=mappingEditor===undefined?undefined:structuredClone(mappingEditor);
      // A failed wait must invalidate even a previously usable observation.
      snapshot = null;
      evidenceSnapshot = null;
      snapshotTableDialog=null;
      snapshotWizardConfirmation=null;
      const step = nextStep(), id = operation.id + ':n' + step;
      // Bound Table and post-launch console settling share the parent's clock and deadline.
      // Other observation windows retain their monotonic elapsed-time policy.
      const started = now(), monotonicStarted = settleOutputPort||settleProcessConsole?.quiet?undefined:monotonicNow();
      const observationNow = settleOutputPort||settleProcessConsole?.quiet ? now : () => started + monotonicNow() - monotonicStarted;
      let deadline = Math.min(settleWizard?.deadline??Infinity,settleOutputPort||settleProcessConsole?.quiet?operation.deadline:Math.min(operation.deadline, started + timeoutMs));
      // Journal latency must not reclassify a timely UI sample. ACKs still
      // consume the original operation/receipt budget and cannot authorize late work.
      const acknowledge = async (phase, details) => {
        const ackDeadline = Math.min(operation.deadline, settleWizard?.deadline ?? Infinity);
        const remaining = ackDeadline - now();
        const expired = () => new Error('Node observation journal acknowledgement exceeded the original operation deadline: '+phase);
        if (remaining <= 0) throw expired();
        let timer;
        try {
          const saved = await Promise.race([entry(phase, details), new Promise((_, reject) => {
            timer = setTimeout(() => reject(expired()), remaining);
          })]);
          if (now() >= ackDeadline) throw expired();
          signal?.throwIfAborted();
          return saved;
        } finally { clearTimeout(timer); }
      };
      const readTimeout = () => Math.min(35000, Math.max(settleWizard||settleProcessConsole?.quiet?0:MIN_OBSERVATION_READ_MS, Math.min(deadline,settleWizard?.deadline??Infinity) - observationNow()));
      const read = async (code,options,readDeadline=deadline) => {
        const limit=settleOutputPort?Math.min(readDeadline,deadline,now()+OUTPUT_SETTLEMENT_READ_MS):deadline;
        if((settleOutputPort||settleWizard||settleProcessConsole?.quiet)&&observationNow()>=limit)throw new NodeReadinessTimeout(condition);
        if(settleOutputPort)options={...options,timeout:Math.max(1,limit-now())};
        const value=await execute(code,options);
        if((settleOutputPort||settleWizard||settleProcessConsole?.quiet)&&observationNow()>=limit)throw new NodeReadinessTimeout(condition);
        return value;
      };
      const processCode=readProcesses?makeNodeProcessContextCode(preparedNodeContext):null;
      const readUi = (options,withProcesses=false) => {
        if(ownedErrorToast)options={...options,node_error_toast_observation:true};
        if(quietGraph)options={...options,quiet_graph_observation:true};
        if(!settleOutputPort){
          const uiCode=makeWorkspaceUiCode(options);
          // Preserve native-before-UI ordering and both proofs in a single
          // browser transport. The scoped UI read still issues the final refs.
          const code=withProcesses?`async page=>{
            const nativeProcesses=await (${processCode})(page);
            const result=await (${uiCode})(page);
            return {nativeProcesses,result};
          }`:uiCode;
          return read(code,{timeout:readTimeout()});
        }
        // Capture before transport: dispatch and browser reads consume one allowance.
        const readDeadline=Math.min(deadline,now()+OUTPUT_SETTLEMENT_READ_MS);
        return read(makeWorkspaceUiCode({...options,deadline:readDeadline,
          output_settlement_read:{port_guid:settleOutputPort,timeout_ms:OUTPUT_SETTLEMENT_READ_MS}}),
        {timeout:Math.max(1,readDeadline-now())},readDeadline);
      };
      const assertSettlement = state => {
        if(!settleWizard)return;
        const n=state.prepared_node_context,w=state.wizard;
        if(settleWizard.union_opening){
          // A stopped begin_wizard may paint its owned wizard after the
          // refusal. Bind that one root once, retaining all native ID checks.
          const prefix=preparedNodeContext.workflow_ref.prefix;
          if(state.ui?.dialogs?.some(d=>d.identity?.anchor_tid!=='toast'||d.title!=='Информация'||!settleWizard.opening_label
            ||d.text!=='Информация Мастера настройки для "'+settleWizard.opening_label+'" не существует. Будут отображены страницы настройки полей и/ или описания узла.')
            ||state.ui?.dialogs?.length>1||state.ui?.masks?.some(m=>!['busy','modal_background'].includes(m.kind)||m.dialog_ref
              ||!(n?.surface==='graph'&&(m.target_tid===prefix||m.target_tid===prefix+';ModelForm'&&m.graph_loading_owner_ref)
                ||n?.surface==='wizard'&&(m.ref===w?.root_ref&&m.target_tid===prefix+';WizrdMCF'||m.wizard_loading_owner_ref===w?.root_ref))))
            throw Error('Union opening release has a foreign blocker');
          if(n?.surface==='wizard'){
            if(w?.status!=='observed'||w.stage!=='variables_column_union'||w.root_tid!==prefix+';WizrdMCF'
              ||settleWizard.root_ref&&settleWizard.root_ref!==w.root_ref)throw Error('Union opening release wizard changed');
            settleWizard.root_ref=w.root_ref;settleWizard.graph_only=false;
          }
        }
        if(n?.verified!==true||!['document_id','workflow_id','node_id','input_port','output_port'].every(k=>
          JSON.stringify(n[k])===JSON.stringify(settleWizard.node[k]))
          ||!(n.surface==='graph'&&w?.status==='absent'
            ||!settleWizard.graph_only&&n.surface==='wizard'&&w?.status==='observed'&&w.root_ref===settleWizard.root_ref))
          throw Error('Original wizard receipt context changed');
      };
      let result, lastGeometry, observedAt, satisfied = false, previousIdentity, confirmations = 0, rootRefreshes = 0, settlingConsole = false, settlingWizard, settlingDefinition, settlingErrorToast, sampleStarted = observationNow();
      let lastJournaledPollState, lastUnjournaledPollSample, skippedPollSamples = 0, attempts = 0;
      const pollInterval=pollExecution?100:200;
      const sampleLimit=pollExecution?Math.ceil(timeoutMs/pollInterval)+1:80;
      // Cumulative per observation, including retries and reads omitted from the journal.
      const pollAttemptDetails = () => pollExecution ? { attempts } : {};
      const resetPollSample = () => { lastJournaledPollState = lastUnjournaledPollSample = undefined; };
      try {
      while (settleOutputPort || settleProcessConsole || settlingWizard || settlingDefinition || attempts < sampleLimit) {
        signal?.throwIfAborted();
        if (observationNow() >= deadline) break;
        // Count the observation itself toward the polling interval. A ready
        // identity still gets the 200 ms pause before its second confirmation.
        const pause = satisfied ? 200 : Math.max(0, pollInterval - (observationNow() - sampleStarted));
        if (attempts && pause > 0) await wait(Math.min(pause, Math.max(0, deadline - observationNow())));
        signal?.throwIfAborted();
        if (observationNow() >= deadline) break;
        sampleStarted = observationNow();
        // Keep journal sample indices contiguous even when the poll is omitted.
        const sample = attempts++ - skippedPollSamples;
        // Rediscover the root: wizard transitions and combo portals can replace it.
        const roots = await readUi({ mode: 'observe', operation_id: id,
          ...boundOptions,
          discover_roots: true, expected_origin: targetOrigin, expected_build: targetBuild });
        if (roots.status !== 'SUCCEEDED') {
          if (timeScanRefusal(roots,'workspace.observe')) {
            resetPollSample();
            await entry('node_observation_scan_retried',{step,sample,internal_operation_id:id,
              ...pollAttemptDetails(),condition,stage:'roots',outcome:structuredClone(roots)});
            satisfied=false;confirmations=0;previousIdentity=undefined;
            continue;
          }
          // Retain only bounded, non-content diagnostics: a root refusal must
          // not disappear behind a generic exception or leave usable refs.
          const trace=Array.isArray(roots.trace)?roots.trace.slice(-12).map(e=>({event:String(e.event??'').slice(0,100),
            ...(typeof e.limit_kind==='string'?{limit_kind:e.limit_kind.slice(0,40)}:{}),
            ...(e.event==='ui_scan_limit'&&e.scan_stage==='import_definitions'?{scan_stage:e.scan_stage}:{})})):[];
          const advice=roots.error?.code==='UI_SCAN_LIMIT'
            &&trace.some(e=>e.event==='ui_scan_limit'&&e.limit_kind==='elements'&&e.scan_stage==='import_definitions')
            ? 'Reduce the number of source columns before retrying.' : null;
          const outcome={status:roots.status,action_key:roots.action_key,phase:roots.phase,
            effect_possible:roots.effect_possible,cleanup_complete:roots.cleanup_complete,
            error:{code:typeof roots.error?.code==='string'?roots.error.code.slice(0,100):null,...(advice?{message:advice}:{})},
            binding_reason:['surface_unavailable','document','receipt','workflow_unbound','tab','package_or_workflow','node_guid','navigation','graph_binding','graph_node','wizard_model','views_model','views_binding','surface_ambiguous']
              .find(reason=>roots.error?.message?.endsWith(': '+reason))??null,
            surface_pending:roots.output?.prepared_node_context?.surface_pending===true,
            trace};
          await entry('node_observation_refused',{step,sample,internal_operation_id:id,condition,stage:'roots',outcome});
          const error=new Error('Node procedure roots could not be observed'+(outcome.error.code?': '+outcome.error.code:'')
            +(advice?'. '+advice:''));
          error.nodeObservationRefusal=outcome;
          throw error;
        }
        assertSettlement(roots.output);
        const wizard = roots.output.wizard;
        if(releaseWizard&&wizard?.status==='observed') {
          assertContext(roots.output,true,null,true);
          const port=roots.output.prepared_node_context?.input_port??roots.output.prepared_node_context?.output_port;
          if(port&&!port.opening_operation_id?.startsWith(operation.id+':n'))throw Error('Wizard port was not opened by this stopped operation');
          wizardConfirmation??=wizardCloseBinding(roots.output);
        }
        const portals = wizard?.status === 'observed' ? (roots.output.ui?.elements??[]).filter(e =>
          (e.tid?.startsWith(wizard.root_tid + ';') || readBinning&&wizard.stage==='binning'&&['MethodSettingFrame;cbbSDBinsMode;ValueControl;boundlist','MethodSettingFrame;cbbMatchingObservationsMode;ValueControl;boundlist'].includes(e.tid) || wizard.stage==='table_tree' && e.tid?.startsWith('EditDataTreeNodeDefForm;') || wizard.stage==='field_parameters' && e.tid?.startsWith('EditReformColumnDefForm;') || wizard.stage==='input_mapping' && e.tid==='EditTuneColumnDefForm;cbxUsageType;boundlist') && (e.tid.endsWith(';boundlist') || wizard.stage==='field_parameters'&&e.tid.startsWith(wizard.root_tid+';ReformColumnsWizard;pedDataSourceCachingMethod;ValueControl;boundlist-')&&/;boundlist-\d+$/.test(e.tid))) : [];
        if(portals.length>1)throw new Error('Node procedure dropdown owner is ambiguous');
        // Dropdowns live outside the wizard subtree. Reading the unique
        // portal plus fixed wizard guards avoids scanning unrelated file tabs.
        if((readProcesses||readProcessControls)&&(roots.output.ui?.elements??[]).filter(e=>['ConsoleForm','MF;ConsoleForm'].includes(e.tid)).length>1)throw Error('Process console root is ambiguous');
        const processRoot=(readProcesses||readProcessControls) ? ['mnContextMenu','ConsoleForm','MF;ConsoleForm','MF;cntMain;tlbMainToolbar'].map(tid=>(roots.output.ui?.elements??[]).filter(e=>e.tid===tid))
          .find(xs=>xs.length===1)?.[0].ref : undefined;
        const outputRoot=readOutputs ? [preparedNodeContext.workflow_ref.prefix+';ViewsForm;BrowseView',preparedNodeContext.workflow_ref.prefix+';ViewsForm',preparedNodeContext.workflow_ref.prefix+';ModelForm;cmpDiagram']
          .map(tid=>(roots.output.ui?.elements??[]).filter(e=>e.tid===tid)).find(xs=>xs.length===1)?.[0].ref : undefined;
        const dialogRoot=tableDialog ? (roots.output.ui?.elements??[]).filter(e=>e.tid===tableDialog.table.table_tid+';ModalWindow_Browse'+(tableDialog.kind==='format'?'Format':'Filter')) : [];
        if(dialogRoot.length>1)throw new Error('Table dialog is ambiguous');
        const navigationRoot=readNavigation&&preparedNodeContext?(roots.output.ui?.elements??[]).find(e=>e.tid===preparedNodeContext.workflow_ref.prefix+';NavigationBar;NavigationPanel')?.ref:undefined;
        const graphRoot=preparedNodeContext?(roots.output.ui?.elements??[]).find(e=>e.tid===preparedNodeContext.workflow_ref.prefix+';ModelForm;cmpDiagram')?.ref:undefined;
        if(readNavigation&&!navigationRoot)throw Error('Prepared workflow navigation region unavailable');
        const outputEditors=['output_mapping','input_mapping'].includes(wizard?.stage)?(roots.output.ui?.elements??[]).filter(e=>e.tid===(wizard.stage==='input_mapping'?'EditTuneColumnDefForm':'EditColumnDefForm')):[];
        if(outputEditors.length>1)throw Error('Output field editor is ambiguous');
        const editorSuffix=wizard?.stage==='calculator'?';ExprDataEditForm':['grouping','datatovar'].includes(wizard?.stage)?';FactorEditDialog':null;
        const expressionEditors=editorSuffix?(roots.output.ui?.elements??[]).filter(e=>e.tid===wizard.root_tid+editorSuffix):wizard?.stage==='field_parameters'?(roots.output.ui?.elements??[]).filter(e=>['EditReformColumnDefForm',wizard.root_tid+';EditReformColumnDefForm'].includes(e.tid)):[];
        if(expressionEditors.length>1)throw Error('Calculator expression editor is ambiguous');
        // This is read-only root selection. The subsequent full read must prove
        // its native ownership before any dialog or mutation is admitted.
        const previewRoot=readPreview?(roots.output.ui?.elements??[]).find(e=>e.tid===preparedNodeContext.workflow_ref.prefix+';ModelForm;PreviewWindow')?.ref
          :wizard?.stage==='calculator'?(roots.output.ui?.elements??[]).find(e=>e.tid===wizard.root_tid+';CalcPreviewForm')?.ref:undefined;
        const filterDialogs=readFilter&&wizard?.stage==='row_filter'?(roots.output.ui?.elements??[]).filter(e=>
          [';ModalWindow_BetweenValuesEditor',';ModalWindow_ValueListEditor'].some(suffix=>e.tid===wizard.root_tid+suffix)):[];
        if(filterDialogs.length>1)throw Error('Filter dialog is ambiguous');
        const joinMenus=readJoin&&wizard?.stage==='join'?(roots.output.ui?.elements??[]).filter(e=>e.tid==='mn'):[];
        if(joinMenus.length>1)throw Error('Join link menu is ambiguous');
        const unionMenus=readUnion&&wizard?.stage==='union'?(roots.output.ui?.elements??[]).filter(e=>e.tid==='mnUnionGrid'):[];
        if(unionMenus.length>1)throw Error('Union automatic menu is ambiguous');
        const missingValuesDialogs=readMissingValues&&wizard?.stage==='missing_values'?(roots.output.ui?.elements??[]).filter(e=>/^msgbox(?:-\d+)?$/.test(e.tid??'')):[];
        if(missingValuesDialogs.length>1)throw Error('Missing values dialog is ambiguous');
        const crossTableEditors=readCrossTable&&wizard?.stage==='crosstable'?(roots.output.ui?.elements??[]).filter(e=>
          ['ColumnEditDialog','FactorEditDialog'].some(name=>e.tid===wizard.root_tid+';'+name)):[];
        if(crossTableEditors.length>1)throw Error('CrossTable editor is ambiguous');
        const samplingFactorEditors=readSampling&&['sampling','data_partition'].includes(wizard?.stage)?(roots.output.ui?.elements??[]).filter(e=>e.tid===wizard.root_tid+';FactorEditDialog'):[];
        if(samplingFactorEditors.length>1)throw Error('Sampling factor editor is ambiguous');
        const rolePortal=wizard?.stage==='input_mapping'&&portals[0]?.tid==='EditTuneColumnDefForm;cbxUsageType;boundlist'?portals[0].ref:undefined;
        const produceMenus=readMappings&&wizard?.stage==='output_mapping'?(roots.output.ui?.elements??[]).filter(e=>e.tid===wizard.root_tid+';DerivedDataSourceMappingEngineOutputPortWizard;btnProduceType;mn'||e.tid===wizard.root_tid+';DerivedDataSourceOutputSocketWizard;btnProduceType;mn'):[];
        if(produceMenus.length>1)throw Error('Derived output policy menu is ambiguous');
        const calculatorModeMenus=readCalculator&&wizard?.stage==='calculator'?(roots.output.ui?.elements??[]).filter(e=>e.tid===wizard.root_tid+';CalcDataWizard;btnCalcMode;mn'):[];
        if(calculatorModeMenus.length>1)throw Error('Calculator language menu is ambiguous');
        const replacementTypeMenus=readReplacement&&wizard?.stage==='replacement'?(roots.output.ui?.elements??[]).filter(e=>e.tid===wizard.root_tid+';ReplaceColumnsWizard;btnTypeChange;mn'):[];
        if(replacementTypeMenus.length>1)throw Error('Replacement type menu is ambiguous');
        const trainingRoot=readTraining?(roots.output.ui?.elements??[]).find(e=>e.tid==='mn')?.ref:undefined;
        const normEditor=(readClustering||readLogRegression)&&wizard?.stage==='normalization'?(roots.output.ui?.elements??[]).find(e=>e.tid===wizard.root_tid+';ColumnsEditForm')?.ref:undefined;
        const normPortal=(readClustering||readLogRegression)&&wizard?.stage==='normalization'&&portals[0]?.tid===wizard.root_tid+';ColumnsEditForm;cbxNormType;boundlist'?portals[0].ref:undefined;
        const treeEditor=readTrees&&wizard?.stage==='table_tree'?(roots.output.ui?.elements??[]).find(e=>e.tid==='EditDataTreeNodeDefForm')?.ref:undefined;
        const treeQuestion=readTrees&&wizard?.stage==='table_tree'&&roots.output.ui?.dialogs?.length===1?roots.output.ui.dialogs[0].ref:undefined;
        // Concat pickers are portal siblings of their factor dialog. Keep the
        // dialog's complete selected-field/option proof for keyboard selection.
        const groupingConcatPortal=wizard?.stage==='grouping'&&expressionEditors.length===1
          &&['cbxConcatSeparator','cbxConcatWrapper','fc;cbxConcatSort'].some(k=>portals[0]?.tid===wizard.root_tid+';FactorEditDialog;cntCheckboxes;fs;'+k+';boundlist')?expressionEditors[0].ref:undefined;
        const region = groupingConcatPortal ?? (readTrees&&wizard?.stage==='table_tree'?portals[0]?.ref:undefined) ?? treeEditor ?? treeQuestion ?? ownedErrorToast?.ref ?? normPortal ?? normEditor ?? trainingRoot ?? samplingFactorEditors[0]?.ref ?? crossTableEditors[0]?.ref ?? missingValuesDialogs[0]?.ref ?? rolePortal ?? produceMenus[0]?.ref ?? replacementTypeMenus[0]?.ref ?? calculatorModeMenus[0]?.ref ?? unionMenus[0]?.ref ?? joinMenus[0]?.ref ?? filterDialogs[0]?.ref ?? previewRoot ?? dialogRoot[0]?.ref ?? outputEditors[0]?.ref ?? navigationRoot ?? processRoot ?? outputRoot ?? (portals.length===1 ? portals[0].ref : expressionEditors[0]?.ref ?? (wizard?.status === 'observed' ? wizard.root_ref : graphRoot));
        // The fixed guards name the wizard, its owner and its buttons with any region, also with its Close button alone.
        const closeButton=wizard?.status==='observed'?(roots.output.ui?.elements??[]).find(e=>e.tid===wizard.root_tid+';btnClose')?.ref:undefined;
        const root=tooLarge.has(region)?closeButton??region:region;
        if (observationNow() >= deadline) break;
        // Polling repaints the native process console. Read its cache before
        // issuing final UI refs/epoch, so those refs do not age across the
        // separate native transport. The exact node context must still match.
        let nativeProcesses=readProcesses&&!pollExecution?await read(processCode,
          {timeout:readTimeout()}):null;
        if (observationNow() >= deadline) break;
        const detail = await readUi({ mode: 'observe', operation_id: id,
          ...boundOptions,
          root_ref: root, expected_origin: targetOrigin, expected_build: targetBuild,
          ...(importColumnPage===undefined?{}:{import_column_page:importColumnPage}),
          ...(outputColumnPage===undefined?{}:{output_column_page:outputColumnPage}),
          ...(tableFormatPage===undefined?{}:{table_format_page:tableFormatPage}) },pollExecution);
        if(pollExecution){
          if(observationNow()>=deadline)break;
          ({result,nativeProcesses}=detail);
        }else result=detail;
        if(result.status==='SUCCEEDED'&&readMissingValues&&result.output.wizard?.stage==='missing_values'&&result.output.ui.dialogs.length===1){
          // Ext's message box has no root data-tid. Re-read its observed portal;
          // native field ownership and exact prompt controls are checked below.
          result=await read(makeWorkspaceUiCode({mode:'observe',operation_id:id,...boundOptions,
            root_ref:result.output.ui.dialogs[0].ref,expected_origin:targetOrigin,expected_build:targetBuild}),
          {timeout:readTimeout()});
        }
        if(result.status==='SUCCEEDED' && wizardConfirmationOwner(result.output,wizardConfirmation)) {
          // The native message box is a portal outside the wizard subtree.
          const dialog=result.output.ui.dialogs[0];
          result=await read(makeWorkspaceUiCode({mode:'observe',operation_id:id,...boundOptions,
            root_ref:dialog.ref,expected_origin:targetOrigin,expected_build:targetBuild}),
          {timeout:readTimeout()});
        }
        if (result.status !== 'SUCCEEDED') {
          if(releaseWizard&&closeButton&&root!==closeButton&&scanRefusal(result,'workspace.observe')) {
            tooLarge.add(root);
            resetPollSample();
            await entry('node_observation_narrowed',{step,sample,internal_operation_id:id,condition,outcome:structuredClone(result)});
            satisfied=false;confirmations=0;previousIdentity=undefined;
            continue;
          }
          // A wall-clock scan can expire under contention without producing
          // refs or effects. Rediscover within this same observation deadline;
          // work/element limits and uncertain gestures are never retried here.
          if (timeScanRefusal(result,'workspace.observe')) {
            assertContext(roots.output,true,tableDialog,true);
            resetPollSample();
            await entry('node_observation_scan_retried',{step,sample,internal_operation_id:id,
              ...pollAttemptDetails(),condition,stage:'detail',outcome:structuredClone(result)});
            satisfied=false;confirmations=0;previousIdentity=undefined;
            continue;
          }
          // A closing modal can disappear after root discovery. Only this
          // strict read-only refusal permits rediscovery, never replay a gesture.
          if (root && rootRefreshes < 2 && result.status === 'NOT_APPLIED'
            && result.action_key === 'workspace.observe' && result.phase === 'observing'
            && result.error?.code === 'UI_ROOT_STALE' && result.effect_possible === false
            && result.cleanup_complete === true) {
            assertContext(roots.output, true, tableDialog, true);
            resetPollSample();
            await entry('node_observation_root_refreshed', {step, sample, internal_operation_id:id,
              ...pollAttemptDetails(),refresh:++rootRefreshes, condition, outcome:structuredClone(result)});
            confirmations=0;previousIdentity=undefined;
            continue;
          }
          await entry('node_observation_refused', {step, sample, internal_operation_id:id,
            condition, outcome:structuredClone(result)});
          const error = new Error('Node procedure observation is incomplete' +
            (typeof result.error?.code === 'string' ? ': ' + result.error.code : ''));
          error.nodeObservationRefusal = structuredClone(result);
          throw error;
        }
        assertSettlement(result.output);
        if(readPreview){
          result.output.node_preview_schema=await read(makeNodePreviewSchemaCode(preparedNodeContext),{timeout:readTimeout()});
        }
        if(readFilter){
          result.output.node_filter=await read(makeFilterContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_filter.node_context&&JSON.stringify(canonical(result.output.node_filter.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Native filter context changed during observation');
          const control=controlVariableMapping(operation);if(control)nameFilterVariables(result.output,control);
        }
        if(readMissingValues){
          result.output.node_missing_values=await read(makeMissingValuesContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_missing_values.node_context&&JSON.stringify(canonical(result.output.node_missing_values.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Native missing values context changed during observation');
        }
        // CrossTable modal ownership is attested by its native cached record,
        // before a modal can pass the context gate or authorize any action.
        if(readCrossTable&&result.output.wizard?.stage==='crosstable'){
          result.output.node_crosstable=await read(makeCrossTableContextCode(preparedNodeContext),{timeout:readTimeout()});
          const native=result.output.node_crosstable;
          if(native.node_context&&JSON.stringify(canonical(native.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))
            throw Error('CrossTable native owner changed during observation');
        }
        if(readAssnRules){
          result.output.node_assn_rules=await read(makeAssnRulesContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_assn_rules.node_context&&JSON.stringify(canonical(result.output.node_assn_rules.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Association rules native owner changed during observation');
        }
        if(readLogRegression){
          result.output.node_logregression=await read(makeLogRegressionContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_logregression.node_context&&JSON.stringify(canonical(result.output.node_logregression.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Logistic regression native owner changed during observation');
        }
        if(readLinRegression){
          result.output.node_linregression=await read(makeLinRegressionContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_linregression.node_context&&JSON.stringify(canonical(result.output.node_linregression.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Linear regression native owner changed during observation');
        }
        if(readAutoCorrelation){
          result.output.node_auto_correlation=await read(makeAutoCorrelationContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_auto_correlation.node_context&&JSON.stringify(canonical(result.output.node_auto_correlation.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Autocorrelation native owner changed during observation');
        }
        if(readPython){
          result.output.node_python=await read(makePythonContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_python.node_context&&JSON.stringify(canonical(result.output.node_python.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Python native owner changed during observation');
        }
        if(readCorrAnalysis){
          result.output.node_corr_analysis=await read(makeCorrAnalysisContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_corr_analysis.node_context&&JSON.stringify(canonical(result.output.node_corr_analysis.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Correlation native owner changed during observation');
        }
        if(readFactorAnalysis){
          result.output.node_factor_analysis=await read(makeFactorAnalysisContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_factor_analysis.node_context&&JSON.stringify(canonical(result.output.node_factor_analysis.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Factor analysis native owner changed during observation');
        }
        if(readClustering){
          result.output.node_clustering=await read(makeClusteringContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_clustering.node_context&&JSON.stringify(canonical(result.output.node_clustering.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Clustering native owner changed during observation');
        }
        if(readTrees&&result.output.wizard?.stage==='table_tree'){
          result.output.node_tree=await read(makeTreeWizardContextCode(preparedNodeContext),{timeout:readTimeout()});
          if(result.output.node_tree.node_context&&JSON.stringify(canonical(result.output.node_tree.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))throw Error('Tree conversion native owner changed during observation');
        }
        if(readDataToVar&&result.output.wizard?.stage==='datatovar'
          &&result.output.ui.dialogs.some(d=>d.identity?.anchor_tid===result.output.wizard.root_tid+';FactorEditDialog')){
          result.output.node_datatovar=await read(makeDataToVarContextCode(preparedNodeContext),{timeout:readTimeout()});
          const native=result.output.node_datatovar;
          if(native.node_context&&JSON.stringify(canonical(native.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))
            throw Error('Table-to-variables factor native owner changed during observation');
        }
        if(readSampling&&['sampling','data_partition'].includes(result.output.wizard?.stage)
          &&result.output.ui.dialogs.some(d=>d.identity?.anchor_tid===result.output.wizard.root_tid+';FactorEditDialog')){
          result.output.node_sampling=await read(makeSamplingContextCode(preparedNodeContext),{timeout:readTimeout()});
          const native=result.output.node_sampling;
          if(native.node_context&&JSON.stringify(canonical(native.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))
            throw Error('Sampling factor native owner changed during observation');
        }
        try {
          assertContext(result.output, true, tableDialog, false, wizardConfirmation);
        } catch (error) {
          // Keep the native read that caused the refusal; it must never become
          // a usable snapshot or authorize a gesture.
          await entry('node_observation_context_refused', {step, sample, internal_operation_id:id,
            condition, reason:error.message, outcome:structuredClone(result)});
          const dialogs=result.output.ui?.dialogs;let words='';
          if(error.message==='Node procedure is blocked by a mask or dialog'&&dialogs?.length
              &&!signal?.aborted&&observationNow()+MIN_OBSERVATION_READ_MS<deadline) {
            try {
              const snapshot=await read(makeBlockingWindowDiagnosticCode({refs:dialogs.map(d=>d.ref),origin:targetOrigin,build:targetBuild}),{timeout:readTimeout()});
              words=windowWords(snapshot);
              await entry('node_blocking_window_native',{step,sample,internal_operation_id:id,condition,snapshot});
            } catch {
              await entry('node_blocking_window_native_unavailable',{step,sample,internal_operation_id:id,condition}).catch(()=>{});
            }
          }
          const blocker=dialogs?.length===1&&dialogs[0].text==='[outside selected root]'?dialogs[0]:null;
          // Inspect this already observed portal for diagnostics only. It is
          // never promoted to a usable node snapshot or dismissed as owned.
          if(error.message==='Node procedure is blocked by a mask or dialog'&&typeof blocker?.ref==='string'
              &&!signal?.aborted&&observationNow()+MIN_OBSERVATION_READ_MS<deadline) {
            try {
              const detail=await read(makeWorkspaceUiCode({mode:'observe',operation_id:id,...boundOptions,
                root_ref:blocker.ref,expected_origin:targetOrigin,expected_build:targetBuild}),{timeout:readTimeout()});
              await entry('node_blocking_dialog_observed',{step,sample,internal_operation_id:id,
                condition,dialog_ref:blocker.ref,outcome:structuredClone(detail)});
            } catch(inspectionError) {
              await entry('node_blocking_dialog_observation_failed',{step,sample,internal_operation_id:id,
                condition,dialog_ref:blocker.ref,reason:String(inspectionError?.message??inspectionError)}).catch(()=>{});
            }
          }
          // The outcome of the last gesture is in the journal by now, and nothing here repeats that gesture.
          if(error.message==='Node procedure is blocked by a mask or dialog'&&dialogs?.length===1&&dialogs[0].native_error===true
              &&!signal?.aborted&&now()+MIN_OBSERVATION_READ_MS<operation.deadline) {
            const asked=now();
            const answered=await answerClientError(operation,{origin:targetOrigin,build:targetBuild,record:event=>entry(event.phase,{step,...event}),
              run:code=>execute(code,{timeout:MIN_OBSERVATION_READ_MS})});
            if(answered?.status==='closed') {
              const stopped=releaseWizard||quietGraph?null:await clientErrorStop(result.output);
              if(stopped)throw Error(clientErrorNote(answered)+' '+stopped);
              if(!settleWizard&&!settleOutputPort)deadline=Math.min(operation.deadline,deadline+now()-asked);
              resetPollSample();
              satisfied=false;confirmations=0;previousIdentity=undefined;
              continue;
            }
            if(answered)error.message=clientErrorNote(answered);
          }
          if(words){error.windowWords=words;error.message+='. Loginom shows '+words;}
          throw error;
        }
        // Reporting a failure without toast ownership grants no UI action, including dismiss.
        // Ordinary release may only wait for that exact notification to expire.
        if(reportedErrorToast&&result.output.ui.dialogs.length) {
          const portal=result.output.ui.dialogs[0];
          if(result.output.ui.dialogs.length!==1||portal.ref!==reportedErrorToast.ref||portal.identity?.anchor_tid!=='toast')
            throw Error('Reported error notification changed during release');
          const detail=await readUi({mode:'observe',operation_id:id,...boundOptions,root_ref:portal.ref,
            node_error_toast_observation:true,expected_origin:targetOrigin,expected_build:targetBuild});
          if(detail.status!=='SUCCEEDED')throw Error('Reported error notification could not be observed during release');
          assertContext(detail.output,true);
          if(JSON.stringify(detail.output.ui.dialogs[0]?.error_toast)!==JSON.stringify(reportedErrorToast.error_toast))
            throw Error('Reported error notification changed during release');
          await entry('node_reported_error_toast_wait',{step,sample,internal_operation_id:id,condition,outcome:structuredClone(detail)});
          satisfied=false;confirmations=0;previousIdentity=undefined;
          continue;
        }
        reportedErrorToast=undefined;
        if(result.output.geometry)lastGeometry=structuredClone(result.output.geometry);
        if(readNavigation)result.output.node_navigation_read=true;
        if(readProcessControls)result.output.node_process_controls_read=true;
        if(readProcesses) {
          result.output.node_processes=nativeProcesses;
          if(nativeProcesses.node_context&&JSON.stringify(canonical(nativeProcesses.node_context))
            !==JSON.stringify(canonical(result.output.prepared_node_context))) {
            const {locked:nativeLocked,...nativeOwner}=nativeProcesses.node_context;
            const {locked:uiLocked,...uiOwner}=result.output.prepared_node_context;
            // Execute/completion can change FLocked between these two reads.
            // Discard the mixed snapshot; never use it to authorize a gesture.
            if(nativeOwner.verified===true&&nativeOwner.surface==='graph'
              &&typeof nativeLocked==='boolean'&&typeof uiLocked==='boolean'&&nativeLocked!==uiLocked
              &&JSON.stringify(canonical(nativeOwner))===JSON.stringify(canonical(uiOwner))) {
              resetPollSample();
              await entry('node_observation_lock_retried',{step,sample,internal_operation_id:id,condition,
                ...pollAttemptDetails(),
                native_node_context:structuredClone(nativeProcesses.node_context),
                ui_node_context:structuredClone(result.output.prepared_node_context)});
              satisfied=false;confirmations=0;previousIdentity=undefined;
              continue;
            }
            throw new Error('Native process/output context changed during observation');
          }
        }
        if(readTraining)result.output.node_training_read=true;
        if(boundWizardConfirmation(result.output,wizardConfirmation))result.output.node_wizard_confirmation=structuredClone(wizardConfirmation);
        // These are bounded reads of native UI caches and DOM, guarded by the
        // prepared node before and after. Preserve them in the same journal
        // observation; they are not an execution or data-freshness claim.
        for (const [requested,key,makeCode] of [[readOutputs,'node_outputs',makeNodeOutputContextCode], [readMappings,'node_mapping',makeNodeMappingContextCode],
          [readSmoothing,'node_smoothing',makeSmoothingContextCode], [readCoarseClasses,'node_coarse_classes',makeCoarseClassesContextCode], [readBinning,'node_binning',makeBinningContextCode], [readTrees,'node_tree',makeTreeWizardContextCode], [readSampling,'node_sampling',makeSamplingContextCode], [readElimOutlier,'node_elim_outlier',makeElimOutlierContextCode], [readSlidingWindow,'node_sliding_window',makeSlidingWindowContextCode], [readCollapse,'node_collapse',makeCollapseContextCode], [readDateTime,'node_date_time',makeDateTimeContextCode], [readDuplicates,'node_duplicates',makeDuplicatesContextCode], [readEnrich,'node_enrich',makeEnrichContextCode], [readColUnion,'node_col_union',makeColUnionContextCode], [readUnion,'node_union',makeUnionContextCode], [readUngroup,'node_ungroup',makeUngroupContextCode], [readJoin,'node_join',makeJoinContextCode], [readVariablesColumnUnion,'node_variables_column_union',makeVariablesColumnUnionContextCode], [readVariablesCalculator,'node_variables_calculator',makeVariablesCalculatorContextCode], [readCalculator,'node_calculator',makeCalculatorContextCode], [readSupernode,'node_supernode',makeSupernodeContextCode], [readJavascript,'node_javascript_schema',makeJavascriptSchemaContextCode], [readGrouping,'node_grouping',makeGroupingContextCode], [readDataToVar,'node_datatovar',makeDataToVarContextCode], [readReplacement,'node_replacement',makeReplacementContextCode], [readVariablesToTable,'node_variables_to_table',makeVariablesToTableContextCode], [readSorting,'node_sorting',makeSortingContextCode], [readReform,'node_reform',makeReformContextCode]]) {
          if (!requested) continue;
          if (observationNow() >= deadline) break;
          const native=await read(key==='node_mapping'?makeCode(preparedNodeContext,mappingEditorBinding):makeCode(preparedNodeContext),{timeout:readTimeout()});
          result.output[key]=native;
          if(key==='node_mapping'&&mappingEditorBinding)result.output.node_mapping_editor=structuredClone(mappingEditorBinding);
          if(native.node_context && JSON.stringify(canonical(native.node_context))!==JSON.stringify(canonical(result.output.prepared_node_context)))
            throw new Error('Native process/output context changed during observation');
        }
        if(tablePage) {
          if(observationNow()>=deadline)break;
          result.output.node_table_request=structuredClone(tablePage);
          result.output.node_table=await read(makeNodeTableContextCode(preparedNodeContext,tablePage.table,tablePage.page),
            {timeout:readTimeout()});
        }
        if(observationNow()>=deadline)break;
        if(tableDialog) {
          const tables=result.output.node_outputs?.tables??[];
          if(result.output.node_outputs?.verified!==true || tables.filter(t=>t.active&&t.view_guid===tableDialog.table.view_guid
            &&t.port_guid===tableDialog.table.port_guid&&t.table_tid===tableDialog.table.table_tid).length!==1)throw new Error('Table dialog owner changed');
          result.output.node_table_dialog=structuredClone(tableDialog);
        }
        const ws=result.output,w=ws.wizard,n=ws.prepared_node_context;
        // An owned input wizard can expose its controls before its addressed
        // definition is ready, without a loading mask. Rediscover read-only
        // under the original node deadline, retaining the exact page and owner.
        if(settlingDefinition || outputColumnPage && preparedNodeContext && n?.verified===true
          &&n.surface==='wizard'&&w?.status==='observed'&&w.stage==='input_mapping'&&n.tid===w.root_tid
          &&w.output_columns?.page?.status==='unverified_definition_page'&&!ws.ui.dialogs.length&&!ws.ui.masks.length) {
          const expected=settlingDefinition??{root_ref:w.root_ref,root_tid:w.root_tid,stage:w.stage,node:structuredClone(n)};
          const page=w?.output_columns?.page;
          if(w?.status!=='observed'||w.root_ref!==expected.root_ref||w.root_tid!==expected.root_tid||w.stage!==expected.stage
            ||n?.verified!==true||n.surface!=='wizard'||n.tid!==expected.node.tid
            ||!['document_id','workflow_id','node_id','input_port','output_port'].every(k=>JSON.stringify(n[k])===JSON.stringify(expected.node[k]))
            ||ws.ui.dialogs.length||page?.offset!==outputColumnPage.offset||page.limit!==outputColumnPage.limit
            ||!['unverified_definition_page','complete_definition_page','rendered_definition_window'].includes(page.status))
            throw Error('Input definition loading context changed');
          settlingDefinition=expected;
          deadline=operation.deadline;
        }
        const ownWizardMask=preparedNodeContext&&n?.verified===true&&n.surface==='wizard'&&w?.status==='observed'
          &&n.tid===w.root_tid&&ws.ui.dialogs.length===0&&ws.ui.masks.length>0
          &&ws.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref&&(m.ref===w.root_ref&&m.target_tid===w.root_tid
            ||m.import_preview_owner_ref===w.root_ref||m.wizard_loading_owner_ref===w.root_ref));
        const returnedGraph=settleWizard&&n?.verified===true&&n.surface==='graph'&&w?.status==='absent'
          &&['document_id','workflow_id','node_id'].every(k=>n[k]===settleWizard.node[k])&&ws.ui.dialogs.length===0
          &&ws.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref&&m.target_tid===ws.workflow_ref.prefix+';ModelForm'&&m.graph_loading_owner_ref);
        if(settlingWizard||(ownWizardMask||returnedGraph&&ws.ui.masks.length)&&(!releaseWizard||settleWizard)) {
          const expected=settlingWizard??{root_ref:w.root_ref,node:structuredClone(n)};
          if(!returnedGraph&&(w?.status!=='observed'||w.root_ref!==expected.root_ref||n?.surface!=='wizard'
              ||!['input_port','output_port'].every(k=>JSON.stringify(n[k])===JSON.stringify(expected.node[k])))
            ||!['document_id','workflow_id','node_id'].every(k=>n[k]===expected.node[k])
            ||ws.ui.dialogs.length||ws.ui.masks.length&&!ownWizardMask&&!returnedGraph
            ||settleWizard&&(!returnedGraph&&(settleWizard.graph_only||w.root_ref!==settleWizard.root_ref)
              ||!['document_id','workflow_id','node_id'].every(k=>n[k]===settleWizard.node[k])))
            throw Error('Owned wizard loading context changed');
          if(ownWizardMask||returnedGraph&&ws.ui.masks.length){settlingWizard=expected;deadline=Math.min(operation.deadline,settleWizard?.deadline??Infinity);}
        }
        // Train/Execute can fail immediately and leave an error portal outside
        // this read's root. A fresh group requires strict native child proof.
        // Validation before a process exists may only report and stop.
        const ownToastMasks=state=>state.ui.masks.length>0&&state.ui.masks.every(m=>
          ['busy','modal_background'].includes(m.kind)&&!m.dialog_ref&&m.graph_loading_owner_ref
          &&m.target_tid===preparedNodeContext?.workflow_ref.prefix+';ModelForm');
        if(settlingErrorToast&&(ws.ui.dialogs.length!==1||ws.ui.dialogs[0].ref!==settlingErrorToast.ref))
          throw Error('Owned execution error toast settlement context changed');
        const toastGate={launch_bound:!!launchEvidence,dialog_unique:result.output.ui.dialogs.length===1,
          toast_identity:result.output.ui.dialogs[0]?.identity?.anchor_tid==='toast',
          node_surface:result.output.prepared_node_context?.surface==='graph',node_unlocked:result.output.prepared_node_context?.locked===false,
          wizard_absent:result.output.wizard?.status==='absent',masks_absent:!result.output.ui.masks.length};
        if(!ownedErrorToast&&result.output.ui.dialogs.some(d=>d.identity?.anchor_tid==='toast')&&Object.values(toastGate).some(ok=>!ok))
          await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,stage:'error_toast_gate',
            reason:'Owned execution error toast gate refused',checks:toastGate,failed_conditions:Object.keys(toastGate).filter(k=>!toastGate[k]),
            launch:structuredClone(launchEvidence??null),outcome:structuredClone(result)});
        if(Object.entries(toastGate).every(([key,ok])=>ok||key==='masks_absent'&&ownToastMasks(result.output))) {
          if(ownToastMasks(result.output)) {
            // Native history deliberately refuses while the graph is masked.
            // Only bind a read-only wait here; prove history after it clears.
            const portal=result.output.ui.dialogs[0],detail=await readUi({mode:'observe',operation_id:id,...boundOptions,
              root_ref:portal.ref,node_error_toast_observation:true,download_toast_observation:true,
              expected_origin:targetOrigin,expected_build:targetBuild});
            if(detail.status!=='SUCCEEDED')throw Error('Owned execution error toast could not be observed under graph mask');
            assertContext(detail.output,true);
            const state=detail.output,dialog=state.ui.dialogs[0];
            if(state.ui.masks.length) {
              const toastFailures=dialog?.error_toast_diagnostic?.failed_conditions;
              const checks={toast_error_kind:dialog?.error_toast?.kind==='error'
                  ||toastFailures?.length===1&&toastFailures[0]==='message_bounded',dialog_unique:state.ui.dialogs.length===1,
                toast_identity:dialog?.identity?.anchor_tid==='toast',dialog_ref:dialog?.ref===portal.ref,
                browser_document:state.dom_epoch.document===launchEvidence.browser_document,
                after_launch:now()>=launchEvidence.started_at,launch_wait_active:now()<operation.deadline,
                toast_absent_before_launch:launchEvidence.toast_absent===true,
                exclusive_operation:operation.exclusiveNodeExecution?.()===true,
                node_surface:state.prepared_node_context.surface==='graph',node_unlocked:state.prepared_node_context.locked===false,
                wizard_absent:state.wizard?.status==='absent',masks_owned:ownToastMasks(state),
                masks_unchanged:state.ui.masks.every(m=>result.output.ui.masks.some(old=>m.ref===old.ref
                  &&m.graph_loading_owner_ref===old.graph_loading_owner_ref)),
                same_wait:!settlingErrorToast||dialog?.ref===settlingErrorToast.ref
                  &&JSON.stringify(dialog?.error_toast)===JSON.stringify(settlingErrorToast.error_toast)
                  &&state.ui.masks.every(m=>settlingErrorToast.masks.some(old=>m.ref===old.ref
                    &&m.graph_loading_owner_ref===old.graph_loading_owner_ref))};
              if(Object.values(checks).some(ok=>!ok)) {
                await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,
                  reason:'Owned execution error toast mask ownership refused',checks,
                  failed_conditions:Object.keys(checks).filter(k=>!checks[k]),outcome:structuredClone(detail)});
                throw Error('Owned execution error toast mask ownership refused');
              }
              settlingErrorToast??={...structuredClone(dialog),masks:structuredClone(state.ui.masks)};
              await entry('node_execution_error_toast_mask_wait',{step,sample,internal_operation_id:id,condition,checks,
                launch:structuredClone(launchEvidence),outcome:structuredClone(detail)});
              satisfied=false;confirmations=0;previousIdentity=undefined;
              continue;
            }
          }
          const portal=result.output.ui.dialogs[0],native=await read(makeNodeProcessContextCode(preparedNodeContext,{errorToast:true}),{timeout:readTimeout()});
          const detail=await readUi({mode:'observe',operation_id:id,...boundOptions,root_ref:portal.ref,
            node_error_toast_observation:true,download_toast_observation:true,expected_origin:targetOrigin,expected_build:targetBuild});
          if(detail.status!=='SUCCEEDED')await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,
            stage:'error_toast_detail',reason:'Owned execution error toast detail refused',failed_conditions:['detail_succeeded'],
            launch:structuredClone(launchEvidence),native_processes:structuredClone(native),outcome:structuredClone(detail)});
          if(detail.status==='SUCCEEDED') {
            try {assertContext(detail.output,true);}
            catch(error){
              await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,stage:'error_toast_context',
                reason:String(error.message),failed_conditions:['detail_context'],launch:structuredClone(launchEvidence),
                expected:structuredClone(preparedNodeContext),native_processes:structuredClone(native),outcome:structuredClone(detail)});
              throw error;
            }
            const state=detail.output,dialog=state.ui.dialogs[0],toast=dialog?.error_toast;
            let child,execution,proofStage='identify_new_execution',nativeProofError;
            try {execution=identifyNewExecution(launchEvidence.baseline,native);proofStage='select_failed_execution_child';child=selectFailedExecutionChild(execution,native);}
            catch(error) {nativeProofError={stage:proofStage,condition:String(error.message)};}
            const closes=state.ui.elements.filter(e=>e.tid==='toast;p.h;close'&&e.signature?.dialog_ref===portal.ref&&e.enabled===true&&e.allowed_actions.includes('click'));
            const checks={new_execution_group:!!execution,failed_owned_child:!!child,toast_error_kind:toast?.kind==='error',
              // Loginom renders stack line breaks as <br>; textContent omits
              // those newlines, preserving every other character of the error.
              toast_message_matches:!!child&&!child.error_details_omitted&&(toast?.message?.trim()===child.error_details.trim()
                ||toast?.message?.trim()===child.error_details.trim().replace(/\r?\n/g,'')),toast_caption_matches:!!child&&toast?.caption===child.caption+':',
              dialog_unique:state.ui.dialogs.length===1,dialog_ref:dialog?.ref===portal.ref,close_unique:closes.length===1,
              browser_document:state.dom_epoch.document===launchEvidence.browser_document,after_launch:now()>=launchEvidence.started_at,
              native_context:JSON.stringify(canonical(native.node_context))===JSON.stringify(canonical(state.prepared_node_context)),
              node_surface:state.prepared_node_context.surface==='graph',node_unlocked:!state.prepared_node_context.locked,
              wizard_absent:state.wizard?.status==='absent',masks_absent:!state.ui.masks.length};
            let unchangedHistory=false;
            try {
              const current=captureExecutionBaseline(native,launchEvidence.baseline.node);
              unchangedHistory=current.root_id===launchEvidence.baseline.root_id
                &&JSON.stringify(canonical(current.roots))===JSON.stringify(canonical(launchEvidence.baseline.roots))
                &&current.roots.every(root=>root.completed===true||root.terminal===true);
            } catch { /* Missing/ambiguous native history never enables the fallback. */ }
            const reportChecks={...Object.fromEntries(Object.entries(checks).filter(([key])=>
              !['new_execution_group','failed_owned_child','toast_message_matches','toast_caption_matches'].includes(key))),
              no_new_execution:!execution&&unchangedHistory,
              toast_absent_before_launch:launchEvidence.toast_absent===true,
              launch_wait_active:now()<operation.deadline,
              exclusive_operation:operation.exclusiveNodeExecution?.()===true};
            const mayCloseToast=Object.values(checks).every(Boolean),mayReportToast=Object.values(reportChecks).every(Boolean);
            let nativeFailure;
            if(!mayCloseToast&&checks.native_context&&execution&&(child?.error_details_omitted===true
              ||native.processes.some(process=>process.record_id===execution.group_record_id&&process.error_details_omitted===true))) {
              try {nativeFailure=child?failedExecutionChildError(execution,child,channel.nativeErrorText)
                :verifyFailedExecution(execution,native,channel.nativeErrorText).error;}
              catch(error) {nativeProofError={stage:child?'format_failed_execution_child':'verify_failed_execution',condition:String(error.message)};}
            }
            if(settlingErrorToast&&(dialog?.ref!==settlingErrorToast.ref
              ||JSON.stringify(toast)!==JSON.stringify(settlingErrorToast.error_toast)
              ||state.ui.masks.some(m=>!settlingErrorToast.masks.some(old=>m.ref===old.ref
                &&m.graph_loading_owner_ref===old.graph_loading_owner_ref))))
              throw Error('Owned execution error toast settlement context changed');
            const toastFailure=owned=>{
              const message=channel.nativeErrorText(toast.message);
              return {code:'NODE_EXECUTION_FAILED',message:owned?message:('Loginom сообщил после запуска: '+message).slice(0,1000).trimEnd(),
                native:{source:owned?'loginom_error_toast':'loginom_post_launch_error_toast',message,
                  node:structuredClone(launchEvidence.baseline.node),launch_operation_id:launchEvidence.operation_id,
                  ...(owned?{execution_id:execution.execution_id,
                    process_id:child.process_id,process_record_id:child.record_id}:{attribution:'own_action_wait'})}};
            };
            if(nativeFailure||mayReportToast&&!settleReportedErrorToast) {
              const failure=nativeFailure??toastFailure(false);
              const saved=await entry('node_execution_error_toast_observed',{step,sample,internal_operation_id:id,
                launch:structuredClone(launchEvidence),checks:nativeFailure?checks:reportChecks,failure,native_processes:native,outcome:structuredClone(detail)});
              if(JSON.stringify(saved?.failure)!==JSON.stringify(failure)||!saved?.outcome?.output)throw Error('Native error toast was not durably acknowledged');
              reportedErrorToast=structuredClone(dialog);launchEvidence=undefined;snapshot=null;evidenceSnapshot=null;
              if(releaseWizard){satisfied=false;confirmations=0;previousIdentity=undefined;continue;}
              throw Object.assign(Error(failure.message),{nodeExecutionFailure:failure});
            }
            if(!mayCloseToast)await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,
              stage:'error_toast_owner',reason:'Owned execution error toast ownership refused',checks,
              failed_conditions:Object.keys(checks).filter(k=>!checks[k]),report_checks:reportChecks,
              report_failed_conditions:Object.keys(reportChecks).filter(k=>!reportChecks[k]),native_proof_error:nativeProofError??null,
              launch:structuredClone(launchEvidence),native_processes:structuredClone(native),
              execution:structuredClone(execution??null),child:structuredClone(child??null),outcome:structuredClone(detail),initial_outcome:structuredClone(result)});
            if(mayCloseToast||settleReportedErrorToast&&mayReportToast) {
              const failure=toastFailure(mayCloseToast);
              const saved=await entry('node_execution_error_toast_observed',{step,sample,internal_operation_id:id,
                launch:structuredClone(launchEvidence),failure,native_processes:native,outcome:structuredClone(detail)});
              if(JSON.stringify(saved?.failure)!==JSON.stringify(failure)||!saved?.outcome?.output)throw Error('Native error toast was not durably acknowledged');
              const error=Object.assign(Error(failure.message),{nodeExecutionFailure:failure});
              ownedErrorToast=structuredClone(dialog);snapshot=structuredClone(state);evidenceSnapshot=structuredClone(saved.outcome.output);
              launchEvidence=undefined;
              try {await channel.perform({condition:'close own native execution error toast',confirmIdentity:s=>s.dom_epoch,
                ready:s=>s.ui.dialogs.length===1&&s.ui.dialogs[0].ref===portal.ref
                  &&JSON.stringify(s.ui.dialogs[0].error_toast)===JSON.stringify(toast)
                  &&s.prepared_node_context?.surface==='graph'&&s.prepared_node_context.locked===false
                  &&s.wizard?.status==='absent'&&!s.ui.masks.length
                  &&s.ui.elements.filter(e=>e.tid==='toast;p.h;close'&&e.signature?.dialog_ref===portal.ref&&e.allowed_actions.includes('click')).length===1,
                resolve:s=>({verb:'click',ref:s.ui.elements.find(e=>e.tid==='toast;p.h;close').ref}),
                identity:()=>({node:failure.native.node,toast:portal.ref})});}
              catch(cleanupError){await entry('node_execution_error_toast_cleanup_failed',{step,reason:String(cleanupError.message)});}
              finally {ownedErrorToast=undefined;snapshot=null;evidenceSnapshot=null;}
              throw error;
            }
          }
        }
        const consoleGrids=state=>state.ui.elements.filter(e=>e.tid==='ConsoleForm;ProgressForm;trpProgress;grd;tbl'
          ||e.tid==='MF;ConsoleForm;ProgressForm;trpProgress;grd;tbl');
        if(settleProcessConsole&&(settleProcessConsole.quiet||settlingConsole||result.output.prepared_node_context?.locked===true||result.output.ui.masks.length
          &&(result.output.ui.elements.some(e=>e.tid==='MF;cntMain;tlbMainToolbar;btnProgress')||consoleGrids(result.output).length===1))){
          const state=result.output,buttons=state.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar;btnProgress');
          // The console this launch pinned hides the toolbar button from its scope.
          // Its unique grid then stands for the console; every other guard stays.
          const pinned=buttons.length===0&&consoleGrids(state).length===1;
          const checks={
            node_surface:state.prepared_node_context?.surface==='graph',
            node_lock:typeof state.prepared_node_context?.locked==='boolean',
            dialogs_absent:state.ui.dialogs.length===0,
            wizard_absent:state.wizard?.status==='absent',
            ...(pinned?{console_unique:true}:{
              progress_unique:buttons.length===1,
              progress_ref:buttons.length===1&&buttons[0].ref===settleProcessConsole.ref,
              progress_enabled:buttons.length===1&&buttons[0].enabled===true,
              progress_click:buttons.length===1&&buttons[0].allowed_actions.includes('click'),
              progress_signature:buttons.length===1&&JSON.stringify(canonical(buttons[0].signature))===JSON.stringify(canonical(settleProcessConsole.signature))}),
            masks_owned:state.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref
              &&m.target_tid===preparedNodeContext.workflow_ref.prefix+';ModelForm')
          };
          if(Object.values(checks).some(ok=>!ok)){
            await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,
              reason:'Owned process console settlement context changed',
              failed_conditions:Object.keys(checks).filter(key=>!checks[key]),outcome:structuredClone(result)});
            throw Error('Owned process console settlement context changed');
          }
          // Only the confirmed launch's own loading mask may outlive the local
          // readiness window. Keep the parent deadline and authorize no action.
          if(state.ui.masks.length||state.prepared_node_context.locked){settlingConsole=true;deadline=operation.deadline;}
        }
        if(settleOutputPort){
          const state=result.output,context=state.prepared_node_context;
          const outputs=state.node_outputs;
          const pending=outputs?.verified===false&&outputs.reason==='table_card_pending'
            &&outputs.pending_tables?.length===1&&outputs.pending_tables[0].port_guid===settleOutputPort
            &&state.ui.masks.length>0;
          if(context?.verified!==true||context.surface!=='views'
            ||context.document_id!==preparedNodeContext.document_id
            ||context.workflow_id!==preparedNodeContext.workflow_ref.workflow_id
            ||context.node_id!==preparedNodeContext.node.node_id
            ||!(outputs?.verified===true||pending)||outputs.surface!=='views'
            ||outputs.port_panels?.filter(p=>p.port_guid===settleOutputPort).length!==1
            ||state.ui.masks.some(mask=>mask.kind!=='busy'||mask.dialog_ref
              ||mask.target_tid!==preparedNodeContext.workflow_ref.prefix+';ViewsForm')){
            await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,
              reason:'Owned output settlement context changed',outcome:structuredClone(result)});
            throw Error('Owned output settlement context changed');
          }
        }
        if(ownedErrorToast){
          const state=result.output,checks={dialog_unique:state.ui.dialogs.length===1,dialog_ref:state.ui.dialogs[0]?.ref===ownedErrorToast.ref,
            same_toast:JSON.stringify(state.ui.dialogs[0]?.error_toast)===JSON.stringify(ownedErrorToast.error_toast),
            node_surface:state.prepared_node_context?.surface==='graph',node_unlocked:state.prepared_node_context?.locked===false,
            wizard_absent:state.wizard?.status==='absent',masks_absent:!state.ui.masks.length,
            close_unique:state.ui.elements.filter(e=>e.tid==='toast;p.h;close'&&e.signature?.dialog_ref===ownedErrorToast.ref&&e.allowed_actions.includes('click')).length===1};
          if(Object.values(checks).some(ok=>!ok))await entry('node_observation_context_refused',{step,sample,internal_operation_id:id,condition,
            stage:'error_toast_close_ready',reason:'Owned error toast close not ready',checks,failed_conditions:Object.keys(checks).filter(k=>!checks[k]),
            outcome:structuredClone(result),expected:structuredClone(ownedErrorToast)});
        }
        satisfied = (ownedErrorToast&&result.output.ui.dialogs.length===1&&result.output.ui.dialogs[0].ref===ownedErrorToast.ref
            &&JSON.stringify(result.output.ui.dialogs[0].error_toast)===JSON.stringify(ownedErrorToast.error_toast)
          ||boundWizardConfirmation(result.output,wizardConfirmation)
          || result.output.ui.masks.every(m=>result.output.ui.dialogs.length===1&&allowedNodeEditor(result.output.ui.dialogs[0],result.output)
            &&m.kind==='modal_background'&&m.target_tid===result.output.wizard.root_tid&&m.ref===result.output.wizard.root_ref)
            &&result.output.ui.dialogs.every(d=>allowedDialog(d,tableDialog)||allowedOutputEditor(d,result.output)||allowedNodeEditor(d,result.output)))
          && ready(result.output) === true;
        observedAt = observationNow();
        satisfied &&= observedAt < deadline;
        const identity = satisfied && confirmIdentity ? digest(confirmIdentity(result.output)) : null;
        confirmations = satisfied ? (confirmIdentity ? (identity === previousIdentity ? confirmations + 1 : 1) : 1) : 0;
        previousIdentity = identity;
        const sampleDetails = { sample,
          readiness: { policy: 'semantic_condition_v2', required_samples: confirmIdentity ? 2 : 1, identity_sha256: identity, condition, satisfied, timeout_ms: deadline-started, ...(settleOutputPort?{settle_output_port:settleOutputPort,deadline}:{}), ...(settleProcessConsole?.quiet?{console_epoch_settlement:true,deadline}:{}), elapsed_ms: observedAt - started },
          outcome: result };
        const state = result.output;
        // Compare execution evidence and blockers after validation. DOM revisions
        // and scan counters can change on repaint with the same native state.
        const pollState = pollExecution ? JSON.stringify([
          satisfied, state.dom_epoch?.document, state.prepared_node_context, state.node_processes,
          state.observation_root?.identity, state.process_console?.status, state.process_console?.grid_ids, state.wizard?.status,
          state.ui.dialogs, state.ui.masks,
        ]) : undefined;
        if (pollExecution && !satisfied && pollState === lastJournaledPollState) {
          skippedPollSamples++;
          lastUnjournaledPollSample = structuredClone(sampleDetails);
        } else {
          lastUnjournaledPollSample = undefined;
          await acknowledge('node_observation_sample', { step, internal_operation_id: id,
            ...pollAttemptDetails(), ...structuredClone(sampleDetails) });
          lastJournaledPollState = pollState;
        }
        // The action transport checks the exact document epoch again before
        // the gesture. Repeating already satisfied observations adds latency
        // without making that check stronger.
        if (satisfied && confirmations >= (confirmIdentity ? 2 : 1)) break;
      }
      if (!satisfied || confirmations < (confirmIdentity ? 2 : 1)) {
        const timedOut=await entry('node_observation_timeout',{step,internal_operation_id:id,condition,
          ...(lastGeometry?{geometry:lastGeometry}:{}),
          ...lastUnjournaledPollSample, ...pollAttemptDetails(),
          elapsed_ms:observationNow()-started,effect_possible:false});
        lastUnjournaledPollSample = undefined;
        if(timedOut?.condition!==condition||timedOut.effect_possible!==false)throw Error('Observation timeout was not durably acknowledged');
        // The page may be there and refused by its reader: the last sample says why.
        throw new NodeReadinessTimeout(condition,Object.entries(result?.output??{}).filter(([key,value])=>key.startsWith('node_')
          &&value?.verified===false&&typeof value.reason==='string').map(([key,value])=>key+' ('+value.reason.slice(0,120)+')').join(', '));
      }
      const persisted = await acknowledge('node_observation_completed', { step, internal_operation_id: id,
        ...pollAttemptDetails(),
        readiness: { policy: 'semantic_condition_v2', required_samples: confirmIdentity ? 2 : 1, identity_sha256: previousIdentity, condition, satisfied: true, timeout_ms: deadline-started, ...(settleOutputPort?{settle_output_port:settleOutputPort,deadline}:{}), ...(settleProcessConsole?.quiet?{console_epoch_settlement:true,deadline}:{}), elapsed_ms: observedAt - started }, outcome: structuredClone(result) });
      if (!persisted?.outcome?.output) throw new Error('Node observation requires a durable journal acknowledgement');
      evidenceSnapshot = structuredClone(persisted.outcome.output);
      snapshot = structuredClone(result.output);
      snapshotTableDialog=tableDialog?structuredClone(tableDialog):null;
      snapshotWizardConfirmation=snapshot.node_wizard_confirmation??null;
      if(readProcessControls)rememberConsoleControl(snapshot);
      return structuredClone(snapshot);
      } catch(error) {
        if(signal?.aborted&&error===signal.reason) {
          const interrupted=await entry('node_observation_interrupted',{step,internal_operation_id:id,
            ...lastUnjournaledPollSample,...pollAttemptDetails(),condition,reason:'local_cancel',effect_possible:false,cleanup_complete:true});
          if(interrupted?.step!==step||interrupted.internal_operation_id!==id||interrupted.condition!==condition
            ||interrupted.reason!=='local_cancel'||interrupted.effect_possible!==false||interrupted.cleanup_complete!==true)
            throw Error('Interrupted observation was not durably acknowledged');
        } else if (lastUnjournaledPollSample) {
          try {
            await entry('node_observation_failed',{step,internal_operation_id:id,condition,
              ...lastUnjournaledPollSample,...pollAttemptDetails()});
          } catch { /* Keep the original error if diagnostic journaling fails. */ }
        }
        throw error;
      }
    },
    async act(action,processControl,{preserveJoinMapping=false,variablesUnionInputChange=false}={}) {
      checkBudget();
      if (!snapshot) throw new Error('A fresh internal observation is required');
      if(ownedErrorToast){
        const checks={close_verb:action.verb==='click',close_ref:snapshot.ui.elements.some(e=>e.ref===action.ref&&e.tid==='toast;p.h;close'
          &&e.signature?.dialog_ref===ownedErrorToast.ref)};
        if(Object.values(checks).some(ok=>!ok)){
          await entry('node_observation_context_refused',{stage:'error_toast_close',reason:'Only the proved error toast close is authorized',
            checks,failed_conditions:Object.keys(checks).filter(k=>!checks[k]),action:structuredClone(action),outcome:{output:structuredClone(snapshot)}});
          throw Error('Only the proved error toast close is authorized');
        }
      }
      if(preserveJoinMapping&&(!isUnchangedTransformExecution(operation.parameters)
        ||operation.parameters.target.type!=='transform.join_data'||action.verb!=='wizard_step'||action.expected_stage!=='join'
        ||snapshot.wizard?.stage!=='input_mapping'||snapshot.prepared_node_context?.input_port||snapshot.prepared_node_context?.output_port))
        throw Error('Preserved Join navigation requires its unchanged node read');
      if(variablesUnionInputChange){
        const r=operation.parameters;
        if(r.target.type!=='variables.column_union'||r.target.kind!=='existing'||r.mode!=='append_variables'||r.finish!=='execute'
          ||(r.parameters.column_union?.mapping??'automatic')!=='automatic'||!((r.variable_inputs?.length===3&&r.variable_inputs.every((v,i)=>v.input===i&&v.kind==='variables'))
            ||r.parameters.column_union?.disconnect_input===2&&r.variable_inputs?.length===0)
          ||action.verb!=='wizard_step'||action.expected_stage!=='done'||snapshot.wizard?.stage!=='variables_column_union'
          ||snapshot.prepared_node_context?.input_port||snapshot.prepared_node_context?.output_port)
          throw Error('Lost-links answer requires the owned automatic union input change');
        if(operation.variablesUnionInputChangeDispatched)throw Error('Union lost-links policy may dispatch only once per operation');
      }
      validateNodeUiAction(action,snapshot,preparedNodeContext);
      try {assertContext(snapshot,false,snapshotTableDialog,false,snapshotWizardConfirmation);}
      catch(error){
        if(ownedErrorToast)await entry('node_observation_context_refused',{stage:'error_toast_close_context',reason:String(error.message),
          failed_conditions:['close_context'],expected:structuredClone(ownedErrorToast),outcome:{output:structuredClone(snapshot)}});
        throw error;
      }
      const mappingConflict=snapshotWizardConfirmation&&boundInputMappingConflict(snapshot,snapshotWizardConfirmation);
      const nativeError=snapshotWizardConfirmation&&(boundNativeError(snapshot,snapshotWizardConfirmation)||boundOpeningNotice(snapshot,snapshotWizardConfirmation));
      const cancelOpening=snapshotWizardConfirmation?.release_opening;
      if(snapshotWizardConfirmation && (action.verb!==(mappingConflict||nativeError||cancelOpening?'click':snapshotWizardConfirmation.kind==='close'?'confirm_wizard_close':'confirm_wizard_deactivation')
        || !(snapshotWizardConfirmation.kind==='close'&&!mappingConflict&&!nativeError
          ? /^msgbox(?:-1)?;tlb;yes$/.test(snapshot.ui.elements.find(e=>e.ref===action.ref)?.tid??'')
          : snapshot.ui.elements.find(e=>e.ref===action.ref&&e.signature?.dialog_ref===snapshot.ui.dialogs[0]?.ref)?.tid?.replace(/^msgbox-\d+;/,'msgbox;')===(nativeError?'msgbox;tlb;ok':mappingConflict||cancelOpening?'msgbox;tlb;cancel':'msgbox;tlb;yes'))))throw Error('Only the bound wizard confirmation can answer this question');
      const step = nextStep(), id = operation.id + ':n' + step;
      const before = snapshot;
      const launchStartedAt=now(),priorPreflight=operation.nodeApply?.target_preflight_effect_possible;
      // The node is calculated from this gesture on; its process is identified later, for a long run much later. Until its end is
      // confirmed the run is kept with the channel that launched it: a later stop works through that channel, whether or not the step
      // still waits and whatever its driver releases itself. A reply that was lost or proves nothing does not undo the gesture;
      // made: the receipt says that it took place.
      const keepLaunch=receipt=>{
        if(!preparedNodeContext||!['execute_graph_node','execute_wizard'].includes(action.verb))return;
        rememberConsoleControl(before);launchIssued=true;
        const run=operation.nodeApply;if(!run)return;
        const own=['document_id','workflow_id','node_id'].every(k=>run.node?.[k]===preparedNodeContext.node[k]);
        operation.launchedRun={channel,node:structuredClone(preparedNodeContext.node),started_at:new Date(launchStartedAt).toISOString(),
          ...(own?{}:{source:true,prior:priorPreflight}),...(receipt?{made:launchMade(receipt)}:{unanswered:id})};
        if(own&&['finish','materialization_start'].includes(run.pending?.phase)&&run.execution?.status==='not_requested')
          run.execution={status:'pending',execution_id:null,started_at:operation.launchedRun.started_at};
        if(!own)onLaunch?.(operation.launchedRun);
      };
      snapshot = null;
      const signature = digest([id, action, evidenceSnapshot,...(processControl?[processControl]:[]),
        ...(preserveJoinMapping?[{preserve_join_mapping:true}]:[]),...(variablesUnionInputChange?[{variables_union_input_change:true}]:[])]);
      const processCode=processControl?makeNodeProcessControlCode(preparedNodeContext,before,action,processControl,
        {operation_id:id,deadline:operation.deadline,origin:targetOrigin,build:targetBuild}):null;
      // This write must be durable before the browser receives the mutation.
      const prepared = { step, internal_operation_id: id,
        action: structuredClone(action), observation_sha256: digest(evidenceSnapshot), signature,
        ...(processControl?{process_control:structuredClone(processControl)}:{}),
        ...(preserveJoinMapping?{preserve_join_mapping:true}:{}),...(variablesUnionInputChange?{variables_union_input_change:true}:{}) };
      const persisted = await entry('node_step_prepared', prepared);
      evidenceSnapshot = null;
      // The journal masks key-like text, such as a formula with `MonthKey = 1`; the signature binds the original action.
      const expected = persisted && journalCopy(prepared, persisted);
      if (!persisted || JSON.stringify(persisted.action) !== JSON.stringify(expected.action)
        || persisted.signature !== signature||processControl&&JSON.stringify(persisted.process_control)!==JSON.stringify(expected.process_control)
        ||preserveJoinMapping&&persisted.preserve_join_mapping!==true||variablesUnionInputChange&&persisted.variables_union_input_change!==true) throw new Error('Prepared step was not durably preserved after redaction');
      lastPreparedStep = structuredClone(persisted);
      preparedSteps.push({ step: persisted.step, internal_operation_id: persisted.internal_operation_id, signature: persisted.signature, verb: action.verb });
      if (preparedSteps.length > 512) { preparedSteps.shift(); preparedStepsTrimmed = true; }
      signal?.throwIfAborted();
      if (now() >= operation.deadline) throw new Error('Node procedure deadline elapsed before mutation');
      // To select a node or to move the view changes nothing in the scenario. Everything else might, and a lost reply leaves the mark.
      const changedBefore=operation.nodeChangePossible===true;
      if(!['scroll','scroll_horizontal'].includes(action.verb)
        &&!(action.verb==='click'&&['body','label'].includes(before.ui.elements.find(e=>e.ref===action.ref)?.graph_node?.part)))operation.nodeChangePossible=true;
      // A dispatched visualizers opening replaces the graph asynchronously,
      // just like a wizard opening. Settle it once within the original budget.
      const openingWait=preparedNodeContext&&['open_wizard','begin_wizard','confirm_wizard_deactivation','wizard_step','open_node_views'].includes(action.verb)
        ?Math.max(1,Math.floor(operation.deadline-now())):null;
      const settlementWait=preparedNodeContext&&!openingWait&&(before.wizard?.status==='observed'
        ||['finish_wizard','execute_wizard','apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(action.verb))
        ?Math.max(1,Math.floor(operation.deadline-now())):null;
      const code = processCode??makeWorkspaceUiCode({ mode: 'act', operation_id: id, action,
        ...(executionBaseline&&preparedNodeContext&&['execute_graph_node','execute_wizard'].includes(action.verb)&&{
          schema_launch:{rootId:executionBaseline.root_id,previousIds:executionBaseline.roots.map(process=>process.process_id)},
        }),
        ...(openingWait||settlementWait?{deadline:operation.deadline}:{}),
        ...(action.verb==='execute_graph_node'?{deadline_at:operation.deadline}:{}),
        ...(preserveJoinMapping?{preserve_join_mapping:true}:{}),...(variablesUnionInputChange?{variables_union_input_change:true}:{}),
        ...(settlementWait?{settlement_timeout_ms:settlementWait}:{}),
        ...(openingWait?{opening_timeout_ms:openingWait}:{}),
        ...boundOptions,
        ...(ownedErrorToast?{node_error_toast_observation:true}:{}),
        snapshot: before, expected_origin: targetOrigin, expected_build: targetBuild });
      const wrapped = wrapMutation(before.node_mapping_editor?`async page=>{
        const current=await (${makeNodeMappingContextCode(preparedNodeContext,before.node_mapping_editor)})(page);
        const {rendered_indices,...definition}=current;
        if(JSON.stringify(definition)!==${JSON.stringify(JSON.stringify((({rendered_indices,...definition})=>definition)(before.node_mapping)))})
          return {status:'NOT_APPLIED',action_key:'ui.act',action_revision:'1',operation_id:${JSON.stringify(id)},
            phase:'preconditions',effect_possible:false,cleanup_complete:true,trace:[],
            error:{code:'MAPPING_BINDING_CHANGED',message:'Original owned input mapping changed before gesture'}};
        return (${code})(page);
      }`:code, { id, signature, action_key: 'ui.act' });
      let result;
      if(variablesUnionInputChange)operation.variablesUnionInputChangeDispatched=true;
      const inputClose=before.wizard?.stage==='input_mapping'&&before.prepared_node_context?.input_port?.direction==='input'
        &&action.verb==='click'&&before.ui.elements.some(e=>e.ref===action.ref&&e.tid===before.wizard.root_tid+';btnClose');
      try { result = await execute(wrapped, { timeout: settlementWait?settlementWait+5000:openingWait?openingWait+5000:35000,
        ...(inputClose?{inputCloseOperationId:id}:{}),
        ...(action.verb==='fill'&&before.wizard?.stage==='row_filter'?{fillOperationId:id}:{}) }); }
      catch (error) {
        operation.transportUncertain = true;
        operation.cleanupConfirmed = false;
        keepLaunch();
        throw error;
      }
      if (result.operation_id !== id || result.action_key !== 'ui.act') {
        operation.transportUncertain = true;
        operation.cleanupConfirmed = false;
        keepLaunch();
        await entry('node_step_completed', { step, internal_operation_id: id, outcome: structuredClone(result) });
        throw new Error('Node procedure receipt identity differs; inspect the original browser receipt');
      }
      operation.cleanupConfirmed = result.cleanup_complete === true;
      if(result.effect_possible===false&&result.cleanup_complete===true)operation.nodeChangePossible=changedBefore;
      operation.nodeEffectPossible ||= result.effect_possible === true;
      if(!launchDenied(result))keepLaunch(result);
      if(result.effect_possible===true
        &&['confirm_wizard_deactivation','finish_wizard','execute_wizard','deactivate_graph_node','execute_graph_node'].includes(action.verb))
        noteTargetPreflightEffect();
      if(result.effect_possible===true&&['finish_wizard','execute_wizard'].includes(action.verb))operation.wizardCommitted=true;
      const completed=await entry('node_step_completed', { step, internal_operation_id: id, outcome: structuredClone(result) });
      if (result.status !== 'SUCCEEDED' || !operation.cleanupConfirmed) {
        throw Object.assign(new NodeProcedureStepError(result),{verb:action.verb});
      }
      if(action.verb==='set_wizard_fields'){
        if(completed?.outcome?.operation_id!==id||!completed.outcome.output
          ||!result.trace?.some(e=>e.event==='wizard_fields_verified'))
          throw Error('Wizard field readback requires a durable completion receipt');
        assertContext(result.output);
        // The verified readback can bind the next action. The browser still
        // checks its epoch, page, and owner before dispatching that action.
        snapshot=structuredClone(result.output);
        evidenceSnapshot=structuredClone(completed.outcome.output);
      }
      const trainCommands=before.node_training_read===true?before.ui.elements.filter(e=>
        e.label==='Обучить узел'&&e.tid?.startsWith('mn;')&&e.allowed_actions.includes('click')):[];
      const trainingLaunch=action.verb==='click'&&trainCommands.length===1&&trainCommands[0].ref===action.ref;
      if(preparedNodeContext&&(['execute_graph_node','execute_wizard'].includes(action.verb)||trainingLaunch)){
        rememberConsoleControl(before);
        launchIssued=true;
        launchEvidence=executionBaseline?{baseline:structuredClone(executionBaseline),browser_document:before.dom_epoch.document,
          operation_id:id,started_at:launchStartedAt,toast_absent:before.ui.dialogs.length===0}:undefined;
      }
      // Only the explicitly verified readback above supplies fresh refs.
      return structuredClone(result);
    },
    // Fixed handlers supply the readiness condition and domain identity. Caller
    // input never contains a resolver or a recipe. Only a durably recorded,
    // strictly pre-gesture epoch/scan refusal, owned busy mask or proved body replacement
    // permits a new local attempt with unchanged identity and intent.
    async perform({ condition, ready, resolve, identity, confirmIdentity, timeoutMs = 15000, initialObservation, refreshReplacedBody, processControl, settleProcessConsole, launchedProcessGesture=false, consoleMenuGesture=false, preserveJoinMapping=false, variablesUnionInputChange=false, reached }) {
      if (typeof resolve !== 'function' || typeof identity !== 'function') {
        throw new Error('A bound action resolver and domain identity are required');
      }
      let binding, intent, bodyRefreshes = 0, launchGeometryRefreshed = false, covered, coveredLooks = 0;
      const quietConsole=settleProcessConsole&&launchIssued;
      // Only the driver's own console-row gestures of the launched prepared node opt in.
      const processGesture=launchedProcessGesture===true&&launchIssued&&!!preparedNodeContext;
      // D60: before the launch, the node's own console menu gestures (grid right click, filter click or Escape)
      // get the same quiet-console refresh; only a refusal before the gesture is ever refreshed.
      const menuGesture=consoleMenuGesture===true&&!launchIssued&&!!preparedNodeContext;
      const initialPage=initialObservation?.wizard?.import_columns?.page;
      const initialOutputPage=initialObservation?.wizard?.output_columns?.page;
      for (let attempt = 0; quietConsole || attempt < (processGesture||menuGesture ? 8 : 3) + coveredLooks; attempt++) {
        let observed;
        if (!attempt && initialObservation !== undefined) {
          checkBudget();
          if (!snapshot || digest(initialObservation) !== digest(snapshot) || ready(snapshot) !== true) {
            throw new Error('Initial bound observation is no longer current or ready');
          }
          observed=structuredClone(snapshot);
        } else observed = await channel.observe({ condition, ready:covered?s=>ready(s)&&covered.free(s):ready, confirmIdentity, timeoutMs,
          ...(initialPage?{importColumnPage:{offset:initialPage.offset,limit:initialPage.limit}}:{}),
          ...(initialOutputPage?{outputColumnPage:{offset:initialOutputPage.offset,limit:initialOutputPage.limit}}:{}),
          tablePage:initialObservation?.node_table_request,
          wizardConfirmation:initialObservation?.node_wizard_confirmation,
          readNavigation:initialObservation?.node_navigation_read===true,
          readMappings:initialObservation?.node_mapping!==undefined,
          mappingEditor:initialObservation?.node_mapping_editor,
          readAssnRules:initialObservation?.node_assn_rules!==undefined,
          readLogRegression:initialObservation?.node_logregression!==undefined,
          readLinRegression:initialObservation?.node_linregression!==undefined,
          readFactorAnalysis:initialObservation?.node_factor_analysis!==undefined,
          readClustering:initialObservation?.node_clustering!==undefined,
          readAutoCorrelation:initialObservation?.node_auto_correlation!==undefined,
          readCorrAnalysis:initialObservation?.node_corr_analysis!==undefined,
          readPython:initialObservation?.node_python!==undefined,
          readTraining:initialObservation?.node_training_read===true,
          readCalculator:initialObservation?.node_calculator!==undefined,
          readSupernode:initialObservation?.node_supernode!==undefined,
          readJavascript:initialObservation?.node_javascript_schema!==undefined,
          readGrouping:initialObservation?.node_grouping!==undefined,
          readDataToVar:initialObservation?.node_datatovar!==undefined,
          readCrossTable:initialObservation?.node_crosstable!==undefined,
          readSmoothing:initialObservation?.node_smoothing!==undefined,readSampling:initialObservation?.node_sampling!==undefined,readTrees:initialObservation?.node_tree!==undefined,
          readSlidingWindow:initialObservation?.node_sliding_window!==undefined,
          readDateTime:initialObservation?.node_date_time!==undefined,
          readElimOutlier:initialObservation?.node_elim_outlier!==undefined,
          readCoarseClasses:initialObservation?.node_coarse_classes!==undefined,
          readBinning:initialObservation?.node_binning!==undefined,
          readCollapse:initialObservation?.node_collapse!==undefined,
          readVariablesToTable:initialObservation?.node_variables_to_table!==undefined,
          readSorting:initialObservation?.node_sorting!==undefined,
          readReplacement:initialObservation?.node_replacement!==undefined,
          readMissingValues:initialObservation?.node_missing_values!==undefined,
          readReform:initialObservation?.node_reform!==undefined,
          readDuplicates:initialObservation?.node_duplicates!==undefined,
          readFilter:initialObservation?.node_filter!==undefined,
          readUngroup:initialObservation?.node_ungroup!==undefined,
          readJoin:initialObservation?.node_join!==undefined,
          readEnrich:initialObservation?.node_enrich!==undefined,
          readUnion:initialObservation?.node_union!==undefined,
          readColUnion:initialObservation?.node_col_union!==undefined,
          readVariablesColumnUnion:initialObservation?.node_variables_column_union!==undefined,
          readPreview:initialObservation?.node_preview_schema!==undefined,
          readProcessControls:initialObservation?.node_process_controls_read===true,
          readProcesses:initialObservation?.node_processes!==undefined,readOutputs:initialObservation?.node_outputs!==undefined,tableDialog:initialObservation?.node_table_dialog,
          tableFormatPage:initialObservation?.table_settings?.format?.page?{offset:initialObservation.table_settings.format.page.offset,limit:initialObservation.table_settings.format.page.limit}:undefined })
          .catch(later=>{throw covered&&!signal?.aborted&&!later.nodeExecutionFailure?covered.error:later;});
        covered=null;
        if(settleProcessConsole&&(observed.prepared_node_context?.surface!=='graph'
          ||observed.prepared_node_context?.verified!==true||typeof observed.prepared_node_context.locked!=='boolean'))
          throw Error('Running node console owner is unknown');
        // Only the driver's succeeded launch opts in. Poll before a console
        // gesture; keep the original deadline and every later epoch guard.
        // The node stays locked until its run ends, on a page that has long been still (live 28.12: five minutes). A
        // request to stop that run does not wait for its end; the two equal epochs and the guards of the click stay.
        if(settleProcessConsole&&(quietConsole||observed.prepared_node_context.locked===true)){
          const originalIdentity=digest(canonical(identity(observed)));
          const originalAction=resolve(observed),button=observed.ui.elements.find(e=>e.ref===originalAction.ref);
          if(originalAction.verb!=='click'||button?.tid!=='MF;cntMain;tlbMainToolbar;btnProgress'
            ||button.ref!==settleProcessConsole.ref||digest(canonical(button.signature))!==digest(canonical(settleProcessConsole.signature)))
            throw Error('Running node settlement requires its original console control');
          observed=await channel.observe({condition:'launched own node stops repainting its console control',readProcessControls:true,
            settleProcessConsole:{...settleProcessConsole,...(quietConsole?{quiet:true}:{})},
            ...(quietConsole?{confirmIdentity:s=>s.dom_epoch}:{}),
            ready:s=>(s.prepared_node_context?.locked===false||quietConsole&&operation.stopSignal?.aborted===true)&&(!quietConsole||typeof s.dom_epoch?.document==='string'
              &&Number.isFinite(s.dom_epoch.revision))&&ready(s)});
          const freshAction=resolve(observed);
          if(digest(canonical(identity(observed)))!==originalIdentity||freshAction.verb!==originalAction.verb
            ||freshAction.ref!==settleProcessConsole.ref)
            throw Error('Running node console identity or intent changed');
        }
        const action = resolve(observed), object = identity(observed);
        if (!object || typeof object !== 'object' || !Object.keys(object).length) {
          throw new Error('A nonempty domain identity is required');
        }
        const nextBinding = digest(canonical(object));
        const nextIntent = digest(canonical(action.verb==='set_wizard_fields'
          ?{verb:action.verb,values:action.fields.map(({text})=>text)}
          :Object.fromEntries(Object.entries(action).filter(([key])=>!['ref','source_ref','target_ref'].includes(key)))));
        if (attempt && (binding !== nextBinding || intent !== nextIntent)) {
          snapshot = null;
          throw new Error('Node procedure recovery target or intent changed');
        }
        binding = nextBinding; intent = nextIntent;
        try { return await channel.act(withinVisibleRows(observed,action),processControl,{preserveJoinMapping,variablesUnionInputChange}); }
        catch (error) {
          const r = error instanceof NodeProcedureStepError ? error.receipt : null;
          // D61: Loginom drops the lock of the finished launched node while the observation after the
          // console reveal scroll runs. The scroll has no domain effect and is already applied, so this
          // exact lock-only release (true to false, same node, one mismatch) completes the step without
          // a replay; the caller re-observes. Any other change keeps the AMBIGUOUS refusal.
          const lockReleased=processGesture&&action.verb==='scroll'&&observed.node_processes?.verified===true
            &&r?.status==='AMBIGUOUS'&&r.action_key==='ui.act'&&r.phase==='observing'&&r.effect_possible===true&&r.cleanup_complete===true
            &&r.error?.code==='PREPARED_NODE_CONTEXT_CHANGED'&&Array.isArray(r.trace)
            &&r.trace.filter(e=>e.event==='ui_gesture_applied').length===1
            &&r.trace.filter(e=>e.event==='prepared_node_surface_mismatch').length===1
            &&!r.trace.some(e=>e.event==='prepared_node_context_changed_before_gesture')
            &&(()=>{
              const m=r.trace.find(e=>e.event==='prepared_node_surface_mismatch'),b=m.before,a=m.after,o=observed.prepared_node_context;
              return b?.verified===true&&a?.verified===true&&b.surface==='graph'&&a.surface==='graph'&&b.locked===true&&a.locked===false
                &&b.document_id===preparedNodeContext.document_id&&b.workflow_id===preparedNodeContext.workflow_ref?.workflow_id
                &&b.node_id===preparedNodeContext.node.node_id
                &&JSON.stringify(canonical(b))===JSON.stringify(canonical(o))
                &&JSON.stringify(canonical({...b,locked:false}))===JSON.stringify(canonical(a));
            })();
          if(lockReleased){
            const m=r.trace.find(e=>e.event==='prepared_node_surface_mismatch');
            const event=await entry('node_step_lock_release_accepted',{step:operation.nodeStepSequence,internal_operation_id:r.operation_id,
              condition,binding_sha256:binding,intent_sha256:intent,effect_possible:true,reason:'launched_process_scroll_lock_released',
              before:structuredClone(m.before),after:structuredClone(m.after)});
            if(event?.internal_operation_id!==r.operation_id||event.binding_sha256!==binding||event.intent_sha256!==intent)
              throw new Error('Lock release acceptance was not durably preserved');
            return structuredClone(r);
          }
          // The control had no free point at the moment of the act, so nothing was done. The hint of a port, a loading mask or a
          // toolbar being redrawn passes by itself: look until this same control is free, then act once more. What lies past
          // the window does not come by waiting.
          const controls=(s,a)=>[a.ref,a.source_ref,a.target_ref,...(a.fields??[]).map(f=>f.ref)].filter(Boolean).map(ref=>s.ui.elements.find(e=>e.ref===ref));
          const name=e=>e?digest(canonical([e.tid,e.identity,e.kind,e.role,e.label,e.graph_execution?.node_id,e.graph_execution?.mode,e.signature?.native_graph])):null;
          const own=controls(observed,action).map(name),away=r?.output?.ui?.elements?.some(e=>own.includes(name(e))
            &&(e.interaction?.state==='outside_viewport'||e.interaction?.beyond_diagram===true&&!r.output.ui.masks?.length));
          const stale=r?.phase==='preconditions'&&r.error?.code==='UI_REFERENCE_STALE';
          // Only an opting-in source selector can prove a replaced native body.
          // This remains a new observation and bound attempt, never a raw retry.
          const bodyRefusal=stale&&bodyRefreshes===0&&typeof refreshReplacedBody==='function'
            &&refreshReplacedBody({receipt:r,observation:observed,action})===true;
          const launchGeometryRefusal=stale&&action.verb==='execute_graph_node'&&r.error.message==='Observed control geometry changed';
          // Loginom redrew the control before the act: the same look finds it again, once and with the same proof as a covered one.
          // A new element under the old name may be another node's, so only the known native object behind it proves that it is the same.
          const native=controls(observed,action).every(e=>e?.signature?.native_graph?.identity?.length>0&&typeof e.signature.native_graph.node_id==='string');
          const redrawn=stale&&native&&!bodyRefusal&&!bodyRefreshes&&!launchGeometryRefusal&&!launchGeometryRefreshed;
          const coveredRefusal=(redrawn||r?.phase==='preconditions'&&r.error?.code==='UI_REFERENCE_OBSCURED')&&!coveredLooks&&own.length>0&&!own.includes(null)&&!away;
          if (launchGeometryRefreshed&&!coveredRefusal || r?.status !== 'NOT_APPLIED'
            || r.effect_possible !== false || r.cleanup_complete !== true
            || r.trace?.some(e => ['ui_preconditions_verified','ui_gesture_applied'].includes(e.event))
            || !Array.isArray(r.trace)) throw error;
          // What the gesture was for is already on the page, so there is nothing left to press.
          if(r.output?.ui&&reached?.(r.output)===true)return structuredClone(r);
          const epochRefusal=r.phase==='preconditions'&&r.error?.code==='UI_EPOCH_CHANGED'
            ||r.phase==='observing'&&r.error?.code==='UI_ROOT_STALE';
          const consoleEpochRefusal=quietConsole&&epochRefusal&&r.error?.code==='UI_EPOCH_CHANGED';
          // The console repaints for a while after launch; each refresh waits for two equal epoch samples
          // (the caller's confirmIdentity), so eight bound attempts cover at least 2.4 s of quiet polling.
          const processEpochRefusal=processGesture&&['scroll','right_click'].includes(action.verb)&&observed.node_processes?.verified===true
            &&r.phase==='preconditions'&&r.error?.code==='UI_EPOCH_CHANGED';
          const menuEpochRefusal=menuGesture&&['right_click','press','click'].includes(action.verb)
            &&r.phase==='preconditions'&&r.error?.code==='UI_EPOCH_CHANGED';
          if(attempt>=(processEpochRefusal||menuEpochRefusal?7:2)+coveredLooks&&!consoleEpochRefusal&&!coveredRefusal)throw error;
          const scanRefusal=timeScanRefusal(r,'ui.act');
          const graphRefusal=action.verb==='execute_graph_node'&&r.phase==='preconditions'
            &&r.error?.code==='GRAPH_EXECUTION_CONTEXT_CHANGED';
          const nodeChanges=r.trace.filter(e=>['prepared_node_context_changed_before_gesture','prepared_node_surface_mismatch'].includes(e.event));
          const before=nodeChanges[0]?.before,after=nodeChanges[0]?.after;
          // The strict pre-gesture guard did not dispatch. Only a lock-only
          // change of this same native graph node permits a full fresh read;
          // neither the rejected snapshot nor its UI refs can be reused.
          const progressReadRefusal=r.phase==='observing'&&action.verb==='click'
            &&observed.ui.elements.find(e=>e.ref===action.ref)?.tid==='MF;cntMain;tlbMainToolbar;btnProgress'
            &&nodeChanges[0]?.event==='prepared_node_surface_mismatch';
          const processLockRefusal=processGesture&&action.verb==='right_click'&&observed.node_processes?.verified===true
            &&r.phase==='observing'&&nodeChanges[0]?.event==='prepared_node_surface_mismatch';
          const nodeLockRefusal=!!preparedNodeContext&&(progressReadRefusal||processLockRefusal
            ||r.phase==='preconditions'&&nodeChanges[0]?.event==='prepared_node_context_changed_before_gesture')
            &&r.error?.code==='PREPARED_NODE_CONTEXT_CHANGED'&&nodeChanges.length===1
            &&before?.verified===true&&after?.verified===true&&before.surface==='graph'&&after.surface==='graph'
            &&typeof before.locked==='boolean'&&typeof after.locked==='boolean'&&before.locked!==after.locked
            &&JSON.stringify(canonical({...before,locked:false}))===JSON.stringify(canonical({...after,locked:false}))
            &&JSON.stringify(canonical({...before,locked:false}))===JSON.stringify(canonical({...observed.prepared_node_context,locked:false}));
          if(!epochRefusal&&!bodyRefusal&&!scanRefusal&&!graphRefusal&&!launchGeometryRefusal&&!nodeLockRefusal&&!coveredRefusal)throw error;
          if(coveredRefusal){
            coveredLooks++;
            covered={error,free:s=>{let next;try{next=resolve(s);}catch{return false;}
              const now=controls(s,next);return next.verb===action.verb&&!now.includes(undefined)&&JSON.stringify(now.map(name))===JSON.stringify(own)&&now.every(e=>e.interaction?.state==='point_observed');}};
          }
          if(bodyRefusal)bodyRefreshes++;
          launchGeometryRefreshed=launchGeometryRefusal;
          const event = await entry('node_step_refresh_authorized', {
            step:operation.nodeStepSequence,internal_operation_id:r.operation_id,
            rejected_operation_id: r.operation_id, retry: attempt + 1,
            condition, binding_sha256: binding, intent_sha256: intent,
            effect_possible: false,
            ...(consoleEpochRefusal?{reason:'launched_console_epoch_changed'}:{}),
            ...(bodyRefusal?{reason:'prepared_graph_body_replaced'}:{}),
            ...(scanRefusal?{reason:'read_scan_time_limit'}:{}),
            ...(graphRefusal?{reason:'graph_execution_context_changed'}:{}),
            ...(launchGeometryRefusal?{reason:'graph_execution_geometry_changed'}:{}),
            ...(nodeLockRefusal?{reason:'prepared_node_lock_changed',before:structuredClone(before),after:structuredClone(after)}:{}),
            ...(processEpochRefusal?{reason:'launched_process_epoch_changed'}:{}),
            ...(menuEpochRefusal?{reason:'process_console_menu_epoch_changed'}:{}),
            ...(processLockRefusal?{reason:'launched_process_lock_changed'}:{}),
            ...(coveredRefusal?{reason:redrawn?'control_redrawn':'control_covered'}:{}),
          });
          if (event?.rejected_operation_id !== r.operation_id || event.retry !== attempt + 1
            || event.binding_sha256 !== binding || event.intent_sha256 !== intent) {
            throw new Error('Node recovery authorization was not durably preserved');
          }
        }
      }
    },
    get steps() { return sequence; },
    async bindExecutionBaseline(baseline) {
      const checks={prepared_node:!!preparedNodeContext,root_id:!!baseline?.root_id,roots:Array.isArray(baseline?.roots),
        owner:!!preparedNodeContext&&['document_id','workflow_id','node_id'].every(k=>baseline?.node?.[k]===preparedNodeContext.node[k])};
      if(Object.values(checks).some(ok=>!ok)){
        await entry('node_observation_context_refused',{stage:'error_toast_baseline',reason:'Execution baseline owner differs',checks,
          failed_conditions:Object.keys(checks).filter(k=>!checks[k]),baseline:structuredClone(baseline??null),prepared_node:structuredClone(preparedNodeContext??null)});
        throw Error('Execution baseline owner differs');
      }
      executionBaseline=structuredClone(baseline);
    },
    // The stop of a run is durable before any of its gestures.
    async recordStop(execution) {
      const saved=await entry('node_server_stop_requested',{execution:structuredClone(execution),node:structuredClone(preparedNodeContext.node)});
      if(saved?.phase!=='node_server_stop_requested'||saved.operation_id!==operation.id||saved.execution?.execution_id!==execution.execution_id)
        throw Error('Server stop request was not durably acknowledged');
    },
    // The step that owns the signal of this channel may be over; the stop of its run brings its own.
    async withSignal(next,work) {
      const own=signal;signal=next;
      try{return await work();}finally{signal=own;}
    },
    // The driver of a launch has confirmed its end: there is nothing left to stop.
    launchEnded() { if(operation.launchedRun?.channel===channel)delete operation.launchedRun; },
    get stopRequested() { return operation.stopSignal?.aborted===true; },
    get uncertain() { return operation.transportUncertain===true; },
    get executionBaseline() { return executionBaseline&&structuredClone(executionBaseline); },
    get launchIssued() { return launchIssued; },
    // Execution drivers can be recreated between JS materialization/finish.
    // Retain the pre-launch control; never recapture its replacement afterwards.
    get launchConsoleControl() { return launchConsoleControl&&structuredClone(launchConsoleControl); },
    get lastPreparedStep() { return structuredClone(lastPreparedStep); },
    stepsSince(step) {
      if (preparedStepsTrimmed && !(preparedSteps[0]?.step <= step + 1)) throw new Error('Prepared step log no longer covers this boundary');
      return structuredClone(preparedSteps.filter(item => item.step > step));
    },
  };
  return Object.freeze(channel);
}

// What the receipt of a launch proves. Made: the gesture took place and the node is back on its scheme, so the next launch of this
// node is the one of this step. A press alone is no proof: a wizard may refuse it and stay open. Denied: nothing was launched.
const launchSurface=receipt=>receipt.output?.prepared_node_context?.surface;
export const launchMade=receipt=>receipt.status==='SUCCEEDED'||launchSurface(receipt)==='graph'&&!/^WIZARD_/.test(receipt.error?.code??'')
  &&Array.isArray(receipt.trace)&&receipt.trace.some(e=>e.event==='ui_gesture_applied'&&['execute_graph_node','execute_wizard'].includes(e.verb));
export const launchDenied=receipt=>receipt.status!=='SUCCEEDED'&&(receipt.effect_possible===false||launchSurface(receipt)==='wizard');

const timeScanRefusal=(receipt,actionKey)=>scanRefusal(receipt,actionKey)&&receipt.trace.some(e=>e.event==='ui_scan_limit'&&e.limit_kind==='time');
function scanRefusal(receipt,actionKey) {
  return receipt?.status==='NOT_APPLIED'&&receipt.action_key===actionKey&&receipt.phase==='observing'
    &&receipt.effect_possible===false&&receipt.cleanup_complete===true&&receipt.error?.code==='UI_SCAN_LIMIT'
    &&receipt.output?.observation_required===true&&receipt.output.scan?.complete===false&&receipt.output.scan.limit_exceeded===true
    &&Array.isArray(receipt.trace)&&receipt.trace.some(e=>e.event==='ui_scan_limit')
    &&!receipt.trace.some(e=>['ui_preconditions_verified','ui_gesture_applied'].includes(e.event));
}

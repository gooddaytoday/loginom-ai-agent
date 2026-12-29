import {closePreparedWizard,wizardCloseBinding} from './node-wizard-close.mjs';
import {launchGoesOn,stopLaunchedExecution} from './node-execution-procedure.mjs';
import {returnFromNodeViews} from './node-output-procedure.mjs';
import {boundWizardDeactivationConfirmation,boundOpeningNotice} from './node-wizard-open.mjs';
import {NODE_TYPES} from './node-contracts.mjs';

const requireValue=(value,message)=>{if(!value)throw new Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const retry=' Then call dock_operation_recover with abandon_operation and a NEW recovery_operation_id.';
const sameNode=(context,node)=>context?.verified===true&&['document_id','workflow_id','node_id'].every(k=>context[k]===node?.[k]);
// Release is a bounded cleanup of its own, not a continuation of the stopped
// phase. It never extends that phase or repeats any of its gestures.
export const NODE_RELEASE_BUDGET_MS=90000;

const inputOpeningReference=operation=>{
 const ref=operation.lastReceipt;
 return operation.nodeApply?.pending?.phase==='input_mapping'
  &&ref?.action_key==='node.input_port.open.internal'&&ref.id===ref.operation_id
  &&typeof ref.operation_id==='string'&&ref.operation_id.startsWith(operation.id+':n');
};

const isPythonInputOpening=operation=>operation.nodeApply?.request?.target?.type==='programming.python'&&inputOpeningReference(operation);
const isTextExportInputOpening=operation=>operation.nodeApply?.request?.target?.type==='exports.text'&&inputOpeningReference(operation);
export const isRecoverableInputOpening=operation=>isPythonInputOpening(operation)||isTextExportInputOpening(operation);

const inputOpeningReceipt=(operation,receipt)=>isRecoverableInputOpening(operation)
 &&receipt?.operation_id===operation.lastReceipt.operation_id&&receipt.action_key===operation.lastReceipt.action_key
 &&receipt.action_revision==='1'&&receipt.phase==='port_open';

const completedInputOpening=(operation,receipt)=>inputOpeningReceipt(operation,receipt)
 &&receipt.status==='SUCCEEDED'&&receipt.cleanup_complete===true&&sameNode(receipt.output,operation.nodeApply.node)
 &&receipt.output.direction==='input'&&receipt.output.port===0&&receipt.output.native_index===0
 &&typeof receipt.output.port_guid==='string'&&receipt.output.port_guid
 &&receipt.output.opening_operation_id===operation.lastReceipt.operation_id
 ?{surface:'wizard',port:receipt.output.port,native_index:receipt.output.native_index,port_guid:receipt.output.port_guid}:null;

const refusedInputOpening=(operation,receipt)=>inputOpeningReceipt(operation,receipt)
 &&receipt.status==='NOT_APPLIED'&&receipt.effect_possible===false&&receipt.cleanup_complete===true
 &&(!isTextExportInputOpening(operation)||receipt.output?.verified===false&&receipt.output.effect_possible===false
   &&receipt.output.cleanup_complete===true&&receipt.error?.code==='OUTPUT_PORT_OPEN_UNCONFIRMED');

export function settledRecoverableInputOpening(operation,receipt) {
 if(!inputOpeningReceipt(operation,receipt))return false;
 const stopped=stoppedInputOpening(operation,receipt);
 return stopped?.port===0&&stopped.native_index===0&&(stopped.surface==='wizard'||isTextExportInputOpening(operation))
  ||!!completedInputOpening(operation,receipt)||isTextExportInputOpening(operation)&&refusedInputOpening(operation,receipt);
}

// Explicit input mappings of variable and control ports go through the same native wizard.
const requestedVariableMappings=state=>(state?.request?.mappings??[]).filter(m=>m.direction==='input'&&['variables','control'].includes(m.kind));

// Only completed, synchronous mapping refusals before Done are cancellable: the Calculator first,
// then any node whose explicit variable or control mapping was refused in that wizard (a Filter, 2.3).
// Transport/gesture uncertainty and every other receipt keep the existing gate.
export function calculatorVariableMappingRefusal(operation,receipt){
 const state=operation.nodeApply,ref=operation.lastReceipt;
 const type=state?.request?.target?.type;
 return !operation.transportUncertain&&!!NODE_TYPES[type]?.icon_class
  &&(type==='transform.calculator'||requestedVariableMappings(state).length>0)&&state.pending?.phase==='input_mapping'
  &&ref?.action_key==='node.variables.variable_mapping.internal'&&typeof ref.operation_id==='string'
  &&receipt?.operation_id===ref.operation_id&&receipt.action_key===ref.action_key&&receipt.phase==='variable_mapping'
  &&receipt.status==='AMBIGUOUS'&&receipt.effect_possible===true&&receipt.cleanup_complete===false
  &&receipt.output?.verified===false&&receipt.output.cleanup_complete===false
  &&receipt.error?.code==='CROSSTABLE_VARIABLE_STEP_UNCONFIRMED'
  &&/(?:^|Error: )(?:Foreign variable mapping mask|Unique connected variable source required:|Complete connected field layout required;|Requested variable names collide)/.test(receipt.error.message??'');
}

// A REST variable-port refusal completed before any gesture (LAB-1963):
// no wizard draft exists, so only the existing proof-based release applies.
export function restVariableMappingNoEffectRefusal(operation,receipt){
 const state=operation.nodeApply,ref=operation.lastReceipt;
 return !operation.transportUncertain&&state?.request?.target?.type==='integration.rest_request'&&state.pending?.phase==='input_mapping'
  &&ref?.action_key==='node.variables.variable_mapping.internal'&&typeof ref.operation_id==='string'
  &&receipt?.operation_id===ref.operation_id&&receipt.action_key===ref.action_key&&receipt.phase==='variable_mapping'
  &&receipt.status==='NOT_APPLIED'&&receipt.effect_possible===false&&receipt.cleanup_complete===true
  &&receipt.output?.status==='NOT_APPLIED'&&receipt.output.verified===false&&receipt.output.effect_possible===false&&receipt.output.cleanup_complete===true
  &&receipt.error?.code==='CROSSTABLE_VARIABLE_STEP_UNCONFIRMED';
}

// Only a completed single opening click may settle into this node's own
// union wizard for cancellation. It never permits configure/Done/Execute.
export function unionWizardOpeningRefusal(operation,receipt){
 const state=operation.nodeApply,ref=operation.lastReceipt,n=receipt?.output?.prepared_node_context,w=receipt?.output?.wizard;
 const gestures=receipt?.trace?.filter(e=>e.event==='ui_gesture_applied')??[];
 return !operation.transportUncertain&&state?.request?.target?.type==='variables.column_union'&&state.pending?.phase==='open'
  &&ref?.action_key==='ui.act'&&typeof ref.operation_id==='string'&&ref.id===ref.operation_id&&ref.id.startsWith(operation.id+':n')
  &&receipt?.operation_id===ref.id&&receipt.action_key==='ui.act'&&receipt.status==='AMBIGUOUS'
  &&receipt.effect_possible===true&&receipt.cleanup_complete===true&&sameNode(n,state.node)
  &&(n.surface==='graph'&&w?.status==='absent'||n.surface==='wizard'&&w?.status==='observed'&&w.stage==='variables_column_union')
  &&['WIZARD_CONTEXT_CHANGED','WIZARD_OPEN_NOT_CONFIRMED','UI_DEADLINE_EXCEEDED'].includes(receipt.error?.code)
  &&gestures.length===1&&gestures[0].verb==='begin_wizard'
  &&receipt.trace.filter(e=>e.event==='ui_preconditions_verified'&&e.verb==='begin_wizard').length===1;
}

// Reuse the existing receipted deactivation cancellation, including its exact
// question/buttons, native pending owner and fresh-surface checks.
function deactivationOpeningBinding(operation,r){
 const state=operation.nodeApply,ref=operation.lastReceipt,n=r?.output?.prepared_node_context;
 const gestures=r?.trace?.filter(e=>e.event==='ui_gesture_applied')??[];
 // The settings of any node are opened in several phases, and the work can stop before the question is answered.
 const opened=gestures.length===1&&gestures[0].verb==='begin_wizard'&&r.effect_possible===true
  &&(r.status==='AMBIGUOUS'&&r.error?.code==='WIZARD_CONTEXT_CHANGED'||r.status==='SUCCEEDED')
  &&r.trace.filter(e=>e.event==='ui_preconditions_verified'&&e.verb==='begin_wizard').length===1;
 const refusedAnswer=r?.status==='NOT_APPLIED'&&r.effect_possible===false&&Array.isArray(r.trace)&&!r.trace.some(e=>e.event==='ui_gesture_applied');
 if(operation.transportUncertain||!state?.pending||!opened&&!refusedAnswer||r?.action_key!=='ui.act'||ref?.action_key!=='ui.act'||typeof ref.operation_id!=='string'||r.operation_id!==ref.operation_id
  ||r.operation_id!==ref.id||!r.operation_id.startsWith(operation.id+':n')
  ||r.cleanup_complete!==true
  ||!sameNode(n,state.node)||n.surface!=='graph'||n.locked!==false||typeof n.tid!=='string')return null;
 const s=r.output,path=s.workflow_navigation?.path,crumb=n.pending_wizard_node;
 if(s.authenticated!==true||s.workflow_navigation?.status!=='observed'||!path?.length
  ||!same(path,state.request.workflow_ref.navigation_path)
  ||!(crumb&&same(s.workflow_navigation.current_path,[...path,crumb])||same(s.workflow_navigation.current_path,path))
  ||typeof s.dom_epoch?.document!=='string'||typeof s.active_tab_ref!=='string'||s.ui?.dialogs?.length!==1)return null;
 const binding={kind:'deactivation',release_opening:{node:n,workflow_ref:s.workflow_ref,document:s.dom_epoch.document,
  origin:s.origin,build:s.loginom_build,active_tab_ref:s.active_tab_ref,package_identity:s.package_identity,
  navigation:s.workflow_navigation,dialog:s.ui.dialogs[0],native_pending_overflow:true}};
 const asked=typeof crumb?.tid==='string'&&!!crumb.label&&crumb.tid.startsWith(path.at(-1).tid+'>')&&boundWizardDeactivationConfirmation(s,binding);
 return asked||boundOpeningNotice(s,binding)?structuredClone(binding):null;
}

export function variablesCalculatorDeactivationRefusal(operation,receipt){
 return operation.nodeApply?.request?.target?.type==='variables.calculator'&&!!deactivationOpeningBinding(operation,receipt);
}

// The words of the window that blocks the release, when they were read; otherwise the general advice.
const askAboutWindow=(error,otherwise)=>error.windowWords
 ?'Loginom shows '+error.windowWords+'. Tell the user these words, ask them to answer this window in Loginom themselves with the answer that changes nothing and to return to this scenario graph.'+retry
 :otherwise;

export class NodeReleaseBlocked extends Error {
 constructor(message,userAction) {super(message);this.userAction=userAction;}
}

// D52: a stopped process-console step leaves the context menu that this
// operation's own last right click opened on its console grid or process row.
// The menu has no domain effect; Escape closes it before the quiet-graph proof.
const processFilter='mnContextMenu;mniShowCompletedProcesses';
const ownProcessConsoleMenu=(operation,r,ref=operation.lastReceipt)=>{
 const trace=Array.isArray(r?.trace)?r.trace:[];
 const checked=trace.filter(e=>e.event==='ui_preconditions_verified'),applied=trace.filter(e=>e.event==='ui_gesture_applied');
 const target=checked.length===1&&checked[0].refs?.length===1?(r.output?.ui?.elements??[]).filter(e=>e.ref===checked[0].refs[0]):[];
 return !operation.transportUncertain&&ref?.action_key==='ui.act'&&typeof ref.operation_id==='string'
  &&ref.operation_id.startsWith(operation.id+':n')&&r?.operation_id===ref.operation_id&&r.action_key==='ui.act'
  &&r.status==='SUCCEEDED'&&r.cleanup_complete===true&&checked[0]?.verb==='right_click'
  &&applied.length===1&&applied[0].verb==='right_click'&&target.length===1
  &&/^(?:MF;)?ConsoleForm;ProgressForm;(?:trpProgress;grd;tbl$|colProcess_)/.test(target[0].tid??'');
};
// D60: Escape on this menu was refused before its gesture (the console kept repainting), so the
// operation's last receipt is not the right click. The menu is still its own when every receipt after
// its own successful console right click is such a no-effect refusal that observed the menu still open.
const menuKeptByRefusal=(operation,ref,r)=>{
 const trace=Array.isArray(r?.trace)?r.trace:[];
 return ref?.action_key==='ui.act'&&typeof ref.operation_id==='string'&&ref.operation_id.startsWith(operation.id+':n')
  &&r?.operation_id===ref.operation_id&&r.action_key==='ui.act'&&r.status==='NOT_APPLIED'&&r.effect_possible===false
  &&r.cleanup_complete===true&&r.phase==='preconditions'&&r.error?.code==='UI_EPOCH_CHANGED'
  &&!trace.some(e=>['ui_preconditions_verified','ui_gesture_applied'].includes(e.event))
  &&(r.output?.ui?.elements??[]).filter(e=>e.tid===processFilter&&e.allowed_actions?.includes('press')).length===1;
};
async function ownMenuBehindRefusedEscape(operation,r,readReceipt){
 const trail=operation.receiptTrail,last=operation.lastReceipt;
 if(operation.transportUncertain||!Array.isArray(trail)||trail.at(-1)?.operation_id!==last?.operation_id)return false;
 for(let i=trail.length-1;i>=0;i--){
  const ref=trail[i];let receipt=r;
  if(i<trail.length-1){const response=await readReceipt(ref);receipt=response?.state==='completed'?response.receipt:null;}
  if(!receipt)return false;
  if(i<trail.length-1&&ownProcessConsoleMenu(operation,receipt,ref))return true;
  if(!menuKeptByRefusal(operation,ref,receipt))return false;
 }
 return false;
}
async function closeOwnProcessConsoleMenu(channel,node){
 const items=s=>(s.ui?.elements??[]).filter(e=>e.tid===processFilter&&e.allowed_actions?.includes('press'));
 const graph=s=>s.wizard?.status==='absent'&&sameNode(s.prepared_node_context,node)&&s.prepared_node_context.surface==='graph';
 try{
  const s=await channel.observe({condition:'own process console menu before release',readProcessControls:true,
   ready:s=>graph(s)&&items(s).length<=1});
  if(items(s).length===0)return;
  await channel.perform({condition:'close own process console menu',initialObservation:s,ready:s=>graph(s)&&items(s).length===1,
   identity:()=>({node,menu:'mnContextMenu'}),resolve:s=>({verb:'press',ref:items(s)[0].ref,key:'Escape'})});
  await channel.observe({condition:'own process console menu closed',readProcessControls:true,ready:s=>graph(s)&&items(s).length===0});
 }catch(error){
  throw new NodeReleaseBlocked('The process console menu of this operation was not closed: '+String(error.message).slice(0,300),
   'Ask the user to dismiss the open process console menu with Escape and return to this scenario graph.'+retry);
 }
}

// After No, Loginom 7.4.2 shows the scheme again but leaves «node > Настройка» in the path, also when a person has answered.
// Every later step would miss its workflow. The crumb of the scenario brings the path back and opens nothing. A deep path can
// cut that crumb off too: then Back of the same path bar, which is offered only when it leads to this open scenario.
async function leaveUnopenedSettings(channel,node,path){
 const graph=s=>sameNode(s.prepared_node_context,node)&&s.prepared_node_context.surface==='graph'&&s.wizard?.status==='absent'&&s.ui?.dialogs?.length===0;
 const left=s=>graph(s)&&!!s.prepared_node_context.pending_wizard_node,{tid,label}=path.at(-1);
 const crumbs=s=>{
  const own=s.ui.elements.filter(e=>e.tid===tid&&e.label===label&&e.allowed_actions?.includes('click')&&e.interaction?.state==='point_observed');
  return own.length?own:s.ui.elements.filter(e=>e.tid===s.workflow_ref?.prefix+';back'&&e.allowed_actions?.includes('click'));
 };
 if(!left(await channel.observe({condition:'scheme after the unopened settings',ready:graph})))return;
 const s=await channel.observe({condition:'path after the unopened settings',readNavigation:true,ready:left});
 if(crumbs(s).length!==1)throw new NodeReleaseBlocked('The path still names the settings that were not opened, and its scenario crumb is not visible',
  'Ask the user to click «'+label+'» in the path above the scheme in Loginom, so that the path ends with this scenario.'+retry);
 await channel.perform({condition:'return the path from the unopened settings to the scenario',initialObservation:s,ready:s=>left(s)&&crumbs(s).length===1,
  identity:()=>({node,path}),resolve:s=>({verb:'click',ref:crumbs(s)[0].ref})});
 await channel.observe({condition:'path returned to the scenario',readNavigation:true,ready:s=>graph(s)&&!left(s)});
}

const inputWizardBlocked=message=>Object.assign(new NodeReleaseBlocked(message,
 'Ask the user to preserve their manual settings and finish or close the input wizard themselves in Loginom. Return to the original scenario graph.'+retry),
 {userOnly:true});

// A variable mapping read can deactivate the Import and leave its draft open.
// A completed read receipt and the original native graph prove cleanup after
// Cancel. The failed read itself remains ambiguous.
export async function settleImportMappingRead({operation,channel,receipt}) {
 const state=operation.nodeApply,request=state?.request,ref=operation.lastReceipt;
 if(!['imports.text','imports.excel'].includes(request?.target?.type)||!state.pending||operation.transportUncertain)return;
 const node=state.node??(state.pending.phase==='target'&&request.target.kind==='existing'?request.target.ref:null);
 const opening=receipt?.output?.read_opening;
 if(!node||!ref||ref.action_key!=='node.variables.variable_mapping_read.internal'
   ||typeof ref.id!=='string'||ref.id!==ref.operation_id||!ref.id.startsWith(operation.id+':n')
   ||receipt?.operation_id!==ref.id||receipt.action_key!==ref.action_key||receipt.action_revision!=='1'
   ||receipt.phase!=='variable_mapping_read'||receipt.status!=='AMBIGUOUS'||receipt.effect_possible!==true
   ||receipt.cleanup_complete!==false||receipt.output.verified!==false||receipt.output.cleanup_complete!==false
   ||receipt.error?.code!=='CROSSTABLE_VARIABLE_STEP_UNCONFIRMED'
   ||!opening||!['document_id','workflow_id','node_id'].every(k=>opening.node?.[k]===node[k])
   ||typeof opening.port_guid!=='string'||!opening.port_guid
   ||![ref.id+':port',ref.id+':readback:port'].includes(opening.opening_operation_id))return;
 try{return await channel.releaseImportMappingRead(opening);}
 catch(error){
  throw new NodeReleaseBlocked('Import mapping read cleanup is unconfirmed: '+String(error.message).slice(0,300),
   'Warn the user about discarding unsaved wizard settings. Cancel only this Import input wizard when its owner is identified, then return to the original scenario graph.'+retry);
 }
}

// Proves that a stopped node operation no longer holds the workspace: the last
// browser call settled, only this operation's own draft
// or output Table view was cleaned up, and the same unlocked node rests on an
// unchanged, quiet graph. The proof says nothing about the node's settings or
// execution; the caller reports those as unknown unless already verified.
export async function releasePendingNode({operation,channel,readReceipt,restoreRead,
 deadline=operation.deadline,now=channel.now??Date.now}) {
 const state=operation.nodeApply,node=state?.node;
 requireValue(state?.pending&&node&&!state.result,'Release requires an unresolved phase of a known node');
 requireValue(Number.isFinite(deadline),'Release requires an explicit finite deadline');
 requireValue(!operation.transportUncertain,'The last browser call has not confirmed completion; inspect the operation again later');
 let settleWizard,beforeSettlement,openingConfirmation,portOpening,ownQuestion;
 let draftReceipt=false,variableDraft=false,inputOpeningRefused=false,consoleMenu=false;
 const bindInputOpening=async(ref,expected)=>{
  const opening=await channel.reconcileInputPortOpening(ref,expected);
  requireValue(opening.port_guid===expected.port_guid,'The stopped input opening port identity changed');
  return opening;
 };
 if(operation.portReadCleanupComplete!==undefined)requireValue(operation.portReadCleanupComplete===true,
  'The last output-port read has no confirmed settled cleanup');
 // A wizard cancel is an owned step that replaces the last receipt. Once that
 // step settled, the refused mapping it served is again the one to release.
 if(operation.variableMappingRelease&&operation.lastReceipt?.action_key==='node.variables.variable_mapping_cancel.internal'){
  const cancel=await readReceipt(operation.lastReceipt);
  requireValue(cancel?.state==='completed'&&cancel.receipt?.operation_id===operation.lastReceipt.operation_id,
   'The variable mapping wizard cancel has not confirmed completion');
  operation.lastReceipt=operation.variableMappingRelease;
 }
 if(operation.lastReceipt){
  const response=await readReceipt(operation.lastReceipt);
  const r=response?.receipt;
  if(response?.state==='completed'&&operation.lastReceipt.operation_id)
   requireValue(r?.operation_id===operation.lastReceipt.operation_id,'The last wizard receipt identity changed');
  // REST configure never commits Done/Execute. Its completed failure receipt
  // can truthfully retain cleanup=false because the draft is still open.
  // Permit only the existing owned-wizard cancellation and quiet-graph proof;
  // this does not replay configure or accept unknown transport completion.
  const restDraft=state.pending.phase==='configure'&&state.request.target?.type==='integration.rest_request'
   &&typeof operation.lastReceipt.operation_id==='string'&&r?.operation_id===operation.lastReceipt.operation_id
   &&operation.lastReceipt.action_key==='node.rest.configure.internal'&&r.action_key===operation.lastReceipt.action_key
   &&r.phase==='configure'&&r.status==='AMBIGUOUS'&&r.effect_possible===true&&r.cleanup_complete===false
   &&r.output?.verified===false&&r.output.cleanup_complete===false&&r.error?.code==='REST_STEP_UNCONFIRMED';
  const trace=Array.isArray(r?.trace)?r.trace:[],gestures=trace.filter(e=>e.event==='ui_gesture_applied');
  const exportDraft=state.pending.phase==='configure'&&state.request.target?.type==='exports.text'
   &&operation.lastReceipt.action_key==='node.export.next'&&r?.action_key==='node.export.next'
   &&r.phase==='export_next'&&r.status==='AMBIGUOUS'&&r.effect_possible===true&&r.cleanup_complete===false
   &&['EXPORT_NEXT_UNCONFIRMED','EXPORT_NEXT_UNSETTLED'].includes(r.error?.code);
  const wizardDraft=state.pending.phase==='configure'&&operation.lastReceipt.action_key==='ui.act'&&r?.action_key==='ui.act'
   &&r.status==='AMBIGUOUS'&&r.effect_possible===true&&r.cleanup_complete===false
   &&sameNode(r.output?.prepared_node_context,node)&&r.output.prepared_node_context.surface==='wizard'
   &&r.output.wizard?.status==='observed'&&r.output.wizard.root_ref&&gestures.length===1
   &&['wizard_step','set_wizard_field'].includes(gestures[0].verb)
   &&['WIZARD_STEP_NOT_CONFIRMED','WIZARD_FIELD_NOT_CONFIRMED'].includes(r.error?.code);
  variableDraft=calculatorVariableMappingRefusal(operation,r);
  // Escape has its own receipt; a later release must still own this menu.
  if(ownProcessConsoleMenu(operation,r))operation.processConsoleMenuRelease=true;
  else if(!operation.processConsoleMenuRelease&&await ownMenuBehindRefusedEscape(operation,r,readReceipt))operation.processConsoleMenuRelease=true;
  consoleMenu=operation.processConsoleMenuRelease===true;
  const ref=operation.lastReceipt,inputOpening=stoppedInputOpening(operation,r);
  if(ref.action_key==='node.input_port.open.internal'&&trace.some(e=>e.event==='input_port_menu_closed'
   ||e.event==='input_port_menu_issued'&&r.cleanup_complete===true&&r.status!=='SUCCEEDED'))
   requireValue(inputOpening?.surface==='graph','The port-menu cleanup receipt identity changed');
  let completedPortOpening;
  if(isRecoverableInputOpening(operation)){
   requireValue(inputOpeningReceipt(operation,r),'The original input opening receipt is unconfirmed');
   inputOpeningRefused=!inputOpening&&refusedInputOpening(operation,r);
   completedPortOpening=completedInputOpening(operation,r);
   requireValue(inputOpening||inputOpeningRefused||completedPortOpening,'The original input opening receipt is unconfirmed');
   if(isTextExportInputOpening(operation)&&inputOpening)
    requireValue(inputOpening.port===0&&inputOpening.native_index===0,'The stopped export input opening port identity changed');
  }
  // A read of variables changes nothing on the scheme: it opens the port menu and the preview. When their closing was not
  // proved in the step, the proof of the quiet scheme below decides, and it refuses a visible menu or window.
  const variableRead=state.pending.phase==='read'&&operation.lastReceipt.action_key==='node.variables.variable_output.internal'
   &&r?.action_key===operation.lastReceipt.action_key&&r.phase==='variable_output'&&r.status==='AMBIGUOUS'&&r.cleanup_complete===false
   &&r.output?.verified===false&&r.output.native_pending!==true;
  const draft=restDraft||exportDraft||wizardDraft||variableDraft||!!inputOpening||!!completedPortOpening;
  draftReceipt=draft;
  const mappingReadCleanup=response?.state==='completed'&&await settleImportMappingRead({operation,channel,receipt:r});
  requireValue(response?.state==='completed'&&(r?.cleanup_complete===true||draft||variableRead||mappingReadCleanup?.cleanup_complete===true),
   'The last browser gesture of this operation has no confirmed cleanup');
  const n=r.output?.prepared_node_context,w=r.output?.wizard;
  if(unionWizardOpeningRefusal(operation,r))settleWizard={node:n,graph_only:true,union_opening:true,
   opening_label:n.pending_wizard_node?.label,deadline};
  openingConfirmation=deactivationOpeningBinding(operation,r)??undefined;
  // Loginom's own question about lost links stays open over the wizard that this step moved forward. Only that exact
  // question is admitted, and closing the wizard answers it with Cancel.
  if(!openingConfirmation&&r.action_key==='ui.act'&&n?.surface==='wizard'&&sameNode(n,node)&&r.output?.ui?.dialogs?.length===1)
   try{ownQuestion=wizardCloseBinding(r.output);}catch{ /* Another wizard state keeps the ordinary refusal. */ }
  if(draft){
   requireValue(typeof operation.lastReceipt.operation_id==='string'&&r.operation_id===operation.lastReceipt.operation_id,
    'The completed draft receipt identity changed');
  }
  if(inputOpening?.surface==='graph')portOpening=await bindInputOpening(ref,inputOpening);
  // Close has its own receipt. Keep the original opening for every later release proof.
  if(inputOpening||completedPortOpening)
   operation.inputOpeningRelease??={reference:ref,opening:inputOpening??completedPortOpening};
  const graphReturn=n?.surface==='graph'&&w?.status==='absent'
    &&['confirm_wizard_close','finish_wizard','execute_wizard'].includes(gestures[0]?.verb);
  if(!draft&&r.action_key==='ui.act'&&typeof operation.lastReceipt.operation_id==='string'&&r.operation_id===operation.lastReceipt.operation_id
    &&r.status==='AMBIGUOUS'&&r.effect_possible===true&&n?.verified===true&&sameNode(n,node)
    &&(n.surface==='wizard'&&w?.status==='observed'&&w.root_ref||graphReturn)
    &&Number.isFinite(state.deadline)&&Number.isFinite(state.pending.deadline)
    &&['WIZARD_OPEN_NOT_CONFIRMED','WIZARD_STEP_NOT_CONFIRMED','WIZARD_PAGE_REFUSED','WIZARD_CANCEL_NOT_CONFIRMED','WIZARD_FINISH_NOT_CONFIRMED','WIZARD_FIELD_NOT_CONFIRMED'].includes(r.error?.code)
    &&gestures.length===1
    &&['open_wizard','begin_wizard','confirm_wizard_deactivation','wizard_step','finish_wizard','execute_wizard','confirm_wizard_close','set_wizard_field'].includes(gestures[0].verb)) {
   settleWizard={root_ref:w.root_ref,graph_only:graphReturn,node:n,deadline:Math.min(deadline,state.deadline,state.pending.deadline)};
   // The canvas is hidden while the wizard is still on the screen, so there is no graph to compare yet.
   beforeSettlement=await readReleaseGraph(operation,node,settleWizard.deadline,now).catch(error=>{
    if(n.surface==='wizard'&&/Workflow navigation changed|Graph model\/DOM binding unavailable/.test(String(error?.message)))return undefined;
    throw error;
   });
  }
  // A settled browser call can return to its graph before Preview's own
  // loading mask disappears. The existing observer admits only that node's
  // native graph-loading owner, never a dialog or a foreign mask.
  if(!settleWizard&&sameNode(n,node)&&n.surface==='graph'&&w?.status==='absent')
   settleWizard={graph_only:true,node:n,deadline};
  if(wizardDraft)settleWizard={root_ref:w.root_ref,node:n,deadline};
 }
 const cleanup={wizard_closed:false,read_view_restored:false,views_returned:false};
 const inputRelease=operation.inputOpeningRelease;
 const verifyRelease=async()=>{
  const proof=await verifyQuietNodeGraph({operation,channel,node,deadline,now,cleanup,openingConfirmation});
  if(inputRelease)await channel.reconcileInputPortOpening(inputRelease.reference,inputRelease.opening,{release:true});
  return failure?{...proof,failure}:proof;
 };
 // Beside its own run, a step can leave a run of another node that it needed for its settings.
 const failure=await endSourceRun(operation,{deadline});
 if(operation.stopSignal?.aborted&&runGoesOn(operation)){
  const stopped=await stopLaunchedExecution(operation.launchedRun);
  // A run that has ended by itself was not read: its result stays unknown, and so does that of an earlier launch of this step.
  state.execution=stopped?{status:'cancelled',execution_id:stopped.execution_id,stop_verified:true}
   :{status:'unknown',execution_id:operation.launchedRun.execution_id??null};
  operation.launchedRun.over=true;
 }
 if(restoreRead)cleanup.read_view_restored=await restoreRead();
 if(inputOpeningRefused)return verifyRelease();
 // A heavy wizard can exceed the observation budget; only the user can then
 // cancel it. Its unsaved settings are lost, which the agent must say first.
 const observeSurface=()=>channel.observe({condition:'stopped node release surface',releaseWizard:true,
  ...(openingConfirmation??ownQuestion?{wizardConfirmation:openingConfirmation??ownQuestion}:{}),...(settleWizard?{settleWizard}:{}),
  ready:s=>['absent','observed'].includes(s.wizard?.status)}).catch(error=>{
   const message='The Loginom workspace could not be observed for release: '+String(error.message).slice(0,700);
   throw inputRelease?.opening.surface==='wizard'?inputWizardBlocked(message):new NodeReleaseBlocked(message,
    askAboutWindow(error,'Warn the user that unsaved settings of the open wizard will be lost, ask them to close any open Loginom wizard or dialog with its Cancel button and return to this scenario graph.'+retry));});
 // Loginom 7.4.2 shows a refused Calculator variable mapping in a wizard that the
 // generic observer neither stages nor owns; only its opening receipt binds it.
 // Close it through the mapping's own Close/confirm sequence, or accept that the
 // user already closed it.
 if(variableDraft){
  operation.variableMappingRelease??=structuredClone(operation.lastReceipt);
  const opening=operation.lastReceipt.operation_id+':port';
  const mappings=requestedVariableMappings(state),icon=NODE_TYPES[state.request.target?.type]?.icon_class;
  const draft=await channel.observe({condition:'refused variable mapping surface',
   ready:s=>['absent','observed'].includes(s.wizard?.status)}).catch(error=>{
    throw new NodeReleaseBlocked('The Loginom workspace could not be observed for release: '+String(error.message).slice(0,700),
     askAboutWindow(error,'Warn the user that unsaved settings of the open wizard will be lost, ask them to close any open Loginom wizard or dialog with its Cancel button and return to this scenario graph.'+retry));});
  if(draft.wizard.status==='observed'){
   requireValue(mappings.length===1&&icon&&sameNode(draft.prepared_node_context,node)&&draft.prepared_node_context.surface==='wizard'
    &&draft.prepared_node_context.input_port?.node_icon_class===icon
    &&draft.prepared_node_context.input_port.opening_operation_id===opening
    &&draft.ui?.dialogs?.length===0&&draft.ui?.masks?.length===0,'The stopped variable port owner changed');
   try{await channel.cancelVariablePortMapping({direction:'input',kind:mappings[0].kind,port:mappings[0].port},opening);}
   catch(error){
    throw new NodeReleaseBlocked('The refused variable mapping wizard was not closed: '+String(error.message).slice(0,300),
     'Warn the user that unsaved settings of the open wizard will be lost, ask them to close the Loginom wizard «Настройка соответствия между переменными» with its Cancel button and return to this scenario graph.'+retry);
   }
   cleanup.wizard_closed=true;
  }
 }
 let current=await observeSurface();
 if(inputRelease&&!portOpening
  &&!(current.wizard.status==='absent'&&current.prepared_node_context?.surface==='graph')){
  try{portOpening=await bindInputOpening(inputRelease.reference,inputRelease.opening);}
  catch(error){throw inputWizardBlocked(String(error.message).slice(0,300));}
  current=await observeSurface();
 }
 if(beforeSettlement)requireValue(same(beforeSettlement,await readReleaseGraph(operation,node,settleWizard.deadline,now)),
  'The graph changed while the original wizard gesture settled; no cleanup was authorized');
 if(openingConfirmation){
  // No to the question, OK to a notice: neither changes anything.
  await channel.perform({condition:'cancel only the stopped opening deactivation question',initialObservation:current,
   ready:s=>boundWizardDeactivationConfirmation(s,openingConfirmation)||boundOpeningNotice(s,openingConfirmation),identity:()=>openingConfirmation,
   resolve:s=>({verb:'click',ref:s.ui.elements.find(e=>(boundOpeningNotice(s,openingConfirmation)?/^msgbox(?:-\d+)?;tlb;ok$/:/^msgbox(?:-\d+)?;tlb;cancel$/).test(e.tid??'')&&e.signature?.dialog_ref===s.ui.dialogs[0].ref).ref})});
 }
 if(draftReceipt)requireValue(current.ui?.dialogs?.length===0&&current.ui?.masks?.length===0,
  'The stopped draft has a blocking dialog or mask');
 if(portOpening?.surface==='graph')requireValue(current.wizard?.status==='absent'
  &&sameNode(current.prepared_node_context,node)&&current.prepared_node_context.surface==='graph'
  &&current.prepared_node_context.locked===false,'The stopped input port is no longer on its original graph');
 else if(portOpening&&!(current.wizard?.status==='observed'&&current.wizard.stage==='input_mapping'
  &&sameNode(current.prepared_node_context,node)&&current.prepared_node_context.surface==='wizard'
  &&['direction','port','native_index','port_guid','opening_operation_id'].every(key=>
   current.prepared_node_context.input_port?.[key]===(key==='direction'?'input':portOpening[key]))))
  throw inputWizardBlocked('The stopped input port wizard owner changed');
 if(current.wizard.status==='observed'){
  if(inputRelease?.opening.surface==='wizard'&&!operation.releaseDraftKey&&!operation.agentDraft)
   throw inputWizardBlocked('The original input wizard draft is changed or could not be verified');
  if(current.prepared_node_context?.surface!=='wizard'||!sameNode(current.prepared_node_context,node))
   throw new NodeReleaseBlocked('A Loginom wizard of another node is open',
    'Ask the user to close the open Loginom wizard of another node with its Cancel button and return to this scenario graph.'+retry);
  operation.requireReleaseDraft?.();
  // A wizard draft is committed only by Done/Execute. Closing this node's own
  // draft discards uncommitted settings; earlier committed settings remain.
  try{await closePreparedWizard(channel,{initialObservation:current});}
  catch(error){
   if(portOpening?.surface==='wizard')throw inputWizardBlocked(String(error.message).slice(0,300));
   throw error;
  }
  cleanup.wizard_closed=true;
 }
 // A read stopped before its Table became active leaves this node's
 // visualizers open; return through the observed scenario control only.
 if(current.wizard.status==='absent'&&current.prepared_node_context?.surface==='views'&&sameNode(current.prepared_node_context,node))
  cleanup.views_returned=(await returnFromNodeViews(channel,node)).returned;
 if(consoleMenu)await closeOwnProcessConsoleMenu(channel,node);
 if(openingConfirmation||current.wizard.status==='absent'&&sameNode(current.prepared_node_context,node)&&current.prepared_node_context.pending_wizard_node)
  await leaveUnopenedSettings(channel,node,state.request.workflow_ref.navigation_path);
 return verifyRelease();
}

function stoppedInputOpening(operation,r,{recovered=false}={}){
 const ref=operation.lastReceipt;
 if(operation.nodeApply.pending.phase!=='input_mapping'||ref.action_key!=='node.input_port.open.internal'
  ||typeof ref.operation_id!=='string'||ref.id!==ref.operation_id||!ref.id.startsWith(operation.id+':n')
  ||r?.action_key!==ref.action_key||r.phase!=='port_open'
  ||r.output?.verified!==false||r.error?.code!=='OUTPUT_PORT_OPEN_UNCONFIRMED'||!Array.isArray(r.trace))return null;
 const count=name=>r.trace.filter(e=>e.event==='input_port_'+name).length;
 const reservations=r.trace.filter(e=>e.event==='input_port_reserved');
 const reservation=reservations[0],nativeIndex=reservation?.native_index,portGuid=reservation?.port_guid;
 // Older receipts omitted the logical port. Only their original 0/0 route
 // can be inferred; the browser still has to match the native receipt.
 const port=reservation?.port??(nativeIndex===0?0:undefined);
 if(reservations.length!==1||!Number.isInteger(port)||port<0||port>99
  ||!Number.isInteger(nativeIndex)||nativeIndex<0||nativeIndex>99||typeof portGuid!=='string'||!portGuid)return null;
 const opened=count('open_issued'),returned=count('open_returned'),menuIssued=count('menu_issued'),menuClosed=count('menu_closed');
 const ambiguous=r.status==='AMBIGUOUS'&&r.effect_possible===true&&r.cleanup_complete===false&&r.output.cleanup_complete===false;
 const cleanMenu=r.status==='NOT_APPLIED'&&r.effect_possible===false&&r.cleanup_complete===true
  &&r.output.cleanup_complete===true&&r.output.effect_possible===false&&menuIssued===1&&menuClosed===1;
 // An issued click can open the owned wizard before Playwright returns.
 if(ambiguous&&opened===1&&(returned===1||(recovered||isTextExportInputOpening(operation))&&returned===0)&&menuIssued<=1&&menuClosed===0)
  return {surface:'wizard',port,native_index:nativeIndex,port_guid:portGuid};
 if(opened===0&&returned===0&&(cleanMenu||ambiguous&&menuIssued<=1&&menuClosed===0))
  return {surface:'graph',port,native_index:nativeIndex,port_guid:portGuid};
 return null;
}

// Browser recovery owns manual UI cleanup. The verifier can release retained
// page bookkeeping while leaving the original failed receipt and draft effect unknown.
export async function verifyRecoveredPendingNode({operation,channel,readReceipt,
 deadline=operation.deadline,now=channel.now??Date.now}) {
 const state=operation.nodeApply,node=state?.node,reference=operation.lastReceipt;
 requireValue(state?.pending&&node&&!state.result,'Recovery requires an unresolved phase of a known node');
 requireValue(Number.isFinite(deadline)&&now()<deadline,'Recovery requires an unexpired finite release deadline');
 requireValue(!operation.transportUncertain,'The last browser call has not confirmed completion; inspect the operation again later');
 if(operation.portReadCleanupComplete!==undefined)requireValue(operation.portReadCleanupComplete===true,
  'The last output-port read has no confirmed settled cleanup');
 requireValue(reference?.operation_id&&reference.action_key,'Recovery requires the original browser receipt identity');
 const response=await readReceipt(reference);
 requireValue(response?.state==='completed','The last browser call has not confirmed completion');
 requireValue(response.receipt?.operation_id===reference.operation_id&&response.receipt.action_key===reference.action_key,
  'The last browser receipt identity changed');
 const receipt=response.receipt;
 let inputRelease=operation.inputOpeningRelease;
 if(!inputRelease){
  const stoppedPort=state.pending.phase==='input_mapping'&&reference.action_key==='node.input_port.open.internal'
   &&(receipt.status==='SUCCEEDED'||receipt.effect_possible===true
    ||Array.isArray(receipt.trace)&&receipt.trace.some(e=>e.event==='input_port_menu_closed'));
  const opening=completedInputOpening(operation,receipt)
   ??(stoppedPort?stoppedInputOpening(operation,receipt,{recovered:true}):null);
  if(isRecoverableInputOpening(operation)){
   requireValue(inputOpeningReceipt(operation,receipt)
    &&(opening?.port===0&&opening.native_index===0||!stoppedPort&&refusedInputOpening(operation,receipt)),
   'The original input opening receipt is unconfirmed');
  }else if(stoppedPort)requireValue(opening,'The stopped input port receipt changed before browser recovery');
  if(opening)inputRelease={reference,opening};
 }
 const cleanup={wizard_closed:false,read_view_restored:false,views_returned:false};
 if(state.request.target?.type==='integration.soap_request'&&state.pending.phase==='configure'
  &&reference.action_key==='node.soap.configure.internal'&&receipt.phase==='configure'
  &&receipt.status==='AMBIGUOUS'&&receipt.error?.code==='SOAP_STEP_UNCONFIRMED'){
  const quiet=s=>s.wizard?.status==='absent'&&s.ui?.dialogs?.length===0&&s.ui?.masks?.length===0;
  const current=await channel.observe({condition:'SOAP configuration left its graph or quiet visualizers',quietGraph:true,
   ready:s=>sameNode(s.prepared_node_context,node)&&['graph','views'].includes(s.prepared_node_context.surface)&&quiet(s)});
  if(current.prepared_node_context.surface==='views')cleanup.views_returned=(await returnFromNodeViews(channel,node,quiet)).returned;
 }
 const proof=await verifyQuietNodeGraph({operation,channel,node,deadline,now,openingConfirmation:false,
  cleanup});
 if(inputRelease)await channel.reconcileInputPortOpening(inputRelease.reference,inputRelease.opening,{release:true});
 return proof;
}

// The step launched its node and has no terminal receipt of that run.
const runGoesOn=operation=>!!operation.launchedRun&&!operation.launchedRun.source&&!operation.launchedRun.over;
const sourceName=run=>run.label===undefined?'a node that this step had to run before its edit':'the source node «'+run.label+'» feeding this node';
export const sourceStopped=run=>'The calculation of '+sourceName(run)+' was stopped as asked, so nothing was changed in this node: '
 +'without that calculation Loginom shows only a part of its fields. This edit has to wait until the source can be calculated in time: go on with the other work and name it in the summary.';
// A person has deleted the launched node: it answers no question about its run, and waiting for one would hold the step for good.
export const launchedNodeGone=(run,graph)=>graph?.complete===true&&graph.document_id===run.node.document_id&&graph.workflow_ref?.workflow_id===run.node.workflow_id
 &&!graph.nodes.some(n=>n.ref.node_id===run.node.node_id);
// The step has left while the source it had started goes on. A request to stop ends that run; a release only finds it ended.
export async function endSourceRun(operation,{signal,deadline}){
 const run=operation.launchedRun;
 if(!run?.source)return undefined;
 operation.deadline=deadline;
 if(!run.over){
  const {document_id,workflow_ref}=operation.nodeApply.request;
  run.gone=run.over=launchedNodeGone(run,await operation.nodeTargetAdapter.observe({document_id,workflow_ref},deadline,signal).catch(()=>null));
 }
 if(!run.over)await run.channel.withSignal(signal,async()=>{
  if(operation.stopSignal?.aborted)run.stopped=!!await stopLaunchedExecution(run);
  else if(await launchGoesOn(run))
   throw Object.assign(new NodeReleaseBlocked('The calculation of '+sourceName(run)+' is still running. '
    +'Stop it with dock_node_stop, or release the operation after it ends'),{running:true});
  run.over=true;
 });
 // That run is over: it no longer casts doubt on the scheme read next.
 operation.nodeApply.target_preflight_effect_possible=run.prior;
 return {code:'NODE_APPLY_STOPPED',message:run.stopped?sourceStopped(run):run.gone?'Loginom no longer shows '+sourceName(run)+', which this step had started: it is no longer in this scenario. Nothing was changed in this node. '
   +'Observe the current scenario, then repeat this request over the sources it has, with a NEW operation_id.':'The step stopped waiting for the calculation of '+sourceName(run)
  +', so nothing was changed in this node. That calculation has ended since. Repeat this request with a NEW operation_id.'};
}

async function verifyQuietNodeGraph({operation,channel,node,deadline,now,cleanup,openingConfirmation}) {
 requireValue(now()<deadline,'Original release graph deadline elapsed');
 const quiet=s=>s.wizard?.status==='absent'&&s.prepared_node_context?.surface==='graph'
  &&sameNode(s.prepared_node_context,node)&&s.prepared_node_context.locked===false
  &&s.ui?.dialogs?.length===0&&s.ui?.masks?.length===0;
 // Its own run keeps the node locked on the same quiet graph: no window is open, so there is nothing to close.
 const calculated=s=>runGoesOn(operation)&&s.prepared_node_context?.locked===true
  &&quiet({...s,prepared_node_context:{...s.prepared_node_context,locked:false}});
 let first;
 try{first=await channel.observe({condition:'released node rests on its unlocked graph',quietGraph:true,ready:s=>quiet(s)||calculated(s)});}
 catch(error){
  throw new NodeReleaseBlocked('The node is not on a quiet unlocked graph: '+String(error.message).slice(0,700),
   askAboutWindow(error,'Ask the user to dismiss any open port context menu. Warn them that unsaved wizard settings will be lost if they use Cancel to close an open Loginom dialog or wizard, then ask them to return to this scenario graph without saving.'+retry));
 }
 if(calculated(first)||runGoesOn(operation)&&await launchGoesOn(operation.launchedRun))throw Object.assign(new NodeReleaseBlocked('The calculation of this node is still running. Stop it with dock_node_stop, or release the operation after it ends'),{running:true});
 const graph=await readReleaseGraph(operation,node,deadline,now);
 const second=await channel.observe({condition:'released node graph remains quiet',quietGraph:true,ready:quiet});
 requireValue(same(graph,await readReleaseGraph(operation,node,deadline,now))&&same(first.prepared_node_context,second.prepared_node_context),
  'The graph changed during release; inspect the operation again');
 requireValue(graph.nodes.filter(n=>same(n.ref,node)).length===1,'The released node is absent from its graph');
 return {verified:true,cleanup_complete:true,effect_possible:!!openingConfirmation||cleanup.wizard_closed||cleanup.read_view_restored||cleanup.views_returned,
  node_context:second.prepared_node_context,graph,cleanup};
}

// Every launch-class gesture prepared in a stopped finish must have a settled
// receipt refused before any precondition or gesture. Selection clicks may have
// succeeded: they are re-observed on resume and commit nothing.
export async function proveFinishLaunchRefused({steps,readReceipt}) {
 const receipts=[];
 for(const step of steps){
  const response=await readReceipt({id:step.internal_operation_id,signature:step.signature,action_key:'ui.act',operation_id:step.internal_operation_id});
  const r=response?.receipt;
  requireValue(response?.state==='completed'&&r?.cleanup_complete===true,'A finish gesture has no settled receipt');
  const refused=r.status==='NOT_APPLIED'&&r.effect_possible===false&&Array.isArray(r.trace)
   &&!r.trace.some(e=>['ui_preconditions_verified','ui_gesture_applied'].includes(e.event));
  requireValue(refused||!['execute_graph_node','deactivate_graph_node','finish_wizard','execute_wizard'].includes(step.verb),
   'A finish launch or deactivation may have taken effect; release the operation instead');
  receipts.push({step:step.step,verb:step.verb,status:r.status,refused_before_gesture:refused});
 }
 return {verified:true,launch_effect:false,receipts};
}

async function readReleaseGraph(operation,node,deadline,now) {
 const request=operation.nodeApply.request;
 requireValue(now()<deadline,'Original release graph deadline elapsed');
 const g=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},deadline,{releaseNode:node});
 requireValue(now()<deadline,'Original release graph deadline elapsed');
 requireValue(g?.complete===true&&g.document_id===node.document_id&&g.workflow_ref?.workflow_id===node.workflow_id,
  'A complete graph of the released node is required');
 return releaseGraph(g);
}
export const releaseGraph=g=>({nodes:g.nodes.map(({ref,type,label,position,inputs,outputs})=>({ref,type,label,position,inputs,outputs})),
 links:g.links,foreign_links:g.foreign_links});

import {readPreparedNodeContext, validatePreparedNodeContext} from './node-context.mjs';
import {captureProcessNodeFocus,restoreProcessNodeFocus} from './process-node-focus.mjs';
import {NODE_TYPES} from './node-contracts.mjs';
import {schemaRowCountEvent} from './schema-row-counts.mjs';

const nodeTypesByIcon=Object.fromEntries(Object.values(NODE_TYPES).map(node=>[node.icon_class,node.type]));

// Execution-journal diagnostics only. Never issue refs or classify a window as
// safe from this read; require the already observed DOM incarnation.
export function makeBlockingWindowDiagnosticCode({refs,origin,build}) {
  if(!Array.isArray(refs)||refs.length>12||refs.some(r=>typeof r!=='string'||r.length>128))throw Error('Bound dialog refs required');
  return `async page=>page.evaluate(${readBlockingWindows.toString()},${JSON.stringify({refs,origin,build})})`;
}

function readBlockingWindows({refs,origin,build}) {
  if(location.origin!==origin||globalThis.bg?.app?.Version!==build)return {status:'context_changed'};
  const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
  if(state?.document!==document)return {status:'document_changed'};
  const roots=[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog')];
  const short=v=>typeof v==='string'?v.slice(0,512):null;
  const shown=e=>{const box=e.getBoundingClientRect();return box.width>0&&box.height>0&&getComputedStyle(e).visibility!=='hidden';};
  const words=text=>(text??'').replace(/\s+/g,' ').trim();
  // What a person sees in the window. Only a message box gives its text: other dialogs can list files or data.
  const face=(root,component)=>{
    const title=words([...root.querySelectorAll('[role="heading"],.x-title-text')].find(shown)?.textContent).slice(0,120);
    const buttons=[...new Set([...root.querySelectorAll('[data-tid*=";tlb;"],.x-btn')].filter(shown).map(e=>words(e.textContent).slice(0,60)).filter(Boolean))].slice(0,6);
    if(component?.xtype!=='messagebox')return {title,buttons};
    let text=words(root.innerText??root.textContent);
    if(title&&text.startsWith(title))text=text.slice(title.length).trim();
    for(const label of [...buttons].reverse())if(text.endsWith(label))text=text.slice(0,-label.length).trim();
    return {title,text:text.slice(0,400),buttons};
  };
  return {status:'observed',viewport:{width:innerWidth,height:innerHeight,scroll_x:globalThis.scrollX??null,scroll_y:globalThis.scrollY??null,
    visual_offset_top:globalThis.visualViewport?.offsetTop??null,visual_offset_left:globalThis.visualViewport?.offsetLeft??null},
    windows:refs.map(ref=>{
      const found=roots.filter(e=>state.ids.get(e)===ref);
      if(found.length!==1)return {ref,status:'incarnation_changed'};
      const root=found[0],box=root.getBoundingClientRect(),style=getComputedStyle(root);
      const component=globalThis.Ext?.getCmp?.(root.id??root.getAttribute('id')),prep=globalThis.__loginomDockPreparationV1;
      return {ref,status:'observed',tid:short(root.getAttribute('data-tid')),id:short(root.id??root.getAttribute('id')),
        ...face(root,component),class_name:short(root.getAttribute('class')),bounding_box:{x:box.x,y:box.y,width:box.width,height:box.height},
        style:Object.fromEntries(['display','visibility','opacity','position','top','left','width','height','transform','zIndex'].map(k=>[k,short(style[k])])),
        native_owner:{class_name:short(component?.$className),xtype:short(component?.xtype),exact_dom:component?.el?.dom===root,
          hidden:typeof component?.hidden==='boolean'?component.hidden:null,
          prepared_picker:prep?.document===document&&prep.receipts instanceof Map&&[...prep.receipts.values()].some(r=>r.openDialogElement===root&&r.openDialog===component)}};
    })};
}

// The model receives opaque observed references, never executable selectors or
// browser code. All browser-side inspection and gestures below are client-pinned.
export const uiActionSchema = {
  type: 'object', additionalProperties: false, required: ['verb'],
  properties: {
    verb: { type: 'string', enum: ['click', 'double_click', 'right_click', 'fill', 'press', 'drag', 'scroll', 'scroll_horizontal', 'set_checked', 'replace_expression', 'set_wizard_field', 'wizard_step', 'select_wizard_option', 'apply_expression_parameters', 'cancel_expression_parameters', 'open_wizard', 'begin_wizard', 'confirm_wizard_deactivation', 'finish_wizard', 'execute_wizard', 'execute_graph_node', 'deactivate_graph_node', 'confirm_wizard_close', 'show_process_node', 'cancel_process', 'open_node_views', 'enter_table', 'apply_output_column', 'cancel_output_column', 'apply_reform_column', 'cancel_reform_column'] },
    expected_stage: { oneOf:[{type:'string',enum:['loop_node','loop_params','supernode','python_columns','python_code','datatovar','lgd_import','lgd_export','coarse_classes','coarse_classes_model','coarse_classes_mapping_1','coarse_classes_mapping_2','factor_analysis','table_tree','tree_json','assn_rules','assn_rules_auxiliary','binning','binning_ranges_mapping','auto_correlation','json_tree','tree_table','tree_input_mapping','tree_output_mapping','corr_analysis','excel_import_file','excel_import_columns','learn_partition','lin_regression','lin_regression_details','ungroup_seasonal','normalization','clustering','text_import_file','text_import_format','text_export_params','text_export_format','excel_export','input_mapping','output_mapping','variables_to_table','calculator','grouping','crosstable','sorting','replacement','collapse','missing_values','sampling','data_partition','smoothing','sliding_window','date_time','field_parameters','row_filter','ungroup','join','union','enrich','col_union','done']},{const:['output_mapping','done']},{const:['tree_output_mapping','done']}],
      description: 'Required only for wizard_step: destination after the observed next/previous control, not the current stage. For delimited Text Import, next follows text_import_file → text_import_format → output_mapping → done; previous reverses this order. input_mapping means a separate INPUT PORT mapping wizard, never Text Import output columns. Calculator, Grouping and Sorting validation may use [output_mapping, done] for its conditional output page; JSON-to-tree may use [tree_output_mapping, done]. Other wizard families may have different paths; inspect their current UI and sources instead of guessing. Do not pass this field to open_wizard or finish_wizard.' },
    checked: { type: 'boolean' },
    delta_y: { type: 'integer', minimum: -1000, maximum: 1000 },
    delta_x: { type: 'integer', minimum: -1000, maximum: 1000 },
    ref: { type: 'string', maxLength: 128 }, text: { type: 'string', maxLength: 2048 },
    key: { type: 'string', enum: ['Enter', 'Escape', 'Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete', 'Space', 'F2', 'F3'] },
    source_ref: { type: 'string', maxLength: 128 }, target_ref: { type: 'string', maxLength: 128 },
  },
};

export function validateUiAction(action, snapshot) {
  if (!action || typeof action !== 'object' || Array.isArray(action) || !uiActionSchema.properties.verb.enum.includes(action.verb)) throw new Error('Unsupported observed UI action');
  const fields = action.verb === 'wizard_step' ? ['verb','ref','expected_stage'] : action.verb === 'drag' ? ['verb', 'source_ref', 'target_ref']
    : ['fill','replace_expression','set_wizard_field'].includes(action.verb) ? ['verb', 'ref', 'text'] : action.verb === 'press' ? ['verb', 'ref', 'key'] : action.verb === 'scroll' ? ['verb', 'ref', 'delta_y'] : action.verb === 'scroll_horizontal' ? ['verb','ref','delta_x'] : action.verb === 'set_checked' ? ['verb','ref','checked'] : ['verb', 'ref'];
  if (Object.keys(action).some(key => !fields.includes(key)) || fields.some(key => !(key in action))) throw new Error('UI action fields do not match its verb');
  const refs = action.verb === 'drag' ? [action.source_ref, action.target_ref] : [action.ref];
  if (refs.some(ref => typeof ref !== 'string' || !/^ui-[a-zA-Z0-9-]{1,124}$/.test(ref))) throw new Error('UI action requires opaque observed references: copy the element.ref value beginning with ui- from the delivered observation; tid and identity.anchor_tid are not action refs');
  if (action.verb === 'drag' && action.source_ref === action.target_ref) throw new Error('Drag requires different source and target references');
  if (['fill','replace_expression','set_wizard_field'].includes(action.verb) && (typeof action.text !== 'string' || action.text.length > 2048 || /\0/.test(action.text))) throw new Error('UI text must be at most 2048 characters without NUL');
  if(action.verb==='set_wizard_field' && (action.text.length>256 || /[\r\n]/.test(action.text)))throw new Error('Wizard field text requires at most 256 characters without line breaks');
  if(action.verb==='replace_expression' && (/\r/.test(action.text) || action.text.split('\n').length>128))throw new Error('Expression replacement requires LF lines, at most 128');
  if(action.verb==='wizard_step' && !uiActionSchema.properties.expected_stage.oneOf[0].enum.includes(action.expected_stage)&&!uiActionSchema.properties.expected_stage.oneOf.some(schema=>schema.const&&JSON.stringify(schema.const)===JSON.stringify(action.expected_stage)))throw new Error('wizard_step requires a recognized expected_stage');
  if (action.verb === 'press' && !uiActionSchema.properties.key.enum.includes(action.key)) throw new Error('Unsupported UI key; clipboard and navigation shortcuts are not allowed');
  if (action.verb === 'scroll' && (!Number.isInteger(action.delta_y) || !action.delta_y || Math.abs(action.delta_y)>1000)) throw new Error('Scroll requires a nonzero integer delta_y within -1000..1000');
  if (action.verb === 'scroll_horizontal' && (!Number.isInteger(action.delta_x) || !action.delta_x || Math.abs(action.delta_x)>1000)) throw new Error('Horizontal scroll requires a nonzero integer delta_x within -1000..1000');
  if (action.verb === 'set_checked' && typeof action.checked !== 'boolean') throw new Error('set_checked requires a boolean checked value');
  if (snapshot) {
    if(action.verb==='wizard_step'&&Array.isArray(action.expected_stage)&&action.expected_stage[0]==='tree_output_mapping'&&!['json_tree','table_tree'].includes(snapshot.wizard?.stage))throw new Error('Tree conditional destinations require JSON tree configuration');
    if(action.verb==='wizard_step'&&Array.isArray(action.expected_stage)&&!['factor_analysis','table_tree','tree_json','json_tree','tree_table','variables_to_table','calculator','grouping','crosstable','sorting','replacement','collapse','missing_values','sampling','data_partition','smoothing','sliding_window','date_time','field_parameters','row_filter','ungroup','ungroup_seasonal','join','union','enrich','col_union'].includes(snapshot.wizard?.stage))throw new Error('Conditional destinations require a supported transform configuration');
    if(action.verb==='wizard_step' && (snapshot.wizard?.status!=='observed' || snapshot.wizard.stage===action.expected_stage))throw new Error('wizard_step requires a different destination stage and an observed wizard');
    if (!Array.isArray(snapshot.ui?.elements)) throw new Error('UI action requires an observation snapshot');
    for (const ref of refs) {
      const elements = snapshot.ui.elements.filter(element => element.ref === ref);
      if (elements.length !== 1 || !elements[0].allowed_actions?.includes(action.verb)) throw new Error('UI reference is absent, ambiguous, or does not support this action');
      if(action.verb==='press'&&action.key==='F3') {
        // Automatic node names contain native delimiters. Resolve the full
        // observed graph key, then admit only its exact terminal table port.
        const owners=(snapshot.nodes??[]).filter(node=>{
          const prefix=node.node_ref?.workflow_ref?.prefix,label=node.node_ref?.node_label;
          if(!node.bounding_box || !/^MF;TF(?:-\d+)?$/.test(prefix??'') || typeof label!=='string' || !label)return false;
          const base=prefix+';Graph;'+label+';';
          return elements[0].tid?.startsWith(base) && /^Output_Data-\d+$/.test(elements[0].tid.slice(base.length))
            && node.ports?.filter(port=>port.tid===elements[0].tid && port.ui_ref===ref).length===1;
        });
        if(snapshot.wizard?.status!=='absent'||elements[0].kind!=='port'||owners.length!==1)throw Error('F3 is restricted to an observed graph table output');
      }
      if(action.verb==='set_wizard_field' && action.text.length>elements[0].wizard_field.max_length_utf16)throw new Error('Wizard text exceeds the observed native input limit; select an observed option instead of typing its label');
      if (action.verb==='set_checked' && elements[0].check_state?.kind==='radio' && !action.checked) throw new Error('Select the desired radio option; a radio cannot be independently unchecked');
    }
  }
  return action;
}

// Only fixed node procedures can request a batch. The public action schema and
// its validator continue to accept individual gestures.
export function validateNodeUiAction(action, snapshot, preparedNodeContext) {
  if(action?.verb!=='set_wizard_fields')return validateUiAction(action,snapshot);
  const {wizard:w,prepared_node_context:node}=snapshot??{};
  if(!preparedNodeContext||node?.verified!==true||node.surface!=='wizard'||w?.status!=='observed'||!w.root_ref
    ||Object.keys(action).sort().join(',')!=='fields,verb'||!Array.isArray(action.fields)
    ||action.fields.length<2||action.fields.length>4)
    throw Error('Wizard field batch requires a prepared owner and two to four fields');
  const scope=w.stage==='text_import_format'?'import_format':'output_column';
  const names=action.fields.map(({ref,text,...extra})=>{
    if(Object.keys(extra).length)throw Error('Unexpected wizard field batch property');
    validateUiAction({verb:'set_wizard_field',ref,text},snapshot);
    const {wizard_field:f}=snapshot.ui.elements.find(e=>e.ref===ref);
    const fields=scope==='import_format'?w.settings?.fields:w.column_parameters?.fields;
    const field=fields?.[f.name];
    const bound=scope==='import_format'?f.root_ref===w.root_ref:
      f.root_ref===w.column_parameters?.root_ref&&f.wizard_root_ref===w.root_ref;
    if(f.scope!==scope||!bound||!f.owner_ref
      ||scope==='import_format'&&f.name==='null_marker'&&['null','NULL'].includes(text)
      ||field?.status!=='observed'||field.truncated===true||field.input_ref!==ref||field.owner_ref!==f.owner_ref)
      throw Error('Wizard field batch contains an unbound input');
    return f.name;
  });
  if(new Set(names).size!==names.length
    ||(scope==='import_format'
      ?w.owner_context?.status!=='observed'||names.some(name=>!['delimiter','text_qualifier','decimal_separator','null_marker'].includes(name))
        ||names.includes('delimiter')&&names[0]!=='delimiter'
      :!['output_mapping','input_mapping'].includes(w.stage)||names.join(',')!=='name,label'
        ||w.column_parameters?.status!=='observed'||!w.column_parameters.root_ref))
    throw Error('Wizard field batch contains incompatible fields or order');
  return action;
}

export function workspaceUiCapability(page, task, readNodeContext, captureProcessFocus, restoreProcessFocus, schemaEvent) {
  // Dispatch time consumes the bound node budget; it cannot restart in the browser.
  const started = Date.now(), deadline = Math.min(task.deadline??Infinity,task.deadline_at??Infinity,
    started + (task.output_settlement_read?.timeout_ms??task.settlement_timeout_ms??task.opening_timeout_ms??15000));
  const trace = [], handles = [];
  const wizardMessageObservations = new WeakSet();
  let schemaLaunch;
  let postActionRoot;
  let wizardReadback;
  const wizardReadbackErrors={
    select_wizard_option:'WIZARD_OPTION_NOT_CONFIRMED',set_wizard_field:'WIZARD_FIELD_NOT_CONFIRMED',
    set_wizard_fields:'WIZARD_CONTEXT_CHANGED',wizard_step:'WIZARD_STEP_NOT_CONFIRMED',
    apply_output_column:'OUTPUT_COLUMN_NOT_CONFIRMED',cancel_output_column:'OUTPUT_COLUMN_NOT_CONFIRMED',
    apply_reform_column:'OUTPUT_COLUMN_NOT_CONFIRMED',cancel_reform_column:'OUTPUT_COLUMN_NOT_CONFIRMED',
    apply_expression_parameters:'EXPRESSION_PARAMETERS_NOT_CONFIRMED',cancel_expression_parameters:'EXPRESSION_CANCEL_NOT_CONFIRMED',
  };
  let calculatorDialogFailure;
  let cancellationSurfaceReads=0;
  let finishSurfaceReads=0;
  let openingSurfaceReads=0;
  let navigationSurfaceReads=0;
  let processFocusTicket,processShowCompleted=false,processFocusAttempted=false;
  let graphLockReads=0;
  let phase = 'observing', effectPossible = false, mouseHeld = false, mouseButton = 'left';
  const record = (event, details = {}) => trace.push({ at_ms: Date.now() - started, event, ...details });
  // A failure without its own code is reported as UI_BROWSER_CALL_FAILED. The trace keeps only a known class of it plus the
  // Playwright method: raw exception text can carry page data, URLs or paths and never leaves this function.
  const uncodedFailure = error => {
    const text = String(error?.message ?? error).split('\n')[0].slice(0, 400);
    const method = /^([A-Za-z]+\.[A-Za-z]+): /.exec(text)?.[1];
    const kind = [/Element is not attached to the DOM/, /Timeout \d+ms exceeded/, /strict mode violation/, /Execution context was destroyed/,
      /Target (?:page, context or browser )?(?:has been )?closed/, /Protocol error/, /Cannot read properties of (?:null|undefined) \(reading '[\w$]{1,40}'\)/,
      /[\w$.]{1,40} is not (?:a function|defined|iterable)/].map(pattern => pattern.exec(text)?.[0]).find(Boolean);
    return ((method ? method + ': ' : '') + (kind ?? (/^[A-Za-z]{1,40}Error$/.test(error?.name) ? error.name + ' (unclassified)' : 'unclassified'))).slice(0, 200);
  };
  const result = (status, output = {}, error = null) => ({ status, action_key: task.mode === 'observe' ? 'workspace.observe' : 'ui.act',
    action_revision: '1', operation_id: task.operation_id ?? null, phase, effect_possible: effectPossible, output, error, trace });
  const fail = (code, message) => { const error = new Error(message); error.code = code; throw error; };
  const timeout = () => {
    const now=Date.now(), gestureDeadline=wizardReadback?.deadline??Infinity;
    const remaining=Math.min(deadline,gestureDeadline)-now;
    if(remaining>0)return remaining;
    if(gestureDeadline<deadline || wizardReadback?.waitingForDialog)
      fail(wizardReadbackErrors[task.action.verb],'The wizard gesture readback deadline elapsed; inspect before retry');
    fail('UI_DEADLINE_EXCEEDED','Observed UI action deadline exceeded');
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const ownedLoadingMask = fresh => {
    const before=task.snapshot,node=before?.prepared_node_context,after=fresh.prepared_node_context;
    if(!task.prepared_node_context||!node?.verified||!after?.verified||!fresh.authenticated
      ||fresh.origin!==before.origin||fresh.loginom_build!==before.loginom_build
      ||!same(fresh.workflow_ref,before.workflow_ref)||!same(fresh.package_identity,before.package_identity)
      ||fresh.active_tab_ref!==before.active_tab_ref||!before.dom_epoch?.document
      ||fresh.dom_epoch?.document!==before.dom_epoch.document||fresh.ui.dialogs.length
      ||!['document_id','workflow_id','node_id'].every(k=>typeof node[k]==='string'&&node[k]===after[k]))return false;
    if(after.surface==='wizard'&&fresh.wizard?.status==='observed') {
      // LGD opening owns its preview settlement and journal below.
      if(effectPossible&&['open_wizard','begin_wizard','confirm_wizard_deactivation'].includes(task.action?.verb)
        &&['lgd_import','lgd_export'].includes(fresh.wizard.stage))return false;
      if(before.wizard?.status==='observed'&&(fresh.wizard.root_ref!==before.wizard.root_ref
        ||!['input_port','output_port'].every(k=>same(node[k],after[k]))))return false;
      return fresh.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref
        &&(m.ref===fresh.wizard.root_ref&&m.target_tid===fresh.wizard.root_tid
          ||m.import_preview_owner_ref===fresh.wizard.root_ref
          ||m.wizard_loading_owner_ref===fresh.wizard.root_ref));
    }
    return effectPossible&&before.wizard?.status==='observed'&&after.surface==='graph'
      &&fresh.wizard?.status==='absent'&&fresh.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref
        &&m.target_tid===fresh.workflow_ref.prefix+';ModelForm'&&typeof m.graph_loading_owner_ref==='string');
  };
  const waitForMasks = async (observed, read, unchanged) => {
    if(!observed.ui.masks.length || !unchanged(observed))return observed;
    const maskStarted=Date.now();
    record('ui_mask_wait_started',{remaining_ms:timeout(),masks:observed.ui.masks.map(mask=>({ref:mask.ref,kind:mask.kind,target_tid:mask.target_tid,
      dialog_ref:mask.dialog_ref,...(mask.import_preview_owner_ref?{import_preview_owner_ref:mask.import_preview_owner_ref}:{}),
      ...(mask.input_mapping_owner_ref?{input_mapping_owner_ref:mask.input_mapping_owner_ref}:{})}))});
    while (observed.ui.masks.length && unchanged(observed)) {
      await page.waitForTimeout(Math.min(250,timeout()));
      timeout();observed=await read();timeout();
    }
    record('ui_mask_wait_finished',{elapsed_ms:Date.now()-maskStarted,mask_present:observed.ui.masks.length>0});
    return observed;
  };
  const boundNode = async () => {
    timeout();
    if (!task.prepared_node_context) return null;
    let binding=await readNodeContext(page,task.prepared_node_context);
    timeout();
    // Opening/finishing replaces the graph and wizard asynchronously. Observe
    // that one completed gesture; never reissue it. Foreign package/workflow
    // or GUID failures do not enter this wait.
    for(let sample=0;binding?.surface_pending===true && effectPossible
      && (['open_wizard','begin_wizard','confirm_wizard_deactivation','finish_wizard','execute_wizard','confirm_wizard_close','show_process_node','cancel_process','open_node_views','enter_table'].includes(task.action?.verb)
        ||task.action?.verb==='click'&&task.snapshot?.node_navigation_read===true) && (task.opening_timeout_ms || task.settlement_timeout_ms || sample<200);sample++) {
      record('node_surface_wait',{condition:'prepared_node_surface_ready',sample});
      await page.waitForTimeout(Math.min(50,timeout()));
      timeout();
      binding=await readNodeContext(page,task.prepared_node_context);
      timeout();
    }
    if(binding?.reason==='tab'&&processShowCompleted&&!processFocusAttempted&&processFocusTicket&&restoreProcessFocus){
      processFocusAttempted=true;timeout();mouseHeld=true;mouseButton='left';
      const restored=await restoreProcessFocus(page,processFocusTicket);
      mouseHeld=false;
      timeout();
      if(restored.restored){record('process_node_focus_restored',restored.proof);binding=await readNodeContext(page,task.prepared_node_context);timeout();}
    }
    if(binding?.verified!==true)fail('PREPARED_NODE_CONTEXT_CHANGED','The prepared package, workflow or node changed: '+(binding?.reason??'surface_unavailable'));
    return binding;
  };

  // A WeakMap records DOM incarnations, without adding attributes or mutating
  // Loginom. Re-rendering an identical-looking control invalidates its old ref.
  // The state is document-bound; navigation invalidates every previous reference.
  const readUi = async (rediscover = false, scanRetried = false, settleMasks = true) => {
    const nodeContext=await boundNode();
    const previousNode=task.snapshot?.prepared_node_context;
    const previousPort=previousNode?.input_port??previousNode?.output_port;
    const preparedPortReturn=effectPossible&&task.action?.verb==='finish_wizard'
      &&previousNode?.verified===true&&previousNode.surface==='wizard'&&nodeContext?.surface==='graph'
      &&['document_id','workflow_id','node_id'].every(k=>typeof previousNode[k]==='string'&&previousNode[k]===nodeContext[k])
      &&typeof previousPort?.port_guid==='string'&&previousPort.port_guid.length>0
      &&typeof previousPort?.opening_operation_id==='string'&&previousPort.opening_operation_id.length>0;
    if(wizardReadback)wizardReadback.reads++;
    const observed = await page.evaluate(({rootRef,discoverRoots,omitTableCells,classifyWizardDialog,downloadToastObservation,nodeErrorToastObservation,quietGraphObservation,storageName,columnPage,mappingPage,tableFormatPage,cacheReadPredicates,definitionPrefix,preparedWorkflowPath,preparedNodeId,preparedNativeNodeId,preparedGraphTid,preparedViewsTid,preparedPendingWizardNode,preparedNavigationNode,preparedOutputPort,preparedInputPort,preparedNodeWizard,preparedPortReturn,inventoryTypes}) => {
    try {
    // A graph-only observation of a 36-node graph renders ~4 700 elements and over 7 000 after
    // its chain executes, about 300 ms on the stand Mac and several times that on a weaker
    // device. Other reads keep 6 000 elements and 500 ms; work stays bounded for every read.
    const scanStarted = Date.now(), maxElements = omitTableCells===true ? 15000 : 6000, maxWork = 250000;
    let maxMs = omitTableCells===true ? 2000 : 500;
    let work = 0,scanStage='collect';
    const scanLimitError = (kind, message) => Object.assign(new Error(message), {
      code: 'UI_SCAN_LIMIT', limit_kind: kind, scan_stage: scanStage
    });
    const charge = () => {
      if (++work > maxWork || Date.now() - scanStarted > maxMs) {
        throw scanLimitError(work>maxWork?'work':'time','Workspace scan budget exceeded; no complete observation or action references were issued');
      }
    };
    const stateKey = Symbol.for('loginom-dock.workspace-ui.identity.v1');
    let state = globalThis[stateKey];
    if (!state || state.document !== document) {
      state = { document, ids: new WeakMap(), sequence: 0, epoch: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}` };
      Object.defineProperty(globalThis, stateKey, { value: state, configurable: true });
    }
    if (!state.observer) {
      if (typeof MutationObserver !== 'function') {
        const error = new Error('DOM mutation tracking is unavailable'); error.code = 'UI_EPOCH_UNAVAILABLE'; throw error;
      }
      state.revision = 0;
      // Diagnostic counters never waive the epoch guard. Retain no DOM nodes,
      // text, attribute values or arbitrary attribute/class names.
      state.mutations={cursor_style:0,other_style:0,attributes:0,child_list:0,text:0,other:0,unclassified:0,ignored_cursor_blink:0};
      state.captureMutations=records=>{
        state.revision+=records.length;
        for(const record of records.slice(0,128)) {
          let kind='other';
          if(record.type==='attributes') {
            const cursor=record.target?.classList?.contains('CodeMirror-cursors') || record.target?.classList?.contains('CodeMirror-cursor');
            kind=record.attributeName==='style'?(cursor?'cursor_style':'other_style'):'attributes';
          } else if(record.type==='childList')kind='child_list';
          else if(record.type==='characterData')kind='text';
          state.mutations[kind]++;
          // CodeMirror5 restartBlink toggles ONLY cursorDiv.style.visibility.
          // Restrict the exemption to that owned container and empty/hidden
          // inline style. Any geometry/style ABA has a nonmatching oldValue in
          // its batch and still changes the epoch. No style strings are retained.
          const target=record.target;
          if(record.type==='attributes' && record.attributeName==='style' && target?.isConnected
            && target.classList?.contains('CodeMirror-cursors')) {
            const editor=target.closest('[data-tid$=";WizrdMCF;CalcDataWizard;cmpExpression"],[data-tid$=";WizrdMCF;CalcVariablesWizard;cmpExpression"],[data-tid$=";WizrdMCF;PythonCodeWizard;cmpCodeCM"]');
            const wrapper=target.closest('.CodeMirror');
            const visibilityOnly=value=>value===null || typeof value==='string' && /^\s*(?:visibility\s*:\s*hidden\s*;?\s*)?$/.test(value);
            if(editor && wrapper && editor.contains(wrapper) && wrapper.CodeMirror?.getWrapperElement?.()===wrapper
              && visibilityOnly(record.oldValue) && visibilityOnly(target.getAttribute('style'))) {
              state.revision--;state.mutations.ignored_cursor_blink++;
            }
          }
        }
        state.mutations.unclassified+=Math.max(0,records.length-128);
      };
      state.observer = new MutationObserver(records => state.captureMutations(records));
      state.observer.observe(document.documentElement, {subtree:true,childList:true,attributes:true,attributeOldValue:true,characterData:true});
    }
    // Delivery of the observer callback may lag behind a new synchronous read.
    state.captureMutations(state.observer.takeRecords());
    if (!Number.isSafeInteger(state.revision)) {
      const error = new Error('DOM mutation revision overflow'); error.code = 'UI_EPOCH_UNAVAILABLE'; throw error;
    }
    const refOf = (element,retain=true) => {
      if (!state.ids.has(element)) state.ids.set(element, `ui-${state.epoch}-${++state.sequence}`);
      const ref=state.ids.get(element);
      state.refs ??= new Map();
      if (retain&&!state.refs.has(ref)) state.refs.set(ref,new WeakRef(element));
      while (state.refs.size>4096) state.refs.delete(state.refs.keys().next().value);
      return ref;
    };
    const requestedRoot = rootRef ? state.refs?.get(rootRef)?.deref() : null;
    if (rootRef && !requestedRoot?.isConnected) {
      const error=new Error('Observed root is detached or its reference expired');error.code='UI_ROOT_STALE';throw error;
    }
    const dom = [], seenElements = new Set();
    const include = element => {
      charge(); if (seenElements.has(element)) return;
      if (dom.length >= maxElements) throw scanLimitError('elements','Selected region or global guards exceed the scan budget');
      seenElements.add(element);dom.push(element);
    };
    const regionSelector='[data-tid$=";FileStorageForm;btnRefresh"],[data-tid$=";btnProduceType;mn"],[data-tid$=";ReplaceColumnsWizard;btnTypeChange;mn"],[data-tid$=";CalcDataWizard;btnCalcMode;mn"],[data-tid="mn"],[data-tid="mnUnionGrid"],[data-tid="mnContextData"],[data-tid="ConsoleForm"],[data-tid="MF;ConsoleForm"],[data-tid$=";FileStorageForm;pnlFileStorage;tbl"],[data-tid$=";PreviewForm;DataSetForm"],[data-tid$=";ViewsForm;BrowseView"],[data-tid$=";ViewsForm"],[data-tid="MF;cntMain;tlbMainToolbar"],[data-tid="MF;MainMenuForm"],[data-tid="MF;cntMain;cntWorkspace;Workspace;t.br"],[role="dialog"],.x-window,.bg-dialog,[role="grid"],table,[role="form"],[data-tid$=";WizrdMCF"],[data-tid$=";WizrdMCF;btnClose"],[data-tid$=";boundlist"],[data-tid*=";WizrdMCF;ReformColumnsWizard;pedDataSourceCachingMethod;ValueControl;boundlist-"],[data-tid$=";MapTreeForm;tree"],[data-tid$=";cmpDiagram"],[data-tid$=";pnlWorkarea"],[data-tid$="NavigationBar;NavigationPanel"]';
    // E2E utils/selectors.Format: whitespace -> underscore, comma removed.
    // This finds candidates, not filesystem identity or absence. CSS hex escapes
    // keep arbitrary filename characters data rather than selector syntax.
    const storageSuffix=storageName===null ? null : ';FileStorageForm;colName_'+storageName.replace(/\s/g,'_').replace(/,/g,'');
    const storageSelector=storageSuffix===null ? null : '[data-tid$="'+Array.from(storageSuffix,char=>'\\'+char.codePointAt(0).toString(16)+' ').join('')+'"]';
    // Indexed Table roots use the same E2E IdSuffix convention as the first
    // view. The candidate selector also finds descendants: admit only exact
    // numeric root identities, charging every candidate against the budget.
    const indexedViews=discoverRoots && storageSelector===null
      ? [...document.querySelectorAll('[data-tid*=";ViewsForm;BrowseView-"]')].filter(element=>{
        charge();return /^MF;TF(?:-\d+)?;ViewsForm;BrowseView-[1-9][0-9]*$/.test(element.getAttribute('data-tid')??'');
      }):[];
    const processMenuCandidates=discoverRoots?document.querySelectorAll('[data-tid="mnContextMenu"]'):[];charge();
    const processMenuRegions=processMenuCandidates.length===1
      && processMenuCandidates[0].querySelectorAll('[data-tid="mnContextMenu;mniShowNodeToProcess"]').length===1
      && processMenuCandidates[0].querySelectorAll('[data-tid="mnContextMenu;mniShowCompletedProcesses"]').length===1
      ? [processMenuCandidates[0]]:[];charge();
    // Every row of the process console is two tables. A step reads the console as one region, and its list only grows in a chat.
    const processRow=element=>!!definitionPrefix&&element.matches('table.x-grid-item')&&!!element.closest('[data-tid="ConsoleForm"],[data-tid="MF;ConsoleForm"]');
    const regionElements=discoverRoots ? [...new Set([...[...document.querySelectorAll(storageSelector ?? regionSelector)].filter(element=>!processRow(element)),...indexedViews,...(storageSelector===null?processMenuRegions:[])])] : [];
    charge();
    if (discoverRoots) for (const element of regionElements) include(element);
    const omittedRegions=new Set();
    const logisticCards=preparedNodeWizard&&definitionPrefix
      ? document.querySelectorAll('[data-tid='+JSON.stringify(definitionPrefix+';WizrdMCF;LogRegressionWizard')+']'):[];
    charge();
    const importGrid=definitionPrefix?definitionPrefix+';WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1':null;
    const importFieldBase=importGrid?importGrid+';normalHeaderCt;':null;
    const addressedImportField=element=>{
      const tid=element.getAttribute('data-tid')??'';
      if(!importFieldBase||!tid.startsWith(importFieldBase))return true;
      const match=/^(\d{1,4})(?:_[0-4])?$/.exec(tid.slice(importFieldBase.length));
      if(!match)return false;
      const index=Number(match[1]),offset=columnPage?.offset??0;
      return index>=offset&&index<offset+(columnPage?.limit??8);
    };
    // Rows and column headers of a preview are data, not controls: the schema and the messages are read from the client's own
    // stores. A formula preview draws every field the formulas use in all its rows, and a header of a node preview is 28
    // elements: formulas over 24 fields, or 210 columns, filled the budget of a step.
    const previewData=/^MF;TF(?:-\d+)?;(?:ModelForm;PreviewWindow;PreviewForm;DataSetForm;(?:grdDataTable|normalHeaderCt)|WizrdMCF;CalcPreviewForm;(?:grdPreview|grdVars|CodeConsole))$/;
    const definitionFilter=definitionPrefix||omitTableCells===true?{acceptNode:element=>{
      charge();const tid=element.getAttribute('data-tid')??'',base=definitionPrefix+';WizrdMCF;';
      // Reopened logistic wizards retain thousands of nodes in prior cards.
      // Keep the active page and fixed global guards within the same budget.
      if(logisticCards.length===1&&['TuneDataSourceInputPortWizard','NormTuneWizard','LearnPartitionWizard','LogRegressionWizard','LogRegressionWizard-1','DerivedDataSourceMappingEngineOutputPortWizard']
        .some(name=>tid===base+name)&&element.classList.contains('x-hidden-offsets')) {
        omittedRegions.add('inactive_logregression_cards');return 2;
      }
      if(new RegExp('^'+definitionPrefix+';ViewsForm;BrowseView(?:-[0-9]+)?$').test(tid)
        &&element.classList.contains('x-hidden-offsets')) {
        omittedRegions.add('inactive_table_views');return 2;
      }
      if(new RegExp('^'+definitionPrefix+';ViewsForm;BrowseView(?:-[0-9]+)?;grdData$').test(tid)) {
        omittedRegions.add('table_data_cells');return 2;
      }
      if(previewData.test(tid)) {
        omittedRegions.add('preview_data_cells');return 2;
      }
      if(tid===base+'CalcDataWizard;grdFields;tbl') {
        omittedRegions.add('calculator_field_rows');return 2; // Its native store gives the fields.
      }
      if(tid===base+'ImportTextFileParamsWizard;ColumnDefsTuning;grdData') {
        omittedRegions.add('import_data_preview');return 2; // FILTER_REJECT: subtree is not configuration.
      }
      if(tid===importGrid) {
        // Native definition metadata is inventoried separately below. Only the
        // addressed fields become action refs; 1000 columns render ~18000 nodes.
        omittedRegions.add('unaddressed_import_definition_cells');return 2;
      }
      if(['ImportExcelFilePreviewWizard','ImportExcelColumnDefsWizard','ImportTextFilePreviewWizard','ImportTextFileParamsWizard','ColumnsMappingEngineOutputPortWizard','DoneWizard']
        .some(name=>tid===base+name) && element.classList.contains('x-hidden-offsets')) {
        omittedRegions.add('inactive_import_cards');return 2;
      }
      return 1;
    }}:undefined;
    const walker=discoverRoots ? null : document.createTreeWalker(requestedRoot ?? document.documentElement,1,definitionFilter);
    if (requestedRoot) include(requestedRoot);
    let next, traversed=0;while (walker && (next=walker.nextNode())) {
      if (++traversed>maxElements) throw scanLimitError('traversal','DOM traversal exceeds the scan budget');
      include(next);
    }
    const detailElements=dom.length;
    // E2E bg/selectors.ts wizard lifecycle and P3 wizard selectors. These
    // fixed markers expose the current page without scanning its whole tree.
    const wizardMarkers={loop_node:';LoopNodeWizard;pnlNodesTree',loop_params:';LoopParamsWizard;pedLoopKind',supernode:';GenericModelComponentWizard;grdModelPorts',python_columns:';PythonColumnsWizard;BooleanPropEdit;ValueControl',python_code:';PythonCodeWizard;cmpCodeCM',variables_column_union:';DerivedVariablesMappingEngineOutputPortWizard;btnAutoSyncThroughColumns',col_union:';ColUnionDataWizard;pedRowsPaddingType',variables_to_table:';VariablesToDataWizard',lgd_import:';ImportNativePreviewWizard;edtFileName',lgd_export:';ExportNativeParamsWizard;edtFileName',coarse_classes:';CoarseClassesWizard-1',coarse_classes_model:';CoarseClassesWizard-2',coarse_classes_mapping_2:';DerivedDataSourceMappingEngineOutputPortWizard-2;btnAddMappingColumn',factor_analysis:';FactorAnalysisWizard;pedNFactors',table_tree:';DataToTreeWizard;trpDataTree',tree_json:';TreeToJSONWizard;pedRootExcluded',assn_rules:';AssnRulesWizard;pedMinSupport',assn_rules_auxiliary:';TuneDataSourceInputPortWizard-1;grdTargetColumns',binning:';MethodSettingsWizard-1;grdColumns',binning_ranges_mapping:';DerivedDataSourceMappingEngineOutputPortWizard-1;btnAddMappingColumn',auto_correlation:';AutoCorrelationWizard;pedLagCount',json_tree:';JSONToTreeWizard;pedSourceColumn',tree_table:';TreeToDataWizard;trpDataTree',tree_input_mapping:';TuneDataTreeInputPortWizard',tree_output_mapping:';DataTreeNodesMappingEngineOutputPortWizard',corr_analysis:';CorrAnalysisWizard;cbCorrTypeLinear',sampling:';SamplingComponentWizard;pedSamplingMethod',data_partition:';PartitionComponentWizard;pedSamplingMethod',excel_import_file:';ImportExcelFilePreviewWizard;edtFileName',excel_import_columns:';ImportExcelColumnDefsWizard;cbbAutoDetectColumnsMode',learn_partition:';LearnPartitionWizard;SizeGridForm;grdDataSet',lin_regression:[';LinRegressionWizard;pedRegressionMethod',';LogRegressionWizard;pedRegressionMethod'],lin_regression_details:[';LinRegressionWizard-1;pedEpsilon',';LogRegressionWizard-1;pedEpsilon'],normalization:';NormTuneWizard',clustering:';ClusterizationWizard;pedClusters',text_import_file:';ImportTextFilePreviewWizard;edtFileName',
      text_import_format:';ImportTextFileParamsWizard;edtValueNull',
      excel_export:';ExportExcelFilePreviewWizard;edtFileName',
      text_export_params:';ExportTextFileParamsWizard;edtFileName',
      text_export_format:';ExportTextFilePreviewWizard;edtCodePage',
      input_mapping:[';TuneDataSourceInputPortWizard;grdTargetColumns',';TuneDataSourceInputPortWizard;btnAddMappingColumn',';TuneDataSourceMappingWizard;btnAddMappingColumn'],
      output_mapping:[...[1,2,3,4].map(port=>';DerivedDataSourceMappingEngineOutputPortWizard-'+port+';btnAddMappingColumn'),';DataSetOutputSocketWizard;grdTargetColumns;tbl',';ColumnsMappingEngineOutputPortWizard;btnAddMappingColumn',';DerivedDataSourceOutputSocketWizard;btnAddMappingColumn',';DerivedDataSourceMappingEngineOutputPortWizard;btnAddMappingColumn'],
      smoothing:';SmoothingWizard;grdColumnsSettings;tbl',sliding_window:';SlidingWindowWizard;grdColumns;tbl',elim_outlier:';ElimOutlierWizard;grdColumnsSettings;tbl',missing_values:';DataRecoveryWizard;grdColumnsSettings;tbl',collapse:';ColumnFlippingWizard;grdUsedFields;tbl',date_time:';DateReformWizard;grdDataFormat;tbl',replacement:';ReplaceColumnsWizard;grdDataList;tbl',variables_replace:';ReplaceVariablesWizard;grdDataList;tbl',condition_ports:';ConditionSocketsWizard;grdSockets;tbl',condition_branches:';ConditionParamsWizard;grdBranches;tbl',variables_calculator:';CalcVariablesWizard;btnAddExpr',calculator:';CalcDataWizard;btnAddExpr',grouping:';GroupDataWizard;grdUsedFields;tbl',datatovar:';DataToVariablesWizard;grdUsedFields;tbl',crosstable:';CrossTabWizard;grdUsedFields;tbl',sorting:';SortingWizard;SortingColumnCollection;grdSorting;tbl',
      enrich:';EnrichDataWizard;grdEnrichData;grd-1;tbl',ungroup:';UngroupDataWizard;grdUngroupColumns;tbl',ungroup_seasonal:';UngroupDataWizard-1;pedSeasonalityPeriod',union:';UnionDataWizard;grdUnionData;grd-1;tbl',join:';JoinDataWizard;grdSourceColumns;tbl',row_filter:';FilterDataWizard;FilterDataPanel;tbl',field_parameters:';ReformColumnsWizard;grdTargetColumns;tbl',done:';DoneWizard;edtDisplayName'};
    const wizardButtons=['btnPrev','btnNext','btnDone','btnExecute','btnClose','btnError'];
    // Breadcrumb labels are fixed global context even for a narrow file row;
    // including buttons without their labels loses the observed directory.
    const wizardSelectors=['[data-tid*=";WizrdMCF;PythonColumnsWizard;BooleanPropEdit;"]','[data-tid$=";WizrdMCF;PythonCodeWizard;cmpCodeCM"]','[data-tid*=";WizrdMCF;ColUnionDataWizard;"]','[data-tid*=";WizrdMCF;VariablesToDataWizard;"]','[data-tid*=";WizrdMCF;CoarseClassesWizard-1;"]','[data-tid*=";WizrdMCF;CoarseClassesWizard-2;"]','[data-tid="EditDataTreeNodeDefForm"] input','[data-tid*=";WizrdMCF;DataToTreeWizard;"]','[data-tid*=";WizrdMCF;TreeToJSONWizard;"]','[data-tid^="EditDataTreeNodeDefForm"]','[data-tid*=";WizrdMCF;AssnRulesWizard;"]','[data-tid*=";WizrdMCF;UngroupDataWizard;"]','[data-tid*=";WizrdMCF;UngroupDataWizard-1;"]','[data-tid*=";WizrdMCF;SmoothingWizard;"]','[data-tid*=";WizrdMCF;MethodSettingsWizard-1;"]','[data-tid^="MethodSettingFrame;"]','[data-tid*=";WizrdMCF;AutoCorrelationWizard;"]','[data-tid*=";WizrdMCF;JSONToTreeWizard;"]','[data-tid*=";WizrdMCF;TreeToDataWizard;"]','[data-tid*=";WizrdMCF;SlidingWindowWizard;"]','[data-tid$=";WizrdMCF;ColumnsEditForm"]','[data-tid$=";WizrdMCF;ColumnsEditForm;cbxNormType"]','[data-tid$=";WizrdMCF;ColumnsEditForm;cbxNormType"] input','[data-tid$=";WizrdMCF;ColumnsEditForm;cbxNormType;trg_picker"]','[data-tid$=";WizrdMCF;ColumnsEditForm;btnApply"]','[data-tid$=";WizrdMCF;ColumnsEditForm;btnCancel"]',...(definitionPrefix?['[data-tid='+JSON.stringify(definitionPrefix+';ModelForm;btnToggleActivateCurrent')+']','[data-tid='+JSON.stringify(definitionPrefix+';up')+']','[data-tid='+JSON.stringify(definitionPrefix+';back')+']']:[]),'[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;edtFileName"] .x-form-error-msg', '[data-tid$=";ModelForm;cmpDiagram"]','[data-tid$=";NavigationBar;NavigationPanel"]','[data-tid*=";cnrNaviMode;b.s_"]','[data-tid*=";cnrNaviMode;b.s"] .x-btn-inner-default-toolbar-small','[data-tid$=";WizrdMCF"]','[data-tid$=";WizrdMCF;cardWizardPanel;p.h;p.t"]',
      ...Object.values(wizardMarkers).flat().map(suffix=>'[data-tid$=";WizrdMCF'+suffix+'"]'),
      '[data-tid$=";WizrdMCF;ReplaceColumnsWizard;btnTypeChange"]','[data-tid$=";WizrdMCF;ReplaceColumnsWizard;grdDataList"]',
      // Its grid identifies the stage; this separate guard identifies the
      // definition fields when the observed root is the native editor portal.
      '[data-tid$=";WizrdMCF;DataSetOutputSocketWizard;btnAddMappingColumn"]',
      ...['pedDataSourceCachingMethod;ValueControl','pedDataSourceCachingMethod;SwitchButton'].flatMap(name=>{
        const owner='[data-tid$=";WizrdMCF;ReformColumnsWizard;'+name+'"]';return [owner,owner+' input'];}),
      '[data-tid*=";WizrdMCF;ReformColumnsWizard;pedDataSourceCachingMethod;ValueControl;boundlist"]',
      ...Object.entries({ExportNativeParamsWizard:['edtFileName','cbbCompression','cbbWriteChecksum','edtStringCacheMaxSize'],ExportExcelFilePreviewWizard:['edtFileName','edtSheetName','cbbFileType','cbbHeadersRow','cbbFloatFormat','pedDecimalCount','chkDivideThousands'],ExportTextFileParamsWizard:['edtFileName','edtTextQualifier','edtDecimalSeparator','edtDateSeparator','edtTimeSeparator','edtValueTrue','edtValueFalse','edtValueNull','edtDateFormat','edtTimeFormat'],ExportTextFilePreviewWizard:['edtDelimiterChar','edtCodePage','edtWriteBOM','edtLineEnding','edtCaptionType']}).flatMap(([card,fields])=>fields.flatMap(name=>{
        const owner='[data-tid$=";WizrdMCF;'+card+';'+name+';ValueControl"]';
        return [owner,owner+' input','[data-tid$=";WizrdMCF;'+card+';'+name+';SwitchButton"]'];
      })),
      '[data-tid$=";WizrdMCF;FilterDataWizard;FilterDataPanel"]','[data-tid*=";WizrdMCF;FilterDataWizard;FilterDataPanel;tbl;celleditor"]','[data-tid*=";WizrdMCF;CalcDataWizard;colExpressionName_"]','[data-tid*=";WizrdMCF;CalcDataWizard;colExpressionDisplayName_"]','[data-tid$=";WizrdMCF;CalcDataWizard;cmpExpression"]','[data-tid$=";WizrdMCF;CalcDataWizard;btnCalcMode"]','[data-tid$=";WizrdMCF;CalcDataWizard;btnReplaceField"]','span.bg-TBGCalcMode-cmExpression,span.bg-TBGCalcMode-cmJavaScript',
      ...Object.entries({LinRegressionWizard:['pedAutoMethod','pedRegressionMethod','pedDenormalize','pedUseDetailedSettings','pedShowRefCoeffs'],'LinRegressionWizard-1':['pedEpsilon','pedIntercept','pedRegSelQuality','pedAddSignificance','pedRemoveSignificance','pedLassoSetupMethod','pedLambdaLasso'],LogRegressionWizard:['pedAutoMethod','pedRegressionMethod','pedDenormalize','pedUseDetailedSettings','pedShowRefCoeffs','pedEventType','pedEventId'], 'LogRegressionWizard-1':['pedEpsilon','pedThreshold','pedIntercept','pedRegSelQuality','pedAddSignificance','pedRemoveSignificance','pedRidgeSetupMethod','pedLambdaRidge','pedLassoSetupMethod','pedLambdaLasso']}).flatMap(([card,names])=>names.flatMap(name=>{
        const owner='[data-tid$=";WizrdMCF;'+card+';'+name+';ValueControl"]';
        return [owner,owner+' input',owner+' [data-tid]', '[data-tid$=";WizrdMCF;'+card+';'+name+';SwitchButton"]'];
      })),
      ...[';trg_picker',';boundlist',';boundlist;Первое_в_списке'].map(suffix=>'[data-tid$=";WizrdMCF;NormTuneWizard;NormSettingsForm;DiscreteNormParamsForm;cbxReferenceType'+suffix+'"]'),
      ...['edtDelimiterChar','edtTextQualifier','edtValueNull','edtDecimalSeparator','edtDateFormat','edtDateSeparator','cbbAutoDetectColumnsMode'].flatMap(name=>{const owner='[data-tid$=";WizrdMCF;ImportTextFileParamsWizard;'+name+';ValueControl"]';return [owner,owner+' input',owner+' textarea'];}),
      '[data-tid$=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;seReadRowCount"]','[data-tid$=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;seReadRowCount"] input',
      ...['edtMultipleDelimiters;ValueControl','edtMultipleDelimiters;ValueControl;InputEl','edtMultipleDelimiters;ValueControl;DisplayEl'].map(name=>'[data-tid$=";WizrdMCF;ImportTextFileParamsWizard;'+name+'"]'),
      ...['SwitchButton','VariableControl','VariableControl;trg_picker','VariableControl;boundlist'].flatMap(name=>{const owner='[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;edtFileName;'+name+'"]';return [owner,owner+' input',owner+' [data-recordid]'];}),
      ...['GroupDataWizard;pedSortResult','SortingWizard;SortingColumnCollection;chkLocaleAware'].flatMap(base=>['SwitchButton','VariableControl','VariableControl;trg_picker','VariableControl;boundlist'].flatMap(part=>{const owner='[data-tid$=";WizrdMCF;'+base+';'+part+'"]';return [owner,owner+' input',owner+' [data-recordid]'];})),
      ...['edtConnection','edtFileName;ValueControl','edtCodePage;ValueControl','edtRowsToSkip;ValueControl','cbbFileInfoColumnsType;ValueControl','cbbMaxThreadCount;ValueControl'].flatMap(name=>{
        const owner='[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;'+name+'"]';return [owner,owner+' input',owner+' textarea'];}),
      '[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;cntConnection"]',
      '[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;edtFirstLineAsTitle;ValueControl"]',
      '[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;edtFirstLineAsTitle;ValueControl;DisplayEl"]',
      ...['',';DisplayEl'].map(suffix=>'[data-tid$=";WizrdMCF;ImportTextFilePreviewWizard;chkParallelProcessing;ValueControl'+suffix+'"]'),
      ...['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','TuneDataSourceMappingWizard','TuneDataSourceInputPortWizard'].flatMap(form=>
        ['grdTargetColumns;tbl','TargetFilter','rbTable','rbLinks','btnAutoSyncThroughColumns'].flatMap(name=>{
          const owner='[data-tid$=";WizrdMCF;'+form+';'+name+'"]';return [owner,owner+' input'];})),
      '[data-tid*=";WizrdMCF;ColumnsMappingEngineOutputPortWizard;grdTargetColumns;tbl;celleditor"]',
      ...['edtDisplayName','cbxNodeTitleMode'].flatMap(name=>{const owner='[data-tid$=";WizrdMCF;DoneWizard;'+name+'"]';return [owner,owner+' input'];}),
      ...['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','TuneDataSourceMappingWizard','TuneDataSourceInputPortWizard','ReformColumnsWizard'].flatMap(form=>
        ['colName_','colDisplayName_','colDataKind_','colDefaultUsageType_','colUsageType_','colSourceDisplayName_','colCachingMethod_','colExcluded_'].map(key=>'[data-tid*=";WizrdMCF;'+form+';'+key+'"]')),
      '[data-tid$=";WizrdMCF;EditReformColumnDefForm"]','[data-tid="EditReformColumnDefForm"]',
      ...['edtName','edtDisplayName','cbxDataType','cbxDataKind','cbxUsageType','cntMain;cbxCachingMethod','cntMain;chbExcluded','cntMain;chbExcluded;DisplayEl'].flatMap(name=>{const owner='[data-tid="EditReformColumnDefForm;'+name+'"]';return [owner,owner+' input'];}),
      '[data-tid*=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;normalHeaderCt;"]',
      ...(definitionPrefix?['[data-tid='+JSON.stringify(definitionPrefix+';WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdData;grd-1;tbl')+']']:[]),
      ...(definitionPrefix?['[data-tid^='+JSON.stringify(definitionPrefix+';ViewsForm;BrowseView')+'][data-tid$=";grdData;grd-1;tbl"]']:[]),
      ...['',';normalHeaderCt',';tbl'].map(suffix=>'[data-tid$=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1'+suffix+'"]'),
      '[data-tid*=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;celleditor"][data-tid$=";cbx"]',
      '[data-tid*=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;celleditor"][data-tid$=";txt"]',
      // The definition grid is omitted above; its active text input has no data-tid.
      '[data-tid*=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;celleditor"][data-tid$=";txt"] input',
      '[data-tid*=";WizrdMCF;ImportTextFileParamsWizard;ColumnDefsTuning;grdSettings;grd-1;tbl;celleditor"][data-tid$=";cbx;trg_picker"]',
      ...['edtName','edtDisplayName','cbxDataType','cbxDataKind','cbxUsageType','cntMain;cbxCachingMethod'].flatMap(name=>{const owner='[data-tid$=";WizrdMCF;EditReformColumnDefForm;'+name+'"]';return [owner,owner+' input'];}),
      '[data-tid$=";WizrdMCF;EditReformColumnDefForm;cntMain;chbExcluded"]','[data-tid$=";WizrdMCF;EditReformColumnDefForm;cntMain;chbExcluded;DisplayEl"]',
      '[data-tid$=";WizrdMCF;EditColumnDefForm"]','[data-tid="EditColumnDefForm"]','[data-tid="EditTuneColumnDefForm"]',
      ...['edtName','edtDisplayName','cbxDataType','cbxDataKind','cbxUsageType','btnApply','btnCancel'].flatMap(name=>{const owner='[data-tid="EditTuneColumnDefForm;'+name+'"]';return [owner,owner+' input'];}),
      ...['edtName','edtDisplayName','cbxDataType','cbxDataKind','cbxUsageType','btnApply','btnCancel'].flatMap(name=>{const owner='[data-tid="EditColumnDefForm;'+name+'"]';return [owner,owner+' input'];}),
      ...['edtName','edtDisplayName','cbxDataType','cbxDataKind','cbxUsageType'].flatMap(name=>{const owner='[data-tid$=";WizrdMCF;EditColumnDefForm;'+name+'"]';return [owner,owner+' input'];}),
      '[data-tid$=";WizrdMCF;ExprDataEditForm"]',
      ...['edtName','edtDisplayName','cbxDataType'].flatMap(name=>{const owner='[data-tid$=";WizrdMCF;ExprDataEditForm;'+name+'"]';return [owner,owner+' input'];}),
      ...['chbIntermediate','chbCached'].flatMap(name=>['',';InputEl',';DisplayEl'].map(part=>'[data-tid$=";WizrdMCF;ExprDataEditForm;'+name+part+'"]')),
      '[data-tid$=";WizrdMCF;CalcVariablesWizard"]','[data-tid$=";WizrdMCF;CalcVariablesWizard;btnAddExpr"]','[data-tid$=";WizrdMCF;CalcDataWizard"]','[data-tid$=";WizrdMCF;CalcPreviewForm"]','[data-tid$=";WizrdMCF;CalcPreviewForm;p.h;close"]',
      ...wizardButtons.map(name=>'[data-tid$=";WizrdMCF;'+name+'"]')].join(',');
    if (requestedRoot || discoverRoots) {
      // Native fixed queries discover global blockers/context without walking
      // every unrelated subtree in JavaScript. Their synchronous browser cost
      // cannot be preempted; charge immediately after each native operation.
      const guardSelector=wizardSelectors+',[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"],.x-tab-active[data-tid],[role="dialog"],.x-window,.bg-dialog,.bg-mask-message,.x-mask-msg,[role="alert"],[role="status"],.bg-message,.x-message-box,.x-form-invalid-under,[data-tid$="FileStorageForm;pnlFileStorage;tbl"]';
      // Checking all ~570 parts against every document element took 114 of
      // 306 ms per Files read (LAB-1188 profile). Broaden the wizard tid,
      // but retain the descendant's selector so preview cells aren't candidates.
      const guardParts=guardSelector.split(','),wizardTid='[data-tid*="WizrdMCF"]';
      const guardCandidate=part=>{
        const leading=/^\[data-tid[\^$*]?="[^"\\]*WizrdMCF[^"\\]*"\]/.exec(part);
        if(!leading)return part;
        const tail=part.slice(leading[0].length);
        if(/^(?:\[data-tid[\^$*]?="[^"\\]*"\])*$/.test(tail))return wizardTid;
        return /^ [a-z.#][\w.#-]*$/i.test(tail)?wizardTid+tail:part;
      };
      const tidPatterns=[],descendantOwners=[],nativeGuards=[],candidateSelectors=new Set();
      for(const part of guardParts){
        const literal=preparedNodeWizard&&/^\[data-tid([\^$*]?)="([^"\\\r\n\f\0]+)"\]( \[data-tid\])?$/.exec(part);
        const descendants=literal?.[3];
        candidateSelectors.add(descendants?'[data-tid]':guardCandidate(part));
        if(!literal){nativeGuards.push(part);continue;}
        const [,operator,value]=literal,escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        (descendants?descendantOwners:tidPatterns).push((operator===''||operator==='^'?'^':'')+escaped
          +(operator===''||operator==='$'?'(?![\\s\\S])':''));
      }
      const tidGuard=tidPatterns.length?new RegExp(tidPatterns.join('|')):null,nativeGuard=nativeGuards.join(',');
      const ownerGuard=descendantOwners.length?new RegExp(descendantOwners.join('|')):null;
      const splitGuards=guardParts.every(part=>(part.match(/"/g)?.length??0)%2===0);
      const nativeMatches=splitGuards&&(tidGuard||ownerGuard)?new Set(document.querySelectorAll(nativeGuard)):null;
      charge();
      const guards=splitGuards
        ? [...document.querySelectorAll([...candidateSelectors].join(','))]
          .filter(element=>{
            const tid=element.getAttribute('data-tid')??'';
            // querySelectorAll is in document order. Collect typed descendants
            // from their matching owner before visiting those descendants.
            // A global "owner [data-tid]" union repeatedly walks the large,
            // still-mounted import preview to find these unrelated controls.
            if(ownerGuard?.test(tid)){
              charge();for(const child of element.querySelectorAll('[data-tid]')){charge();nativeMatches.add(child);}
            }
            return addressedImportField(element)
              &&(nativeMatches?nativeMatches.has(element)||tidGuard?.test(tid):element.matches(nativeGuard));
          })
        : [...document.querySelectorAll(guardSelector)].filter(addressedImportField);
      charge();for (const element of guards)include(element);
      // Ext renders Table modals in a portal outside the owning BrowseView.
      // Include exact view roots as global identity guards, never their trees.
      const tableOwners=document.querySelectorAll('[data-tid$=";ViewsForm;BrowseView"],[data-tid$=";ViewsForm"],[data-tid*=";ViewsForm;BrowseView-"]');
      charge();for (const element of tableOwners) {
        charge();if(/^MF;TF(?:-\d+)?;ViewsForm;BrowseView(?:-[1-9][0-9]*)?$/.test(element.getAttribute('data-tid')??''))include(element);
      }
    }
    if(!requestedRoot && !discoverRoots && omittedRegions.has('preview_data_cells')) {
      // A bound whole-page read also needs blockers inside omitted row trees.
      const blockers=document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.bg-mask-message,.x-mask-msg,[role="alert"],[role="status"],.bg-message,.x-message-box,.x-form-invalid-under');
      charge();for(const element of blockers)include(element);
    }
    // The exact process context menu is a portal. Read its owning console
    // through the same bounded DOM scanner, never another workflow subtree.
    if(requestedRoot?.getAttribute('data-tid')==='mnContextMenu'
      && requestedRoot.querySelectorAll('[data-tid="mnContextMenu;mniShowNodeToProcess"]').length===1
      && requestedRoot.querySelectorAll('[data-tid="mnContextMenu;mniShowCompletedProcesses"]').length===1) {
      const panels=document.querySelectorAll('[data-tid="ConsoleForm"],[data-tid="MF;ConsoleForm"]');charge();
      if(panels.length===1) {include(panels[0]);const descendants=panels[0].querySelectorAll('*');charge();
        for(const element of descendants)include(element);}
    }
    scanStage='metadata';
    const select = selector => dom.filter(element => { charge(); return element.matches(selector); });
    const all = select('[data-tid]'), tids = new Map();
    for (const element of all) { const tid = element.getAttribute('data-tid'); const list = tids.get(tid) ?? []; list.push(element); tids.set(tid, list); }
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
    const getTid = element => element?.getAttribute?.('data-tid') ?? null;
    const boxOf = element => { const b = element.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; };
    // Independent DOM/SVG reads contain float32 noise at fractional DPI. All
    // bounds here are CSS pixels; integer scroll extents and identities remain exact.
    const geometryEpsilon=1/64;
    const geometry={device_pixel_ratio:globalThis.devicePixelRatio??null,
      viewport:{width:globalThis.innerWidth,height:globalThis.innerHeight},
      screen:globalThis.screen?{width:screen.width,height:screen.height,x:globalThis.screenX,y:globalThis.screenY}:null,
      visual_viewport:globalThis.visualViewport?{width:visualViewport.width,height:visualViewport.height,
        scale:visualViewport.scale,offset_left:visualViewport.offsetLeft,offset_top:visualViewport.offsetTop}:null};
    const geometryCheck=(actual,expected,condition,element,tolerance=geometryEpsilon,equality=true)=>{
      const delta=actual-expected;
      const valid=Number.isFinite(actual)&&Number.isFinite(expected)
        && (equality?actual>=expected-tolerance&&actual<=expected+tolerance:actual<=expected+tolerance);
      // Only the first failed geometric predicate, never DOM text or an unbounded list.
      if(!valid&&!geometry.failure)geometry.failure={condition,
        actual:Number.isFinite(actual)?actual:null,expected:Number.isFinite(expected)?expected:null,
        delta:Number.isFinite(delta)?delta:null,tolerance,...(element?{ref:refOf(element)}:{})};
      return valid;
    };
    const geometryInside=(b,p,element,rightTolerance=geometryEpsilon)=>[b.x,b.y,b.width,b.height,p.x,p.y,p.width,p.height].every(Number.isFinite)
      && geometryCheck(p.x,b.x,'left_containment',element,geometryEpsilon,false)
      && geometryCheck(p.y,b.y,'top_containment',element,geometryEpsilon,false)
      && geometryCheck(b.x+b.width,p.x+p.width,'right_containment',element,rightTolerance,false)
      && geometryCheck(b.y+b.height,p.y+p.height,'bottom_containment',element,geometryEpsilon,false);

    // File search scans the same virtual table before and after a scroll.
    // Its rows share ancestors too; reuse only this synchronous read's checks.
    cacheReadPredicates ||= /^MF;TF(?:-\d+)?;FileStorageForm;pnlFileStorage;tbl$/.test(getTid(requestedRoot)??'');
    // One evaluate is synchronous: no gesture or event-loop yield occurs in
    // this scan. Reusing native visibility/sensitivity checks within this read
    // avoids repeatedly walking the same ancestors for every definition cell.
    // Nothing is retained across observations or the pre-gesture epoch check.
    const memoRead=fn=>{
      const values=new WeakMap();
      return element=>{
        if(!cacheReadPredicates || !element || typeof element!=='object')return fn(element);
        charge();
        if(!values.has(element))values.set(element,fn(element));
        return values.get(element);
      };
    };
    const ancestorCheck=(accept,stop=null)=>{
      const cache=new WeakMap();
      return element=>{
        const path=[];let result=true;
        for(let parent=element;parent&&parent!==stop;parent=parent.parentElement) {
          charge();
          if(cacheReadPredicates&&cache.has(parent)){result=cache.get(parent);break;}
          path.push(parent);
          if(!accept(parent)){result=false;break;}
        }
        if(cacheReadPredicates)for(const parent of path)cache.set(parent,result);
        return result;
      };
    };
    // Native 1000-column definitions share almost all ancestors. Cache each
    // ancestor's checks only within this synchronous observation, without
    // weakening visibility/redaction or retaining values across UI changes.
    // Same rule as workspace preparation; retain native and DOM incarnations.
    // An unknown/active picker remains a blocker even above the viewport.
    const inactivePicker=e=>{
      if(getTid(e)!=='OpenDialogForm')return false;
      const prep=globalThis.__loginomDockPreparationV1,component=globalThis.Ext?.getCmp?.(e.id??e.getAttribute('id'));
      return prep?.document===document && prep.receipts instanceof Map
        && component?.$className==='bg.filedialog.view.OpenDialogForm' && component.el?.dom===e
        && [...prep.receipts.values()].some(r=>r.openDialogElement===e&&r.openDialog===component)
        && component.hidden===true;
    };
    const visibleAncestors=ancestorCheck(parent=>{
      const style=getComputedStyle(parent);
      return style.display!=='none'&&style.visibility!=='hidden'&&style.visibility!=='collapse'
        &&style.opacity!=='0'&&!parent.hasAttribute('hidden')&&!inactivePicker(parent);
    });
    const visible = memoRead(element => {
      if (!element?.isConnected) return false;
      const box = boxOf(element);
      const graphTid = /^(MF;TF(?:-\d+)?;Graph;)(.+)$/.exec(getTid(element) ?? '');
      const graphLink = !!graphTid && (/^[^;|]+\|[^;|]+\|[^;|]+\|[^;|]+$/.test(graphTid[2])
        || graphTid[2].split('|').length > 4 && !!linkEnds(graphTid[2], (label, port) => tids.has(graphTid[1] + label + ';' + port)));
      if (!(box.width > 0 && box.height > 0) && !(graphLink && box.width >= 0 && box.height >= 0 && (box.width > 0 || box.height > 0))) return false;
      return visibleAncestors(element);
    });
    // A port menu is a floating root outside the prepared graph's detail scan.
    if(quietGraphObservation&&[...document.querySelectorAll('[data-tid="mn"],.x-menu')].some(visible))
      return {ui_read_failure:{code:'UI_PORT_MENU_VISIBLE'}};
    const sensitivePattern = /password|passwd|\bpwd\b|secret|token|credential|authorization|api[_ -]?key|private[_ -]?key|one[_ -]?time|\botp\b|парол|секрет|токен/i;
    // The prepared node's own settings wizard, without an opened port: its
    // native-bound wizard and exact current breadcrumb «…>Node>Настройка».
    const preparedSettingsCrumb=(()=>{
      if(!preparedNodeWizard||!preparedNodeId||!definitionPrefix||!preparedWorkflowPath?.length||preparedInputPort||preparedOutputPort)return null;
      const panels=tids.get(definitionPrefix+';NavigationBar;NavigationPanel')??[];
      if(panels.length!==1||!visible(panels[0]))return null;
      const prefix=definitionPrefix+';cnrNaviMode;b.s_',crumbs=all.filter(e=>{charge();return panels[0].contains(e)&&(getTid(e)??'').startsWith(prefix);});
      const count=preparedWorkflowPath.length,node=crumbs[count],settings=crumbs[count+1];
      if(crumbs.length!==count+2||!preparedWorkflowPath.every((c,i)=>getTid(crumbs[i])===c.tid&&crumbs[i].textContent.trim()===c.label)
        ||!getTid(node)?.startsWith(preparedWorkflowPath.at(-1).tid+'>')||getTid(node).slice(preparedWorkflowPath.at(-1).tid.length+1).includes('>')
        ||settings.textContent.trim()!=='Настройка'||getTid(settings)!==getTid(node)+'>Настройка')return null;
      return node;
    })();
    // Inline definition pages have no separate port opening. The prepared
    // settings breadcrumb supplies the node type, read-only.
    const inlineDefinitionIcon=(()=>{
      if(!preparedSettingsCrumb)return null;
      const icons=[...preparedSettingsCrumb.querySelectorAll('[class*="bg-vendor-icon-"]')];charge();
      if(icons.length!==1)return null;
      return ['importtextfile','joindata','exporttextfile'].map(n=>'bg-vendor-icon-'+n).find(n=>icons[0].classList.contains(n))??null;
    })();
    // Owner decision 22.12: a name never marks a credential. The caption inside a graph data-tid belongs to the one
    // native node of this canvas that draws that body; exempt only it, so every other attribute is still checked.
    let graphCanvas,captionTids;
    const nativeCaptionTids=()=>{
      if(captionTids)return captionTids;
      const app=globalThis.bg?.app,model=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
      const diagram=app?.ModelForm&&model instanceof app.ModelForm?model.FDiagram:null,graph=diagram?.FmxGraph,nodes=diagram?.FNodes?.FCollection;
      graphCanvas=graph?.container;captionTids=[];
      if(!graphCanvas||!Array.isArray(nodes)||nodes.length>200)return captionTids;
      const guids=new Map();for(const node of nodes){charge();guids.set(node.FGuid,(guids.get(node.FGuid)??0)+1);}
      for(const node of nodes) {
        charge();const body=graph.view?.getState?.(node.FCell)?.shape?.node,tid=getTid(body);
        if(typeof node.FGuid==='string'&&node.FGuid&&guids.get(node.FGuid)===1&&/^MF;TF(?:-\d+)?;Graph;./.test(tid??'')&&graphCanvas.contains(body)
          &&(tids.get(tid)??[]).filter(e=>graphCanvas.contains(e)).length===1)captionTids.push(tid);
      }
      // A caption can itself contain ';': the longest one owns the element.
      return captionTids.sort((a,b)=>b.length-a.length);
    };
    // A breadcrumb data-tid is the captions of the package, its submodels, the opened node and its port. It is navigation,
    // not a field, once every step is bound: the ancestors to the prepared path, the node to its GUID (a port wizard also
    // to its opening receipt), the rest to its own rendered caption. The first unbound step stays checked with all below it.
    let breadcrumbs;
    const boundBreadcrumb=element=>{
      if(breadcrumbs)return breadcrumbs.has(element);
      breadcrumbs=new Set();
      const panels=tids.get(definitionPrefix+';NavigationBar;NavigationPanel')??[],stem=definitionPrefix+';cnrNaviMode;b.s_';
      const path=preparedWorkflowPath??[],port=preparedInputPort??preparedOutputPort,nodeClass=globalThis.bg?.app?.ModelNodeTreeNode;
      if(!path.length||!preparedNodeId||preparedNativeNodeId!==preparedNodeId||panels.length!==1)return false;
      const crumbs=all.filter(e=>{charge();return panels[0].contains(e)&&getTid(e)?.startsWith(stem);});
      for(const [i,crumb] of crumbs.entries()) {
        const tid=getTid(crumb),label=crumb.textContent.trim(),component=globalThis.Ext?.getCmp?.(crumb.id),native=component?._node?.data?.node;
        if(tids.get(tid).length!==1||!crumb.matches('a,button')||crumb.isContentEditable||crumb.closest('[contenteditable="true"],a[href]'))break;
        if(i<path.length?path[i].tid!==tid||path[i].label!==label
          :!tid.startsWith(getTid(crumbs[i-1])+'>'+label.replace(/\s/g,'_').replace(/,/g,'')))break;
        // On the graph the native reader has already named this node's breadcrumb.
        if(i===path.length&&!(preparedGraphTid?preparedNavigationNode?.tid===tid&&preparedNavigationNode.label===label
          :nodeClass&&native instanceof nodeClass&&native.FGuid===preparedNodeId&&component.el?.dom===crumb&&(!port||port.port_guid&&port.opening_operation_id)))break;
        breadcrumbs.add(crumb);
      }
      return breadcrumbs.has(element);
    };
    const definitionMetadataTid=memoRead(element=>{
      const tid=getTid(element)??'';
      if(definitionPrefix&&tid.startsWith(definitionPrefix+';cnrNaviMode;b.s_')&&sensitivePattern.test(tid)&&boundBreadcrumb(element))
        return definitionPrefix+';cnrNaviMode;b.s_';
      const captioned=sensitivePattern.test(tid)&&nativeCaptionTids().find(own=>(tid===own||tid.startsWith(own+';'))&&graphCanvas.contains(element));
      if(captioned&&!element.isContentEditable&&!element.closest('[contenteditable="true"],a[href]')
        &&(tids.get(tid)??[]).filter(e=>graphCanvas.contains(e)).length===1)
        return captioned.slice(0,captioned.indexOf(';Graph;')+7)+tid.slice(captioned.length);
      const match=/^(MF;TF(?:-\d+)?);WizrdMCF;(CalcDataWizard|ColumnsMappingEngineOutputPortWizard|DerivedDataSourceOutputSocketWizard|TuneDataSourceMappingWizard);(colExpressionName_|colExpressionDisplayName_|colName_|colDisplayName_|colDataKind_|colDefaultUsageType_|colUsageType_|colSourceDisplayName_)([A-Za-z_][A-Za-z0-9_]{0,127})$/.exec(tid);
      if(!match || element.tagName!=='TD' || !sensitivePattern.test(tid))return tid;
      const input=match[2]==='TuneDataSourceMappingWizard',output=match[2]!=='CalcDataWizard';
      const port=input?preparedInputPort:preparedOutputPort,usage=input?'colUsageType_':'colDefaultUsageType_';
      const inline=!port&&(match[2]==='ColumnsMappingEngineOutputPortWizard'&&inlineDefinitionIcon==='bg-vendor-icon-importtextfile'
        ||match[2]==='DerivedDataSourceOutputSocketWizard'&&inlineDefinitionIcon==='bg-vendor-icon-joindata'
        ||input&&inlineDefinitionIcon==='bg-vendor-icon-exporttextfile');
      if(output ? !['colName_','colDisplayName_','colDataKind_',usage,'colSourceDisplayName_'].includes(match[3])
        || definitionPrefix!==match[1] || !(inline||port?.direction===(input?'input':'output')&&(input
          ? port.node_icon_class==='bg-vendor-icon-sorting'&&port.port===0&&port.native_index===0
            || port.node_icon_class==='bg-vendor-icon-joindata'&&[0,1].includes(port.port)&&port.native_index===port.port
            || port.node_icon_class==='bg-vendor-icon-exporttextfile'&&port.port===0&&port.native_index===1
          : port.port===0&&port.native_index===0&&(port.node_icon_class==='bg-vendor-icon-calcdata'
            || match[2]==='DerivedDataSourceOutputSocketWizard'&&port.node_icon_class==='bg-vendor-icon-sorting'
            || match[2]==='ColumnsMappingEngineOutputPortWizard'&&port.node_icon_class==='bg-vendor-icon-importtextfile'
            || match[2]==='DerivedDataSourceOutputSocketWizard'&&port.node_icon_class==='bg-vendor-icon-joindata'))
          &&typeof port.port_guid==='string'&&!!port.port_guid
          &&typeof port.opening_operation_id==='string'&&!!port.opening_operation_id)
        : !['colExpressionName_','colExpressionDisplayName_'].includes(match[3]))return tid;
      const base=match[1]+';WizrdMCF;',tab='MF;cntMain;cntWorkspace;Workspace;t.br;tb'+match[1].slice('MF;TF'.length);
      const prefix=base+match[2]+';';
      const tabs=tids.get(tab)??[],wizards=tids.get(base.slice(0,-1))??[],grids=tids.get(prefix+(output?'grdTargetColumns;tbl':'grdExpressions;tbl'))??[];
      const names=tids.get(prefix+(output?'colName_':'colExpressionName_')+match[4])??[];
      const labels=tids.get(prefix+(output?'colDisplayName_':'colExpressionDisplayName_')+match[4])??[];
      const row=element.closest('table.x-grid-item');
      if(tabs.length!==1 || !tabs[0].classList.contains('x-tab-active') || wizards.length!==1 || grids.length!==1
        || !wizards[0].contains(grids[0]) || !row || !grids[0].contains(row)
        || !grids[0].getAttribute('id') || row.getAttribute('data-boundview')!==grids[0].getAttribute('id')
        || names.length!==1 || labels.length!==1 || names[0].closest('table')!==row || labels[0].closest('table')!==row
        || names[0].tagName!=='TD' || labels[0].tagName!=='TD')return tid;
      const metadata=[names[0],labels[0]];
      if(output)for(const key of ['colDataKind_',usage,'colSourceDisplayName_']) {
        const cells=tids.get(prefix+key+match[4])??[];
        if(cells.length!==1 || cells[0].tagName!=='TD' || cells[0].closest('table')!==row)return tid;
        metadata.push(cells[0]);
      }
      // Only technical-name suffixes of the owned field-definition cells are data.
      // Never exempt secret attributes, ancestors, editors or dataset values.
      for(const cell of metadata) {
        const children=[...cell.querySelectorAll('*')];charge();
        if(children.length>16 || [cell,...children].some(child=>{
          charge();return child.isContentEditable || child.closest('[contenteditable="true"],a[href],.monaco-editor,.CodeMirror,.ace_editor')
            || child.matches('input,textarea,select,iframe,object,embed')
            || sensitivePattern.test(['name','id','autocomplete','aria-label',...(child===cell?[]:['data-tid'])].map(k=>child.getAttribute(k)??'').join(' '));
        }))return tid;
      }
      if(names[0].textContent!==match[4])return tid;
      return prefix+match[3];
    });
    const sensitivityTid=memoRead(element=>{
      const tid=definitionMetadataTid(element);
      // Process paths embed user node captions in every column and expander.
      // Classify the structural prefix, never that data suffix. Values still
      // pass through the session redactor; all other secret attributes remain.
      const match=/^((?:MF;)?ConsoleForm;ProgressForm;)col(Id|Process|Percent|Progress|ActionStop|ActionDelete|ErrorDetails|ProgressStart|ProgressFinish|ProcessTime)_(Root>.+?)(;TreeExpander)?$/.exec(tid);
      if(!match||element.isContentEditable||element.closest('[contenteditable="true"],input,textarea,select,a[href],.monaco-editor,.CodeMirror,.ace_editor'))return tid;
      const cell=match[4]?element.closest('td[data-tid]'):element;
      if(cell?.tagName!=='TD'||match[4]&&(element.tagName!=='IMG'||!element.classList.contains('x-tree-expander')
        ||getTid(cell)!==tid.slice(0,-';TreeExpander'.length)))return tid;
      const row=cell.closest('table.x-grid-item'),grid=row?.closest('[data-tid="'+match[1]+'trpProgress;'+(['Id','Process'].includes(match[2])?'treepanel;tree':'grd;tbl')+'"]');
      if(!grid||!grid.getAttribute('id')||row.getAttribute('data-boundview')!==grid.getAttribute('id'))return tid;
      return match[1]+'col'+match[2]+'_';
    });
    const safeAncestors=ancestorCheck(parent=>!parent.matches('input[type="password"],input[type="hidden"],input[type="file"]')
      &&!sensitivePattern.test(['name','id','data-tid','autocomplete','aria-label'].map(name=>name==='data-tid'?sensitivityTid(parent):parent.getAttribute(name)??'').join(' '))
      &&!(getTid(parent)??'').startsWith('LoginForm;'),document.body);
    const sensitive = memoRead(element => !safeAncestors(element));
    const short = (value, limit = 240) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
    const textOf = (element, fixedContext=false, separator=' ', exclude=null) => {
      if (sensitive(element)) return '[REDACTED]';
      if (discoverRoots && !fixedContext) return short(element.getAttribute('aria-label') || element.getAttribute('title') || '');
      if (!fixedContext && requestedRoot && element!==requestedRoot && !requestedRoot.contains(element)
          && !(getTid(element) ?? '').startsWith('MF;cntMain;cntWorkspace;Workspace;t.br;tb')) return '[outside selected root]';
      const parts = [], walker = document.createTreeWalker(element, 4);
      let textNode, length = 0;
      while ((textNode = walker.nextNode()) && length < 2000) {
        charge();
        if (textNode.parentElement && !sensitive(textNode.parentElement) && visible(textNode.parentElement)
          && !textNode.parentElement.closest('script,style,noscript,textarea') && !(exclude && textNode.parentElement.closest(exclude))) {
          const value = textNode.textContent ?? ''; parts.push(value); length += value.length;
        }
      }
      return short(parts.join(separator));
    };
    // D38b: HTML collapses repeated whitespace on screen, but a field label cell keeps the native DisplayName in its
    // DOM text. The rendered definition must equal the native mapping («2026|Итог  двойной   пробел»), so read it verbatim.
    const verbatimTextOf = element => {
      if (sensitive(element)) return '[REDACTED]';
      const parts = [], walker = document.createTreeWalker(element, 4);
      let textNode, length = 0;
      while ((textNode = walker.nextNode()) && length < 2000) {
        charge();
        if (textNode.parentElement && !sensitive(textNode.parentElement) && visible(textNode.parentElement)
          && !textNode.parentElement.closest('script,style,noscript,textarea')) {
          const value = textNode.textContent ?? ''; parts.push(value); length += value.length;
        }
      }
      return parts.join('').trim().slice(0, 240);
    };
    // D28: Ext shows the closable tab's «Закрыть эту вкладку» tool only while
    // hovered; it is not part of the tab identity compared before gestures.
    const tabCloseTool='.x-tab-close-btn';
    const identityOf = element => {
      const path = [];
      for (let parent = element, depth = 0; parent && depth < 64; depth++, parent = parent.parentElement) {
        charge();
        const tid = getTid(parent);
        if (tid && tids.get(tid)?.length === 1) return { anchor_tid: tid, path };
        if (parent === document.documentElement) return { anchor_tid: null, path };
        if (!parent.parentElement) break;
        path.unshift([...parent.parentElement.children].indexOf(parent));
      }
      return null;
    };
    const enabled = element => !element.matches(':disabled') && !element.closest('[aria-disabled="true"],.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled');
    // File rows share the same native container. These queries and the bounded
    // FileStore inventory belong to this synchronous observation only; no DOM
    // gesture or event-loop yield can intervene before the next row is checked.
    const storageGridPeers=new Map(),storageInventories=new WeakMap();
    const storagePeers=tid=>{
      charge();
      if(!storageGridPeers.has(tid))storageGridPeers.set(tid,[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')]);
      return storageGridPeers.get(tid);
    };
    const storageInventory=(grid,gridTid)=>{
      charge();
      if(!storageInventories.has(grid)){
        const component=globalThis.Ext?.getCmp?.(grid.id),view=component?.getView?.(),store=component?.getStore?.();
        let inventory=null;
        if(storagePeers(gridTid).length===1&&component?.el?.dom===grid&&grid.contains(view?.el?.dom)
          &&store?.$className==='bg.filedialog.FileStore'&&!store.isBufferedStore&&store.isLoading?.()===false){
          const count=store.getCount?.();
          if(Number.isSafeInteger(count)&&count<=10000){
            const records=store.getRange?.();
            if(Array.isArray(records)&&records.length===count&&store.getCount()===count)inventory={view,store,count,records:new Set(records)};
          }
        }
        storageInventories.set(grid,inventory);
      }
      return storageInventories.get(grid);
    };
    // A script node is closed to every ordinary gesture, so its code is reached through its own procedure only. The node of
    // the running step still has to be selected before its launch: one click on its body, which opens nothing.
    const ownScriptBody = element => { const native=nativeGraphControl(element);
      return native?.status==='script'&&!!preparedNodeId&&native.node_id===preparedNodeId&&graphNodeOf(element)?.part==='body'; };
    const controlCodeIdentity = element => {
      const tid=getTid(element),stem=workflow?.prefix+';FileStorageForm;colName_';
      let controlTid=tid??'';
      // Native graph types own this permission; the caption embedded in a
      // verified non-script node's tid is data. Keep name/id and editor guards.
      if(nativeGraphControl(element)?.status==='non_script'||ownScriptBody(element))controlTid=graphPrefix;
      // colName_<filename> is data in a readonly storage cell, not an editor
      // identity. Keep name/id and all other dangerous-control guards intact.
      if(workflow&&element.tagName==='TD'&&!element.isContentEditable&&!element.closest('[contenteditable="true"]')&&tid?.startsWith(stem)){
        const gridTid=workflow.prefix+';FileStorageForm;pnlFileStorage;tbl';
        const grids=storagePeers(gridTid);
        const row=element.closest('.x-grid-item'),label=element.textContent?.trim();
        if(grids.length===1&&row&&grids[0].contains(row)&&row.contains(element)
          &&typeof label==='string'&&label.length>0&&label.length<=240
          &&tid===stem+label.replace(/\s/g,'_').replace(/,/g,''))controlTid=stem;
      }
      // A native-bound process caption may contain the node's name, including
      // "JavaScript". Only its data suffix is exempt: editor/name/id/link and
      // secret guards still apply, and the row only exposes process actions.
      const process=processCells.get(state.ids.get(element))??processExpanders.get(state.ids.get(element));
      const processStem=processBase+'colProcess_';
      if(process&&!element.isContentEditable&&!element.closest('[contenteditable="true"]')
        &&(element.tagName==='TD'&&tid===processStem+process.path
          ||processExpanders.has(state.ids.get(element))&&tid===processStem+process.path+';TreeExpander'))controlTid=processStem;
      return [element.getAttribute('name')??'',element.getAttribute('id')??'',controlTid].join(' ');
    };
    const dangerous = element => sensitive(element) || !!element.closest('a[href],iframe,object,embed')
      // The native chooser interrupts MCP's typed browser response. File
      // submission belongs to dock_artifact_upload and its pinned grant.
      || !!element.closest('[data-tid$=";FileStorageForm;btnUpload"]')
      || element.matches('input[type="url"],input[type="file"],input[type="hidden"]')
      || nativeGraphControl(element)?.status!=='non_script' && nativeGraphControl(element)!==null && !ownScriptBody(element)
      // A native-bound Python node body/label/settings control is named
      // "Python" by Loginom; its code editor stays behind the owned wizard.
      || /(?:^|[;_ -])(?:script|javascript|python|codeeditor)(?:[;_ -]|$)/i.test(controlCodeIdentity(element))
        && nativeGraphControl(element)?.icon!=='bg-vendor-icon-python'
      || !!element.closest('.monaco-editor,.CodeMirror,.ace_editor,[data-tid$=";WizrdMCF;CalcDataWizard;cmpExpression"],[data-tid$=";WizrdMCF;PythonCodeWizard;cmpCodeCM"]');
    const dialogElements = select('[role="dialog"],.x-window,.bg-dialog').filter(visible)
      .filter((element, index, items) => !items.some((other, i) => i !== index && other.contains(element)));
    const errorToastDiagnostics=new Map();
    const errorToast = element => {
      if(!nodeErrorToastObservation||!element||getTid(element)!=='toast')return null;
      const checks={error_class:element.classList.contains('bg-notify-msg-color-error'),
        unique_type_class:String(element.getAttribute('class')).split(/\s+/).filter(c=>c.startsWith('bg-notify-msg-color-')).length===1};
      const finish=value=>{errorToastDiagnostics.set(element,{checks,failed_conditions:Object.keys(checks).filter(k=>!checks[k])});return value??null;};
      if(Object.values(checks).some(ok=>!ok))return finish();
      const native=globalThis.Ext?.getCmp?.(element.id);
      Object.assign(checks,{native_element:native?.el?.dom===element,native_title:native?.title==='Ошибка',native_icon:native?.iconCls==='bg-icon-info-negative'});
      if(Object.values(checks).some(ok=>!ok))return finish();
      const exact=tid=>[...element.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
      const captions=exact('toast;cnt;cnt;cmp'),messages=exact('toast;cnt;cnt;MessagesView'),closes=exact('toast;p.h;close');
      const items=messages.length===1?[...messages[0].querySelectorAll('.bg-error-item')]:[];
      Object.assign(checks,{caption_unique:captions.length===1,messages_unique:messages.length===1,close_unique:closes.length===1,error_item_unique:items.length===1,
        messages_class:messages.length===1&&messages[0].classList.contains('bg-error-messages'),
        error_list:items.length===1&&items[0].parentElement?.classList.contains('bg-error-list')===true,
        close_icon:closes.length===1&&!!closes[0].querySelector('.x-tool-close')});
      if(Object.values(checks).some(ok=>!ok))return finish();
      const caption=captions[0].textContent.trim(),message=items[0].textContent;
      Object.assign(checks,{caption_nonempty:!!caption,caption_bounded:caption.length<=241,message_nonempty:!!message.trim(),message_bounded:message.length<=4096});
      return finish(Object.values(checks).every(Boolean)?{kind:'error',caption,message}:null);
    };
    // Loginom reports its own errors in the box of ErrorMsg. Questions live in other boxes.
    const nativeError=element=>{
      const own=(o,k)=>o&&Object.getOwnPropertyDescriptor(o,k)?.value;
      const box=/^msgbox(?:-\d+)?$/.test(getTid(element)??'')?own(own(globalThis.bg?.ext?.errormessage?.ErrorMsg,'FInstance'),'FMessageBox'):null;
      return !!box&&own(own(box,'el'),'dom')===element&&globalThis.Ext?.getCmp?.(element.id)===box;
    };
    const dialogs = dialogElements.map(element => ({ ref: refOf(element), title: short(element.getAttribute('aria-label') ?? select('[role="heading"],.x-title-text').find(item => element.contains(item))?.textContent),
        text: getTid(element)==='toast'&&element.classList.contains('bg-notify-msg-color-error')?''
          :textOf(element, downloadToastObservation&&getTid(element)==='toast'),
        ...(downloadToastObservation&&getTid(element)==='toast'?{class_name:short(element.getAttribute('class'),512)}:{}),
        ...(errorToast(element)?{error_toast:errorToast(element)}:{}),
        ...(nativeError(element)?{native_error:true}:{}),
        ...(nodeErrorToastObservation&&getTid(element)==='toast'?{error_toast_diagnostic:errorToastDiagnostics.get(element)}:{}),
        bounding_box: boxOf(element), z_index: Number(getComputedStyle(element).zIndex) || 0, identity: identityOf(element) }));
    const dialogRef = element => {
      const owner = dialogElements.find(dialog => dialog === element || dialog.contains(element));
      return owner ? refOf(owner) : null;
    };
    const activeTabs = all.filter(element => (getTid(element) ?? '').startsWith('MF;cntMain;cntWorkspace;Workspace;t.br;tb') && element.classList.contains('x-tab-active') && visible(element));
    const active = activeTabs.length === 1 ? activeTabs[0] : null;
    const match = /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-(\d+))?$/.exec(getTid(active) ?? '');
    const workflow = match ? { tab_tid: getTid(active), prefix: match[1] ? `MF;TF-${match[1]}` : 'MF;TF' } : null;
    const graphContainers=workflow?(tids.get(workflow.prefix+';ModelForm;cmpDiagram')??[]):[];
    const activeGraphOwner=element=>{
      if(!visible(element) || sensitive(element))return false;
      const box=boxOf(element);if(box.x+box.width<=0 || box.y+box.height<=0
        || Number.isFinite(globalThis.innerWidth) && box.x>=globalThis.innerWidth
        || Number.isFinite(globalThis.innerHeight) && box.y>=globalThis.innerHeight)return false;
      for(let parent=element.parentElement;parent && parent!==document.body;parent=parent.parentElement) {
        charge();const owner=/^(MF;TF(?:-\d+)?)(?:;|$)/.exec(getTid(parent)??'')?.[1];
        if(owner && owner!==workflow.prefix)return false;
      }
      return true;
    };
    const graphContainer=graphContainers.length===1 && activeGraphOwner(graphContainers[0])?graphContainers[0]:null;
    const graphQueryable=!discoverRoots && graphContainer && (!requestedRoot || requestedRoot===graphContainer || requestedRoot.contains(graphContainer));
    const nativeGraphElements=graphQueryable?all.filter(e=>{charge();return graphContainer.contains(e) && (getTid(e)??'').includes(';Graph;');}):[];
    const namespaces=[...new Set(nativeGraphElements.filter(e=>{charge();return visible(e) && !sensitive(e);})
      .map(e=>/^(MF;TF(?:-\d+)?;Graph;)/.exec(getTid(e)??'')?.[1]).filter(Boolean))];
    const graphPrefix=graphContainer && namespaces.length===1?namespaces[0]:null;
    const graphIdentity=graphPrefix?{status:'observed',container_ref:refOf(graphContainer),container_tid:getTid(graphContainer),native_prefix:graphPrefix}
      :{status:graphContainers.length>1 || namespaces.length>1?'ambiguous':'unobserved'};
    const ownedGraph=element=>!!graphPrefix && graphContainer.contains(element) && (getTid(element)??'').startsWith(graphPrefix);
    // Native type, not an editable graph label, owns the extra script deny.
    // Build once per observation; unconfirmed controls never inherit permission.
    const nativeGraphControls=new Map(),nativeGraphLinks=new Set(),nativeVariablePorts=new Map(),nativeBoundaryRoles=new Map();
    const nativeInventory=new Map(),nativeInventoryPorts=new Map(),nativeInventoryLinks=new Set();
    const nativeGraphControl=element=>ownedGraph(element)&&!nativeGraphLinks.has(element)
      ?nativeGraphControls.get(element)??{status:'unconfirmed'}:null;
    if(graphQueryable&&graphPrefix){
      const value=(o,k)=>Object.getOwnPropertyDescriptor(o??{},k)?.value;
      const method=(o,k)=>{for(let n=0;o&&n<8;n++,o=Object.getPrototypeOf(o)){charge();const d=Object.getOwnPropertyDescriptor(o,k);if(d)return Object.hasOwn(d,'value')&&typeof d.value==='function'?d.value:null;}return null;};
      const dense=(a,limit)=>{if(!Array.isArray(a)||a.length>limit)return null;const result=[];for(let i=0;i<a.length;i++){charge();const d=Object.getOwnPropertyDescriptor(a,String(i));if(!d||!Object.hasOwn(d,'value')||!d.value||typeof d.value!=='object')return null;result.push(d.value);}return result;};
      // Vendor ViewItemsController.Items is an inherited getter over own FItems.
      const app=value(globalThis.bg,'app'),workspace=value(value(value(value(value(app,'Application'),'FInstance'),'FMainForm'),'FItems'),'Workspace');
      const activeTab=method(workspace,'getActiveTab'),card=activeTab?.call(workspace),controller=value(card,'Controller'),model=value(controller,'FController');
      const modelClass=value(app,'ModelForm'),diagram=value(model,'FDiagram'),graph=value(diagram,'FmxGraph'),view=value(graph,'view');
      const nodes=dense(value(value(diagram,'FNodes'),'FCollection'),200),getState=method(view,'getState');
      const scoped=new Map();
      for(const e of nativeGraphElements){charge();const tid=getTid(e);if(!scoped.has(tid))scoped.set(tid,[]);scoped.get(tid).push(e);}
      const unique=e=>e&&graphContainer.contains(e)&&scoped.get(getTid(e))?.length===1&&scoped.get(getTid(e))[0]===e;
      const bindings=new Map();
      const retain=(element,objects,icon,nodeId)=>{
        if(!unique(element))return;
        const receipt={status:icon==='bg-vendor-icon-javascript'?'script':'non_script',identity:objects.map(o=>refOf(o,false)),icon,
          ...(typeof nodeId==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(nodeId)?{node_id:nodeId}:{})};
        if(bindings.has(element))nativeGraphControls.set(element,{status:'unconfirmed'});
        else {bindings.set(element,true);nativeGraphControls.set(element,receipt);}
      };
      if(typeof modelClass==='function'&&model instanceof modelClass&&value(graph,'container')===graphContainer&&nodes&&getState){
        const guids=new Map(),cells=new Map();
        for(const n of nodes){charge();const guid=value(n,'FGuid'),cell=value(n,'FCell');guids.set(guid,(guids.get(guid)??0)+1);cells.set(cell,(cells.get(cell)??0)+1);}
        for(const node of nodes){
          charge();const guid=value(node,'FGuid'),cell=value(node,'FCell'),icon=value(node,'FIconCls');
          if(typeof guid!=='string'||!guid||guid.length>128||guids.get(guid)!==1||!cell||typeof cell!=='object'||cells.get(cell)!==1
            ||typeof icon!=='string'||!/^bg-vendor-icon-[a-z0-9_-]{1,128}$/.test(icon))continue;
          const rendered=getState.call(view,cell),shape=value(value(rendered,'shape'),'node'),tid=getTid(shape);
          if(inventoryTypes&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(guid)){
            const label=value(node,'FLabel'),labelCell=value(label,'FCell'),geometry=value(cell,'geometry');
            const caption=value(label,'parent')===node&&value(labelCell,'parent')===cell?value(label,'FRawValue'):null;
            const connected=unique(shape)&&tid?.startsWith(graphPrefix)&&!sensitive(shape);
            // A non-rendered native cell can be listed, but has no DOM refs.
            // Convert its model-space geometry to the canvas' viewport.
            const scale=value(view,'scale'),translate=value(view,'translate'),box=boxOf(graphContainer);
            const bounds=connected?boxOf(shape):[
              scale,translate?.x,translate?.y,geometry?.x,geometry?.y,geometry?.width,geometry?.height,
            ].every(Number.isFinite)&&scale>0?{
              x:box.x+(geometry.x+translate.x)*scale-(graphContainer.scrollLeft??0),
              y:box.y+(geometry.y+translate.y)*scale-(graphContainer.scrollTop??0),
              width:geometry.width*scale,height:geometry.height*scale,
            }:null;
            if(connected||!shape&&typeof caption==='string'&&caption)
              nativeInventory.set(guid,{key:connected?tid.slice(graphPrefix.length):null,
                caption:typeof caption==='string'?caption.slice(0,240):null,bounds,icon});
          }
          if(!unique(shape)||!tid?.startsWith(graphPrefix))continue;
          const identity=[model,diagram,graph,view,node,cell];
          const data=value(node,'data');if(data&&typeof data==='object')identity.push(data);
          retain(shape,identity,icon,guid);
          const label=value(node,'FLabel'),labelCell=value(label,'FCell');
          if(value(label,'parent')===node&&labelCell&&value(labelCell,'parent')===cell){
            const text=value(value(getState.call(view,labelCell),'text'),'node');
            if(getTid(text)===tid+';Label;Label')retain(text,[...identity,label,labelCell],icon,guid);
          }
          for(const suffix of [';Setting',';Visualizers']){
            charge();const elements=scoped.get(tid+suffix);if(elements?.length===1)retain(elements[0],identity,icon);
          }
          const groups=dense(value(node,'FPorts'),16);if(!groups)continue;
          const collections=groups.map(group=>dense(value(group,'FCollection'),100));if(collections.some(list=>!list))continue;
          const ports=collections.flat();
          const boundaryRole=value(diagram,'FIsSubmodel')===true&&(value(diagram,'GenericInputNode')===node?'input':value(diagram,'GenericOutputNode')===node?'output':null);
          if(boundaryRole&&icon==='bg-vendor-icon-nullvendor'&&data&&ports.every(p=>value(p,'parent')===node&&value(value(p,'FCell'),'parent')===cell&&value(p,'FType')===(boundaryRole==='input'?1:0)))nativeBoundaryRoles.set(guid,boundaryRole);
          let portDrawings;const portCells=new Map(),portGuids=new Map();
          for(const p of ports){charge();const c=value(p,'FCell'),g=value(p,'FGuid');portCells.set(c,(portCells.get(c)??0)+1);portGuids.set(g,(portGuids.get(g)??0)+1);}
          for(const port of ports){
            charge();const portCell=value(port,'FCell'),portGuid=value(port,'FGuid'),type=value(port,'FType'),subtype=value(port,'FSubType');
            // Service AddPort (subtype10) has no ordinary GUID/index contract.
            // Leave only that control denied; it cannot poison sibling data0.
            if(subtype===10)continue;
            if(value(port,'parent')!==node||!portCell||typeof portCell!=='object'||value(portCell,'parent')!==cell
              ||portCells.get(portCell)!==1||typeof portGuid!=='string'||!portGuid||portGuid.length>128||portGuids.get(portGuid)!==1
              ||![0,1].includes(type)||!Number.isInteger(subtype)||subtype<1||subtype>9)continue;
            const drawn=getState.call(view,portCell);
            let element=value(value(drawn,'shape'),'node');
            if(element&&!getTid(element)){
              // Loginom draws a port anew and leaves its name with another drawing. That one stands where the port does beside the
              // body of its node: the same distance on the page and in the diagram, give or take the rounding.
              const body=boxOf(shape),centre=(b,at,size)=>value(b,at)+value(b,size)/2;
              if(!portDrawings){
                const taken=new Set(ports.map(p=>value(value(getState.call(view,value(p,'FCell')),'shape'),'node')));
                portDrawings=nativeGraphElements.filter(e=>{charge();return /;(?:Input|Output)_[^;]+$/.test(getTid(e))&&getTid(e).startsWith(tid+';')&&unique(e)&&visible(e)&&!taken.has(e);});
              }
              const named=portDrawings.filter(e=>getTid(e).startsWith(tid+';'+(type===0?'Input_':'Output_'))
                &&[['x','width'],['y','height']].every(([at,size])=>Math.abs(centre(boxOf(e),at,size)-centre(body,at,size)-centre(drawn,at,size)+centre(rendered,at,size))<=2));
              element=named.length===1?named[0]:null;
            }
            const portTid=getTid(element);
            if(!portTid?.startsWith(tid+';'+(type===0?'Input_':'Output_')))continue;
            const portData=value(port,'data');retain(element,[...identity,port,portCell,...(portData&&typeof portData==='object'?[portData]:[])],icon);
            const suffix=portTid.slice(tid.length+1),variable=/^(Input|Output)_Var-(\d+)$/.exec(suffix),control=suffix==='Input_ControlVar';
            if(nativeInventory.has(guid)&&unique(element)&&!sensitive(element))
              nativeInventoryPorts.set(port,{key:tid.slice(graphPrefix.length),suffix,type});
            if(unique(element)&&portData&&(variable&&subtype===3&&type===(variable[1]==='Input'?0:1)||control&&subtype===4&&type===0)){
              const inventory=nativeVariablePorts.get(guid)??{variable_inputs:[],variable_outputs:[]};
              inventory[type===0?'variable_inputs':'variable_outputs'].push({kind:control?'control':'variables',native_index:control?0:Number(variable[2]),port_guid:portGuid});
              nativeVariablePorts.set(guid,inventory);
            }
          }
        }
        // Links are out of this node-control policy only when their native
        // cell/renderer proves it. A '|' in a node label is ordinary data.
        const links=dense(value(value(diagram,'FLinks'),'FCollection'),2000);
        if(links)for(const link of links){
          charge();const cell=value(link,'FCell'),source=value(link,'FSourcePort'),target=value(link,'FTargetPort');
          if(!cell||typeof cell!=='object'||!nodes.includes(value(source,'parent'))||!nodes.includes(value(target,'parent')))continue;
          const element=value(value(getState.call(view,cell),'shape'),'node');
          if(unique(element)&&!nativeGraphControls.has(element))nativeGraphLinks.add(element);
          const from=nativeInventoryPorts.get(source),to=nativeInventoryPorts.get(target);
          if(from?.type===1&&to?.type===0
            &&/^Output_[^;|]+$/.test(from.suffix)&&/^Input_[^;|]+$/.test(to.suffix))
            nativeInventoryLinks.add(graphPrefix+from.key+'|'+from.suffix+'|'+to.key+'|'+to.suffix);
        }
      }
    }
    const scopeOf = element => {
      if (dialogRef(element)) return 'dialog';
      if(/^(MF;TF(?:-\d+)?;Graph;)/.test(getTid(element)??''))return ownedGraph(element)?'graph':'inactive_workflow';
      let workflowAncestor = false, graphAncestor = false;
      for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
        charge();
        const tid = getTid(parent) ?? '', owner = /^(MF;TF(?:-\d+)?);/.exec(tid)?.[1];
        if (owner && owner !== workflow?.prefix && !ownedGraph(parent)) return 'inactive_workflow';
        if (owner) workflowAncestor = true;
        if (parent===graphContainer) graphAncestor = true;
      }
      if (graphAncestor && element.matches('textarea,input,[contenteditable="true"]')) return 'graph_editor';
      return workflowAncestor ? 'workflow' : 'global';
    };
    const wizardForms=all.filter(element=>getTid(element)===workflow?.prefix+';WizrdMCF' && visible(element) && !sensitive(element));
    let wizard={status:wizardForms.length?'ambiguous':'absent'},factorWizard=false;
    if (wizardForms.length===1) {
      const form=wizardForms[0],base=getTid(form);
      const matching=suffix=>(tids.get(base+suffix)??[]).filter(element=>form.contains(element) && visible(element) && !sensitive(element));
      const titles=matching(';cardWizardPanel;p.h;p.t');
      // Quality owns five native derived-output cards. Their fixed inventory
      // distinguishes its -1 page from Binning's two-card ranges wizard.
      const qualityPages=[0,1,2,3,4].map(port=>'DerivedDataSourceMappingEngineOutputPortWizard'+(port?'-'+port:''));
      const qualityWizard=qualityPages.every(name=>{const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(base+';'+name)+']')];return es.length===1&&form.contains(es[0]);});
      // PCA owns exactly two derived-output cards; the hidden factor form
      // distinguishes its loadings card from the historical Binning stage.
      const owned=name=>{const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(base+';'+name)+']')];return es.length===1&&form.contains(es[0]);};
      factorWizard=['FactorAnalysisWizard','DerivedDataSourceMappingEngineOutputPortWizard','DerivedDataSourceMappingEngineOutputPortWizard-1'].every(owned)
        &&!document.querySelectorAll('[data-tid='+JSON.stringify(base+';DerivedDataSourceMappingEngineOutputPortWizard-2')+']').length;
      const stages=Object.entries(wizardMarkers).flatMap(([key,suffixes])=>{
        if(key==='coarse_classes_mapping_2'&&!(tids.get(base+';CoarseClassesWizard-1')??[]).some(element=>form.contains(element)))return [];
        const counts=[suffixes].flat().map(suffix=>key==='binning_ranges_mapping'&&qualityWizard||key==='output_mapping'&&!qualityWizard&&/Wizard-[1-4];/.test(suffix)?0:matching(suffix).length);
        // The same input card can show both its grid and Add button. Neither
        // duplicate markers nor a second native card establish a unique stage.
        if(key==='input_mapping'&&counts[0]===1&&counts[1]===1)counts[1]=0;
        return counts.flatMap(count=>Array(count).fill(key));
      });
      wizard={status:'observed',root_tid:base,root_ref:refOf(form),title:titles.length===1?textOf(titles[0],true):null,
        title_status:titles.length===1?'observed':titles.length?'ambiguous':'unobserved',
        stage:stages.length===1?stages[0]:null,stage_status:stages.length===1?'observed':stages.length?'ambiguous':'unrecognized',
        controls:Object.fromEntries(wizardButtons.map(name=>{const found=matching(';'+name);return [name,
          {status:found.length===1?'observed':found.length?'ambiguous':'unobserved',enabled:found.length===1?enabled(found[0]):null}];}))};
    }
    const modes=preparedInputPort?.direction==='input'?['rbTable','rbLinks'].map(name=>(tids.get(wizard.root_tid+';TuneDataSourceMappingWizard;'+name)??[])
      .filter(e=>wizardForms[0].contains(e)&&visible(e)&&!sensitive(e)&&enabled(e))):[];
    const knownMode=modes.length===2&&modes.every(es=>es.length===1)
      &&modes[0][0].classList.contains('x-form-cb-checked')!==modes[1][0].classList.contains('x-form-cb-checked');
    const inputOverflowOwner=element=>knownMode
      &&typeof preparedInputPort.port_guid==='string'&&preparedInputPort.port_guid.length>0
      &&typeof preparedInputPort.opening_operation_id==='string'&&preparedInputPort.opening_operation_id.length>0
      &&preparedNavigationNode?.tid===getTid(element)&&preparedNavigationNode.label===element.textContent.trim();
    const nativeOverflowNode=element=>{
      if(!preparedNodeId
        ||!(wizard.status==='observed'&&(preparedNodeWizard||preparedInputPort?.direction==='input'||preparedOutputPort?.direction==='output')
          ||wizard.status==='absent'&&preparedNativeNodeId===preparedNodeId&&preparedNavigationNode?.tid===getTid(element)
            &&preparedNavigationNode.label===element.textContent.trim())
        ||getComputedStyle(element).display!=='none'||getComputedStyle(element).visibility!=='visible'
        ||getComputedStyle(element).opacity==='0'||element.hasAttribute('hidden')||sensitive(element)||!visibleAncestors(element.parentElement))return false;
      if(preparedInputPort?.direction==='input'&&!inputOverflowOwner(element))return false;
      const icons=element.querySelectorAll('[class*="bg-vendor-icon-"]');
      if(icons.length!==1||getComputedStyle(icons[0]).display==='none'||getComputedStyle(icons[0]).visibility!=='visible'
        ||getComputedStyle(icons[0]).opacity==='0'||icons[0].hasAttribute('hidden')||sensitive(icons[0]))return false;
      const app=globalThis.bg?.app,component=globalThis.Ext?.getCmp?.(element.id);
      let node=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.Node?.data?.node;
      // The deactivation question keeps the workflow controller active. The
      // native reader has already bound the pending node and Settings tree
      // components to this graph GUID; verify that exact component still
      // belongs to the active workflow before retaining its overflow caption.
      const pending=component?._node?.data?.node;
      // Any node can be cut off, the deeper its workflow the sooner: its crumb carries the icon of the same node on the scheme.
      const drawn=(app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FDiagram?.FNodes?.FCollection??[]).filter(n=>n.FGuid===preparedNodeId);
      if(wizard.status==='absent'&&drawn.length===1&&!!drawn[0].FIconCls&&icons[0].classList.contains(drawn[0].FIconCls)
        &&preparedPendingWizardNode?.tid===getTid(element)&&preparedPendingWizardNode.label===element.textContent.trim()
        &&app?.ModelNodeTreeNode&&pending instanceof app.ModelNodeTreeNode&&pending.FGuid===preparedNodeId
        &&component?.el?.dom===element&&node&&pending.ParentNode===node)return true;
      for(let i=0;node&&i<4;i++,node=node.ParentNode) {
        if(app.ModelNodeTreeNode&&node instanceof app.ModelNodeTreeNode)
          return node.FGuid===preparedNodeId&&component?.el?.dom===element&&component?._node?.data?.node===node;
      }
      return false;
    };
    const preparedPathMatches=!preparedWorkflowPath?.length||preparedWorkflowPath.every(c=>{
      const elements=tids.get(c.tid)??[];
      return elements.length===1&&elements[0].textContent.trim()===c.label;
    });
    // Toolbar overflow is context only, for every native-verified surface.
    // A narrow navigation read retains the independent native graph binding;
    // it does not invent graph controls outside the requested region.
    // Match the complete prepared ancestry, including visible captions; retain
    // the ordinary visibility requirement for all gestures and descendants.
    const ancestorPort=preparedInputPort??preparedOutputPort;
    const nativeAncestry=preparedNodeId&&preparedNativeNodeId===preparedNodeId
      &&(!ancestorPort||typeof ancestorPort.port_guid==='string'&&ancestorPort.port_guid.length>0
        &&typeof ancestorPort.opening_operation_id==='string'&&ancestorPort.opening_operation_id.length>0)
      &&(!preparedGraphTid||preparedPortReturn||!graphQueryable&&graphContainer
        &&preparedGraphTid.startsWith(workflow.prefix+';Graph;')||nativeGraphElements.filter(e=>getTid(e)===preparedGraphTid
        &&nativeGraphControl(e)?.status==='non_script'&&nativeGraphControl(e).node_id===preparedNodeId).length===1);
    const hiddenPreparedAncestor=memoRead(e=>nativeAncestry
      &&preparedPathMatches&&(preparedWorkflowPath?.some(c=>c.tid===getTid(e)&&c.label===e.textContent.trim())
        ||preparedNavigationNode?.tid===getTid(e)&&preparedNavigationNode.label===e.textContent.trim()&&nativeOverflowNode(e))
      &&getComputedStyle(e).display==='none'&&getComputedStyle(e).visibility==='visible'
      &&getComputedStyle(e).opacity!=='0'&&!e.hasAttribute('hidden')&&!sensitive(e)&&visibleAncestors(e.parentElement)
      &&[...e.querySelectorAll('.maptree-icon-workflow,[class*="bg-vendor-icon-"]')].every(icon=>getComputedStyle(icon).display!=='none'
        &&getComputedStyle(icon).visibility==='visible'&&getComputedStyle(icon).opacity!=='0'&&!icon.hasAttribute('hidden')&&!sensitive(icon)));
    const preparedAncestryObserved=preparedPathMatches&&(!preparedWorkflowPath?.length
      ||preparedWorkflowPath.every(c=>{const e=(tids.get(c.tid)??[])[0];return visible(e)||hiddenPreparedAncestor(e);}));
    // Source validation is data from this exact visible wizard field. Do not
    // infer it from global alerts, tooltip HTML or a hidden wizard card.
    if(wizard.status==='observed' && wizard.stage==='text_import_file') {
      const form=wizardForms[0];
      const owners=(tids.get(wizard.root_tid+';ImportTextFilePreviewWizard;edtFileName')??[])
        .filter(e=>form.contains(e) && visible(e) && !sensitive(e));
      const errors=owners.length===1?select('.x-form-error-msg').filter(e=>owners[0].contains(e) && visible(e) && !sensitive(e)):[];
      // Ext stores the icon message in a non-layout ul/li subtree. Read text
      // only from the verified visible error icon, never interpret its HTML.
      const text=errors.length===1?short((errors[0].textContent??'').slice(0,2000)):'';
      wizard.source_validation=errors.length===1 && text && wizard.controls.btnError?.enabled===true
        ?{status:'observed',root_ref:wizard.root_ref,field:'file_name',field_ref:refOf(owners[0]),message:text}
        :{status:errors.length>1?'ambiguous':'unobserved'};
    }
    let navigationContext={status:'unobserved'};
    let workflowNavigation={status:'unobserved'};
    let pendingWizardOwner={status:'unobserved'};
    let nodeContext={status:'unobserved',opening_verified:false};
    // Long export/package captions can overflow the node breadcrumb itself.
    // This is context text only: gestures still require visible controls and
    // the current native node wizard or exact input0/native input1 opening.
    const javascriptPort=preparedInputPort??preparedOutputPort;
    const hiddenExportNode=e=>(e.querySelectorAll('.bg-vendor-icon-exporttextfile,.bg-vendor-icon-exportexcelfile,.bg-vendor-icon-exportnative').length===1&&(preparedNodeWizard&&['text_export_params','text_export_format','excel_export','lgd_export','done'].includes(wizard.stage)
        ||preparedInputPort?.direction==='input'&&preparedInputPort.port===0&&preparedInputPort.native_index===1
          &&['bg-vendor-icon-exporttextfile','bg-vendor-icon-exportexcelfile'].includes(preparedInputPort.node_icon_class))
      // Restored dense packages often have long captions. Import's node and
      // Settings breadcrumbs overflow too; the native GUID-bound wizard is
      // already verified. Read their context without making hidden controls actionable.
      ||preparedNodeWizard&&['text_import_file','text_import_format','output_mapping','done'].includes(wizard.stage)
        &&e.querySelectorAll('.bg-vendor-icon-importtextfile').length===1
      // JS input0 uses hiddenInputNode's exact native path and known-mode guard below.
      ||preparedOutputPort?.direction==='output'&&!preparedInputPort
        &&javascriptPort.port===0&&javascriptPort.native_index===0
        &&javascriptPort.node_icon_class==='bg-vendor-icon-javascript'
        &&typeof javascriptPort.port_guid==='string'&&javascriptPort.port_guid.length>0
        &&typeof javascriptPort.opening_operation_id==='string'&&javascriptPort.opening_operation_id.length>0
        &&e.querySelectorAll('.bg-vendor-icon-javascript').length===1
      ||preparedInputPort?.direction==='input'&&preparedInputPort.port===0&&preparedInputPort.native_index===2
        &&preparedInputPort.node_icon_class==='bg-vendor-icon-restclient'
        &&typeof preparedInputPort.port_guid==='string'&&preparedInputPort.port_guid.length>0
        &&typeof preparedInputPort.opening_operation_id==='string'&&preparedInputPort.opening_operation_id.length>0
        &&e.querySelectorAll('.bg-vendor-icon-restclient').length===1
      // Show Node can leave the same caption hidden in the node overview.
      // Its exact native navigation binding distinguishes it from the workflow.
      ||wizard.status==='absent'&&preparedNodeId&&preparedGraphTid?.startsWith(workflow?.prefix+';Graph;')
        &&preparedNavigationNode?.tid===getTid(e)&&preparedNavigationNode.label===e.textContent.trim()
        &&e.querySelectorAll('.bg-vendor-icon-javascript,.bg-vendor-icon-crosstab').length===1)
      &&getComputedStyle(e).display==='none'&&getComputedStyle(e).visibility==='visible'
      &&getComputedStyle(e).opacity!=='0'&&!e.hasAttribute('hidden')&&!sensitive(e)
      &&(tids.get(getTid(e))??[]).length===1
      &&e.querySelectorAll('[class*="bg-vendor-icon-"]').length===1
      &&e.textContent.trim().length>0&&(getTid(e)??'').endsWith('>'+e.textContent.trim().replace(/\s/g,'_').replace(/,/g,''));
    if(workflow) {
      // E2E navigation.GetCurrentTabPath: inspect the current tab's visible
      // breadcrumb buttons, not document.title. This is observed context only;
      // proving which graph click opened the wizard requires an action receipt.
      const panels=(tids.get(workflow.prefix+';NavigationBar;NavigationPanel')??[]).filter(e=>visible(e) && !sensitive(e));
      let ownerContext={status:panels.length>1?'ambiguous':'unobserved',opening_verified:false};
      let portContext={status:panels.length>1?'ambiguous':'unobserved',opening_verified:false};
      if(panels.length===1) {
        const prefix=workflow.prefix+';cnrNaviMode;b.s_';
        // A long breadcrumb toolbar hides the output socket as well as Settings.
        // Only a current native opening receipt may supply this overflow context;
        // the visible wizard, full ancestry and actionable Done remain required.
        const boundOutputOverflow=preparedOutputPort?.direction==='output'
          && Number.isInteger(preparedOutputPort.port)&&preparedOutputPort.port>=0&&preparedOutputPort.port<100
          && preparedOutputPort.native_index===preparedOutputPort.port
          && typeof preparedOutputPort.port_guid==='string'&&preparedOutputPort.port_guid.length>0
          && typeof preparedOutputPort.opening_operation_id==='string'&&preparedOutputPort.opening_operation_id.length>0;
        const overflowSocket=e=>boundOutputOverflow&&getComputedStyle(e).display==='none'
          &&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0'&&!e.hasAttribute('hidden')
          &&e.querySelectorAll('.bg-vendor-icon-deriveddatasourceoutputsocketdef,.bg-vendor-icon-outputdatasourcesocketdef,.bg-vendor-icon-datasetoutputsocketdef').length===1
          &&(tids.get(getTid(e)+'>Настройка')??[]).filter(child=>panels[0].contains(child)
            &&child.querySelectorAll('.maptree-icon-wizard').length===1).length===1;
        const overflowOutputFolder=e=>boundOutputOverflow&&(preparedOutputPort.port===0||preparedOutputPort.node_icon_class==='bg-vendor-icon-filterdata'&&preparedOutputPort.port===1
          ||['bg-vendor-icon-partition','bg-vendor-icon-coarseclasses'].includes(preparedOutputPort.node_icon_class)&&[1,2].includes(preparedOutputPort.port)
          // D32b: Ungroup has a second output (computed/seasonal); reopened «Разгруппировка: budget» overflowed its folder.
          ||preparedOutputPort.node_icon_class==='bg-vendor-icon-ungroupdata'&&preparedOutputPort.port===1)
          // D20c: the native opening binds this icon to the node whose output wizard this operation opened (node,
          // port GUID, opening operation). Accept that node's own icon instead of a fixed list of types: reopened
          // Date/time (datereform) and Collapse (columnflipping) with long captions overflowed outside the list.
          &&typeof preparedOutputPort.node_icon_class==='string'&&/^bg-vendor-icon-[a-z0-9_-]{1,128}$/.test(preparedOutputPort.node_icon_class)
          &&getComputedStyle(e).display==='none'&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0'&&!e.hasAttribute('hidden')
          &&e.textContent.trim()==='Выходные порты'&&(getTid(e)??'').endsWith('>Выходные_порты')
          &&e.querySelectorAll('.maptree-icon-modeloutputports').length===1
          &&(tids.get((getTid(e)??'').slice(0,-'>Выходные_порты'.length))??[]).filter(parent=>panels[0].contains(parent)
            &&(visible(parent)||hiddenExportNode(parent)||nativeOverflowNode(parent))&&parent.querySelectorAll('.'+preparedOutputPort.node_icon_class).length===1).length===1;
        const overflowNodeSettings=e=>preparedNodeWizard===true&&getComputedStyle(e).display==='none'
          &&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0'&&!e.hasAttribute('hidden')
          &&e.textContent.trim()==='Настройка'&&(getTid(e)??'').endsWith('>Настройка')
          &&e.querySelectorAll('.maptree-icon-wizard').length===1
          &&(tids.get((getTid(e)??'').slice(0,-'>Настройка'.length))??[]).filter(parent=>panels[0].contains(parent)
            &&(visible(parent)||hiddenExportNode(parent)||nativeOverflowNode(parent))&&parent.querySelectorAll('[class*="bg-vendor-icon-"]').length===1).length===1;
        const crumbs=all.filter(e=>{charge();return preparedAncestryObserved && (getTid(e)??'').startsWith(prefix) && panels[0].contains(e) && !sensitive(e)
          && (visible(e)||hiddenPreparedAncestor(e)||hiddenExportNode(e)||nativeOverflowNode(e)||overflowSocket(e)||overflowOutputFolder(e)||overflowNodeSettings(e)||preparedOutputPort?.direction==='output'&&(getTid(e)??'').endsWith('>Настройка')
            &&e.querySelectorAll('.maptree-icon-wizard').length===1);});
        if(crumbs.length>32)ownerContext.status='bounded';
        else if(crumbs.length) {
          const items=crumbs.map(e=>({ref:refOf(e),tid:getTid(e),label:hiddenPreparedAncestor(e)||hiddenExportNode(e)||nativeOverflowNode(e)||overflowSocket(e)||overflowOutputFolder(e)||overflowNodeSettings(e)?short(e.textContent):textOf(e,true),
            overflow_context:overflowSocket(e),
            wizard_icon:e.querySelectorAll('.maptree-icon-wizard').length===1,
            workflow_icon:e.querySelectorAll('.maptree-icon-workflow').length===1,
            outputs_icon:e.querySelectorAll('.maptree-icon-modeloutputports').length===1,
            output_data_icon:e.querySelectorAll('.bg-vendor-icon-deriveddatasourceoutputsocketdef,.bg-vendor-icon-outputdatasourcesocketdef,.bg-vendor-icon-datasetoutputsocketdef').length===1,
            vendor_icon:e.querySelectorAll('[class*="bg-vendor-icon-"]').length===1}));
          const unique=new Set(items.map(i=>i.tid)).size===items.length;
          const chain=items.every((item,index)=>item.tid.length<=2048 && item.label.length<240
            && (!index || item.tid.startsWith(items[index-1].tid+'>')));
          if(unique&&chain&&Array.isArray(preparedWorkflowPath)&&preparedWorkflowPath.length>0
            &&items.length>=preparedWorkflowPath.length&&items.reduce((n,i)=>n+i.tid.length+i.label.length,0)<=4096
            &&preparedWorkflowPath.every((c,i)=>c.tid===items[i].tid&&c.label===items[i].label)
            &&items[preparedWorkflowPath.length-1].workflow_icon) {
            const target=items[preparedWorkflowPath.length-1];
            workflowNavigation={status:'observed',control_ref:target.ref,control_tid:target.tid,
              path:items.slice(0,preparedWorkflowPath.length).map(({tid,label})=>({tid,label})),
              current_path:items.map(({tid,label})=>({tid,label}))};
          }
          const last=items.at(-1),node=items.at(-2);
          if(items.reduce((size,item)=>size+item.tid.length+item.label.length,0)>4096)ownerContext.status='bounded';
          else if(!unique || !chain)ownerContext.status='ambiguous';
          else if(last.workflow_icon&&!preparedNavigationNode) {
            navigationContext={status:'observed',kind:'workflow',path:items.map(({tid,label})=>({tid,label}))};
          }
          // The deactivation question may precede the visible Settings crumb.
          // The native reader already bound both pending tree components to
          // this exact GUID. Retain the actually rendered node-only path;
          // never infer a wizard owner from its caption alone.
          else if(wizard.status==='absent'&&preparedGraphTid&&preparedNodeId===preparedNativeNodeId
            &&workflowNavigation.status==='observed'&&items.length===preparedWorkflowPath.length+1
            &&last.vendor_icon&&last.tid===preparedPendingWizardNode?.tid&&last.label===preparedPendingWizardNode.label
            &&items.at(-2)?.workflow_icon){
            ownerContext={status:'observed',opening_verified:false,panel_ref:refOf(panels[0]),
              node:{ref:last.ref,tid:last.tid,label:last.label},path:items.map(({ref,tid,label})=>({ref,tid,label}))};
          }
          else if(last.wizard_icon && items.filter(i=>i.wizard_icon).length===1 && node?.output_data_icon && node.label
            && items.at(-3)?.outputs_icon && items.at(-4)?.vendor_icon && items.at(-4)?.label && items.at(-5)?.workflow_icon) {
            const parent=items.at(-4);
            portContext={status:'observed',opening_verified:false,kind:'output_data',panel_ref:refOf(panels[0]),
              ...(node.overflow_context?{overflow_context:{source:'native_opening_bound_toolbar_overflow',
                port_guid:preparedOutputPort.port_guid,native_index:preparedOutputPort.native_index,
                opening_operation_id:preparedOutputPort.opening_operation_id}}:{}),
              node:{ref:parent.ref,tid:parent.tid,label:parent.label},port:{ref:node.ref,tid:node.tid,label:node.label},
              path:items.map(({ref,tid,label})=>({ref,tid,label}))};
          }
          else if(last.wizard_icon && items.filter(i=>i.wizard_icon).length===1 && node?.vendor_icon && node.label && items.at(-3)?.workflow_icon
            &&(preparedWorkflowPath?.length!==5||preparedWorkflowPath.length===items.length-2
              &&preparedWorkflowPath.every((c,i)=>c.tid===items[i].tid&&c.label===items[i].label))) {
            // The node type lets Done recognise Loginom's automatic Join caption.
            const icons=String(crumbs.at(-2).querySelectorAll('[class*="bg-vendor-icon-"]')[0].getAttribute('class')).split(/\s+/)
              .filter(c=>/^bg-vendor-icon-[a-z0-9_-]{1,128}$/.test(c));
            ownerContext={status:'observed',opening_verified:false,panel_ref:refOf(panels[0]),
              node:{ref:node.ref,tid:node.tid,label:node.label,icon:icons.length===1?icons[0]:null},
              path:items.map(({ref,tid,label})=>({ref,tid,label}))};
          }
        }
      }
      if(wizard.status==='observed')wizard.owner_context=ownerContext;
      else if(wizard.status==='absent'&&ownerContext.status==='observed')pendingWizardOwner=ownerContext;
      if(wizard.status==='observed' && wizard.stage==='output_mapping')wizard.port_context=portContext;
    }
    // NW1 binds the complete ancestor path; the root remains depth five.
    const workflowDepth=preparedWorkflowPath?.length||5;
    // Node overview is distinct from workflow and port/wizard navigation.
    if(workflow && wizard.status==='absent') {
      const panelTid=workflow.prefix+';NavigationBar;NavigationPanel',panels=tids.get(panelTid)??[];
      const prefix=workflow.prefix+';cnrNaviMode;b.s_';
      const inside=(e,parent)=>{
        const r=boxOf(e),p=boxOf(parent),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
        return visible(e)&&!sensitive(e)&&[r.x,r.y,r.width,r.height,p.x,p.y,p.width,p.height,vw,vh].every(Number.isFinite)
          &&r.x>=0&&r.y>=0&&r.x+r.width<=vw&&r.y+r.height<=vh
          &&r.x>=p.x&&r.y>=p.y&&r.x+r.width<=p.x+p.width&&r.y+r.height<=p.y+p.height;
      };
      if(panels.length>1)nodeContext.status='ambiguous';
      else if(panels.length===1&&inside(panels[0],panels[0])) {
        const panel=panels[0],crumbs=all.filter(e=>{charge();return panel.contains(e)&&/;cnrNaviMode;b\.s_/.test(getTid(e)??'');});
        if(crumbs.length>32)nodeContext.status='bounded';
        else if(preparedAncestryObserved&&crumbs.length===workflowDepth+1&&crumbs.every((e,i)=>(inside(e,panel)||hiddenPreparedAncestor(e)||i===workflowDepth&&hiddenExportNode(e))&&(getTid(e)??'').startsWith(prefix))) {
          const items=crumbs.map(e=>({ref:refOf(e),tid:getTid(e),label:hiddenExportNode(e)||hiddenPreparedAncestor(e)?short(e.textContent):textOf(e,true)}));
          const unique=new Set(items.map(i=>i.tid)).size===items.length;
          const bounded=items.every(i=>i.tid.length<=2048&&i.label.length<240)&&items.reduce((n,i)=>n+i.tid.length+i.label.length,0)<=4096;
          const chain=items.every((i,n)=>i.tid.slice(prefix.length).split('>').length===n+1&&(!n||i.tid.startsWith(items[n-1].tid+'>')));
          const format=s=>s.replace(/\s/g,'_').replace(/,/g,'');
          const node=items[workflowDepth];
          const graphPrefix=workflow.prefix+';Graph;';
          const nativeKey=preparedNodeId&&preparedGraphTid?.startsWith(graphPrefix)?preparedGraphTid.slice(graphPrefix.length):null;
          const exact=items[0].tid===prefix+'Сервер'&&items[1].label==='Пакеты'&&items.slice(2).every(i=>i.label)
            &&(node.tid===items[workflowDepth-1].tid+'>'+(nativeKey??format(node.label))
              ||preparedNodeId&&preparedNavigationNode?.tid===node.tid&&preparedNavigationNode.label===node.label);
          const icon=(e,selector)=>{const found=e.querySelectorAll(selector);charge();return found.length===1&&(inside(found[0],e)||hiddenPreparedAncestor(e)||e===crumbs[workflowDepth]&&hiddenExportNode(e));};
          const icons=icon(crumbs[workflowDepth-1],'.maptree-icon-workflow')&&icon(crumbs[workflowDepth],'[class*="bg-vendor-icon-"]');
          if(!bounded)nodeContext.status='bounded';
          else if(!unique||!chain)nodeContext.status='ambiguous';
          else if(exact&&icons)nodeContext={status:'observed',kind:'node',opening_verified:false,panel_ref:refOf(panel),
            node:{ref:node.ref,tid:node.tid,label:node.label},path:items};
        }
      }
    }
    if(wizard.status==='observed' && wizard.stage==='input_mapping'
      && (tids.get(wizard.root_tid+';TuneDataSourceMappingWizard;btnAddMappingColumn')??[]).some(e=>wizardForms[0].contains(e)&&visible(e))) {
      const context={status:'unobserved',direction:'input',port_key:null,port_index:null,
        source_identity_verified:false,opening_verified:false};
      wizard.input_port_context=context;
      const panelTid=workflow.prefix+';NavigationBar;NavigationPanel',panels=tids.get(panelTid)??[];
      const prefix=workflow.prefix+';cnrNaviMode;b.s_';
      const inside=(e,parent)=>{
        const r=boxOf(e),p=boxOf(parent),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
        return visible(e)&&!sensitive(e)&&[r.x,r.y,r.width,r.height,p.x,p.y,p.width,p.height,vw,vh].every(Number.isFinite)
          &&r.x>=0&&r.y>=0&&r.x+r.width<=vw&&r.y+r.height<=vh
          &&r.x>=p.x&&r.y>=p.y&&r.x+r.width<=p.x+p.width&&r.y+r.height<=p.y+p.height;
      };
      if(panels.length>1)context.status='ambiguous';
      else if(panels.length===1&&inside(panels[0],panels[0])) {
        const panel=panels[0],crumbs=all.filter(e=>{charge();return panel.contains(e)&&/;cnrNaviMode;b\.s_/.test(getTid(e)??'');});
        // D20b: the native opening binds this icon class to the node whose input wizard this operation opened
        // (node GUID, port GUID, opening operation). Accept that node's own icon for every single-input type
        // instead of a list of known types; a crumb with any other icon still leaves the context unobserved.
        const openedInputIcon=preparedInputPort?.direction==='input'&&typeof preparedInputPort.node_icon_class==='string'
          &&/^bg-vendor-icon-[a-z0-9_-]{1,128}$/.test(preparedInputPort.node_icon_class)?preparedInputPort.node_icon_class:null;
        const singleInputOverflow=!!openedInputIcon&&preparedInputPort.port===0&&preparedInputPort.native_index===0
          &&typeof preparedInputPort.port_guid==='string'&&preparedInputPort.port_guid.length>0
          &&typeof preparedInputPort.opening_operation_id==='string'&&preparedInputPort.opening_operation_id.length>0
          &&crumbs.length===workflowDepth+4&&crumbs[workflowDepth].querySelectorAll('.'+openedInputIcon).length===1;
        const hiddenInputNode=e=>singleInputOverflow&&inputOverflowOwner(e)
          &&(!globalThis.bg?.app?.ModelNodeTreeNode||nativeOverflowNode(e))
          &&getComputedStyle(e).display==='none'&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0'
          &&!e.hasAttribute('hidden')&&!sensitive(e)&&(tids.get(getTid(e))??[]).length===1
          &&e.querySelectorAll('[class*="bg-vendor-icon-"]').length===1
          &&e.textContent.trim().length>0&&(getTid(e)??'').endsWith('>'+e.textContent.trim().replace(/\s/g,'_').replace(/,/g,''));
        const joinInputOverflow=preparedInputPort?.direction==='input'&&[0,1].includes(preparedInputPort.port)
          &&preparedInputPort.native_index===preparedInputPort.port&&['bg-vendor-icon-joindata','bg-vendor-icon-ungroupdata'].includes(preparedInputPort.node_icon_class)
          &&crumbs.length===workflowDepth+4&&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-joindata,.bg-vendor-icon-ungroupdata').length===1;
        const colUnionInputOverflow=preparedInputPort?.direction==='input'&&[0,1,2].includes(preparedInputPort.port)
          &&preparedInputPort.native_index===preparedInputPort.port&&preparedInputPort.node_icon_class==='bg-vendor-icon-coluniondata'
          &&typeof preparedInputPort.port_guid==='string'&&preparedInputPort.port_guid.length>0
          &&typeof preparedInputPort.opening_operation_id==='string'&&preparedInputPort.opening_operation_id.length>0
          &&crumbs.length===workflowDepth+4&&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-coluniondata').length===1;
        const restInputOverflow=preparedInputPort?.direction==='input'&&preparedInputPort.port===0
          &&preparedInputPort.native_index===2&&preparedInputPort.node_icon_class==='bg-vendor-icon-restclient'
          &&typeof preparedInputPort.port_guid==='string'&&preparedInputPort.port_guid.length>0
          &&typeof preparedInputPort.opening_operation_id==='string'&&preparedInputPort.opening_operation_id.length>0
          &&crumbs.length===workflowDepth+4&&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-restclient').length===1;
        if(crumbs.length>32)context.status='bounded';
        else if(preparedAncestryObserved&&crumbs.length===workflowDepth+4&&crumbs.every((e,i)=>(inside(e,panel)||hiddenPreparedAncestor(e)||i===workflowDepth&&(hiddenExportNode(e)||hiddenInputNode(e))||(i>=workflowDepth+2||i===workflowDepth+1&&(crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-uniondata,.bg-vendor-icon-enrichdata').length===1
              ||singleInputOverflow||joinInputOverflow||colUnionInputOverflow||restInputOverflow
              ||preparedInputPort?.port===0&&preparedInputPort.native_index===1&&(crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-exporttextfile').length===1||preparedInputPort.node_icon_class==='bg-vendor-icon-exportexcelfile'&&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-exportexcelfile').length===1)))&&preparedInputPort?.direction==='input'&&!sensitive(e))&&(getTid(e)??'').startsWith(prefix))) {
          // Ext may hide the final input/wizard breadcrumbs in the overflow menu.
          // Join input roles have fixed captions; retain the native port and node icon binding.
          const hiddenCaption=(e,i)=>preparedInputPort?.direction==='input'&&!visible(e)
            &&(i===workflowDepth&&(hiddenExportNode(e)||hiddenInputNode(e))||i===workflowDepth+1&&e.textContent.trim()==='Входные порты'&&e.querySelectorAll('.maptree-icon-modelinputports').length===1
              &&(crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-uniondata,.bg-vendor-icon-enrichdata').length===1
              ||singleInputOverflow||joinInputOverflow||colUnionInputOverflow||restInputOverflow
              ||preparedInputPort?.port===0&&preparedInputPort.native_index===1&&(crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-exporttextfile').length===1||preparedInputPort.node_icon_class==='bg-vendor-icon-exportexcelfile'&&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-exportexcelfile').length===1))
              ||i===workflowDepth+3&&e.textContent.trim()==='Настройка'||i===workflowDepth+2&&(e.textContent.trim()==='Входной источник данных'
              ||preparedInputPort.port===0&&e.textContent.trim()==='Источник данных'
              ||preparedInputPort.port===0&&preparedInputPort.native_index===2&&e.textContent.trim()==='Источник данных запроса'
                &&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-restclient').length===1
              ||(preparedInputPort.port===0&&e.textContent.trim()==='Главная таблица'
                ||preparedInputPort.port===1&&e.textContent.trim()==='Присоединяемая таблица')
                &&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-joindata').length===1
              ||(preparedInputPort.port===0&&e.textContent.trim()==='Разгруппируемые данные'
                ||preparedInputPort.port===1&&e.textContent.trim()==='Данные для расчета долей')
                &&preparedInputPort.native_index===preparedInputPort.port&&preparedInputPort.node_icon_class==='bg-vendor-icon-ungroupdata'
                &&typeof preparedInputPort.port_guid==='string'&&preparedInputPort.port_guid.length>0
                &&typeof preparedInputPort.opening_operation_id==='string'&&preparedInputPort.opening_operation_id.length>0
                &&crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-ungroupdata').length===1
              // Union can also overflow its input folder and main table.
              ||preparedInputPort.port===0&&e.textContent.trim()==='Главная таблица'
                &&(crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-uniondata,.bg-vendor-icon-enrichdata').length===1||colUnionInputOverflow)
              // The first appended Union input has no number; later ones do.
              ||(preparedInputPort.port===1&&e.textContent.trim()==='Присоединяемая таблица'
                ||preparedInputPort.port>=1&&e.textContent.trim()==='Присоединяемая таблица '+preparedInputPort.port)
                &&(crumbs[workflowDepth].querySelectorAll('.bg-vendor-icon-uniondata,.bg-vendor-icon-enrichdata').length===1||colUnionInputOverflow)));
          const items=crumbs.map((e,i)=>({ref:refOf(e),tid:getTid(e),label:hiddenPreparedAncestor(e)||hiddenCaption(e,i)?e.textContent.trim():textOf(e,true)}));
          const unique=new Set(items.map(i=>i.tid)).size===items.length;
          const bounded=items.every(i=>i.tid.length<=2048&&i.label.length<240)&&items.reduce((n,i)=>n+i.tid.length+i.label.length,0)<=4096;
          const chain=items.every((i,n)=>i.tid.slice(prefix.length).split('>').length===n+1&&(!n||i.tid.startsWith(items[n-1].tid+'>')));
          const format=s=>s.replace(/\s/g,'_').replace(/,/g,'');
          const node=items[workflowDepth],folder=items[workflowDepth+1],port=items[workflowDepth+2],last=items[workflowDepth+3];
          const exact=items[0].tid===prefix+'Сервер'&&items[1].label==='Пакеты'
            &&node.label&&folder.label==='Входные порты'&&port.label&&last.label==='Настройка'
            &&folder.tid===node.tid+'>Входные_порты'&&port.tid===folder.tid+'>'+format(port.label)
            &&last.tid===port.tid+'>Настройка';
          const iconCount=(e,selector)=>{const found=e.querySelectorAll(selector);charge();return found.length===1
            &&(inside(found[0],e)||hiddenPreparedAncestor(e)
              ||e===crumbs[workflowDepth]&&(hiddenExportNode(e)||hiddenInputNode(e))||e===crumbs[workflowDepth+3]&&preparedInputPort?.direction==='input')?1:0;};
          const icons=iconCount(crumbs[workflowDepth-1],'.maptree-icon-workflow')===1
            &&iconCount(crumbs[workflowDepth],'[class*="bg-vendor-icon-"]')===1
            &&iconCount(crumbs[workflowDepth+3],'.maptree-icon-wizard')===1;
          if(!bounded)context.status='bounded';
          else if(!unique||!chain)context.status='ambiguous';
          else if(exact&&icons)Object.assign(context,{status:'observed',panel_ref:refOf(panel),node:{ref:node.ref,tid:node.tid,label:node.label},
            node_path:items.slice(0,workflowDepth+1),port_display_label:port.label,port_ref:port.ref,port_path:items.slice(0,workflowDepth+3),path:items});
        }
      }
    }

    if(wizard.status==='observed' && wizard.stage==='grouping') {
      // E2E sGroupData and live GroupDataWizard: a flat sequence of TABLE
      // records carries section headers and explicit section-end summaries.
      // This is rendered configuration, never source identity or full coverage.
      const base=wizard.root_tid+';GroupDataWizard;',gridTid=base+'grdUsedFields;tbl';
      const grouping={status:'unobserved',keys:[],measures:[],complete:false,
        source_identity_verified:false,settings_applied:false,aggregation_settings_verified:false,
        definition_coverage:{status:'partial'},reason:'grouping_region_required'};
      wizard.grouping=grouping;
      // Available fields are selectable before either used-field section has
      // been configured. Bind each control to its exact wizard-owned grid/row;
      // this does not establish complete source schema or applied settings.
      grouping.available_fields=[];
      const availableTid=base+'grdDataFields;tbl',availableGrids=[...wizardForms[0].querySelectorAll('[data-tid$=";GroupDataWizard;grdDataFields;tbl"]')].filter(e=>{charge();return getTid(e)===availableTid && visible(e);});
      if(!discoverRoots && availableGrids.length===1 && wizardForms[0].contains(availableGrids[0])) {
        const available=availableGrids[0],types={dtInteger:'integer',dtFloat:'real',dtString:'string',dtBoolean:'boolean',dtDateTime:'datetime',dtVariant:'variant'};
        const cells=all.filter(e=>{charge();return (getTid(e)??'').startsWith(base+'colDisplayName_') && available.contains(e) && visible(e) && !sensitive(e);});
        if(cells.length<=64)for(const cell of cells) {
          const tid=getTid(cell),key=tid.slice((base+'colDisplayName_').length),row=cell.closest('table.x-grid-item');
          const peers=tids.get(tid)??[],index=row?.getAttribute('data-recordindex'),label=textOf(cell);
          const icons=[...cell.querySelectorAll('[class*="bg-TBGDataType-"]')];charge();
          const kinds=icons.length===1 && visible(icons[0])?Object.entries(types).filter(([css])=>icons[0].classList.contains('bg-TBGDataType-'+css)):[];
          if(peers.length!==1 || !row || row.closest('[data-tid$=";tbl"]')!==available
            || !available.getAttribute('id') || row.getAttribute('data-boundview')!==available.getAttribute('id')
            || !/^(0|[1-9][0-9]*)$/.test(index??'') || cell.closest('.x-grid-row-summary')
            || !key || key.length>128 || key.includes(';') || !label || label.length>=240
            || label==='[outside selected root]' || kinds.length!==1)continue;
          grouping.available_fields.push({field_key:key,label,input_type:kinds[0][1],cell_ref:refOf(cell),row_ref:refOf(row),
            grid_ref:refOf(available),record_index:Number(index),selected:row.classList.contains('x-grid-item-selected'),source_identity_verified:false});
        }
      }
      const grids=tids.get(gridTid)??[];
      if(!discoverRoots && grids.length===1 && wizardForms[0].contains(grids[0])
        && (!requestedRoot || requestedRoot===grids[0] || requestedRoot.contains(grids[0]))) {
        const grid=grids[0],containers=[...grid.querySelectorAll('.x-grid-item-container')];charge();
        const inside=(e,parent)=>{
          const b=boxOf(e),p=boxOf(parent),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
          return visible(e) && !sensitive(e) && [b.x,b.y,b.width,b.height,p.x,p.y,p.width,p.height,vw,vh].every(Number.isFinite)
            && b.x>=0 && b.y>=0 && b.x+b.width<=vw && b.y+b.height<=vh
            // Live Ext table borders extend exactly 1/64 CSS px beyond the
            // container's right edge. No tolerance applies to viewport edges.
            && b.x>=p.x && b.y>=p.y && b.x+b.width<=p.x+p.width+1/64 && b.y+b.height<=p.y+p.height;
        };
        const noEditors=![...wizardForms[0].querySelectorAll('[data-tid]')].some(e=>{
          charge();const tid=getTid(e)??'';
          return visible(e) && (tid.startsWith(wizard.root_tid+';FactorEditDialog') || tid.startsWith(gridTid+';celleditor'));
        });
        grouping.reason='grouping_structure_unverifiable';
        if(containers.length===1 && inside(grid,grid) && inside(containers[0],grid) && noEditors
          && !select('.bg-mask-message,.x-mask-msg').some(visible)) {
          const container=containers[0],rows=[...container.children];charge();
          const allRows=[...grid.querySelectorAll('table.x-grid-item')];charge();
          const types={dtInteger:'integer',dtFloat:'real',dtString:'string',dtBoolean:'boolean',dtDateTime:'datetime',dtVariant:'variant'};
          let section=null,sectionIndex=-1,closed=true,valid=rows.length>0 && rows.length<=8
            && rows.length===allRows.length && rows.every(e=>allRows.includes(e))
            && [...grid.children].every(e=>e===container || !visible(e));
          const keys=[],measures=[],seen=new Set(),sections=[];
          for(const [index,row] of rows.entries()) {
            charge();if(!valid)break;
            const bodyId=grid.getAttribute('id');
            const headers=[...row.querySelectorAll('.x-grid-group-hd')];charge();
            const dataRows=[...row.querySelectorAll('tr.x-grid-row')];charge();
            const summaries=[...row.querySelectorAll('tr.x-grid-row-summary')];charge();
            const rowParts=[...row.querySelectorAll('tr')];charge();
            const expectedParts=[...headers.map(e=>e.closest('tr')),...dataRows,...summaries];
            if(row.parentElement!==container || !row.matches('table.x-grid-item') || !inside(row,container)
              || row.getAttribute('data-recordindex')!==String(index) || !bodyId || row.getAttribute('data-boundview')!==bodyId
              || headers.length>1 || dataRows.length!==1 || summaries.length>1 || rowParts.length!==expectedParts.length
              || rowParts.some((part,i)=>part!==expectedParts[i])){valid=false;break;}
            if(headers.length===1) {
              const header=headers[0],next=sectionIndex+1,id=next===0?'6':next===1?'7':null;
              if(!closed || !id || getTid(header)!==gridTid+';GroupHeader;'+id || header.getAttribute('data-groupname')!==id
                || (tids.get(getTid(header))??[]).length!==1
                || !header.classList.contains('x-grid-group-hd-not-collapsible') || !inside(header,row)
                || textOf(header,true)!==(next===0?'Группа':'Показатели')){valid=false;break;}
              sectionIndex=next;section=next===0?'group':'measure';closed=false;
              sections.push({role:section,header_ref:refOf(header)});
            }
            if(closed || !section){valid=false;break;}
            const cells=all.filter(e=>{charge();return dataRows[0].contains(e) && (getTid(e)??'').startsWith(base+'colUsedFields_');});
            if(cells.length!==1 || !inside(cells[0],row)){valid=false;break;}
            const cell=cells[0],fieldKey=getTid(cell).slice((base+'colUsedFields_').length),text=textOf(cell,true);
            const peers=(tids.get(getTid(cell))??[]).filter(e=>!(e.closest('.x-grid-row-summary') && e.closest('table')===row && textOf(e,true)===''));
            const icons=[...cell.querySelectorAll('[class*="bg-TBGDataType-"]')];charge();
            const observedTypes=icons.length===1 && visible(icons[0])?Object.entries(types).filter(([css])=>icons[0].classList.contains('bg-TBGDataType-'+css)):[];
            if(!fieldKey || fieldKey.length>128 || fieldKey.includes(';') || seen.has(fieldKey) || peers.length!==1
              || !text || text.length>=240 || sensitive(cell) || observedTypes.length!==1){valid=false;break;}
            const aggregate=section==='measure'?/^(.*) \((Сумма|Количество)\)$/.exec(text):null;
            if(section==='measure' && (!aggregate || !aggregate[1] || aggregate[1].length>=240)){valid=false;break;}
            const field={field_key:fieldKey,label:aggregate?aggregate[1]:text,input_type:observedTypes[0][1],
              row_ref:refOf(row),cell_ref:refOf(cell),section_ref:sections.at(-1).header_ref,
              rendered_text:text,source_identity_verified:false};
            if(section==='measure')field.aggregations=[aggregate[2]==='Сумма'?'sum':'count'];
            (section==='group'?keys:measures).push(field);seen.add(fieldKey);
            if(summaries.length) {
              const expected=base+'colUsedFields;SummaryRow-'+sectionIndex;
              const ends=[...summaries[0].querySelectorAll('[data-tid]')].filter(e=>{charge();return getTid(e)===expected || getTid(e)===getTid(cell);});
              if(ends.length!==1 || textOf(ends[0],true)!=='' || !inside(summaries[0],row) || !inside(ends[0],row)){valid=false;break;}
              closed=true;
            }
          }
          if(valid && closed && sectionIndex===1 && keys.length && measures.length)Object.assign(grouping,
            {status:'rendered_grouping_rows',keys,measures,sections,reason:'rendered_rows_only',grid_ref:refOf(grid),container_ref:refOf(container)});
          if(grouping.status==='rendered_grouping_rows') {
            const bounds=e=>({top:e.scrollTop,left:e.scrollLeft,height:e.clientHeight,width:e.clientWidth,
              scroll_height:e.scrollHeight,scroll_width:e.scrollWidth});
            const gridBounds=bounds(grid),containerBounds=bounds(container);
            const noOverflow=b=>Object.values(b).every(Number.isFinite) && b.top===0 && b.left===0
              && b.height>0 && b.width>0 && b.scroll_height===b.height && b.scroll_width===b.width;
            const transform=globalThis.getComputedStyle(container).transform;
            const atOrigin=['none','matrix(1, 0, 0, 1, 0, 0)','matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)'].includes(transform);
            const extras=[...grid.children].filter(e=>e!==container);
            // Exact observed Ext sentinel only; hidden row/spacer payload is
            // not evidence that the complete list has been rendered.
            const sentinel=extras.length<=1 && extras.every(e=>e.tagName==='DIV'
              && e.children.length===0 && !getTid(e) && globalThis.getComputedStyle(e).display==='none'
              && e.getAttribute('role')==='presentation' && e.style.width==='1px' && e.style.height==='1px');
            const controls=[...grid.querySelectorAll('input,textarea,select')];charge();
            if(noOverflow(gridBounds) && noOverflow(containerBounds) && atOrigin && sentinel && controls.length===0) {
              grouping.definition_coverage={status:'complete_rendered_used_fields',source_identity_verified:false,
                row_count:rows.length,first_index:0,last_index:rows.length-1,
                first_row_ref:refOf(rows[0]),last_row_ref:refOf(rows.at(-1)),grid_bounds:gridBounds,container_bounds:containerBounds,
                sections:sections.map(s=>({role:s.role,header_ref:s.header_ref,
                  row_count:(s.role==='group'?keys:measures).length})),
                unfiltered_scope:'used_fields_only',available_fields_filter_applies:false,
                no_scroll_remainder:true,container_at_origin:true,no_editors:true};
            }
          }

        }
      }
    }
    if(wizard.status==='observed' && ['grouping','datatovar'].includes(wizard.stage)) {
      const dialogTid=wizard.root_tid+';FactorEditDialog',dialogs=tids.get(dialogTid)??[];
      const factor={status:'unobserved',opening_verified:false,settings_applied:false,
        source_identity_verified:false,aggregation_settings_verified:false,options:[]};
      wizard.factor_editor=factor;
      const fullyVisible=e=>{
        const b=boxOf(e);
        return visible(e) && !sensitive(e) && [b.x,b.y,b.width,b.height].every(Number.isFinite)
          && b.x>=0 && b.y>=0 && b.x+b.width<=globalThis.innerWidth && b.y+b.height<=globalThis.innerHeight;
      };
      if(!discoverRoots && dialogs.length===1 && fullyVisible(dialogs[0])
        && (!requestedRoot || requestedRoot===dialogs[0] || requestedRoot.contains(dialogs[0]))) {
        const dialog=dialogs[0],groupTid=dialogTid+';grpFactors',groups=tids.get(groupTid)??[];
        const definitions=[['gdSum','sum','Сумма'],['gdCount','count','Количество'],['gdMin','min','Минимум'],
          ['gdMax','max','Максимум'],['gdAvg','average','Среднее'],['gdMedian','median','Медиана'],['gdMode','mode','Мода'],
          ['gdStdDev','standard_deviation','Стандартное откл.'],['gdUniqueCount','unique_count','Кол-во уникальных'],
          ['gdNullCount','null_count','Кол-во пропусков'],['gdFirst','first','Первый'],['gdLast','last','Последний'],
          ['gdOnly','only','Единственный'],['gdConcat','concat','Список']];
        const owners=[...dialog.querySelectorAll('.x-form-type-checkbox')].filter(e=>(getTid(e)??'').startsWith(groupTid+';') || groups.length===1 && groups[0].contains(e));
        let valid=groups.length===1 && dialog.contains(groups[0]) && fullyVisible(groups[0]) && owners.length===14;
        const options=[];
        for(const [index,[iconName,aggregation,label]] of definitions.entries()) {
          if(!valid)break;charge();
          const tid=groupTid+';chb'+(index?'-'+index:'');const matches=tids.get(tid)??[];
          if(matches.length!==1){valid=false;break;}
          const owner=matches[0],displays=tids.get(tid+';DisplayEl')??[],inputs=tids.get(tid+';InputEl')??[];
          const b=boxOf(owner),g=boxOf(groups[0]);
          const labels=[...owner.querySelectorAll('.x-form-cb-label')],icons=[...owner.querySelectorAll('[class*="bg-TBGGroupDataFunction-"]')];charge();
          if(!owners.includes(owner) || !groups[0].contains(owner) || !fullyVisible(owner)
            || b.x<g.x || b.y<g.y || b.x+b.width>g.x+g.width || b.y+b.height>g.y+g.height
            || displays.length!==1 || inputs.length!==1 || !owner.contains(displays[0]) || !owner.contains(inputs[0])
            || !fullyVisible(displays[0]) || inputs[0].getAttribute('role')!=='checkbox'
            || labels.length!==1 || !fullyVisible(labels[0]) || textOf(labels[0],true)!==label
            || icons.length!==1 || !fullyVisible(icons[0]) || !icons[0].classList.contains('bg-TBGGroupDataFunction-'+iconName)
            || definitions.filter(([name])=>icons[0].classList.contains('bg-TBGGroupDataFunction-'+name)).length!==1) {valid=false;break;}
          options.push({aggregation,label,owner_ref:refOf(owner),display_ref:refOf(displays[0]),
            checked:owner.classList.contains('x-form-cb-checked'),enabled:enabled(owner),state_source:'ext_owner_class'});
        }
        const factorPage=wizard.stage==='datatovar'?'DataToVariablesWizard':'GroupDataWizard';
        const gridTid=wizard.root_tid+';'+factorPage+';grdUsedFields;tbl',grids=tids.get(gridTid)??[];
        let selected=null;
        if(grids.length===1 && wizardForms[0].contains(grids[0])) {
          const rows=[...grids[0].querySelectorAll('table.x-grid-item-selected')];charge();
          if(rows.length===1 && fullyVisible(rows[0]) && rows[0].getAttribute('data-boundview')===grids[0].getAttribute('id')) {
            const prefix=wizard.root_tid+';'+factorPage+';colUsedFields_';
            const cells=[...rows[0].querySelectorAll('[data-tid]')].filter(e=>!e.closest('.x-grid-row-summary') && (getTid(e)??'').startsWith(prefix));
            // The dialog is a portal sibling; a scoped dialog read does not
            // include the selected grid cell in tids. Check exact native DOM
            // uniqueness with a bounded query, not metadata issuance.
            const exactCells=cells.length===1?[...document.querySelectorAll('[data-tid='+JSON.stringify(getTid(cells[0]))+']')].filter(e=>{
              charge();return !(e.closest('.x-grid-row-summary') && e.closest('table')===rows[0] && fullyVisible(e) && textOf(e,true)==='');
            }):[];charge();
            if(cells.length===1 && fullyVisible(cells[0]) && exactCells.length===1 && exactCells[0]===cells[0]) {
              const key=getTid(cells[0]).slice(prefix.length),index=rows[0].getAttribute('data-recordindex');
              if(key && !key.includes(';') && /^[0-9]+$/.test(index??''))selected={status:'rendered_selected',
                field_key:key,row_ref:refOf(rows[0]),cell_ref:refOf(cells[0]),record_index:Number(index),opening_verified:false};
            }
          }
        }
        if(valid && selected)Object.assign(factor,{status:'rendered_factor_options',dialog_ref:refOf(dialog),
          dialog_tid:dialogTid,group_ref:refOf(groups[0]),selected_field:selected,options,
          definition_coverage:{status:'complete_rendered_options',count:14},count_includes_null_records:true});
      }
    }
    scanStage='output_definitions';
    const factorLoadingsMapping=factorWizard&&wizard.stage==='binning_ranges_mapping';
    let wideTextOutputGrid=null;
    if(wizard.status==='observed' && (['output_mapping','input_mapping','field_parameters'].includes(wizard.stage)||factorLoadingsMapping)) {
      const reform=wizard.stage==='field_parameters',columnsKey=reform?'reform_columns':'output_columns';
      const mappingForms=[...[1,2,3,4].map(port=>'DerivedDataSourceMappingEngineOutputPortWizard-'+port),'ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','TuneDataSourceMappingWizard','TuneDataSourceInputPortWizard'].filter(name=>
        (tids.get(wizard.root_tid+';'+name+';'+(name==='TuneDataSourceInputPortWizard'?'grdTargetColumns':'btnAddMappingColumn'))??[]).filter(visible).length===1);
      const base=wizard.root_tid+';'+(reform?'ReformColumnsWizard':mappingForms.length===1?mappingForms[0]:'__unobserved__')+';';
      const cells=all.filter(e=>{charge();return (getTid(e)??'').startsWith(base+'colName_') && wizardForms[0].contains(e)
        && visible(e) && !sensitive(e) && !e.closest('.x-grid-row-summary');});
      if(cells.length) {
        const rowLimit=mappingPage && !reform?1000:64;
        wizard[columnsKey]={status:cells.length>rowLimit?'bounded':'rendered_rows',complete:false,settings_applied:false,fields:[]};
        if(cells.length<=rowLimit) {
          const keys=cells.map(e=>getTid(e).slice((base+'colName_').length));
          wizard[columnsKey].fields=cells.map((cell,index)=>{
            const key=keys[index],row=cell.closest('table');
            const labels=(tids.get(base+'colDisplayName_'+key)??[]).filter(e=>row && e.closest('table')===row && !e.closest('.x-grid-row-summary') && visible(e) && !sensitive(e));
            const name=textOf(cell,true),label=labels.length===1?verbatimTextOf(labels[0]):'';
            const icons=labels.length===1?[...labels[0].querySelectorAll('[class*="bg-TBGDataType-dt"]')]:[];
            const types=Object.entries({String:'string',Integer:'integer',Float:'real',Boolean:'boolean',DateTime:'datetime',Variant:'variant'})
              .filter(([kind])=>icons.length===1 && icons[0].classList.contains('bg-TBGDataType-dt'+kind));
            if(keys.filter(k=>k===key).length!==1 || labels.length!==1 || types.length!==1 || !name || name.length>=240 || label.length>=240)
              return {status:'ambiguous',field_key:key.slice(0,240)};
            const extras=Object.fromEntries(Object.entries({data_kind:'colDataKind_',usage:wizard.stage==='input_mapping'?'colUsageType_':'colDefaultUsageType_',...(reform?{caching:'colCachingMethod_'}:{})}).map(([name,prefix])=>{
              const cells=(tids.get(base+prefix+key)??[]).filter(e=>e.closest('table')===row && !e.closest('.x-grid-row-summary') && visible(e) && !sensitive(e));
              const text=cells.length===1?textOf(cells[0],true):null;return [name,text && text.length<240?text:null];
            }));
            const sources=(tids.get(base+'colSourceDisplayName_'+key)??[]).filter(e=>e.closest('table')===row && !e.closest('.x-grid-row-summary') && visible(e) && !sensitive(e));
            let source={status:sources.length>1?'ambiguous':'unobserved',identity_verified:false};
            if(sources.length===1) {
              const cell=sources[0],label=textOf(cell,true),icons=[...cell.querySelectorAll('[class*="bg-TBGDataType-dt"]')];
              const nulls=cell.querySelectorAll('.bg-cell-null-value').length;
              const types=Object.entries({String:'string',Integer:'integer',Float:'real',Boolean:'boolean',DateTime:'datetime',Variant:'variant'})
                .filter(([kind])=>icons.length===1 && icons[0].classList.contains('bg-TBGDataType-dt'+kind));
              source={status:!label && nulls===1 && !icons.length?'unmapped':label && label.length<240 && !nulls && types.length===1?'rendered_source':'ambiguous',identity_verified:false,cell_ref:refOf(cell)};
              if(source.status==='rendered_source'){source.label=label;source.type=types[0][1];}
            }
            let excluded=null;
            if(reform) {
              const cells=(tids.get(base+'colExcluded_'+key)??[]).filter(e=>e.closest('table')===row && !e.closest('.x-grid-row-summary') && visible(e) && !sensitive(e));
              const checks=cells.length===1?[...cells[0].querySelectorAll('.x-grid-checkcolumn')]:[];
              if(checks.length===1)excluded=checks[0].classList.contains('x-grid-checkcolumn-checked');
            }
            return {status:'observed',name,label,type:types[0][1],...extras,...(reform?{excluded}:{source}),selected:row.classList.contains('x-grid-item-selected'),name_ref:refOf(cell),label_ref:refOf(labels[0]),row_ref:refOf(row)};
          });
        }
      }
    }
    if(wizard.output_columns) {
      let coverage={status:'partial',source_identity_verified:false};
      const forms=['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','TuneDataSourceMappingWizard','TuneDataSourceInputPortWizard',...(factorWizard?['DerivedDataSourceMappingEngineOutputPortWizard-1']:[])].filter(name=>
        (tids.get(wizard.root_tid+';'+name+';'+(name==='TuneDataSourceInputPortWizard'?'grdTargetColumns':'btnAddMappingColumn'))??[]).filter(e=>wizardForms[0].contains(e) && visible(e) && !sensitive(e)).length===1);
      const base=wizard.root_tid+';'+(forms.length===1?forms[0]:'__unobserved__')+';';
      const unique=key=>{const es=tids.get(base+key)??[];return es.length===1 && wizardForms[0].contains(es[0])
        && visible(es[0]) && !sensitive(es[0])?es[0]:null;};
      const body=unique('grdTargetColumns;tbl'),filter=unique('TargetFilter'),tableMode=unique('rbTable'),linksMode=unique('rbLinks');
      const roleGrid=forms[0]==='TuneDataSourceInputPortWizard';
      const auto=unique('btnAutoSyncThroughColumns');
      const boundId=body?.getAttribute('id');
      const textOutput=preparedNodeWizard && wizard.stage==='output_mapping' && forms[0]==='ColumnsMappingEngineOutputPortWizard';
      const view=definitionPrefix&&(mappingPage||textOutput)&&boundId?globalThis.Ext?.getCmp?.(boundId):null;
      const store=view?.el?.dom===body?view.getStore?.():null;
      const localStore=store?.$className==='Ext.data.Store' && !store.isBufferedStore && !store.isLoading?.();
      if(textOutput && localStore) {
        const count=store.getCount?.();
        if(Number.isInteger(count) && count>64 && count<=1000) {
          const importForms=document.querySelectorAll('[data-tid='+JSON.stringify(wizard.root_tid+';ImportTextFileParamsWizard')+']');charge();
          if(importForms.length===1 && wizardForms[0].contains(importForms[0])) {
            wideTextOutputGrid=body;
            if(requestedRoot===wizardForms[0]) {
              // Buffered rows can exhaust the ref cache during a read. Keep
              // the still-owned root available for the bounded read retry.
              const liveRef=new WeakRef(requestedRoot);
              state.refs.delete(rootRef);state.refs.set(rootRef,liveRef);
            }
          }
        }
      }
      wizard.output_columns.auto_sync=auto?{status:'observed',value:auto.classList.contains('x-btn-pressed'),ref:refOf(auto)}:{status:'unobserved'};
      if(body && filter && tableMode && linksMode) {
        const containers=[...body.querySelectorAll('.x-grid-item-container')];charge();
        const rows=[...body.querySelectorAll('table.x-grid-item')];charge();
        const inputs=[...filter.querySelectorAll('input')].filter(e=>{charge();return visible(e) && !sensitive(e);});
        const inside=(e,parent,rightTolerance=geometryEpsilon)=>{
          if(!visible(e) || sensitive(e))return false;
          const b=boxOf(e),p=boxOf(parent),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
          return [b.x,b.y,b.width,b.height,p.x,p.y,p.width,p.height,vw,vh].every(Number.isFinite)
            && vw>0 && vh>0 && geometryInside(b,{x:0,y:0,width:vw,height:vh},e) && geometryInside(b,p,e,rightTolerance);
        };
        const dimensions=[body.clientWidth,body.clientHeight,body.scrollWidth,body.scrollHeight,body.scrollLeft,body.scrollTop];
        const fields=wizard.output_columns.fields;
        const noEditors=!all.some(e=>{charge();return ((getTid(e)??'').startsWith(base+'grdTargetColumns;tbl;celleditor')
          || (['EditColumnDefForm','EditTuneColumnDefForm'].some(form=>getTid(e)===wizard.root_tid+';'+form||getTid(e)===form))) && visible(e);});
        const noMasks=!select('.bg-mask-message,.x-mask-msg').some(visible);
        if(containers.length===1 && rows.length>0 && rows.length<=8 && rows.length===fields.length
          && dimensions.every(Number.isFinite) && body.clientWidth>0 && body.clientHeight>0
          && body.scrollWidth<=body.clientWidth && body.scrollHeight<=body.clientHeight && body.scrollLeft===0 && body.scrollTop===0
          && inputs.length===1 && String(inputs[0].value??'')==='' && tableMode.classList.contains('x-form-cb-checked')
          && !linksMode.classList.contains('x-form-cb-checked') && noEditors && noMasks && inside(body,body)) {
          const container=containers[0],cb=boxOf(container),bb=boxOf(body);
          const direct=[...container.children];charge();
          const bodyChildren=[...body.children];charge();
          const valid=boundId && inside(container,body) && geometryCheck(cb.y,bb.y,'container_top',container) && geometryCheck(cb.x,bb.x,'container_left',container)
            && direct.length===rows.length && direct.every(e=>rows.includes(e))
            && bodyChildren.every(e=>e===container || !visible(e))
            && rows.every((row,index)=>{
              charge();const rb=boxOf(row),previous=index?boxOf(rows[index-1]):null;
              const matches=fields.filter(f=>f.row_ref===refOf(row));
              const nameCells=all.filter(e=>{charge();return row.contains(e) && (getTid(e)??'').startsWith(base+'colName_');});
              if(row.parentElement!==container || row.getAttribute('data-recordindex')!==String(index)
                || row.getAttribute('data-boundview')!==boundId || !inside(row,container,1)
                || !geometryCheck(rb.y,previous?previous.y+previous.height:cb.y,'row_continuity',row) || matches.length!==1 || matches[0].status!=='observed'
                || nameCells.length!==1)return false;
              const key=getTid(nameCells[0]).slice((base+'colName_').length);
              return ['colName_','colDisplayName_',...(roleGrid?[]:['colSourceDisplayName_']),'colDataKind_',wizard.stage==='input_mapping'?'colUsageType_':'colDefaultUsageType_'].every(prefix=>{
                const es=tids.get(base+prefix+key)??[];
                return es.length===1 && row.contains(es[0]) && inside(es[0],row);
              });
            }) && geometryCheck(boxOf(rows.at(-1)).y+boxOf(rows.at(-1)).height,cb.y+cb.height,'rows_end',rows.at(-1));
          if(valid)coverage={status:'complete_configured_rows',count:rows.length,body_ref:refOf(body),container_ref:refOf(container),
            first_row_ref:refOf(rows[0]),last_row_ref:refOf(rows.at(-1)),filter_ref:refOf(inputs[0]),table_mode_ref:refOf(tableMode),source_identity_verified:false};
        }
      }
      wizard.output_columns.definition_coverage=coverage;
      // A private addressed definition read may include clipped native rows.
      // Geometry must still prove that the entire unfiltered grid is rendered;
      // a virtualized prefix cannot masquerade as the complete schema.
      if(mappingPage) {
        const fields=wizard.output_columns.fields,containers=body?[...body.querySelectorAll('.x-grid-item-container')]:[];
        const rows=body?[...body.querySelectorAll('table.x-grid-item')]:[];
        const inputs=filter?[...filter.querySelectorAll('input')].filter(e=>visible(e)&&!sensitive(e)):[];
        // Native mapping rows can extend beyond their container after exclusion.
        // Allow one CSS pixel on the right for font/DPI rounding; other bounds and identities remain unchanged.
        const nativeInside=(e,parent,rightTolerance=geometryEpsilon)=>{
          if(!visible(e)||sensitive(e))return false;
          const b=boxOf(e),p=boxOf(parent);
          return b.width>0 && b.height>0 && geometryInside(b,p,e,rightTolerance);
        };
        const container=containers[0];
        const noEditors=!all.some(e=>{charge();return ((getTid(e)??'').startsWith(base+'grdTargetColumns;tbl;celleditor')
          || (['EditColumnDefForm','EditTuneColumnDefForm'].some(form=>getTid(e)===wizard.root_tid+';'+form||getTid(e)===form)))&&visible(e);});
        let complete=body && container && containers.length===1 && rows.length>0 && rows.length<=1000 && rows.length===fields.length
          && inputs.length===1 && String(inputs[0].value??'')==='' && (roleGrid||tableMode?.classList.contains('x-form-cb-checked'))
          && !linksMode?.classList.contains('x-form-cb-checked') && noEditors && !dialogs.length
          && !select('.bg-mask-message,.x-mask-msg').some(visible) && boundId
          && container.children.length===rows.length && [...container.children].every(e=>rows.includes(e))
          && [...body.children].every(e=>e===container||!visible(e))
          && [body.clientWidth,body.clientHeight,body.scrollWidth,body.scrollHeight,body.scrollLeft,body.scrollTop].every(Number.isFinite)
          && body.clientWidth>0 && body.clientHeight>0;
        if(complete) {
          const cb=boxOf(container),bb=boxOf(body);
          complete=Math.abs(cb.x-(bb.x-body.scrollLeft))<=1 && Math.abs(cb.y-(bb.y-body.scrollTop))<=1
            && Math.abs(body.scrollHeight-Math.max(body.clientHeight,cb.height))<=1
            && Math.abs(body.scrollWidth-Math.max(body.clientWidth,cb.width))<=1
            && rows.every((row,index)=>{
              charge();const rb=boxOf(row),previous=index?boxOf(rows[index-1]):null;
              const matches=fields.filter(f=>f.row_ref===refOf(row));
              const names=all.filter(e=>{charge();return row.contains(e)&&(getTid(e)??'').startsWith(base+'colName_');});
              if(row.parentElement!==container || row.getAttribute('data-recordindex')!==String(index)
                || row.getAttribute('data-boundview')!==boundId || !nativeInside(row,container,1)
                || !geometryCheck(rb.y,previous?previous.y+previous.height:cb.y,'row_continuity',row) || matches.length!==1 || matches[0].status!=='observed' || names.length!==1)return false;
              const key=getTid(names[0]).slice((base+'colName_').length);
              return ['colName_','colDisplayName_',...(roleGrid?[]:['colSourceDisplayName_']),'colDataKind_',wizard.stage==='input_mapping'?'colUsageType_':'colDefaultUsageType_'].every(prefix=>{
                const es=tids.get(base+prefix+key)??[];return es.length===1 && row.contains(es[0]) && nativeInside(es[0],row);
              });
            }) && geometryCheck(boxOf(rows.at(-1)).y+boxOf(rows.at(-1)).height,cb.y+cb.height,'rows_end',rows.at(-1));
        }
        // Ext buffers rendered rows even though this definition store is local
        // and complete. Bind each rendered row to its cached UI record; never
        // load store ranges or read dataset/backend objects here.
        let window=null;
        if(definitionPrefix && body && container && containers.length===1 && rows.length===fields.length && rows.length>0
          && rows.length<=1000 && inputs.length===1 && String(inputs[0].value??'')===''
          && (roleGrid||tableMode?.classList.contains('x-form-cb-checked')) && !linksMode?.classList.contains('x-form-cb-checked')
          && noEditors && !dialogs.length && !select('.bg-mask-message,.x-mask-msg').some(visible)) {
          const records=localStore?store.getData?.()?.items:null;
          const grouped=['DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','DerivedDataSourceMappingEngineOutputPortWizard-1'].includes(forms[0]),groupIndices=new Map();
          // Grouped CollectionProxy totals count active fields or retain the
          // last load after a local removal. Accept only a complete unfiltered
          // local cache; the rendered record identities are still checked below.
          const proxy=store?.getProxy?.(),source=store?.getData?.()?.getSource?.()?.items,total=store?.getTotalCount?.();
          const localTotal=grouped && proxy?.$className==='bg.ext.CollectionProxy'
            && store.currentPage===1 && store.getRemoteFilter?.()===false && store.getRemoteSort?.()===false
            && proxy.pendingOperations && Object.keys(proxy.pendingOperations).length===0
            && Array.isArray(source) && Number.isSafeInteger(total) && total>=0 && total<=1000;
          const recordIndex=(r,i)=>{
            if(!grouped)return r.data?.Index===i;
            const group=r.data?.GroupField;
            if(group!==''&&group!=='Исключенные')return false;
            const next=groupIndices.get(group)??0;groupIndices.set(group,next+1);
            return r.data.Index===next;
          };
          if(Array.isArray(records) && records.length>0 && records.length<=1000
            && store.getCount()===records.length && (total===records.length || localTotal)
            && (!store.getData().getSource?.() || store.getData().getSource().items?.length===records.length
              && new Set(store.getData().getSource().items).size===records.length && store.getData().getSource().items.every(r=>records.includes(r)))
            && new Set(records.map(r=>String(r.internalId))).size===records.length
            && records.every((r,i)=>r.isModel && recordIndex(r,i) && typeof r.data.Name==='string'
              && r.data.Name.length>0 && r.data.Name.length<240 && typeof r.data.DisplayName==='string'
              && r.data.DisplayName.length<240 && Number.isInteger(r.data.DataType) && Number.isInteger(r.data.DataKind))) {
            const first=Number(rows[0].getAttribute('data-recordindex'));
            const valid=Number.isInteger(first) && first>=0 && first+rows.length<=records.length
              && container.children.length===rows.length && [...container.children].every(e=>rows.includes(e))
              && rows.every((row,i)=>{
                charge();const index=first+i,r=records[index],f=fields[i],b=boxOf(row),previous=i?boxOf(rows[i-1]):null;
                const cells=[...row.querySelectorAll('[data-tid]')];
                const completeCells=cells.length<=32 && ['colName_','colDisplayName_',...(roleGrid?[]:['colSourceDisplayName_']),'colDataKind_',wizard.stage==='input_mapping'?'colUsageType_':'colDefaultUsageType_'].every(prefix=>{
                  const matches=cells.filter(e=>getTid(e)===base+prefix+r.data.Name);
                  return matches.length===1 && nativeInside(matches[0],row);
                });
                return completeCells && row.parentElement===container && row.getAttribute('data-boundview')===boundId
                  && row.getAttribute('data-recordindex')===String(index) && row.getAttribute('data-recordid')===String(r.internalId)
                  && nativeInside(row,container,1) && (!previous || geometryCheck(b.y,previous.y+previous.height,'row_continuity',row))
                  && f.status==='observed' && f.row_ref===refOf(row) && f.name===r.data.Name && f.label===r.data.DisplayName;
              });
            if(valid)window={first,total:records.length,signature:JSON.stringify({root:wizard.root_ref,
              records:records.map(r=>({id:String(r.internalId),index:r.data.Index,...(grouped?{group:r.data.GroupField}:{}),name:r.data.Name,label:r.data.DisplayName,
                type:r.data.DataType,kind:r.data.DataKind,broken:r.data.Broken,usage:r.data.DefaultUsageType,
                source:r.data.SourceDisplayName,source_type:r.data.SourceDataType,connected:r.data.ConnectedRecord?.internalId??null})),
              auto_sync:wizard.output_columns.auto_sync})};
          }
        }
        wizard.output_columns.page={status:'unverified_definition_page',offset:mappingPage.offset,limit:mappingPage.limit};
        const total=window?.total??fields.length,first=window?.first??0;
        if((complete || window) && mappingPage.offset<total) {
          const signature=window?.signature??JSON.stringify({root:wizard.root_ref,fields,auto_sync:wizard.output_columns.auto_sync});
          if(state.outputDefinition?.signature!==signature)state.outputDefinition={signature,schema_id:'mapping-'+state.epoch+'-'+(++state.sequence)};
          const end=Math.min(mappingPage.offset+mappingPage.limit,total);
          const rendered=mappingPage.offset>=first && end<=first+fields.length;
          wizard.output_columns.page={status:rendered?'complete_definition_page':'rendered_definition_window',
            schema_id:state.outputDefinition.schema_id,offset:mappingPage.offset,limit:mappingPage.limit,
            returned:rendered?end-mappingPage.offset:0,total_columns:total,next_offset:end<total?end:null,
            rendered_start:first,rendered_end:first+fields.length,source_schema_verified:false};
          wizard.output_columns.definition_scroll_ref=refOf(body);
          wizard.output_columns.fields=rendered?fields.slice(mappingPage.offset-first,end-first)
            .map((f,i)=>({...f,index:mappingPage.offset+i})):[];
        } else wizard.output_columns.fields=[];
      }
    }
    if(wizard.reform_columns) {
      let coverage={status:'partial',source_identity_verified:false};
      const base=wizard.root_tid+';ReformColumnsWizard;';
      const unique=key=>{const es=tids.get(base+key)??[];return es.length===1 && wizardForms[0].contains(es[0])
        && visible(es[0]) && !sensitive(es[0])?es[0]:null;};
      const body=unique('grdTargetColumns;tbl'),filter=unique('TargetFilter');
      if(body && filter) {
        const containers=[...body.querySelectorAll('.x-grid-item-container')];charge();
        const rows=[...body.querySelectorAll('table.x-grid-item')];charge();
        const inputs=[...filter.querySelectorAll('input')].filter(e=>{charge();return visible(e) && !sensitive(e);});
        const inside=(e,parent)=>{
          if(!visible(e) || sensitive(e))return false;
          const b=boxOf(e),p=boxOf(parent),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
          return [b.x,b.y,b.width,b.height,p.x,p.y,p.width,p.height,vw,vh].every(Number.isFinite)
            && vw>0 && vh>0 && geometryInside(b,{x:0,y:0,width:vw,height:vh},e) && geometryInside(b,p,e);
        };
        const dimensions=[body.clientWidth,body.clientHeight,body.scrollWidth,body.scrollHeight,body.scrollLeft,body.scrollTop];
        const fields=wizard.reform_columns.fields;
        const noEditors=!all.some(e=>{charge();return ((getTid(e)??'').startsWith(base+'grdTargetColumns;tbl;celleditor')
          || getTid(e)===wizard.root_tid+';EditReformColumnDefForm' || getTid(e)==='EditReformColumnDefForm') && visible(e);});
        const noMasks=!select('.bg-mask-message,.x-mask-msg').some(visible);
        if(containers.length===1 && rows.length>0 && rows.length<=8 && rows.length===fields.length
          && dimensions.every(Number.isFinite) && body.clientWidth>0 && body.clientHeight>0
          && body.scrollWidth<=body.clientWidth && body.scrollHeight<=body.clientHeight && body.scrollLeft===0 && body.scrollTop===0
          && inputs.length===1 && String(inputs[0].value??'')==='' && noEditors && noMasks && inside(body,body)) {
          const container=containers[0],cb=boxOf(container),bb=boxOf(body);
          const direct=[...container.children];charge();
          const bodyChildren=[...body.children];charge();
          const boundId=body.getAttribute('id');
          const valid=boundId && inside(container,body) && geometryCheck(cb.y,bb.y,'container_top',container) && geometryCheck(cb.x,bb.x,'container_left',container)
            && direct.length===rows.length && direct.every(e=>rows.includes(e))
            && bodyChildren.every(e=>e===container || !visible(e))
            && rows.every((row,index)=>{
              charge();const rb=boxOf(row),previous=index?boxOf(rows[index-1]):null;
              const matches=fields.filter(f=>f.row_ref===refOf(row));
              const nameCells=all.filter(e=>{charge();return row.contains(e) && (getTid(e)??'').startsWith(base+'colName_');});
              if(row.parentElement!==container || row.getAttribute('data-recordindex')!==String(index)
                || row.getAttribute('data-boundview')!==boundId || !inside(row,container)
                || !geometryCheck(rb.y,previous?previous.y+previous.height:cb.y,'row_continuity',row) || matches.length!==1 || matches[0].status!=='observed' || typeof matches[0].excluded!=='boolean' || !matches[0].caching || !matches[0].data_kind || !matches[0].usage
                || nameCells.length!==1)return false;
              const key=getTid(nameCells[0]).slice((base+'colName_').length);
              return ['colName_','colDisplayName_','colDataKind_','colDefaultUsageType_','colCachingMethod_','colExcluded_'].every(prefix=>{
                const es=tids.get(base+prefix+key)??[];
                return es.length===1 && row.contains(es[0]) && inside(es[0],row);
              });
            }) && geometryCheck(boxOf(rows.at(-1)).y+boxOf(rows.at(-1)).height,cb.y+cb.height,'rows_end',rows.at(-1));
          if(valid)coverage={status:'complete_configured_fields',count:rows.length,body_ref:refOf(body),container_ref:refOf(container),
            first_row_ref:refOf(rows[0]),last_row_ref:refOf(rows.at(-1)),filter_ref:refOf(inputs[0]),source_identity_verified:false};
        }
      }
      wizard.reform_columns.definition_coverage=coverage;
    }
    if(wizard.status==='observed' && wizard.stage==='done') {
      const base=wizard.root_tid+';DoneWizard;';
      const fields=Object.fromEntries(Object.entries({label:'edtDisplayName',label_mode:'cbxNodeTitleMode'}).map(([name,key])=>{
        const owners=(tids.get(base+key)??[]).filter(e=>wizardForms[0].contains(e) && visible(e) && !sensitive(e));
        const inputs=owners.length===1?dom.filter(e=>{charge();return owners[0].contains(e) && e.matches('input') && visible(e) && !sensitive(e);}):[];
        if(inputs.length!==1)return [name,{status:inputs.length>1?'ambiguous':'unobserved'}];
        const input=inputs[0],value=String(input.value??'');
        return [name,{status:'observed',value:value.slice(0,240),truncated:value.length>=240,input_ref:refOf(input),owner_ref:refOf(owners[0]),enabled:enabled(input)}];
      }));
      wizard.completion={fields,ready:Object.values(fields).every(f=>f.status==='observed' && !f.truncated && f.enabled && f.value && !/[\0\r\n]/.test(f.value))
        && ['Автоматическая метка','Пользовательская метка'].includes(fields.label_mode.value),settings_applied:false};
    }
    if(wizard.status==='observed' && wizard.stage==='python_code') {
      const buttons=(tids.get(wizard.root_tid+';btnError')??[]).filter(e=>wizardForms[0].contains(e)&&visible(e)&&enabled(e)&&!sensitive(e));
      const message=buttons.length===1?buttons[0].getAttribute('data-qtip'):null;
      if(typeof message==='string'&&message.length>0&&message.length<=4096)
        wizard.python_validation={status:'observed',root_ref:wizard.root_ref,message,source:'loginom_wizard_error_tooltip'};
    }
    if(wizard.status==='observed' && wizard.stage==='calculator') {
      const base=wizard.root_tid+';CalcDataWizard;';
      const errorButtons=tids.get(wizard.root_tid+';btnError')??[];
      const errorText=errorButtons.length===1&&wizardForms[0].contains(errorButtons[0])
        ?errorButtons[0].getAttribute('data-qtip'):null;
      wizard.calculator_validation=typeof errorText==='string'&&errorText.length>0&&errorText.length<=4096
        &&!sensitive(errorButtons[0])?{status:'observed',root_ref:wizard.root_ref,message:errorText,source:'loginom_wizard_error_tooltip'}:{status:'unobserved'};
      wizard.calculator_preview={status:'absent'};
      const previews=(tids.get(wizard.root_tid+';CalcPreviewForm')??[]).filter(visible);
      if(previews.length) {
        wizard.calculator_preview={status:'unverified'};
        const own=(o,k)=>o&&Object.getOwnPropertyDescriptor(o,k)?.value;
        const model=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
        const items=own(own(model,'FWizardItems'),'FItems'),page=(tids.get(base.slice(0,-1))??[])[0];
        const view=page&&globalThis.Ext?.getCmp?.(page.id);
        const matches=Array.isArray(items)&&items.length<=32?items.filter(i=>{
          const pages=own(i,'FPages');return Array.isArray(pages)&&pages.length<=32&&pages.includes(view);
        }):[];
        const controller=matches.length===1?own(matches[0],'FWizard'):null,form=own(controller,'FPreviewForm');
        const previewView=own(form,'FView'),store=own(own(form,'FCodeConsole'),'FConsoleStore');
        const records=store?.getData?.()?.items;
        if(preparedNodeId&&preparedNodeWizard&&previews.length===1&&view?.el?.dom===page
          &&own(controller,'FWizardForm')===model&&controller?.constructor?.name==='CalcDataWizard'
          &&previewView?.el?.dom===previews[0]&&previewView.Controller===form
          &&globalThis.Ext?.getCmp?.(previews[0].id)===previewView&&!sensitive(previews[0])
          &&Array.isArray(records)&&records.length<=10000&&!store.isLoading?.()&&store.getCount?.()===records.length
          &&Number.isInteger(globalThis.bg?.TBGCodeConsoleMessageType?.cmtError)
          &&records.every(r=>r?.isModel&&typeof r.data?.Text==='string'&&r.data.Text.length<=4096&&Number.isInteger(r.data.MessageType))) {
          // Loginom warns on every preview row about a regex pattern it cannot compile (sp1: 117 warnings, 46 KB).
          // That is a formula error; one message per expression and cause, within 4096 characters, names it.
          const errors=[],seen=new Set();let size=0;
          for(const r of records) {
            const text=r.data.Text,key=text.replace(/, строка \d+ входного набора/,'');
            if(r.data.MessageType!==globalThis.bg.TBGCodeConsoleMessageType.cmtError
              &&!/^Ошибка вычисления выражения .*\(Regular expression compile error\b/.test(text)||seen.has(key))continue;
            seen.add(key);
            if(size+text.length+1>4096)break;
            size+=text.length+1;errors.push(text);
          }
          wizard.calculator_preview={status:'observed',root_ref:refOf(previews[0]),root_tid:getTid(previews[0]),errors};
        }
        if(wizard.calculator_preview.status==='observed'&&wizard.calculator_preview.errors.length)
          wizard.calculator_validation={status:'observed',root_ref:wizard.root_ref,
            message:wizard.calculator_preview.errors.join('\n'),source:'loginom_calculator_preview_console'};
      }
      const selected=all.filter(e=>{charge();return (getTid(e)??'').startsWith(base+'colExpressionName_') && visible(e) && !sensitive(e) && e.closest('table')?.classList.contains('x-grid-item-selected');});
      wizard.expression_selection={status:selected.length>1?'ambiguous':'unobserved'};
      if(selected.length===1) {
        const cell=selected[0],suffix=getTid(cell).slice((base+'colExpressionName_').length),row=cell.closest('table');
        const labels=(tids.get(base+'colExpressionDisplayName_'+suffix)??[]).filter(e=>visible(e) && !sensitive(e) && e.closest('table')===row);
        const typeNames={None:'Неопределенный',DateTime:'Дата/Время',Float:'Вещественный',Integer:'Целый',Boolean:'Логический',String:'Строковый',Variant:'Переменный'};
        const icons=[...cell.querySelectorAll('[class*="bg-TBGDataType-dt"]')];charge();
        const types=icons.length<=8?Object.entries(typeNames).filter(([type])=>icons.some(e=>{charge();return visible(e) && e.classList.contains('bg-TBGDataType-dt'+type);})):[];
        const name=String(cell.textContent??''),label=labels.length===1?String(labels[0].textContent??''):null;
        if(labels.length===1 && types.length===1 && name.length<=256 && label.length<=256)
          wizard.expression_selection={status:'observed',row_ref:refOf(row),name,label,type_label:types[0][1]};
      }
      // Complete bounded definition rows are distinct from expression text,
      // options, source mapping identity and applied/persisted configuration.
      const manifest={status:'unobserved',fields:[],definition_coverage:{status:'partial'},complete:false,
        expression_texts_verified:false,source_identity_verified:false,settings_applied:false,
        selected_replacement:{status:'unobserved'}};
      wizard.calculator_expressions=manifest;
      const replacements=tids.get(base+'btnReplaceField')??[];
      if(wizard.expression_selection.status==='observed' && replacements.length===1
        && wizardForms[0].contains(replacements[0]) && visible(replacements[0]) && !sensitive(replacements[0]))
        manifest.selected_replacement={status:'observed',value:replacements[0].classList.contains('x-btn-pressed'),
          enabled:enabled(replacements[0]),button_ref:refOf(replacements[0]),row_ref:wizard.expression_selection.row_ref};
      const gridTid=base+'grdExpressions;tbl',grids=tids.get(gridTid)??[];
      if(!discoverRoots && grids.length===1 && wizardForms[0].contains(grids[0])
        && (!requestedRoot || requestedRoot===grids[0] || requestedRoot.contains(grids[0]))) {
        const grid=grids[0],containers=[...grid.querySelectorAll('.x-grid-item-container')];charge();
        const inside=(e,parent)=>{
          const b=boxOf(e),p=boxOf(parent),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
          return visible(e) && !sensitive(e) && [b.x,b.y,b.width,b.height,p.x,p.y,p.width,p.height,vw,vh].every(Number.isFinite)
            && geometryInside(b,{x:0,y:0,width:vw,height:vh},e) && geometryInside(b,p,e);
        };
        const bounds=[grid.clientWidth,grid.clientHeight,grid.scrollWidth,grid.scrollHeight,grid.scrollLeft,grid.scrollTop];
        const noEditor=!all.some(e=>{charge();return visible(e) && ((getTid(e)??'').startsWith(gridTid+';celleditor')
          || getTid(e)===wizard.root_tid+';ExprDataEditForm');});
        if(containers.length===1 && inside(grid,grid) && inside(containers[0],grid) && noEditor && !dialogs.length
          && !select('.bg-mask-message,.x-mask-msg').some(visible) && bounds.every(Number.isFinite)
          && grid.clientWidth>0 && grid.clientHeight>0 && grid.scrollWidth<=grid.clientWidth && grid.scrollHeight<=grid.clientHeight
          && grid.scrollLeft===0 && grid.scrollTop===0) {
          const container=containers[0],rows=[...container.children];charge();
          const nativeRows=[...grid.querySelectorAll('table.x-grid-item')];charge();
          const cb=boxOf(container),gb=boxOf(grid),boundId=grid.getAttribute('id');
          let valid=!!boundId && rows.length>0 && rows.length<=8 && rows.length===nativeRows.length
            && rows.every(e=>nativeRows.includes(e)) && geometryCheck(cb.x,gb.x,'container_left',container) && geometryCheck(cb.y,gb.y,'container_top',container)
            && [...grid.children].every(e=>e===container || !visible(e));
          const fields=[],names=new Set(),types={dtInteger:'integer',dtFloat:'real',dtString:'string',dtBoolean:'boolean',dtDateTime:'datetime',dtVariant:'variant'};
          for(const [index,row] of rows.entries()) {
            charge();if(!valid)break;
            const rb=boxOf(row),previous=index?boxOf(rows[index-1]):null;
            const dataRows=[...row.querySelectorAll('tr')];charge();
            const cells=all.filter(e=>{charge();return row.contains(e) && (getTid(e)??'').startsWith(base+'colExpressionName_');});
            if(!row.matches('table.x-grid-item') || row.parentElement!==container || !inside(row,container)
              || row.getAttribute('data-recordindex')!==String(index) || row.getAttribute('data-boundview')!==boundId
              || !geometryCheck(rb.y,previous?previous.y+previous.height:cb.y,'row_continuity',row) || dataRows.length!==1
              || !dataRows[0].classList.contains('x-grid-row') || cells.length!==1){valid=false;break;}
            const cell=cells[0],key=getTid(cell).slice((base+'colExpressionName_').length),name=String(cell.textContent??'');
            const labels=tids.get(base+'colExpressionDisplayName_'+key)??[],peers=tids.get(getTid(cell))??[];
            const icons=[...cell.querySelectorAll('[class*="bg-TBGDataType-dt"]')];charge();
            const matched=icons.length===1 && visible(icons[0])?Object.entries(types).filter(([css])=>icons[0].classList.contains('bg-TBGDataType-'+css)):[];
            if(peers.length!==1 || labels.length!==1 || !row.contains(labels[0]) || !inside(cell,row) || !inside(labels[0],row)
              || dom.some(e=>{charge();return (cell.contains(e) || labels[0].contains(e)) && sensitive(e);})
              || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) || key!==name || names.has(name) || matched.length!==1){valid=false;break;}
            const label=String(labels[0].textContent??'');
            if(!label || label.length>256 || /[\0\r\n]/.test(label)){valid=false;break;}
            fields.push({index,name,label,type:matched[0][1],row_ref:refOf(row),name_ref:refOf(cell),label_ref:refOf(labels[0]),
              selected:row.classList.contains('x-grid-item-selected')});names.add(name);
          }
          if(valid && fields.length===rows.length && geometryCheck(boxOf(rows.at(-1)).y+boxOf(rows.at(-1)).height,cb.y+cb.height,'rows_end',rows.at(-1)))
            Object.assign(manifest,{status:'rendered_expression_definitions',fields,
              definition_coverage:{status:'complete_configured_rows',count:fields.length,grid_ref:refOf(grid),container_ref:refOf(container),
                first_row_ref:refOf(rows[0]),last_row_ref:refOf(rows.at(-1)),source_identity_verified:false}});
        }
      }
    }
// Private candidate: accepts only the pinned DOM probe schema. No model-supplied
// expected names, link order or values participate in reconstructing the links.
function readRenderedInputMapping(observation) {
  const empty = reason => ({status:'unobserved',reason,links:[],complete:false,
    source_identity_verified:false,settings_applied:false});
  try {
    const d=observation;
    const require = (ok,reason) => { if(!ok)throw new Error(reason); };
    const cls=(n,c)=>String(n?.classes??'').split(/\s+/).includes(c);
    const finite=r=>r&&['x','y','width','height','right','bottom'].every(k=>Number.isFinite(r[k]))
      && r.width>0&&r.height>0&&geometryCheck(r.right,r.x+r.width,'rect_right')&&geometryCheck(r.bottom,r.y+r.height,'rect_bottom');
    const shown=n=>n?.visible===true&&finite(n.rect)&&n.style?.visibility==='visible'
      &&n.style.display!=='none'&&Number(n.style.opacity)>0;
    const inside=(n,p)=>shown(n)&&finite(p.rect)&&geometryInside(n.rect,p.rect);
    require(d?.status==='dom_observation'&&/^MF;TF(?:-\d+)?;WizrdMCF$/.test(d.owner?.tid),'owner_unverified');
    require(Number.isFinite(d.viewport?.width)&&Number.isFinite(d.viewport?.height),'viewport_unverified');
    const viewport={rect:{x:0,y:0,width:d.viewport.width,height:d.viewport.height,right:d.viewport.width,bottom:d.viewport.height}};
    require(inside(d.owner,viewport)&&Array.isArray(d.masks)&&d.masks.length===0,'owner_blocked');
    const base=d.owner.tid+';TuneDataSourceMappingWizard;';
    const control=name=>{
      const c=d.controls.filter(x=>x.name===name);
      require(c.length===1&&c[0].matches.length===1,'control_not_unique');
      const n=c[0].matches[0];require(n.tid===base+name&&inside(n,d.owner),'control_not_owned');return n;
    };
    const radio=name=>{const n=control(name);require(cls(n,'x-form-type-radio'),'mode_not_radio');
      const input=n.parts.filter(p=>p.tid===base+name+';InputEl');
      require(input.length===1&&inside(input[0],n)&&input[0].disabled===false,'mode_input_unverified');
      return cls(n,'x-form-cb-checked');};
    require(radio('rbLinks')&&!radio('rbTable'),'links_mode_unverified');
    for(const name of ['SourceFilter','TargetFilter']) {
      const n=control(name),inputs=n.parts.filter(p=>p.tag==='INPUT');
      require(inputs.length===1&&inside(inputs[0],n)&&inputs[0].value==='','filter_not_empty');
    }
    require(Array.isArray(d.ownedMarkers)&&!d.ownedMarkers.some(n=>n.visible&&/GroupHeader|celleditor/.test(n.tid??'')),'grouped_or_editing');
    const noScroll=n=>n.scroll&&['left','top','width','height','clientWidth','clientHeight'].every(k=>Number.isFinite(n.scroll[k]))
      &&n.scroll.left===0&&n.scroll.top===0&&n.scroll.width<=n.scroll.clientWidth&&n.scroll.height<=n.scroll.clientHeight;
    const grid=side=>{
      const names={source:['grdSourceColumns','colSourceName_'],target:['grdTargetColumns','colDisplayName_']};
      require(Array.isArray(d[side])&&d[side].length===1,'grid_not_unique');
      const g=d[side][0],[gridName,cellName]=names[side];
      require(g.tid===base+gridName+';tbl'&&inside(g,d.owner)&&noScroll(g),'grid_bounds_unverified');
      const containers=g.children.filter(n=>cls(n,'x-grid-item-container'));
      require(containers.length===1&&g.children.every(n=>n===containers[0]||!n.visible),'container_not_unique');
      const c=containers[0];require(inside(c,g)&&noScroll(c)&&geometryCheck(c.rect.x,g.rect.x,'container_left')&&geometryCheck(c.rect.y,g.rect.y,'container_top'),'container_bounds_unverified');
      const rows=c.children;require(rows.length>0&&rows.length<=8,'row_bound_exceeded');
      const keys=new Set();
      const fields=rows.map((r,index)=>{
        require(r.tag==='TABLE'&&cls(r,'x-grid-item')&&r.recordindex===String(index)&&r.boundview===g.id
          &&inside(r,c)&&geometryCheck(r.rect.y,index?rows[index-1].rect.bottom:c.rect.y,'row_continuity'),'row_structure_unverified');
        require(r.rows.length===1&&cls(r.rows[0],'x-grid-row')&&inside(r.rows[0],r),'data_row_unverified');
        const cells=r.rows[0].cells.filter(n=>n.tid?.startsWith(base+cellName));
        require(cells.length===1&&inside(cells[0],r),'field_cell_unverified');
        const cell=cells[0],key=cell.tid.slice((base+cellName).length);
        require(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)&&!keys.has(key),'field_key_ambiguous');keys.add(key);
        require(typeof cell.text==='string'&&cell.text.length>0&&cell.text.length<=256&&!/[\0\r\n]/.test(cell.text),'field_label_unbounded');
        const iconClasses=[...String(cell.html??'').matchAll(/class="([^"]*)"/g)].flatMap(m=>m[1].split(/\s+/)).filter(x=>/^bg-TBGDataType-dt/.test(x));
        const typeMap={dtInteger:'integer',dtFloat:'real',dtString:'string',dtBoolean:'boolean',dtDateTime:'datetime',dtVariant:'variant'};
        require(iconClasses.length===1&&typeMap[iconClasses[0].slice('bg-TBGDataType-'.length)],'field_type_marker_unverified');
        return {index,key,label:cell.text,type_marker:typeMap[iconClasses[0].slice('bg-TBGDataType-'.length)],
          type_verified:Array.isArray(cell.icons)&&cell.icons.length===1&&inside(cell.icons[0],cell)
            &&cls(cell.icons[0],iconClasses[0]),cell_tid:cell.tid,rect:cell.rect};
      });
      require(geometryCheck(rows.at(-1).rect.bottom,c.rect.bottom,'rows_end'),'rows_end_unverified');return {fields,grid:g};
    };
    const source=grid('source'),target=grid('target');
    require(d.draws?.length===1,'draw_not_unique');const draw=d.draws[0];
    require(draw.tid===base+'pnlMiddle;draw'&&inside(draw,d.owner)&&draw.svgs?.length===1,'draw_owner_unverified');
    const svg=draw.svgs[0];require(inside(svg,draw)&&svg.paths?.length>0&&svg.paths.length<=24,'svg_bound_unverified');
    const lines=[],arrows=[],hitAreas=[];
    const number='-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
    const linePattern=new RegExp('^M('+number+'),('+number+')L('+number+'),('+number+')L('+number+'),('+number+')L('+number+'),('+number+')$');
    const point=(m,x,y)=>({x:m.a*x+m.c*y+m.e,y:m.b*x+m.d*y+m.f});
    for(const [index,p] of svg.paths.entries()) {
      const m=p.screenCTM;require(m&&['a','b','c','d','e','f'].every(k=>Number.isFinite(m[k]))&&geometryCheck(m.a,1,'svg_scale_x',null,1e-7)&&m.b===0&&m.c===0&&geometryCheck(m.d,1,'svg_scale_y',null,1e-7)&&geometryCheck(m.e,draw.rect.x,'svg_translation_x')&&geometryCheck(m.f,draw.rect.y,'svg_translation_y'),'path_transform_unverified');
      require(p.style.visibility==='visible'&&p.style.display!=='none'&&Number(p.style.opacity)===1,'path_hidden');
      const match=linePattern.exec(p.d);
      if(match&&p.style.stroke==='rgb(247, 147, 30)'&&Number(p.style.strokeOpacity)===1&&Number(p.style.strokeWidth.replace('px',''))===2&&p.style.fill==='rgba(0, 0, 0, 0)') {
        const v=match.slice(1).map(Number);
        require(v[0]===0&&v[2]===20&&v[4]===80&&v[6]===100&&v[1]===v[3]&&v[5]===v[7]&&geometryCheck(draw.rect.width,100,'svg_width'),'line_shape_unverified');
        lines.push({index,start:point(m,v[0],v[1]),end:point(m,v[6],v[7]),local:v});
      } else if(p.d.endsWith('Z')&&p.style.fill==='rgb(247, 147, 30)'&&p.style.stroke==='rgb(255, 255, 255)'&&Number(p.style.fillOpacity)===1)arrows.push(p);
      else if(p.d.endsWith('Z')&&p.style.fill==='rgb(255, 255, 255)'&&Number(p.style.fillOpacity)===0.01&&Number(p.style.strokeOpacity)===0.01)hitAreas.push(p);
      else require(false,'unknown_path');
    }
    require(lines.length>0&&lines.length===arrows.length&&lines.length===hitAreas.length,'path_count_unverified');
    const usedSources=new Set(),usedTargets=new Set();
    // Candidate mismatches are normal during association, not failed guards.
    const matchesPoint=(point,x,y)=>[point.x,point.y,x,y].every(Number.isFinite)
      && Math.abs(point.x-x)<=geometryEpsilon && Math.abs(point.y-y)<=geometryEpsilon;
    const links=lines.map(line=>{
      const src=source.fields.filter(f=>matchesPoint(line.start,f.rect.right+1,f.rect.y+f.rect.height/2));
      const dst=target.fields.filter(f=>matchesPoint(line.end,f.rect.x-1,f.rect.y+f.rect.height/2));
      require(src.length===1&&dst.length===1,'endpoint_ambiguous');const a=src[0],b=dst[0];
      require(!usedSources.has(a.key)&&!usedTargets.has(b.key),'duplicate_endpoint');usedSources.add(a.key);usedTargets.add(b.key);
      const y=line.local[7];
      const arrow=`M90,${y-6}L90,${y+6}L100,${y}L90,${y-6}Z`;
      require(arrows.filter(p=>p.d===arrow&&geometryCheck(p.screenCTM.e,draw.rect.x,'arrow_translation_x')&&geometryCheck(p.screenCTM.f,draw.rect.y,'arrow_translation_y')).length===1,'arrow_unverified');
      const sy=line.local[1],delta=(y-sy)/40,n=v=>Number(v.toFixed(8));
      const hit=`M0,${sy-5}L${n(20+delta)},${sy-5}L${n(80+delta)},${y-5}L100,${y-5}L100,${y+5}L${n(80-delta)},${y+5}L${n(20-delta)},${sy+5}L0,${sy+5}Z`;
      require(hitAreas.filter(p=>p.d===hit).length===1,'hit_area_unverified');
      return {source_key:a.key,target_key:b.key,source_cell_tid:a.cell_tid,target_cell_tid:b.cell_tid,path_index:line.index};
    });
    return {status:'rendered_mapping_links',owner_tid:d.owner.tid,source_rows:source.fields,target_rows:target.fields,links,
      rendered_coverage:{status:'complete_visible_rows',source_count:source.fields.length,target_count:target.fields.length,link_count:links.length},
      complete:false,source_identity_verified:false,settings_applied:false};
  } catch(error) { return empty(error.message||'mapping_structure_unverifiable'); }
}

    if(wizard.status==='observed' && wizard.stage==='input_mapping'
      && (tids.get(wizard.root_tid+';TuneDataSourceMappingWizard;btnAddMappingColumn')??[]).some(e=>wizardForms[0].contains(e)&&visible(e))) {
      const mappingBase=wizard.root_tid+';TuneDataSourceMappingWizard;';
      const mapping={status:'unobserved',reason:'full_mapping_root_required',links:[],complete:false,source_identity_verified:false,settings_applied:false};
      wizard.input_mapping=mapping;
      const owner=wizardForms[0];
      if(!discoverRoots && (!requestedRoot || requestedRoot===owner || requestedRoot.contains(owner)) && !dialogs.length) {
        const query=(root,selector)=>{const found=[...root.querySelectorAll(selector)];charge();if(found.length>128)throw new Error('mapping_collection_bound');for(const e of found) {charge();if(!seenElements.has(e))throw new Error('mapping_scan_incomplete');}return found;};
        const children=e=>{const found=[...e.children];if(found.length>32)throw new Error('mapping_collection_bound');for(const n of found){charge();if(!seenElements.has(n))throw new Error('mapping_scan_incomplete');}return found;};
        const exact=tail=>(tids.get(mappingBase+tail)??[]).filter(e=>owner.contains(e));
        const rect=e=>{const b=boxOf(e);return {...b,right:b.x+b.width,bottom:b.y+b.height};};
        const info=e=>{charge();const s=getComputedStyle(e);return {tag:e.tagName,tid:getTid(e),id:e.getAttribute('id'),classes:e.getAttribute('class'),
          rect:rect(e),visible:visible(e)&&!sensitive(e),style:Object.fromEntries(['display','visibility','opacity','fill','fillOpacity','stroke','strokeWidth','strokeOpacity'].map(k=>[k,s[k]])),
          scroll:{left:e.scrollLeft,top:e.scrollTop,width:e.scrollWidth,height:e.scrollHeight,clientWidth:e.clientWidth,clientHeight:e.clientHeight}};};
        const cell=e=>{const icons=query(e,'[class*="bg-TBGDataType-dt"]');
          return {...info(e),icons:icons.map(info),text:String(e.textContent??'').trim(),html:icons.length===1&&visible(icons[0])&&!sensitive(icons[0])?'<i class="'+icons[0].getAttribute('class')+'"></i>':''};};
        const table=e=>({...info(e),recordindex:e.getAttribute('data-recordindex'),boundview:e.getAttribute('data-boundview'),
          rows:query(e,'tr').map(r=>({...info(r),cells:children(r).map(cell)}))});
        const grid=name=>exact(name+';tbl').map(g=>({...info(g),children:children(g).map(c=>({...info(c),children:children(c).map(table)}))}));
        const control=name=>({name,matches:exact(name).map(e=>({...info(e),parts:[e,...query(e,'input,button,label,[data-tid]')].map(n=>({...info(n),
          value:'value'in n?String(n.value??''):null,disabled:'disabled'in n?n.disabled:null}))}))});
        const matrices=e=>{charge();const m=e.getScreenCTM?.();return m?Object.fromEntries(['a','b','c','d','e','f'].map(k=>[k,m[k]])):null;};
        try {
          const mappingNodes=dom.filter(e=>{charge();return owner.contains(e);});
          if(mappingNodes.some(e=>sensitive(e)))throw new Error('mapping_sensitive_content');
          const pathElements=[];
          const draws=exact('pnlMiddle;draw').map(e=>({...info(e),svgs:query(e,'svg').map(s=>({...info(s),paths:query(s,'path').map(p=>{
            pathElements.push(p);if(pathElements.length>24)throw new Error('mapping_path_bound');
            for(let ancestor=p.parentElement;ancestor&&ancestor!==owner;ancestor=ancestor.parentElement){charge();const style=getComputedStyle(ancestor);if(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)!==1)throw new Error('mapping_path_hidden');}
            return {...info(p),d:p.getAttribute('d'),screenCTM:matrices(p)};})}))}));
          const raw={status:'dom_observation',owner:info(owner),viewport:{width:globalThis.innerWidth,height:globalThis.innerHeight},
            masks:select('.x-mask,.bg-mask-message,.x-mask-msg').filter(visible).map(info),
            controls:['rbLinks','rbTable','SourceFilter','TargetFilter'].map(control),source:grid('grdSourceColumns'),target:grid('grdTargetColumns'),draws,
            ownedMarkers:mappingNodes.filter(e=>(getTid(e)??'').startsWith(mappingBase)&&/GroupHeader|celleditor/.test(getTid(e))).map(info)};
          const rendered=readRenderedInputMapping(raw);
          if(rendered.status==='rendered_mapping_links') {
            const cellRef=tid=>{const found=exact(tid.slice(mappingBase.length));if(found.length!==1)throw new Error('mapping_cell_not_unique');return refOf(found[0]);};
            const fields=rows=>rows.map(({cell_tid,rect,...row})=>({...row,cell_ref:cellRef(cell_tid)}));
            const links=rendered.links.map(({source_cell_tid,target_cell_tid,path_index,...link})=>({...link,source_ref:cellRef(source_cell_tid),target_ref:cellRef(target_cell_tid),path_ref:refOf(pathElements[path_index])}));
            Object.assign(mapping,{...rendered,root_ref:refOf(owner),source_rows:fields(rendered.source_rows),target_rows:fields(rendered.target_rows),links});
            delete mapping.reason;delete mapping.owner_tid;
          } else Object.assign(mapping,rendered);
        } catch(error) {if(error?.code==='UI_SCAN_LIMIT')throw error;mapping.reason='mapping_structure_unverifiable';}
      }
    }

    if(wizard.status==='observed' && wizard.stage==='field_parameters') {
      const candidates=[...(tids.get(wizard.root_tid+';EditReformColumnDefForm')??[]),...(tids.get('EditReformColumnDefForm')??[])];
      const visibleWizards=all.filter(e=>{charge();return (getTid(e)??'').endsWith(';WizrdMCF') && visible(e);});
      const forms=candidates.filter(e=>visible(e) && !sensitive(e));
      let portalUnbound=forms.some(e=>getTid(e)==='EditReformColumnDefForm' && (!e.matches('.x-window') || visibleWizards.length!==1 || visibleWizards[0]!==wizardForms[0]));
      let portalBound=false;
      if(forms.length===1&&!portalUnbound) {
        const form=forms[0],native=globalThis.Ext?.getCmp?.(form.id)?.Controller;
        const grids=tids.get(wizard.root_tid+';ReformColumnsWizard;grdTargetColumns;tbl')??[];
        const view=grids.length===1?globalThis.Ext?.getCmp?.(grids[0].id):null;
        const selected=grids.length===1?[...grids[0].querySelectorAll('table.x-grid-item-selected')]:[];
        const record=native?.Records?.[0],index=selected.length===1?Number(selected[0].getAttribute('data-recordindex')):-1;
        portalBound=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FView?.el?.dom===wizardForms[0]
          &&native?.FView?.el?.dom===form&&native.FAddMode===false&&native.Records.length===1
          &&record?.isModel===true&&view?.el?.dom===grids[0]&&view.getStore?.()?.$className==='Ext.data.Store'
          &&!view.getStore().isLoading?.()&&Number.isSafeInteger(index)&&index>=0&&view.getStore().getAt?.(index)===record
          &&selected[0].getAttribute('data-recordid')===String(record.internalId)&&selected[0].getAttribute('data-boundview')===grids[0].id;
      }
      const base=forms.length===1?getTid(forms[0]):wizard.root_tid+';EditReformColumnDefForm';
      if(forms.length) {
        wizard.reform_parameters={status:forms.length===1 && !portalUnbound?'observed':'ambiguous',applied_verified:false};
        if(forms.length===1 && !portalUnbound) {
          const form=forms[0],selected=(wizard.reform_columns?.fields??[]).filter(f=>f.status==='observed' && f.selected);
          const fields=Object.fromEntries(Object.entries({name:'edtName',label:'edtDisplayName',type_label:'cbxDataType',data_kind:'cbxDataKind',usage:'cbxUsageType',caching:'cntMain;cbxCachingMethod'}).map(([name,key])=>{
            const owners=(tids.get(base+';'+key)??[]).filter(e=>form.contains(e) && visible(e) && !sensitive(e));
            const inputs=owners.length===1?dom.filter(e=>{charge();return owners[0].contains(e) && e.matches('input') && visible(e) && !sensitive(e);}):[];
            if(inputs.length!==1)return [name,{status:inputs.length>1?'ambiguous':'unobserved'}];
            const input=inputs[0],value=String(input.value??'');
            return [name,{status:'observed',value:value.slice(0,256),value_length_utf16:value.length,truncated:value.length>256,input_ref:refOf(input),owner_ref:refOf(owners[0]),enabled:enabled(input),read_only:input.readOnly===true}];
          }));
          const owners=(tids.get(base+';cntMain;chbExcluded')??[]).filter(e=>form.contains(e) && visible(e) && !sensitive(e));
          const displays=(tids.get(base+';cntMain;chbExcluded;DisplayEl')??[]).filter(e=>owners.length===1 && owners[0].contains(e) && visible(e) && !sensitive(e));
          fields.excluded=owners.length===1 && displays.length===1 && displays[0].matches('.x-form-checkbox')
            ?{status:'observed',value:owners[0].classList.contains('x-form-cb-checked'),owner_ref:refOf(owners[0]),display_ref:refOf(displays[0]),enabled:enabled(displays[0])}
            :{status:owners.length>1 || displays.length>1?'ambiguous':'unobserved'};
          Object.assign(wizard.reform_parameters,{root_ref:refOf(form),root_tid:base,portal_bound:portalBound,selected_column:selected.length===1?selected[0]:null,fields});
        }
      }
    }
    if(wizard.status==='observed' && wizard.stage==='text_import_file') {
      // E2E sImportTxt.previewWizard and Help: property wrappers also contain
      // variable inputs. Only the exact ValueControl owns the displayed value.
      const base=wizard.root_tid+';ImportTextFilePreviewWizard;';
      const fields=Object.fromEntries(Object.entries({source_path:'edtFileName;ValueControl',connection:'edtConnection',
        encoding:'edtCodePage;ValueControl',rows_to_skip:'edtRowsToSkip;ValueControl',file_info:'cbbFileInfoColumnsType;ValueControl',max_threads:'cbbMaxThreadCount;ValueControl'}).map(([name,key])=>{
        if(name==='connection' && globalThis.bg?.app?.IsFileConnectionHidden===true){
          const rows=tids.get(base+'cntConnection')??[];
          const owners=tids.get(base+key)??[];
          const row=rows[0],owner=owners[0];
          if(rows.length===1 && owners.length===1 && wizardForms[0].contains(row) && row.contains(owner)
            && !sensitive(owner) && getComputedStyle(row).display==='none'){
            const native=globalThis.Ext?.getCmp?.(row.id);
            const inputs=[...owner.querySelectorAll('input:not([type="hidden"])')];
            charge(inputs.length);
            const input=inputs[0];
            // Loginom hides this native row for the default local file storage.
            if(native?.el?.dom===row && native.hidden===true && inputs.length===1
              && !sensitive(input) && input.readOnly && input.value==='Локальное'){
              return [name,{status:'observed',value:'Локальное',value_length_utf16:'Локальное'.length,
                truncated:false,enabled:false,read_only:true,value_kind:'default_local_storage'}];
            }
          }
        }
        if(name==='source_path'){
          const switches=(tids.get(base+'edtFileName;SwitchButton')??[]).filter(e=>wizardForms[0].contains(e)&&visible(e));
          const sw=switches.length===1?globalThis.Ext?.getCmp?.(switches[0].id):null;
          if(sw?.pressed===true){
            const es=(tids.get(base+'edtFileName;VariableControl')??[]).filter(e=>wizardForms[0].contains(e)&&visible(e));
            const c=es.length===1?globalThis.Ext?.getCmp?.(es[0].id):null,store=c?.getStore?.(),rows=store?.getData?.()?.items;
            const selected=Array.isArray(rows)&&!store.isLoading?.()?rows.filter(r=>r.data.field1===c.getValue?.()):[];
            const caption=selected.length===1?selected[0].data.field2:null;
            const pathOffset=typeof caption==='string'?caption.lastIndexOf(' ( /'):-1,offset=pathOffset>=1?pathOffset:typeof caption==='string'?caption.lastIndexOf(' ( '):-1;
            if(c?.el?.dom!==es[0]||typeof caption!=='string'||caption.length>2304||(offset>=1&&!caption.endsWith(' )'))||c.inputEl?.dom?.value!==c.getRawValue?.())return [name,{status:'unobserved_or_variable'}];
            const raw=offset>=1?caption.slice(offset+3,-2):'',url=/[a-z][a-z0-9+.-]*:\/\//i.test(raw),value=url?'':raw;
            return [name,{status:'observed',variable_mode:true,variable_caption:url?caption.slice(0,offset)+' ( [redacted] )':caption,row_id:String(selected[0].internalId),value,value_length_utf16:value.length,truncated:value.length>2048,owner_ref:refOf(es[0]),enabled:enabled(es[0]),read_only:true,value_kind:'selected_variable'}];
          }
        }
        const owners=(tids.get(base+key)??[]).filter(e=>wizardForms[0].contains(e) && visible(e) && !sensitive(e));
        const inputs=owners.length===1?dom.filter(e=>{charge();return owners[0].contains(e)
          && e.matches('input:not([type="hidden"]),textarea') && visible(e) && !sensitive(e);}):[];
        if(owners.length!==1 || inputs.length!==1)return [name,{status:owners.length>1 || inputs.length>1?'ambiguous':'unobserved'}];
        const input=inputs[0],value=String(input.value??'');
        // URLs can embed basic-auth credentials or query tokens. The local
        // source readback never persists such URLs as a newly structured value.
        if(name==='source_path' && /[a-z][a-z0-9+.-]*:\/\//i.test(value))return [name,{status:'redacted',value_kind:'url'}];
        const limit=name==='source_path'?2048:256;
        return [name,{status:'observed',value:value.slice(0,limit),value_length_utf16:value.length,truncated:value.length>limit,
          input_ref:refOf(input),owner_ref:refOf(owners[0]),enabled:enabled(input),read_only:input.readOnly===true,
          value_kind:'displayed_input_text'}];
      }));
      for(const [name,key] of Object.entries({first_line_as_title:'edtFirstLineAsTitle',parallel_processing:'chkParallelProcessing'})) {
      const ownerTid=base+key+';ValueControl';
      const owners=(tids.get(ownerTid)??[]).filter(e=>wizardForms[0].contains(e) && visible(e) && !sensitive(e));
      const displays=(tids.get(ownerTid+';DisplayEl')??[]).filter(e=>owners.length===1 && owners[0].contains(e) && visible(e) && !sensitive(e));
      fields[name]=owners.length===1 && displays.length===1 && displays[0].matches('.x-form-checkbox')
        ?{status:'observed',value:owners[0].classList.contains('x-form-cb-checked'),owner_ref:refOf(owners[0]),
          display_ref:refOf(displays[0]),enabled:enabled(displays[0]),value_kind:'loginom_ext_checkbox'}
        :{status:owners.length>1 || displays.length>1?'ambiguous':'unobserved'};
      }
      wizard.import_source={status:'draft_ui_values',settings_applied:false,file_bytes_verified:false,schema_complete:false,fields};
    }
    const wizardFields=new Map(),wizardCombos=new Map();
    // Done «Описание узла» of any prepared node's own settings wizard. Its title
    // picker exists only where the page renders cbxNodeTitleMode.
    if(wizard.stage==='done'&&preparedSettingsCrumb) {
      const f=wizard.completion?.fields.label_mode;
      if(f?.status==='observed'&&!f.truncated&&f.enabled)wizardCombos.set(wizard.root_tid+';DoneWizard;cbxNodeTitleMode',
        {name:'label_mode',scope:'node_title',root_ref:wizard.root_ref,owner_ref:f.owner_ref,input_ref:f.input_ref,value:f.value});
    }
    if(wizard.status==='observed'&&wizard.stage==='text_import_file') {
      for(const [name,key] of Object.entries({encoding:'edtCodePage',file_info:'cbbFileInfoColumnsType',max_threads:'cbbMaxThreadCount'})) {
      const f=wizard.import_source?.fields?.[name];
      if(f?.status==='observed'&&f.enabled&&!f.truncated)wizardCombos.set(wizard.root_tid+';ImportTextFilePreviewWizard;'+key+';ValueControl',
        {name,scope:'import_source',owner_ref:f.owner_ref,input_ref:f.input_ref,root_ref:wizard.root_ref,value:f.value});
      }
    }
    if(wizard.status==='observed'&&wizard.stage==='field_parameters'&&!wizard.reform_parameters){
      const ownerTid=wizard.root_tid+';ReformColumnsWizard;pedDataSourceCachingMethod;ValueControl';
      const owners=(tids.get(ownerTid)??[]).filter(e=>wizardForms[0].contains(e)&&visible(e)&&!sensitive(e));
      const inputs=owners.length===1?dom.filter(e=>owners[0].contains(e)&&e.matches('input')&&visible(e)&&!sensitive(e)):[];
      if(inputs.length===1){
        const input=inputs[0],value=String(input.value??''),owner_ref=refOf(owners[0]),input_ref=refOf(input);
        wizard.settings={status:'draft_ui_values',applied_verified:false,fields:{caching:{status:'observed',value:value.slice(0,256),value_length_utf16:value.length,
          truncated:value.length>256,enabled:enabled(input),read_only:input.readOnly===true,owner_ref,input_ref}}};
        if(enabled(input)&&value.length<=256)wizardCombos.set(ownerTid,{name:'caching',scope:'reform_node',owner_ref,input_ref,root_ref:wizard.root_ref,value});
      }
    }
    const reformParams=wizard.reform_parameters;
    if(reformParams?.status==='observed' && reformParams.selected_column && Object.keys(reformParams.fields??{}).length===7
      && Object.values(reformParams.fields).every(f=>f.status==='observed' && !f.truncated)) {
      for(const [name,key] of Object.entries({type_label:'cbxDataType',data_kind:'cbxDataKind',usage:'cbxUsageType',caching:'cntMain;cbxCachingMethod'})) {
       const field=reformParams.fields[name];
       if(field.enabled && !field.read_only)
        wizardCombos.set(reformParams.root_tid+';'+key,{name,scope:'reform_column',
          owner_ref:field.owner_ref,input_ref:field.input_ref,root_ref:wizard.root_ref,parameter_root_ref:reformParams.root_ref,
          selected_column:reformParams.selected_column,value:field.value});
      }
      if(reformParams.portal_bound)for(const name of ['name','label']) {
        const field=reformParams.fields[name],input=dom.find(e=>refOf(e)===field.input_ref);
        if(input&&field.enabled&&!field.read_only)wizardFields.set(input,{name,scope:'reform_column',max_length_utf16:128,stage:wizard.stage,
          root_ref:reformParams.root_ref,wizard_root_ref:wizard.root_ref,owner_ref:field.owner_ref,selected_column:reformParams.selected_column});
      }
    }

    if(wizard.status==='observed' && ['output_mapping','input_mapping'].includes(wizard.stage)) {
      const editorForm=wizard.stage==='input_mapping'?'EditTuneColumnDefForm':'EditColumnDefForm';
      const forms=[...(tids.get(wizard.root_tid+';'+editorForm)??[]),...(tids.get(editorForm)??[])].filter(e=>visible(e) && !sensitive(e));
      const base=forms.length===1?getTid(forms[0]):wizard.root_tid+';'+editorForm;
      // Loginom 7.4 also hosts this editor as a global modal. Its one native
      // record must be the selected record of the active mapping grid.
      let portalBound=base!==editorForm;
      if(!portalBound && forms.length===1) {
        const form=forms[0],native=globalThis.Ext?.getCmp?.(form.id)?.Controller;
        const active=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
        const grids=['ColumnsMappingEngineOutputPortWizard','DerivedDataSourceOutputSocketWizard','DataSetOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard','TuneDataSourceMappingWizard','TuneDataSourceInputPortWizard']
          .flatMap(form=>tids.get(wizard.root_tid+';'+form+';grdTargetColumns;tbl')??[])
          .filter(grid=>wizardForms[0].contains(grid)&&visible(grid));
        const view=grids.length===1?globalThis.Ext?.getCmp?.(grids[0].id):null,store=view?.getStore?.();
        const selected=grids.length===1?[...grids[0].querySelectorAll('table.x-grid-item-selected')]:[];
        const record=native?.Records?.[0],index=selected.length===1?Number(selected[0].getAttribute('data-recordindex')):-1;
        portalBound=form.matches('.x-window') && native?.FView?.el?.dom===form && native.FAddMode===false
          && native.Records.length===1 && record?.isModel===true && active?.FView?.el?.dom===wizardForms[0]
          && view?.el?.dom===grids[0] && store?.$className==='Ext.data.Store' && !store.isLoading?.()
          && Number.isSafeInteger(index) && index>=0 && store.getAt?.(index)===record
          && selected[0].getAttribute('data-recordid')===String(record.internalId)
          && selected[0].getAttribute('data-boundview')===grids[0].id;
      }
      if(forms.length) {
        wizard.column_parameters={status:forms.length===1&&portalBound?'observed':'ambiguous',applied_verified:false};
        if(forms.length===1&&portalBound) {
          const selected=(wizard.output_columns?.fields??[]).filter(field=>field.status==='observed' && dom.some(e=>{charge();return state.ids.get(e)===field.name_ref && e.closest('table')?.classList.contains('x-grid-item-selected');}));
          const selection=selected.length===1?selected[0]:null;
          wizard.column_parameters.root_tid=base;wizard.column_parameters.portal_bound=portalBound;wizard.column_parameters.root_ref=refOf(forms[0]);wizard.column_parameters.selected_column=selection;
          wizard.column_parameters.fields=Object.fromEntries(Object.entries({name:'edtName',label:'edtDisplayName',type_label:'cbxDataType',data_kind:'cbxDataKind',usage:'cbxUsageType'}).map(([name,key])=>{
            const owners=(tids.get(base+';'+key)??[]).filter(e=>forms[0].contains(e) && visible(e) && !sensitive(e));
            const inputs=owners.length===1?dom.filter(e=>{charge();return owners[0].contains(e) && e.matches('input') && visible(e) && !sensitive(e);}):[];
            if(inputs.length!==1)return [name,{status:inputs.length>1?'ambiguous':'unobserved'}];
            const input=inputs[0],value=String(input.value??''),rawMax=input.getAttribute('maxlength');
            const nativeMax=rawMax!==null && /^\d+$/.test(rawMax) && Number.isSafeInteger(Number(rawMax))?Number(rawMax):256;
            if(['name','label'].includes(name) && selection && value.length<=256 && enabled(input) && !input.readOnly)
              wizardFields.set(input,{name,scope:'output_column',max_length_utf16:Math.min(nativeMax,256),stage:wizard.stage,
                root_ref:refOf(forms[0]),wizard_root_ref:wizard.root_ref,owner_ref:refOf(owners[0]),selected_column:selection});
            if((name==='type_label'||name==='usage'&&wizard.stage==='input_mapping'&&(tids.get(wizard.root_tid+';TuneDataSourceInputPortWizard;grdTargetColumns;tbl')??[]).some(visible)) && selection && value.length<=256 && enabled(input))
              wizardCombos.set(base+';'+key,{name,scope:'output_column',owner_ref:refOf(owners[0]),input_ref:refOf(input),
                root_ref:wizard.root_ref,parameter_root_ref:refOf(forms[0]),selected_column:selection,value});
            return [name,{status:'observed',value:value.slice(0,256),value_length_utf16:value.length,truncated:value.length>256,
              input_ref:refOf(input),owner_ref:refOf(owners[0]),enabled:enabled(input),read_only:input.readOnly===true}];
          }));
        }
      }
    }

    if(wizard.column_parameters && (Object.values(wizard.column_parameters.fields??{}).length!==5
      || Object.values(wizard.column_parameters.fields??{}).some(f=>f.status!=='observed' || f.truncated))) {
      for(const [input,field] of wizardFields)if(field.scope==='output_column')wizardFields.delete(input);
      for(const [owner,field] of wizardCombos)if(field.scope==='output_column')wizardCombos.delete(owner);
    }
    if(wizard.status==='observed' && wizard.stage==='calculator') {
      // This native dialog is a sibling of the wizard, not its descendant.
      // E2E sCalculator.edit: expose bounded UI values, never applied proof.
      const base=wizard.root_tid+';ExprDataEditForm';
      const forms=(tids.get(base)??[]).filter(e=>visible(e) && !sensitive(e));
      if(forms.length) {
        wizard.expression_parameters={status:forms.length===1?'observed':'ambiguous',applied_verified:false};
        if(forms.length===1) {
          wizard.expression_parameters.root_ref=refOf(forms[0]);
          const selected=all.filter(e=>{charge();return (getTid(e)??'').startsWith(wizard.root_tid+';CalcDataWizard;colExpressionName_') && visible(e) && !sensitive(e) && e.closest('table')?.classList.contains('x-grid-item-selected');});
          const selectedExpression=selected.length===1?{ref:refOf(selected[0]),tid:getTid(selected[0]),label:textOf(selected[0],true)}:null;
          wizard.expression_parameters.selected_expression=selectedExpression;
          wizard.expression_parameters.fields=Object.fromEntries(Object.entries({name:'edtName',label:'edtDisplayName',type_label:'cbxDataType'}).map(([name,key])=>{
            const owners=(tids.get(base+';'+key)??[]).filter(e=>forms[0].contains(e) && visible(e) && !sensitive(e));
            const inputs=owners.length===1?dom.filter(e=>{charge();return owners[0].contains(e) && e.matches('input') && visible(e) && !sensitive(e);}):[];
            if(owners.length!==1 || inputs.length!==1)return [name,{status:owners.length>1 || inputs.length>1?'ambiguous':'unobserved'}];
            const value=String(inputs[0].value??''),input=inputs[0];
            const rawMax=input.getAttribute('maxlength'),nativeMax=rawMax!==null && /^\d+$/.test(rawMax) && Number.isSafeInteger(Number(rawMax))?Number(rawMax):null;
            if(['name','label'].includes(name) && selectedExpression && value.length<=256 && !/[\0\r\n]/.test(value) && enabled(input) && !input.readOnly)
              wizardFields.set(input,{name,scope:'expression_parameter',max_length_utf16:Math.min(256,nativeMax??256),stage:wizard.stage,
                root_ref:refOf(forms[0]),wizard_root_ref:wizard.root_ref,owner_ref:refOf(owners[0]),selected_expression:selectedExpression});
            if(name==='type_label' && selectedExpression && value.length<=256 && enabled(input))
              wizardCombos.set(base+';'+key,{name,scope:'expression_parameter',owner_ref:refOf(owners[0]),input_ref:refOf(input),
                root_ref:wizard.root_ref,parameter_root_ref:refOf(forms[0]),selected_expression:selectedExpression,value});
            return [name,{status:'observed',value:value.slice(0,256),value_length_utf16:value.length,truncated:value.length>256,
              input_ref:refOf(inputs[0]),owner_ref:refOf(owners[0]),enabled:enabled(inputs[0]),read_only:inputs[0].readOnly===true}];
          }));
          wizard.expression_parameters.options=Object.fromEntries(Object.entries({intermediate:'chbIntermediate',cached:'chbCached'}).map(([name,key])=>{
            const owners=tids.get(base+';'+key)??[],inputs=tids.get(base+';'+key+';InputEl')??[],displays=tids.get(base+';'+key+';DisplayEl')??[];
            const known=owners.length===1 && inputs.length===1 && displays.length===1
              && forms[0].contains(owners[0]) && owners[0].contains(inputs[0]) && owners[0].contains(displays[0])
              && [owners[0],inputs[0],displays[0]].every(e=>visible(e) && !sensitive(e))
              && inputs[0].matches('input.x-form-checkbox') && displays[0].matches('.x-form-checkbox');
            return [name,known?{status:'observed',value:owners[0].classList.contains('x-form-cb-checked'),
              owner_ref:refOf(owners[0]),input_ref:refOf(inputs[0]),display_ref:refOf(displays[0]),enabled:enabled(inputs[0]),
              source:'loginom_ext_checkbox',applied_verified:false}:{status:'unobserved'}];
          }));
        }
      }
    }
    if(wizard.status==='observed'&&wizard.stage==='sorting'){
      const ownerTid=wizard.root_tid+';SortingWizard;SortingColumnCollection;cbxMaxThreadCount;ValueControl';
      // The boundlist is an observation root; its exact native owner is outside that subtree.
      const owners=[...document.querySelectorAll('[data-tid='+JSON.stringify(ownerTid)+']')],inputs=owners.length===1?[...owners[0].querySelectorAll('input')].filter(visible):[];
      if(owners.length===1&&inputs.length===1&&wizardForms[0].contains(owners[0])&&enabled(inputs[0])&&!sensitive(owners[0])&&!sensitive(inputs[0])){
        const value=String(inputs[0].value??'');
        if(value.length<=256){
          const owner_ref=refOf(owners[0]),input_ref=refOf(inputs[0]);
          wizardCombos.set(ownerTid,{name:'max_threads',scope:'sorting',owner_ref,input_ref,root_ref:wizard.root_ref,value});
          wizard.settings={status:'draft_ui_values',applied_verified:false,fields:{max_threads:{status:'observed',value,value_length_utf16:value.length,truncated:false,owner_ref,input_ref,enabled:true,read_only:inputs[0].readOnly===true}}};
        }
      }
    }
    if(wizard.status==='observed'&&wizard.stage==='col_union'){
      const fields={};
      for(const [name,key] of [['padding','pedRowsPaddingType'],['row_count','pedTailsAlignType']]){
        const ownerTid=wizard.root_tid+';ColUnionDataWizard;'+key+';ValueControl';
        const owners=tids.get(ownerTid)??[],inputs=owners.length===1?[...owners[0].querySelectorAll('input')].filter(visible):[];
        const owned=owners.length===1&&inputs.length===1&&wizardForms[0].contains(owners[0])&&!sensitive(owners[0])&&!sensitive(inputs[0]);
        if(!owned){fields[name]={status:'unobserved'};continue;}
        const value=String(inputs[0].value??''),owner_ref=refOf(owners[0]),input_ref=refOf(inputs[0]);
        if(enabled(inputs[0])&&value.length<=256)
          wizardCombos.set(ownerTid,{name,scope:'col_union',owner_ref,input_ref,root_ref:wizard.root_ref,value});
        fields[name]={status:'observed',value:value.slice(0,256),value_length_utf16:value.length,truncated:value.length>256,
          owner_ref,input_ref,enabled:enabled(inputs[0]),read_only:inputs[0].readOnly===true,value_kind:'displayed_input_text'};
      }
      wizard.settings={status:'draft_ui_values',applied_verified:false,fields};
    }
    if(wizard.status==='observed' && ['ungroup','ungroup_seasonal'].includes(wizard.stage)) {
      const seasonal=wizard.stage==='ungroup_seasonal',base=wizard.root_tid+(seasonal?';UngroupDataWizard-1;':';UngroupDataWizard;');
      for(const key of seasonal?['pedSeasonalityPeriod;ValueControl']:['pedUngroupMethod;ValueControl','pedRoundFormat;ValueControl','pedBalanceMethod;ValueControl','grdUngroupColumns;tbl;celleditor;cbx','grdSupportColumns;tbl;celleditor;cbx']){
        const owners=tids.get(base+key)??[],inputs=owners.length===1?[...owners[0].querySelectorAll('input')].filter(visible):[];
        if(owners.length===1&&inputs.length===1&&wizardForms[0].contains(owners[0])&&enabled(inputs[0])&&!sensitive(inputs[0]))
          wizardCombos.set(base+key,{name:key,scope:'ungroup',owner_ref:refOf(owners[0]),input_ref:refOf(inputs[0]),root_ref:wizard.root_ref,value:String(inputs[0].value??'')});
      }
    }
    if(wizard.status==='observed' && wizard.stage==='join') {
      const ownerTid=wizard.root_tid+';JoinDataWizard;pedJoinType;ValueControl';
      const owners=tids.get(ownerTid)??[], inputs=owners.length===1?[...owners[0].querySelectorAll('input')].filter(visible):[];
      if(owners.length===1&&inputs.length===1&&wizardForms[0].contains(owners[0])&&enabled(inputs[0])&&!sensitive(inputs[0]))
        wizardCombos.set(ownerTid,{name:'join_mode',scope:'join',owner_ref:refOf(owners[0]),input_ref:refOf(inputs[0]),root_ref:wizard.root_ref,value:String(inputs[0].value??'')});
    }
    if(wizard.status==='observed' && ['text_export_params','text_export_format','excel_export','lgd_export'].includes(wizard.stage)) {
      const lgd=wizard.stage==='lgd_export',excel=wizard.stage==='excel_export',first=wizard.stage==='text_export_params',base=wizard.root_tid+';'+(lgd?'ExportNativeParamsWizard':excel?'ExportExcelFilePreviewWizard':first?'ExportTextFileParamsWizard':'ExportTextFilePreviewWizard')+';';
      const fields=lgd?{destination:'edtFileName',compression:'cbbCompression',checksum:'cbbWriteChecksum'}:excel?{destination:'edtFileName',sheet_name:'edtSheetName',file_type:'cbbFileType',header:'cbbHeadersRow',number_format:'cbbFloatFormat',decimal_count:'pedDecimalCount'}:first?{destination:'edtFileName',text_qualifier:'edtTextQualifier',decimal_separator:'edtDecimalSeparator',date_separator:'edtDateSeparator',time_separator:'edtTimeSeparator',true_value:'edtValueTrue',false_value:'edtValueFalse',null_marker:'edtValueNull',date_format:'edtDateFormat',time_format:'edtTimeFormat'}
        :{delimiter:'edtDelimiterChar',encoding:'edtCodePage',line_ending:'edtLineEnding',header:'edtCaptionType'};
      wizard.settings={status:'draft_ui_values',applied_verified:false,fields:Object.fromEntries(Object.entries(fields).map(([name,key])=>{
        const ownerTid=base+key+';ValueControl',owners=(tids.get(ownerTid)??[]).filter(e=>wizardForms[0].contains(e)&&visible(e)&&!sensitive(e));
        const inputs=owners.length===1?[...owners[0].querySelectorAll('input')].filter(e=>visible(e)&&!sensitive(e)):[];
        const switches=(tids.get(base+key+';SwitchButton')??[]),sw=switches.length===1?globalThis.Ext?.getCmp?.(switches[0].id):null;
        if(owners.length!==1||inputs.length!==1||sw?.pressed!==false)return [name,{status:'unobserved_or_variable'}];
        const input=inputs[0],value=String(input.value??''),limit=name==='destination'?512:256;
        if(value.length<=limit&&enabled(input)) {
          if(!['destination','sheet_name',...(excel?['decimal_count']:[])].includes(name))wizardCombos.set(ownerTid,{name,owner_ref:refOf(owners[0]),input_ref:refOf(input),root_ref:wizard.root_ref,value});
          if(['destination','sheet_name','time_format',...(excel?['decimal_count']:[])].includes(name)&&!input.readOnly&&!/[\0\r\n]/.test(value))wizardFields.set(input,{name,scope:'export_format',max_length_utf16:limit,stage:wizard.stage,root_ref:wizard.root_ref,owner_ref:refOf(owners[0])});
        }
        return [name,{status:'observed',value:value.slice(0,limit),value_length_utf16:value.length,truncated:value.length>limit,
          enabled:enabled(input),read_only:input.readOnly===true,source_tid:ownerTid,input_ref:refOf(input),owner_ref:refOf(owners[0]),value_kind:'displayed_input_text'}];
      }))};
    }
    if(wizard.status==='observed' && wizard.stage==='text_import_format') {
      const base=wizard.root_tid+';ImportTextFileParamsWizard;';
      const fields={delimiter:'edtDelimiterChar',text_qualifier:'edtTextQualifier',null_marker:'edtValueNull',decimal_separator:'edtDecimalSeparator',date_format:'edtDateFormat',date_separator:'edtDateSeparator',auto_detect_columns:'cbbAutoDetectColumnsMode'};
      wizard.settings={status:'draft_ui_values',applied_verified:false,fields:Object.fromEntries(Object.entries(fields).map(([name,key])=>{
        const owners=(tids.get(base+key+';ValueControl')??[]).filter(item=>wizardForms[0].contains(item) && visible(item) && !sensitive(item));
        const inputs=owners.length===1?dom.filter(item=>{charge();return owners[0].contains(item) && item.matches('input:not([type="hidden"]),textarea') && visible(item) && !sensitive(item);}):[];
        if(owners.length!==1 || inputs.length!==1)return [name,{status:owners.length>1 || inputs.length>1?'ambiguous':'unobserved'}];
        const input=inputs[0],value=String(input.value??'');
        const ownerTid=base+key+';ValueControl';
        if(enabled(input) && value.length<=256)wizardCombos.set(ownerTid,{name,owner_ref:refOf(owners[0]),input_ref:refOf(input),root_ref:wizard.root_ref,value});
        const rawMax=input.getAttribute('maxlength'),nativeMax=rawMax!==null && /^\d+$/.test(rawMax) && Number.isSafeInteger(Number(rawMax))?Number(rawMax):null;
        if(value.length<=256 && !/[\0\r\n]/.test(value) && !input.readOnly && enabled(input))
          wizardFields.set(input,{name,scope:'import_format',max_length_utf16:Math.min(256,nativeMax??256),stage:wizard.stage,root_ref:refOf(wizardForms[0]),owner_ref:refOf(owners[0])});
        return [name,{status:'observed',value:value.slice(0,256),value_length_utf16:value.length,truncated:value.length>256,
          enabled:enabled(input),read_only:input.readOnly===true,source_tid:ownerTid,input_ref:refOf(input),owner_ref:refOf(owners[0]),value_kind:'displayed_input_text',native_max_length_utf16:nativeMax}];
      }))};
      // Added fields stay absent when unobserved so older guards over every setting are unchanged.
      if(wizard.settings.fields.auto_detect_columns.status!=='observed')delete wizard.settings.fields.auto_detect_columns;
      const rowsTid=base+'ColumnDefsTuning;seReadRowCount';
      const rowsOwners=(tids.get(rowsTid)??[]).filter(e=>wizardForms[0].contains(e)&&visible(e)&&!sensitive(e));
      const rowsInputs=rowsOwners.length===1?dom.filter(e=>{charge();return rowsOwners[0].contains(e)&&e.matches('input:not([type="hidden"])')&&visible(e)&&!sensitive(e);}):[];
      if(rowsInputs.length===1&&/^[0-9]{1,7}$/.test(String(rowsInputs[0].value))) {
        const input=rowsInputs[0],value=String(input.value);
        if(enabled(input)&&!input.readOnly)wizardFields.set(input,{name:'analysis_rows',scope:'import_format',max_length_utf16:7,stage:wizard.stage,root_ref:refOf(wizardForms[0]),owner_ref:refOf(rowsOwners[0])});
        wizard.settings.fields.analysis_rows={status:'observed',value,value_length_utf16:value.length,truncated:false,enabled:enabled(input),read_only:input.readOnly===true,
          source_tid:rowsTid,input_ref:refOf(input),owner_ref:refOf(rowsOwners[0]),value_kind:'displayed_input_text'};
      }
      const multipleTid=base+'edtMultipleDelimiters;ValueControl';
      const multipleOwners=(tids.get(multipleTid)??[]).filter(e=>wizardForms[0].contains(e)&&visible(e)&&!sensitive(e));
      const multipleDisplays=(tids.get(multipleTid+';DisplayEl')??[]).filter(e=>multipleOwners.length===1&&multipleOwners[0].contains(e)&&visible(e)&&!sensitive(e));
      wizard.settings.fields.multiple_delimiters=multipleOwners.length===1&&multipleDisplays.length===1&&multipleDisplays[0].matches('.x-form-checkbox')
        ?{status:'observed',value:multipleOwners[0].classList.contains('x-form-cb-checked'),owner_ref:refOf(multipleOwners[0]),
          display_ref:refOf(multipleDisplays[0]),root_ref:wizard.root_ref,enabled:enabled(multipleDisplays[0]),value_kind:'loginom_ext_checkbox'}
        :{status:multipleOwners.length>1||multipleDisplays.length>1?'ambiguous':'unobserved'};
      const variantTid=base+'edtVariantAsGeneralType;ValueControl';
      const variantOwners=(tids.get(variantTid)??[]).filter(e=>wizardForms[0].contains(e)&&visible(e)&&!sensitive(e));
      const variantDisplays=(tids.get(variantTid+';DisplayEl')??[]).filter(e=>variantOwners.length===1&&variantOwners[0].contains(e)&&visible(e)&&!sensitive(e));
      if(variantOwners.length||variantDisplays.length)wizard.settings.fields.variant_as_general_type=variantOwners.length===1&&variantDisplays.length===1&&variantDisplays[0].matches('.x-form-checkbox')
        ?{status:'observed',value:variantOwners[0].classList.contains('x-form-cb-checked'),owner_ref:refOf(variantOwners[0]),
          display_ref:refOf(variantDisplays[0]),root_ref:wizard.root_ref,enabled:enabled(variantDisplays[0]),value_kind:'loginom_ext_checkbox'}
        :{status:variantOwners.length>1||variantDisplays.length>1?'ambiguous':'unobserved'};
      // E2E sColumnDefsTuning: properties are rows; field identity is a column
      // index. These are rendered draft settings, never complete output schema.
      scanStage='import_definitions';
      const columnBase=base+'ColumnDefsTuning;grdSettings;grd-1;normalHeaderCt;';
      const definitionElements=importFieldBase===columnBase
        ? [...wizardForms[0].querySelectorAll('[data-tid^='+JSON.stringify(columnBase)+']')].filter(e=>{
          charge();return /^\d{1,4}(?:_[0-4])?$/.test(getTid(e).slice(columnBase.length));}) : all;
      if(importFieldBase===columnBase&&definitionElements.length>6000) {
        throw scanLimitError('elements','Import definition inventory exceeds 1000 fields');
      }
      // Native hit-testing also scales with the rendered preview. Allow up
      // to 4 ms per field; generic time and the element/work limits stay fixed.
      if(importFieldBase===columnBase)maxMs+=4*Math.ceil(definitionElements.length/6);
      const definitionTids=new Map();
      for(const element of definitionElements) {
        const tid=getTid(element),matches=definitionTids.get(tid)??[];matches.push(element);definitionTids.set(tid,matches);
      }
      const headers=definitionElements.filter(e=>{charge();const tid=getTid(e);return tid?.startsWith(columnBase)
        && /^\d{1,4}$/.test(tid.slice(columnBase.length)) && visible(e) && !sensitive(e);});
      const indexes=[...new Set(headers.map(e=>getTid(e).slice(columnBase.length)))];
      const types={'Целый':'integer','Вещественный':'real','Строковый':'string','Логический':'boolean','Дата/Время':'datetime','Переменный':'variant'};
      const readColumn=(index,retain=true)=>{
        const cells=[0,1,2,3,4].map(row=>(definitionTids.get(columnBase+index+'_'+row)??[])
          .filter(e=>visible(e) && !sensitive(e) && wizardForms[0].contains(e)));
        const unique=headers.filter(e=>getTid(e)===columnBase+index).length===1 && cells.every(es=>es.length===1);
        if(!unique)return {index:Number(index),status:'unobserved_or_ambiguous'};
        const values=cells.slice(0,4).map(es=>textOf(es[0],true));
        const checks=cells[4][0].querySelectorAll('.x-grid-checkcolumn');charge();
        const used=checks.length===1 && visible(checks[0]) && !sensitive(checks[0]) ? checks[0].classList.contains('x-grid-checkcolumn-checked'):null;
        if(values.some(v=>!v || v.length>120) || !types[values[2]] || used===null)
          return {index:Number(index),status:'unobserved_or_ambiguous'};
        return {index:Number(index),status:'observed',header_ref:refOf(headers.find(e=>getTid(e)===columnBase+index),retain),name:values[0],label:values[1],label_associated:cells[1][0].classList.contains('bg-associated-value'),type:types[values[2]],data_kind:values[3],used,
          cell_refs:Object.fromEntries(['name','label','type','data_kind','used'].map((key,i)=>[key,refOf(cells[i][0],retain)]))};
      };
      const offset=columnPage?.offset??0,limit=columnPage?.limit??8;
      const columns=indexes.slice(offset,offset+limit).map(index=>readColumn(index));
      // The cell's old text is hidden while the floating editor is open.
      // Bind the draft input to one selected property; never promote it to an
      // applied column value. Choice actions require the whole column binding.
      const editorBase=base+'ColumnDefsTuning;grdSettings;grd-1;tbl;';
      const editors=all.filter(e=>{charge();const tid=getTid(e);return tid?.startsWith(editorBase)
        && /^celleditor(?:-\d+)?;(?:cbx|txt)$/.test(tid.slice(editorBase.length)) && visible(e) && !sensitive(e) && wizardForms[0].contains(e);});
      if(editors.length) {
        wizard.import_column_editor={status:'unobserved_or_ambiguous',settings_applied:false};
        const selected=all.filter(e=>{charge();const tid=getTid(e);return tid?.startsWith(columnBase)
          && /^\d{1,4}_[0-4]$/.test(tid.slice(columnBase.length)) && visible(e) && !sensitive(e)
          && wizardForms[0].contains(e) && e.classList.contains('x-grid-cell-selected');});
        if(editors.length===1 && selected.length===1) {
          const [index,row]=getTid(selected[0]).slice(columnBase.length).split('_');
          const nativeInputs=editors[0].querySelectorAll('input:not([type="hidden"])');charge();
          const inputs=[...nativeInputs].filter(e=>{charge();return visible(e) && !sensitive(e);});
          const boundCells=[0,1,2,3,4].map(r=>(definitionTids.get(columnBase+index+'_'+r)??[]).filter(e=>visible(e) && !sensitive(e) && wizardForms[0].contains(e)));
          const value=inputs.length===1?String(inputs[0].value??''):'';
          const name=boundCells[0].length===1?textOf(boundCells[0][0],true):'',label=boundCells[1].length===1?textOf(boundCells[1][0],true):'';
          const canonical=row==='2'?types[value]:row==='3' && ['Неопределенное','Непрерывный','Дискретный'].includes(value)?value:null;
          if(canonical && name && name.length<=120 && label && label.length<=120 && inputs.length===1)
            wizard.import_column_editor={status:'observed',index:Number(index),name,label,property:row==='2'?'type':'data_kind',
              value,canonical_value:canonical,input_ref:refOf(inputs[0]),owner_ref:refOf(editors[0]),cell_ref:refOf(selected[0]),
              enabled:enabled(inputs[0]),settings_applied:false};
          const checks=boundCells[4].length===1?boundCells[4][0].querySelectorAll('.x-grid-checkcolumn'):[];charge();
          const used=checks.length===1 && visible(checks[0]) && !sensitive(checks[0])?checks[0].classList.contains('x-grid-checkcolumn-checked'):null;
          const otherRow=row==='2'?3:2,otherValue=boundCells[otherRow]?.length===1?textOf(boundCells[otherRow][0],true):'';
          const otherCanonical=row==='2'?['Неопределенное','Непрерывный','Дискретный'].includes(otherValue)?otherValue:null:types[otherValue];
          if(wizard.import_column_editor.status==='observed' && boundCells.every(es=>es.length===1)
            && headers.filter(e=>getTid(e)===columnBase+index).length===1 && used!==null && otherCanonical) {
            Object.assign(wizard.import_column_editor,{used,header_ref:refOf(headers.find(e=>getTid(e)===columnBase+index)),
              other_property:row==='2'?'data_kind':'type',other_value:otherCanonical,
              cell_refs:Object.fromEntries(['name','label','type','data_kind','used'].map((key,i)=>[key,refOf(boundCells[i][0])]))});
            const pickers=(tids.get(getTid(editors[0])+';trg_picker')??[]).filter(e=>visible(e) && !sensitive(e));
            const pickerReady=pickers.length===1 && editors[0].contains(pickers[0]) && enabled(pickers[0]) && enabled(inputs[0]);
            wizard.import_column_editor.picker_status=pickerReady?'observed':pickers.length>1?'ambiguous':'unobserved';
            if(pickerReady)wizard.import_column_editor.picker_ref=refOf(pickers[0]);
            if(enabled(inputs[0]))wizardCombos.set(getTid(editors[0]),{name:wizard.import_column_editor.property,scope:'import_column',
              root_ref:wizard.root_ref,owner_ref:refOf(editors[0]),input_ref:refOf(inputs[0]),value});
          }

          if(['0','1'].includes(row) && getTid(editors[0]).endsWith(';txt') && boundCells.every(es=>es.length===1)
            && inputs.length===1 && headers.filter(e=>getTid(e)===columnBase+index).length===1) {
            // Ext temporarily hides the old cell text underneath the editor.
            // Retain it solely as the original-value binding, never as an
            // applied value or evidence of a complete configured page.
            const oldNodes=[...selected[0].querySelectorAll('.x-grid-cell-inner')];
            const original=oldNodes.length===1?String(oldNodes[0].textContent??''):null;
            const originalName=row==='0'?original:name,originalLabel=row==='1'?original:label;
            const type=types[textOf(boundCells[2][0],true)],kind=textOf(boundCells[3][0],true);
            if(original!==null && original.length<=120 && originalName && originalName.length<=120
              && originalLabel && originalLabel.length<=120 && value.length<=120 && !/[\x00-\x1f]/.test(value)
              && used!==null && type && ['Неопределенное','Непрерывный','Дискретный'].includes(kind)) {
              wizard.import_column_editor={status:'observed',index:Number(index),name:originalName,label:originalLabel,
                property:row==='0'?'name':'label',value,original_value:original,type,data_kind:kind,used,
                label_associated:boundCells[1][0].classList.contains('bg-associated-value'),
                input_ref:refOf(inputs[0]),owner_ref:refOf(editors[0]),cell_ref:refOf(selected[0]),
                header_ref:refOf(headers.find(e=>getTid(e)===columnBase+index)),enabled:enabled(inputs[0]),
                settings_applied:false,picker_status:'not_applicable'};
            }
          }
        }
      }
      // Configured definitions are complete only when the whole bounded native
      // grid is visible. This says nothing about source bytes or output schema.
      const gridTid=base+'ColumnDefsTuning;grdSettings;grd-1';
      let coverage={status:'partial',source_schema_verified:false};
      const grids=tids.get(gridTid)??[],headerContainers=tids.get(gridTid+';normalHeaderCt')??[],bodies=tids.get(gridTid+';tbl')??[];
      const contained=(element,container)=>{
        if(!visible(element) || sensitive(element))return false;
        const b=boxOf(element),c=boxOf(container),vw=globalThis.innerWidth,vh=globalThis.innerHeight;
        return [b.x,b.y,b.width,b.height,c.x,c.y,c.width,c.height,vw,vh].every(Number.isFinite)
          && vw>0 && vh>0 && geometryInside(b,{x:0,y:0,width:vw,height:vh},element)
          && geometryInside(b,c,element);
      };
      const noOverflow=e=>Number.isFinite(e.clientWidth) && Number.isFinite(e.scrollWidth)
        && e.clientWidth>0 && e.scrollWidth<=e.clientWidth;
      if(grids.length===1 && headerContainers.length===1 && bodies.length===1) {
        const grid=grids[0],container=headerContainers[0],body=bodies[0];
        const nativeHeaders=[...container.querySelectorAll('.x-column-header')];charge();
        const indexed=all.filter(e=>{charge();return (getTid(e)??'').startsWith(columnBase)
          && /^\d+$/.test(getTid(e).slice(columnBase.length));});
        const ordered=[...indexed].sort((a,b)=>Number(getTid(a).slice(columnBase.length))-Number(getTid(b).slice(columnBase.length)));
        const count=ordered.length;
        const first=nativeHeaders.filter(e=>{charge();return e.classList.contains('x-column-header-first');});
        const last=nativeHeaders.filter(e=>{charge();return e.classList.contains('x-column-header-last');});
        // Loginom reserves the preview's vertical scrollbar in this header.
        // Its scrollWidth can include that empty gutter even when every field
        // fits. Accept only the measured gutter, with all content inside the
        // actual client area; real horizontal clipping remains partial.
        const untransformed=ancestorCheck(element=>{
          const style=getComputedStyle(element);
          return ['none','matrix(1, 0, 0, 1, 0, 0)','matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)'].includes(style.transform)
            && ['normal','1'].includes(style.zoom) && ['none','1','1 1','1 1 1'].includes(style.scale)
            && ['none','0deg'].includes(style.rotate);
        });
        const clientContainsX=(element,owner)=>{
          const b=boxOf(element),v=boxOf(owner);
          return untransformed(owner) && getComputedStyle(owner).borderLeftWidth==='0px'
            && owner.clientLeft===0 && Number.isInteger(owner.offsetWidth) && owner.offsetWidth>0
            && Number.isInteger(owner.clientWidth) && owner.clientWidth>0
            && geometryCheck(v.width,owner.offsetWidth,'rounded_offset_width',owner,0.5+geometryEpsilon)
            && geometryCheck(v.x,b.x,'client_left',element,geometryEpsilon,false)
            // clientWidth is rounded too: its lower bound is the only proved
            // visible extent. The uncertain half pixel cannot authorize coverage.
            && geometryCheck(b.x+b.width,v.x+owner.clientWidth-0.5,'client_right',element,geometryEpsilon,false);
        };
        const headerGutterOnly=globalThis.getComputedStyle(container).overflowY==='scroll'
          && container.scrollLeft===0 && container.scrollWidth===container.offsetWidth
          && container.scrollWidth>container.clientWidth && container.clientWidth===body.clientWidth
          && nativeHeaders.every(h=>clientContainsX(h,container));
        const everyCell=ordered.every((header,index)=>[0,1,2,3,4].every(row=>{
          const peers=definitionTids.get(columnBase+index+'_'+row)??[];
          return peers.length===1 && body.contains(peers[0]) && contained(peers[0],body)
            && (!headerGutterOnly || clientContainsX(peers[0],body));
        }));
        if(count>0 && count<=8 && nativeHeaders.length===count && columns.length===count
          && wizardForms[0].contains(grid) && grid.contains(container) && grid.contains(body)
          && contained(grid,grid) && contained(container,grid) && contained(body,grid)
          && noOverflow(grid) && (noOverflow(container)||headerGutterOnly) && noOverflow(body) && !all.some(e=>{charge();const tid=getTid(e);return tid?.startsWith(editorBase)
            && /^celleditor(?:-\d+)?;(?:cbx|txt)$/.test(tid.slice(editorBase.length)) && visible(e);})
          && ordered.every((header,index)=>getTid(header)===columnBase+index && nativeHeaders.includes(header)
            && contained(header,container) && columns[index]?.index===index && columns[index].status==='observed'
            && ['Неопределенное','Непрерывный','Дискретный'].includes(columns[index].data_kind))
          && everyCell && first.length===1 && first[0]===ordered[0] && last.length===1 && last[0]===ordered[count-1])
          coverage={status:'complete_configured_columns',count,grid_ref:refOf(grid),container_ref:refOf(container),
            body_ref:refOf(body),first_header_ref:refOf(first[0]),last_header_ref:refOf(last[0]),source_schema_verified:false};
      }
      wizard.import_columns={status:columns.length?'rendered_draft_columns':'unobserved',fields:columns,
        truncated:indexes.length>8,complete:false,settings_applied:false,definition_coverage:coverage};
      if(columnPage) {
        wizard.import_columns.initial_layout={status:'unverified',source_schema_verified:false};
        // Horizontal clipping does not remove native definition cells from
        // this grid. Read bounded pages, but attest their common definition
        // identity from ALL native headers/cells. This is draft metadata only;
        // it proves neither source bytes nor output data, and offscreen cells
        // still cannot be acted on without the normal interaction guards.
        let page={status:'unverified',offset,limit,source_schema_verified:false};
        if(grids.length===1 && headerContainers.length===1 && bodies.length===1 && !editors.length) {
          const grid=grids[0],container=headerContainers[0],body=bodies[0];
          const native=[...container.querySelectorAll('.x-column-header')];charge();
          const count=indexes.length;
          if(count>0 && count<=1000 && offset<count && native.length===count
            && wizardForms[0].contains(grid) && grid.contains(container) && grid.contains(body)
            && contained(grid,grid) && visible(container) && visible(body)
            && indexes.every((index,i)=>index===String(i) && headers.filter(h=>getTid(h)===columnBase+index).length===1
              && native.includes(headers.find(h=>getTid(h)===columnBase+index))
              && [0,1,2,3,4].every(row=>{const cells=definitionTids.get(columnBase+index+'_'+row)??[];return cells.length===1&&body.contains(cells[0]);}))
            && native.filter(h=>h.classList.contains('x-column-header-first')).length===1
            && native[0].classList.contains('x-column-header-first')
            && native.filter(h=>h.classList.contains('x-column-header-last')).length===1
            && native[count-1].classList.contains('x-column-header-last')) {
            // Before the requested delimiter is set, the entire header can be
            // one overlong field name. Its rendered parse is ready to configure,
            // but it is not a valid configured schema or an actionable field.
            if(indexes.every(index=>{
              const values=[0,1,2,3].map(row=>textOf(definitionTids.get(columnBase+index+'_'+row)[0],true));
              const checks=definitionTids.get(columnBase+index+'_4')[0].querySelectorAll('.x-grid-checkcolumn');charge();
              return values.every(Boolean) && types[values[2]] && ['Неопределенное','Непрерывный','Дискретный'].includes(values[3]) && checks.length===1;
            }))wizard.import_columns.initial_layout={status:'rendered_definition_layout',count,source_schema_verified:false};
            const definitions=indexes.map(index=>readColumn(index,false));
            if(definitions.every(c=>c.status==='observed' && ['Неопределенное','Непрерывный','Дискретный'].includes(c.data_kind))) {
              const signature=JSON.stringify({root:wizard.root_ref,definitions});
              if(state.importDefinition?.signature!==signature)state.importDefinition={signature,
                schema_id:'import-schema-'+state.epoch+'-'+(state.importDefinitionSequence=(state.importDefinitionSequence??0)+1)};
              page={status:'complete_definition_page',schema_id:state.importDefinition.schema_id,offset,limit,
                returned:columns.length,total_columns:count,next_offset:offset+columns.length<count?offset+columns.length:null,
                source_schema_verified:false};
            }
          }
        }
        wizard.import_columns.page=page;
        wizard.import_columns.truncated=offset>0||offset+columns.length<indexes.length;
      }
    }
    if (discoverRoots) {
      const regions=regionElements.filter(element=>visible(element) && !sensitive(element) && scopeOf(element)!=='inactive_workflow')
        // Deliver the current wizard root before its tables, so a changing form
        // can be read narrowly without paging through those tables first. Its Close button
        // and an open window follow: every row of a long list is a table and would push them past the end.
        .sort((a,b)=>{const rank=e=>getTid(e)===workflow?.prefix+';WizrdMCF'?0:e.matches('[data-tid$=";WizrdMCF;btnClose"],[role="dialog"],.x-window,.bg-dialog')?1:wizardCombos.has((getTid(e)??'').replace(/;boundlist$/,'')) && (getTid(e)??'').endsWith(';boundlist')?1:getTid(e)===workflow?.prefix+';FileStorageForm;pnlFileStorage;tbl'?2:(getTid(e)??'').endsWith(';MapTreeForm;tree')?3:4;return rank(a)-rank(b);});
      const elements=regions.slice(0,240).map(element=>({ref:refOf(element),tid:getTid(element),identity:identityOf(element),
        kind:'region',label:textOf(element),scope:scopeOf(element),visible:true,enabled:enabled(element),allowed_actions:[],
        signature:{tag:element.tagName.toLowerCase()},bounding_box:boxOf(element)}));
      return {origin:location.origin,authenticated:!!tids.get('MF;cntMain;tlbMainToolbar;btnAvatar')?.some(visible),
        loginom_build:globalThis.bg?.app?.Version ?? null,workflow_ref:workflow,graph_identity:graphIdentity,active_identity:active ? textOf(active,false,' ',tabCloseTool) : null,
        dom_epoch:{document:state.epoch,revision:state.revision},observation_kind:'roots',wizard,geometry,
        ...(storageName===null?{}:{observation_filter:{storage_name:storageName}}),
        scan:{complete:true,mutation_counts:{...state.mutations},visited_elements:dom.length,detail_elements:0,max_elements:maxElements,max_work:maxWork,max_ms:maxMs,
          ...(definitionPrefix?{scope:omittedRegions.has('table_data_cells')?'node_output_controls':'node_definition_controls',omitted_regions:[...omittedRegions]}:{})},
        nodes:[],links:[],ui:{elements,dialogs:[],messages:[],masks:[],table_cells:[],
          truncated:{elements:regions.length>240,nodes:true,links:true,ports:true,dialogs:true,messages:true,masks:true,table_cells:true}}};
    }
    const processConsole={status:'unobserved',top_groups:[],rows:[],top_level_complete:false,
      details_complete:false,execution_verified:false,owner_verified:false};
    const consoles=[...document.querySelectorAll('[data-tid="ConsoleForm"],[data-tid="MF;ConsoleForm"]')];charge();
    const processBase=consoles.length===1?getTid(consoles[0])+';ProgressForm;':null;
    if(consoles.length===1 && (!requestedRoot || requestedRoot===consoles[0] || requestedRoot.contains(consoles[0]) || getTid(requestedRoot)==='mnContextMenu')) {
      const panel=consoles[0],base=processBase;
      const inside=(e,parent)=>{const b=boxOf(e),p=boxOf(parent);return visible(e) && !sensitive(e)
        && b.x>=0 && b.y>=0 && b.x+b.width<=globalThis.innerWidth && b.y+b.height<=globalThis.innerHeight
        && b.x>=p.x && b.y>=p.y && b.x+b.width<=p.x+p.width && b.y+b.height<=p.y+p.height;};
      const gridLists=['trpProgress;treepanel;tree','trpProgress;grd;tbl'].map(suffix=>tids.get(base+suffix)??[]);
      let valid=inside(panel,panel) && gridLists.every(list=>list.length===1 && panel.contains(list[0]));
      const grids=valid?gridLists.map(list=>list[0]):[],rowSets=[],bounds=[];
      for(const grid of grids) {
        const b={top:grid.scrollTop,left:grid.scrollLeft,height:grid.clientHeight,width:grid.clientWidth,
          scroll_height:grid.scrollHeight,scroll_width:grid.scrollWidth};bounds.push(b);
        const containers=grid.querySelectorAll('.x-grid-item-container');charge();
        if(!inside(grid,panel) || !Object.values(b).every(Number.isFinite) || b.top!==0 || b.left!==0
          || b.height<=0 || b.width<=0 || b.height!==b.scroll_height || b.width!==b.scroll_width
          || containers.length!==1){valid=false;break;}
        const container=containers[0],nativeRows=grid.querySelectorAll('table.x-grid-item');charge();
        const transform=getComputedStyle(container).transform;
        if(!inside(container,grid) || !['none','matrix(1, 0, 0, 1, 0, 0)'].includes(transform)
          || nativeRows.length>30 || nativeRows.length!==container.children.length){valid=false;break;}
        const extras=[...grid.children].filter(e=>e!==container);
        if(extras.length>1 || extras.some(e=>e.tagName!=='DIV' || e.children.length || getTid(e)
          || getComputedStyle(e).display!=='none' || e.style.width!=='1px' || e.style.height!=='1px')){valid=false;break;}
        const rows=[...nativeRows];
        if(rows.some((row,index)=>{charge();return row.parentElement!==container || !inside(row,grid)
          || row.getAttribute('data-recordindex')!==String(index) || row.getAttribute('data-boundview')!==grid.getAttribute('id');})){valid=false;break;}
        rowSets.push(rows);
      }
      if(valid && rowSets.length===2 && rowSets[0].length===rowSets[1].length) {
        const rows=[],seen=new Set(),paths=new Set(),ordinals=[];
        for(let index=0;index<rowSets[0].length;index++) {
          charge();const pair=rowSets.map(list=>list[index]),record=pair[0].getAttribute('data-recordid');
          const left=pair[0].querySelectorAll('td[data-tid]'),right=pair[1].querySelectorAll('td[data-tid]');charge();
          if(!record || seen.has(record) || pair[1].getAttribute('data-recordid')!==record || left.length!==2 || right.length!==8){valid=false;break;}
          const fields={},cells=[...left,...right];let path;
          for(const cell of cells) {
            const match=/^col(Id|Process|Percent|Progress|ActionStop|ActionDelete|ErrorDetails|ProgressStart|ProgressFinish|ProcessTime)_(Root>.+)$/.exec((getTid(cell)??'').startsWith(base)?getTid(cell).slice(base.length):'');
            if(!match || fields[match[1]] || (tids.get(getTid(cell))??[]).length!==1 || !inside(cell,cell.closest('table'))
              || path && path!==match[2]){valid=false;break;}
            path=match[2];fields[match[1]]=cell;
          }
          if(!valid || !path || paths.has(path)){valid=false;break;}
          const ordinal=textOf(fields.Id,true),top=path.split('>').length===2;
          if(!/^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(ordinal) || top!==!ordinal.includes('.')
            || !top && !paths.has(path.slice(0,path.lastIndexOf('>')))){valid=false;break;}
          if(top)ordinals.push(Number(ordinal));
          const states=(fields.Progress.getAttribute('class')??'').split(/\s+/).filter(c=>c.startsWith('bg-progress-ptps'));
          const finish=textOf(fields.ProgressFinish,true),start=textOf(fields.ProgressStart,true),error=textOf(fields.ErrorDetails,true);
          const completed=states.length===1 && states[0]==='bg-progress-ptpsCompleted' && finish.length>0 && error.length===0;
          rows.push({record_id:record,path,ordinal,process_cell_ref:refOf(fields.Process),selected:pair[0].classList.contains('x-grid-item-selected'),
            rendered_state:completed?'completed':'unknown',start,finish,error_present:error.length>0});seen.add(record);paths.add(path);
        }
        if(valid && ordinals.every((n,i)=>Number.isSafeInteger(n) && (!i || n>ordinals[i-1]))) {
          const menu=document.querySelectorAll('[data-tid="mnContextMenu;mniShowCompletedProcesses"]');charge();
          const filter=menu.length===1 && inside(menu[0],menu[0])?{status:'observed',checked:menu[0].classList.contains('x-menu-item-checked'),owner_ref:refOf(menu[0])}:{status:'unobserved',checked:null};
          Object.assign(processConsole,{status:'rendered_process_inventory',panel_ref:refOf(panel),grid_refs:grids.map(refOf),
            grid_ids:grids.map(g=>g.getAttribute('id')),grid_bounds:bounds,rows,top_groups:rows.filter(r=>!r.ordinal.includes('.')).map(r=>r.record_id),state_source:'native_progress_cell_class',show_completed:filter,
            top_level_rendered_coverage:true,top_level_complete:filter.status==='observed' && filter.checked});
        }
      }
    }
    const processCells=new Map(processConsole.status==='rendered_process_inventory'
      ? processConsole.rows.map((row,index)=>[row.process_cell_ref,{record_id:row.record_id,path:row.path,
        record_index:index,panel_ref:processConsole.panel_ref,grid_ids:processConsole.grid_ids}]) : []);
    // An empty console still needs its native context menu to show completed
    // processes. Bind the two actual grid views to one cached TreeStore; the
    // blank body authorizes only a context click, not an execution claim.
    const processGridControls=new Map();
    if(consoles.length===1 && visible(consoles[0])) {
      const grids=['treepanel;tree','grd;tbl'].map(suffix=>(tids.get(processBase+'trpProgress;'+suffix)??[]));
      if(grids.every(xs=>xs.length===1&&consoles[0].contains(xs[0])&&visible(xs[0]))) {
        const views=grids.map(xs=>globalThis.Ext?.getCmp?.(xs[0].id));
        const store=views[0]?.getStore?.();
        if(store?.$className==='Ext.data.TreeStore' && !store.isLoading?.()
          && views.every((v,i)=>v?.el?.dom===grids[i][0]&&v.getStore?.()===store))
          grids.forEach(xs=>processGridControls.set(refOf(xs[0]),{panel_ref:refOf(consoles[0]),grid_id:xs[0].id}));
      }
    }
    // A scrolled console is a visible window, never a complete DOM inventory.
    // Admit each row only through both native views and their shared cached model.
    if(processCells.size===0 && processGridControls.size===2) {
      const grids=['treepanel;tree','grd;tbl'].map(suffix=>tids.get(processBase+'trpProgress;'+suffix)[0]);
      const store=globalThis.Ext.getCmp(grids[0].id).getStore();
      const root=store.getRoot?.()??store.getRootNode?.(),records=new Map();let valid=true,visited=0;
      const walk=nodes=>{for(const model of nodes??[]){
        if(++visited>2000||!model?.isModel||!String(model.internalId??'')||records.has(String(model.internalId))
            ||model.data?.loading||! /^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(String(model.data?.id??''))){valid=false;return;}
        records.set(String(model.internalId),model);walk(model.childNodes);
      }};
      if(root?.isModel&&root.data?.loaded===true&&!root.data?.loading&&Array.isArray(root.childNodes))walk(root.childNodes);else valid=false;
      const rowSets=grids.map(grid=>[...grid.querySelectorAll('table.x-grid-item')]);charge();
      if(rowSets.some(rows=>rows.length>200||new Set(rows.map(r=>r.getAttribute('data-recordid'))).size!==rows.length))valid=false;
      const visibleCell=(cell,grid)=>{const c=boxOf(cell),g=boxOf(grid);return visible(cell)&&!sensitive(cell)
        &&c.x>=g.x&&c.y>=g.y&&c.x+c.width<=g.x+g.width&&c.y+c.height<=g.y+g.height;};
      const rows=[];
      if(valid)for(const leftRow of rowSets[0]) {
        charge();const id=leftRow.getAttribute('data-recordid'),model=records.get(id);
        const index=Number(leftRow.getAttribute('data-recordindex'));
        const rightRows=rowSets[1].filter(r=>r.getAttribute('data-recordid')===id);
        if(!model||!Number.isSafeInteger(index)||index<0||store.getAt?.(index)!==model||rightRows.length!==1)continue;
        const rightRow=rightRows[0];
        if(leftRow.getAttribute('data-boundview')!==grids[0].id||rightRow.getAttribute('data-boundview')!==grids[1].id
          ||rightRow.getAttribute('data-recordindex')!==String(index))continue;
        const ids=[...leftRow.querySelectorAll('td[data-tid]')].filter(e=>getTid(e)?.startsWith(processBase+'colId_'));
        const cells=[...leftRow.querySelectorAll('td[data-tid]')].filter(e=>getTid(e)?.startsWith(processBase+'colProcess_'));
        const progress=[...rightRow.querySelectorAll('td[data-tid]')].filter(e=>getTid(e)?.startsWith(processBase+'colProgress_'));
        if(ids.length!==1||cells.length!==1||progress.length!==1||!visibleCell(cells[0],grids[0])
          ||textOf(ids[0],true)!==String(model.data.id))continue;
        const cell=cells[0],path=getTid(cell).slice((processBase+'colProcess_').length);
        // History eviction can renumber the two locked views independently.
        // Their exact native record/index/view binding above owns the row;
        // only the top group's rendered ordinal may differ, never its caption
        // or the child path. Keep the left view's current action identity.
        const progressPath=getTid(progress[0]).slice((processBase+'colProgress_').length);
        const captionPath=value=>value.replace(/^(Root>[^>]+)-[0-9]+(?=>|$)/,'$1');
        if(!path.startsWith('Root>')||(tids.get(getTid(cell))??[]).length!==1
          ||captionPath(progressPath)!==captionPath(path))continue;
        const row={record_id:id,path,ordinal:String(model.data.id),process_cell_ref:refOf(cell),
          selected:leftRow.classList.contains('x-grid-item-selected'),record_index:index};
        rows.push(row);processCells.set(row.process_cell_ref,{record_id:id,path,record_index:index,
          panel_ref:refOf(consoles[0]),grid_ids:grids.map(g=>g.id),state_source:'cached_process_row_window'});
      }
      if(rows.length)Object.assign(processConsole,{status:'rendered_process_window',rows,panel_ref:refOf(consoles[0]),
        grid_refs:grids.map(refOf),grid_ids:grids.map(g=>g.id),state_source:'cached_process_row_window',
        top_level_complete:false,details_complete:false,top_level_rendered_coverage:false});
    }
    const processExpanders=new Map();
    for(const [ref,row] of processCells) {
      const cell=dom.find(e=>state.ids.get(e)===ref);
      const expanders=cell?.querySelectorAll('.x-tree-expander')??[];charge();
      if(expanders.length===1 && visible(expanders[0]) && getTid(expanders[0])===getTid(cell)+';TreeExpander')
        processExpanders.set(refOf(expanders[0]),row);
    }
    const processMenuControls=new Map();
    const menus=tids.get('mnContextMenu')??[];
    const selectedProcesses=processConsole.rows.filter(row=>row.selected);
    if(menus.length===1 && visible(menus[0]) && ['rendered_process_inventory','rendered_process_window'].includes(processConsole.status) && selectedProcesses.length===1
      && ['mniShowNodeToProcess','mniShowCompletedProcesses'].every(name=>(tids.get('mnContextMenu;'+name)??[]).length===1)) {
      // Cancel is only offered for one selected native child belonging to the
      // prepared graph node. ModelNode is compared by identity, never dereferenced.
      let cancellation=null;
      if(preparedNodeId && processGridControls.size===2) {
        const grid=tids.get(processBase+'trpProgress;treepanel;tree')[0];
        const store=globalThis.Ext.getCmp(grid.id).getStore(),root=store.getRoot?.()??store.getRootNode?.();
        const nodes=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()
          ?.Controller?.FController?.FDiagram?.FNodes?.FCollection;
        const owners=Array.isArray(nodes)&&nodes.length<=200?nodes.filter(n=>n.FGuid===preparedNodeId):[];
        const records=new Map(),ids=new Set();let valid=true,visited=0;
        const walk=children=>{for(const r of children??[]) {
          charge();const rid=String(r?.internalId??''),id=String(r?.data?.id??'');
          if(++visited>2000||!r?.isModel||!rid||records.has(rid)||ids.has(id)||r.data?.loading
            ||!/^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(id)){valid=false;return;}
          records.set(rid,r);ids.add(id);walk(r.childNodes);
        }};
        if(root?.isModel&&String(root.internalId??'')&&root.data?.loaded===true&&!root.data?.loading&&Array.isArray(root.childNodes))walk(root.childNodes);
        else valid=false;
        const row=selectedProcesses[0],record=records.get(row.record_id),d=record?.data;
        const selected=[...grid.querySelectorAll('table.x-grid-item')].filter(e=>e.classList.contains('x-grid-item-selected'));
        const statesOf=d=>typeof d?.ProgressBarCls==='string'?d.ProgressBarCls.split(/\s+/).filter(t=>t.startsWith('bg-progress-ptps')):[];
        const states=statesOf(d);
        if(valid&&owners.length===1&&owners[0].data
          &&selected.length===1&&selected[0].getAttribute('data-recordid')===row.record_id
          &&d?.CanCancelProcess===true&&d.Status!==3
          &&states.length===1&&['bg-progress-ptpsProcessing','bg-progress-ptpsNotResponding'].includes(states[0])) {
          // A running group is offered only through the one child of the prepared node that still waits in it.
          const own=(record.childNodes??[]).filter(r=>r.data?.ModelNode===owners[0].data);
          const waiting=!String(d.id).includes('.')&&d.loaded===true&&own.length===1&&own[0].data.CanCancelProcess===false
            &&statesOf(own[0].data).join()==='bg-progress-ptpsNotStarted'?own[0]:null;
          if(String(d.id).includes('.')?d.ModelNode===owners[0].data:waiting)
            cancellation={root_id:String(root.internalId),record_id:row.record_id,process_id:String(d.id),node_id:preparedNodeId,
              owner_verified:true,can_cancel:true,source:'native_process_model_identity',
              ...(waiting?{waiting_process_id:String(waiting.data.id),waiting_record_id:String(waiting.internalId)}:{})};
        }
      }
      for(const action of ['mniShowNodeToProcess','mniShowCompletedProcesses',...(cancellation?['mniCancel']:[])]) {
        const tid='mnContextMenu;'+action,items=tids.get(tid)??[];
        if(items.length===1 && menus[0].contains(items[0]) && visible(items[0]))processMenuControls.set(refOf(items[0]),{
          action,menu_ref:refOf(menus[0]),process:processCells.get(selectedProcesses[0].process_cell_ref),opening_verified:false,
          ...(action==='mniCancel'?{cancellation}: {})});
      }
    }
    if(menus.length===1 && visible(menus[0]) && processGridControls.size===2) {
      const filters=tids.get('mnContextMenu;mniShowCompletedProcesses')??[];
      if(filters.length===1 && menus[0].contains(filters[0]) && visible(filters[0])
        && filters[0].classList.contains('x-menu-item-checked')!==filters[0].classList.contains('x-menu-item-unchecked'))
        processMenuControls.set(refOf(filters[0]),{action:'mniShowCompletedProcesses',menu_ref:refOf(menus[0]),
          panel_ref:refOf(consoles[0]),checked:filters[0].classList.contains('x-menu-item-checked'),opening_verified:false});
    }
    const candidates = select('button,input,textarea,select,[contenteditable="true"],[role="button"],[role="checkbox"],[role="radio"],[role="combobox"],[role="menuitem"],[role="tab"],[role="treeitem"],[role="option"],[role="spinbutton"],[data-tid],[data-tid$=";DateReformWizard"] img.x-grid-checkcolumn,[data-tid$=";ElimOutlierWizard"] img.x-grid-checkcolumn,[data-tid$=";SmoothingWizard"] img.x-grid-checkcolumn')
      .filter(element => visible(element) && !sensitive(element) && scopeOf(element) !== 'inactive_workflow');
    const selectedRoot = rootRef ? dom.find(element=>state.ids.get(element)===rootRef) : null;
    if (rootRef && (!selectedRoot || !visible(selectedRoot) || sensitive(selectedRoot) || scopeOf(selectedRoot)==='inactive_workflow')) {
      const error=new Error('Observed root is detached, hidden or belongs to another workspace');error.code='UI_ROOT_STALE';throw error;
    }
    if(wizard.stage==='smoothing')for(const key of ['grdColumnsSettings;tbl;celleditor;cbx','edtEdgeExtension;ValueControl']){
      const ownerTid=wizard.root_tid+';SmoothingWizard;'+key,owners=tids.get(ownerTid)??[];
      if(owners.length!==1||!visible(owners[0]))continue;
      const inputs=[...owners[0].querySelectorAll('input')].filter(visible);
      if(inputs.length===1&&enabled(inputs[0]))wizardCombos.set(ownerTid,{name:key,scope:'smoothing',owner_ref:refOf(owners[0]),input_ref:refOf(inputs[0]),root_ref:wizard.root_ref,value:String(inputs[0].value??'')});
    }
    const comboPart=element=>{
      const tid=getTid(element)??'';
      for(const [ownerTid,field] of wizardCombos) {
        if(tid===ownerTid+';trg_picker')return field.scope!=='import_column' || wizard.import_column_editor?.picker_status==='observed' && wizard.import_column_editor.picker_ref===state.ids.get(element)
          ? {kind:'picker',field}:null;
        const cacheList=field.scope==='reform_node'?/^(boundlist(?:-\d+)?);[^;]+$/.exec(tid.slice(ownerTid.length+1)):null;
        const prefix=ownerTid+';'+(cacheList?.[1]??'boundlist')+';';
        if(!tid.startsWith(prefix) || !tid.slice(prefix.length) || tid.slice(prefix.length).includes(';'))continue;
        const lists=(cacheList?dom.filter(e=>{
          const t=getTid(e)??'';return t.startsWith(ownerTid+';')&&/^boundlist(?:-\d+)?$/.test(t.slice(ownerTid.length+1));
        }):tids.get(ownerTid+';boundlist')??[]).filter(visible);
        if(lists.length!==1 || !lists[0].contains(element) || sensitive(lists[0]))return null;
        const displayed=textOf(element,true),label=field.scope==='sorting'&&field.name==='max_threads'&&displayed==='Автоопределение (0)'?'Автоопределение':displayed,formatted=label.replace(/\s/g,'_').replace(/,/g,'');
        if(!label || label.length>=240 || tid!==prefix+formatted)return null;
        if(field.scope==='import_column' && !(field.name==='type'
          ? ['Целый','Вещественный','Строковый','Логический','Дата/Время','Переменный']
          : ['Неопределенное','Непрерывный','Дискретный']).includes(label))return null;
        return {kind:'option',field,list_ref:refOf(lists[0]),label};
      }
      return null;
    };
    // Filter rows and their child delete/check icons retain the native record
    // identity in their signature, even when Loginom reuses a cell test ID.
    const booleanBindingCells=new Map();
    const booleanBindingBase=wizard.stage==='grouping'?wizard.root_tid+';GroupDataWizard;pedSortResult':wizard.stage==='sorting'?wizard.root_tid+';SortingWizard;SortingColumnCollection;chkLocaleAware':null;
    if(booleanBindingBase){
      const es=(tids.get(booleanBindingBase+';VariableControl')??[]).filter(e=>wizardForms[0].contains(e)&&visible(e));
      const c=es.length===1?globalThis.Ext?.getCmp?.(es[0].id):null,picker=c?.picker,store=c?.getStore?.(),rows=store?.getData?.()?.items;
      if(c?.el?.dom===es[0]&&picker?.pickerField===c&&!store.isLoading?.()&&Array.isArray(rows)&&rows.length<=1000)for(const e of picker.el?.dom?.querySelectorAll('[data-recordid]')??[]){
        const r=rows.find(r=>String(r.internalId)===e.getAttribute('data-recordid')),v=r?.get?.(r.getFields?.()[2]?.getName?.());
        if(r&&picker.getRecord(e)===r&&v?.DataType===1&&typeof v.DisplayName==='string'&&Number.isSafeInteger(v.Index))booleanBindingCells.set(refOf(e),{name:v.DisplayName,index:v.Index,type:'boolean',record_id:String(r.internalId)});
      }
    }
    const importBindingCells=new Map();
    if(wizard.stage==='text_import_file'){
      const base=wizard.root_tid+';ImportTextFilePreviewWizard;edtFileName';
      const es=(tids.get(base+';VariableControl')??[]).filter(e=>wizardForms[0].contains(e)&&visible(e));
      const c=es.length===1?globalThis.Ext?.getCmp?.(es[0].id):null,picker=c?.picker,store=c?.getStore?.(),rows=store?.getData?.()?.items;
      if(c?.el?.dom===es[0]&&picker?.pickerField===c&&!store.isLoading?.()&&Array.isArray(rows)&&rows.length<=128)for(const e of picker.el?.dom?.querySelectorAll('[data-recordid]')??[]){
        const r=rows.find(r=>String(r.internalId)===e.getAttribute('data-recordid'));
        if(r&&picker.getRecord(e)===r&&typeof r.data.field2==='string')importBindingCells.set(refOf(e),{caption:r.data.field2,record_id:String(r.internalId)});
      }
    }
    const filterCells=new Map();
    if(wizard.stage==='row_filter') {
      const base=wizard.root_tid+';FilterDataWizard;FilterDataPanel',roots=tids.get(base)??[];
      const grid=roots.length===1?globalThis.Ext?.getCmp?.(roots[0].id):null,store=grid?.getStore?.(),view=grid?.getView?.();
      if(grid&&grid.el?.dom===roots[0]&&grid.Controller?.FFilterItemsStore===store&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&!store.isSyncing) {
        const records=store.getData?.()?.items;
        if(Array.isArray(records)&&records.length<=128)for(const [index,r] of records.entries()) {
          const row=view?.getNode?.(r),id=String(r?.internalId??'');
          if(!r?.isModel||!row||row.getAttribute('data-recordid')!==id||row.getAttribute('data-boundview')!==view.id||!roots[0].contains(row))continue;
          for(const cell of row.querySelectorAll('[data-tid]')) {
            const tid=getTid(cell),part=tid?.startsWith(base+';')?/^col(Field|RelationType|Value|CaseSensitive|Delete)_/.exec(tid.slice(base.length+1))?.[1]:null;
            if(!part)continue;
            const metadata={record_id:id,index,part,name:r.data.Name,operator:r.data.RelationType,or:r.data.IsOperatorRecord===true,wizard_root_ref:wizard.root_ref};
            for(const e of [cell,...cell.querySelectorAll('span,img,div')])filterCells.set(refOf(e),metadata);
          }
        }
        const plugin=grid.editingPlugin,context=plugin?.context;
        if(plugin?.editing===true&&records?.includes(context?.record)&&context.grid===grid) {
          const editor=plugin.activeEditor,root=editor?.el?.dom;
          if(root&&roots[0].contains(root)) {
            const metadata={record_id:String(context.record.internalId),part:'editor',field:context.field,wizard_root_ref:wizard.root_ref};
            for(const e of [root,...root.querySelectorAll('input,[data-tid]')])if(/(?:trg_picker|SwitchButton)$/.test(getTid(e)??'')||e.matches('input')||getTid(e)?.endsWith(';BooleanPropEdit;ValueControl'))filterCells.set(refOf(e),metadata);
            const combos=[...root.querySelectorAll('[data-tid]')].filter(visible).map(e=>globalThis.Ext?.getCmp?.(e.id)).filter(c=>c?.$className==='Ext.form.field.ComboBox');
            if(combos.length===1) {
              const c=combos[0],picker=c.picker,options=c.getStore?.().getData?.()?.items;
              if(picker?.pickerField===c&&Array.isArray(options)&&(context.field!=='Name'||c.getStore()===grid.Controller.FColumnInfoStore))for(const e of picker.el?.dom?.querySelectorAll('[data-recordid]')??[]) {
                const r=options.find(r=>String(r.internalId)===e.getAttribute('data-recordid'));
                if(r){
                  const variable=getTid(c.el?.dom)?.endsWith(';VariableControl')?r.get?.(r.getFields?.()[2]?.getName?.()):null;
                  const inventory=grid.Controller.FVariablesData?.FVariables;
                  if(getTid(c.el?.dom)?.endsWith(';VariableControl')&&Array.isArray(inventory)&&inventory.some(v=>v.Index===variable?.Index&&v.DisplayName===variable.DisplayName&&v.DataType===variable.DataType))
                    filterCells.set(refOf(e),{...metadata,part:'variable_option',variable_name:variable.DisplayName,variable_index:variable.Index});
                  else filterCells.set(refOf(e),{...metadata,part:'option',value:r.data.Value,label:r.data.DisplayText});
                }
              }
            }
          }
        }
      }
    }
    const reformColumnCells=new Map();
    if(wizard.stage==='field_parameters'&&!wizard.reform_parameters) {
      const grids=tids.get(wizard.root_tid+';ReformColumnsWizard;grdTargetColumns;tbl')??[];
      const view=grids.length===1?globalThis.Ext?.getCmp?.(grids[0].id):null,store=view?.getStore?.();
      if(view?.el?.dom===grids[0]&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()) {
        for(const field of wizard.reform_columns?.fields??[])if(field.status==='observed') {
          const cell=all.find(e=>state.ids.get(e)===field.name_ref),row=cell?.closest('table'),index=Number(row?.getAttribute('data-recordindex')),record=Number.isSafeInteger(index)&&index>=0?store.getAt?.(index):null;
          if(row&&state.ids.get(row)===field.row_ref&&record?.isModel&&record.data?.Name===field.name&&record.data.DisplayName===field.label
            &&row.getAttribute('data-recordid')===String(record.internalId)&&row.getAttribute('data-boundview')===grids[0].id) {
            const metadata={record_id:String(record.internalId),field_id:String(record.data.ID),index,name:field.name,row_ref:field.row_ref,wizard_root_ref:wizard.root_ref};
            for(const ref of [field.name_ref,field.label_ref])reformColumnCells.set(ref,metadata);
          }
        }
      }
    }
    const outputColumnCells=new Map();
    if((['output_mapping','input_mapping'].includes(wizard.stage)||factorLoadingsMapping) && !wizard.column_parameters
      &&(wizard.output_columns?.page?.status==='complete_definition_page'
        ||wizard.output_columns?.definition_coverage?.status==='complete_configured_rows')) {
      for(const field of wizard.output_columns.fields??[])if(field.status==='observed') {
        const metadata={name:field.name,label:field.label,type:field.type,row_ref:field.row_ref,index:field.index??null,
          wizard_root_ref:wizard.root_ref};
        for(const ref of [field.name_ref,field.label_ref])if(ref)outputColumnCells.set(ref,metadata);
      }
    }
    const importDefinitionCells=new Map((wizard.import_columns?.fields??[]).filter(column=>column.status==='observed')
      .flatMap(column=>Object.entries(column.cell_refs).map(([property,ref])=>[ref,{index:column.index,name:column.name,property,header_ref:column.header_ref,wizard_root_ref:wizard.root_ref}])));
    const importColumnCellRefs=new Set(importDefinitionCells.keys());
    // The rendered grouping parser has already bound each actual cell to a
    // unique wizard-owned grid, data row and closed section. Metadata refs
    // alone never create actionable records; candidates below must include
    // the same live DOM element and pass native identity/interaction guards.
    const groupingCells=new Map(wizard.grouping?.status==='rendered_grouping_rows'
      ? [...wizard.grouping.keys,...wizard.grouping.measures].map(field=>[field.cell_ref,{
        field_key:field.field_key,row_ref:field.row_ref,section_ref:field.section_ref,
        role:wizard.grouping.keys.includes(field)?'group':'measure',
        grid_ref:wizard.grouping.grid_ref,wizard_root_ref:wizard.root_ref}]) : []);
    for(const field of wizard.grouping?.available_fields??[])groupingCells.set(field.cell_ref,{
      field_key:field.field_key,row_ref:field.row_ref,grid_ref:field.grid_ref,role:'available',wizard_root_ref:wizard.root_ref});
    // Bind partially populated/virtualized grouping lists to their actual local
    // records. Empty section summaries share data-tid with rows and are excluded.
    if(!discoverRoots&&wizard.stage==='grouping')for(const [gridName,column,role] of [
      ['grdDataFields','colDisplayName_','available'],['grdUsedFields','colUsedFields_',null]]) {
      const base=wizard.root_tid+';GroupDataWizard;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1)continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.();
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.ChainedStore')continue;
      const records=store.getData?.()?.items;
      if(!Array.isArray(records)||records.length>1002)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();
      if(rows.length>200)continue;
      for(const row of rows){
        const index=Number(row.getAttribute('data-recordindex')),record=records[index],d=record?.data;
        if(!Number.isSafeInteger(index)||index<0||!record?.isModel||typeof d?.Name!=='string'||!d.Name
          ||row.getAttribute('data-recordid')!==String(record.internalId)||row.getAttribute('data-boundview')!==grid.id
          ||![0,6,7].includes(d.Disposition)||role==='available'&&d.Disposition!==0)continue;
        const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+d.Name&&!e.closest('.x-grid-row-summary'));
        if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
        groupingCells.set(refOf(cells[0]),{field_key:d.Name,record_id:String(record.internalId),row_ref:refOf(row),
          grid_ref:refOf(grid),role:role??(d.Disposition===6?'group':d.Disposition===7?'measure':'invalid'),wizard_root_ref:wizard.root_ref});
      }
    }
    const datatovarCells=new Map();
    if(!discoverRoots&&wizard.stage==='datatovar')for(const [gridName,column,role] of [
      ['grdDataFields','colDisplayName_','available'],['grdUsedFields','colUsedFields_','selected']]) {
      const base=wizard.root_tid+';DataToVariablesWizard;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1||!wizardForms[0]?.contains(grids[0]))continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.ChainedStore'||store.isLoading?.()
        ||!Array.isArray(records)||records.length>1000)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();if(rows.length>200)continue;
      for(const row of rows){
        const record=view.getRecord?.(row),d=record?.data;
        if(!record?.isModel||!records.includes(record)||view.getNode?.(record)!==row
          ||row.getAttribute('data-recordid')!==String(record.internalId)||row.getAttribute('data-boundview')!==grid.id
          ||typeof d.Name!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(d.Name))continue;
        const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+d.Name&&!e.closest('.x-grid-row-summary'));
        if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
        datatovarCells.set(refOf(cells[0]),{field_key:d.Name,record_id:String(record.internalId),role,
          row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
      }
    }
    const crossTableCells=new Map();
    if(!discoverRoots&&wizard.stage==='crosstable')for(const [gridName,column,available] of [
      ['grdDataFields','colDisplayName_',true],['grdUsedFields','colUsedFields_',false]]){
      const base=wizard.root_tid+';CrossTabWizard;',gs=tids.get(base+gridName+';tbl')??[];
      if(gs.length!==1)continue;
      const grid=gs[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.ChainedStore'||store.isLoading?.()
        ||!Array.isArray(records)||records.length>1004)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();if(rows.length>200)continue;
      for(const row of rows){
        const record=view.getRecord?.(row),d=record?.data;
        if(!record?.isModel||!records.includes(record)||view.getNode?.(record)!==row
          ||row.getAttribute('data-recordid')!==String(record.internalId)||row.getAttribute('data-boundview')!==grid.id
          ||d.IsCountCase!==false||typeof d.DisplayName!=='string'||!d.DisplayName||!Number.isSafeInteger(d.Index)
          ||![0,1,2,3].includes(d.Disposition)||available&&d.Disposition!==0)continue;
        const key=d.DisplayName.replace(/\s/g,'_').replace(/,/g,'');
        const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+key&&!e.closest('.x-grid-row-summary'));
        if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
        crossTableCells.set(refOf(cells[0]),{input_index:d.Index,record_id:String(record.internalId),label:d.DisplayName,
          disposition:d.Disposition,role:available?'available':'used',row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
      }
    }
    const collapseCells=new Map();
    // Bind partially populated/virtualized collapse lists to their actual local
    // records. Empty section summaries share data-tid with rows and are excluded.
    if(!discoverRoots&&wizard.stage==='collapse')for(const [gridName,column,role] of [
      ['grdDataFields','colDisplayName_','available'],['grdUsedFields','colUsedFields_',null]]) {
      const base=wizard.root_tid+';ColumnFlippingWizard;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1)continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.();
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.ChainedStore')continue;
      const records=store.getData?.()?.items;
      if(!Array.isArray(records)||records.length>1002)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();
      if(rows.length>200)continue;
      for(const row of rows){
        const index=Number(row.getAttribute('data-recordindex')),record=records[index],d=record?.data;
        if(!Number.isSafeInteger(index)||index<0||!record?.isModel||typeof d?.Name!=='string'||!d.Name
          ||row.getAttribute('data-recordid')!==String(record.internalId)||row.getAttribute('data-boundview')!==grid.id
          ||![0,6,7].includes(d.Disposition)||role==='available'&&d.Disposition!==0)continue;
        const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+d.Name&&!e.closest('.x-grid-row-summary'));
        if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
        collapseCells.set(refOf(cells[0]),{field_key:d.Name,record_id:String(record.internalId),row_ref:refOf(row),
          grid_ref:refOf(grid),role:role??(d.Disposition===6?'information':d.Disposition===7?'transposed':'invalid'),wizard_root_ref:wizard.root_ref});
      }
    }
    const unionCells=new Map();
    if(!discoverRoots&&wizard.stage==='union'){
      const base=wizard.root_tid+';UnionDataWizard;',grids=tids.get(base+'grdUnionData;grd-1;tbl')??[];
      if(grids.length===1){
        const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&Array.isArray(records)&&records.length<=1000)
        for(const row of grid.querySelectorAll('table.x-grid-item')){
          const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
          if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
          for(const cell of row.querySelectorAll('[data-tid]')){
            const tid=getTid(cell),match=/;normalHeaderCt;(chk|col)([1-9][0-9]*)_/.exec(tid??'');
            if(!match||tid!==base+'normalHeaderCt;'+match[1]+match[2]+'_'+d.Name||Number(match[2])>14||!visible(cell)||sensitive(cell))continue;
            unionCells.set(refOf(cell),{part:match[1]==='chk'?'check':'field',port:Number(match[2]),field_key:d.Name,record_id:String(r.internalId),row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    const enrichCells=new Map();
    if(!discoverRoots&&wizard.stage==='enrich'){
      const base=wizard.root_tid+';EnrichDataWizard;',grids=tids.get(base+'grdEnrichData;grd-1;tbl')??[];
      if(grids.length===1){
        const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&Array.isArray(records)&&records.length<=1000)
        for(const row of grid.querySelectorAll('table.x-grid-item')){
          const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
          if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
          for(const cell of row.querySelectorAll('[data-tid]')){
            const tid=getTid(cell),match=/;normalHeaderCt;(chk|col)([1-9][0-9]*)_/.exec(tid??'');
            if(!match||tid!==base+'normalHeaderCt;'+match[1]+match[2]+'_'+d.Name||Number(match[2])>14||!visible(cell)||sensitive(cell))continue;
            enrichCells.set(refOf(cell),{part:match[1]==='chk'?'check':'field',port:Number(match[2]),field_key:d.Name,record_id:String(r.internalId),row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    const ungroupCells=new Map();
    if(!discoverRoots&&wizard.stage==='ungroup')for(const [gridName,column,side] of [['grdUngroupColumns','colUngroup',0],['grdSupportColumns','colSupport',1]]){
      const base=wizard.root_tid+';UngroupDataWizard;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1)continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.Store'||store.isLoading?.()||!Array.isArray(records)||records.length>1000)continue;
      for(const row of grid.querySelectorAll('table.x-grid-item')){
        const index=Number(row.getAttribute('data-recordindex')),r=records[index];
        if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof r.data?.Name!=='string'||!r.data.Name||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
        for(const part of ['', 'UsageType']){
          const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+part+'_'+r.data.Name);
          if(cells.length===1&&visible(cells[0])&&!sensitive(cells[0]))ungroupCells.set(refOf(cells[0]),{side,part:part?'role':'field',field_key:r.data.Name,record_id:String(r.internalId),row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
        }
      }
    }
    const joinCells=new Map();
    if(!discoverRoots&&wizard.stage==='join')for(const [gridName,column,side] of [['grdSourceColumns','colSourceName_','left'],['grdTargetColumns','colDisplayName_','right']]){
      const base=wizard.root_tid+';JoinDataWizard;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1)continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.Store'||store.isLoading?.()||!Array.isArray(records)||records.length>1000)continue;
      for(const row of grid.querySelectorAll('table.x-grid-item')){
        const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
        if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
        const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+d.Name);
        if(cells.length===1&&visible(cells[0])&&!sensitive(cells[0]))joinCells.set(refOf(cells[0]),{side,field_key:d.Name,record_id:String(r.internalId),row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
      }
    }
    const replacementCells=new Map();
    if(!discoverRoots&&wizard.stage==='replacement'){
      const base=wizard.root_tid+';ReplaceColumnsWizard;';
      const inputElements=tids.get(base+'grdDataList')??[],inputElement=inputElements.length===1?inputElements[0]:null,inputGrid=inputElement&&globalThis.Ext?.getCmp?.(inputElement.id),selection=inputGrid?.getSelectionModel?.().getSelection?.();
      const inputRecords=inputGrid?.getStore?.().getData?.()?.items;
      const selected=inputGrid?.el?.dom===inputElement&&selection?.length===1&&Array.isArray(inputRecords)&&inputRecords.includes(selection[0])?selection[0]:null;
      if(selected?.isModel&&typeof selected.data?.Name==='string'){
        for(const group of [0,1]){
        const buttons=tids.get(base+'grdReplaceItems;tbl;GroupHeader;'+group+';AddButton')??[];
        if(buttons.length===1&&visible(buttons[0])&&!sensitive(buttons[0]))replacementCells.set(refOf(buttons[0]),{field_key:selected.data.Name,record_id:String(selected.internalId),selected_record_id:String(selected.internalId),role:'control',part:'add',collection_id:group,wizard_root_ref:wizard.root_ref});
        }
      }
      if(selected?.isModel){
        if(selected.data?.ReplaceMode===1){
          const es=tids.get(base+'cbxReplaceOther;trg_picker')??[];
          if(es.length===1&&visible(es[0])&&!sensitive(es[0]))replacementCells.set(refOf(es[0]),{field_key:selected.data.Name,record_id:String(selected.internalId),selected_record_id:String(selected.internalId),role:'control',part:'other_picker',wizard_root_ref:wizard.root_ref});
          // The split-button menu is a portal, outside the wizard subtree.
          const buttons=tids.get(base+'btnTypeChange')??[],menus=tids.get(base+'btnTypeChange;mn')??[];
          const button=buttons.length===1?globalThis.Ext?.getCmp?.(buttons[0].id):null;
          if(button?.el?.dom===buttons[0]&&menus.length===1&&button.menu?.el?.dom===menus[0]&&visible(menus[0])){
            for(const suffix of ['Str','Int','Float','DTime','Boolean']){
              const items=tids.get(base+'itmTypeChange'+suffix)??[],item=items.length===1?globalThis.Ext?.getCmp?.(items[0].id):null;
              if(items.length===1&&item?.el?.dom===items[0]&&item.ownerCt===button.menu&&menus[0].contains(items[0])&&visible(items[0])&&!sensitive(items[0]))
                replacementCells.set(refOf(items[0]),{field_key:selected.data.Name,record_id:String(selected.internalId),selected_record_id:String(selected.internalId),role:'control',part:'result_type',wizard_root_ref:wizard.root_ref});
            }
          }
        }
        const grids=tids.get(base+'grdReplaceItems')??[],editors=tids.get(base+'ReplaceEditor')??[];
        if(grids.length===1&&editors.length===1&&grids[0].contains(editors[0])&&visible(editors[0])){
          for(const tid of ['roweditorbuttons;update','roweditorbuttons;cancel',...['ReplaceEditor','ReplaceEditor-1'].flatMap(side=>['txt','num','Int64Field','datetimefield','cbx'].map(kind=>base+side+';fldVariant;ValueContainer;'+kind+';trg_SetNullTrigger'))]){
            const es=(tids.get(tid)??[]).filter(e=>grids[0].contains(e)&&visible(e)&&!sensitive(e));
            if(es.length===1)replacementCells.set(refOf(es[0]),{field_key:selected.data.Name,record_id:String(selected.internalId),selected_record_id:String(selected.internalId),role:'control',part:tid.endsWith('update')?'update':tid.endsWith('cancel')?'cancel':'set_null',wizard_root_ref:wizard.root_ref});
          }
        }
      }
      if(selected?.isModel&&selected.data?.ReplaceMode===2){const es=tids.get(base+'cbxReplaceOther;trg_picker')??[];if(es.length===1&&visible(es[0])&&!sensitive(es[0]))replacementCells.set(refOf(es[0]),{field_key:selected.data.Name,record_id:String(selected.internalId),selected_record_id:String(selected.internalId),role:'control',part:'other_picker',wizard_root_ref:wizard.root_ref});}
      for(const [gridName,role] of [['grdDataList','field'],['grdReplaceItems','pair'],...(selected?.data?.ReplaceMode===2?[['grdInputSource','external']]:[])]){
        const grids=tids.get(base+gridName+';tbl')??[];if(grids.length!==1)continue;
        const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom!==grid||store?.$className!=='Ext.data.Store'||store.isLoading?.()||!Array.isArray(records)||records.length>1000)continue;
        for(const row of grid.querySelectorAll('table.x-grid-item')){
          const r=records.find(r=>String(r.internalId)===row.getAttribute('data-recordid')),d=r?.data;
          if(!r?.isModel||row.getAttribute('data-boundview')!==grid.id||role==='pair'&&(!selected||!(d.CollectionID===0&&Object.hasOwn(d,'DataValueType')||d.CollectionID===1&&Object.hasOwn(d,'RegularExpression'))))continue;
          const name=role==='field'?d.Name:selected.data.Name;if(typeof name!=='string'||!name||role==='external'&&(![0,3,4,6].includes(d.UsageType)||typeof d.Name!=='string'))continue;
          for(const [column,part] of role==='field'?[['colInputData_','select'],['colReplaceSource_','mode']]:role==='external'?[['colInputSourceUsage_','usage']]:[['colReplaceValue_','from'],['colReplaceBy_','to'],['colReplaceDelete_','delete']]){
            const tid=base+column+(role==='field'?name:role==='external'?d.Name:d.Index),cells=[...row.querySelectorAll('[data-tid]')].filter(e=>(role==='pair'&&d.CollectionID===1?(getTid(e)??'').startsWith(base+column):getTid(e)===tid)&&!e.closest('tr.x-grid-row-summary'));
            if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
            replacementCells.set(refOf(cells[0]),{field_key:name,record_id:String(r.internalId),selected_record_id:role==='pair'||role==='external'?String(selected.internalId):null,...(role==='external'?{source_field:d.Name}:{}),role,part,index:role==='pair'?d.Index:null,row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    const smoothingCells=new Map();
    if(!discoverRoots&&wizard.stage==='smoothing'){
      const base=wizard.root_tid+';SmoothingWizard;',grids=tids.get(base+'grdColumnsSettings;tbl')??[];
      if(grids.length===1){const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&Array.isArray(records)&&records.length<=1000)
        for(const row of grid.querySelectorAll('table.x-grid-item')){
          const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
          if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||typeof d.Usable!=='boolean'||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
          for(const [column,part] of [['colDisplayName_','field'],['colUsable_','used'],['colAlgorithm_','algorithm']]){
            const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>(getTid(e)??'').startsWith(base+column));
            const targets=part==='used'&&cells.length===1?[...cells[0].querySelectorAll('img.x-grid-checkcolumn')]:cells;
            if(targets.length!==1||!visible(targets[0])||sensitive(targets[0])||part==='used'&&targets[0].classList.contains('x-grid-checkcolumn-checked')!==d.Usable)continue;
            smoothingCells.set(refOf(targets[0]),{part,field_key:d.Name,record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    const elimOutlierCells=new Map();
    if(!discoverRoots&&wizard.stage==='elim_outlier'){
      const base=wizard.root_tid+';ElimOutlierWizard;',grids=tids.get(base+'grdColumnsSettings;tbl')??[];
      if(grids.length===1){const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&Array.isArray(records)&&records.length<=1000)
        for(const row of grid.querySelectorAll('table.x-grid-item')){
          const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
          if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||typeof d.ChkUsable!=='boolean'||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
          for(const [column,part] of [['colDisplayName_','field'],['colUsable_','used']]){
            const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>(getTid(e)??'').startsWith(base+column));
            const targets=part==='used'&&cells.length===1?[...cells[0].querySelectorAll('img.x-grid-checkcolumn')]:cells;
            if(targets.length!==1||!visible(targets[0])||sensitive(targets[0])||part==='used'&&targets[0].classList.contains('x-grid-checkcolumn-checked')!==d.ChkUsable)continue;
            elimOutlierCells.set(refOf(targets[0]),{part,field_key:d.Name,record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    const missingValuesCells=new Map();
    if(!discoverRoots&&wizard.stage==='missing_values'){
      const base=wizard.root_tid+';DataRecoveryWizard;',grids=tids.get(base+'grdColumnsSettings;tbl')??[];
      if(grids.length===1){
        const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&Array.isArray(records)&&records.length<=1000)
        for(const row of grid.querySelectorAll('table.x-grid-item')){
          const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
          if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
          for(const [column,part] of [['colUsage_','usage'],['colMethod_','method']]){
            const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+d.Name);
            if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
            missingValuesCells.set(refOf(cells[0]),{field_key:d.Name,record_id:String(r.internalId),part,row_ref:refOf(row),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    // Bind rendered date fields and checkboxes to their cached native row.
    // Repeated labels are allowed; record identity, not label, chooses a field.
    const dateTimeCells=new Map();
    if(!discoverRoots&&wizard.stage==='date_time')for(const [gridName,role] of [['grdColumns','field'],['grdDataFormat','flag']]) {
      const base=wizard.root_tid+';DateReformWizard;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1)continue;const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.Store'||store.isLoading?.()||!Array.isArray(records)||records.length>1000)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();if(rows.length>200)continue;
      for(const row of rows){const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
        if(!Number.isSafeInteger(index)||index<0||!r?.isModel||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
        if(role==='field'){
          const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>(getTid(e)??'').startsWith(base+'colDisplayName_'));
          if(cells.length===1&&typeof d.Name==='string'&&d.DataType===2&&cells[0].textContent.trim()===d.DisplayName)
            dateTimeCells.set(refOf(cells[0]),{role,field_key:d.Name,record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
        }else for(const flag of ['DoDateTimeFirst','DoDateTimeLast','DoNumber','DoString']){
          const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+'col'+flag+'_'+index);
          const imgs=cells.length===1?[...cells[0].querySelectorAll('img.x-grid-checkcolumn')]:[];
          if(imgs.length===1&&typeof d[flag]==='boolean'&&imgs[0].classList.contains('x-grid-checkcolumn-checked')===d[flag])
            dateTimeCells.set(refOf(imgs[0]),{role,flag,func:d.Func,iso:d.ISO8601,checked:d[flag],record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          // The same cell opens the native string-format editor (Ext CellEditing);
          // a click away from the checkbox image never toggles the flag.
          if(flag==='DoString'&&cells.length===1&&typeof d.StringFmt==='string')
            dateTimeCells.set(refOf(cells[0]),{role:'format_cell',func:d.Func,iso:d.ISO8601,string_format:d.StringFmt,record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
        }
      }
    }
    // The active string-format editor is one ComboBox inside the matrix; its
    // anonymous input carries the typed text. Bind it to the edited record only.
    if(!discoverRoots&&wizard.stage==='date_time'){
      const base=wizard.root_tid+';DateReformWizard;',editors=tids.get(base+'grdDataFormat;tbl;celleditor;FormatStrEditor;cbx')??[],panels=tids.get(base+'grdDataFormat')??[];
      if(editors.length===1&&panels.length===1){
        // CellEditing belongs to the grid panel, not to its table view.
        const inputs=[...editors[0].querySelectorAll('input[type="text"]')],panel=globalThis.Ext?.getCmp?.(panels[0].id),context=panel?.findPlugin?.('cellediting')?.context,record=context?.record;
        if(inputs.length===1&&panel?.el?.dom===panels[0]&&context?.column?.dataIndex==='DoString'&&record?.isModel&&record.data.Func===18&&record.data.ISO8601===false)
          dateTimeCells.set(refOf(inputs[0]),{role:'format_editor',func:18,iso:false,record_id:String(record.internalId),grid_ref:refOf(panels[0]),wizard_root_ref:wizard.root_ref});
      }
    }
    // A removed date transform can leave a renamed, unbound output behind.
    // Expose its native delete cell only in this date wizard's conditional page.
    if(!discoverRoots&&wizard.stage==='output_mapping'&&tids.has(wizard.root_tid+';DateReformWizard')){
      const base=wizard.root_tid+';DerivedDataSourceMappingEngineOutputPortWizard;',grids=tids.get(base+'grdTargetColumns;tbl')??[];
      if(grids.length===1){const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
        if(view?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()&&Array.isArray(records)&&records.length<=1000){
          for(const row of grid.querySelectorAll('table.x-grid-item')){
            const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
            if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name||d.ConnectedRecord!==null||d.Required!==false
              ||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
            const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+'colTargetDelete_'+d.Name);
            const buttons=cells.length===1?[...cells[0].querySelectorAll('img[role="button"]')]:[];
            if(buttons.length===1&&!buttons[0].classList.contains('x-item-disabled')&&visible(cells[0])&&!sensitive(cells[0]))
              dateTimeCells.set(refOf(cells[0]),{role:'output_delete',field_key:d.Name,record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
          }
        }
      }
    }
    // Expose only native-bound source cells for exact manual output creation.
    if(!discoverRoots&&['output_mapping','input_mapping'].includes(wizard.stage))for(const form of wizard.stage==='input_mapping'?['TuneDataSourceMappingWizard']
      :['DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard']){
      const base=wizard.root_tid+';'+form+';',modes=tids.get(base+'rbLinks')??[],grids=tids.get(base+'grdSourceColumns;tbl')??[];
      if(modes.length!==1||!modes[0].classList.contains('x-form-cb-checked')||grids.length!==1)continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||store?.$className!=='Ext.data.Store'||store.isLoading?.()||!Array.isArray(records)||records.length>1000)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();if(rows.length>200)continue;
      for(const row of rows){
        const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
        if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name
          ||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
        const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+'colSourceName_'+d.Name);
        if(cells.length===1&&cells[0].textContent.trim()===d.DisplayName&&visible(cells[0])&&!sensitive(cells[0]))
          dateTimeCells.set(refOf(cells[0]),{role:'output_source',field_key:d.Name,record_id:String(r.internalId),grid_ref:refOf(grid),wizard_root_ref:wizard.root_ref});
      }
    }
    // The constant trigger is a role-less Ext div. Bind it to the active
    // method editor and its exact cached field before exposing a gesture.
    if(!discoverRoots&&wizard.stage==='missing_values'){
      const base=wizard.root_tid+';DataRecoveryWizard;',containers=tids.get(base+'grdColumnsSettings')??[];
      const grid=containers.length===1?globalThis.Ext?.getCmp?.(containers[0].id):null,plugin=grid?.editingPlugin,context=plugin?.context;
      const records=grid?.getStore?.()?.getData?.()?.items;
      const editorTid=base+'grdColumnsSettings;tbl;celleditor;cbx',editors=tids.get(editorTid)??[],triggers=tids.get(editorTid+';trg_SetNullValue')??[];
      if(grid?.el?.dom===containers[0]&&plugin?.editing===true&&context?.grid===grid&&context.field==='ActionNull'
        &&Array.isArray(records)&&records.length<=1000&&records.includes(context.record)&&context.record?.data?.ActionNull===6
        &&editors.length===1&&triggers.length===1&&containers[0].contains(editors[0])&&editors[0].contains(triggers[0])&&visible(triggers[0])&&!sensitive(triggers[0])){
        const field=[...missingValuesCells.values()].find(f=>f.part==='method'&&f.record_id===String(context.record.internalId));
        if(field)missingValuesCells.set(refOf(triggers[0]),{...field,part:'constant'});
      }
    }
    const sortingCells=new Map();
    if(!discoverRoots&&wizard.stage==='sorting')for(const [gridName,role] of [['grdFields','available'],['grdSorting','selected']]){
      const base=wizard.root_tid+';SortingWizard;SortingColumnCollection;',grids=tids.get(base+gridName+';tbl')??[];
      if(grids.length!==1)continue;
      const grid=grids[0],view=globalThis.Ext?.getCmp?.(grid.id),store=view?.getStore?.(),records=store?.getData?.()?.items;
      if(view?.el?.dom!==grid||!['Ext.data.Store','Ext.data.ChainedStore'].includes(store?.$className)||store.isLoading?.()||!Array.isArray(records)||records.length>1000)continue;
      const rows=[...grid.querySelectorAll('table.x-grid-item')];charge();if(rows.length>200)continue;
      for(const row of rows){const index=Number(row.getAttribute('data-recordindex')),r=records[index],d=r?.data;
        if(!Number.isSafeInteger(index)||index<0||!r?.isModel||typeof d?.Name!=='string'||!d.Name||row.getAttribute('data-recordid')!==String(r.internalId)||row.getAttribute('data-boundview')!==grid.id)continue;
        for(const [column,part] of role==='available'?[['colFieldDisplayName_','field']]:[['colSortDisplayName_','field'],['colSortDirection_','direction'],['colCaseSensitive_','case'],['colActionDelete_','delete']]){
          const cells=[...row.querySelectorAll('[data-tid]')].filter(e=>getTid(e)===base+column+d.Name);
          if(cells.length!==1||!visible(cells[0])||sensitive(cells[0]))continue;
          if(part==='case'&&![5,6].includes(d.DataType))continue;
          const targets=part==='field'?[cells[0]]:[...cells[0].querySelectorAll('img[role="button"]')];
          if(targets.length!==1||targets[0].classList.contains('x-item-disabled'))continue;
          sortingCells.set(refOf(cells[0]),{field_key:d.Name,record_id:String(r.internalId),row_ref:refOf(row),grid_ref:refOf(grid),role,part,wizard_root_ref:wizard.root_ref});
        }
      }
    }
    // The real delimited-import UI synchronizes the definitions with the
    // native horizontal scroller of its DATA preview. The settings grid itself
    // has overflow:hidden and must not be scrolled by guessing its internals.
    const importScroller=element=>wizard.import_columns?.page?.status==='complete_definition_page'
      && getTid(element)===wizard.root_tid+';ImportTextFileParamsWizard;ColumnDefsTuning;grdData;grd-1;tbl';
    const outputScroller=element=>!!wizard.output_columns?.definition_scroll_ref && wizard.output_columns.definition_scroll_ref===state.ids.get(element);
    // Bind visualizer cards to native port panels and view descriptors; card
    // titles and repeated ViewerCard tids are not identities.
    const viewerControls=new Map(),tableScrollers=new Map();
    const nativeViews=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
    const viewsRoot=tids.get(workflow?.prefix+';ViewsForm')??[];
    if(nativeViews?.constructor?.name==='ViewsForm' && viewsRoot.length===1 && nativeViews.FView?.el?.dom===viewsRoot[0]
      && nativeViews.FPortList && Object.keys(nativeViews.FPortList).length<=100
      && nativeViews.FViewDescList && Object.keys(nativeViews.FViewDescList).length<=100) {
      for(const [portGuid,p] of Object.entries(nativeViews.FPortList)) {
        if(p.Type!==0)continue;
        const panel=p.Panel?.el?.dom,tid=workflow.prefix+';ViewsForm;cntPorts;'+portGuid;
        if(!panel || getTid(panel)!==tid || (tids.get(tid)??[]).length!==1)continue;
        const addBase=workflow.prefix+';ViewsForm;ViewerAddCard';
        const add=[...panel.querySelectorAll('[data-tid]')].filter(e=>{
          const key=getTid(e);return key?.startsWith(addBase)&&/^(-[0-9]+)?$/.test(key.slice(addBase.length));
        });
        if(add.length===1 && visible(add[0]))viewerControls.set(refOf(add[0]),{kind:'add',port_guid:portGuid,port_panel_ref:refOf(panel)});
        for(const [guid,v] of Object.entries(nativeViews.FViewDescList)) {
          if(v.PortPanel!==p.Panel||v.Vendor?.constructor?.name!=='BrowseViewVendor')continue;
          const card=v.ViewerCard?.FView?.el?.dom,cardTid=card?getTid(card):null,cardBase=workflow.prefix+';ViewsForm;ViewerCard';
          if(!card||!panel.contains(card)||!cardTid?.startsWith(cardBase)||!/^(-[0-9]+)?$/.test(cardTid.slice(cardBase.length)))continue;
          // The hover-only Enter button disappears on pointer movement. Native
          // cards also open on double-click and retain their GUID/port binding.
          if((tids.get(cardTid)??[]).length===1 && visible(card))viewerControls.set(refOf(card),{kind:'enter',port_guid:portGuid,view_guid:guid,port_panel_ref:refOf(panel),card_ref:refOf(card)});
        }
      }
    }
    if(definitionPrefix && nativeViews?.constructor?.name==='ViewsForm' && nativeViews.FViewDescList && Object.keys(nativeViews.FViewDescList).length<=100) {
      for(const [guid,v] of Object.entries(nativeViews.FViewDescList)) {
        const root=v.BaseView?.FView?.el?.dom,key=root?getTid(root):null,panels=Object.entries(nativeViews.FPortList??{}).filter(([,p])=>p.Type===0&&p.Panel===v.PortPanel);
        if(v.Vendor?.constructor?.name!=='BrowseViewVendor'||!root||!visible(root)||panels.length!==1
          ||!new RegExp('^'+definitionPrefix+';ViewsForm;BrowseView(?:-[0-9]+)?$').test(key??''))continue;
        const grids=tids.get(key+';grdData;grd-1;tbl')??[];
        if(grids.length!==1||!root.contains(grids[0]))continue;
        const view=globalThis.Ext?.getCmp?.(grids[0].id),store=v.BaseView.FBrowseViewDataSourceController?.FDataStore;
        if(store?.$className!=='Ext.data.BufferedStore'||view?.el?.dom!==grids[0]||view.getStore?.()!==store)continue;
        tableScrollers.set(refOf(grids[0]),{view_guid:guid,port_guid:panels[0][0],table_tid:key});
      }
    }
    // E2E filestorage.ts:261 and observed Loginom: Files root is an anchor
    // without ARIA role. Only the unique current-tab navigation owner qualifies.
    const storageRootPanels=tids.get(workflow?.prefix+';NavigationBar;NavigationPanel')??[];
    const storageRootCandidates=tids.get(workflow?.prefix+';cnrNaviMode;b.s_Сервер>Файлы')??[];
    const storageRoot=storageRootPanels.length===1&&storageRootCandidates.length===1
      &&visible(storageRootPanels[0])&&storageRootPanels[0].contains(storageRootCandidates[0])
      &&visible(storageRootCandidates[0])&&!sensitive(storageRootCandidates[0])
      &&textOf(storageRootCandidates[0],true)==='Файлы'?storageRootCandidates[0]:null;
    const navigationUp=preparedNodeId&&preparedNativeNodeId===preparedNodeId&&nodeContext.status==='observed'
      &&nodeContext.kind==='node'&&(tids.get(workflow.prefix+';up')??[]).length===1?(tids.get(workflow.prefix+';up')??[]).filter(e=>{
        const component=globalThis.Ext?.getCmp?.(e.id);
        return component?.el?.dom===e&&component.disabled!==true&&e.getAttribute('data-qtip')==='Вверх'
          &&e.closest('[data-tid='+JSON.stringify(workflow.prefix+';NavigationBar')+']')
          &&e.querySelectorAll('.navigation-icon-up').length===1&&visible(e)&&!sensitive(e);
      }):[];
    // The path still names settings that were not opened, while its scenario is on the screen (No to the deactivation question).
    // Back is that way only when the previous step of this very path bar is the scenario that is open.
    const navigationBack=wizard.status==='absent'&&!dialogs.length&&preparedPendingWizardNode&&preparedNativeNodeId===preparedNodeId
      &&(tids.get(workflow?.prefix+';back')??[]).length===1?tids.get(workflow.prefix+';back').filter(e=>{
        const component=globalThis.Ext?.getCmp?.(e.id),owner=e.closest('[data-tid='+JSON.stringify(workflow.prefix+';NavigationBar')+']');
        const bar=owner&&globalThis.Ext?.getCmp?.(owner.id),open=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.Node?.data?.node;
        return component?.el?.dom===e&&component.disabled!==true&&e.getAttribute('data-qtip')==='Назад'
          &&bar?.el?.dom===owner&&!!open&&bar.FHistoryItems?.[bar.FHistoryIndex-1]?.data?.node===open
          &&e.querySelectorAll('.navigation-icon-back').length===1&&visible(e)&&!sensitive(e);
      }):[];
    const slidingWindowControl=element=>{
      if(wizard.stage!=='sliding_window')return false;
      const tid=getTid(element)??'',base=wizard.root_tid+';SlidingWindowWizard;';
      if(['roweditorbuttons;update','roweditorbuttons;cancel'].includes(tid)){
        const grids=tids.get(base+'grdColumns')??[],editors=tids.get(base+'grdColumns;roweditor')??[];
        return grids.length===1&&editors.length===1&&grids[0].contains(editors[0])&&visible(editors[0])
          &&grids[0].contains(element)&&(tids.get(tid)??[]).filter(e=>grids[0].contains(e)&&visible(e)).length===1;
      }
      return /;WizrdMCF;SlidingWindowWizard;(?:colDisplayName_[^;]+|pedIncompleteRecordsProcessing;ValueControl;(?:trg_picker|boundlist;[^;]+))$/.test(tid);
    };
    const binningControl=element=>wizard.stage==='binning'&&((getTid(element)??'').startsWith(wizard.root_tid+';MethodSettingsWizard-1;')&&/;(?:colDisplayName_\d+|colMethodType_\d+|colLowerBoundValue_\d+|colUpperBoundValue_\d+|colBinLabel_\d+|trg_picker|boundlist;[^;]+)$/.test(getTid(element))||(getTid(element)??'').startsWith('MethodSettingFrame;')&&/;(?:DisplayEl|trg_picker|boundlist;[^;]+)$/.test(getTid(element)));
    const coarseClassesControl=element=>wizard.stage==='coarse_classes'&&(getTid(element)??'').startsWith(wizard.root_tid+';CoarseClassesWizard-1;')&&/;(?:colColumnDisplayName_[^;]+|colColumnPurpose_[^;]+|trg_picker|boundlist;[^;]+|DisplayEl)$/.test(getTid(element)??'') || wizard.stage==='coarse_classes_model'&&(getTid(element)??'').startsWith(wizard.root_tid+';CoarseClassesWizard-2;CoarseClassesEditor;')&&/;(?:colColumnUsePrevBinning_[^;]+|colCoarseClassIndex_[0-9]+|colCoarseClassHighBorder_[0-9]+)$/.test(getTid(element)??'');
    const interesting = element => wizard.stage==='learn_partition'&&['pedSamplingMethod','ByColumnMethodForm;pedPartitionColumn','ValidationSettings;pedLearnValidationMethod','ValidationSettings;pedKFoldsSamplingMethod'].some(key=>(getTid(element)??'').startsWith(wizard.root_tid+';LearnPartitionWizard;'+key+';ValueControl;'))&&/;(?:trg_picker|boundlist;[^;]+)$/.test(getTid(element)??'') || booleanBindingCells.has(state.ids.get(element)) || !!booleanBindingBase&&(getTid(element)===booleanBindingBase+';SwitchButton'||getTid(element)===booleanBindingBase+';VariableControl;trg_picker') || importBindingCells.has(state.ids.get(element)) || wizard.stage==='text_import_file'&&(getTid(element)??'').startsWith(wizard.root_tid+';ImportTextFilePreviewWizard;edtFileName;')&&/;(?:SwitchButton|trg_picker)$/.test(getTid(element)??'') || ['lin_regression','lin_regression_details'].includes(wizard.stage)&&/;WizrdMCF;LinRegressionWizard(?:-1)?;ped(?:RegressionMethod|RegSelQuality|RidgeSetupMethod|LassoSetupMethod);ValueControl;(?:trg_picker|boundlist;[^;]+)$/.test(getTid(element)??'') || coarseClassesControl(element) || wizard.stage==='table_tree'&&(/;DataToTreeWizard;(?:colNodes_|colFields_|colDelete_)/.test(getTid(element)??'')|| (getTid(element)??'').startsWith('EditDataTreeNodeDefForm;')) || nodeErrorToastObservation&&getTid(element)==='toast;p.h;close'&&errorToast(element.closest('[data-tid="toast"]')) || binningControl(element) || ['table_tree','tree_json','json_tree','tree_table'].includes(wizard.stage)&&/;(?:TreeCheckbox|TreeExpander|trg_picker)$/.test(getTid(element)??'') || /;WizrdMCF;LogRegressionWizard(?:-1)?;ped(?:EventType|EventId|RegressionMethod|RegSelQuality|RidgeSetupMethod|LassoSetupMethod);ValueControl;(?:trg_picker|boundlist;[^;]+)$/.test(getTid(element)??'') || ['sampling','data_partition'].includes(wizard.stage)
      &&(getTid(element)??'').startsWith(wizard.root_tid+';')
      &&(/;(?:pedSamplingMethod|pedTestPriorityPosition);ValueControl;(?:trg_picker|boundlist;[^;]+)$/.test(getTid(element)??'')
        || /;(?:StratifiedMethodForm;grdStratifiedGrid;headercontainer;UsageFlag_[^;]+|BiasedMethodForm;colDisplayName_[^;]+|BiasedMethodForm;colBiasedValue_[^;]+)$/.test(getTid(element)??'')
        || /;SizeGridForm;col(?:SizeType|AbsoluteSize)_[^;]+$|;SequenceMethodForm;col[^;]+$/.test(getTid(element)??''))
      || wizard.stage==='col_union'&&/;ColUnionDataWizard;colDisplayText_[012]$/.test(getTid(element)??'') || wizard.stage==='auto_correlation'&&/;AutoCorrelationWizard;pedDomainCalc;ValueControl;(?:trg_picker|boundlist;[^;]+)$/.test(getTid(element)??'') || wizard.stage==='corr_analysis'&&/;CorrAnalysisWizard;colChk(?:First|Second)Set_[^;]+$/.test(getTid(element)??'') || slidingWindowControl(element) || [navigationUp,navigationBack].some(way=>way.length===1&&element===way[0]) || wizard.stage==='lin_regression'&&(getTid(element)??'')===wizard.root_tid+';LinRegressionWizard;pedRegressionMethod;ValueControl;trg_picker' || wizard.stage==='normalization'&&((getTid(element)??'').startsWith(wizard.root_tid+';NormTuneWizard;colDisplayName_')||getTid(element)===wizard.root_tid+';ColumnsEditForm;cbxNormType;trg_picker'||(getTid(element)??'').startsWith(wizard.root_tid+';NormTuneWizard;NormSettingsForm;DiscreteNormParamsForm;cbxReferenceType;')&&/;(?:trg_picker|boundlist;Первое_в_списке)$/.test(getTid(element)??'')) || /;WizrdMCF;CrossTabWizard;pedDisplayNameSeparator;ValueControl;(?:trg_picker|boundlist;[^;]+)$/.test(getTid(element)??'') || crossTableCells.has(state.ids.get(element)) || collapseCells.has(state.ids.get(element)) || missingValuesCells.has(state.ids.get(element)) || dateTimeCells.has(state.ids.get(element)) || smoothingCells.has(state.ids.get(element)) || elimOutlierCells.has(state.ids.get(element)) || !!graphNodeOf(element) || /;btnProduceType;mn;dpt(?:Default|Supplement|Replace)$/.test(getTid(element)??'') || replacementCells.has(state.ids.get(element)) || enrichCells.has(state.ids.get(element)) || unionCells.has(state.ids.get(element)) || ungroupCells.has(state.ids.get(element)) || joinCells.has(state.ids.get(element)) || /^MF;TF(?:-\d+)?;ModelForm;PreviewWindow;p\.h;close$/.test(getTid(element)??'') || element===storageRoot || filterCells.has(state.ids.get(element)) || reformColumnCells.has(state.ids.get(element)) || outputColumnCells.has(state.ids.get(element)) || tableScrollers.has(state.ids.get(element)) || viewerControls.has(state.ids.get(element)) || /;ViewsForm;colVendors_Визуализаторы>[^;]+;TreeText$/.test(getTid(element)??'') || processGridControls.has(state.ids.get(element)) || processExpanders.has(state.ids.get(element)) || outputScroller(element) || importScroller(element) || processCells.has(state.ids.get(element)) || processMenuControls.has(state.ids.get(element)) || sortingCells.has(state.ids.get(element)) || groupingCells.has(state.ids.get(element)) || datatovarCells.has(state.ids.get(element)) || !!comboPart(element) || importColumnCellRefs.has(state.ids.get(element)) || element.matches('button,input,textarea,select,[contenteditable="true"],[role="button"],[role="checkbox"],[role="radio"],[role="combobox"],[role="menuitem"],[role="tab"],[role="treeitem"],[role="option"],[role="spinbutton"]')
      || wizard.calculator_preview?.status==='observed'&&getTid(element)===wizard.calculator_preview.root_tid+';p.h;close'
      || /;(?:Input|Output)_[^;]+$|;Label;Label$|;Graph;[^;]+$|;btn[^;]+$|;edt[^;]+$|;mi[^;]+$|;tb(?:-\d+)?$|;CalcDataWizard;btnCalcMode;mn;cm(?:Expression|JavaScript)$/.test(getTid(element) ?? '')
      // Pinned E2E bg/selectors.ts:272,279,286: palette tree labels and
      // expanders are spans without button/treeitem roles in some UI builds.
      || /;ModelForm;colVendors_Компоненты>[^;]+;(?:TreeText|TreeExpander)$/.test(getTid(element) ?? '')
      // E2E helpers/navigation.ts ByPanel and live MapTreeForm: navigation
      // labels/expanders have no ARIA role. Only exact navigation tree parts.
      || /^MF;(?:TF(?:-\d+)?;)?MapTreeForm;colNavigation_Сервер>[^;]+;(?:TreeText|TreeExpander)$/.test(getTid(element) ?? '')
      // Show Node leaves a node breadcrumb above the same graph. Expose only
      // its observed parent scenario for a prepared-node return operation.
      || !!definitionPrefix && workflowNavigation.status==='observed'&&workflowNavigation.control_ref===refOf(element)
      || !!definitionPrefix && nodeContext.status==='observed' && nodeContext.kind==='node'
        && nodeContext.path?.at(-2)?.ref===refOf(element)
      // E2E bg/selectors.ts:1068 and bg/helpers/wizard.ts:29: the node
      // settings affordance can be SVG without a button role.
      || /;Graph;[^;]+;(?:Setting|Visualizers)$/.test(getTid(element) ?? '')
      || (getTid(element) ?? '')===workflow?.prefix+';WizrdMCF;CalcDataWizard;cmpExpression'
      || (getTid(element) ?? '')===workflow?.prefix+';WizrdMCF;PythonCodeWizard;cmpCodeCM'
      || (getTid(element) ?? '').startsWith(workflow?.prefix+';WizrdMCF;CalcDataWizard;colExpressionName_')
      // E2E bg/selectors.ts:970: context-menu item wrappers carry stable
      // mn;mni* tids even when their inner ARIA menuitem has no test ID.
      || /^mn;mni[^;]+$/.test(getTid(element) ?? '') || /^mnUnionGrid;mni(?:LinksAuto|RemoveLinks)$/.test(getTid(element) ?? '')
      // E2E filestorage.FolderSelector/OpenFolder: storage names are table
      // cells without button roles. The observed row identity owns the gesture.
      || /;FileStorageForm;colName_[^;]+$/.test(getTid(element) ?? '')
      || /;(?:Display|Input)El$/.test(getTid(element) ?? '') && element.matches('.x-form-checkbox,.x-form-radio')
      // Loginom message-box buttons are anchors without an ARIA button role;
      // their pinned test identifiers end with tlb;yes / tlb;no, not btn*.
      || ((getTid(element) ?? '').startsWith('msgbox') && /;tlb;(?:yes|no|ok|cancel)$/.test(getTid(element)) && !!dialogRef(element));
    const graphElements = graphPrefix ? all.filter(element=>ownedGraph(element) && visible(element) && !sensitive(element)) : [];
    // Uniqueness is fixed within this synchronous read. Control ranking asks
    // for the same node repeatedly; do not rescan the graph for each lookup.
    const graphElementCounts=new Map();
    for(const element of graphElements){const tid=getTid(element);graphElementCounts.set(tid,(graphElementCounts.get(tid)??0)+1);}
    const labels = [...new Set(graphElements.filter(element => /;Label;Label$/.test(getTid(element)) && visible(element))
      .map(element => getTid(element).slice(graphPrefix.length).replace(/;Label;Label$/, '')).filter(label => label && label !== 'Переменные_сценария'))].sort();
    const graphLabels=new Set(labels);
    const graphNodeOf=element=>{
      const tid=getTid(element)??'';
      if(!ownedGraph(element))return null;
      const body=tid.slice(graphPrefix.length);
      // Native automatic labels may themselves contain semicolons. Resolve
      // against complete observed label keys, never the first split token.
      const matches=[...graphLabels].filter(label=>['',';Label;Label',';Setting',';Visualizers'].some(suffix=>body===label+suffix));
      if(matches.length!==1)return null;
      const label=matches[0],suffix=body.slice(label.length);
      if(graphElementCounts.get(graphPrefix+label)!==1)return null;
      const part=suffix===''?'body':suffix===';Label;Label'?'label':suffix===';Setting'?'settings':suffix===';Visualizers'?'visualizers':null;
      return part?{node_label:label,part,...(part==='label'?{label_text:textOf(element,false,'')}: {})}:null;
    };
    const priority = { graph_editor: 0, dialog: 1, graph: 2, workflow: 3, global: 4 };
    // A saved filter can contain 128 rows. Keep its visible controls ahead
    // of clipped rows so the compact observation can drive bounded scrolling.
    const filterPriority=memoRead(element=>{
      const cell=filterCells.get(state.ids.get(element));if(!cell)return null;
      const box=boxOf(element),x=box.x+box.width/2,y=box.y+box.height/2;
      if(x<0||y<0||x>=globalThis.innerWidth||y>=globalThis.innerHeight)return 30;
      charge();const hit=document.elementFromPoint(x,y);
      return hit&&(hit===element||element.contains(hit))?-27:30;
    });
    const controlPriority = memoRead(element => {
      const tid=getTid(element)??'',base=workflow?.prefix+';WizrdMCF;';
      const filterRank=filterPriority(element);if(filterRank!==null)return filterRank;
      if(/^mn;mni[^;]+$/.test(tid) || element.getAttribute('role')==='menuitem')return -30;
      if(comboPart(element)?.kind==='option')return -25;
      if(comboPart(element)?.kind==='picker' && comboPart(element).field.scope==='import_column')return -24;
      if(dialogRef(element))return -20;
      // Keep lifecycle and selected-expression controls on the first compact
      // page, ahead of Calculator operator palettes and rendered preview cells.
      // Import types are needed before advancing: metadata cell_refs are not
      // issued controls. Deliver type cells first instead of burying them behind
      // all format inputs and preview controls on later compact pages.
      if(importScroller(element))return -13;
      if(importColumnCellRefs.has(state.ids.get(element)))return /_2$/.test(tid)?-12:-11;
      if(wizardButtons.some(name=>tid===base+name))return -10;
      if(['btnCalcMode','btnAddExpr','btnExprEdit'].some(name=>tid===base+'CalcDataWizard;'+name))return -9;
      if(tid===base+'CalcDataWizard;cmpExpression'||tid===base+'PythonCodeWizard;cmpCodeCM')return -8;
      if(tid.startsWith(base+'CalcDataWizard;colExpressionName_'))return -7;
      if((getTid(element.closest('[data-tid]'))??'').startsWith(base) && !dangerous(element)
        && element.matches('input,textarea,select,[contenteditable="true"]'))return -6;
      const graphNode=graphNodeOf(element);
      if(graphNode)return graphNode.part==='settings'?1.5:graphNode.part==='body'?1.6:1.7;
      return priority[scopeOf(element)];
    });
    scanStage='controls';
    const controls = candidates.filter(interesting)
      // Loginom draws anonymous canvas geometry with repeated Graph;Vertex
      // tids even in an empty draft. It is not a node or an actionable target.
      // Preserve a real uniquely labelled node whose actual name is Vertex.
      .filter(element=>!ownedGraph(element) || getTid(element)!==graphPrefix+'Vertex' || graphNodeOf(element))
      // The Stop and Delete icons of the process rows, also below the window: no step presses them, and they were most of a reading
      // in a long chat. A run is stopped through the menu of its proved row.
      .filter(element=>!definitionPrefix || !processBase || element.tagName.toLowerCase()!=='img' || getTid(element)!==null
        || !['ActionStop','ActionDelete'].some(name=>(getTid(element.closest('td[data-tid]'))??'').startsWith(processBase+'col'+name+'_')))
      .filter(element=>!element.closest('[data-tid="mnContextMenu"]') || processMenuControls.has(state.ids.get(element))).filter(element=>!selectedRoot || selectedRoot===element || selectedRoot.contains(element)
        ||[navigationUp,navigationBack].some(way=>way.length===1&&element===way[0])&&getTid(selectedRoot)===definitionPrefix+';NavigationBar;NavigationPanel'
        ||preparedNodeId&&getTid(selectedRoot)===definitionPrefix+';ModelForm;cmpDiagram'&&getTid(element)===definitionPrefix+';ModelForm;btnToggleActivateCurrent')
      .sort((left, right) => controlPriority(left) - controlPriority(right));
    const checkStateOf = element => {
      const type=element.getAttribute('type'),role=element.getAttribute('role');
      if (element.tagName.toLowerCase()==='input' && ['checkbox','radio'].includes(type)) {
        return {kind:type,checked:element.checked===true,indeterminate:element.indeterminate===true,source:'native'};
      }
      // E2E wizard.ts:425-455 and app_consts.ts:245: exact owner tid and
      // x-form-cb-checked are Loginom's Ext checkbox state, not input.value.
      const tid=getTid(element),ownerTid=tid?.replace(/;(?:Display|Input)El$/,'');
      if (ownerTid!==tid && element.matches('.x-form-checkbox,.x-form-radio')) {
        // A hidden twin of the panel can carry the same tid: the owner is the one around this element.
        const owners=(tids.get(ownerTid)??[]).filter(owner=>owner.contains(element));
        if (owners.length===1) return {kind:element.matches('.x-form-radio')?'radio':'checkbox',
          checked:owners[0].classList.contains('x-form-cb-checked'),indeterminate:false,source:'loginom_ext',owner_ref:refOf(owners[0])};
      }
      const value=element.getAttribute('aria-checked');
      if (['checkbox','radio'].includes(role) && ['true','false','mixed'].includes(value)) return {kind:role,checked:value==='mixed'?null:value==='true',indeterminate:value==='mixed',source:'aria'};
      return null;
    };
    // Controls share almost all ancestors (LAB-1389 :913, export wizard after
    // focus). Within one synchronous read, memoRead reuses each ancestor's
    // scroll owner instead of re-reading its extents and style per control.
    const verticalOwner = memoRead(parent => {
      if (!parent || parent===document.body) return null;
      charge();
      return parent.scrollHeight>parent.clientHeight && ['auto','scroll'].includes(getComputedStyle(parent).overflowY)
        ? parent : verticalOwner(parent.parentElement);
    });
    const horizontalOwner = memoRead(parent => {
      if (!parent || parent===document.body) return null;
      charge();
      return parent.scrollWidth>parent.clientWidth && ['auto','scroll'].includes(getComputedStyle(parent).overflowX)
        ? parent : horizontalOwner(parent.parentElement);
    });
    const scrollOf = element => {
      const parent=verticalOwner(element);
      return parent ? { ref: refOf(parent), top: parent.scrollTop, max_top: parent.scrollHeight-parent.clientHeight } : null;
    };
    const horizontalScrollOf = element => {
      const parent=horizontalOwner(element);
      return parent ? {ref:refOf(parent),left:parent.scrollLeft,max_left:parent.scrollWidth-parent.clientWidth} : null;
    };
    const scrollHitBounds=memoRead(parent=>{
      if(!parent||parent===document.body)return {left:-Infinity,right:Infinity,top:-Infinity,bottom:Infinity};
      const bounds=scrollHitBounds(parent.parentElement),style=getComputedStyle(parent);
      const clipsX=['auto','scroll','hidden'].includes(style.overflowX);
      const clipsY=['auto','scroll','hidden'].includes(style.overflowY);
      if(!clipsX&&!clipsY)return bounds;
      const box=boxOf(parent);
      if(![box.x,box.y,box.width,box.height].every(Number.isFinite))return bounds;
      return {left:clipsX?Math.max(bounds.left,box.x):bounds.left,right:clipsX?Math.min(bounds.right,box.x+box.width):bounds.right,
        top:clipsY?Math.max(bounds.top,box.y):bounds.top,bottom:clipsY?Math.min(bounds.bottom,box.y+box.height):bounds.bottom};
    });
    const interactionOf = (element, accept, clip, centerOnly=false) => {
      const box=boxOf(element), width=globalThis.innerWidth ?? document.documentElement.clientWidth,
        height=globalThis.innerHeight ?? document.documentElement.clientHeight;
      if (![width,height].every(Number.isFinite)) return { state:'unverified', point:null };
      if (box.x>=width || box.y>=height || box.x+box.width<=0 || box.y+box.height<=0) return {state:'outside_viewport',point:null};
      const left=Math.max(0,box.x,clip?.left??0),right=Math.min(width,box.x+box.width,clip?.right??width),
        top=Math.max(0,box.y,clip?.top??0),bottom=Math.min(height,box.y+box.height,clip?.bottom??height);
      if(clip&&(left>=right||top>=bottom))return {state:'point_not_observed',point:null,covering:[]};
      const covering=[],seenCovering=new Set();
      const fractions=centerOnly?[0.5]:[0.5,0.25,0.75];
      for (const y of fractions) for (const x of fractions) {
        charge();
        const point=centerOnly?{x:box.x+box.width/2,y:box.y+box.height/2}:{x:left+(right-left)*x,y:top+(bottom-top)*y};
        if(centerOnly&&(point.x<0||point.x>=width||point.y<0||point.y>=height))break;
        const hit=document.elementFromPoint(point.x,point.y);
        if (hit && (hit===element || element.contains(hit)) && (!accept || accept(hit))) return {state:'point_observed',point};
        if(hit && !seenCovering.has(hit) && covering.length<3) {
          seenCovering.add(hit);
          // No text or values: identify the covering layer without reading its
          // potentially unrelated content or granting a new action reference.
          covering.push(sensitive(hit)?{redacted:true}:{tag:hit.tagName.toLowerCase(),tid:getTid(hit),
            anchor_tid:identityOf(hit)?.anchor_tid??null,role:hit.getAttribute('role')});
        }
      }
      return {state:'point_not_observed',point:null,covering};
    };
    // E2E sCalculator.ExpressionInput/ExpressionText and check.Mode. Visible
    // PRE nodes are a rendering, not an authoritative editor document (the E2E
    // helper itself warns about empty/multiline checks). Never grant generic
    // gestures or claim a complete formula from this representation.
    const calculatorEditorOf = element => {
      // Python keeps one whole-script CodeMirror document; the same exact
      // document read and replace_expression gesture apply (mode python).
      const python=getTid(element)===workflow?.prefix+';WizrdMCF;PythonCodeWizard;cmpCodeCM';
      const base=workflow?.prefix+';WizrdMCF;CalcDataWizard;';
      if(!python&&getTid(element)!==base+'cmpExpression')return null;
      const peers=python?tids.get(getTid(element))??[]:tids.get(base+'cmpExpression')??[];
      const buttons=python?[]:(tids.get(base+'btnCalcMode')??[]).filter(visible);
      const icons=buttons.length===1 ? dom.filter(item=>{charge();return buttons[0].contains(item) &&
        item.matches('span') && visible(item) && !sensitive(item);}) : [];
      const modes=['Expression','JavaScript'].filter(mode=>icons.some(item=>item.classList.contains('bg-TBGCalcMode-cm'+mode)));
      const lines=[];let remaining=2048,truncated=false,redacted=false;
      for(const item of dom) {
        charge();if(!element.contains(item) || !item.matches('pre') || !visible(item))continue;
        if(lines.length>=32){truncated=true;break;}
        let text='';const walker=document.createTreeWalker(item,4);let node;
        while((node=walker.nextNode())) {
          charge();const parent=node.parentElement;
          if(!parent || !visible(parent))continue;
          if(sensitive(parent)){redacted=true;continue;}
          const part=node.textContent??'';
          text+=part.slice(0,remaining);remaining-=Math.min(remaining,part.length);
          if(remaining===0){
            // Budget exhaustion is conservatively incomplete, even at an exact boundary.
            truncated=true;break;
          }
        }
        lines.push(text);if(truncated)break;
      }
      const selected=python?[]:all.filter(item=>{charge();return (getTid(item)??'').startsWith(base+'colExpressionName_') &&
        visible(item) && !sensitive(item) && item.closest('table')?.classList.contains('x-grid-item-selected');});
      const selectedExpression=python?{ref:refOf(element),tid:getTid(element),label:'Python'}:selected.length===1?{ref:refOf(selected[0]),tid:getTid(selected[0]),label:textOf(selected[0])}:null;
      let documentRead={status:'unavailable',full_text_verified:false};
      const wrappers=dom.filter(item=>{charge();return element.contains(item) && item.matches('.CodeMirror') && visible(item);});
      // CodeMirror 5 public read APIs, scoped to the exact editor wrapper. No
      // setValue/replaceRange or execution of the supplied expression here.
      if(wrappers.length===1 && !redacted && !dom.some(item=>{charge();return element.contains(item) && sensitive(item);}))try {
        const wrapper=wrappers[0],cm=wrapper.CodeMirror,doc=cm?.getDoc?.(),input=cm?.getInputField?.();
        if(cm?.getWrapperElement?.()===wrapper && input?.isConnected && wrapper.contains(input) && !sensitive(input)
          && doc && ['firstLine','lastLine','lineCount','getLine'].every(key=>typeof doc[key]==='function')) {
          const count=doc.lineCount(),first=doc.firstLine(),last=doc.lastLine();
          if(!Number.isInteger(count) || count<1 || count>128 || first!==0 || last!==count-1)documentRead={status:'unsupported_size_or_subdocument',full_text_verified:false};
          else {
            const parts=[];let length=0,valid=true;
            for(let i=0;i<count;i++) {
              charge();const line=doc.getLine(i);
              if(typeof line!=='string' || /[\r\n\0]/.test(line) || (length+=line.length+(i?1:0))>2048){valid=false;break;}
              parts.push(line);
            }
            documentRead=valid?{status:'observed',full_text_verified:true,text:parts.join('\n'),
              wrapper_ref:refOf(wrapper),input_ref:refOf(input),document_ref:refOf(doc),
              writable:typeof cm.getOption==='function' && cm.getOption('readOnly')===false && !input.readOnly && !input.disabled}:
              {status:'unsupported_text_or_size',full_text_verified:false};
          }
        }
      } catch(error) {if(error?.code==='UI_SCAN_LIMIT')throw error;documentRead={status:'read_failed',full_text_verified:false};}
      return {kind:'calculator',status:peers.filter(visible).length===1?'observed':'ambiguous',
        mode:python?'python':modes.length===1?modes[0]==='Expression'?'expression':'javascript':null,
        mode_status:python?'observed':buttons.length>1 || modes.length>1?'ambiguous':modes.length===1?'observed':'unobserved',
        selected_expression:selectedExpression,document:documentRead,
        rendered_lines:documentRead.full_text_verified || redacted?[]:lines,rendering_truncated:truncated,redacted,
        full_text_verified:documentRead.full_text_verified,syntax_validity:'unverified'};
    };
    const graphExecutionOf=element=>{
      if(!preparedNodeId||wizard.status!=='absent'||getTid(element)!==workflow?.prefix+';ModelForm;btnToggleActivateCurrent')return null;
      const app=globalThis.bg?.app,model=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController;
      const d=model?.FDiagram,nodes=d?.FNodes?.FCollection;
      if(!app?.ModelForm||!(model instanceof app.ModelForm)||!Array.isArray(nodes)||nodes.length>200)return null;
      const matches=nodes.filter(n=>n.FGuid===preparedNodeId),selection=d.FmxGraph?.getSelectionCells?.();
      const native=globalThis.Ext?.getCmp?.(element.id);
      if(matches.length!==1||matches[0].FLocked===true||!Array.isArray(selection)||selection.length!==1||selection[0]!==matches[0].FCell
        ||native?.el?.dom!==element||native.disabled===true)return null;
      const execute=native.tooltip==='Выполнить узел'&&['Выполнить узел','Выполнить узел (F9)'].includes(element.getAttribute('data-qtip'))
        &&element.querySelectorAll('.bg-icon-run_current').length===1;
      // Loginom keeps the component's original tooltip after activation; the
      // rendered tooltip and icon carry the current toggle mode.
      const deactivate=native.tooltip==='Выполнить узел'&&element.getAttribute('data-qtip')==='Деактивировать узел'
        &&element.querySelectorAll('.bg-icon-stop').length===1;
      if(!execute&&!deactivate)return null;
      // A graph redrawn as a whole after a wizard closes gives its nodes their new status and leaves this caption as it
      // was. The press follows the status: under «Деактивировать узел» of an inactive node it would launch the node.
      const status=matches[0].GetStatus?.(),active=Number.isInteger(status)?status===1:deactivate;
      const dom=d.FmxGraph.view?.getState?.(matches[0].FCell)?.shape?.node;
      if(!dom||!d.FmxGraph.container.contains(dom)||getTid(dom)!==workflow.prefix+';Graph;'+getTid(dom)?.split(';Graph;')[1])return null;
      return {node_id:preparedNodeId,node_ref:refOf(dom),mode:active?'deactivate':'execute',source:'native_selected_graph_node'};
    };
    // Large graphs can fill the compact page before its workflow toolbar or
    // the prepared predecessor's ports. Reserve their exact bound controls,
    // then fill the remaining slots in the existing order. This changes only
    // inclusion under pressure; native execution/interaction checks still apply.
    const requiredControls=new Set(controls.length>240&&preparedNodeId&&wizard.status==='absent'
      ?controls.filter(element=>getTid(element)===workflow?.prefix+';ModelForm;btnToggleActivateCurrent'
        ||preparedGraphTid&&getTid(element)?.startsWith(preparedGraphTid+';')
          &&/^(?:Input|Output)_(?:Data|Var)-[0-9]+$/.test(getTid(element).slice(preparedGraphTid.length+1))).slice(0,240):[]);
    const retainedControls=new Set([...requiredControls,...controls.filter(element=>!requiredControls.has(element)).slice(0,240-requiredControls.size)]);
    const wideImport=preparedNodeWizard&&wizard.stage==='text_import_format'&&wizard.import_columns?.truncated===true;
    const elements = controls.filter(element=>retainedControls.has(element)).map(element => {
      const identity = identityOf(element), tag = element.tagName.toLowerCase(), tid = getTid(element);
      const editable = element.matches('textarea,input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]),[contenteditable="true"]') && !element.readOnly;
      // Scrollers carry navigation identity. The wide mapping grid's label
      // would otherwise walk every buffered row.
      const label = tableScrollers.has(state.ids.get(element))||importScroller(element)||element===wideTextOutputGrid?'':short(element.getAttribute('aria-label') || element.getAttribute('placeholder') || element.getAttribute('title') || textOf(element));
      const role = element.getAttribute('role'), kind = /;(?:Input|Output)_/.test(tid ?? '') ? 'port' : editable ? 'field' : /;Graph;/.test(tid ?? '') ? 'graph' : 'control';
      const isEnabled = enabled(element), allowed = identity && isEnabled && !dangerous(element);
      const scroll = scrollOf(element);
      const horizontalScroll=horizontalScrollOf(element);
      // A date string-format cell also holds the flag checkbox image: never
      // choose a point on that image, it would toggle the flag instead of editing.
      const importCell=preparedNodeWizard&&importColumnCellRefs.has(state.ids.get(element));
      const wideOutputCell=wideTextOutputGrid&&outputColumnCells.has(state.ids.get(element))&&wideTextOutputGrid.contains(element);
      // The action guard already requires the center for the wizard's fixed
      // controls. Native hit-testing of addressed cells uses their clipped box.
      const centerOnly=(wideImport&&!importCell||wideTextOutputGrid&&!wideOutputCell)&&wizardForms[0].contains(element);
      const interaction = interactionOf(element, dateTimeCells.get(state.ids.get(element))?.role==='format_cell' ? hit=>!hit.closest('img.x-grid-checkcolumn') : undefined,
        importCell||wideOutputCell?scrollHitBounds(element.parentElement):undefined,centerOnly);
      // A graph part under a panel beside the diagram, unlike one under a tooltip, is reached by moving the view.
      if(interaction.state==='point_not_observed'&&ownedGraph(element)){
        const area=boxOf(graphContainer),box=boxOf(element),x=box.x+box.width/2-area.x,y=box.y+box.height/2-area.y;
        if(x<0||y<0||x>=area.width||y>=area.height)interaction.beyond_diagram=true;
      }
      const checkState=checkStateOf(element);
      const calculatorEditor=calculatorEditorOf(element);
      const combo=comboPart(element);
      const filterCell=filterCells.get(state.ids.get(element)),outputColumn=outputColumnCells.get(state.ids.get(element)),reformColumnField=reformColumnCells.get(state.ids.get(element)),importDefinitionCell=importDefinitionCells.get(state.ids.get(element));
      const smoothingCell=smoothingCells.get(state.ids.get(element));
      // A binning wizard keeps the settings panel of the field it showed before: the same tids exist twice, so an input is
      // no longer anchored to its own control. Name that control: only the panel in sight has visible inputs.
      const binningOwner=wizard.stage==='binning'&&tid===null&&element.tagName.toLowerCase()==='input'?getTid(element.parentElement?.closest('[data-tid]')):null;
      const binningInput=binningOwner?.startsWith('MethodSettingFrame;')?binningOwner:null;
      const elimOutlierCell=elimOutlierCells.get(state.ids.get(element));
      const dateTimeCell=dateTimeCells.get(state.ids.get(element));
      const crossTableField=crossTableCells.get(state.ids.get(element));
      const groupingField=groupingCells.get(state.ids.get(element));
      const datatovarField=datatovarCells.get(state.ids.get(element));
      const enrichField=enrichCells.get(state.ids.get(element));
      const unionField=unionCells.get(state.ids.get(element));
      const replacementField=replacementCells.get(state.ids.get(element));
      const missingValuesField=missingValuesCells.get(state.ids.get(element));
      const collapseField=collapseCells.get(state.ids.get(element));
      const ungroupField=ungroupCells.get(state.ids.get(element));
      const sortingField=sortingCells.get(state.ids.get(element)),joinField=joinCells.get(state.ids.get(element));
      const viewToggle=new RegExp('^'+workflow?.prefix+';ViewsForm;BrowseView(?:-[0-9]+)?;btnDataGrid(?:ShowNulls|DataTypeIcon)$').test(tid??'')
        ? {kind:tid.endsWith(';btnDataGridShowNulls')?'nulls':'data_types',pressed:element.classList.contains('x-btn-pressed')}:null;
      const viewerVendor=tid===workflow?.prefix+';ViewsForm;colVendors_Визуализаторы>Табличное_представление>Таблица;TreeText'
        ? {kind:'table',selected:element.closest('table.x-grid-item')?.classList.contains('x-grid-item-selected')===true}:null;
      const viewerControl=viewerControls.get(state.ids.get(element)),tableScroller=tableScrollers.get(state.ids.get(element));
      const processGrid=processGridControls.get(state.ids.get(element)),processExpander=processExpanders.get(state.ids.get(element));
      const processRow=processCells.get(state.ids.get(element)),processMenu=processMenuControls.get(state.ids.get(element));
      const wizardStep=wizard.status==='observed' && wizard.stage && ['btnNext','btnPrev'].some(name=>tid===wizard.root_tid+';'+name)
        && wizard.controls[tid.split(';').at(-1)]?.status==='observed'
        ? {direction:tid.endsWith(';btnNext')?'next':'previous',root_ref:wizard.root_ref,stage:wizard.stage}:null;
      const graphExecution=graphExecutionOf(element);
      const openNodeViews=wizard.status==='absent' && graphNodeOf(element)?.part==='visualizers';
      const openWizard=wizard.status==='absent' && navigationContext.status==='observed' && graphNodeOf(element)?.part==='settings'
        &&(!preparedWorkflowPath?.length||preparedWorkflowPath.length===navigationContext.path.length
          &&preparedWorkflowPath.every((c,i)=>c.tid===navigationContext.path[i].tid&&c.label===navigationContext.path[i].label))
        ? {node:graphNodeOf(element),workflow_path:navigationContext.path}:null;
      const inputPortFinishReady=wizard.stage==='input_mapping'&&wizard.input_port_context?.status==='observed'
        &&wizard.input_port_context.node?.ref&&wizard.input_port_context.port_ref && (preparedInputPort?.direction==='input'&&wizard.output_columns?.auto_sync?.status==='observed'
        &&(wizard.output_columns.page?.status==='complete_definition_page'&&wizard.output_columns.page.returned===wizard.output_columns.fields?.length
          ||wizard.output_columns.definition_coverage?.status==='complete_configured_rows'&&wizard.output_columns.definition_coverage.count===wizard.output_columns.fields?.length)
        || wizard.input_port_context?.status==='observed'
        && wizard.input_port_context.direction==='input' && wizard.input_mapping?.status==='rendered_mapping_links'
        && wizard.input_mapping.root_ref===wizard.root_ref && wizard.input_mapping.rendered_coverage?.status==='complete_visible_rows'
        && wizard.input_mapping.source_rows?.length===wizard.input_mapping.rendered_coverage.source_count
        && wizard.input_mapping.target_rows?.length===wizard.input_mapping.rendered_coverage.target_count
        && wizard.input_mapping.links?.length===wizard.input_mapping.rendered_coverage.link_count);
      const outputPortFinishReady=wizard.stage==='output_mapping' && wizard.port_context?.status==='observed'
        && wizard.port_context.kind==='output_data' && wizard.output_columns?.status==='rendered_rows'
        && (wizard.output_columns.definition_coverage?.status==='complete_configured_rows'
          && wizard.output_columns.fields?.length===wizard.output_columns.definition_coverage.count
          ||preparedOutputPort?.direction==='output'&&wizard.output_columns.page?.status==='complete_definition_page'
            &&wizard.output_columns.page.returned===wizard.output_columns.fields?.length)
        && wizard.output_columns.auto_sync?.status==='observed';
      const inputCloseOwner=preparedInputPort?.direction==='input'&&Number.isInteger(preparedInputPort.port)&&preparedInputPort.port>=0&&preparedInputPort.port<100
        &&wizard.stage==='input_mapping'&&wizard.input_port_context?.status==='observed'
        ? wizard.input_port_context:null;
      const outputCloseOwner=preparedOutputPort?.direction==='output'&&Number.isInteger(preparedOutputPort.port)&&preparedOutputPort.port>=0&&preparedOutputPort.port<100
        &&wizard.stage==='output_mapping'&&wizard.port_context?.status==='observed'&&wizard.port_context.kind==='output_data'
        &&wizard.port_context.node?.ref&&wizard.port_context.port?.ref ? wizard.port_context:null;
      const closeConfirmation=/^msgbox(?:-1)?;tlb;yes$/.test(tid) && wizard.status==='observed' && (wizard.owner_context?.status==='observed'||inputCloseOwner||outputCloseOwner)
        && dialogs.length===1 && dialogs[0].ref===dialogRef(element) && dialogs[0].title==='Подтвердить'
        && dialogs[0].text==='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'
        ? {root_ref:wizard.root_ref,root_tid:wizard.root_tid,stage:wizard.stage,
          owner:inputCloseOwner??outputCloseOwner??wizard.owner_context,...(inputCloseOwner?{input_port:preparedInputPort}:outputCloseOwner?{output_port:preparedOutputPort}:{}),dialog_ref:dialogs[0].ref}:null;
      const deactivationConfirmation=/^msgbox(?:-\d+)?;tlb;yes$/.test(tid??'') && wizard.status==='absent' && pendingWizardOwner.status==='observed'
        && dialogs.length===1 && dialogs[0].ref===dialogRef(element)
        && dialogs[0].title==='Loginom '+(globalThis.bg?.app?.Version??'')
        && dialogs[0].text==='Loginom '+(globalThis.bg?.app?.Version??'')+' Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет'
        ? {dialog_ref:dialogs[0].ref,pending_owner:pendingWizardOwner}:null;
      const finishWizard=[wizard.root_tid+';btnDone',wizard.root_tid+';btnExecute'].includes(tid) && wizard.stage==='done' && wizard.completion?.ready && wizard.owner_context?.status==='observed'
        ? {...(tid.endsWith(';btnExecute')?{mode:'execute'}:{}),root_ref:wizard.root_ref,owner:wizard.owner_context,completion:wizard.completion}
        : tid===wizard.root_tid+';btnDone' && wizard.controls.btnDone?.status==='observed' && inputPortFinishReady
          ? {mode:'input_port',root_ref:wizard.root_ref,node_ref:wizard.input_port_context.node.ref,port_ref:wizard.input_port_context.port_ref}
          : tid===wizard.root_tid+';btnDone' && wizard.controls.btnDone?.status==='observed' && outputPortFinishReady
            ? {mode:'output_port',root_ref:wizard.root_ref,node_ref:wizard.port_context.node.ref,port_ref:wizard.port_context.port.ref}:null;
      const reformColumn=wizard.stage==='field_parameters',column=reformColumn?wizard.reform_parameters:wizard.column_parameters;
      const columnReady=column?.status==='observed' && column.selected_column?.data_kind && column.selected_column?.usage
        && (!reformColumn || column.selected_column.caching && typeof column.selected_column.excluded==='boolean')
        && Object.values(column.fields??{}).length===(reformColumn?7:5) && Object.values(column.fields).every(f=>f.status==='observed' && !f.truncated);
      const columnForm=reformColumn?'EditReformColumnDefForm':'EditColumnDefForm';
      const columnBase=reformColumn?column?.root_tid:(column?.root_tid??wizard.root_tid+';'+columnForm);
      const columnClose=columnReady && [columnBase+';btnApply',columnBase+';btnCancel'].includes(tid)
        ? {scope:reformColumn?'reform':'output',mode:tid.endsWith(';btnApply')?'apply':'cancel',root_ref:column.root_ref,wizard_root_ref:wizard.root_ref,original_row:column.selected_column}:null;
      const params=wizard.expression_parameters;
      const expressionParametersReady=params?.status==='observed' && wizard.expression_selection?.status==='observed' && params.selected_expression
        && Object.values(params.fields??{}).length===3 && Object.values(params.fields).every(f=>f.status==='observed' && !f.truncated);
      const expressionApply=tid===wizard.root_tid+';ExprDataEditForm;btnApply' && expressionParametersReady
        ? {root_ref:params.root_ref,wizard_root_ref:wizard.root_ref,selected_expression:params.selected_expression}:null;
      const expressionCancel=tid===wizard.root_tid+';ExprDataEditForm;btnCancel' && expressionParametersReady
        ? {root_ref:params.root_ref,wizard_root_ref:wizard.root_ref,selected_expression:params.selected_expression,original_row:wizard.expression_selection}:null;
      // Python code runs on the shared server: written only under a prepared
      // node context of this workflow tab (the node type is not checked here);
      // the Python handler admits the code by python-module-v1 before writing.
      const expressionWritable=identity && isEnabled && calculatorEditor?.status==='observed' && ['expression','javascript','python'].includes(calculatorEditor.mode)
        && (calculatorEditor.mode!=='python' || !!definitionPrefix && definitionPrefix===workflow?.prefix)
        && calculatorEditor.selected_expression && calculatorEditor.document.full_text_verified && calculatorEditor.document.writable;
      const fullValue = editable && !sensitive(element) ? String(element.value ?? (element.isContentEditable ? element.textContent : '') ?? '') : undefined;
      const value = fullValue?.slice(0, 2048), valueTruncated = fullValue !== undefined && fullValue.length > 2048;
      const fieldValue = value === undefined ? {} : {value, value_truncated:valueTruncated, value_length_utf16:fullValue.length};
      // E2E filestorage: click selects a row; doubleClick opens the folder.
      // Read the type from the same row, never infer it from a filename.
      const storageRow=/^MF;TF(?:-\d+)?;FileStorageForm;colName_.+$/.test(tid ?? '') ? element.closest('.x-grid-item') : null;
      // A name-cell read does not include its sibling type in `tids`.
      // Read only that row's metadata; do not issue sibling action refs.
      const storageTypes=storageRow ? [...storageRow.querySelectorAll('[data-tid]')].filter(other=>{charge();return getTid(other)===tid.replace(';colName_',';colFileType_')
        && other.closest('.x-grid-item')===storageRow && visible(other) && !sensitive(other);}) : [];
      const storageEntry=storageRow ? {row_ref:refOf(storageRow),selected:storageRow.classList.contains('x-grid-item-selected'),
        kind:storageTypes.length===1 && textOf(storageTypes[0],true)==='Папка' ? 'folder':'unknown'} : null;
      if(storageEntry) {
        // Native FileStore size of the open folder (files and folders): a
        // listing compares it with the distinct rows it actually observed.
        const gridTid=tid.split(';colName_')[0]+';pnlFileStorage';
        const grid=storageRow.closest('[data-tid='+JSON.stringify(gridTid)+']'),inventory=grid&&storageInventory(grid,gridTid);
        if(inventory&&inventory.store.isLoading?.()===false&&inventory.store.getCount()===inventory.count)storageEntry.directory_entries=inventory.count;
      }
      if(storageEntry&&storageEntry.kind!=='folder') {
        // Loginom 7.4.2 renders 1702 bytes as "1,702". Display text is not
        // byte identity: use the cached file record bound to this exact row.
        const gridTid=tid.split(';colName_')[0]+';pnlFileStorage';
        const grid=storageRow.closest('[data-tid='+JSON.stringify(gridTid)+']');
        const inventory=grid&&storageInventory(grid,gridTid),view=inventory?.view;
        if(inventory&&inventory.store.isLoading?.()===false&&inventory.store.getCount()===inventory.count&&view.el.dom.contains(storageRow)) {
          const record=view.getRecord?.(storageRow),data=record?.data;
          if(record?.isModel===true&&inventory.store.getCount()===inventory.count&&inventory.records.has(record)
            &&view.getNode?.(record)===storageRow&&data?.Type===0
            &&data.FileName===textOf(element,true)&&typeof data.FilePath==='string'
            &&data.id===data.FilePath&&data.FilePath.startsWith('/')
            &&data.FilePath.endsWith('/'+data.FileName)
            &&Number.isSafeInteger(data.Size)&&data.Size>=0) {
            storageEntry.kind='file';
            storageEntry.bytes=data.Size;
            storageEntry.bytes_source='native_file_store';
            storageEntry.path=data.FilePath;
            const time=data.Time instanceof Date?(Number.isFinite(data.Time.getTime())?data.Time.toISOString():null):data.Time;
            if(typeof time==='string'&&time.length>0&&time.length<=128)storageEntry.mtime=time;
          }
        }
      }
      return { ref: refOf(element), tid, identity, kind, role, label:label || (combo?.kind==='picker' && combo.field.scope==='import_column'
        ? 'Открыть список: '+(combo.field.name==='type'?'Тип данных':'Вид данных'):''), scope: scopeOf(element), ...fieldValue,
        ...(viewToggle?{view_toggle:viewToggle}:{}),...(viewerVendor?{viewer_vendor:viewerVendor}:{}),...(viewerControl?{viewer_card:viewerControl}:{}),...(tableScroller?{table_scroller:tableScroller}:{}),...(processGrid?{process_grid:processGrid}:{}),...(processExpander?{process_expander:processExpander}:{}),...(processRow?{process_row:processRow}:{}),...(processMenu?{process_menu:processMenu}:{}),
        ...(outputColumn?{output_column:outputColumn}:{}),...(reformColumnField?{reform_column:reformColumnField}:{}),...(importDefinitionCell?{import_definition_cell:importDefinitionCell}:{}),
        ...(collapseField?{collapse_field:collapseField}:{}),...(missingValuesField?{missing_values_field:missingValuesField}:{}),...(dateTimeCell?{date_time_cell:dateTimeCell}:{}),...(smoothingCell?{smoothing_cell:smoothingCell}:{}),...(binningInput?{binning_input:binningInput}:{}),...(elimOutlierCell?{elim_outlier_cell:elimOutlierCell}:{}),...(replacementField?{replacement_field:replacementField}:{}), ...(crossTableField?{crosstable_field:crossTableField}:{}), ...(groupingField ? {grouping_field:groupingField} : {}), ...(datatovarField?{datatovar_field:datatovarField}:{}), ...(sortingField?{sorting_field:sortingField}:{}),
        ...(storageEntry ? {storage_entry:storageEntry} : {}),
        ...(graphNodeOf(element) ? {graph_node:graphNodeOf(element)} : {}),
        ...(scroll ? { scroll } : {}),
        ...(checkState ? {check_state:checkState} : {}),
        ...(calculatorEditor ? {calculator_editor:calculatorEditor} : {}),
        ...(combo ? {wizard_combo:combo} : {}),
        ...(wizardStep ? {wizard_step:wizardStep} : {}),
        ...(openWizard ? {wizard_open:openWizard} : {}),
        ...(finishWizard ? {wizard_finish:finishWizard} : {}),
        ...(graphExecution?{graph_execution:graphExecution}:{}),
        ...(closeConfirmation?{wizard_close_confirmation:closeConfirmation}:{}),
        ...(deactivationConfirmation?{wizard_deactivation_confirmation:deactivationConfirmation}:{}),
        ...(columnClose ? {column_close:columnClose} : {}),
        ...(expressionApply ? {expression_apply:expressionApply} : {}),
        ...(expressionCancel ? {expression_cancel:expressionCancel} : {}),
        ...(wizardFields.has(element) ? {wizard_field:wizardFields.get(element)} : {}),
        ...(horizontalScroll?{horizontal_scroll:horizontalScroll}:{}),
        ...(booleanBindingCells.has(state.ids.get(element))?{boolean_binding:booleanBindingCells.get(state.ids.get(element))}:{}),...(filterCell?{filter_cell:filterCell}:{}),...(importBindingCells.has(state.ids.get(element))?{import_binding:importBindingCells.get(state.ids.get(element))}:{}),
        signature: { ...(booleanBindingCells.has(state.ids.get(element))?{boolean_binding:booleanBindingCells.get(state.ids.get(element))}:{}), ...(nativeGraphControl(element)?{native_graph:nativeGraphControl(element)}:{}), ...(crossTableField?{crosstable_field:crossTableField}:{}), ...(collapseField?{collapse_field:collapseField}:{}), ...(missingValuesField?{missing_values_field:missingValuesField}:{}), ...(dateTimeCell?{date_time_cell:dateTimeCell}:{}),...(smoothingCell?{smoothing_cell:smoothingCell}:{}),...(elimOutlierCell?{elim_outlier_cell:elimOutlierCell}:{}), ...(replacementField?{replacement_field:replacementField}:{}), ...(enrichField?{enrich_field:enrichField}:{}), ...(unionField?{union_field:unionField}:{}), ...(ungroupField?{ungroup_field:ungroupField}:{}), ...(joinField?{join_field:joinField}:{}), ...(filterCell?{filter_cell:filterCell}:{}),...(importBindingCells.has(state.ids.get(element))?{import_binding:importBindingCells.get(state.ids.get(element))}:{}),tag, tid, role, type: element.getAttribute('type'), name: element.getAttribute('name'), label, ...fieldValue, dialog_ref: dialogRef(element), scroll, check_state:checkState, ...(horizontalScroll?{horizontal_scroll:horizontalScroll}:{}),...(groupingField?{grouping_field:groupingField}:{}),...(datatovarField?{datatovar_field:datatovarField}:{}),...(sortingField?{sorting_field:sortingField}:{}),...(viewToggle?{view_toggle:viewToggle}:{}),...(viewerVendor?{viewer_vendor:viewerVendor}:{}),...(viewerControl?{viewer_card:viewerControl}:{}),...(tableScroller?{table_scroller:tableScroller}:{}),...(processGrid?{process_grid:processGrid}:{}),...(processExpander?{process_expander:processExpander}:{}),...(processRow?{process_row:processRow}:{}),...(processMenu?{process_menu:processMenu}:{}),...(outputColumn?{output_column:outputColumn}:{}),...(reformColumnField?{reform_column:reformColumnField}:{}),...(importDefinitionCell?{import_definition_cell:importDefinitionCell}:{}) },
        enabled: isEnabled, visible: true, interaction, bounding_box: boxOf(element),
        // A bounded prefix is not a sufficient value precondition. A dedicated
        // large-field driver must establish its own complete read/write contract.
        allowed_actions: ownScriptBody(element) ? (allowed&&interaction.state==='point_observed'?['click']:[]) : datatovarField ? (allowed&&interaction.state==='point_observed'?['click','double_click','press',...(scroll?['scroll']:[])]:[]) : ungroupField ? (allowed&&interaction.state==='point_observed'?['click','double_click','right_click','drag','press',...(scroll?['scroll']:[])]:[]) : smoothingCell ? (allowed && interaction.state==='point_observed' ? ['click',...(smoothingCell.part==='algorithm'?['double_click','press']:[]),...(scroll?['scroll']:[])] : []) : elimOutlierCell ? (allowed&&interaction.state==='point_observed'?['click',...(scroll?['scroll']:[])]:[]) : crossTableField ? (allowed&&interaction.state==='point_observed'?['click','double_click','press',...(scroll?['scroll']:[])]:[]) : collapseField ? (allowed&&interaction.state==='point_observed'?['click','press',...(scroll?['scroll']:[])]:[]) : missingValuesField ? (allowed&&interaction.state==='point_observed'?['click','press',...(scroll?['scroll']:[])]:[]) : dateTimeCell ? (allowed&&interaction.state==='point_observed'?['click',...(dateTimeCell.role==='format_editor'?['fill','press']:[]),...(scroll?['scroll']:[])]:[]) : replacementField ? (allowed&&interaction.state==='point_observed'?['click','double_click','press',...(scroll?['scroll']:[])]:[]) : enrichField ? (allowed&&interaction.state==='point_observed'?['click','press',...(scroll?['scroll']:[]),...(horizontalScroll?['scroll_horizontal']:[])]:[]) : unionField ? (allowed&&interaction.state==='point_observed'?['click','right_click','press',...(scroll?['scroll']:[]),...(horizontalScroll?['scroll_horizontal']:[])]:[]) : joinField ? (allowed&&interaction.state==='point_observed'?['click','right_click','drag','press',...(scroll?['scroll']:[])]:[]) : filterCell ? (allowed&&interaction.state==='point_observed'?['click','double_click','press',...(editable?['fill']:[]),...(scroll?['scroll']:[])]:[]) : tid===workflow?.prefix+';ModelForm;btnToggleActivateCurrent' ? (allowed&&graphExecution&&interaction.state==='point_observed'?[graphExecution.mode==='execute'?'execute_graph_node':'deactivate_graph_node']:[]) : element===storageRoot ? (allowed && interaction.state==='point_observed'?['click']:[]) : reformColumnField ? (allowed && interaction.state==='point_observed'?['click','double_click','press',...(scroll?['scroll']:[])]:[]) : outputColumn ? (allowed && interaction.state==='point_observed'?['click','double_click','press']:[]) : tableScroller ? (allowed && interaction.state==='point_observed'?[...(scroll?.ref===refOf(element)?['scroll']:[]),...(horizontalScroll?.ref===refOf(element)?['scroll_horizontal']:[])]:[]) : viewerControl ? (allowed && interaction.state==='point_observed' ? [viewerControl.kind==='enter'?'enter_table':'click'] : []) : processGrid || processExpander ? (allowed && interaction.state==='point_observed' ? (processGrid?['right_click','press',...(scroll?.ref===refOf(element)?['scroll']:[])]:['click']) : []) : outputScroller(element) ? (allowed && scroll && scroll.ref===refOf(element) && interaction.state==='point_observed'?['scroll']:[]) : importScroller(element) ? (allowed && horizontalScroll && interaction.state==='point_observed'?['scroll_horizontal']:[]) : processRow || processMenu ? (allowed && interaction.state==='point_observed' ? (processRow?['click','right_click','press']:processMenu.action==='mniCancel'?['cancel_process']:['click','press',...(processMenu.action==='mniShowNodeToProcess'?['show_process_node']:[])]) : []) : sortingField ? (allowed && interaction.state==='point_observed' ? ['click',...(sortingField.part==='field'?['double_click','press']:[]),...(scroll?['scroll']:[])] : []) : groupingField ? (allowed && interaction.state==='point_observed' ? ['click','double_click','press',...(scroll?['scroll']:[])] : []) : expressionWritable ? ['replace_expression'] : allowed && !valueTruncated ? ['click', 'double_click', 'right_click', 'press', 'drag', ...(editable ? ['fill',...(wizardFields.has(element)?['set_wizard_field']:[])] : []), ...(checkState ? ['set_checked'] : []), ...(wizardStep?['wizard_step']:[]), ...(closeConfirmation?['confirm_wizard_close']:[]), ...(deactivationConfirmation?['confirm_wizard_deactivation']:[]), ...(openWizard?['open_wizard','begin_wizard']:[]),...(openNodeViews?['open_node_views']:[]),...(graphExecution?[graphExecution.mode==='execute'?'execute_graph_node':'deactivate_graph_node']:[]), ...(finishWizard?[finishWizard.mode==='execute'?'execute_wizard':'finish_wizard']:[]), ...(columnClose?[columnClose.mode+'_'+columnClose.scope+'_column']:[]), ...(expressionApply?['apply_expression_parameters']:[]), ...(expressionCancel?['cancel_expression_parameters']:[]), ...(combo?.kind==='option'?['select_wizard_option']:[]), ...(scroll && interaction.state === 'point_observed' ? ['scroll'] : []), ...(horizontalScroll && interaction.state==='point_observed'?['scroll_horizontal']:[])] : [] };
    });
    scanStage='data_views';
    // VariablesNode has no visible Label cell and cannot be selected like a
    // component. Issue its native identity without adding graph action rights.
    const builtinLabels=graphElements.filter(e=>{const native=nativeGraphControl(e);return native?.node_id&&(native.icon==='bg-vendor-icon-modelvariables'||nativeBoundaryRoles.has(native.node_id));})
      .map(e=>getTid(e).slice(graphPrefix.length));
    const observedNodeLabels=[...new Set([...labels,...builtinLabels])].sort();
    const nodes = observedNodeLabels.slice(0, 200).map(label => {
      const nodeTid = graphPrefix + label, matches=graphElements.filter(e=>getTid(e)===nodeTid),node=matches.length===1?matches[0]:null;
      // A saved node's GUID comes only from the existing native/DOM binding,
      // never from its editable label or an arbitrary DOM attribute.
      const native=node&&nativeGraphControl(node);
      const inventory=native?.node_id&&nativeInventory.get(native.node_id);
      const variablePorts=native?.node_id&&nativeVariablePorts.get(native.node_id);
      if(variablePorts)for(const ports of Object.values(variablePorts))for(const kind of ['variables','control'])
        ports.filter(p=>p.kind===kind).sort((a,b)=>a.native_index-b.native_index).forEach((p,i)=>{p.port=i;});
      return { node_ref: { kind: 'node', node_label: label, workflow_ref: workflow }, bounding_box: node ? boxOf(node) : null,
        ...(native?.node_id?{node_id:native.node_id}:{}),
        ...(inventory?{
          type:nativeBoundaryRoles.get(native.node_id)==='output'?'control.supernode_output':inventoryTypes[native.icon]??native.icon}:{}),
        ...(inventory?.caption?{label_text:inventory.caption}:{}),
        ...(native?.node_id&&nativeBoundaryRoles.has(native.node_id)?{boundary_role:nativeBoundaryRoles.get(native.node_id)}:{}),
        ...(native?.icon==='bg-vendor-icon-modelvariables'?{type:'variables.user',target_modes:['existing']}:{}),
        ...(variablePorts??{}),
        ports: graphElements.filter(element => (getTid(element) ?? '').startsWith(nodeTid + ';') && /;(?:Input|Output)_[^;]+$/.test(getTid(element)))
          .slice(0, 100).map(element => ({ tid: getTid(element), bounding_box: boxOf(element), ui_ref: refOf(element) })) };
    });
    const missingNodes=[...nativeInventory].filter(([id,entry])=>!observedNodeLabels.includes(entry.key)&&!nodes.some(n=>n.node_id===id));
    for(const [id,entry] of missingNodes.slice(0,200-nodes.length))nodes.push({
      node_ref:{kind:'node',...(entry.key?{node_label:entry.key}:{}),workflow_ref:workflow},node_id:id,
      ...(entry.caption?{label_text:entry.caption}:{}),
      bounding_box:entry.bounds,type:nativeBoundaryRoles.get(id)==='output'?'control.supernode_output':inventoryTypes[entry.icon]??entry.icon,
      ports:[],
    });
    const graphTids=new Set(graphElements.map(getTid));
    const links = [...new Set([...graphElements.map(getTid).filter(tid => { const body = tid.slice(graphPrefix.length); return !!linkEnds(body,(label,port)=>graphTids.has(graphPrefix+label+';'+port)); }),
      ...nativeInventoryLinks])].sort();
    let packageIdentity = null;
    try {
      const app = globalThis.bg?.app;
      let node = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.Node?.data?.node;
      const seen = new Set();
      for (let depth = 0; node && depth < 32 && !seen.has(node); depth++, node = node.ParentNode) {
        seen.add(node);
        if (app.PackageTreeNode && node instanceof app.PackageTreeNode) {
          const raw = node.PackageFileName;
          const path = typeof raw === 'string' && raw.trim() ? raw.replaceAll('\\', '/').replace(/\/+/g, '/') : null;
          packageIdentity = { path: path && !path.startsWith('/') ? '/' + path : path, name: short(node.PackageName, 200) }; break;
        }
      }
    } catch { /* A dialog or non-workflow tab may have no cached package node. */ }
    const foregroundDialog = dialogs.reduce((top, dialog) => !top || dialog.z_index >= top.z_index ? dialog : top, null);
    const foregroundElement = foregroundDialog ? dialogElements.find(element => refOf(element) === foregroundDialog.ref) : null;
    const masks = select('.bg-mask-message,.x-mask-msg').filter(visible).map(element => {
      // Mask.js applies bg-mask-message to the whole target and renders its
      // bg-mask-text attribute. Descendant text is the underlying workspace,
      // not the mask message. Loginom also uses "Загрузка" while waiting for a
      // modal answer: message text does not establish which UI is blocked.
      // Only a mask disjoint from the actual foreground dialog is background;
      // its controls must still pass exact painted hit ownership before acting.
      const owner = dialogRef(element), ownText = element.getAttribute('bg-mask-text');
      const kind = foregroundElement && !foregroundElement.contains(element) && !element.contains(foregroundElement) ? 'modal_background' : 'busy';
      const importPreview=wizard.status==='observed'
        &&(wizard.stage==='text_import_file'&&getTid(element)===wizard.root_tid+';ImportTextFilePreviewWizard;pnlPreview'
          ||preparedNodeId&&wizard.stage==='lgd_import'&&getTid(element)===wizard.root_tid+';ImportNativePreviewWizard;frmPreview')
        &&wizardForms.length===1&&wizardForms[0].contains(element)
        &&(tids.get(getTid(element))??[]).filter(visible).length===1;
      // Excel's locked spreadsheet grid renders its Ext.LoadMask in a portal.
      // The message has no data-tid: bind its exact native mask/target objects
      // to the unique preview inside this wizard before permitting only a wait.
      const excelPreview=(()=>{
        if(!preparedNodeId||wizard.status!=='observed'||wizard.stage!=='excel_import_file'
          ||wizardForms.length!==1||getTid(element)||!element.classList.contains('x-mask-msg')||owner)return false;
        try{
          const previews=(tids.get(wizard.root_tid+';ImportExcelFilePreviewWizard;frmSpreadSheetsPreview')??[]).filter(visible);
          const root=element.closest('.x-mask'),mask=root&&globalThis.Ext?.getCmp?.(root.id),target=mask?.target?.el?.dom;
          const grid=target?.closest('.bg-excel-spreadsheet');
          return previews.length===1&&wizardForms[0].contains(previews[0])&&!!grid
            &&target.isConnected&&visible(target)&&previews[0].contains(grid)&&grid.contains(target)
            &&mask.$className==='Ext.LoadMask'&&mask.isLoadMask===true&&mask.el?.dom===root
            &&mask.msgWrapEl?.dom===element&&mask.ownerCt===mask.target
            &&globalThis.Ext.getCmp(target.id)===mask.target;
        }catch{return false;}
      })();
      // Ext's input-mapping loading message has no data-tid and can flicker
      // while the wizard's own mask remains. Bind only a contained message
      // under that exact busy wizard; this permits waiting, never a gesture.
      const inputMapping=preparedNodeId&&wizard.status==='observed'&&wizard.stage==='input_mapping'
        &&wizardForms.length===1&&wizardForms[0].classList.contains('bg-mask-message')
        &&wizardForms[0].contains(element)&&element!==wizardForms[0]&&!getTid(element)
        &&element.classList.contains('x-mask-msg')&&!owner
        &&(tids.get(wizard.root_tid+';TuneDataSourceInputPortWizard;grdTargetColumns')??[])
          .filter(grid=>visible(grid)&&wizardForms[0].contains(grid)).length===1;
      const containedLoading=preparedNodeId&&wizard.status==='observed'&&wizard.stage_status==='observed'
        &&wizardForms.length===1&&wizardForms[0].classList.contains('bg-mask-message')
        &&wizardForms[0].contains(element)&&element!==wizardForms[0]&&!getTid(element)
        &&element.classList.contains('x-mask-msg')&&!owner;
      const graphs=tids.get(workflow?.prefix+';ModelForm;cmpDiagram')??[];
      const graphLoading=preparedNodeId&&getTid(element)===workflow?.prefix+';ModelForm'
        &&(tids.get(getTid(element))??[]).filter(visible).length===1
        &&graphs.filter(g=>visible(g)&&element.contains(g)).length===1;
      return { ref: refOf(element), kind, target_tid:getTid(element), dialog_ref: owner, text: ownText === null ? textOf(element) : short(ownText), bounding_box: boxOf(element),
        ...(importPreview||excelPreview?{import_preview_owner_ref:wizard.root_ref}:{}),
        ...(inputMapping?{input_mapping_owner_ref:wizard.root_ref}:{}),
        ...(containedLoading?{wizard_loading_owner_ref:wizard.root_ref}:{}),
        ...(graphLoading?{graph_loading_owner_ref:refOf(graphs.find(g=>visible(g)&&element.contains(g)))}:{}) };
    });
    const messageElements = select('[role="alert"],[role="status"],.bg-message,.x-message-box,.x-form-invalid-under').filter(visible);
    const messages = messageElements.map(element => ({ ref: refOf(element), text: textOf(element), bounding_box: boxOf(element) }));
    const wizardMessageDialog = classifyWizardDialog && dialogElements.length===1
      && messageElements.some(element=>element===dialogElements[0] || dialogElements[0].contains(element));
    // A graph observation never delivers table cells. After a chain executes, its data
    // views can hold thousands of cells whose ancestor walk alone exhausted the work budget.
    const definitionOnly=!!definitionPrefix && wizard.status==='observed' || omitTableCells===true;
    if(definitionOnly)omittedRegions.add('generic_table_cells');
    const allCells = definitionOnly?[]:select('td,th,[role="gridcell"],[role="columnheader"],.x-column-header[data-tid],.x-grid-cell-inner');
    // Identify nested cell wrappers by walking ancestors once per candidate.
    // Pairwise contains() exhausted the fixed work budget for a normal process
    // history after eleven executions, even inside the selected Console root.
    const cellSet=new Set(allCells),nonLeafCells=new Set();
    for(const cell of allCells)for(let parent=cell.parentElement;parent;parent=parent.parentElement){
      charge();if(cellSet.has(parent))nonLeafCells.add(parent);
    }
    const cells = allCells.filter(visible).filter(element=>!selectedRoot || selectedRoot===element || selectedRoot.contains(element))
      .filter(element => !nonLeafCells.has(element));
    // E2E previewTable.ts and sBrowseView.ts: header key + zero-based row
    // identify rendered data cells. CSS type/null markers are observations,
    // not execution freshness, full result coverage or parsed value claims.
    const dataIdentity=element=>{
      const owner=element.closest('td,[role="gridcell"],.x-column-header,[role="columnheader"]')??element;
      const tid=getTid(owner),match=/^(MF;TF(?:-\d+)?;(?:ModelForm;(?:PreviewWindow;)?PreviewForm;DataSetForm|ViewsForm;BrowseView(?:-[1-9][0-9]*)?));normalHeaderCt;([^;]+)$/.exec(tid??'');
      if(!match || match[2].length>256 || !tid.startsWith(workflow?.prefix+';'))return null;
      const isHeader=owner.matches('.x-column-header,[role="columnheader"]');
      const cell=isHeader?null:/^(.+)_(0|[1-9][0-9]*)$/.exec(match[2]);
      if(!isHeader && (!cell || !Number.isSafeInteger(Number(cell[2]))))return null;
      return {owner,view_key:match[1],column_key:isHeader?match[2]:cell[1],row_index:cell?Number(cell[2]):null,isHeader};
    };
    const typeNames={dtInteger:'integer',dtFloat:'real',dtString:'string',dtBoolean:'boolean',dtDateTime:'datetime',dtVariant:'variant'};
    const literalCellText=element=>{
      const walker=document.createTreeWalker(element,4);let node,text='',complete=true;
      while((node=walker.nextNode())) {
        charge();const parent=node.parentElement;
        if(!parent || !visible(parent) || sensitive(parent) || parent.closest('script,style,noscript,textarea'))continue;
        const part=node.textContent??'';
        if(text.length+part.length>2048){text+=part.slice(0,2048-text.length);complete=false;break;}
        text+=part;
      }
      return {text,complete};
    };
    // Header identity is invariant during this synchronous observation. Files
    // rows must not rescan every cell for each of the 120 reported values.
    const headerCells=allCells.filter(item=>{charge();return item.matches('th,[role="columnheader"]');});
    const tableCells = cells.slice(0, 120).map(element => {
      const column = element.getAttribute('aria-colindex');
      const table = element.closest('table,[role="grid"]');
      const headers = table ? headerCells.filter(item => { charge(); return table.contains(item); }) : [];
      const index = element.cellIndex ?? (column ? Number(column) - 1 : -1);
      const header = index >= 0 ? textOf(headers[index] ?? element) : '';
      const data=dataIdentity(element);
      let detail={},redacted=sensitivePattern.test(header);
      if(data) {
        const {owner,view_key,column_key,row_index,isHeader}=data;
        const sourceHeaders=(tids.get(view_key+';normalHeaderCt;'+column_key)??[])
          .filter(item=>item.matches('.x-column-header,[role="columnheader"]') && visible(item));
        const sourceHeader=sourceHeaders.length===1?sourceHeaders[0]:null;
        redacted ||= sensitive(owner) || sensitivePattern.test(column_key) || !!sourceHeader && sensitivePattern.test(textOf(sourceHeader));
        if(isHeader) {
          const types=Object.entries(typeNames).filter(([css])=>owner.classList.contains('bg-TBGDataType-'+css+'-before')).map(([,type])=>type);
          detail.data_column={view_key,column_key,declared_type:types.length===1?types[0]:null,
            type_status:types.length===1?'observed':types.length?'ambiguous':'unobserved'};
        } else {
          redacted ||= !sourceHeader;
          const literal=!redacted?literalCellText(element):{text:null,complete:false};
          detail.data_cell={view_key,column_key,row_index,header_observed:!!sourceHeader,
            display_text:literal.text,text_complete:literal.complete,redacted,
            null_marker_present:owner.classList.contains('bg-cell-null-value') || element.classList.contains('bg-cell-null-value')};
        }
      }
      return { text: redacted ? '[REDACTED]' : textOf(element), row: element.parentElement?.getAttribute('aria-rowindex') ?? null, column,...detail };
    });
    const workarea = graphPrefix ? all.find(element => getTid(element) === workflow.prefix + ';ModelForm;pnlWorkarea') : null;
    // E2E navigation.GetCurrentTabPath reads the visible breadcrumb labels.
    // This is destination evidence only: virtualized rows cannot prove absence
    // of a conflicting filename, nor do labels establish server byte identity.
    let fileStorage = {status:'unobserved',directory:null,listing_complete:false,reason:'storage_container_not_observed'};
    const storagePrefix = workflow?.prefix + ';FileStorageForm;';
    if (workflow && all.some(element => (getTid(element) ?? '').startsWith(storagePrefix + 'pnlFileStorage;tbl') && visible(element))) {
      const bars = all.filter(element => (getTid(element) ?? '').startsWith(workflow.prefix + ';')
        && (getTid(element) ?? '').endsWith('NavigationBar;NavigationPanel') && visible(element) && !sensitive(element));
      fileStorage.reason='navigation_not_unique';
      if (bars.length === 1) {
        const bar=bars[0], buttonParts=all.filter(element => bar.contains(element)
          && (getTid(element) ?? '').includes('cnrNaviMode;b.s'));
        const buttons=buttonParts.filter(element=>!buttonParts.some(other=>{charge();return other!==element && other.contains(element);}));
        const labels=select('.x-btn-inner-default-toolbar-small').filter(element => bar.contains(element)
          && buttons.some(button => {charge();return button.contains(element);}));
        fileStorage.reason='navigation_segments_incomplete';
        fileStorage.segment_counts={buttons:buttons.length,labels:labels.length};
        const segments=[];let valid=labels.length>0 && labels.length<=32 && labels.length===buttons.length
          && buttons.every(button => labels.filter(label => {charge();return button.contains(label);}).length===1);
        // A narrow window moves trailing crumbs into the toolbar overflow, which
        // hides their buttons with display:none, as for node breadcrumbs. Only
        // that native hiding of a trailing run keeps the caption as a segment.
        const shown=e=>{const s=getComputedStyle(e);return s.display!=='none'&&s.visibility==='visible'&&s.opacity!=='0'&&!e.hasAttribute('hidden');};
        const overflowCrumb=label=>{
          const button=buttons.find(b=>b.contains(label)),s=getComputedStyle(button);
          if(s.display!=='none'||s.visibility!=='visible'||s.opacity==='0'||button.hasAttribute('hidden'))return false;
          for(let e=label;e!==button;e=e.parentElement){charge();if(!shown(e))return false;}
          for(let e=button.parentElement;e!==bar;e=e.parentElement){charge();if(!shown(e))return false;}
          return true;
        };
        let overflowSegments=0;
        for (const label of labels.slice(0,32)) {
          if (sensitive(label)) {fileStorage.reason='navigation_segment_sensitive';valid=false;break;}
          const reader=document.createTreeWalker(label,4);let node,value='';
          while ((node=reader.nextNode())) {
            charge();if(sensitive(node.parentElement)) {valid=false;break;}
            value+=String(node.textContent ?? '').slice(0,201);if(value.length>200) break;
          }
          // GetCurrentPath skips empty breadcrumb labels (navigation controls
          // without a directory name). An empty path itself is never accepted.
          if (!value.trim()) continue;
          const isVisible=visible(label);
          const overflow=!isVisible && overflowCrumb(label);
          if (!overflow && (!isVisible || overflowSegments>0)) {fileStorage.reason='navigation_segment_hidden';valid=false;break;}
          if (overflow) overflowSegments++;
          if (value.length>200 || value!==value.trim() || /[\\/\x00-\x1f\x7f]/.test(value) || value==='.' || value==='..') {fileStorage.reason='navigation_segment_invalid';valid=false;break;}
          segments.push(value);
        }
        if (valid && segments.length && segments.join('/').length<=2000) {
          // E2E utils/files.GetRelativePath removes the virtual Files root.
          // Remove only the first known root, never a same-named real directory.
          if (segments[0]==='Файлы') fileStorage={status:'observed',directory:'/'+segments.slice(1).join('/'),
            display_path:'/'+segments.join('/'),navigation_root:segments[0],
            navigation_identity:identityOf(bar),source:'visible_breadcrumbs',listing_complete:false,
            ...(overflowSegments?{overflow_segments:overflowSegments}:{})};
          else fileStorage.reason='navigation_root_unrecognized';
        }
      }
    }
    // A cached file can precede its DOM row. This only justifies waiting for
    // that row; its byte identity and download still require the rendered cell.
    const tableTid=storagePrefix+'pnlFileStorage;tbl';
    if(storageName!==null&&fileStorage.status==='observed'&&getTid(selectedRoot)===tableTid
      &&!elements.some(e=>e.tid?.startsWith(storagePrefix+'colName_'))&&storagePeers(tableTid).length===1){
      const gridTid=storagePrefix+'pnlFileStorage',grid=selectedRoot.closest('[data-tid='+JSON.stringify(gridTid)+']');
      const inventory=grid&&storageInventory(grid,gridTid),view=inventory?.view.el.dom;
      if(view&&(selectedRoot.contains(view)||view.contains(selectedRoot))){
        const path=(fileStorage.directory==='/'?'':fileStorage.directory)+'/'+storageName;
        for(const record of inventory.records){
          charge();const data=record?.data;
          if(record?.isModel===true&&data?.Type===0&&data.FileName===storageName&&data.FilePath===path&&data.id===path
            &&inventory.store.getCount()===inventory.count&&inventory.store.isLoading()===false){
            fileStorage.requested_file_cached=true;break;
          }
        }
      }
    }
    // Candidate: observed Table settings only, never result/execution acceptance.
    let tableSettings={status:'unobserved',settings_applied:false,result_complete:false,execution_verified:false};
    if(workflow) {
      const viewPattern=new RegExp('^'+workflow.prefix+';ViewsForm;BrowseView(?:-\\d+)?$');
      const onScreen=(element,whole=true)=>{
        if(!visible(element) || sensitive(element))return false;
        const b=boxOf(element),w=globalThis.innerWidth,h=globalThis.innerHeight;
        return [b.x,b.y,b.width,b.height,w,h].every(Number.isFinite) && b.width>0 && b.height>0
          && (whole ? b.x>=0 && b.y>=0 && b.x+b.width<=w && b.y+b.height<=h
            : b.x<w && b.y<h && b.x+b.width>0 && b.y+b.height>0);
      };
      // Frames identify the owner, not an interaction point. Their borders may
      // extend below a short viewport; keep full bounds for the observed content.
      const views=all.filter(e=>{charge();return viewPattern.test(getTid(e)??'') && onScreen(e,false);});
      if(views.length===1) {
        const view=views[0],viewKey=getTid(view);
        const modalNames=['BrowseFormat','BrowseFilter'];
        const modals=all.filter(e=>{charge();return modalNames.some(name=>getTid(e)===viewKey+';ModalWindow_'+name)
          && onScreen(e,false) && (!selectedRoot || selectedRoot===e || selectedRoot.contains(e));});
        if(modals.length===1 && !masks.length && !dialogElements.some(e=>e!==modals[0] && !e.contains(modals[0]) && !modals[0].contains(e))) {
          const modal=modals[0],kind=getTid(modal).endsWith('_BrowseFormat')?'format':'filter';
          const base=getTid(modal)+';'+(kind==='format'?'BrowseFormat':'BrowseFilter')+';';
          const unique=tid=>{const found=(tids.get(tid)??[]).filter(e=>modal.contains(e));return found.length===1 && visible(found[0]) && !sensitive(found[0])?found[0]:null;};
          const input=key=>{
            const owner=unique(base+key),inputs=owner?dom.filter(e=>{charge();return owner.contains(e) && e.matches('input') && visible(e) && !sensitive(e);}):[];
            if(inputs.length!==1)return {status:'unobserved'};
            const value=String(inputs[0].value??'');
            return {status:value.length<240?'observed':'truncated',value:value.slice(0,240),enabled:enabled(inputs[0]),input_ref:refOf(inputs[0])};
          };
          const checked=key=>{
            const owner=unique(base+key),display=unique(base+key+';DisplayEl');
            if(!owner)return {status:'unobserved'};
            let painted=display,part='display';
            if(!painted && key==='BrowseFormatPanel;cntFormat;cnt-1;chb') {
              const displays=(tids.get(base+key+';DisplayEl')??[]).filter(e=>modal.contains(e));
              const input=unique(base+key+';InputEl'),empty=displays.length===1?displays[0]:null;
              const box=empty?boxOf(empty):null,style=empty?getComputedStyle(empty):null;
              // Native Format parent checkbox uses a painted Ext button while
              // its single inline DisplayEl has no box. Never use .checked.
              if(empty && owner.contains(empty) && !sensitive(empty) && empty.matches('span.x-form-checkbox')
                && box.width===0 && box.height===0 && style.display==='inline' && style.visibility==='visible' && style.opacity!=='0'
                && input && owner.contains(input) && onScreen(input) && input.matches('input.x-form-checkbox[type="button"][role="checkbox"]')) {
                painted=input;part='input';
              }
            }
            if(!painted || !owner.contains(painted) || !onScreen(painted))return {status:'unobserved'};
            const state=checkStateOf(painted);
            return state?.source==='loginom_ext' && state.kind==='checkbox' && !state.indeterminate
              ?{status:'observed',value:state.checked,enabled:enabled(painted),owner_ref:refOf(owner),
                state_source:'loginom_ext',...(part==='input'?{input_ref:refOf(painted)}:{display_ref:refOf(painted)})}:{status:'unobserved'};
          };
          const bounds=grid=>{
            if(!grid || !onScreen(grid))return null;
            const rows=dom.filter(e=>{charge();return grid.contains(e) && e.matches('table.x-grid-item');});
            const containers=dom.filter(e=>{charge();return grid.contains(e) && e.matches('.x-grid-item-container');});
            const dims=[grid.clientWidth,grid.clientHeight,grid.scrollWidth,grid.scrollHeight,grid.scrollLeft,grid.scrollTop];
            if(rows.length>16 || containers.length!==1 || dims.some(n=>!Number.isFinite(n)) || grid.clientWidth<=0 || grid.clientHeight<=0
              || grid.scrollWidth>grid.clientWidth || grid.scrollHeight>grid.clientHeight || grid.scrollLeft!==0 || grid.scrollTop!==0)return null;
            const container=containers[0],box=boxOf(grid),inside=e=>{const b=boxOf(e);return onScreen(e)&&b.x>=box.x&&b.y>=box.y&&b.x+b.width<=box.x+box.width&&b.y+b.height<=box.y+box.height;};
            const cb=boxOf(container),emptyContainer=rows.length===0 && container.isConnected && !sensitive(container)
              && getComputedStyle(container).display!=='none' && getComputedStyle(container).visibility!=='hidden'
              && [cb.x,cb.y,cb.width,cb.height].every(Number.isFinite) && cb.height===0 && cb.width>0
              && cb.x>=box.x && cb.y>=box.y && cb.x+cb.width<=box.x+box.width && cb.y<=box.y+box.height;
            const extras=[...grid.children].filter(e=>e!==container);
            const sentinel=extras.length<=1 && extras.every(e=>e.tagName==='DIV' && e.children.length===0 && !getTid(e)
              && getComputedStyle(e).display==='none' && e.getAttribute('role')==='presentation'
              && e.style.width==='1px' && e.style.height==='1px');
            const transform=getComputedStyle(container).transform;
            if(!(inside(container)||emptyContainer) || container.children.length!==rows.length || [...container.children].some(e=>!rows.includes(e))
              || !sentinel || !['none','matrix(1, 0, 0, 1, 0, 0)','matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)'].includes(transform))return null;
            const id=grid.getAttribute('id');
            if(!id || rows.some((r,i)=>r.parentElement!==container || !inside(r) || r.getAttribute('data-boundview')!==id
              || r.getAttribute('data-recordindex')!==String(i)))return null;
            return {rows,grid_ref:refOf(grid),container_ref:refOf(container)};
          };
          tableSettings={...tableSettings,status:'observed',kind,view_key:viewKey,view_ref:refOf(view),modal_ref:refOf(modal),owner_binding:'observed_view_only'};
          if(kind==='filter') {
            const grid=unique(base+'tbl'),coverage=bounds(grid);
            tableSettings.filter={enabled:checked('chkEnableFilter'),predicate_coverage:coverage?.rows.length===0?'complete_empty':'partial',
              predicates_complete:coverage?.rows.length===0,effective_filter_verified:false,
              ...(coverage?{rendered_row_count:coverage.rows.length,grid_ref:coverage.grid_ref,container_ref:coverage.container_ref}:{})};
          } else {
            const labelCells=all.filter(e=>{charge();return (getTid(e)??'').startsWith(base+'colDisplayName_') && modal.contains(e);});
            const rows=[...new Set(labelCells.map(e=>e.closest('table')).filter(Boolean))];
            const grid=unique(base+'grdFields;tbl');
            const coverage=bounds(grid),filter=input('txtColumnsFilterField');
            let fields=labelCells.slice(0,16).map(cell=>{
              const key=getTid(cell).slice((base+'colDisplayName_').length),row=cell.closest('table');
              const index=unique(base+'colSourceColumnIndex_'+key),visibility=unique(base+'colInAll_'+key);
              const icons=dom.filter(e=>{charge();return cell.contains(e) && /bg-TBGDataType-dt/.test(e.getAttribute('class')??'');});
              const types=Object.entries({String:'string',Integer:'integer',Float:'real',Boolean:'boolean',DateTime:'datetime',Variant:'variant'})
                .filter(([name])=>icons.length===1 && icons[0].classList.contains('bg-TBGDataType-dt'+name));
              const eye=visibility?dom.filter(e=>{charge();return visibility.contains(e) && (e.classList.contains('bg-icon-visible')||e.classList.contains('bg-icon-invisible'));}):[];
              const value=index?textOf(index,true):'',label=textOf(cell,true);
              if(!row || !onScreen(cell) || !index || !visibility || !onScreen(index) || !onScreen(visibility) || index.closest('table')!==row || visibility.closest('table')!==row
                || !/^\d+$/.test(value) || Number(value)>100000 || !key || key.length>=240 || label.length>=240 || types.length!==1
                || !visible(icons[0]))return {status:'ambiguous'};
              // Ext hides nonselected eye icons with opacity:0. That leaves
              // schema observable, but supplies no painted visibility state.
              const visibilityObserved=eye.length===1 && onScreen(eye[0])
                && eye[0].classList.contains('bg-icon-visible')!==eye[0].classList.contains('bg-icon-invisible');
              return {status:'observed',name_key:key,source_index:Number(value),label,type:types[0][1],visible:visibilityObserved?eye[0].classList.contains('bg-icon-visible'):null,
                visibility_status:visibilityObserved?'observed':'unobserved',visibility_cell_ref:refOf(visibility),
                ...(visibilityObserved?{visibility_icon_ref:refOf(eye[0])}:{}),selected:row.classList.contains('x-grid-item-selected'),row_ref:refOf(row),label_ref:refOf(cell)};
            });
            let valid=coverage && coverage.rows.length>0 && fields.length===coverage.rows.length && labelCells.length===fields.length
              && fields.every(f=>f.status==='observed') && new Set(fields.map(f=>f.name_key)).size===fields.length
              && new Set(fields.map(f=>f.source_index)).size===fields.length && fields.every(f=>f.source_index<fields.length)
              && filter.status==='observed' && filter.value===''
              && !dom.some(e=>{charge();return modal.contains(e) && /celleditor|EditColumnDefForm/.test(getTid(e)??'') && visible(e);});
            let formatPage=null,metadataFields=[],formatScroll=null;
            if(tableFormatPage && grid) {
              const nativeView=globalThis.Ext?.getCmp?.(grid.id),store=nativeView?.getStore?.(),records=store?.getData?.()?.items;
              const own=(o,k)=>Object.getOwnPropertyDescriptor(o??{},k)?.value;
              const typeMap={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'};
              const nativeRows=[...grid.querySelectorAll('table.x-grid-item')];charge();
              let cacheValid=nativeView?.el?.dom===grid&&store?.$className==='Ext.data.Store'&&!store.isLoading?.()
                &&Array.isArray(records)&&records.length>0&&records.length<=1000&&store.getCount?.()===records.length
                &&filter.status==='observed'&&filter.value===''&&nativeRows.length<=200;
              const metadata=[];
              if(cacheValid)for(const [i,r] of records.entries()) {
                charge();const d=own(r,'data'),name=own(d,'Name'),label=own(d,'DisplayName'),source=own(d,'SourceColumnIndex'),type=typeMap[own(d,'DataType')];
                if(r.isModel!==true||!String(r.internalId??'')||own(d,'Index')!==i||typeof name!=='string'||!name||name.length>256
                  ||typeof label!=='string'||label.length>2048||!Number.isInteger(source)||source<0||source>=records.length||!type
                  ||typeof own(d,'InGrid')!=='boolean'||typeof own(d,'DisplayFormat')!=='string'){cacheValid=false;break;}
                metadata.push({index:i,source_index:source,name_key:name,label,type,record_id:String(r.internalId),visible:own(d,'InGrid'),format_string:own(d,'DisplayFormat')});
              }
              cacheValid&&=new Set(metadata.map(f=>f.name_key)).size===metadata.length&&new Set(metadata.map(f=>f.source_index)).size===metadata.length
                &&new Set(metadata.map(f=>f.record_id)).size===metadata.length&&new Set(nativeRows.map(r=>r.getAttribute('data-recordid'))).size===nativeRows.length;
              fields=[];valid=false;
              formatPage={status:'unverified_definition_page',offset:tableFormatPage.offset,limit:tableFormatPage.limit};
              if(cacheValid && tableFormatPage.offset<metadata.length) {
                const signature=JSON.stringify({root:refOf(modal),records:metadata.map(({format_string,visible,...f})=>f)});
                if(state.tableFormatDefinition?.signature!==signature)state.tableFormatDefinition={signature,schema_id:'table-format-'+state.epoch+'-'+(++state.sequence)};
                const end=Math.min(metadata.length,tableFormatPage.offset+tableFormatPage.limit),visibleIndices=[];
                metadataFields=metadata.slice(tableFormatPage.offset,end);
                const gb=boxOf(grid),insideGrid=e=>{const b=boxOf(e);return onScreen(e)&&b.x>=gb.x-1&&b.y>=gb.y-1&&b.x+b.width<=gb.x+gb.width+1&&b.y+b.height<=gb.y+gb.height+1;};
                for(const row of nativeRows) {
                  charge();const index=Number(row.getAttribute('data-recordindex')),f=metadata[index];
                  if(!f||row.getAttribute('data-boundview')!==grid.id||row.getAttribute('data-recordid')!==f.record_id){cacheValid=false;break;}
                  if(!insideGrid(row))continue;
                  const cells=[...row.querySelectorAll('td[data-tid]')],labels=cells.filter(e=>(getTid(e)??'').startsWith(base+'colDisplayName_'));
                  const sources=cells.filter(e=>(getTid(e)??'').startsWith(base+'colSourceColumnIndex_'));
                  if(labels.length!==1||sources.length!==1||!insideGrid(labels[0])||!insideGrid(sources[0])
                    ||textOf(labels[0],true)!==short(f.label)||textOf(sources[0],true)!==String(f.source_index)){cacheValid=false;break;}
                  const icons=[...labels[0].querySelectorAll('[class*="bg-TBGDataType-dt"]')];charge();
                  const nativeTypes={boolean:'Boolean',datetime:'DateTime',real:'Float',integer:'Integer',string:'String',variant:'Variant'};
                  if(icons.length!==1||!icons[0].classList.contains('bg-TBGDataType-dt'+nativeTypes[f.type])){cacheValid=false;break;}
                  visibleIndices.push(index);
                  if(index>=tableFormatPage.offset&&index<end)fields.push({...f,status:'observed',selected:row.classList.contains('x-grid-item-selected'),
                    row_ref:refOf(row),label_ref:refOf(labels[0]),visibility_status:'cached_native'});
                }
                if(cacheValid) {
                  valid=true;formatScroll=refOf(grid);
                  formatPage={status:fields.length===metadataFields.length?'complete_definition_page':'rendered_definition_window',
                    schema_id:state.tableFormatDefinition.schema_id,offset:tableFormatPage.offset,limit:tableFormatPage.limit,
                    total_columns:metadata.length,returned:fields.length,next_offset:end<metadata.length?end:null,
                    rendered_start:visibleIndices.length?Math.min(...visibleIndices):null,rendered_end:visibleIndices.length?Math.max(...visibleIndices)+1:null};
                } else {fields=[];metadataFields=[];}
              }
            }
            tableSettings.format={fields,fieldlist_complete:!!valid&&!tableFormatPage,...(formatPage?{page:formatPage,metadata_fields:metadataFields,definition_scroll_ref:formatScroll}:{}),visibility_complete:!!valid && fields.every(f=>f.visibility_status==='observed'),filter,source_identity_verified:false};
            const selected=fields.filter(f=>f.status==='observed' && f.selected);
            if(valid && selected.length===1 && selected[0].type==='datetime') {
              tableSettings.format.selected_datetime={name_key:selected[0].name_key,source_index:selected[0].source_index,
                formatting:checked('BrowseFormatPanel;cntFormat;cnt-1;chb'),custom:checked('BrowseFormatPanel;cbFormatStr'),
                format_string:input('BrowseFormatPanel;edtFormatStr'),losslessness_verified:false};
            }
            if(valid && selected.length===1 && ['integer','real'].includes(selected[0].type)) {
              tableSettings.format.selected_numeric={name_key:selected[0].name_key,source_index:selected[0].source_index,
                formatting:checked('BrowseFormatPanel;cntFormat;cnt-1;chb'),custom:checked('BrowseFormatPanel;cbFormatStr'),
                thousands:checked('BrowseFormatPanel;cbThousand'),scientific:checked('BrowseFormatPanel;cbScientific'),
                decimal_digits:input('BrowseFormatPanel;edtDecimalDigit'),currency:input('BrowseFormatPanel;edtCurrency'),
                format_string:input('BrowseFormatPanel;edtFormatStr'),losslessness_verified:false};
            }
          }
        }
      }
    }
    // Small rendered Table evidence. These facts do not attest execution or
    // source ownership; the independent verifier must bind the opening gesture.
    const tableCoverage={status:'unobserved',complete_result_verified:false};
    if(workflow) {
      const viewPattern=new RegExp('^'+workflow.prefix+';ViewsForm;BrowseView(?:-[1-9][0-9]*)?$');
      const inside=(e,parent)=>{
        if(!visible(e)||sensitive(e))return false;
        const b=boxOf(e),p=boxOf(parent);
        return [b.x,b.y,b.width,b.height,p.x,p.y,p.width,p.height].every(Number.isFinite)
          &&b.width>0&&b.height>0&&b.x>=0&&b.y>=0&&b.x+b.width<=globalThis.innerWidth&&b.y+b.height<=globalThis.innerHeight
          &&b.x>=p.x&&b.y>=p.y&&b.x+b.width<=p.x+p.width&&b.y+b.height<=p.y+p.height;
      };
      const views=all.filter(e=>{charge();return viewPattern.test(getTid(e)??'')&&inside(e,e);});
      if(views.length===1) {
        const view=views[0],key=getTid(view),one=tid=>{const es=tids.get(tid)??[];return es.length===1?es[0]:null;};
        Object.assign(tableCoverage,{status:'observed_view',view_key:key,view_ref:refOf(view)});
        const nulls=one(key+';btnDataGridShowNulls');
        if(nulls&&inside(nulls,view))tableCoverage.null_display={status:'observed',enabled:nulls.classList.contains('x-btn-pressed'),control_ref:refOf(nulls),state_source:'ext_pressed_class'};
        const modal=one(key+';ModalWindow_BrowseGoToLine'),range=one(key+';ModalWindow_BrowseGoToLine;BrowseGoToLine;lblRowsRange');
        if(modal&&range&&modal.contains(range)&&inside(modal,modal)&&inside(range,modal)) {
          const literal=textOf(range,true),match=/^Номер строки \(1 - ([1-9][0-9]*)\):$/.exec(literal);
          if(match&&Number.isSafeInteger(Number(match[1])))tableCoverage.row_range={status:'observed',first:1,last:Number(match[1]),literal,modal_ref:refOf(modal),label_ref:refOf(range),source_total_verified:false};
        }
        const menu=one('mnContextData');
        if(menu&&inside(menu,menu)) {
          const names=['btnFirstPage','btnPrevPage','btnNextPage','btnLastPage'],items=names.map(n=>one('mnContextData;'+n));
          if(items.every(e=>e&&menu.contains(e)&&inside(e,menu)))tableCoverage.pagination={status:'observed_menu',menu_ref:refOf(menu),opening_verified:false,
            controls:items.map((e,i)=>({name:names[i],ref:refOf(e),enabled:enabled(e)}))};
        }
        const grids=['grd','grd-1'].map(n=>one(key+';grdData;'+n+';tbl'));
        const inventories=[];
        let valid=grids.every(g=>g&&view.contains(g)&&inside(g,view));
        for(const grid of valid?grids:[]) {
          charge();const bounds={top:grid.scrollTop,left:grid.scrollLeft,height:grid.clientHeight,width:grid.clientWidth,scroll_height:grid.scrollHeight,scroll_width:grid.scrollWidth};
          const containers=grid.querySelectorAll('.x-grid-item-container'),rows=[...grid.querySelectorAll('table.x-grid-item')];charge();
          if(Object.values(bounds).some(n=>!Number.isFinite(n))||bounds.top!==0||bounds.left!==0||bounds.height<=0||bounds.width<=0
            ||bounds.height!==bounds.scroll_height||bounds.width!==bounds.scroll_width||containers.length!==1||rows.length>16){valid=false;break;}
          const container=containers[0],extras=[...grid.children].filter(e=>e!==container),id=grid.getAttribute('id');
          if(!id||!inside(container,grid)||!['none','matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(container).transform)
            ||container.children.length!==rows.length||extras.length>1||extras.some(e=>e.tagName!=='DIV'||e.children.length||getTid(e)
              ||getComputedStyle(e).display!=='none'||e.getAttribute('role')!=='presentation'||e.style.width!=='1px'||e.style.height!=='1px')){valid=false;break;}
          const records=rows.map((r,i)=>{charge();return {index:r.getAttribute('data-recordindex'),record_id:r.getAttribute('data-recordid'),ref:refOf(r),valid:r.parentElement===container&&inside(r,grid)&&r.getAttribute('data-boundview')===id&&r.getAttribute('data-recordindex')===String(i)};});
          if(records.some(r=>!r.valid||!r.record_id)||new Set(records.map(r=>r.record_id)).size!==records.length){valid=false;break;}
          inventories.push({grid_ref:refOf(grid),container_ref:refOf(container),bounds,records:records.map(({valid,...r})=>r)});
        }
        if(valid&&inventories.length===2&&inventories[0].records.length===inventories[1].records.length
          &&inventories[0].records.every((r,i)=>r.record_id===inventories[1].records[i].record_id)) {
          tableCoverage.rendered_rows={status:'bounded_unscrolled_inventory',count:inventories[0].records.length,grids:inventories,source_total_verified:false};
        }
      }
    }

    // Metadata refs are not issued controls. Admit only the same bounded live
    // Table label cell, with its typed owner/schema identity frozen in signature.
    if(tableSettings.format?.fieldlist_complete || tableSettings.format?.page?.schema_id) {
      const scrollRef=tableSettings.format.definition_scroll_ref;
      const scrollElement=scrollRef?candidates.find(e=>state.ids.get(e)===scrollRef):null;
      if(scrollElement && (!selectedRoot||selectedRoot===scrollElement||selectedRoot.contains(scrollElement))) {
        const scroll=scrollOf(scrollElement),interaction=interactionOf(scrollElement),identity=identityOf(scrollElement),tid=getTid(scrollElement);
        if(scroll?.ref===scrollRef && identity && interaction.state==='point_observed' && elements.length<240) {
          const control={ref:scrollRef,tid,identity,kind:'control',label:'',scope:scopeOf(scrollElement),enabled:enabled(scrollElement),visible:true,
            scroll,interaction,bounding_box:boxOf(scrollElement),signature:{tag:scrollElement.tagName.toLowerCase(),tid,scroll,table_format_scroll:true},allowed_actions:['scroll']};
          const index=elements.findIndex(e=>e.ref===scrollRef);if(index>=0)elements[index]=control;else elements.push(control);
        }
      }
      for(const field of tableSettings.format.fields) {
        const matches=candidates.filter(e=>{charge();return state.ids.get(e)===field.label_ref;});
        if(matches.length!==1)continue;
        const issuedIndex=elements.findIndex(e=>e.ref===field.label_ref);
        const element=matches[0];
        if(selectedRoot && selectedRoot!==element && !selectedRoot.contains(element))continue;
        if(!controls.includes(element))controls.push(element);
        if(issuedIndex<0 && elements.length>=240)continue;
        const identity=identityOf(element),tid=getTid(element),tag=element.tagName.toLowerCase();
        const interaction=interactionOf(element),isEnabled=enabled(element);
        const tableField={view_key:tableSettings.view_key,view_ref:tableSettings.view_ref,modal_ref:tableSettings.modal_ref,
          name_key:field.name_key,source_index:field.source_index,type:field.type,row_ref:field.row_ref};
        const signature={tag,tid,role:element.getAttribute('role'),type:element.getAttribute('type'),name:element.getAttribute('name'),
          label:field.label,dialog_ref:dialogRef(element),table_field:tableField};
        const issued={ref:field.label_ref,tid,identity,kind:'control',role:signature.role,label:field.label,scope:scopeOf(element),
          table_field:tableField,signature,enabled:isEnabled,visible:true,interaction,bounding_box:boxOf(element),
          allowed_actions:identity && isEnabled && !dangerous(element) && interaction.state==='point_observed'?['click','press']:[]};
        if(issuedIndex>=0)elements[issuedIndex]=issued;else elements.push(issued);
      }
    }
    return { origin: location.origin, authenticated: !!tids.get('MF;cntMain;tlbMainToolbar;btnAvatar')?.some(visible), loginom_build: globalThis.bg?.app?.Version ?? null,
      workflow_ref: workflow, graph_identity:graphIdentity, active_tab_ref:active?refOf(active):null, active_identity: active ? textOf(active,false,' ',tabCloseTool) : null, package_identity: packageIdentity,
      geometry,file_storage:fileStorage,wizard,wizard_pending_owner:pendingWizardOwner,workflow_navigation:workflowNavigation,navigation_context:navigationContext,node_context:nodeContext,table_settings:tableSettings,table_coverage:tableCoverage,process_console:processConsole,
      dom_epoch: {document:state.epoch,revision:state.revision},
      ...(wizardMessageDialog?{wizard_message_dialog:true}:{}),
      ...(selectedRoot ? {observation_root:{ref:rootRef,identity:identityOf(selectedRoot),detail_scope:'elements_and_cells',global_scan:false,global_guards:'fixed_native_queries'}} : {}),
      scan: { complete: true, mutation_counts:{...state.mutations}, visited_elements: dom.length, detail_elements:detailElements, max_elements: maxElements, max_work: maxWork, max_ms: maxMs,
        ...(definitionPrefix?{scope:omittedRegions.has('table_data_cells')?'node_output_controls':'node_definition_controls',omitted_regions:[...omittedRegions]}:{}) },
      nodes, links: links.slice(0, 500), workarea: workarea ? boxOf(workarea) : null,
      ui: { elements, dialogs: dialogs.slice(0, 12), messages: messages.slice(0, 30), masks: masks.slice(0, 12), table_cells: tableCells,
        truncated: { elements: !!selectedRoot || controls.length > 240, nodes: !!selectedRoot || observedNodeLabels.length+missingNodes.length > 200, links: !!selectedRoot || links.length > 500, ports: !!selectedRoot || nodes.some(node => node.ports.length === 100), dialogs: dialogs.length > 12, messages: !!selectedRoot || messages.length > 30, masks: masks.length > 12, table_cells: definitionOnly || !!selectedRoot || cells.length > 120 } } };
    } catch (error) {
      // Playwright serializes thrown Errors without arbitrary properties such
      // as our code. Return a small data envelope across the realm boundary;
      // never export exception messages that may contain page/private values.
      const code=['UI_SCAN_LIMIT','UI_ROOT_STALE','UI_EPOCH_UNAVAILABLE'].includes(error?.code)
        ? error.code : 'UI_OBSERVATION_FAILED';
      return {ui_read_failure:{code,...(code==='UI_SCAN_LIMIT' && ['work','time','elements','traversal'].includes(error?.limit_kind)?{limit_kind:error.limit_kind}:{})
        ,...(['collect','metadata','output_definitions','import_definitions','controls','data_views'].includes(error?.scan_stage)?{scan_stage:error.scan_stage}:{})}};
    }
  },{classifyWizardDialog:!!wizardReadback,downloadToastObservation:task.download_toast_observation===true,nodeErrorToastObservation:task.node_error_toast_observation===true,
    inventoryTypes:!task.prepared_node_context?task.node_types_by_icon:null,
    quietGraphObservation:task.quiet_graph_observation===true,
    rootRef:rediscover ? null : postActionRoot ?? task.root_ref ?? task.snapshot?.observation_root?.ref ?? null,discoverRoots:rediscover || task.discover_roots===true,storageName:task.storage_name ?? null,
    columnPage:task.import_column_page??(task.snapshot?.wizard?.import_columns?.page?{offset:task.snapshot.wizard.import_columns.page.offset,limit:task.snapshot.wizard.import_columns.page.limit}:null),
    mappingPage:task.output_column_page??(task.snapshot?.wizard?.output_columns?.page?{offset:task.snapshot.wizard.output_columns.page.offset,limit:task.snapshot.wizard.output_columns.page.limit}:null),
    tableFormatPage:task.table_format_page??(task.snapshot?.table_settings?.format?.page?{offset:task.snapshot.table_settings.format.page.offset,limit:task.snapshot.table_settings.format.page.limit}:null),
    preparedWorkflowPath:task.prepared_node_context?.workflow_ref.navigation_path??null,
    preparedNodeId:task.prepared_node_context?.node.node_id??null,
    preparedNativeNodeId:nodeContext?.node_id??null,
    preparedGraphTid:nodeContext?.surface==='graph'&&nodeContext.node_id===task.prepared_node_context?.node.node_id?nodeContext.tid:null,
    preparedViewsTid:nodeContext?.surface==='views'?nodeContext.tid:null,
    preparedPendingWizardNode:nodeContext?.surface==='graph'?nodeContext.pending_wizard_node??null:null,
    // The deactivation question can hide its node breadcrumb before Settings
    // exists. Reuse the native GUID/component-bound overflow reader for that
    // pending node; hidden controls remain non-actionable.
    // Preserve graph navigation even for a refused foreign GUID: omitting it
    // would incorrectly promote that node overview to a workflow surface.
    preparedNavigationNode:nodeContext?.surface==='graph'||nodeContext?.surface==='wizard'&&nodeContext.input_port
      &&nodeContext.node_id===task.prepared_node_context?.node.node_id
      ?nodeContext.navigation_node??(nodeContext.surface==='graph'&&nodeContext.node_id===task.prepared_node_context?.node.node_id?nodeContext.pending_wizard_node:null)??null:null,
    preparedOutputPort:nodeContext?.output_port??null,preparedInputPort:nodeContext?.input_port??null,
    preparedNodeWizard:nodeContext?.surface==='wizard'&&!nodeContext.input_port&&!nodeContext.output_port,preparedPortReturn,
    cacheReadPredicates:!!task.prepared_node_context,definitionPrefix:task.prepared_node_context?.workflow_ref.prefix??null,
    omitTableCells:task.omit_table_cells===true});
    timeout();
    if (observed?.ui_read_failure) {
      const {code,limit_kind='unknown',scan_stage='unknown'}=observed.ui_read_failure;
      if(code==='UI_SCAN_LIMIT')record('ui_scan_limit',{limit_kind,scan_stage});
      const before=task.snapshot,scroll=task.mode==='act'&&task.action?.verb==='scroll'
        ?before?.ui.elements.find(e=>e.ref===task.action.ref):null;
      const moved=effectPossible&&scroll?.scroll&&trace.find(t=>t.event==='ui_scroll_applied'
        &&t.owner_ref===scroll.scroll.ref&&t.from===scroll.scroll.top
        &&t.to===Math.max(0,Math.min(scroll.scroll.max_top,t.from+task.action.delta_y)));
      const storageScroll=moved&&['controls','data_views'].includes(observed.ui_read_failure.scan_stage)
        &&before.file_storage?.status==='observed'&&typeof before.active_tab_ref==='string'
        &&before.observation_root?.identity?.anchor_tid===before.workflow_ref.prefix+';FileStorageForm;pnlFileStorage;tbl'
        &&scroll.tid?.startsWith(before.workflow_ref.prefix+';FileStorageForm;colName_');
      const grid=task.mode==='act'&&task.action?.verb==='right_click'
        ?before?.ui.elements.find(e=>e.ref===task.action.ref):null;
      const consoleMenu=observed.ui_read_failure.scan_stage==='data_views'&&nodeContext?.surface==='graph'
        &&same(nodeContext,before?.prepared_node_context)&&effectPossible
        &&trace.some(t=>t.event==='ui_gesture_applied'&&t.verb==='right_click')
        &&!trace.some(t=>t.event==='ui_scan_read_retried')
        &&['ConsoleForm','MF;ConsoleForm'].includes(before.observation_root?.identity?.anchor_tid)
        &&grid?.tid===before.observation_root.identity.anchor_tid+';ProgressForm;trpProgress;grd;tbl'
        &&grid.process_grid?.panel_ref===before.observation_root.ref&&typeof grid.process_grid.grid_id==='string'
        &&same(grid.signature?.process_grid,grid.process_grid)
        &&before.wizard?.status==='absent'&&!before.ui.dialogs.length&&!before.ui.masks.length;
      // A normal owned wizard can exceed 500 ms under contention, including
      // the read after a completed gesture. The same bounded read retry covers
      // a confirmed file-list scroll or Console grid right-click; their exact
      // owner/position or grid identity is checked below.
      // Never replay the gesture or extend the enclosing action deadline.
      if(code==='UI_SCAN_LIMIT'&&observed.ui_read_failure.limit_kind==='time'
        &&(nodeContext?.surface==='wizard'||nodeContext?.surface==='graph'&&effectPossible
          &&['finish_wizard','execute_wizard'].includes(task.action?.verb)||storageScroll||consoleMenu)&&!scanRetried) {
        timeout();record('ui_scan_read_retried',{attempt:1});
        let fresh;
        try {fresh=await readUi(rediscover,true,settleMasks);}
        catch(error){
          // A lost Console root cannot use the generic popup-close discovery
          // path: this retry still owes proof of the original grid owner.
          if(consoleMenu&&error?.code==='UI_ROOT_STALE')fail('UI_CONTEXT_CHANGED','Console root changed after its completed right-click');
          throw error;
        }
        if(storageScroll){
          timeout();
          if(!fresh.authenticated||fresh.origin!==before.origin||fresh.loginom_build!==before.loginom_build
            ||fresh.dom_epoch.document!==before.dom_epoch.document||!same(fresh.workflow_ref,before.workflow_ref)
            ||fresh.active_tab_ref!==before.active_tab_ref||!same(fresh.package_identity,before.package_identity)
            ||fresh.observation_root?.ref!==before.observation_root.ref||fresh.file_storage?.status!=='observed'
            ||fresh.file_storage.directory!==before.file_storage.directory||fresh.ui.dialogs.length||fresh.ui.masks.length
            ||!fresh.ui.elements.some(e=>e.scroll?.ref===moved.owner_ref&&e.scroll.top===moved.to))
            fail('UI_SCROLL_NOT_CONFIRMED','File-list context or scroll owner changed after its completed scroll');
        }
        if(consoleMenu){
          timeout();
          const grids=fresh.ui.elements.filter(e=>e.ref===grid.ref);
          if(!fresh.authenticated||fresh.origin!==before.origin||fresh.loginom_build!==before.loginom_build
            ||fresh.dom_epoch.document!==before.dom_epoch.document||!same(fresh.workflow_ref,before.workflow_ref)
            ||fresh.active_tab_ref!==before.active_tab_ref||!same(fresh.package_identity,before.package_identity)
            ||!same(fresh.prepared_node_context,nodeContext)||!same(fresh.observation_root,before.observation_root)
            ||fresh.wizard?.status!=='absent'||fresh.ui.dialogs.length||fresh.ui.masks.length
            ||grids.length!==1||!same(grids[0].identity,grid.identity)||!same(grids[0].signature,grid.signature)
            ||!same(grids[0].process_grid,grid.process_grid))
            fail('UI_CONTEXT_CHANGED','Console grid or prepared context changed after its completed right-click');
        }
        return fresh;
      }
      const scanAdvice=scan_stage==='import_definitions'
        ? 'the wizard checks all import definitions on every page; reduce the number of source columns before retrying'
        : 'use root discovery and a narrower observation';
      const messages={UI_SCAN_LIMIT:`Workspace scan budget exceeded (limit: ${limit_kind}, stage: ${scan_stage}); ${scanAdvice}`,
        UI_ROOT_STALE:'Observed root is detached, hidden, inactive or expired',
        UI_PORT_MENU_VISIBLE:'A port context menu is visible',
        UI_EPOCH_UNAVAILABLE:'DOM mutation tracking is unavailable',UI_OBSERVATION_FAILED:'Browser observation failed'};
      fail(Object.hasOwn(messages,code)?code:'UI_OBSERVATION_FAILED',messages[code]??messages.UI_OBSERVATION_FAILED);
    }
    if(nodeContext) {
      const after=await boundNode();
      if(!same(nodeContext,after)) {
        // A read can straddle native unlock after Close or a completed wizard
        // gesture. Discard the mixed snapshot; pre-gesture guards stay strict.
        if((task.mode==='observe'||effectPossible&&['finish_wizard','execute_wizard','begin_wizard','confirm_wizard_deactivation','confirm_wizard_close'].includes(task.action?.verb))
          && nodeContext.surface==='graph' && after.surface==='graph'
          && typeof nodeContext.locked==='boolean' && typeof after.locked==='boolean'
          && nodeContext.locked!==after.locked && same({...nodeContext,locked:false},{...after,locked:false})
          && (task.action?.verb!=='confirm_wizard_close'||nodeContext.locked===true&&after.locked===false)
          && graphLockReads<2) {
          record('node_graph_lock_rediscovery',{attempt:++graphLockReads,node_id:after.node_id});
          return readUi(rediscover,false,settleMasks);
        }
        if(task.action?.verb==='click'&&task.snapshot?.node_navigation_read===true&&effectPossible
          &&nodeContext.surface==='views'&&after.surface==='graph'
          &&['document_id','workflow_id','node_id'].every(k=>nodeContext[k]===after[k])&&navigationSurfaceReads<2) {
          record('node_navigation_surface_rediscovery',{attempt:++navigationSurfaceReads,node_id:after.node_id});
          await page.waitForTimeout(Math.min(50,timeout()));
          return readUi(rediscover,false,settleMasks);
        }

        if(['begin_wizard','confirm_wizard_deactivation'].includes(task.action?.verb) && effectPossible
          &&nodeContext.surface==='graph'&&after.surface==='wizard'
          &&['document_id','workflow_id','node_id'].every(k=>nodeContext[k]===after[k])&&openingSurfaceReads<2) {
          record('wizard_open_surface_rediscovery',{attempt:++openingSurfaceReads,node_id:after.node_id});
          await page.waitForTimeout(Math.min(50,timeout()));
          return readUi(rediscover,false,settleMasks);
        }
        if(['finish_wizard','execute_wizard'].includes(task.action?.verb)&&effectPossible
          &&nodeContext.surface==='wizard'&&after.surface==='graph'
          &&['document_id','workflow_id','node_id'].every(k=>nodeContext[k]===after[k])&&finishSurfaceReads<2) {
          record('wizard_finish_surface_rediscovery',{attempt:++finishSurfaceReads,node_id:after.node_id});
          await page.waitForTimeout(Math.min(50,timeout()));
          return readUi(rediscover,false,settleMasks);
        }
        // Finish can paint the old graph caption before Loginom publishes
        // the new one. Discard a mixed read only on the wizard's original
        // native node; final verification still requires its body and label.
        const finish=task.snapshot?.ui?.elements?.find(e=>e.ref===task.action?.ref)?.wizard_finish;
        const ownerPrefix=finish?.owner?.path?.at(-3)?.tid+'>';
        const graphPrefix=task.prepared_node_context?.workflow_ref?.prefix+';Graph;';
        // LAB-2082: a new Join keeps its design name in the navigator while
        // its linked inputs already gave it the automatic graph caption «Левое».
        const joinCaption=typeof task.join_design_title==='string'&&finish?.owner?.node?.label===task.join_design_title
          &&finish.owner.node.icon==='bg-vendor-icon-joindata'&&finish.owner.node.tid===ownerPrefix+task.join_design_title
          &&nodeContext.tid===graphPrefix+'Левое';
        const automaticCaption=finish?.completion?.ready===true&&finish.completion.fields.label_mode.value==='Автоматическая метка'
          &&finish.owner.node.tid.startsWith(ownerPrefix)
          &&(nodeContext.tid===graphPrefix+finish.owner.node.tid.slice(ownerPrefix.length)||joinCaption);
        const outputCaption=finish?.mode==='output_port'&&preparedPortReturn&&nodeContext.tid?.startsWith(graphPrefix);
        if(['finish_wizard','execute_wizard'].includes(task.action?.verb)&&effectPossible
          &&previousNode?.verified===true&&previousNode.surface==='wizard'
          &&nodeContext.surface==='graph'&&after.surface==='graph'
          &&['document_id','workflow_id','node_id'].every(k=>nodeContext[k]===previousNode[k])
          &&nodeContext.node_id===task.prepared_node_context?.node.node_id&&(automaticCaption||outputCaption)
          &&after.tid?.startsWith(graphPrefix)&&after.tid!==nodeContext.tid
          &&same({...nodeContext,tid:after.tid},after)&&finishSurfaceReads<2) {
          record('wizard_finish_label_rediscovery',{attempt:++finishSurfaceReads,node_id:after.node_id,before_tid:nodeContext.tid,after_tid:after.tid});
          timeout();return readUi(rediscover,false,settleMasks);
        }
        if(task.action?.verb==='confirm_wizard_close' && effectPossible && nodeContext.surface==='wizard'
          && after.surface==='graph' && ['document_id','workflow_id','node_id'].every(k=>nodeContext[k]===after[k])
          && cancellationSurfaceReads<2) {
          record('wizard_cancel_surface_rediscovery',{attempt:++cancellationSurfaceReads,node_id:after.node_id});
          await page.waitForTimeout(Math.min(50,timeout()));
          return readUi(rediscover,false,settleMasks);
        }
        record('prepared_node_surface_mismatch',{before:nodeContext,after});
        fail('PREPARED_NODE_CONTEXT_CHANGED','The node surface changed during observation');
      }
      observed.prepared_node_context=after;
    }
    if(wizardReadback && !rediscover) {
      wizardReadback.mask_present=observed.ui.masks.length>0;
      wizardReadback.dialog_present=observed.ui.dialogs.length>0;
    }
    if(observed.wizard_message_dialog) {
      wizardMessageObservations.add(observed);
      delete observed.wizard_message_dialog;
    }
    // Private Table reads change only the time allowance. Root discovery
    // intentionally omits blockers; the procedure checks the same owner,
    // output port and blockers on the following full observation as usual.
    if(!rediscover&&settleMasks&&task.mode==='act'
      &&(task.snapshot?.wizard?.status==='observed'||['open_wizard','begin_wizard','confirm_wizard_deactivation'].includes(task.action?.verb)))
      return waitForMasks(observed,()=>readUi(false,false,false),ownedLoadingMask);
    return observed;
  };

  const sameWizardOwner=(before,fresh)=>fresh.authenticated && fresh.origin===before.origin && fresh.loginom_build===before.loginom_build
    && same(fresh.workflow_ref,before.workflow_ref) && same(fresh.package_identity,before.package_identity)
    && same(fresh.active_identity,before.active_identity) && fresh.active_tab_ref===before.active_tab_ref
    && fresh.dom_epoch.document===before.dom_epoch.document && fresh.wizard.status==='observed'
    && fresh.wizard.root_ref===before.wizard.root_ref && same(fresh.wizard.owner_context,before.wizard.owner_context)
    && same(fresh.prepared_node_context,before.prepared_node_context);

  const settleWizardDialog=async(before,fresh,effectObserved)=>{
    const dialog=fresh.ui.dialogs[0],root=before.wizard;
    const ownerMask=mask=>mask.ref===root.root_ref && mask.target_tid===root.root_tid && !mask.dialog_ref;
    if(!wizardReadback || !dialog || (wizardReadback.dialogRef && wizardReadback.dialogRef!==dialog.ref)
      || fresh.ui.dialogs.length!==1 || before.ui.dialogs.some(d=>d.ref===dialog.ref)
      || !wizardMessageObservations.has(fresh) || fresh.ui.masks.length!==1
      || fresh.ui.masks[0].kind!=='modal_background' || !ownerMask(fresh.ui.masks[0]))return fresh;
    const waiting=sample=>{
      const {dialogs,masks}=sample.ui;
      return (dialogs.length>0 || masks.length>0) && dialogs.length<=1 && masks.length<=1
        && dialogs.every(d=>d.ref===dialog.ref)
        && masks.every(m=>ownerMask(m) && m.kind===(dialogs.length?'modal_background':'busy'))
        && sameWizardOwner(before,sample) && effectObserved(sample);
    };
    if(!waiting(fresh))return fresh;
    // Observe the proved effect under the same owner. The overlay grants no gesture.
    wizardReadback.dialogRef=dialog.ref;
    wizardReadback.waitingForDialog=true;
    while(waiting(fresh)) {
      await page.waitForTimeout(Math.min(250,timeout()));
      timeout();
      fresh=await readUi(false,false,false);
      timeout();
      if(!sameWizardOwner(before,fresh))fail('WIZARD_CONTEXT_CHANGED','Wizard owner changed during post-gesture readback');
    }
    wizardReadback.waitingForDialog=false;
    return fresh;
  };

  const wizardFieldMatches=(fresh,before,text)=>{
    const field=fresh.ui.elements.find(e=>e.ref===before.ref);
    return field && same(field.identity,before.identity) && same(field.wizard_field,before.wizard_field)
      && !field.value_truncated && field.value===text;
  };

  const locatorFor = (identity, graph) => {
    if (!identity || !Array.isArray(identity.path) || identity.path.some(index => !Number.isInteger(index) || index < 0) || identity.path.length > 64) fail('UI_REFERENCE_INVALID', 'Observed control identity is invalid');
    const escaped = JSON.stringify(identity.anchor_tid).replaceAll('\u2028', '\\2028 ').replaceAll('\u2029', '\\2029 ');
    const anchor = identity.anchor_tid === null ? 'html' : `[data-tid=${escaped}]`;
    const selector=anchor + identity.path.map(index => ` > :nth-child(${index + 1})`).join('');
    return graph?page.locator('[data-tid='+JSON.stringify(graph.container_tid)+']').locator(selector):page.locator(selector);
  };
  const checkedHandle = async (before, current, verb = task.action.verb) => {
    const referenceChecks={present:!!current,identity_matches:!!current&&same(before.identity,current.identity),
      signature_matches:!!current&&same(before.signature,current.signature),action_allowed:!!current&&current.allowed_actions.includes(verb)};
    if(!Object.values(referenceChecks).every(Boolean))record('ui_reference_precondition_refused',{checks:referenceChecks});
    if (!Object.values(referenceChecks).every(Boolean)
      || task.action.verb==='replace_expression' && !same(before.calculator_editor,current.calculator_editor)
      || verb==='set_wizard_field' && !same(before.wizard_field,current.wizard_field)
      || task.action.verb==='cancel_expression_parameters' && !same(before.expression_cancel,current.expression_cancel)
      || task.action.verb==='apply_expression_parameters' && !same(before.expression_apply,current.expression_apply)
      || ['apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(task.action.verb) && !same(before.column_close,current.column_close)
      || ['execute_graph_node','deactivate_graph_node'].includes(task.action.verb) && !same(before.graph_execution,current.graph_execution)
      || ['finish_wizard','execute_wizard'].includes(task.action.verb) && !same(before.wizard_finish,current.wizard_finish)
      || task.action.verb==='confirm_wizard_close' && !same(before.wizard_close_confirmation,current.wizard_close_confirmation)
      || ['open_wizard','begin_wizard'].includes(task.action.verb) && !same(before.wizard_open,current.wizard_open)
      || task.action.verb==='confirm_wizard_deactivation' && !same(before.wizard_deactivation_confirmation,current.wizard_deactivation_confirmation)
      || task.action.verb==='wizard_step' && !same(before.wizard_step,current.wizard_step)
      || task.action.verb==='select_wizard_option' && !same(before.wizard_combo,current.wizard_combo)) fail('UI_REFERENCE_STALE', 'The observed control changed; observe the workspace again');
    const observedGraph=task.snapshot.graph_identity;
    const scopedGraph=current.scope==='graph'&&observedGraph?.status==='observed'
      &&typeof observedGraph.native_prefix==='string'&&current.tid?.startsWith(observedGraph.native_prefix)
      &&current.identity.anchor_tid?.startsWith(observedGraph.native_prefix)?observedGraph:null;
    // An observation of one window does not see a hidden window of the same name (the preview of the scenario around a
    // submodel). The reference below still proves the element.
    const named = locatorFor(current.identity,scopedGraph), locator = await named.count() > 1 ? named.filter({visible:true}) : named;
    if (await locator.count() !== 1) fail('UI_REFERENCE_STALE', 'Observed control is no longer unique');
    const handle = await locator.elementHandle({ timeout: timeout() });
    if (!handle) fail('UI_REFERENCE_STALE', 'Observed control is detached');
    handles.push(handle);
    const graphPrefix = task.snapshot.graph_identity?.status==='observed'?task.snapshot.graph_identity.native_prefix:null;
    const graphBody = graphPrefix && current.scope==='graph' && current.tid?.startsWith(graphPrefix) ? current.tid.slice(graphPrefix.length) : null;
    // A caption with '|' is proved a link by the observation's own exact split (D12).
    const isGraphLink = graphBody !== null && (/^[^|]+\|Output_[^;|]+\|[^|]+\|Input_[^;|]+$/.test(graphBody)
      || (task.snapshot.links ?? []).includes(current.tid));
    const valid = await handle.evaluate((element, expected) => {
      const ids=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')]?.ids;
      if(!element.isConnected||ids?.get(element)!==expected.ref)return false;
      if(expected.container_ref){let parent=element.parentElement;while(parent&&ids.get(parent)!==expected.container_ref)parent=parent.parentElement;if(!parent)return false;}
      return true;
    }, {ref:current.ref,container_ref:scopedGraph?.container_ref});
    // Playwright treats zero-height/width SVG geometry as invisible even when
    // the stroke is painted. Links use the same style check as observation and
    // must still prove ownership of a painted hit point below.
    if (!valid || (!isGraphLink && !(await handle.isVisible())) || !(await handle.isEnabled())) fail('UI_REFERENCE_STALE', 'Observed control is detached, hidden, disabled, or replaced');
    // Chromium's Playwright boundingBox() and DOM getBoundingClientRect() can
    // disagree on SVG groups. Compare two reads of the same DOM geometry, then
    // dispatch the exact checked viewport point without another box conversion.
    const box = await handle.evaluate(element => {
      const rect = element.getBoundingClientRect();
      let stylesVisible = true;
      for (let parent = element; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0' || parent.getAttribute('hidden') !== null) stylesVisible = false;
      }
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, styles_visible: stylesVisible };
    }), viewport = page.viewportSize();
    const validExtents = box && (isGraphLink ? box.width >= 0 && box.height >= 0 && (box.width > 0 || box.height > 0) : box.width > 0 && box.height > 0);
    if (!box?.styles_visible || !validExtents || ['x', 'y', 'width', 'height'].some(key => !Number.isFinite(box[key])
      || Math.abs(box[key] - current.bounding_box[key]) > 0.75)) fail('UI_REFERENCE_STALE', 'Observed control geometry changed');
    // Buffered rows and graph controls can be clipped or covered at their centre, a wizard input by a hint.
    // Hit-test and dispatch the same freshly observed point, including body selection.
    const formatCell = current.date_time_cell?.role==='format_cell';
    const point = (formatCell || current.process_row || current.output_column || current.reform_column || current.import_definition_cell || current.storage_entry || current.viewer_card || current.wizard_open || current.wizard_field || current.kind==='port'&&current.scope==='graph' || current.graph_node?.part==='visualizers' || current.graph_node?.part==='body'&&verb==='click') && current.interaction?.state==='point_observed'
      ? current.interaction.point : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (!isGraphLink && viewport && (point.x < 0 || point.y < 0 || point.x >= viewport.width || point.y >= viewport.height)) fail('UI_REFERENCE_OFFSCREEN', 'Observed control is outside the viewport');
    // A hint over the middle hides it for as long as the pointer rests, and the control still has the free point that was observed.
    const beside = !isGraphLink && verb!=='drag' && current.interaction?.state==='point_observed' ? current.interaction.point : null;
    const hit = await handle.evaluate((element, { point, beside, viewport, isGraphLink, formatCell }) => {
      let checked = 0;
      const ownsPoint = candidate => {
        if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y) || candidate.x < 0 || candidate.y < 0
          || (viewport && (candidate.x >= viewport.width || candidate.y >= viewport.height))) return false;
        checked++;
        const target = document.elementFromPoint(candidate.x, candidate.y);
        return (target === element || element.contains(target)) && !(formatCell && target?.closest?.('img.x-grid-checkcolumn'));
      };
      if (ownsPoint(point)) return { point, source: 'box_center', candidates_checked: checked };
      if (beside && ownsPoint(beside)) {
        // Beside its middle a cell can hold a control of its own; a button is one control all over.
        const inner = document.elementFromPoint(beside.x, beside.y).closest('[data-tid],a,button,input,img');
        if (element.matches('a,button') || !inner || inner === element || !element.contains(inner)) return { point: beside, source: 'observed_point', candidates_checked: checked };
      }
      if (!isGraphLink) return null;
      // A bent SVG link can have empty space at its rectangle center. Sample
      // only its actual geometry, transformed into the current viewport. These
      // are bounded read-only hit tests; exactly one verified point is clicked.
      const shapes = [element, ...element.querySelectorAll('path,polyline,line,polygon,rect,circle,ellipse')].slice(0, 16);
      const fractions = [0.5, 0.25, 0.75, 0.125, 0.375, 0.625, 0.875, 0.0625, 0.9375];
      for (const shape of shapes) {
        if (typeof shape.getTotalLength !== 'function' || typeof shape.getPointAtLength !== 'function' || typeof shape.getScreenCTM !== 'function') continue;
        try {
          const length = shape.getTotalLength(), matrix = shape.getScreenCTM();
          if (!Number.isFinite(length) || length <= 0 || !matrix || ['a', 'b', 'c', 'd', 'e', 'f'].some(key => !Number.isFinite(matrix[key]))) continue;
          for (const fraction of fractions) {
            const local = shape.getPointAtLength(length * fraction);
            if (!local || !Number.isFinite(local.x) || !Number.isFinite(local.y)) continue;
            const candidate = { x: matrix.a * local.x + matrix.c * local.y + matrix.e,
              y: matrix.b * local.x + matrix.d * local.y + matrix.f };
            if (ownsPoint(candidate)) return { point: candidate, source: 'svg_geometry', candidates_checked: checked };
          }
        } catch { /* Detached or malformed SVG geometry is never a click target. */ }
      }
      return null;
    }, { point, beside, viewport, isGraphLink, formatCell });
    if (!hit) {
      if(!effectPossible&&task.snapshot?.wizard?.status==='observed') {
        const waits=trace.filter(e=>e.event==='ui_mask_wait_started').length;
        await readUi();
        if(trace.filter(e=>e.event==='ui_mask_wait_started').length>waits)
          fail('UI_EPOCH_CHANGED','The owned loading mask settled before the gesture; refresh the same target and intent');
      }
      fail('UI_REFERENCE_OBSCURED', 'The observed control has no verified visible interaction point');
    }
    if (isGraphLink) record('ui_link_hit_point', { ref: current.ref, source: hit.source, candidates_checked: hit.candidates_checked, point: hit.point });
    return { handle, point: hit.point };
  };
  const readEpoch=()=>page.evaluate(() => {
    const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
    if (!state?.observer) return null;
    state.captureMutations(state.observer.takeRecords());
    return {document:state.epoch,revision:state.revision};
  });
  // Before the gesture, a browser failure without a code while the document moved is the control being re-rendered
  // (Loginom redraws the graph after a wizard closes). It applied nothing: ask for a fresh observation. If the
  // document did not move the failure stays unexplained and is reported as it was.
  const documentMovedDuring=async(current,check)=>{
    try{return await check();}
    catch(error){
      if(error?.code)throw error;
      const epoch=await readEpoch().catch(()=>null);
      if(epoch&&!same(current.dom_epoch,epoch)){
        record('ui_document_moved_during_checks',{detail:uncodedFailure(error)});
        fail('UI_EPOCH_CHANGED','The document changed while checking the target; observe again');
      }
      throw error;
    }
  };
  const sameFieldContext=(before,fresh)=>fresh.authenticated && fresh.origin===before.origin && fresh.loginom_build===before.loginom_build
    && fresh.active_tab_ref===before.active_tab_ref && fresh.dom_epoch.document===before.dom_epoch.document
    && same(fresh.workflow_ref,before.workflow_ref) && same(fresh.package_identity,before.package_identity)
    && same(fresh.active_identity,before.active_identity) && same(fresh.prepared_node_context,before.prepared_node_context)
    && same(fresh.ui.dialogs,before.ui.dialogs) && same(fresh.ui.masks,before.ui.masks);

  const retainedGesture=page[Symbol.for('loginom-dock.retained-step-gesture.v1')];
  const checkRetainedGesture=async()=>{
    const checked=await retainedGesture();
    if(checked!==true)
      fail(checked==='RETAINED_DRAFT_CHANGED'?checked:'RETAINED_STEP_CHANGED',
        'The checked Loginom window or draft changed before continuation');
  };
  const clickAt=async (target,clickCount,button='left')=>{
    timeout();mouseHeld=true;mouseButton=button;
    if(Object.hasOwn(wizardReadbackErrors,task.action.verb)) {
      const started=Date.now();
      wizardReadback={started,deadline:started+20000,reads:0,mask_present:null,dialog_present:null};
    }
    await page.mouse.click(target.point.x,target.point.y,{clickCount,button});
    mouseHeld=false;
    if(task.action.verb==='show_process_node')processShowCompleted=true;
  };

  const writeWizardField=async(current,before,text,target)=>{
    const first=target.handle;
    const exportCombo=before.wizard_field.scope==='export_format' && current.ui.elements.find(item=>
      item.wizard_combo?.kind==='picker' && item.wizard_combo.field.owner_ref===before.wizard_field.owner_ref
      && item.wizard_combo.field.input_ref===before.ref);
    const stillOwned=async()=>{
      const fresh=await readUi(),field=fresh.ui.elements.find(item=>item.ref===before.ref);
      return fresh.authenticated && fresh.origin===current.origin && fresh.loginom_build===current.loginom_build
        &&(task.action.verb!=='set_wizard_fields'||sameFieldContext(current,fresh))
        && same(fresh.workflow_ref,current.workflow_ref) && same(fresh.package_identity,current.package_identity)
        && same(fresh.active_identity,current.active_identity) && same(fresh.wizard,current.wizard)
        && same(fresh.ui.dialogs,current.ui.dialogs) && same(fresh.ui.masks,current.ui.masks)
        && field?.allowed_actions.includes('set_wizard_field') && same(field.wizard_field,before.wizard_field)
        && field.value===before.value && await first.evaluate(element=>document.activeElement===element);
    };
    await clickAt(target,1);
    if(!await stillOwned())fail('WIZARD_FIELD_CHANGED','Wizard field changed while receiving focus; inspect before retry');
    await first.press('ControlOrMeta+A',{timeout:timeout()});
    if(!await stillOwned())fail('WIZARD_FIELD_CHANGED','Wizard field changed before replacement; inspect before retry');
    timeout();
    // Prefix keyups can highlight a preset that Tab would then select.
    if(text && exportCombo)await page.keyboard.insertText(text);
    else if(text)await page.keyboard.type(text,{delay:0});
    else await first.press('Backspace',{timeout:timeout()});
    if(['expression_parameter','output_column','reform_column','import_format','export_format'].includes(before.wizard_field.scope)) {
      if(!await first.evaluate(element=>document.activeElement===element))fail('WIZARD_FIELD_CHANGED','Wizard field lost focus before edit completion');
      if(exportCombo) {
        // Loginom may keep a hidden stale list with the same test ID.
        const list=page.locator('[data-tid='+JSON.stringify(exportCombo.tid.replace(/;trg_picker$/,';boundlist'))+']').filter({visible:true});
        if(await list.count()) {
          await first.press('Escape',{timeout:timeout()});
          if(await list.count())fail('WIZARD_FIELD_CHANGED','Wizard field list stayed open before edit completion');
          if(!await first.evaluate(element=>document.activeElement===element))
            fail('WIZARD_FIELD_CHANGED','Wizard field lost focus before edit completion');
        }
      }
      // Loginom updates a linked display label on input completion.
      // Commit the draft input before reading coupled parameter values.
      await first.press('Tab',{timeout:timeout()});
    }
  };

  const applyWizardFields=async(initial,targets)=>{
    const edits=task.action.fields.map(({ref,text})=>({text,input:initial.ui.elements.find(e=>e.ref===ref)}));
    const scope=edits[0].input.wizard_field.scope,importFormat=scope==='import_format';
    const fieldsOf=w=>importFormat?w.settings?.fields:w.column_parameters?.fields;
    const expected=JSON.parse(JSON.stringify(initial.wizard));
    const applies=(field,text)=>Object.assign(field,{value:text,value_length_utf16:text.length,truncated:false});
    const requireDraft=(fresh,completed,verifyValues=false)=>{
      if(!sameFieldContext(initial,fresh))fail('WIZARD_CONTEXT_CHANGED','Wizard owner, package or blockers changed during field apply');
      if(importFormat)expected.import_columns=fresh.wizard.import_columns;
      const fields=fieldsOf(expected),actual=fieldsOf(fresh.wizard),page=JSON.parse(JSON.stringify(fresh.wizard));
      // A name change may update the still-linked label before its own edit.
      if(!importFormat&&completed===1&&fieldsOf(initial.wizard).label.value===fieldsOf(initial.wizard).name.value
        &&actual?.label?.value===fields.name.value)applies(fields.label,fields.name.value);
      for(const {input,text} of edits.slice(0,completed)){
        const name=input.wizard_field.name,after=fresh.ui.elements.find(e=>e.ref===input.ref);
        const verifyValue=verifyValues||importFormat&&name==='delimiter';
        if(!after||!same(after.identity,input.identity)||!same(after.wizard_field,input.wizard_field)
          ||verifyValue&&(actual?.[name]?.value!==text||after.value!==text||after.value_truncated))
          fail('WIZARD_FIELD_NOT_CONFIRMED','Wizard draft value was not confirmed: '+name);
        // The next write still needs a fresh binding. During that preflight,
        // draft values already written are checked together at the end.
        if(!verifyValue&&actual?.[name])applies(fieldsOf(page)[name],fields[name].value);
      }
      if(!same(expected,page))fail('WIZARD_CONTEXT_CHANGED','Wizard page or unrelated settings changed during field apply');
    };
    const settleDraft=(fresh,completed)=>settleWizardDialog(initial,fresh,s=>s.wizard.stage===initial.wizard.stage
      && edits.slice(0,completed).every(({input,text})=>wizardFieldMatches(s,input,text)));
    const settlePreview=async completed=>{
      // A repaint or late loading mask restarts the same quiet window.
      let epoch=await readEpoch(),stable=0;
      for(;;){
        if(epoch?.document!==initial.dom_epoch.document||!same(await boundNode(),initial.prepared_node_context))
          fail('WIZARD_CONTEXT_CHANGED','Import wizard owner changed during preview settlement');
        await page.waitForTimeout(Math.min(100,timeout()));
        const next=await readEpoch();
        stable=same(epoch,next)?stable+1:0;
        epoch=next;
        if(stable<2)continue;
        const observed=await settleDraft(await readUi(),completed);
        if(!sameFieldContext(initial,observed)||same(epoch,observed.dom_epoch))return observed;
        epoch=observed.dom_epoch;stable=0;
      }
    };
    const first=edits[0];
    const delimiterChanged=importFormat&&first.input.wizard_field.name==='delimiter'&&first.input.value!==first.text;
    const prepareNext=async(input,text,name,index)=>{
      for(let attempt=0;;attempt++){
        const fresh=index===1&&attempt===0&&delimiterChanged?await settlePreview(index):await settleDraft(await readUi(),index);
        requireDraft(fresh,index,attempt>0);
        const before=fresh.ui.elements.find(e=>e.ref===input.ref);
        if(!before||!same(before.identity,input.identity)||!same(before.wizard_field,input.wizard_field))
          fail('WIZARD_FIELD_CHANGED','The observed wizard input changed: '+name);
        // requireDraft has already checked every pending value, including
        // a label the vendor updated to the new name while still linked.
        const value=fieldsOf(expected)[name].value;
        const signature=value===input.value?input.signature:
          {...input.signature,value,value_length_utf16:value.length,value_truncated:false};
        const target=await checkedHandle({...input,signature},before,'set_wizard_field');
        if(before.value===text)return {fresh,before};
        if(!same(await boundNode(),fresh.prepared_node_context))
          fail('PREPARED_NODE_CONTEXT_CHANGED','Wizard owner changed while checking field: '+name);
        const epoch=await readEpoch();
        if(same(epoch,fresh.dom_epoch))return {fresh,before,target};
        if(attempt>=2||epoch?.document!==fresh.dom_epoch.document)
          fail('UI_EPOCH_CHANGED','Wizard changed while checking field: '+name);
        // Preview may repaint during hit-testing. Rebind only this pending
        // write after a full owner and draft check. Previous writes stay issued.
        record('wizard_field_preflight_refreshed',{field:name,attempt:attempt+1});
        await page.waitForTimeout(Math.min(100,timeout()));
      }
    };
    for(const [index,{input,text}] of edits.entries()){
      const name=input.wizard_field.name;
      const {fresh,before,target}=index?await prepareNext(input,text,name,index):{fresh:initial,before:input,target:targets[0]};
      if(before.value!==text){
        if(retainedGesture&&!effectPossible)await checkRetainedGesture();
        timeout();phase='applying';effectPossible=true;
        await writeWizardField(fresh,before,text,target);
        record('ui_gesture_applied',{verb:task.action.verb,field:name});
      }
      applies(fieldsOf(expected)[name],text);
    }
    phase='observing';
    let observed;
    if(importFormat&&effectPossible){
      observed=await settlePreview(edits.length);
      if(sameFieldContext(initial,observed))record('import_format_input_settled',{settings_applied:false});
    }else observed=await settleDraft(await readUi(),edits.length);
    requireDraft(observed,edits.length,true);
    record('wizard_fields_verified',{fields:edits.map(e=>e.input.wizard_field.name),settings_applied:false});
    timeout();phase='completed';
    return result('SUCCEEDED',{...observed,gesture_applied:effectPossible,verification_required:true});
  };

  return (async () => {
    let outcome, cleanupComplete = true, refreshedAfterCleanup = false, wizardReadbackRefused = false;
    record('ui_observation_started');
    try {
      const current = await readUi();
      if (task.mode === 'observe') {
        phase = 'observed';
        outcome = result('SUCCEEDED', current);
      } else action: {
        phase = 'preconditions';
        const fieldBatch=task.action.verb==='set_wizard_fields';
        if(trace.some(e=>e.event==='ui_mask_wait_started'))
          fail('UI_EPOCH_CHANGED','The owned loading mask settled before the gesture; refresh the same target and intent');
        if (!task.snapshot || !same(task.snapshot.origin, current.origin) || current.origin !== task.expected_origin
          || current.loginom_build !== task.expected_build || !same(task.snapshot.loginom_build, current.loginom_build)
          || !same(task.snapshot.workflow_ref, current.workflow_ref)) fail('UI_CONTEXT_CHANGED', 'Origin, build, or active workspace changed; observe the workspace again');
        if (!current.authenticated) fail('LOGIN_REQUIRED', 'Loginom authentication is required before changing the workspace');
        if (!same(task.snapshot.dom_epoch, current.dom_epoch)) fail('UI_EPOCH_CHANGED', 'The document changed since this observation; observe again even if its visible state looks unchanged');
        if (!same(current.ui.dialogs.map(item => item.ref), task.snapshot.ui.dialogs.map(item => item.ref))) fail('UI_CONTEXT_CHANGED', 'The visible dialog changed; observe the workspace again');
        if(task.node_error_toast_observation===true){
          const checks={prepared_node:!!task.prepared_node_context,close_verb:task.action.verb==='click',
            close_tid:current.ui.elements.find(e=>e.ref===task.action.ref)?.tid==='toast;p.h;close',dialog_unique:current.ui.dialogs.length===1,
            error_template:!!current.ui.dialogs[0]?.error_toast,
            same_error:same(current.ui.dialogs[0]?.error_toast,task.snapshot.ui.dialogs[0]?.error_toast),
            same_node:same(current.prepared_node_context,task.snapshot.prepared_node_context)};
          if(Object.values(checks).some(ok=>!ok)){
            record('node_error_toast_close_refused',{checks,failed_conditions:Object.keys(checks).filter(k=>!checks[k]),
              observation:current,expected:task.snapshot});
            fail('UI_CONTEXT_CHANGED','The proved node error toast changed before its close');
          }
        }
        if(task.action.verb==='confirm_wizard_deactivation') {
          const binding=task.snapshot.node_wizard_confirmation,n=current.prepared_node_context;
          if(binding?.kind!=='deactivation'||n?.verified!==true||n.surface!=='graph'||n.tid!==binding.graph_tid
            ||!['document_id','workflow_id','node_id'].every(k=>n[k]===binding.node?.[k])
            ||current.wizard_pending_owner?.status!=='observed'
            ||!(current.wizard_pending_owner.node?.tid===binding.opening.workflow_path.at(-1)?.tid+'>'+binding.opening.node.node_label
              ||typeof n.pending_wizard_node?.tid==='string'&&n.pending_wizard_node.tid===current.wizard_pending_owner.node?.tid
                &&n.pending_wizard_node.label===current.wizard_pending_owner.node?.label)
            ||!(same(current.wizard_pending_owner.path.slice(0,-2).map(({tid,label})=>({tid,label})),binding.opening.workflow_path)
              ||typeof n.pending_wizard_node?.tid==='string'
                &&same(current.wizard_pending_owner.path.map(({tid,label})=>({tid,label})),[...binding.opening.workflow_path,n.pending_wizard_node]))
            ||current.ui.dialogs.length!==1||!Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'}).every(([name,label])=>
              current.ui.elements.filter(e=>e.tid?.replace(/^msgbox-\d+;/,'msgbox;')==='msgbox;tlb;'+name&&e.label===label
                &&e.signature?.dialog_ref===current.ui.dialogs[0].ref&&e.allowed_actions.includes('click')).length===1))
            fail('WIZARD_DEACTIVATION_CONTEXT_CHANGED','The exact prepared node deactivation confirmation is unavailable');
        }
        if(fieldBatch&&!sameFieldContext(task.snapshot,current))
          fail('WIZARD_CONTEXT_CHANGED','Wizard owner, package or blockers changed before field apply');
        if((fieldBatch||['set_wizard_field','wizard_step','select_wizard_option','apply_expression_parameters','cancel_expression_parameters','open_wizard','begin_wizard','confirm_wizard_deactivation','finish_wizard','execute_wizard','confirm_wizard_close','apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(task.action.verb)) && (!same(task.snapshot.wizard,current.wizard)
          || !same(task.snapshot.active_identity,current.active_identity) || !same(task.snapshot.package_identity,current.package_identity)))
          fail('WIZARD_CONTEXT_CHANGED','Wizard settings or package changed; observe again');
        const refs = fieldBatch?task.action.fields.map(f=>f.ref):
          task.action.verb === 'drag' ? [task.action.source_ref, task.action.target_ref] : [task.action.ref];
        if(refs.some(ref=>current.ui.elements.some(e=>e.ref===ref && ['graph','graph_editor'].includes(e.scope)))
          && !same(task.snapshot.graph_identity,current.graph_identity))fail('UI_CONTEXT_CHANGED','The graph container or native namespace changed; observe again');
        if (current.ui.masks.length) {
          const foreground = current.ui.dialogs.reduce((top, dialog) => !top || dialog.z_index >= top.z_index ? dialog : top, null);
          const targetsForeground = foreground && refs.every(ref => {
            const element=current.ui.elements.find(element=>element.ref===ref);
            return element?.signature.dialog_ref===foreground.ref || task.action.verb==='select_wizard_option'
              && element?.wizard_combo?.kind==='option' && ['expression_parameter','output_column','reform_column'].includes(element.wizard_combo.field.scope)
              && element.wizard_combo.field.parameter_root_ref===foreground.ref;
          });
          const dialogBlocked = !foreground || current.ui.masks.some(mask => mask.dialog_ref === foreground.ref || mask.kind !== 'modal_background');
          // A modal confirmation intentionally masks the workspace behind it.
          // Only its own controls or a bound parameter option can proceed; the hit point is
          // still checked below, so a mask over the button cannot be bypassed.
          if (!targetsForeground || dialogBlocked) fail('UI_MASKED', 'The workspace is masked; only an unblocked foreground dialog can be changed');
        }
        const targets = [];
        for (const ref of refs) {
          const before = task.snapshot.ui.elements.find(element => element.ref === ref);
          const item = current.ui.elements.find(element => element.ref === ref);
          if (!before) fail('UI_REFERENCE_INVALID', 'Action reference is absent from the supplied observation');
          targets.push(await documentMovedDuring(current,()=>checkedHandle(before,item,fieldBatch?'set_wizard_field':task.action.verb)));
        }
        const nodeBeforeGesture=await documentMovedDuring(current,boundNode);
        if(nodeBeforeGesture && !same(current.prepared_node_context,nodeBeforeGesture)) {
          record('prepared_node_context_changed_before_gesture',{before:current.prepared_node_context,after:nodeBeforeGesture});
          fail('PREPARED_NODE_CONTEXT_CHANGED','The node surface changed before the gesture');
        }
        if(['execute_graph_node','deactivate_graph_node'].includes(task.action.verb)) {
          const launch=await readUi(),before=current.ui.elements.find(e=>e.ref===task.action.ref),after=launch.ui.elements.find(e=>e.ref===task.action.ref);
          if(!before?.graph_execution||!after?.allowed_actions.includes(task.action.verb)||!same(before.graph_execution,after.graph_execution))
            fail('GRAPH_EXECUTION_CONTEXT_CHANGED','The selected node or launch button changed before execution');
        }
        if(task.action.verb==='show_process_node'&&task.prepared_node_context&&captureProcessFocus){
          const process=current.ui.elements.find(e=>e.ref===task.action.ref)?.process_menu?.process;
          if(process){processFocusTicket=await captureProcessFocus(page,{binding:task.prepared_node_context,process,origin:task.expected_origin,build:task.expected_build});handles.push(processFocusTicket);}
        }
        const epochBeforeGesture = await readEpoch();
        if (!same(current.dom_epoch,epochBeforeGesture)) fail('UI_EPOCH_CHANGED','The document changed while checking the target; observe again');
        record('ui_preconditions_verified', { verb: task.action.verb, refs });
        if(fieldBatch){outcome=await applyWizardFields(current,targets);break action;}
        if(retainedGesture)await checkRetainedGesture();
        const binding=task.prepared_node_context;
        if(schemaEvent&&binding&&(task.schema_launch||['finish_wizard','execute_wizard','deactivate_graph_node'].includes(task.action.verb))){
          const scope={documentId:binding.document_id,origin:task.expected_origin,build:task.expected_build};
          if(task.schema_launch){
            schemaLaunch={...scope,binding,operationId:task.operation_id};
            await page.evaluate(schemaEvent,{...schemaLaunch,...task.schema_launch,kind:'launch',startedAt:Date.now()}).catch(()=>false);
          }else await page.evaluate(schemaEvent,{...scope,kind:'settings',nodeId:binding.node.node_id}).catch(()=>false);
        }
        timeout();phase = 'applying'; effectPossible = true;
        const first = targets[0].handle;
        const clickTarget=(clickCount,button)=>clickAt(targets[0],clickCount,button);
        if (task.action.verb === 'click' || ['execute_graph_node', 'deactivate_graph_node','wizard_step','select_wizard_option','apply_expression_parameters','cancel_expression_parameters','open_wizard','begin_wizard','confirm_wizard_deactivation','finish_wizard','execute_wizard','confirm_wizard_close','show_process_node','cancel_process','open_node_views','apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(task.action.verb)) await clickTarget(1);
        else if (task.action.verb === 'double_click' || task.action.verb === 'enter_table') await clickTarget(2);
        else if (task.action.verb === 'right_click') await clickTarget(1, 'right');
        else if (task.action.verb === 'press') await first.press(task.action.key, { timeout: timeout() });
        else if (task.action.verb === 'set_checked') {
          const before=current.ui.elements.find(item=>item.ref===task.action.ref).check_state;
          if (before.checked===task.action.checked && !before.indeterminate) {
            effectPossible=false;record('ui_state_already_satisfied',{verb:task.action.verb,checked:task.action.checked});
          } else { await clickTarget(1); await page.waitForTimeout(50); }
        }
        else if(task.action.verb==='scroll_horizontal') {
          const expected=current.ui.elements.find(item=>item.ref===task.action.ref).horizontal_scroll;
          const moved=await first.evaluate((element,{expected,delta})=>{
            const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
            for(let parent=element,depth=0;parent && parent!==document.body && depth<64;parent=parent.parentElement,depth++) {
              if(!(parent.scrollWidth>parent.clientWidth)||!['auto','scroll'].includes(getComputedStyle(parent).overflowX))continue;
              if(state?.ids.get(parent)!==expected.ref||parent.scrollLeft!==expected.left
                ||parent.scrollWidth-parent.clientWidth!==expected.max_left)return null;
              const to=Math.max(0,Math.min(expected.max_left,expected.left+delta));if(to===expected.left)return null;
              parent.scrollLeft=to;
              return {from:expected.left,to:parent.scrollLeft,owner_ref:expected.ref,axis:'horizontal'};
            }
            return null;
          },{expected,delta:task.action.delta_x});
          if(!moved){effectPossible=false;fail('UI_SCROLL_UNAVAILABLE','Horizontal scroll owner changed or its boundary was reached; observe again');}
          record('ui_scroll_applied',moved);
        }
        else if (task.action.verb === 'scroll') {
          const expected=current.ui.elements.find(item=>item.ref===task.action.ref).scroll;
          const moved=await first.evaluate((element,{expected,delta})=>{
            const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
            for (let parent=element,depth=0;parent && parent!==document.body && depth<64;parent=parent.parentElement,depth++) {
              if (!(parent.scrollHeight>parent.clientHeight) || !['auto','scroll'].includes(getComputedStyle(parent).overflowY)) continue;
              if (state?.ids.get(parent)!==expected.ref || parent.scrollTop!==expected.top || parent.scrollHeight-parent.clientHeight!==expected.max_top) return null;
              const target=Math.max(0,Math.min(expected.max_top,expected.top+delta));
              if (target===expected.top) return null;
              parent.scrollTop=target;
              return {from:expected.top,to:parent.scrollTop,owner_ref:expected.ref};
            }
            return null;
          },{expected,delta:task.action.delta_y});
          if (!moved) { effectPossible=false; fail('UI_SCROLL_UNAVAILABLE','Scroll owner changed or its boundary was reached; observe again'); }
          record('ui_scroll_applied',moved);
          await page.waitForTimeout(50);
          // LAB-1872: Files buffered rows take the viewport after the scroll
          // event, so the post-scroll read saw them covered by their grid
          // (point_not_observed). Only a Files grid scroll waits, at most 1 s
          // within this action's deadline, until one of its own in-view rows is
          // hit-testable; its observation can then issue the next gesture.
          // Unsettled rows keep the previous observation; callers re-read.
          const prefix=task.snapshot?.workflow_ref?.prefix;
          if(prefix&&task.snapshot.file_storage?.status==='observed'
            &&task.snapshot.observation_root?.identity?.anchor_tid===prefix+';FileStorageForm;pnlFileStorage;tbl'
            &&current.ui.elements.find(item=>item.ref===task.action.ref)?.tid?.startsWith(prefix+';FileStorageForm;colName_')){
            const waitStart=Date.now(),until=Math.min(waitStart+1000,deadline);let settled=false;
            for(;;){
              settled=await page.evaluate(({rows,owner})=>{
                const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
                const width=globalThis.innerWidth??document.documentElement.clientWidth,height=globalThis.innerHeight??document.documentElement.clientHeight;
                for(const row of document.querySelectorAll('[data-tid^='+JSON.stringify(rows)+']')){
                  let parent=row.parentElement;
                  for(let depth=0;parent&&parent!==document.body&&depth<64;parent=parent.parentElement,depth++)
                    if(parent.scrollHeight>parent.clientHeight&&['auto','scroll'].includes(getComputedStyle(parent).overflowY))break;
                  if(!parent||state?.ids.get(parent)!==owner)continue;
                  const box=row.getBoundingClientRect(),view=parent.getBoundingClientRect();
                  const left=Math.max(box.x,view.x,0),right=Math.min(box.x+box.width,view.x+view.width,width);
                  const top=Math.max(box.y,view.y,0),bottom=Math.min(box.y+box.height,view.y+view.height,height);
                  if(right-left<1||bottom-top<1)continue;
                  const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
                  if(hit&&(hit===row||row.contains(hit)))return true;
                }
                return false;
              },{rows:prefix+';FileStorageForm;colName_',owner:expected.ref});
              if(settled||Date.now()+50>until)break;
              await page.waitForTimeout(50);
            }
            record('ui_storage_rows_settled',{settled,waited_ms:Date.now()-waitStart});
          }
        }
        else if (task.action.verb === 'replace_expression') {
          const before=current.ui.elements.find(item=>item.ref===task.action.ref).calculator_editor;
          const ownsFocus=async(expectedText=before.document.text)=>{
            const fresh=await readUi(),found=fresh.ui.elements.find(item=>item.ref===task.action.ref)?.calculator_editor;
            if(!fresh.authenticated || fresh.origin!==current.origin || !same(fresh.workflow_ref,current.workflow_ref)
              || !same(fresh.ui.masks,current.ui.masks) || !same(fresh.ui.dialogs,current.ui.dialogs)
              || !found || !['expression','javascript','python'].includes(found.mode) || found.document.text!==expectedText || !same(found.selected_expression,before.selected_expression)
              || !found.document.full_text_verified || !found.document.writable)return false;
            return first.evaluate((element,expected)=>{
            const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
            const wrappers=[...element.querySelectorAll('.CodeMirror')];
            if(wrappers.length!==1)return false;
            const wrapper=wrappers[0],cm=wrapper.CodeMirror,input=cm?.getInputField?.();
            return state?.ids.get(wrapper)===expected.wrapper_ref && state.ids.get(input)===expected.input_ref &&
              state.ids.get(cm?.getDoc?.())===expected.document_ref && document.activeElement===input && wrapper.contains(input);
          },before.document);};
          await clickTarget(1);
          if(!await ownsFocus())fail('EXPRESSION_FOCUS_CHANGED','The Calculator input did not receive focus');
          await page.keyboard.press('ControlOrMeta+A');
          if(!await ownsFocus())fail('EXPRESSION_FOCUS_CHANGED','The Calculator input lost focus before replacement');
          await page.keyboard.press('Backspace');
          if(!await ownsFocus(''))fail('EXPRESSION_FOCUS_CHANGED','The Calculator input lost focus or did not clear');
          timeout();if(task.action.text)await page.keyboard.insertText(task.action.text);
        }
        else if (task.action.verb === 'set_wizard_field') {
          const before=current.ui.elements.find(item=>item.ref===task.action.ref);
          if(before.value===task.action.text) {
            effectPossible=false;record('ui_state_already_satisfied',{verb:task.action.verb});
          } else await writeWizardField(current,before,task.action.text,targets[0]);
        }
        else if (task.action.verb === 'fill') {
          await clickTarget(1);
          const dateEditor=current.ui.elements.find(item=>item.ref===task.action.ref)?.date_time_cell;
          if(dateEditor?.role==='format_editor'){
            // Input events query the preset list and can expand a valid custom format.
            const applied=await first.evaluate((input,{text,recordId})=>{
              const suffix=';tbl;celleditor;FormatStrEditor;cbx';
              const owner=input.closest('[data-tid$="'+suffix+'"]');
              if(!owner||document.activeElement!==input||input.readOnly)return false;
              const gridTid=owner.getAttribute('data-tid').slice(0,-suffix.length);
              const panel=owner.closest('[data-tid='+JSON.stringify(gridTid)+']');
              const getCmp=id=>globalThis.Ext?.getCmp?.(id);
              const grid=panel&&getCmp(panel.id),combo=getCmp(owner.id);
              const editor=grid?.findPlugin?.('cellediting');
              const record=editor?.context?.record;
              if(grid?.el?.dom!==panel||editor?.editing!==true||editor.context.column?.dataIndex!=='DoString'
                ||!record?.isModel||String(record.internalId)!==recordId||record.data.Func!==18||record.data.ISO8601!==false
                ||combo?.el?.dom!==owner||combo.inputEl?.dom!==input||combo.forceSelection!==false||typeof combo.setValue!=='function')return false;
              combo.setValue(text);
              return input.value===text;
            },{text:task.action.text,recordId:dateEditor.record_id});
            if(!applied)fail('DATE_FORMAT_EDITOR_CHANGED','The native date format editor or its exact value changed');
          } else {
            await first.press('ControlOrMeta+A', { timeout: timeout() });
            if (!(await first.evaluate(element => document.activeElement === element))) fail('UI_FOCUS_CHANGED', 'The observed editor lost keyboard focus');
            timeout();
            // Transient rename editors need real keyboard input to update their model.
            if (task.action.text) await page.keyboard.type(task.action.text, { delay: 0 });
            else await first.press('Backspace', { timeout: timeout() });
          }
        } else if (task.action.verb === 'drag') {
          await page.mouse.move(targets[0].point.x, targets[0].point.y);
          timeout(); mouseHeld = true;
          await page.mouse.down();
          timeout();
          await page.mouse.move(targets[1].point.x, targets[1].point.y, { steps: 20 });
          await page.mouse.up(); mouseHeld = false;
          record('cleanup_completed', { resource: 'mouse' });
        } else fail('UI_ACTION_INVALID', 'Unsupported UI gesture');
        if (effectPossible) record('ui_gesture_applied', { verb: task.action.verb, ...(task.action.verb==='press'?{key:task.action.key}:{}) });
        phase = 'observing'; timeout();
        if(['apply_expression_parameters','cancel_expression_parameters','select_wizard_option','apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(task.action.verb))postActionRoot=current.wizard.root_ref;
        const exactDeactivation=fresh=>fresh.prepared_node_context?.verified===true
          &&fresh.prepared_node_context.surface==='graph'&&fresh.wizard?.status==='absent'
          &&current.prepared_node_context?.verified===true
          &&['document_id','workflow_id','node_id','tid'].every(k=>fresh.prepared_node_context[k]===current.prepared_node_context[k])
          &&fresh.ui.masks.every(m=>m.kind==='modal_background'&&m.target_tid===current.workflow_ref.prefix&&m.dialog_ref===null)
          &&fresh.ui.dialogs.length===1&&fresh.ui.elements.filter(e=>e.wizard_deactivation_confirmation
            &&/^msgbox(?:-\d+)?;tlb;yes$/.test(e.tid??'')&&e.allowed_actions.includes('confirm_wizard_deactivation')).length===1;
        const lifecycleContextMatches=(fresh,allowToasts=false)=>fresh.authenticated && fresh.origin===current.origin && fresh.loginom_build===current.loginom_build
          && same(fresh.workflow_ref,current.workflow_ref) && same(fresh.package_identity,current.package_identity)
          && fresh.active_tab_ref===current.active_tab_ref && !!current.active_tab_ref
          && !!current.dom_epoch?.document && fresh.dom_epoch?.document===current.dom_epoch.document
          && (fresh.ui.dialogs.length===0 || task.action.verb==='begin_wizard' && exactDeactivation(fresh)
            || allowToasts && fresh.ui.dialogs.every(d=>d.identity?.anchor_tid==='toast'));
        let staleOpeningRoots=0,transientToastReads=0,questionReads=0,lostLinksDeleted=false;
        // Loginom asks this after an input-port Done whose mapping still links
        // fields that no longer exist upstream. Deleting only those lost links
        // completes the same Done; the caller still verifies the mapping.
        const unionInputChange=task.variables_union_input_change===true&&task.action.verb==='wizard_step'
          &&task.action.expected_stage==='done'&&current.wizard.stage==='variables_column_union'
          &&current.ui.elements.find(e=>e.ref===task.action.ref)?.tid===current.wizard.root_tid+';btnNext'
          &&current.prepared_node_context?.verified===true&&!current.prepared_node_context.input_port&&!current.prepared_node_context.output_port;
        const deleteLostLinks=async fresh=>{
          const finish=current.ui.elements.find(e=>e.ref===task.action.ref)?.wizard_finish,dialog=fresh.ui.dialogs.length===1?fresh.ui.dialogs[0]:null;
          const owned=s=>lifecycleContextMatches({...s,ui:{...s.ui,dialogs:[]}})
            &&s.wizard.root_ref===current.wizard.root_ref&&same(s.wizard.input_port_context,current.wizard.input_port_context)
            &&s.ui.masks.every(m=>m.kind==='modal_background'&&m.dialog_ref===null&&m.target_tid===current.wizard.root_tid)
            &&(!unionInputChange||s.wizard.stage==='variables_column_union'&&s.wizard.owner_context?.status==='observed'
              &&same(s.wizard.owner_context,current.wizard.owner_context)&&same(s.prepared_node_context,current.prepared_node_context));
          if(!(task.action.verb==='finish_wizard'&&finish?.mode==='input_port'||unionInputChange)||lostLinksDeleted||!dialog
            ||!owned(fresh))return false;
          const wizardRoot=postActionRoot;postActionRoot=dialog.ref;
          try{
            // An unrelated mutation can move the epoch between the final check and
            // the answer (live r03, about 150 ms after Done). Nothing was clicked:
            // re-verify the same question at most three times and answer only after
            // a fully verified cycle. A changed question still refuses.
            let reverified=0;
            const moved=async()=>{
              if(reverified>=3)fail('UI_EPOCH_CHANGED','The lost-links question changed before confirmation');
              record('wizard_lost_links_reverified',{dialog_ref:dialog.ref,attempt:++reverified});
              await page.waitForTimeout(Math.min(100,timeout()));
              return true;
            };
            for(;;){
            const prompt=await readUi();
            const title='Loginom '+current.loginom_build,shown=prompt.ui.dialogs;
            const buttons=Object.entries({yes:'Удалить и продолжить',no:'Не удалять и продолжить',cancel:'Отмена'}).map(([name,label])=>
              prompt.ui.elements.filter(e=>e.tid?.replace(/^msgbox-\d+;/,'msgbox;')==='msgbox;tlb;'+name&&e.label===label&&e.signature?.dialog_ref===dialog.ref&&e.allowed_actions.includes('click')));
            if(!owned(prompt)||shown.length!==1||shown[0].ref!==dialog.ref||shown[0].title!==title||buttons.some(b=>b.length!==1)
              ||shown[0].text!==title+' Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить? Удалить и продолжить Не удалять и продолжить Отмена'){
              if(reverified)fail('UI_EPOCH_CHANGED','The lost-links question changed before confirmation');
              return false;
            }
            const checked=await readUi();
            if(!owned(checked)||!same(prompt.ui.dialogs,checked.ui.dialogs)||!same(prompt.dom_epoch,checked.dom_epoch)){
              if(!reverified)return false;
              if(await moved())continue;
            }
            const target=await checkedHandle(buttons[0][0],checked.ui.elements.find(e=>e.ref===buttons[0][0].ref),'click');
            if(task.prepared_node_context&&!same(await boundNode(),current.prepared_node_context))return false;
            const epoch=await page.evaluate(()=>{
              const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
              if(!state?.observer)return null;state.captureMutations(state.observer.takeRecords());
              return {document:state.epoch,revision:state.revision};
            });
            if(!same(checked.dom_epoch,epoch)&&await moved())continue;
            lostLinksDeleted=true;await clickAt(target,1);
            record('wizard_lost_links_deleted',{dialog_ref:dialog.ref,button:buttons[0][0].tid});
            return true;
            }
          }finally{postActionRoot=wizardRoot;}
        };
        const readOpeningUi=async()=>{
          for(;;) {
            const roots=await readUi(true);
            // Roots discovery intentionally omits package/tab identity and
            // detailed blockers. Check its available context now; require the
            // full context and typed owner verification on the detailed read.
            if(!roots.authenticated || roots.origin!==current.origin || roots.loginom_build!==current.loginom_build
              || !same(roots.workflow_ref,current.workflow_ref) || !current.dom_epoch?.document
              || roots.dom_epoch?.document!==current.dom_epoch.document)
              fail('WIZARD_CONTEXT_CHANGED','The original document and workspace were not preserved after the wizard gesture');
            postActionRoot=(task.action.verb==='begin_wizard'?roots.ui.elements.find(e=>e.scope==='dialog')?.ref:undefined) ?? roots.wizard?.root_ref ?? (['open_node_views','enter_table'].includes(task.action.verb)?roots.ui.elements.find(e=>e.tid===current.workflow_ref.prefix+';ViewsForm;BrowseView')?.ref ?? roots.ui.elements.find(e=>e.tid===current.workflow_ref.prefix+';ViewsForm')?.ref:undefined) ?? roots.ui.elements.find(e=>e.tid===current.workflow_ref.prefix+';ModelForm;cmpDiagram')?.ref ?? roots.ui.elements.find(e=>e.scope==='dialog')?.ref ?? roots.ui.elements[0]?.ref;
            if(!postActionRoot)fail('WIZARD_OPEN_NOT_CONFIRMED','No current region was available after opening settings');
            try {
              const fresh=await readUi();
              const qualityOpening=current.ui.elements.find(e=>e.ref===task.action.ref);
              const qualityLabel=current.ui.elements.find(e=>e.graph_node?.part==='label'
                &&e.tid===current.prepared_node_context?.tid+';Label;Label')?.label;
              const unionOpening=task.action.verb==='begin_wizard'&&task.prepared_node_context
                &&qualityOpening?.signature?.native_graph?.icon==='bg-vendor-icon-unionvariables';
              // LAB-876 U1:506/U2:507: this native information toast precedes
              // WizrdMCF. Wait on the same GUID/pending breadcrumb, not stage
              // alone; no new gesture or extra opening budget is authorized.
              if(unionOpening&&fresh.wizard?.status==='observed'&&fresh.wizard.stage!=='variables_column_union')
                fail('WIZARD_CONTEXT_CHANGED','The native variables union opened another wizard stage');
              const unionPending=fresh.wizard?.status==='absent'&&fresh.prepared_node_context?.surface==='graph'
                &&fresh.wizard_pending_owner?.status==='observed'
                &&fresh.prepared_node_context.pending_wizard_node?.tid===fresh.wizard_pending_owner.node?.tid
                &&fresh.prepared_node_context.pending_wizard_node?.label===qualityLabel
                &&fresh.wizard_pending_owner.node?.tid===qualityOpening?.wizard_open?.workflow_path?.at(-1)?.tid+'>'+qualityOpening?.wizard_open?.node?.node_label;
              const unionWizard=fresh.wizard?.status==='observed'&&fresh.wizard.stage==='variables_column_union'
                &&fresh.prepared_node_context?.surface==='wizard'&&fresh.prepared_node_context.tid===current.workflow_ref.prefix+';WizrdMCF';
              const variablesUnionOpening=unionOpening
                &&fresh.prepared_node_context?.verified===true&&(unionPending||unionWizard)
                &&['document_id','workflow_id','node_id'].every(k=>fresh.prepared_node_context[k]===current.prepared_node_context?.[k])
                &&typeof qualityLabel==='string'&&qualityLabel.length>0&&lifecycleContextMatches(fresh,true)
                &&fresh.ui.dialogs.every(d=>d.identity?.anchor_tid==='toast'&&d.title==='Информация'
                  &&d.text==='Информация Мастера настройки для "'+qualityLabel+'" не существует. Будут отображены страницы настройки полей и/ или описания узла.')
                &&fresh.ui.dialogs.length<=1&&fresh.ui.masks.every(m=>!m.dialog_ref
                  &&(unionPending&&['busy','modal_background'].includes(m.kind)
                    &&(m.target_tid===current.workflow_ref.prefix||m.target_tid===current.workflow_ref.prefix+';ModelForm'&&m.graph_loading_owner_ref)
                    ||unionWizard&&['busy','modal_background'].includes(m.kind)
                      &&(m.ref===fresh.wizard.root_ref&&m.target_tid===fresh.wizard.root_tid||m.wizard_loading_owner_ref===fresh.wizard.root_ref)));
              if(variablesUnionOpening&&(unionPending||fresh.ui.dialogs.length||fresh.ui.masks.length)
                &&(transientToastReads<50||task.opening_timeout_ms)){
                transientToastReads++;record('wizard_toast_wait',{attempt:transientToastReads,reason:'owned_union_opening',wizard_pending:unionPending});
                await page.waitForTimeout(Math.min(100,timeout()));timeout();continue;
              }
              if(!lifecycleContextMatches(fresh)){
                if(await deleteLostLinks(fresh))continue;
                const qualityInformation=task.action.verb==='begin_wizard'&&task.prepared_node_context
                  &&qualityOpening?.signature?.native_graph?.icon==='bg-vendor-icon-quality'
                  &&fresh.prepared_node_context?.verified===true
                  &&['document_id','workflow_id','node_id'].every(k=>fresh.prepared_node_context[k]===current.prepared_node_context?.[k])
                  &&fresh.ui.dialogs.length===1&&fresh.ui.dialogs[0].identity?.anchor_tid==='toast'
                  &&fresh.ui.dialogs[0].title==='Информация'
                  &&typeof qualityLabel==='string'&&qualityLabel.length>0
                  &&fresh.ui.dialogs[0].text==='Информация Мастера настройки для "'+qualityLabel+'" не существует. Будут отображены страницы настройки полей и/ или описания узла.';
                // Done can return the same GUID under a new caption while a
                // native toast remains. The original node deadline bounds the
                // readback; the toast never authorizes a gesture.
                const before=current.prepared_node_context,after=fresh.prepared_node_context;
                const ownedFinishReturn=task.action.verb==='finish_wizard'&&task.settlement_timeout_ms
                  &&before?.verified===true&&before.surface==='wizard'&&after?.verified===true&&after.surface==='graph'
                  &&['document_id','workflow_id','node_id'].every(k=>typeof before[k]==='string'&&before[k]===after[k]);
                if((qualityInformation||['finish_wizard','execute_wizard','confirm_wizard_close'].includes(task.action.verb)) && lifecycleContextMatches(fresh,true)
                  && (transientToastReads<50 || qualityInformation&&task.opening_timeout_ms || ownedFinishReturn
                    || task.action.verb==='execute_wizard'&&task.prepared_node_context&&task.settlement_timeout_ms)){
                  transientToastReads++;record('wizard_toast_wait',{attempt:transientToastReads});
                  await page.waitForTimeout(Math.min(100,timeout()));timeout();continue;
                }
                // The lost-links question of an input port can be there a moment before its text and buttons: read it again.
                if(task.action.verb==='finish_wizard'&&current.ui.elements.find(e=>e.ref===task.action.ref)?.wizard_finish?.mode==='input_port'&&!lostLinksDeleted&&questionReads<30
                  &&lifecycleContextMatches({...fresh,ui:{...fresh.ui,dialogs:[],masks:[]}})){
                  questionReads++;record('wizard_question_wait',{attempt:questionReads});
                  await page.waitForTimeout(Math.min(100,timeout()));timeout();continue;
                }
                const [window]=fresh.ui.dialogs.filter(d=>d.identity?.anchor_tid!=='toast');
                fail('WIZARD_CONTEXT_CHANGED','The original document and workspace changed while reading the wizard region'
                  +(window?.text&&window.text!=='[outside selected root]'?'. Loginom shows: «'+window.text.slice(0,300)+'»':''));
              }
              return fresh;
            } catch(error) {
              // The one completed click can replace cmpDiagram with WizrdMCF
              // between discovery and detail. Rediscover only that detached
              // post-gesture region; never repeat the gesture or relax guards.
              if(error?.code!=='UI_ROOT_STALE' || !effectPossible || staleOpeningRoots>=3)throw error;
              staleOpeningRoots++;
              record('wizard_region_rediscovery',{reason:'UI_ROOT_STALE',attempt:staleOpeningRoots});
              timeout();await page.waitForTimeout(Math.min(100,timeout()));
            }
          }
        };
        const calculatorPreview=task.action.verb==='click'&&current.prepared_node_context?.verified===true&&current.wizard.stage==='calculator'
          &&current.ui.elements.find(e=>e.ref===task.action.ref)?.tid===current.wizard.root_tid+';CalcDataWizard;btnPreview';
        // Preview adds a heavy sibling window. Discover its exact root after
        // the single click instead of scanning it through the old wizard root.
        const readCalculatorPreviewUi=async()=>{
          const roots=await readUi(true);
          if(!roots.authenticated||roots.origin!==current.origin||roots.loginom_build!==current.loginom_build
            ||!same(roots.workflow_ref,current.workflow_ref)||roots.dom_epoch?.document!==current.dom_epoch.document
            ||roots.wizard?.root_ref!==current.wizard.root_ref)
            fail('WIZARD_CONTEXT_CHANGED','Calculator preview owner changed after its single click');
          const previews=roots.ui.elements.filter(e=>e.tid===current.wizard.root_tid+';CalcPreviewForm');
          if(previews.length>1)fail('WIZARD_CONTEXT_CHANGED','Calculator preview root is ambiguous');
          postActionRoot=previews[0]?.ref??roots.wizard.root_ref;
          // The preview loop owns mask settlement and rediscovers the newly
          // mounted window each time, under the unchanged action deadline.
          return readUi(false,false,false);
        };
        let observed;
        try { observed = await (calculatorPreview?readCalculatorPreviewUi():['open_wizard','begin_wizard','confirm_wizard_deactivation','finish_wizard','execute_wizard','confirm_wizard_close','show_process_node','cancel_process','open_node_views','enter_table'].includes(task.action.verb)?readOpeningUi():readUi()); }
        catch(error) {
          // A generic click can legitimately close its popup/tree. Rediscover
          // regions only after the completed gesture, never for preconditions
          // or typed value/stage verification. This proves no navigation goal.
          if(error?.code!=='UI_ROOT_STALE' || !effectPossible || !['click','double_click','right_click','press'].includes(task.action.verb))throw error;
          // The pre-gesture snapshot proves whether the closed root was a
          // floating list and the target one of its own options.
          const closedRoot=task.snapshot?.observation_root,listTid=closedRoot?.identity?.anchor_tid??'';
          const target=task.snapshot?.ui?.elements?.find(e=>e.ref===task.action.ref);
          const listOption=!!closedRoot&&(postActionRoot??task.root_ref??closedRoot.ref)===closedRoot.ref
            &&Array.isArray(closedRoot.identity.path)&&!closedRoot.identity.path.length&&/(?:^|;)boundlist(?:-\d+)?$/.test(listTid)
            &&target?.role==='option'&&target.tid?.startsWith(listTid+';')===true;
          observed=await readUi(true);
          record('ui_root_closed_after_gesture',{verification_required:true,...(listOption?{closed_root:'list_option'}:{})});
        }
        if(calculatorPreview) {
          const owned=s=>s.authenticated&&s.origin===current.origin&&s.loginom_build===current.loginom_build
            &&same(s.workflow_ref,current.workflow_ref)&&same(s.prepared_node_context,current.prepared_node_context)
            &&s.dom_epoch.document===current.dom_epoch.document&&s.wizard.stage==='calculator'&&s.wizard.root_ref===current.wizard.root_ref;
          const accepted=s=>s.wizard.calculator_preview?.status==='observed'&&s.ui.dialogs.length===1
            &&s.ui.dialogs[0].ref===s.wizard.calculator_preview.root_ref
            &&s.ui.masks.every(m=>m.kind==='modal_background'&&m.target_tid===s.wizard.root_tid);
          // A heavy preview computes under Loginom's busy mask on this wizard alone. Waiting for it is bounded
          // by the action deadline; the read budget counts only other unsettled states.
          const computing=s=>!s.ui.dialogs.length&&s.ui.masks.length>0
            &&s.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref&&m.target_tid===current.wizard.root_tid);
          let errorText,errorLooks=0;
          for(let attempt=0;attempt<60&&owned(observed)&&!accepted(observed);attempt+=computing(observed)?0:1) {
            if(observed.ui.dialogs.length===1&&/^msgbox(?:-[0-9]+)?$/.test(observed.ui.dialogs[0].identity?.anchor_tid??'')) {
              const dialog=observed.ui.dialogs[0],wizardRoot=postActionRoot,dialogTid=dialog.identity.anchor_tid;
              postActionRoot=dialog.ref;
              try {
                const popup=await readUi(),buttons=popup.ui.elements.filter(e=>e.tid===dialogTid+';tlb;ok'
                  &&e.label==='OK'&&e.signature?.dialog_ref===dialog.ref&&e.allowed_actions.includes('click'));
                const readError=()=>page.evaluate(tid=>{
                  const own=(o,k)=>o&&Object.getOwnPropertyDescriptor(o,k)?.value;
                  const instance=own(globalThis.bg?.ext?.errormessage?.ErrorMsg,'FInstance'),box=own(instance,'FMessageBox');
                  const root=own(own(box,'el'),'dom'),roots=document.querySelectorAll('[data-tid="'+tid+'"]');
                  if(roots.length!==1||roots[0]!==root||globalThis.Ext?.getCmp?.(root.id)!==box)return null;
                  const text=root.innerText;
                  return typeof text==='string'&&text.length>0&&text.length<=4096&&!text.includes('\0')?text:null;
                },dialogTid);
                const message=await readError();
                const quoted=/Ошибка разбора выражения\s*(?:"([^"\r\n]{1,256})"|«([^»\r\n]{1,256})»)/.exec(message??'');
                const nameOrLabel=quoted?.[1]??quoted?.[2];
                const expressions=task.snapshot.node_calculator?.expressions?.filter(e=>e.name===nameOrLabel||e.label===nameOrLabel);
                if(!owned(popup)||popup.ui.masks.length||popup.ui.dialogs.length!==1||popup.ui.dialogs[0].ref!==dialog.ref
                  ||popup.ui.dialogs[0].title!=='Loginom '+current.loginom_build||buttons.length!==1
                  ||!nameOrLabel||task.snapshot.node_calculator?.verified!==true||expressions?.length!==1
                  ||message!==(errorText??=message))break;
                const checked=await readUi();
                if(!owned(checked)||checked.ui.masks.length||!same(checked.ui.dialogs.map(d=>d.ref),[dialog.ref])||await readError()!==message)break;
                // The message box repaints for a moment after it opens, and a hint can lie over OK. The same box with
                // the same text is looked at again; another window or text is never answered.
                const target=await checkedHandle(buttons[0],checked.ui.elements.find(e=>e.ref===buttons[0].ref),'click').catch(error=>{
                  if(['UI_REFERENCE_STALE','UI_REFERENCE_OBSCURED'].includes(error?.code))return null;throw error;});
                if(!same(await boundNode(),current.prepared_node_context)||await readError()!==message)break;
                const epoch=await page.evaluate(()=>{const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
                  state.captureMutations(state.observer.takeRecords());return {document:state.epoch,revision:state.revision};});
                if(!target||!same(checked.dom_epoch,popup.dom_epoch)||!same(checked.dom_epoch,epoch)) {
                  if(++errorLooks>=10)fail('UI_EPOCH_CHANGED','Calculator preview error changed before OK');
                  await page.waitForTimeout(Math.min(100,timeout()));continue;
                }
                timeout();mouseHeld=true;await page.mouse.click(target.point.x,target.point.y,{clickCount:1,button:'left'});mouseHeld=false;
                calculatorDialogFailure={status:'observed',root_ref:current.wizard.root_ref,message,field_name:expressions[0].name,quoted_as:nameOrLabel,source:'loginom_calculator_preview_error_dialog'};
                record('wizard_calculator_preview_error_dismissed',{root_ref:current.wizard.root_ref,message});
              } finally {postActionRoot=wizardRoot;}
              if(calculatorDialogFailure) {
                observed=await readCalculatorPreviewUi();
                if(!owned(observed)||observed.ui.dialogs.length||observed.ui.masks.length)
                  fail('WIZARD_CALCULATOR_PREVIEW_NOT_CONFIRMED','Calculator did not return from its error dialog');
                record('wizard_calculator_validation_failed',calculatorDialogFailure);
                fail('WIZARD_CALCULATOR_VALIDATION_FAILED',calculatorDialogFailure.message);
              }
            }
            const validation=observed.wizard.calculator_validation;
            if(observed.ui.dialogs.length===0&&observed.ui.masks.length===0&&validation?.status==='observed') {
              timeout();await page.waitForTimeout(Math.min(200,timeout()));const fresh=await readCalculatorPreviewUi();
              if(owned(fresh)&&!fresh.ui.dialogs.length&&!fresh.ui.masks.length&&same(fresh.wizard.calculator_validation,validation)) {
                observed=fresh;record('wizard_calculator_validation_failed',validation);
                fail('WIZARD_CALCULATOR_VALIDATION_FAILED',validation.message);
              }
              observed=fresh;continue;
            }
            if(observed.ui.dialogs.length||observed.ui.masks.some(m=>m.target_tid!==current.wizard.root_tid)&&!ownedLoadingMask(observed))break;
            timeout();await page.waitForTimeout(Math.min(200,timeout()));observed=await readCalculatorPreviewUi();
          }
          if(!owned(observed)||!accepted(observed))fail('WIZARD_CALCULATOR_PREVIEW_NOT_CONFIRMED','Owned calculator preview did not settle after one click; inspect before retry');
          record('wizard_calculator_preview_verified',{root_ref:observed.wizard.calculator_preview.root_ref,settings_applied:false});
          if(observed.wizard.calculator_preview.errors.length) {
            const validation={status:'observed',root_ref:observed.wizard.root_ref,
              message:observed.wizard.calculator_preview.errors.join('\n'),source:'loginom_calculator_preview_console'};
            observed.wizard.calculator_validation=validation;record('wizard_calculator_validation_failed',validation);
            fail('WIZARD_CALCULATOR_VALIDATION_FAILED',validation.message);
          }
        }
        if(task.action.verb==='confirm_wizard_close') {
          const confirmation=current.ui.elements.find(e=>e.ref===task.action.ref).wizard_close_confirmation;
          const path=(confirmation.input_port?confirmation.owner.node_path.slice(0,-1):confirmation.output_port?confirmation.owner.path.slice(0,-4):confirmation.owner.path.slice(0,-2)).map(({tid,label})=>({tid,label}));
          const key=confirmation.owner.node.label.replace(/\s/g,'_').replace(/,/g,'');
          const returnedNode=s=>{
            const before=current.prepared_node_context,after=s.prepared_node_context;
            if(task.prepared_node_context)return before?.verified===true&&after?.verified===true
              &&before.surface==='wizard'&&after.surface==='graph'
              &&after.node_id===task.prepared_node_context.node.node_id
              &&['document_id','workflow_id','node_id'].every(k=>typeof before[k]==='string'&&before[k]===after[k])
              &&s.ui.elements.filter(e=>e.graph_node?.part==='body'&&e.tid===after.tid).length===1;
            return s.ui.elements.filter(e=>e.graph_node?.part==='body'&&e.graph_node.node_label===key).length===1;
          };
          const ready=s=>lifecycleContextMatches(s)&&s.wizard.status==='absent'&&!s.ui.dialogs.length&&!s.ui.masks.length
            &&s.navigation_context?.status==='observed'&&same(s.navigation_context.path,path)
            &&returnedNode(s);
          for(let attempt=0;attempt<24&&!ready(observed)&&lifecycleContextMatches(observed);attempt++) {
            await page.waitForTimeout(Math.min(100,timeout()));observed=await readOpeningUi();
          }
          if(!ready(observed))fail('WIZARD_CANCEL_NOT_CONFIRMED','The cancelled wizard did not return to its original node; inspect before retry');
          record('wizard_cancel_graph_verified',{previous_owner:confirmation.owner.node,settings_applied:false,execution_started:false});
        }
        if(['finish_wizard','execute_wizard'].includes(task.action.verb)) {
          const finish=current.ui.elements.find(e=>e.ref===task.action.ref).wizard_finish;
          const contextMatches=lifecycleContextMatches;
          const inputPort=finish.mode==='input_port',outputPort=finish.mode==='output_port',port=inputPort||outputPort;
          const finishOwner=inputPort?current.wizard.input_port_context:outputPort?current.wizard.port_context:finish.owner;
          const expectedLabel=port?finishOwner.node.label:finish.completion.fields.label.value;
          const workflowPath=(inputPort?finishOwner.node_path.slice(0,-1):outputPort?finishOwner.path.slice(0,-4):finishOwner.path.slice(0,-2)).map(({tid,label})=>({tid,label}));
          const targetNode=fresh=>{
            const expected=expectedLabel;
            // E2E Format maps whitespace to underscores and removes commas.
            // Wrapped SVG labels may lose whitespace at BR boundaries, so
            // require both the exact native key and rendered punctuation.
            // Port breadcrumbs collapse whitespace in their displayed text.
            // Retain the exact node key from the already bound breadcrumb;
            // deriving it from display text loses multiline automatic labels.
            const nodePrefix=workflowPath.at(-1)?.tid+'>';
            const bound=fresh.prepared_node_context,graphPrefix=fresh.workflow_ref?.prefix+';Graph;';
            if(task.prepared_node_context&&(!bound?.verified||bound.node_id!==task.prepared_node_context.node.node_id||bound.surface!=='graph'))return null;
            // Automatic labels can contain newlines stripped by the Done
            // input. The prepared GUID reader binds the exact current graph
            // body, including its newly generated key; rendered text must
            // still match the completion label below.
            const boundKey=bound?.verified===true&&bound.surface==='graph'
              &&bound.node_id===task.prepared_node_context?.node.node_id&&bound.tid?.startsWith(graphPrefix)
              ?bound.tid.slice(graphPrefix.length):null;
            const key=boundKey??(port&&finishOwner.node.tid?.startsWith(nodePrefix)
              ?finishOwner.node.tid.slice(nodePrefix.length)
              :expected.replace(/\s/g,'_').replace(/,/g,''));
            const exactBodies=fresh.ui.elements.filter(e=>e.graph_node?.part==='body'&&e.graph_node.node_label===key);
            const nativeBody=fresh.prepared_node_context?.verified===true&&fresh.prepared_node_context.surface==='graph'
              &&exactBodies.length===1&&exactBodies[0].tid===fresh.prepared_node_context.tid;
            // LAB-2082: the Join port wizard uses the design name in its path
            // even when the same native node has the automatic graph caption.
            const inputOwner=current.prepared_node_context;
            const joinCaption=inputPort&&nativeBody&&expected===task.join_design_title&&boundKey==='Левое'
              &&inputOwner?.verified===true&&inputOwner.surface==='wizard'
              &&inputOwner.input_port?.node_icon_class==='bg-vendor-icon-joindata'
              &&inputOwner.navigation_node?.tid===finishOwner.node.tid&&inputOwner.navigation_node?.label===expected
              &&['document_id','workflow_id','node_id'].every(k=>typeof inputOwner[k]==='string'&&inputOwner[k]===bound[k]);
            const matchesText=text=>{const actual=text.replace(/\s/g,''),full=expected.replace(/\s/g,'');
              if(joinCaption)return actual===boundKey;
              return actual===full||nativeBody&&actual.endsWith('…')&&actual.length>1&&full.startsWith(actual.slice(0,-1));};
            const labels=fresh.ui.elements.filter(e=>e.graph_node?.part==='label'
              && e.graph_node.node_label===key && typeof e.graph_node.label_text==='string'
              && (matchesText(e.graph_node.label_text)
                // Mapping Done can recalculate the caption without a Done
                // label field. Only a label bound to the returned native GUID
                // can supersede the caption from the opening breadcrumb.
                ||outputPort&&nativeBody&&e.graph_node.label_text.trim().length>0
                  &&e.signature?.native_graph?.node_id===bound.node_id));
            if(labels.length!==1)return null;
            const bodies=fresh.ui.elements.filter(e=>e.graph_node?.part==='body' && e.graph_node.node_label===key);
            return bodies.length===1?bodies[0]:null;
          };
          for(let attempt=0;attempt<24 && contextMatches(observed) && (observed.wizard.status!=='absent' || observed.ui.masks.length || !targetNode(observed));attempt++) {
            timeout();await page.waitForTimeout(Math.min(200,timeout()));timeout();
            observed=await waitForMasks(await readOpeningUi(),readOpeningUi,contextMatches);timeout();
          }
          const sameDestination=fresh=>contextMatches(fresh) && fresh.wizard.status==='absent' && !!targetNode(fresh)
            && fresh.navigation_context?.status==='observed'
            && same(fresh.navigation_context.path,workflowPath);
          const ready=fresh=>sameDestination(fresh) && !fresh.ui.masks.length;
          if(!ready(observed))
            fail('WIZARD_FINISH_NOT_CONFIRMED','The expected node and workflow were not confirmed after one wizard completion click; inspect before retry');
          // Live finish can replace the newly painted graph body after the
          // first success. Issue only the final quiet snapshot, not its stale
          // predecessor; a replacement restarts settling without another click.
          const stamp=fresh=>({epoch:fresh.dom_epoch,node_ref:targetNode(fresh)?.ref,
            label_ref:fresh.ui.elements.find(e=>e.graph_node?.part==='label'
              && e.graph_node.node_label===targetNode(fresh)?.graph_node.node_label)?.ref});
          let quietSamples=0;
          for(let attempt=0;attempt<12 && quietSamples<3;attempt++) {
            timeout();await page.waitForTimeout(Math.min(200,timeout()));timeout();
            const settling=await readOpeningUi();
            const fresh=await waitForMasks(settling,readOpeningUi,sameDestination);timeout();
            if(settling.ui.masks.length){quietSamples=0;attempt=-1;}
            if(!sameDestination(fresh))fail('WIZARD_FINISH_NOT_CONFIRMED','The destination changed while settling after one wizard completion click; inspect before retry');
            // A loading mask may arrive after the first graph snapshot. Keep
            // observing this same bound destination within the operation deadline;
            // it is not a reason to repeat Done or accept a different owner.
            quietSamples=!settling.ui.masks.length&&!fresh.ui.masks.length&&same(stamp(fresh),stamp(observed))?quietSamples+1:0;
            observed=fresh;
          }
          if(quietSamples<3)fail('WIZARD_FINISH_NOT_SETTLED','The graph kept changing after one wizard completion click; observe before continuing');
          const node=targetNode(observed);
          record(port?(inputPort?'input_port_finish_settled':'output_port_finish_settled'):finish.mode==='execute'?'wizard_execute_settled':'wizard_finish_settled',{quiet_samples:quietSamples,interval_ms:200,dom_epoch:observed.dom_epoch,node_ref:node.ref});
          if(port)record(inputPort?'input_port_finish_verified':'output_port_finish_verified',{wizard_root_ref:finish.root_ref,control_ref:task.action.ref,
            port_path:inputPort?finishOwner.port_path:finishOwner.path.slice(0,-1).map(({tid,label})=>({tid,label})),node:node.graph_node,node_ref:node.ref,workflow_path:workflowPath,
            reopen_required:true,settings_readback_verified:false,settings_applied:false,source_identity_verified:false,package_saved:false});
          else record(finish.mode==='execute'?'wizard_execute_graph_verified':'wizard_finish_graph_verified',{...(finish.mode==='execute'?{launch_gesture_verified:true,execution_completed:false}:{}),previous_owner:finish.owner.node,node:node.graph_node,node_ref:node.ref,
            label:finish.completion.fields.label.value,reopen_required:true,settings_readback_verified:false,package_saved:false});
        }
        if(['open_wizard','begin_wizard','confirm_wizard_deactivation'].includes(task.action.verb)) {
          const opening=task.action.verb==='confirm_wizard_deactivation'?task.snapshot.node_wizard_confirmation.opening
            :current.ui.elements.find(e=>e.ref===task.action.ref).wizard_open;
          const contextMatches=lifecycleContextMatches;
          const intendedWizard=fresh=>{
            const owner=fresh.wizard?.owner_context;
            if(fresh.wizard?.status!=='observed'||owner?.status!=='observed')return false;
            // Duplicate labels use different graph and breadcrumb keys. Require
            // the same native GUID and displayed label before accepting them.
            const beforeNode=current.prepared_node_context,afterNode=fresh.prepared_node_context;
            if(task.prepared_node_context&&(!afterNode?.verified
              ||!['document_id','workflow_id','node_id'].every(k=>typeof beforeNode?.[k]==='string'&&beforeNode[k]===afterNode[k])))return false;
            const labels=current.ui.elements.filter(e=>e.graph_node?.part==='label'&&e.graph_node.node_label===opening.node.node_label);
            const normalizeLabel=value=>typeof value==='string'?value.replace(/\s/g,''):'';
            const variableCaptionAlias=fresh.wizard.stage==='variables_to_table'&&owner.node.label==='Переменные в таблицу'
              &&labels.length===1&&labels[0].signature?.native_graph?.status==='non_script'
              &&labels[0].signature.native_graph.icon==='bg-vendor-icon-variablestodata';
            const joinCaptionAlias=fresh.wizard.stage==='join'&&opening.node.node_label==='Левое'&&owner.node.label===task.join_design_title
              &&owner.node.tid===opening.workflow_path.at(-1)?.tid+'>'+task.join_design_title
              &&labels.length===1&&normalizeLabel(labels[0].label)==='Левое'
              &&labels[0].signature?.native_graph?.status==='non_script'&&labels[0].signature.native_graph.icon==='bg-vendor-icon-joindata';
            const guidOwnerMatches=task.prepared_node_context&&beforeNode?.verified===true&&afterNode?.verified===true
              &&beforeNode.surface==='graph'&&afterNode.surface==='wizard'
              &&beforeNode.node_id===task.prepared_node_context.node.node_id
              &&['document_id','workflow_id','node_id'].every(k=>typeof beforeNode[k]==='string'&&beforeNode[k]===afterNode[k])
              &&beforeNode.tid===current.workflow_ref.prefix+';Graph;'+opening.node.node_label
              &&(task.action.verb==='confirm_wizard_deactivation'
                ?typeof beforeNode.pending_wizard_node?.tid==='string'&&beforeNode.pending_wizard_node.tid===owner.node.tid
                  &&beforeNode.pending_wizard_node.label===owner.node.label
                :labels.length===1&&normalizeLabel(labels[0].label)!==''
                  &&(normalizeLabel(labels[0].label)===normalizeLabel(owner.node.label)||variableCaptionAlias||joinCaptionAlias));
            return (guidOwnerMatches||owner.node.tid===opening.workflow_path.at(-1)?.tid+'>'+opening.node.node_label)
              &&same(owner.path.slice(0,-2).map(({tid,label})=>({tid,label})),opening.workflow_path);
          };
          const ownedLoading=fresh=>contextMatches(fresh)&&intendedWizard(fresh)
            &&fresh.ui.masks.every(mask=>mask.kind==='busy'&&!mask.dialog_ref
              &&(mask.ref===fresh.wizard.root_ref&&mask.target_tid===current.workflow_ref.prefix+';WizrdMCF'
                // Live text import has a second, independently settling preview
                // mask. Admit only its exact contained DOM owner and native node.
                ||task.prepared_node_context&&fresh.prepared_node_context?.verified===true
                  &&fresh.prepared_node_context.surface==='wizard'&&fresh.wizard.stage==='text_import_file'
                  &&mask.target_tid===current.workflow_ref.prefix+';WizrdMCF;ImportTextFilePreviewWizard;pnlPreview'
                  &&mask.import_preview_owner_ref===fresh.wizard.root_ref
                ||task.prepared_node_context&&fresh.prepared_node_context?.verified===true
                  &&fresh.prepared_node_context.surface==='wizard'&&fresh.wizard.stage==='excel_import_file'
                  &&mask.target_tid===null&&mask.import_preview_owner_ref===fresh.wizard.root_ref
                ||task.prepared_node_context&&fresh.prepared_node_context?.verified===true
                  &&fresh.prepared_node_context.surface==='wizard'&&fresh.wizard.stage==='input_mapping'
                  &&mask.input_mapping_owner_ref===fresh.wizard.root_ref));
          const settleOpening=async observed=>{
            // The independent cold trace has a bound LGD owner while its exact
            // frmPreview still prepares. Generic root-mask waiting hands this
            // surface here; never authorize a gesture from a loading caption.
            observed=await waitForMasks(observed,readOpeningUi,fresh=>!['lgd_import','lgd_export'].includes(fresh.wizard?.stage)&&ownedLoading(fresh));
            if(!task.prepared_node_context||!['lgd_import','lgd_export'].includes(observed.wizard?.stage))return observed;
            const root=observed.wizard.root_ref,stage=observed.wizard.stage;let samples=0;
            const pendingLgd=fresh=>contextMatches(fresh)&&fresh.wizard?.status==='observed'
              &&fresh.wizard.root_ref===root&&fresh.wizard.stage===stage
              &&fresh.prepared_node_context?.verified===true&&fresh.prepared_node_context.surface==='wizard'
              &&['document_id','workflow_id','node_id'].every(k=>current.prepared_node_context[k]===fresh.prepared_node_context[k])
              &&(fresh.wizard.owner_context?.status!=='observed'||intendedWizard(fresh))
              &&fresh.ui.masks.every(m=>m.kind==='busy'&&!m.dialog_ref
                &&(m.ref===root&&m.target_tid===current.workflow_ref.prefix+';WizrdMCF'
                  ||m.wizard_loading_owner_ref===root||stage==='lgd_import'&&m.import_preview_owner_ref===root));
            record('lgd_wizard_open_wait_started',{remaining_ms:timeout(),initial_observation:observed});
            while(pendingLgd(observed)&&(!intendedWizard(observed)||observed.ui.masks.length)) {
              timeout();await page.waitForTimeout(Math.min(200,timeout()));timeout();samples++;
              observed=await readOpeningUi();timeout();
            }
            record('lgd_wizard_open_wait_finished',{owner_confirmed:intendedWizard(observed),mask_present:observed.ui.masks.length>0,waited_samples:samples});
            return observed;
          };
          observed=await settleOpening(observed);
          for(let attempt=0;attempt<24 && contextMatches(observed) && !(task.action.verb==='begin_wizard'&&exactDeactivation(observed))
            && observed.wizard?.owner_context?.status!=='observed';attempt++) {
            timeout();await page.waitForTimeout(Math.min(200,timeout()));
            observed=await settleOpening(await readOpeningUi());
          }
          let deactivationPending=task.action.verb==='begin_wizard'&&exactDeactivation(observed);
          if(!deactivationPending && task.prepared_node_context && contextMatches(observed)
            && (observed.ui.masks.length || !intendedWizard(observed))) {
            // Preserve the refused sample, then read once more within the same
            // deadline. The original gesture and owner checks stay unchanged.
            record('wizard_open_confirmation_read_retried',{attempt:1,initial_observation:observed});
            // The reread can lose a transient grid mask while the exact owned
            // wizard mask is still busy. Apply the same bounded owner wait to
            // this sample too, without another gesture or a longer deadline.
            timeout();observed=await settleOpening(await readOpeningUi());
            deactivationPending=task.action.verb==='begin_wizard'&&exactDeactivation(observed);
          }
          if(deactivationPending)record('wizard_deactivation_question_observed',{node:opening.node,workflow_path:opening.workflow_path});
          const owner=observed.wizard?.owner_context;
          if(!deactivationPending && (!contextMatches(observed) || observed.ui.masks.length || !intendedWizard(observed)))
            fail('WIZARD_OPEN_NOT_CONFIRMED','The intended node wizard was not confirmed after one click; inspect the current view before retry');
          if(!deactivationPending)record('wizard_open_verified',{node:opening.node,workflow_path:opening.workflow_path,wizard_root_ref:observed.wizard.root_ref,
            owner_node:owner.node,settings_applied:false});
        }
        if(['apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(task.action.verb)) {
          const reform=task.action.verb.endsWith('_reform_column'),cancel=task.action.verb.startsWith('cancel_');
          const paramsKey=reform?'reform_parameters':'column_parameters',rowsKey=reform?'reform_columns':'output_columns';
          const params=current.wizard[paramsKey],fields=params.fields;
          const types={'Целый':'integer','Вещественный':'real','Строковый':'string','Логический':'boolean','Дата/Время':'datetime','Переменный':'variant'};
          const wanted=cancel?params.selected_column:{name:fields.name.value,label:fields.label.value,type:types[fields.type_label.value],data_kind:fields.data_kind.value,usage:fields.usage.value,...(reform?{caching:fields.caching.value,excluded:fields.excluded.value}:{})};
          const sameOwner=fresh=>fresh.authenticated && fresh.origin===current.origin && fresh.loginom_build===current.loginom_build
            && same(fresh.workflow_ref,current.workflow_ref) && same(fresh.package_identity,current.package_identity)
            && fresh.active_tab_ref===current.active_tab_ref && fresh.wizard.root_ref===current.wizard.root_ref && fresh.wizard.stage===(reform?'field_parameters':current.wizard.stage)
            && same(fresh.wizard.owner_context,current.wizard.owner_context)
            && same(fresh.wizard.port_context,current.wizard.port_context)
            && same(fresh.wizard.input_port_context,current.wizard.input_port_context);
          const sameContext=fresh=>sameOwner(fresh) && fresh.ui.dialogs.every(dialog=>dialog.ref===params.root_ref);
          const matches=fresh=>(fresh.wizard[rowsKey]?.fields??[]).filter(row=>row.status==='observed' && row.selected
            && ['name','label','type','data_kind','usage'].every(k=>wanted[k] && row[k]===wanted[k])
            && (!reform || row.caching===wanted.caching && row.excluded===wanted.excluded)
            && (!cancel || row.row_ref===wanted.row_ref));
          const closed=fresh=>!fresh.wizard[paramsKey] && !fresh.ui.dialogs.some(d=>d.ref===params.root_ref);
          // A busy owner may take much longer than the row repaint itself.
          // Wait without another gesture, bounded by the parent operation.
          const settleRow=fresh=>settleWizardDialog(current,fresh,s=>sameOwner(s) && closed(s) && matches(s).length===1);
          observed=await waitForMasks(await settleRow(observed),readUi,sameContext);
          for(let attempt=0;attempt<12 && sameContext(observed) && (!closed(observed) || observed.ui.masks.length || matches(observed).length!==1);attempt++) {
            timeout();await page.waitForTimeout(Math.min(100,timeout()));
            observed=await waitForMasks(await settleRow(await readUi()),readUi,sameContext);
          }
          if(!sameContext(observed) || !closed(observed) || observed.ui.masks.length || observed.ui.dialogs.length || matches(observed).length!==1)
            fail('OUTPUT_COLUMN_NOT_CONFIRMED','The selected output row was not confirmed after closing its editor; inspect before retry');
          record(reform?'reform_column_row_verified':'output_column_row_verified',{mode:cancel?'cancel':'apply',row:matches(observed)[0],node_saved:false,port_saved:false,package_saved:false});
        }
        if(['apply_expression_parameters','cancel_expression_parameters'].includes(task.action.verb)) {
          const cancelling=task.action.verb==='cancel_expression_parameters';
          const desired=cancelling?Object.fromEntries(['name','label','type_label'].map(k=>[k,{value:current.wizard.expression_selection[k]}])):current.wizard.expression_parameters.fields;
          const contextChecks=fresh=>({authenticated:fresh.authenticated,origin:fresh.origin===current.origin,build:fresh.loginom_build===current.loginom_build,
            workflow:same(fresh.workflow_ref,current.workflow_ref),package:same(fresh.package_identity,current.package_identity),
            active:same(fresh.active_identity,current.active_identity),wizard:fresh.wizard.root_ref===current.wizard.root_ref,stage:fresh.wizard.stage==='calculator'});
          const sameContext=fresh=>Object.values(contextChecks(fresh)).every(Boolean);
          const closed=fresh=>!fresh.wizard.expression_parameters && !fresh.ui.dialogs.some(d=>d.ref===current.wizard.expression_parameters.root_ref);
          const rowMatches=fresh=>{const row=fresh.wizard.expression_selection;return row?.status==='observed' && row.name===desired.name.value && row.label===desired.label.value && row.type_label===desired.type_label.value && (!cancelling || row.row_ref===current.wizard.expression_selection.row_ref);};
          const settleRow=fresh=>settleWizardDialog(current,fresh,s=>sameContext(s) && closed(s) && rowMatches(s));
          observed=await settleRow(observed);
          for(let attempt=0;attempt<12 && sameContext(observed) && (!closed(observed) || !rowMatches(observed) || observed.ui.masks.length);attempt++) {
            await page.waitForTimeout(Math.min(100,timeout()));observed=await settleRow(await readUi());
          }
          const row=observed.wizard.expression_selection;
          record('expression_apply_checks',{mode:cancelling?'cancel':'apply',...contextChecks(observed),dialog_closed:closed(observed),no_masks:observed.ui.masks.length===0,no_dialogs:observed.ui.dialogs.length===0,row_matches:rowMatches(observed)});
          if(!sameContext(observed) || !closed(observed) || observed.ui.masks.length || observed.ui.dialogs.length
            || !rowMatches(observed))
            fail(cancelling?'EXPRESSION_CANCEL_NOT_CONFIRMED':'EXPRESSION_PARAMETERS_NOT_CONFIRMED','Expression row did not confirm name, label and type after closing parameters; inspect before retry');
          record(cancelling?'expression_parameters_cancel_verified':'expression_parameters_row_verified',{name:row.name,label:row.label,type_label:row.type_label,node_settings_applied:false,package_saved:false});
        }
        if(task.action.verb==='select_wizard_option') {
          const choice=current.ui.elements.find(item=>item.ref===task.action.ref).wizard_combo;
          if(choice.field.scope==='import_column') {
            const editor=current.wizard.import_column_editor;
            const desired=editor.property==='type'?({'Целый':'integer','Вещественный':'real','Строковый':'string','Логический':'boolean','Дата/Время':'datetime','Переменный':'variant'})[choice.label]:choice.label;
            // The optional Variant checkbox may be hidden while a column editor is open.
            // Its reappearance must not change the legacy format comparison; observed values stay pinned.
            const formatSnapshot=fresh=>{
              const fields={...fresh.wizard.settings.fields};
              if(!Object.hasOwn(current.wizard.settings.fields,'variant_as_general_type'))delete fields.variant_as_general_type;
              return {...fresh.wizard.settings,fields};
            };
            const sameContext=fresh=>fresh.authenticated && fresh.origin===current.origin && fresh.loginom_build===current.loginom_build
              && same(fresh.workflow_ref,current.workflow_ref) && same(fresh.package_identity,current.package_identity)
              && same(fresh.active_identity,current.active_identity) && fresh.active_tab_ref===current.active_tab_ref
              && fresh.dom_epoch.document===current.dom_epoch.document && fresh.wizard.status==='observed'
              && fresh.wizard.root_ref===current.wizard.root_ref && fresh.wizard.stage===current.wizard.stage
              && same(fresh.wizard.owner_context,current.wizard.owner_context) && same(fresh.ui.dialogs,current.ui.dialogs)
              && same(formatSnapshot(fresh),current.wizard.settings);
            const selectedColumn=fresh=>{
              const candidate=fresh.wizard.import_columns?.fields?.find(e=>e.index===editor.index);
              return !fresh.wizard.import_column_editor
                && candidate?.status==='observed' && candidate.name===editor.name && candidate.label===editor.label
                && candidate.used===editor.used && candidate.header_ref===editor.header_ref && same(candidate.cell_refs,editor.cell_refs)
                && candidate[editor.property]===desired
                && ['Неопределенное','Непрерывный','Дискретный'].includes(candidate.data_kind)
                && (editor.property==='type' || candidate.type===editor.other_value)?candidate:null;
            };
            const settleSelection=fresh=>settleWizardDialog(current,fresh,s=>s.wizard.stage===current.wizard.stage
              && same(formatSnapshot(s),current.wizard.settings) && !!selectedColumn(s));
            observed=await settleSelection(observed);
            let stable=0,previous=null,column;
            for(let attempt=0;attempt<40 && sameContext(observed);attempt++) {
              column=selectedColumn(observed);
              const ready=!!column && !observed.ui.masks.length;
              const stamp={epoch:observed.dom_epoch,wizard:observed.wizard};
              stable=ready && previous && same(stamp,previous)?stable+1:0;
              if(stable>=5)break;
              previous=ready?stamp:null;
              timeout();await page.waitForTimeout(Math.min(100,timeout()));observed=await settleSelection(await readUi());
            }
            if(stable<5)fail('WIZARD_OPTION_NOT_CONFIRMED','Import column did not settle after the editor closed; inspect before retry');
            record('import_column_option_verified',{index:column.index,name:column.name,property:editor.property,
              type:column.type,data_kind:column.data_kind,settings_applied:false});
          } else {
          const sortingAuto=choice.field.scope==='sorting'&&choice.field.name==='max_threads'&&choice.label==='Автоопределение';
          const parameterKey=choice.field.scope==='expression_parameter'?'expression_parameters':choice.field.scope==='output_column'?'column_parameters':choice.field.scope==='reform_column'?'reform_parameters':null;
          const expressionParameter=parameterKey!==null;
          const sourceOption=choice.field.scope==='import_source';
          const exportOption=!expressionParameter&&['text_export_params','text_export_format','excel_export','lgd_export'].includes(current.wizard.stage);
          const optionField=fresh=>fresh.wizard[sourceOption?'import_source':choice.field.scope==='node_title'?'completion':parameterKey??'settings']?.fields?.[choice.field.name];
          const optionMatches=field=>field?.status==='observed' && !field.truncated
            && (field.value===choice.label || sortingAuto&&field.value==='0')
            && field.input_ref===choice.field.input_ref && field.owner_ref===choice.field.owner_ref;
          const settleSelection=fresh=>settleWizardDialog(current,fresh,s=>s.wizard.stage===current.wizard.stage
            && optionMatches(optionField(s)));
          if(!expressionParameter)observed=await settleSelection(observed);
          if(sourceOption||exportOption)for(let attempt=0;attempt<24;attempt++) {
            const f=observed.wizard[sourceOption?'import_source':'settings']?.fields?.[choice.field.name];
            if(f?.value===choice.label&&!observed.ui.masks.length)break;
            // Export preview refreshes its caption after the picker closes.
            // Read the original field until it settles; never select again.
            if(!observed.authenticated||observed.origin!==current.origin||observed.loginom_build!==current.loginom_build
              ||observed.dom_epoch.document!==current.dom_epoch.document||!same(observed.workflow_ref,current.workflow_ref)
              ||!same(observed.package_identity,current.package_identity)||!same(observed.active_identity,current.active_identity)
              ||observed.wizard.root_ref!==current.wizard.root_ref||observed.wizard.stage!==current.wizard.stage
              ||!same(observed.ui.dialogs,current.ui.dialogs)||f?.input_ref!==choice.field.input_ref||f?.owner_ref!==choice.field.owner_ref)break;
            timeout();await page.waitForTimeout(Math.min(100,timeout()));observed=await settleSelection(await readUi());
          }
          const field=optionField(observed);
          const expected=JSON.parse(JSON.stringify(current.wizard));
          if(expressionParameter)expected[parameterKey].fields[choice.field.name].value=choice.label;
          if(expressionParameter)expected[parameterKey].fields[choice.field.name].value_length_utf16=choice.label.length;
          if(choice.field.scope==='reform_column'&&choice.field.name==='type_label'
            &&['Строковый','Логический','Целый','Вещественный','Дата/Время'].includes(choice.label)) {
            const kind=expected.reform_parameters.fields.data_kind;
            // Native scalar type changes enable the kind selector for numeric
            // and datetime types; string/boolean force the discrete kind.
            const discrete=['Строковый','Логический'].includes(choice.label);
            kind.enabled=!discrete;
            if(discrete){kind.value='Дискретный';kind.value_length_utf16=kind.value.length;}
          }
          if(!observed.authenticated || observed.origin!==current.origin || observed.loginom_build!==current.loginom_build
            || !same(observed.workflow_ref,current.workflow_ref) || !same(observed.package_identity,current.package_identity)
            || !same(observed.active_identity,current.active_identity) || observed.wizard.root_ref!==choice.field.root_ref
            || observed.wizard.stage!==current.wizard.stage || !same(observed.ui.dialogs,current.ui.dialogs)
            || (expressionParameter?!same(observed.ui.masks,current.ui.masks):observed.ui.masks.length>0)
            || expressionParameter && !same(observed.wizard,expected)
            || !optionMatches(field))
            fail('WIZARD_OPTION_NOT_CONFIRMED','The selected option label was not read back in its original wizard field; inspect before retry');
          record('wizard_option_verified',{field:choice.field.name,label:choice.label,settings_applied:false});
          }
        }
        if(task.action.verb==='wizard_step') {
          const destination=stage=>Array.isArray(task.action.expected_stage)?task.action.expected_stage.includes(stage):stage===task.action.expected_stage;
          // An unchanged saved Join may first open its input page while an
          // upstream output is inactive. Keep every link in this disposable
          // draft; this private read path never approves deleting lost links.
          let savedJoinQuestionAnswered=false;
          const continueSavedJoin=async observed=>{
          if(task.preserve_join_mapping===true&&!savedJoinQuestionAnswered&&observed.ui.dialogs.length===1){
            const dialog=observed.ui.dialogs[0],wizardRoot=postActionRoot;
            const owned=s=>s.authenticated&&s.origin===current.origin&&s.loginom_build==='7.4.2'
              &&same(s.workflow_ref,current.workflow_ref)&&same(s.package_identity,current.package_identity)
              &&s.active_tab_ref===current.active_tab_ref&&same(s.active_identity,current.active_identity)
              &&s.dom_epoch.document===current.dom_epoch.document&&s.wizard.status==='observed'
              &&s.wizard.stage==='input_mapping'&&s.wizard.root_ref===current.wizard.root_ref
              &&s.wizard.owner_context?.status==='observed'&&same(s.wizard.owner_context,current.wizard.owner_context)
              &&same(s.prepared_node_context,current.prepared_node_context)
              &&s.ui.dialogs.length===1&&s.ui.dialogs[0].ref===dialog.ref
              &&s.ui.masks.every(m=>m.kind==='modal_background'&&m.ref===current.wizard.root_ref&&m.target_tid===current.wizard.root_tid&&!m.dialog_ref);
            if(owned(observed)){
              postActionRoot=dialog.ref;
              try{
                const prompt=await readUi(),title='Loginom 7.4.2';
                const buttons=Object.entries({yes:'Удалить и продолжить',no:'Не удалять и продолжить',cancel:'Отмена'}).map(([name,label])=>
                  prompt.ui.elements.filter(e=>e.tid?.replace(/^msgbox-\d+;/,'msgbox;')==='msgbox;tlb;'+name&&e.label===label&&e.signature?.dialog_ref===dialog.ref&&e.allowed_actions.includes('click')));
                if(owned(prompt)&&prompt.ui.dialogs[0].title===title&&buttons.every(b=>b.length===1)
                  &&prompt.ui.dialogs[0].text===title+' Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить? Удалить и продолжить Не удалять и продолжить Отмена'){
                  const checked=await readUi();
                  if(!owned(checked)||!same(prompt.ui.dialogs,checked.ui.dialogs)||!same(prompt.dom_epoch,checked.dom_epoch))
                    fail('WIZARD_CONTEXT_CHANGED','The saved Join mapping question changed before its answer');
                  const target=await checkedHandle(buttons[1][0],checked.ui.elements.find(e=>e.ref===buttons[1][0].ref),'click');
                  if(!same(await boundNode(),current.prepared_node_context))fail('PREPARED_NODE_CONTEXT_CHANGED','Saved Join owner changed before continuing');
                  const epoch=await page.evaluate(()=>{const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
                    if(!state?.observer)return null;state.captureMutations(state.observer.takeRecords());return {document:state.epoch,revision:state.revision};});
                  if(!same(checked.dom_epoch,epoch))fail('UI_EPOCH_CHANGED','The saved Join question changed before continuing');
                  savedJoinQuestionAnswered=true;await clickAt(target,1);
                  record('saved_join_mapping_preserved',{dialog_ref:dialog.ref,button:buttons[1][0].tid,settings_applied:false});
                }
              }finally{postActionRoot=wizardRoot;}
              observed=await readUi();
            }
          }
          return observed;
          };
          let unionNextRepeated=false;
          const continueUnionAfterLostLinks=async fresh=>{
            const owned=s=>unionInputChange&&lostLinksDeleted&&!unionNextRepeated&&lifecycleContextMatches(s)
              &&s.wizard.stage==='variables_column_union'&&s.wizard.root_ref===current.wizard.root_ref
              &&s.wizard.owner_context?.status==='observed'&&same(s.wizard.owner_context,current.wizard.owner_context)
              &&same(s.prepared_node_context,current.prepared_node_context)&&s.ui.masks.length===0;
            if(!owned(fresh))return fresh;
            // Native probe LAB-1107: Yes removes lost links, but validation
            // keeps this page and changes Next to "Всё равно далее". Only this
            // observed warning permits one new Next; never another Yes.
            const warning=await page.evaluate(rootTid=>{
              const exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')],root=exact(rootTid),errors=exact(rootTid+';btnError'),next=exact(rootTid+';btnNext');
              if(root.length!==1||errors.length!==1||next.length!==1)return null;
              for(const e of [root[0],errors[0],next[0]])if(!e.checkVisibility({checkVisibilityCSS:true}))return null;
              if(!root[0].contains(errors[0])||!root[0].contains(next[0])
                ||globalThis.Ext?.getCmp(errors[0].id)?.el?.dom!==errors[0]||globalThis.Ext?.getCmp(next[0].id)?.el?.dom!==next[0]
                ||next[0].getAttribute('data-qtip')!=='Всё равно далее')return null;
              const text=errors[0].getAttribute('data-qtip');if(typeof text!=='string'||text.length>40000)return null;
              const lines=text.split(String.fromCharCode(10)),suffix=' не сопоставлена входная переменная';
              if(!lines.length||lines.length>128||lines.some((line,i)=>{
                const prefix=(i+1)+'. Выходной переменной ',label=line.slice(prefix.length,-suffix.length);
                return !line.startsWith(prefix)||!line.endsWith(suffix)||label.length<1||label.length>240||label.includes(String.fromCharCode(13));
              }))return null;
              return {text};
            },current.wizard.root_tid);
            if(!warning)return fresh;
            const checked=await readUi(),buttons=checked.ui.elements.filter(e=>e.tid===current.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
            if(!owned(checked)||!same(fresh.dom_epoch,checked.dom_epoch)||buttons.length!==1)return checked;
            const target=await checkedHandle(buttons[0],buttons[0],'wizard_step');
            if(!same(await boundNode(),current.prepared_node_context))fail('PREPARED_NODE_CONTEXT_CHANGED','Union owner changed before its post-question Next');
            const epoch=await page.evaluate(()=>{const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
              if(!state?.observer)return null;state.captureMutations(state.observer.takeRecords());return {document:state.epoch,revision:state.revision};});
            if(!same(checked.dom_epoch,epoch))fail('UI_EPOCH_CHANGED','Union warning changed before its post-question Next');
            unionNextRepeated=true;await clickAt(target,1);
            record('variables_union_next_repeated_after_lost_links',{button:buttons[0].tid,warning:warning.text,settings_applied:false});
            return readUi();
          };
          const readStepUi=async fresh=>{if(await deleteLostLinks(fresh))fresh=await readUi();return continueSavedJoin(await continueUnionAfterLostLinks(fresh));};
          const settleDestination=fresh=>settleWizardDialog(current,fresh,s=>destination(s.wizard.stage));
          observed=await settleDestination(await readStepUi(observed));
          const unchangedContext=fresh=>fresh.authenticated && fresh.origin===current.origin && fresh.loginom_build===current.loginom_build
            && same(fresh.workflow_ref,current.workflow_ref) && same(fresh.package_identity,current.package_identity)
            && same(fresh.active_identity,current.active_identity) && fresh.wizard.status==='observed'
            && fresh.wizard.root_ref===current.wizard.root_ref && same(fresh.ui.dialogs,current.ui.dialogs);
          // The question Loginom put over the page is the reason the step did not go on.
          const openQuestion=async s=>{
            if(s.ui.dialogs.length!==1)return '';
            const text=await page.evaluate(()=>[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.x-message-box')]
              .filter(e=>e.getBoundingClientRect().width>0).map(e=>String(e.innerText??'').replace(/\s+/g,' ').trim()).findLast(Boolean)?.slice(0,300)??'').catch(()=>'');
            return text?'. Loginom asks: «'+text+'»':'';
          };
          // Loginom keeps a refused page open and puts the reason on its error button. Waiting out the
          // deadline would only hide that reason, so a settled refusal ends the step with it.
          let refusedReads=0,refusedText=null;
          const pageRefusal=async fresh=>{
            // An error that already stood on the page before the click says nothing about this click.
            const ended=current.wizard.controls?.btnError?.status!=='observed' && fresh.wizard.stage===current.wizard.stage && fresh.wizard.stage!=='variables_column_union' && !fresh.ui.masks.length
              && !fresh.ui.dialogs.length && fresh.wizard.controls?.btnError?.status==='observed';
            const text=ended?await page.evaluate(tid=>{
              const buttons=[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
              const tip=buttons.length===1&&buttons[0].getBoundingClientRect().width>0?buttons[0].getAttribute('data-qtip'):null;
              return typeof tip==='string'?tip.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,600):null;
            },current.wizard.root_tid+';btnError'):null;
            refusedReads=text&&text===refusedText?refusedReads+1:0;refusedText=text;
            if(refusedReads>=4){
              record('wizard_page_refused',{stage:fresh.wizard.stage,root_ref:fresh.wizard.root_ref});
              fail('WIZARD_PAGE_REFUSED','Loginom refused to leave this wizard page: '+text);
            }
          };
          // Other steps wait only for their one click. The private union path
          // above permits one fresh Next after its exact question and warning;
          // a timeout never grants another gesture or an applied claim.
          for(let attempt=0;attempt<(task.opening_timeout_ms?225:24) && unchangedContext(observed)
            && (!destination(observed.wizard.stage) || observed.ui.masks.length);attempt++) {
            const kind=current.wizard.stage==='calculator'?'calculator':current.wizard.stage==='python_code'?'python':'source';
            const validationKey=kind+'_validation',validation=observed.wizard[validationKey];
            if(!observed.ui.masks.length && observed.wizard.stage===current.wizard.stage
              && validation?.status==='observed' && validation.root_ref===current.wizard.root_ref
              &&(kind!=='python'||!same(current.wizard.python_validation,validation))) {
              // Confirm the owned error once more without issuing another gesture.
              timeout();await page.waitForTimeout(Math.min(200,timeout()));const fresh=await settleDestination(await readStepUi(await readUi()));
              if(unchangedContext(fresh) && !fresh.ui.masks.length && fresh.wizard.stage===current.wizard.stage
                && same(fresh.wizard[validationKey],validation)) {
                observed=fresh;record('wizard_'+kind+'_validation_failed',validation);
                fail('WIZARD_'+kind.toUpperCase()+'_VALIDATION_FAILED',validation.message);
              }
              observed=fresh;
            } else {
              await pageRefusal(observed);
              timeout();await page.waitForTimeout(Math.min(200,timeout()));observed=await settleDestination(await readStepUi(await readUi()));
            }
          }
          if(!unchangedContext(observed) || observed.ui.masks.length || !destination(observed.wizard.stage))
            fail('WIZARD_STEP_NOT_CONFIRMED','The requested destination stage was not confirmed after one click; inspect before retry'
              +await openQuestion(observed));
          // A native stage can become visible before delayed tooltip/layout work
          // finishes. Keep the same single click, but capture a quiet epoch before
          // handing out pages; never ignore mutations or revive stale cursors.
          let quietSamples=0;
          for(let attempt=0;attempt<12 && quietSamples<3;attempt++) {
            timeout();await page.waitForTimeout(Math.min(200,timeout()));
            const fresh=await settleDestination(await readUi());
            if(!unchangedContext(fresh) || fresh.ui.masks.length || !destination(fresh.wizard.stage))
              fail('WIZARD_STEP_NOT_CONFIRMED','The destination changed while settling after one click; inspect before retry');
            quietSamples=same(fresh.dom_epoch,observed.dom_epoch)?quietSamples+1:0;
            observed=fresh;
          }
          if(quietSamples<3)fail('WIZARD_STEP_NOT_SETTLED','The destination kept changing after one click; observe the current wizard before continuing');
          record('wizard_step_settled',{quiet_samples:quietSamples,interval_ms:200,dom_epoch:observed.dom_epoch});
          record('wizard_step_verified',{from_stage:current.wizard.stage,to_stage:observed.wizard.stage,
            root_ref:observed.wizard.root_ref,settings_applied:false,syntax_validity:'unverified'});
        }
        if(task.action.verb==='set_wizard_field') {
          const before=current.ui.elements.find(item=>item.ref===task.action.ref);
          const settleField=fresh=>settleWizardDialog(current,fresh,s=>s.wizard.stage===current.wizard.stage
            && wizardFieldMatches(s,before,task.action.text));
          observed=await settleField(observed);
          if(before.wizard_field.scope==='import_format' && before.value!==task.action.text) {
            // Blur applies import format and can asynchronously rebuild preview.
            // Observe only: never type again while that refresh is pending.
            const contextMatches=fresh=>fresh.authenticated && fresh.origin===current.origin && fresh.loginom_build===current.loginom_build
              && same(fresh.workflow_ref,current.workflow_ref) && same(fresh.package_identity,current.package_identity)
              &&same(fresh.active_identity,current.active_identity)&&fresh.dom_epoch.document===current.dom_epoch.document
              &&(!task.prepared_node_context||same(fresh.prepared_node_context,current.prepared_node_context))
              &&(!task.settlement_timeout_ms||!fresh.ui.masks.length||ownedLoadingMask(fresh))
              && fresh.active_tab_ref===current.active_tab_ref && fresh.wizard.root_ref===current.wizard.root_ref
              && fresh.wizard.stage===current.wizard.stage && same(fresh.wizard.owner_context,current.wizard.owner_context)
              && same(fresh.ui.dialogs,current.ui.dialogs);
            let stable=0,previous=null;
            for(let attempt=0;(task.settlement_timeout_ms||attempt<40) && contextMatches(observed);attempt++) {
              const field=observed.ui.elements.find(e=>e.ref===before.ref);
              const ready=observed.ui.masks.length===0 && field?.interaction?.state==='point_observed'
                && field.enabled && field.value===task.action.text;
              const stamp={epoch:observed.dom_epoch,wizard:observed.wizard};
              stable=ready && previous && same(stamp,previous)?stable+1:0;
              if(stable>=2)break;
              previous=ready?stamp:null;
              timeout();await page.waitForTimeout(Math.min(100,timeout()));observed=await settleField(await readUi());
            }
            if(stable<2)fail('WIZARD_FIELD_NOT_CONFIRMED','Import preview did not settle in the original wizard after input completion');
            record('import_format_input_settled',{ref:before.ref,settings_applied:false});
          }
          const after=observed.ui.elements.find(item=>item.ref===before.ref);
          const expected=JSON.parse(JSON.stringify(current.wizard));
          const expressionParameter=before.wizard_field.scope==='expression_parameter';
          // Format changes may recompute the derived column definitions.
          // Their new values are exposed for separate verification, not admitted
          // as the requested schema by a successful format-field edit.
          if(before.wizard_field.scope==='import_format')expected.import_columns=observed.wizard.import_columns;
          const fields=expressionParameter?expected.expression_parameters.fields:before.wizard_field.scope==='output_column'?expected.column_parameters.fields:before.wizard_field.scope==='reform_column'?expected.reform_parameters.fields:expected.settings.fields;
          // Native name editing can update a still-linked display label. Accept
          // only the original label or this exact name, and expose the readback.
          const linkedLabelFields=expressionParameter?observed.wizard.expression_parameters?.fields
            :before.wizard_field.scope==='output_column'?observed.wizard.column_parameters?.fields:before.wizard_field.scope==='reform_column'?observed.wizard.reform_parameters?.fields:null;
          if(linkedLabelFields && before.wizard_field.name==='name' && fields.label.value===fields.name.value
            && linkedLabelFields.label?.value===task.action.text)
            Object.assign(fields.label,{value:task.action.text,value_length_utf16:task.action.text.length,truncated:false});
          Object.assign(fields[before.wizard_field.name],{value:task.action.text,value_length_utf16:task.action.text.length,truncated:false});
          if(!observed.authenticated || observed.origin!==current.origin || observed.loginom_build!==current.loginom_build
            || !same(observed.workflow_ref,current.workflow_ref) || !same(observed.package_identity,current.package_identity)
            || !same(observed.active_identity,current.active_identity) || !same(observed.wizard,expected)
            || !same(observed.ui.dialogs,current.ui.dialogs) || !same(observed.ui.masks,current.ui.masks)
            || !after || !same(after.identity,before.identity) || !same(after.wizard_field,before.wizard_field)
            || after.value_truncated || after.value!==task.action.text)
            fail('WIZARD_FIELD_NOT_CONFIRMED','The draft value was not confirmed in the same wizard field; inspect before retry');
          record('wizard_draft_value_verified',{ref:after.ref,field:after.wizard_field.name,scope:after.wizard_field.scope??'import_format',settings_applied:false});
        }
        if(task.action.verb==='replace_expression') {
          const before=current.ui.elements.find(item=>item.ref===task.action.ref);
          const after=observed.ui.elements.filter(item=>same(item.identity,before.identity));
          const editor=after.length===1?after[0].calculator_editor:null;
          if(!editor || !['expression','javascript','python'].includes(editor.mode) || !same(editor.selected_expression,before.calculator_editor.selected_expression)
            || !editor.document.full_text_verified || editor.document.text!==task.action.text
            || ['wrapper_ref','input_ref','document_ref'].some(key=>editor.document[key]!==before.calculator_editor.document[key]))
            fail('EXPRESSION_TEXT_NOT_CONFIRMED','Replacement text was not confirmed in the same selected expression; inspect before retry');
          record('expression_text_verified',{ref:after[0].ref,selected_expression:editor.selected_expression,
            syntax_validity:'unverified',settings_applied:false});
        }
        if (task.action.verb==='set_checked') {
          const before=current.ui.elements.find(item=>item.ref===task.action.ref);
          const matches=observed.ui.elements.filter(item=>same(item.identity,before.identity) && item.tid===before.tid && item.label===before.label && item.check_state?.kind===before.check_state.kind);
          if (matches.length!==1 || matches[0].check_state.checked!==task.action.checked || matches[0].check_state.indeterminate) fail('UI_STATE_NOT_CONFIRMED','The requested checked state was not confirmed; inspect before any retry');
          record('ui_state_verified',{verb:task.action.verb,ref:matches[0].ref,checked:task.action.checked});
        }
        timeout();phase = 'completed';
        outcome = result('SUCCEEDED', { ...observed, gesture_applied: effectPossible, verification_required: true });
      }
    } catch (error) {
      record('ui_action_failed', { code: error?.code ?? 'UI_BROWSER_CALL_FAILED', ...error?.code ? {} : { detail: uncodedFailure(error) } });
      if(wizardReadback) {
        record('wizard_readback_refused',{elapsed_ms:Date.now()-wizardReadback.started,
          reads:wizardReadback.reads,mask_present:wizardReadback.mask_present,dialog_present:wizardReadback.dialog_present});
        // The gesture is finished. Diagnostics can read under the operation deadline without waiting on masks.
        wizardReadbackRefused=true;
        wizardReadback=undefined;
      }
      let observed = {};
      if (error?.code === 'UI_SCAN_LIMIT') observed = { observation_required: true, scan: { complete: false, limit_exceeded: true } };
      else try { observed = await readUi(false,false,!wizardReadbackRefused); } catch { /* Never replace uncertainty with a fabricated observation. */ }
      if(error?.code==='WIZARD_CALCULATOR_VALIDATION_FAILED'&&calculatorDialogFailure
        &&observed.prepared_node_context?.verified===true&&observed.wizard?.stage==='calculator'
        &&observed.wizard.root_ref===calculatorDialogFailure.root_ref&&!observed.ui.dialogs.length&&!observed.ui.masks.length)
        observed.wizard.calculator_validation=calculatorDialogFailure;
      outcome = result(effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED', observed,
        { code: error?.code ?? 'UI_BROWSER_CALL_FAILED', message: error?.code ? error.message : 'The browser did not confirm the UI operation; inspect the workspace before recovery' });
    } finally {
      if (mouseHeld) {
        try { await page.mouse.up({ button: mouseButton }); record('cleanup_completed', { resource: 'mouse', button: mouseButton }); refreshedAfterCleanup = true; }
        catch { cleanupComplete = false; outcome = result('AMBIGUOUS', outcome?.output, { code: 'UI_CLEANUP_FAILED', message: 'Mouse release could not be confirmed' }); record('cleanup_failed', { resource: 'mouse' }); }
      }
      for (const handle of handles) { try { await handle.dispose(); } catch { /* Disposal does not mutate Loginom. */ } }
    }
    if (refreshedAfterCleanup) {
      try { outcome.output = { ...await readUi(false,false,!wizardReadbackRefused), verification_required: true }; }
      catch { outcome.output = { observation_required: true, verification_required: true }; }
    }
    if(schemaLaunch&&outcome.status==='SUCCEEDED'&&effectPossible&&cleanupComplete)
      await page.evaluate(schemaEvent,{...schemaLaunch,kind:'confirmed'}).catch(()=>false);
    return { ...outcome, cleanup_complete: cleanupComplete };
  })();
}

export function makeWorkspaceUiCode(options, { snapshotArgument = false, downloadToastObservation = false } = {}) {
  if (!options || !['observe', 'act'].includes(options.mode)) throw new Error('Workspace UI mode must be observe or act');
  if(options.quiet_graph_observation!==undefined&&(options.quiet_graph_observation!==true||options.mode!=='observe'||!options.prepared_node_context))
    throw Error('Quiet graph observation requires a prepared node');
  if(options.deadline!==undefined&&(!Number.isFinite(options.deadline)||options.deadline<=0
    ||options.opening_timeout_ms===undefined&&options.settlement_timeout_ms===undefined&&options.output_settlement_read===undefined))
    throw Error('Absolute node deadline requires a bounded opening or settlement wait');
  if(options.output_settlement_read!==undefined) {
    const r=options.output_settlement_read;
    if(options.mode!=='observe'||snapshotArgument||!options.prepared_node_context||!Number.isFinite(options.deadline)||options.deadline<=0
      ||options.opening_timeout_ms!==undefined||options.settlement_timeout_ms!==undefined||options.action!==undefined
      ||!r||Object.keys(r).sort().join(',')!=='port_guid,timeout_ms'
      ||typeof r.port_guid!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(r.port_guid)
      ||!Number.isInteger(r.timeout_ms)||r.timeout_ms<1||r.timeout_ms>35000)
      throw Error('Private Table read requires its exact owner, port and bounded absolute deadline');
  }
  if(options.preserve_join_mapping!==undefined&&(options.preserve_join_mapping!==true||!options.prepared_node_context
    ||options.mode!=='act'||options.action?.verb!=='wizard_step'||options.action.expected_stage!=='join'
    ||options.snapshot?.wizard?.stage!=='input_mapping'||options.snapshot?.wizard?.owner_context?.status!=='observed'
    ||options.snapshot?.prepared_node_context?.input_port||options.snapshot?.prepared_node_context?.output_port))
    throw Error('Preserved Join mapping requires a bound input-to-Join node read');
  if(options.variables_union_input_change!==undefined&&(options.variables_union_input_change!==true||!options.prepared_node_context
    ||options.mode!=='act'||options.action?.verb!=='wizard_step'||options.action.expected_stage!=='done'
    ||options.snapshot?.wizard?.stage!=='variables_column_union'||options.snapshot?.wizard?.owner_context?.status!=='observed'
    ||options.snapshot?.prepared_node_context?.input_port||options.snapshot?.prepared_node_context?.output_port))
    throw Error('Union lost-links answer requires a bound input-change Next');
  if(options.settlement_timeout_ms!==undefined&&(!options.prepared_node_context||options.mode!=='act'
    ||options.snapshot?.wizard?.status!=='observed'&&!['finish_wizard','execute_wizard','apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column'].includes(options.action?.verb)
    ||options.opening_timeout_ms!==undefined||!Number.isInteger(options.settlement_timeout_ms)
    ||options.settlement_timeout_ms<1||options.settlement_timeout_ms>1800000))
    throw Error('Mask settlement requires a bound completion action and the remaining node deadline');
  if(options.opening_timeout_ms!==undefined&&(!options.prepared_node_context||options.mode!=='act'
    ||!['open_wizard','begin_wizard','confirm_wizard_deactivation','wizard_step','open_node_views'].includes(options.action?.verb)
    ||!Number.isInteger(options.opening_timeout_ms)||options.opening_timeout_ms<1||options.opening_timeout_ms>1800000))
    throw Error('Extended opening wait requires a bound node opening and the remaining node deadline');
  if(options.mode==='act'&&['begin_wizard','confirm_wizard_deactivation','cancel_process'].includes(options.action?.verb)
    &&!options.prepared_node_context)throw Error('Node wizard deactivation requires a prepared native node binding');
  if(options.prepared_node_context!==undefined)validatePreparedNodeContext(options.prepared_node_context);
  for(const key of ['import_column_page','output_column_page','table_format_page'])if(options[key]!==undefined) {
    const p=options[key];
    if(!p || Object.keys(p).sort().join(',')!=='limit,offset' || !Number.isInteger(p.offset) || p.offset<0 || p.offset>=1000
      || !Number.isInteger(p.limit) || p.limit<1 || p.limit>8)throw new Error('Import definition page requires a bounded offset and limit');
  }
  if (options.mode === 'act') validateNodeUiAction(options.action,options.snapshot,options.prepared_node_context);
  const task = { ...structuredClone(options), join_design_title:NODE_TYPES['transform.join_data'].title, kind: 'workspace-ui',
    ...(!options.prepared_node_context?{node_types_by_icon:nodeTypesByIcon}:{}),
    ...(downloadToastObservation?{download_toast_observation:true}:{}) };
  // Trusted composite operations may supply their own fresh native read after
  // a bounded preparatory gesture. This is not a public tool parameter.
  const schemaEvent=task.mode==='act'&&task.prepared_node_context?schemaRowCountEvent.toString():'undefined';
  if(snapshotArgument)return `async (page, snapshot) => (${workspaceUiCapability.toString()})(page, {...${JSON.stringify(task)},snapshot}, ${readPreparedNodeContext.toString()}, ${captureProcessNodeFocus.toString()}, ${restoreProcessNodeFocus.toString()}, ${schemaEvent})`;
  return `async (page) => (${workspaceUiCapability.toString()})(page, ${JSON.stringify(task)}, ${readPreparedNodeContext.toString()}, ${captureProcessNodeFocus.toString()}, ${restoreProcessNodeFocus.toString()}, ${schemaEvent})`;
}

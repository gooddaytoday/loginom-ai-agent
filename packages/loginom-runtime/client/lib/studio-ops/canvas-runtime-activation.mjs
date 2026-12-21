import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';
import {canvasBool, canvasEnum, canvasInt, canvasRuntimeOp} from './canvas-runtime-browser.mjs';

const modes = ['inspect_nodes_state', 'read_batch_mode', 'configure_batch_mode', 'teach_node'];
const overrides = ['default', 'always_execute', 'always_teach'];
const integer = {type: 'integer'};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const node = studioObjectSchema({
  node_id: STUDIO_ID_SCHEMA, label: {type: 'string'}, kind: {type: 'string'}, is_connection: canvasBool, status: integer, active: canvasBool,
  ports: {type: 'array', items: studioObjectSchema({
    port_id: STUDIO_ID_SCHEMA, port_index: nullable(integer), direction: canvasEnum('input', 'output'),
    port_kind: canvasEnum('table', 'model', 'variables', 'order', 'tree'), subtype: integer, status: nullable(integer), active: canvasBool,
  })},
});
const localVendors = ['calcdata', 'calcvariables', 'modelvariables', 'datatovariables', 'variablestodata',
  'groupdata', 'filterdata', 'sorting', 'uniondata', 'coluniondata', 'reformcolumns', 'joindata', 'neuralnet'];

export const canvasRuntimeActivationOp = canvasRuntimeOp('activation', modes, {
  node_id: STUDIO_ID_SCHEMA, action: canvasEnum('apply', 'cancel'), override_mode: canvasEnum(...overrides),
  run_batch_mode: canvasBool, teach_batch_mode: canvasBool, confirm_external_effects: canvasBool, wait_ms: canvasInt(0, 85_000),
}, activation, {
  description: 'Read canvas node and port state, configure independent batch processing flags or train one node through its Studio menu.',
  writable: p => p.mode === 'configure_batch_mode' || p.mode === 'teach_node',
  timeout: 95_000,
  validate(p) {
    const changes = ['override_mode', 'run_batch_mode', 'teach_batch_mode'];
    const extra = {
      inspect_nodes_state: [], read_batch_mode: ['node_id'], configure_batch_mode: ['node_id', 'action', ...changes],
      teach_node: ['node_id', 'confirm_external_effects', 'wait_ms'],
    }[p.mode];
    if (!extra || (p.mode !== 'inspect_nodes_state' && !p.node_id)
      || (p.mode === 'configure_batch_mode' && (!p.action || !changes.some(field => p[field] !== undefined)))
      || Object.keys(p).some(key => !['operation_id', 'document_id', 'workflow_id', 'mode', ...extra].includes(key))) {
      throw Error('Supply only the activation parameters required by the mode');
    }
  },
  output: {
    node_id: STUDIO_ID_SCHEMA, nodes: {type: 'array', items: node}, node,
    override_mode: canvasEnum(...overrides), override_label: {type: 'string'}, run_batch_mode: canvasBool, teach_batch_mode: canvasBool,
    applied: canvasBool, error_message: {type: 'string'}, process_status: nullable(integer),
  },
  helpers: [localVendors],
});

async function activation(ui, p, api, localVendors) {
  ui.need(ui.idle(), 'Canvas blocked');
  const kind = node => String(node.FIconCls ?? '').replace(/^bg-vendor-icon-/, '');
  const nodeState = async (node, diagnostic = api.diagnostic) => {
    const status = await node.data.Status;
    ui.need(Number.isInteger(status), 'Native node status unavailable');
    const ports = node.FPorts?.flatMap(group => group.FCollection) ?? [];
    return {
      node_id: node.FGuid, label: diagnostic(node.FLabel?.FRawValue ?? await node.data.DisplayName),
      kind: kind(node), is_connection: node.data.IsConnection === true
        || node.FIsConnection === true || /connection$/i.test(kind(node)), status, active: status === 4,
      ports: ports.filter(port => port.FGuid && port.FSubType !== 10).map(port => ({
        port_id: port.FGuid, port_index: port.FPortIndex ?? null, direction: port.FType === 0 ? 'input' : 'output',
        port_kind: {1: 'table', 2: 'model', 3: 'variables', 9: 'order'}[port.FSubType] ?? 'tree',
        subtype: port.FSubType, status: Number.isInteger(port.FStatus) ? port.FStatus : null, active: port.FStatus === 1,
      })),
    };
  };
  if (p.mode === 'inspect_nodes_state') {
    const before = api.readGraph();
    const nodes = await Promise.all([...before.byId.values()].map(node => nodeState(node)));
    ui.need(ui.idle() && api.readGraph().stamp === before.stamp, 'Canvas changed during status read');
    return {nodes};
  }
  const node = ui.node(p.node_id);
  const scope = {node_id: p.node_id};
  if (node.FRunning || node.FLocked) return api.refuse('ACTIVATION_NODE_UNAVAILABLE');
  if (p.mode === 'teach_node' && p.confirm_external_effects !== true) {
    const graph = api.readGraph();
    const safe = [...graph.byId.values()].every(item => localVendors.includes(kind(item)));
    const derived = await Promise.all([...graph.byId.values()].map(async item => (await item.data.VendorMetadata)?.IsDerivedVendor));
    if (!safe || derived.some(Boolean)) return api.refuse('EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED');
    ui.need(ui.idle() && api.readGraph().stamp === graph.stamp, 'Canvas changed during teaching preflight');
  }
  const restore = ui.selectionCheckpoint();
  const menu = await ui.nodeMenu(node);
  const teaching = p.mode === 'teach_node';
  const command = ui.tid(teaching ? 'mn;mniTeachNode' : 'mn;mniNodeBatchMode', menu);
  if (!ui.usable(command)) {
    await ui.closeMenu(menu);
    await restore();
    return api.refuse(teaching ? 'TEACH_COMMAND_UNAVAILABLE' : 'BATCH_MODE_UNAVAILABLE');
  }
  if (teaching) {
    const date = Date.now();
    const deadline = Math.min(api.deadline, date + (p.wait_ms ?? 60_000));
    const beforeProgress = api.readProgress();
    const old = beforeProgress ? new Set(beforeProgress.rows.map(row => String(row.data.id))) : null;
    ui.click(command, {menu});
    let ran = false;
    const expanded = new Set();
    const seenActive = new Set();
    const seenActiveGroups = new Set();
    const terminalStatus = status => [3, 4, 5, 6, 7].includes(status);
    const activeStatus = status => [0, 1, 2].includes(status);
    const nonterminal = row => !terminalStatus(row.data.Status);
    const terminal = async (view, {readProgress, diagnostic}, verifyOnly = true) => {
      ran ||= node.FRunning === true;
      if (!view.idle() || view.node(p.node_id) !== node) return null;
      const panel = view.main.FConsolePanel;
      const panelOpen = view.visible(panel?.el?.dom) && !panel?.collapsed;
      const progress = readProgress();
      if (panelOpen && !progress) return null;
      for (const row of progress?.rows ?? []) {
        if (!activeStatus(row.data.Status)) continue;
        const id = String(row.data.id);
        seenActive.add(id);
        if (progress.groups.includes(row)) seenActiveGroups.add(id);
        for (let parent = row.parentNode; parent && parent !== progress.root; parent = parent.parentNode) {
          seenActiveGroups.add(String(parent.data.id));
        }
      }
      const fresh = row => {
        const id = String(row.data.id);
        if (old !== null) return !old.has(id);
        if (seenActive.has(id)) return true;
        for (let parent = row.parentNode; parent && parent !== progress.root; parent = parent.parentNode) {
          if (seenActiveGroups.has(String(parent.data.id))) return true;
        }
        return false;
      };
      const rows = progress?.rows.filter(fresh) ?? [];
      const sameModel = row => Boolean(row.data.ModelNode
        && (row.data.ModelNode === node.data || bg.ObjectEqualsCached?.(row.data.ModelNode, node.data) === true));
      const rootOf = row => {
        let current = row;
        while (current.parentNode && current.parentNode !== progress.root) current = current.parentNode;
        return current;
      };
      const groupRows = group => progress.rows.filter(row => rootOf(row) === group);
      const isForeignGroup = group => {
        const members = groupRows(group);
        if (members.some(sameModel)) return false;
        return members.every(row => row.data.ModelNode || (row.data.loaded === true && row.childNodes.length > 0));
      };
      const processes = rows.filter(sameModel);
      const process = processes.find(row => terminalStatus(row.data.Status));
      if (!verifyOnly && !process && panelOpen) {
        const group = progress.groups.find(row => fresh(row) && !row.data.ModelNode && !isForeignGroup(row)
          && !expanded.has(String(row.data.id)) && row.isExpanded?.() === false && typeof row.expand === 'function');
        if (group) {
          expanded.add(String(group.data.id));
          view.mutate(() => group.expand());
          return null;
        }
      }
      if (node.FRunning !== false) return null;
      if (process) {
        const ownGroup = rootOf(process);
        if (groupRows(ownGroup).some(nonterminal)) return null;
      } else if (rows.some(row => nonterminal(row) && !isForeignGroup(rootOf(row)))) return null;
      if (!process && (processes.length || !ran)) return null;
      const current = await nodeState(node, diagnostic);
      // Retraining may deactivate the node before the actual run starts.
      if (!process && ![3, 4].includes(current.status)) return null;
      let error = process?.data.ErrorDetails || process?.data.ErrorMessage;
      if (!error && current.status === 3 && typeof node.data.GetLastActivateExceptionInfo === 'function'
        && typeof globalThis.Out === 'function') {
        const info = new Out();
        if (await node.data.GetLastActivateExceptionInfo(info, new Out())) {
          const value = info.value ?? info.$;
          error = [value?.Message, value?.StackTrace].filter(Boolean).join('\n');
        }
      }
      if (!view.idle() || view.node(p.node_id) !== node || node.FRunning !== false) return null;
      return {...scope, node: current, error_message: diagnostic(error), process_status: process?.data.Status ?? null};
    };
    api.setVerifier(terminal);
    return ui.poll(async () => {
      const ownedDialog = ui.message(/ошиб|не настрой|не поддерж|обучен|выполнен/iu);
      if (ownedDialog && ui.idle({modal: ownedDialog, allowFormLockMask: true})) {
        const error_message = api.diagnostic(ui.tid('msgbox;cnt;cnt', ownedDialog)?.textContent);
        ui.click(ui.tid('msgbox;tlb;ok', ownedDialog), {modal: ownedDialog, allowFormLockMask: true});
        await ui.poll(() => !ui.visible(ownedDialog) && ui.idle());
        return {...scope, node: await nodeState(node), error_message, process_status: null};
      }
      return terminal(ui, api, false);
    }, deadline);
  }

  const override = {
    default: ['rbDefinesByCommandLine', 'omDefault'],
    always_execute: ['rbAlwaysRun', 'omAlwaysExecute'],
    always_teach: ['rbAlwaysTeach', 'omAlwaysTeach'],
  };
  const names = {run_batch_mode: 'chbRunBatchMode', teach_batch_mode: 'chbTeachBatchMode'};
  ui.click(command, {menu});
  const dialog = await ui.poll(() => {
    const box = ui.tid('ConfigureBatchProcModesForm');
    return box && ui.idle({modal: box, allowFormLockMask: true}) ? box : null;
  });
  const options = {modal: dialog, allowFormLockMask: true};
  const field = name => ui.cmp(name, dialog);
  const readReady = () => {
    const chosen = Object.entries(override).filter(([, [name]]) => field(name)?.getValue() === true);
    if (chosen.length !== 1) return null;
    const [[override_mode, [name]]] = chosen;
    const run_batch_mode = field(names.run_batch_mode)?.getValue();
    const teach_batch_mode = field(names.teach_batch_mode)?.getValue();
    if (typeof run_batch_mode !== 'boolean' || typeof teach_batch_mode !== 'boolean') return null;
    return {override_mode, run_batch_mode, teach_batch_mode, override_label: ui.text(ui.tid(name, dialog))};
  };
  const native = async () => {
    const overrideMode = await node.data.BatchProcOverrideMode;
    const batchModes = await node.data.BatchProcModes;
    const modes = batchModes === false ? 0 : batchModes;
    const values = bg.TBGProcessingModes, overrides = bg.TBGProcessingOverrideMode;
    const key = Object.keys(override).find(name => overrides?.[override[name][1]] === overrideMode);
    if (!key || overrideMode === undefined || modes === undefined || values?.pmAll === undefined
      || ![values.pmAll, values.pmExecute, values.pmTeach, 0].includes(modes)) return null;
    return {
      override_mode: key, run_batch_mode: modes === values.pmAll || modes === values.pmExecute,
      teach_batch_mode: modes === values.pmAll || modes === values.pmTeach,
    };
  };
  const matches = (left, right) => right !== null && Object.keys(right).every(key => left[key] === right[key]);
  const before = await ui.poll(async () => {
    if (!ui.idle(options)) return null;
    const observed = readReady();
    return observed && matches(observed, await native()) && ui.idle(options) ? observed : null;
  });
  const apply = p.action === 'apply';
  if (p.mode === 'configure_batch_mode' && p.override_mode && before.override_mode !== p.override_mode) {
    ui.setField(field(override[p.override_mode][0]), true, options);
  }
  for (const [key, name] of Object.entries(names)) {
    if (p[key] !== undefined) ui.setField(field(name), p[key], options);
  }
  const draft = readReady();
  ui.need(draft, 'Batch draft unavailable');
  for (const field of ['override_mode', ...Object.keys(names)]) {
    ui.need(draft[field] === (p[field] ?? before[field]), 'Batch draft differs from request');
  }
  ui.click(ui.tid(apply ? 'btnApply' : 'btnCancel', dialog), options);
  await ui.poll(() => !ui.visible(dialog) && ui.idle());
  const expected = apply ? draft : before;
  await ui.poll(async () => matches(expected, await native()));
  if (!apply) await restore();
  return {...scope, ...expected, applied: apply};
}

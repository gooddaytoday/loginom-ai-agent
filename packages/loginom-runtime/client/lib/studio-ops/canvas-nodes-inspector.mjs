import {createTextRedactor} from '../redact.mjs';
import {canvasOperation} from './canvas-nodes-browser.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

export const canvasNodesInspectorOp = canvasOperation({
  name:'inspector', actions:['read', 'expand', 'collapse', 'expand_all', 'collapse_all'], writable:false,
  description:'Read, expand or collapse the property tree for one already selected scenario node. See references/studio/canvas-nodes-inspector.md.',
  inputs:{
    node_id:STUDIO_ID_SCHEMA,
    branch:{type:'array', minItems:1, maxItems:12, items:{type:'string', minLength:1, maxLength:200}},
    include_types:{type:'boolean'},
    component_type:{type:'string', minLength:1, maxLength:200},
  },
  prepare({action, node_id, branch}) {
    if (!node_id) throw Error('Supply the ID of the single selected node');
    if (((action === 'expand' || action === 'collapse') && !branch) || (action === 'read' && branch))
      throw Error('Supply a branch path for expand or collapse. Omit it for read and whole-tree actions.');
  },
  output:{
    node_id:STUDIO_ID_SCHEMA,
    columns:{type:'array', minItems:2, maxItems:2, items:{type:'string'}},
    rows_total:{type:'integer', minimum:1},
    rows_truncated:{type:'boolean'},
    rows:{type:'array', minItems:1, maxItems:200, items:studioObjectSchema({
      property:{type:'string'}, value:{type:['string', 'null']}, depth:{type:'integer', minimum:0},
      data_kind:{type:['integer', 'null']}, data_type:{type:['integer', 'null']},
    }, ['property', 'value', 'depth'])},
  },
  runner:runInspector, extras:[
    readInspector, inspectorPanel, inspectorRecords, inspectorTableNodes, inspectorBranch,
    inspectorSelectedNode, inspectorDisplay, createTextRedactor,
  ],
});

async function runInspector(page, task, runtime, poll, _evaluate, surface, receipt,
  readInspector, panelState, recordsFor, tableNodes, branchFor, selectedNode, display, redactor) {
  const {document_id, workflow_id, node_id} = task.parameters;
  const read = (step = {}) => page.evaluate(
    `(${readInspector})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, ...step})},
      ${surface},${panelState},${recordsFor},${tableNodes},${branchFor},${selectedNode},${display},${redactor})`,
  );
  let effect = false;
  try {
    let properties = await poll(page, task.deadline, () => read(), {label:'the selected node’s property tree'});
    const visited = new Set();
    while (properties.next) {
      const {next} = properties;
      const key = JSON.stringify(next);
      if (visited.has(key) || visited.size >= 200) throw Error('The property branch state did not settle');
      visited.add(key);
      const previous = effect;
      effect = true;
      if (!await read({apply:next})) {
        effect = previous;
        throw Error('The property branch changed before the gesture');
      }
      properties = await poll(page, task.deadline, () => read({verify:next}), {label:'the changed inspector branch'});
    }
    const {columns, rows, rows_total} = properties;
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:effect,
      output:{document_id, workflow_id, node_id, columns, rows, rows_total, rows_truncated:rows.length < rows_total}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT', message:String(error.message).slice(0, 240),
    });
  }
}

function readInspector(rt, {task, apply, verify}, surface, panelState, recordsFor, tableNodes, branchFor,
  selectedNode, display, redactor) {
  const state = surface(rt, task);
  if (!state) return null;
  const {control} = state;
  const node = selectedNode(rt, state, tableNodes);
  if (node === null) return null;
  rt.need(node?.data && node.FGuid === task.parameters.node_id, 'The requested node is not the sole selected node');
  const panel = panelState(rt, state);
  rt.need(panel?.open && (panel.tree || panel.stub), 'Open the property inspector in the active form first');
  const ready = recordsFor(panel, node);
  if (!ready) return null;
  const {root, records} = ready;
  if (task.parameters.component_type !== undefined && task.parameters.component_type !== root.data.text) return null;

  const prefix = 'PropertyInspector;trpInspector;headercontainer;';
  const columns = ['text', 'DisplayValue'].map(name => rt.text(control(prefix + name)));
  const rowLimit = 200;
  const treeLimit = 2000;
  rt.need(columns.every(Boolean) && records.length <= (task.parameters.action === 'read' ? rowLimit : treeLimit),
    'The property tree is incomplete or too large');

  const plan = branchFor(rt, task.parameters, {root, records}, verify, treeLimit);
  if (!plan) return null;
  if (apply) {
    if (!plan.next || JSON.stringify(plan.next) !== JSON.stringify(apply)) return false;
    plan.record[apply.method](false);
    return true;
  }
  if (plan.next) return {next:plan.next};

  const clean = redactor();
  const rows = records.slice(0, rowLimit).map(record => {
    let parent = record;
    let depth = 0;
    while (parent && parent !== root && depth < records.length) {
      parent = parent.parentNode;
      depth += 1;
    }
    const {text, DataKind, DataType} = record.data ?? {};
    rt.need(parent === root && typeof text === 'string', 'The property row does not belong to the inspector root');
    return {
      property:clean.text(text), value:display(record, clean), depth,
      ...(task.parameters.include_types ? {
        data_kind:Number.isInteger(DataKind) ? DataKind : null, data_type:Number.isInteger(DataType) ? DataType : null,
      } : {}),
    };
  });
  return {columns, rows, rows_total:records.length};
}

export function inspectorDisplay(record, clean) {
  const raw = record.data?.DisplayValue;
  if (typeof raw !== 'string' && typeof raw !== 'boolean' && !Number.isFinite(raw)) return null;
  const value = String(raw);
  if (!/^\*{8}$/.test(value)) {
    const sensitiveName = /парол|секрет|токен|authorization|credential|connection string|строка подключения|ключ\s*(?:api|доступ)|настройки пользовательских заголовков/i;
    const credentialLabel = /\b(?:password|passwd|secret|token|cookies?|(?:api|access|private)[\s_-]?key)\b/i;
    for (let parent = record; parent; parent = parent.parentNode) {
      const name = parent.data?.text ?? '';
      if (clean.secretField(name) || sensitiveName.test(name) || credentialLabel.test(name)) return null;
    }
  }
  return clean.text(value);
}

export function inspectorSelectedNode(rt, state, tableNodes) {
  const nodes = state.model.FDiagram.FNodes?.FCollection ?? [];
  const cells = state.view === 'graph' ? state.graph.getSelectionCells?.() : null;
  const selected = Array.isArray(cells) ? nodes.filter(candidate => candidate.FCell && cells.includes(candidate.FCell)) :
    state.view === 'table' ? tableNodes(rt, state) : [];
  // Only an unresolved table selection can become ready on a later read.
  if (selected === null) return null;
  return selected.length === 1 ? selected[0] : undefined;
}

function inspectorBranch(rt, {action, branch}, {root, records}, verify, treeLimit) {
  if (action === 'read') return {next:null};
  const deep = action.endsWith('_all');
  const method = action.startsWith('expand') ? 'expand' : 'collapse';
  const known = new Set(records);
  if (action === 'collapse_all') {
    // A collapsed parent can keep expanded children in the model.
    for (const record of known) {
      for (const child of record.childNodes ?? []) {
        rt.need(child.parentNode === record, 'The cached branch structure is unavailable');
        known.add(child);
      }
      rt.need(known.size <= treeLimit, 'The cached branch structure exceeds the inspector limit');
    }
  }
  const candidates = [...known];
  const leaf = record => record.data?.leaf === true || record.data?.expandable === false || record.isLeaf?.() === true;
  const confirmed = (record, method) => {
    if (method === 'expand') return record.isExpanded?.() === true && Boolean(record.childNodes?.length);
    return record.isExpanded?.() === false && !(record.childNodes ?? []).some(child => records.includes(child));
  };
  const marker = record => ({index:candidates.indexOf(record), id:record.getId?.() ?? null, method});
  if (verify) {
    const record = candidates[verify.index];
    if (!record || JSON.stringify(marker(record)) !== JSON.stringify(verify) || !confirmed(record, method)) return null;
  }
  let target = root;
  for (const label of branch ?? []) {
    const parent = target;
    target = rt.one(records.filter(record => record.parentNode === parent && record.data?.text === label), 'inspector branch');
    rt.need(target, 'The requested property branch is not visible');
  }
  const targets = deep ? candidates.filter(record => {
    for (let parent = record; parent; parent = parent.parentNode) {
      if (parent === target) return true;
    }
    return false;
  }) : [target];
  if (method === 'collapse') targets.reverse();
  for (const record of targets) {
    if (record === root || leaf(record)) continue;
    if (record.isLoading?.() === true || record.data?.loading === true) return null;
    const expanded = record.isExpanded?.();
    if (typeof expanded !== 'boolean' && deep) continue;
    rt.need(typeof expanded === 'boolean', 'The property row has no confirmed expansion state');
    if (expanded === (method === 'expand')) {
      if (!confirmed(record, method)) return null;
      continue;
    }
    rt.need(typeof record[method] === 'function', 'The property branch gesture is unavailable');
    return {next:marker(record), record};
  }
  return {next:null};
}

export function inspectorTableNodes(rt, {list, model}, request) {
  const grid = rt.native(list);
  if (!grid) return null;
  const render = grid?.getView?.();
  const store = grid?.getStore?.();
  const selection = grid.getSelectionModel?.();
  const selected = globalThis.bg?.ext?.GetSelectedGridRecords?.(grid) ?? selection?.getSelection?.();
  const records = store?.getRange?.();
  if (!Array.isArray(selected) || !Array.isArray(records) || store.isLoading?.() !== false ||
    store.updating > 0 || store.isUpdating?.() || records.length !== store.getCount?.()) return null;
  const nodes = model.FDiagram.FNodes?.FCollection ?? [];
  const prefix = list.getAttribute('data-tid') + ';headercontainer;title_';
  const renderedRow = record => {
    const row = render?.getNode?.(record);
    return rt.visible(row) && list.contains(row) && render.getRecord?.(row) === record ? row : null;
  };
  const hasLabel = (row, label) => {
    if (typeof label !== 'string') return false;
    const titles = rt.exact(prefix + label, row);
    return titles.length === 1 && titles[0].textContent === label;
  };
  const bind = (record, row) => {
    const id = record.getId?.();
    const fieldId = record.get?.('id');
    const data = record.get?.('Data');
    if (id == null && fieldId == null && data == null) {
      const candidates = nodes.filter(node => hasLabel(row, node.FLabel?.FRawValue));
      return {candidates, node:candidates.length === 1 ? candidates[0] : null};
    }
    const candidates = nodes.filter(node => node.FGuid === id || node.FGuid === fieldId ||
      data != null && node.data === data);
    const [target] = candidates;
    const agrees = candidates.length === 1 && id != null && id === fieldId && id === target.FGuid &&
      data != null && data === target.data;
    return {candidates, node:agrees ? target : null};
  };
  const matches = selected.map(record => {
    const row = records.includes(record) && renderedRow(record);
    if (!row?.classList?.contains('x-grid-item-selected')) return null;
    return bind(record, row).node;
  });
  const visibleCount = rt.all('.x-grid-item-selected', list).length;
  const current = visibleCount === selected.length && matches.every(Boolean) && new Set(matches).size === matches.length
    ? matches : null;
  if (!request) return current;

  const rendered = request.ids.length ? records.flatMap(record => {
    const row = renderedRow(record);
    return row ? [{record, ...bind(record, row)}] : [];
  }) : [];
  const chosen = request.ids.map(id => {
    const target = rt.one(nodes.filter(node => node.FGuid === id), 'requested scenario node');
    const entry = rt.one(rendered.filter(entry => entry.candidates.includes(target)), 'requested scenario row');
    rt.need(target && entry?.node === target, 'The requested scenario row has no confirmed node identity');
    return entry.record;
  });
  rt.need(chosen.every(Boolean) && typeof selection?.select === 'function' && typeof selection?.deselectAll === 'function',
    'The requested scenario rows cannot be selected in the visible table');
  if (!request.apply) return {nodes:current, ids:current?.map(node => node.FGuid).sort() ?? null};
  if (chosen.length) selection.select(chosen);
  else selection.deselectAll();
  return true;
}

export function inspectorPanel(rt, {control, model}) {
  const toggle = rt.native(control('btnTogglePropInspector'));
  const panel = control('PropertyInspector');
  const owner = model.FPropertyInspector;
  const ownedPanel = owner?.FView?.el?.dom;
  if ((!toggle || toggle.pressed === false) && !panel && !rt.visible(ownedPanel)) return {open:false, card:'closed'};
  if (toggle?.pressed !== true || !panel || panel !== ownedPanel) return null;
  const element = control('PropertyInspector;trpInspector');
  const stub = control('PropertyInspector;cntStubView');
  const label = control('PropertyInspector;lblStubView');
  const active = owner.FView.getLayout?.()?.getActiveItem?.();
  const tree = panel.contains(element) ? rt.native(element) : null;
  const stubCmp = panel.contains(stub) && stub.contains(label) && rt.native(label) && rt.native(stub);
  if ((tree && stubCmp) || (active && active !== (tree || stubCmp))) return null;
  const stubText = stubCmp ? rt.text(label) : '';
  const card = tree && !stubCmp ? 'tree' :
    stubText === 'Узел заблокирован, попробуйте позже' ? 'locked' :
    stubText === 'Выделите узел, чтобы посмотреть его свойства' ? 'prompt' : 'unknown';
  return {open:true, tree, stub:Boolean(stubCmp), owner, element, card};
}

export function inspectorRecords({tree, stub, element, owner}, node) {
  if (!tree || stub || node.FLocked === true || node.FRunning === true || element.closest('.x-masked') ||
    !node.data || owner.FModelNode !== node.data) return null;
  const store = tree.getStore?.();
  if (store?.isLoading?.() !== false) return null;
  // The memory proxy stays idle while Studio fills the tree between beginUpdate and endUpdate.
  if (store.updating > 0 || store.isUpdating?.() === true) return null;
  const storeRoot = store.getRoot?.();
  const root = tree.getRootNode?.() ?? storeRoot;
  const records = store.getRange?.();
  if (!root || (storeRoot && storeRoot !== root) || typeof root.data?.text !== 'string' || !root.data.text ||
    typeof node.FLabel?.FRawValue !== 'string' || root.data.DisplayValue !== node.FLabel.FRawValue ||
    !Array.isArray(records) || records[0] !== root || records.length !== store.getCount?.()) return null;
  const visible = new Set(records);
  const seen = new Set();
  const rootChildren = new Set(root.childNodes ?? []);
  if (visible.size !== records.length) return null;
  for (const record of records) {
    const parent = record.parentNode ?? (rootChildren.has(record) ? root : null);
    if (record !== root && (!seen.has(parent) || parent.isExpanded?.() === false) ||
      record.isLoading?.() === true || record.data?.loading === true) return null;
    if (record.isExpanded?.() === true && (record.data?.expandable === true && !record.childNodes?.length ||
      (record.childNodes ?? []).some(child => !visible.has(child)))) return null;
    seen.add(record);
  }
  return {root, records};
}

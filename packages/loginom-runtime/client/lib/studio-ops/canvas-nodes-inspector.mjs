import {canvasOperation} from './canvas-nodes-browser.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

export const canvasNodesInspectorOp = canvasOperation({
  name:'inspector', actions:['read', 'expand'], writable:false,
  description:'Read or expand a visible property inspector branch for one already selected node in the prepared graph. See references/studio/canvas-nodes-inspector.md.',
  inputs:{node_id:STUDIO_ID_SCHEMA, branch:{type:'array', minItems:1, maxItems:12, items:{type:'string', minLength:1, maxLength:200}}},
  prepare({action, node_id, branch}) {
    if (!node_id) throw Error('Supply the ID of the single selected node');
    if ((action === 'expand') !== Boolean(branch)) throw Error('Supply a branch path only for expand');
  },
  output:{
    node_id:STUDIO_ID_SCHEMA,
    columns:{type:'array', minItems:2, maxItems:2, items:{type:'string'}},
    rows:{type:'array', minItems:1, maxItems:200, items:studioObjectSchema({
      property:{type:'string'}, value:{type:['string', 'null']}, depth:{type:'integer', minimum:0},
    })},
  },
  runner:runInspector, extras:[readInspector, inspectorPanel, inspectorRecords],
});

async function runInspector(page, task, runtime, poll, _evaluate, surface, receipt, readInspector, panelState, recordsFor) {
  const {action, branch, ...ids} = task.parameters;
  const read = apply => page.evaluate(
    '(' + readInspector + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, apply}) + ',' + surface + ',' + panelState + ',' + recordsFor + ')',
  );
  let effect = false;
  try {
    let properties = await poll(page, task.deadline, () => read(false), {label:'the selected node’s property tree'});
    if (action === 'expand' && !properties.expanded) {
      effect = true;
      if (!await read(true)) throw Error('The property branch changed before expansion');
      properties = await poll(page, task.deadline, async () => {
        const current = await read(false);
        return current?.expanded ? current : null;
      }, {label:'the expanded inspector branch'});
    }
    const {columns, rows} = properties;
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:effect, output:{...ids, columns, rows}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT', message:String(error.message).slice(0, 240),
    });
  }
}

function readInspector(rt, {task, apply}, surface, panelState, recordsFor) {
  const state = surface(rt, task);
  if (!state) return null;
  rt.need(state.view === 'graph', 'Select one node in the prepared graph');
  const {graph, model, control} = state;
  const nodes = model.FDiagram.FNodes?.FCollection;
  const node = rt.one((nodes ?? []).filter(node => node.FGuid === task.parameters.node_id), 'inspector node');
  const cells = graph.getSelectionCells();
  rt.need(node?.data && cells.length === 1 && cells[0] === node.FCell, 'The requested node is not the sole selection');
  const panel = panelState(rt, state);
  rt.need(panel?.open && (panel.tree || panel.stub), 'Open the property inspector in the active form first');
  const ready = recordsFor(panel, node);
  if (!ready) return null;
  const {root, records} = ready;

  const prefix = 'PropertyInspector;trpInspector;headercontainer;';
  const columns = ['text', 'DisplayValue'].map(name => rt.text(control(prefix + name)));
  rt.need(columns.every(Boolean) && records.length <= 200, 'The property tree is incomplete or too large');

  let branch = root;
  for (const label of task.parameters.branch ?? []) {
    const children = records.filter(record => record.parentNode === branch && record.data?.text === label);
    branch = rt.one(children, 'inspector branch');
    rt.need(branch, 'The requested property branch is not visible');
  }
  const expanded = branch.isExpanded?.();
  if (task.parameters.branch) {
    if (!apply && branch.isLoading?.() === true) return null;
    rt.need(typeof expanded === 'boolean' && typeof branch.expand === 'function', 'The property row cannot be expanded');
    if (apply) {
      if (!expanded) branch.expand(false);
      return true;
    }
    if (expanded === true && Array.isArray(branch.childNodes) &&
      branch.childNodes.some(child => !records.includes(child))) return null;
  }

  const rows = records.map(record => {
    let parent = record;
    let depth = 0;
    while (parent && parent !== root && depth < records.length) {
      parent = parent.parentNode;
      depth += 1;
    }
    const {text, DisplayValue} = record.data ?? {};
    rt.need(parent === root && typeof text === 'string', 'The property row does not belong to the inspector root');
    return {property:text, value:DisplayValue == null ? null : String(DisplayValue), depth};
  });
  return {columns, rows, expanded};
}

export function inspectorPanel(rt, {control, model}) {
  const toggle = rt.native(control('btnTogglePropInspector'));
  const panel = control('PropertyInspector');
  const owner = model.FPropertyInspector;
  const ownedPanel = owner?.FView?.el?.dom;
  if ((!toggle || toggle.pressed === false) && !panel && !rt.visible(ownedPanel)) return {open:false};
  if (toggle?.pressed !== true || !panel || panel !== ownedPanel) return null;
  const element = control('PropertyInspector;trpInspector');
  const stub = control('PropertyInspector;cntStubView');
  const label = control('PropertyInspector;lblStubView');
  const tree = panel.contains(element) ? rt.native(element) : null;
  const stubVisible = Boolean(panel.contains(stub) && stub.contains(label) && rt.native(stub) && rt.native(label));
  return {open:true, tree, stub:stubVisible, owner, element};
}

export function inspectorRecords({tree, stub, element, owner}, node) {
  if (!tree || stub || node.FLocked === true || node.FRunning === true || element.closest('.x-masked') ||
    !node.data || owner.FModelNode !== node.data) return null;
  const store = tree.getStore?.();
  if (store?.isLoading?.() !== false) return null;
  // The memory proxy stays idle while Studio fills the tree between beginUpdate and endUpdate.
  if (store.updating > 0 || store.isUpdating?.() === true) return null;
  const root = tree.getRootNode?.() ?? store.getRoot?.();
  const records = store.getRange?.();
  if (!root || typeof node.FLabel?.FRawValue !== 'string' || root.data?.DisplayValue !== node.FLabel.FRawValue ||
    !Array.isArray(records) || !records.includes(root) || records.length !== store.getCount?.()) return null;
  return {root, records};
}

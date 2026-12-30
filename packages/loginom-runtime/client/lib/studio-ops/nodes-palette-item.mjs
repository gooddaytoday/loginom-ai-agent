import {canvasCommandState, canvasOperation} from './canvas-nodes-browser.mjs';
import {paletteRowRecord, readPaletteTree} from './nodes-palette.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const commands = {
  standard: ['mniAddNewNode', 'mniAddToFavorite', 'mniRemoveFromFavorite', 'mniRemoveFromFrequentlyUsed'],
  derived: ['mniAddExecNode', 'mniAddLoop', 'mniAddDerivedNode', 'mniTuneDerivedVendor', 'mniDeleteDerivedVendor',
    'mniReCreateNodeForVendor', 'mniGoToDerivedVendors', 'mniGoToDerivedVendor', 'mniGoToBaseNodeOfDerived'],
  connections: ['mniGoToConnections', 'mniGoToConnection', 'mniAddConnectionReferenceNode',
    'mniAddConnectionInheritedNode', 'mniSetupConnection'],
};
const placements = {execute: 'mniAddExecNode', loop: 'mniAddLoop', derived: 'mniAddDerivedNode'};
const added = studioObjectSchema({
  node_id: STUDIO_ID_SCHEMA, x: {type: 'number'}, y: {type: 'number'}, selected: {type: 'boolean'}, label: {type: ['string', 'null']},
});

const paletteItemOperation = canvasOperation({
  name: 'palette_item',
  actions: ['inspect_commands', 'add'],
  writable: false,
  description: 'Read an exact visible palette row’s menu. Add a standard component, Quick Access shortcut or derived instance by path and GUID.',
  inputs: {
    section: {enum: Object.keys(commands)},
    mode: {enum: Object.keys(placements)},
    path: {type: 'array', minItems: 1, maxItems: 32, items: {type: 'string', maxLength: 240}},
    guid: {type: 'string', minLength: 1, maxLength: 128},
  },
  prepare({action, section, path, guid, mode}) {
    if (!section || !path || (action === 'add' && (!guid || section === 'connections')) ||
      Boolean(mode) !== (section === 'derived' && action === 'add'))
      throw Error('Supply an exact palette row and GUID when inserting, and a mode for derived instances');
  },
  output: {
    section: {enum: Object.keys(commands)},
    path: {type: 'array', items: {type: 'string'}},
    guid: {type: ['string', 'null']},
    commands: {type: 'array', items: studioObjectSchema({
      id: {type: 'string'}, state: {enum: ['available', 'disabled', 'unavailable']},
    })},
    added: {anyOf: [added, {type: 'null'}]},
  },
  runner: runPaletteItem,
  extras: [paletteItem, readPaletteTree, paletteRowRecord, canvasCommandState, commands, placements, graphInventory],
});

export const nodesPaletteItemOp = {...paletteItemOperation, mutates_package: true};

async function runPaletteItem(page, task, runtime, poll, _evaluate, surface, receipt, item, readTree, rowRecord,
  commandState, commands, placements, inventory) {
  const {action, section, path, document_id, workflow_id} = task.parameters;
  const read = (phase, baseline) => page.evaluate(
    `(${item})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, phase, baseline, commands, placements})},` +
    `${surface},${readTree},${rowRecord},${commandState},${inventory})`,
  );
  let effect = false;
  let waitingForDerivedAdd = false;
  try {
    let source = await poll(page, task.deadline, () => read('row'), {label: 'the addressed palette row'});
    if (!source.point) throw Error('Expose the exact palette row before using its menu');
    effect = true;
    if (!source.selected) {
      await page.mouse.click(source.point.x, source.point.y);
      source = await poll(page, task.deadline, async () => {
        const next = await read('row');
        return next?.selected && next.point ? next : null;
      }, {label: 'the exact selected palette row'});
    }
    await page.mouse.click(source.point.x, source.point.y, {button: 'right'});
    waitingForDerivedAdd = section === 'derived' && action === 'add';
    let quietSince;
    const menu = await poll(page, task.deadline, async () => {
      const current = await read('menu', source);
      if (!current || current.tid !== null) {
        quietSince = undefined;
        return current?.awaitingEnable ? null : current;
      }
      quietSince ??= Date.now();
      return Date.now() - quietSince >= 400 ? current : null;
    }, {label: 'the owned palette row menu'});
    let added = null;
    if (action === 'add' && menu.add) {
      if (waitingForDerivedAdd && Date.now() >= task.deadline)
        throw Error('Timed out waiting for the owned palette row menu');
      waitingForDerivedAdd = false;
      await page.mouse.click(menu.add.x, menu.add.y);
      added = await poll(page, task.deadline, () => read('added', source.graph), {label: 'one new node from the selected component'});
    } else if (menu.tid !== null) {
      await poll(page, task.deadline, () => read('close', menu.tid), {label: 'closing the owned palette row menu'});
      await poll(page, task.deadline, () => read('row'), {label: 'the palette after closing the menu'});
      if (action === 'add') {
        return receipt(task, {actionKey: task.key, status: 'NOT_APPLIED', code: 'CANVAS_NODES_PREFLIGHT',
          message: 'Add node is disabled or absent for the selected component'});
      }
    }
    return receipt(task, {actionKey: task.key, status: 'SUCCEEDED', effectPossible: Boolean(added),
      output: {document_id, workflow_id, section, path, guid: source.guid, commands: menu.commands, added}});
  } catch (error) {
    const cleanupComplete = !effect;
    if (waitingForDerivedAdd && Date.now() >= task.deadline) effect = false;
    return receipt(task, {
      actionKey: task.key, status: effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: effect,
      cleanupComplete, code: effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message: String(error.message).slice(0, 240),
    });
  }
}

async function paletteItem(rt, {task, phase, baseline, commands, placements}, surface, readTree, rowRecord, commandState, inventory) {
  const allowMenus = ['menu', 'close'].includes(phase);
  const state = surface(rt, task, {allowMenus});
  if (!state) return null;
  const {action, section, path, guid, mode} = task.parameters;
  if (action === 'add') rt.need(state.view === 'graph' && !state.readOnly, 'A writable scenario graph is required');
  const treeName = {standard: 'pnlVendors', derived: 'pnlDerivedVendors', connections: 'pnlConnections'}[section];
  const tree = state.control(treeName);
  const panel = state.control('pnlVendorsAccordeon');
  const container = state.control(treeName + 'Container');
  if (!tree || !container || !panel?.contains(container) || !container.contains(tree) ||
    rt.native(container)?.collapsed !== false) return null;
  const nativeTree = rt.native(tree);
  const view = nativeTree?.getView?.() ?? rt.native(state.control(treeName + ';tree'));
  const normalize = value => String(value ?? '').replace(/^\{|\}$/g, '').toLowerCase();
  const items = await readTree(rt, tree, view, rowRecord, section);
  if (!items) return null;
  const match = rt.one(items.filter(({row}) => JSON.stringify(path) === JSON.stringify(row.path) &&
    (!guid || normalize(row.guid) === normalize(guid))), 'palette row identity');
  if (!match) return null;

  let allowed = true;
  if (phase === 'menu' && section === 'derived' && action === 'add') {
    const {bg, safeCast, SetOf} = globalThis;
    const type = bg?.IBGDerivedModelComponentVendor;
    const vendor = type && typeof safeCast === 'function' && await safeCast(await match.record.data.vendor, type);
    const targets = await vendor?.Targets;
    const target = bg?.TBGDerivedModelComponentTarget?.[mode === 'derived' ? 'ctDerivedNode' : 'ctExecNode'];
    allowed = targets != null && target != null && typeof SetOf?.in === 'function'
      ? SetOf.in(target, targets)
      : Number.isInteger(targets) && Boolean(targets & (mode === 'derived' ? 2 : 1));
  }
  const currentSurface = surface(rt, task, {allowMenus});
  if (currentSurface?.model !== state.model || currentSurface.control(treeName) !== tree) return null;

  if (phase === 'added') {
    const {nodes, links} = inventory(rt, state.model);
    const before = new Set(baseline.nodes.map(node => node.node_id));
    const preserved = nodes.filter(node => before.has(node.node_id));
    const added = nodes.filter(node => !before.has(node.node_id));
    rt.need(JSON.stringify(preserved) === JSON.stringify(baseline.nodes) && JSON.stringify(links) === JSON.stringify(baseline.links) &&
      added.length <= 1, 'Unexpected graph changes during palette insertion');
    if (!added.length) return null;
    const native = state.model.FDiagram.FNodes.FCollection.find(node => node.FGuid === added[0].node_id);
    if (section === 'derived') {
      const types = globalThis.mx?.node;
      const is = type => typeof types?.[type] === 'function' && native instanceof types[type];
      const loop = is('LoopNode');
      const execute = is('ExecuteNode') && !loop;
      rt.need(mode === 'execute' ? execute : mode === 'loop' ? loop :
        (is('GenericInheritedNode') || is('InheritedNode')) && !loop && !execute,
      'The placed instance has a different node type');
    }
    const data = await native.GetData?.();
    if (section === 'standard') {
      const expectedVendor = match.record.data.vendor;
      const vendor = await data?.Vendor;
      const expectedIcon = match.record.data.iconCls;
      const icon = native.FIconCls;
      if (expectedIcon && icon) rt.need(icon === expectedIcon, 'The inserted node has a different component icon');
      if (!expectedVendor || typeof expectedVendor !== 'object' || !vendor || typeof vendor !== 'object') return null;
      const sameVendor = await globalThis.bg?.ObjectEquals?.(expectedVendor, vendor);
      rt.need(sameVendor !== false, 'The inserted node has a different component vendor');
      if (sameVendor !== true || typeof expectedIcon !== 'string' || !expectedIcon || !icon) return null;
    } else if (mode === 'derived') {
      const vendor = await data?.Vendor;
      if (!vendor) return null;
      const linked = await state.model.FModelUnit.GetReferringVendorItem?.(vendor);
      const insertedGuid = (await linked?.VendorGuid) ?? (await vendor.Guid) ?? (await vendor.VendorGuid);
      rt.need(normalize(insertedGuid) === normalize(guid), 'The inserted node has a different component GUID');
    }
    const current = surface(rt, task);
    if (!current) return null;
    rt.need(current.model === state.model && !current.readOnly &&
      JSON.stringify(inventory(rt, current.model)) === JSON.stringify({nodes, links}),
    'The active scenario changed during palette insertion');
    const label = native.FLabel?.FRawValue ?? (await data?.DisplayName);
    return {...added[0], label: typeof label === 'string' ? label : null,
      selected: current.graph.getSelectionCells?.().includes(native.FCell) === true};
  }

  const record = match.record;
  const selection = nativeTree.getSelection?.() ?? nativeTree.getSelectionModel?.().getSelection?.();
  const selected = selection?.length === 1 && selection[0] === record;
  const rowText = () => rt.one(rt.all('[data-tid]', tree).filter(element => element.getAttribute('data-tid').endsWith(';TreeText') &&
    rowRecord(view, element) === record), 'visible palette row');
  const emptyPackageFolder = text => {
    if (action !== 'inspect_commands' || section !== 'connections' || path.length !== 1 || match.row.leaf
      || path[0] === 'Текущий модуль' || items.length !== 2 ||
      rt.native(currentSurface.control('txtConnectionFilterField'))?.getValue?.() !== '') return false;
    const {pkg,prefix} = rt.requireSession({writable:false});
    const packageSegment = path[0].replace(/\s/g, '_').replaceAll(',', '');
    return pkg.DisplayName === path[0] &&
      text?.getAttribute('data-tid') === prefix + ';ModelForm;pnlConnections;headercontainer;text_Root>' + packageSegment + ';TreeText' &&
      items.some(({row}) => row.path.length === 1 && row.path[0] === 'Текущий модуль');
  };
  if (phase === 'row') {
    if (action === 'add') rt.need(match.row.leaf, 'Choose a component leaf before inserting');
    const graph = action === 'add' ? inventory(rt, state.model) : null;
    if (graph) rt.need(graph.nodes.length < 200, 'Adding a node would exceed the 200-node graph limit');
    const text = rowText();
    const cell = text?.closest('td') ?? text;
    return {
      point: rt.hitPoint(text) ?? rt.hitPoint(cell), guid: match.row.guid, selected,
      emptyPackage: emptyPackageFolder(text),
      graph,
    };
  }

  const menu = rt.one(currentSurface.overlays.menus, 'palette row menu');
  if (!menu) {
    if (phase === 'close') return true;
    return baseline.emptyPackage && selected && emptyPackageFolder(rowText()) ? {tid:null,commands:[]} : null;
  }
  rt.need(selected, 'The menu no longer belongs to the selected palette row');
  const tid = menu.getAttribute('data-tid');
  rt.need((section === 'standard' ? tid === 'mnComponentsContextMenu' : /^mn(?:-\d+)?$/.test(tid))
    && (phase !== 'close' || tid === baseline), 'A different Studio context menu is visible');
  const defined = commands[section].map(id => ({id, element: rt.inside(menu, tid + ';' + id)}));
  rt.need(defined.some(({element}) => element), 'A different Studio context menu is visible');
  const cmp = rt.native(menu);
  const owner = cmp?.ownerCmp?.el?.dom;
  rt.need(!owner || tree.contains(owner) || owner.contains(tree), 'The context menu belongs to another Studio control');
  if (phase === 'close') {
    rt.need(typeof cmp?.hide === 'function', 'The palette row menu cannot be dismissed');
    cmp.hide();
    return true;
  }
  if (action === 'add') rt.need(JSON.stringify(inventory(rt, state.model)) === JSON.stringify(baseline.graph),
    'The scenario graph changed before inserting');
  const available = defined.map(({id, element}) => ({
    id, state: rt.native(element) ? commandState(element, rt.native(element)) : 'unavailable',
  }));
  const command = mode ? placements[mode] : 'mniAddNewNode';
  const commandAvailability = available.find(({id}) => id === command)?.state;
  const awaitingEnable = section === 'derived' && action === 'add' && allowed && commandAvailability === 'disabled';
  const addControl = allowed && commandAvailability === 'available'
    ? defined.find(({id}) => id === command)?.element : null;
  return {tid, commands: available, awaitingEnable, add: action === 'add' ? rt.hitPoint(addControl) : null};
}

export function graphInventory(rt, model) {
  const nativeNodes = model.FDiagram.FNodes?.FCollection;
  const nativeLinks = model.FDiagram.FLinks?.FCollection;
  rt.need(Array.isArray(nativeNodes) && nativeNodes.length <= 201 && Array.isArray(nativeLinks) && nativeLinks.length <= 512,
    'The active graph inventory is unavailable');
  const nodes = nativeNodes.map(node => ({
    node_id: node.FGuid, x: node.FCell?.geometry?.x, y: node.FCell?.geometry?.y,
  })).sort((a, b) => String(a.node_id).localeCompare(String(b.node_id)));
  const inheritance = globalThis.mx?.link?.InheritanceLink;
  const isInheritanceLink = link => typeof inheritance === 'function' ? link instanceof inheritance
    : link?.constructor?.name === 'InheritanceLink' && link.FSourcePort?.constructor?.name === 'InheritancePort' &&
      link.FTargetPort?.constructor?.name === 'InheritancePort';
  const links = nativeLinks.filter(link => !isInheritanceLink(link)).map(link => [
    link.FGuid, link.FSourcePort?.parent?.FGuid, link.FSourcePort?.FGuid,
    link.FTargetPort?.parent?.FGuid, link.FTargetPort?.FGuid,
  ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  rt.need(nodes.every(node => typeof node.node_id === 'string' && node.node_id && Number.isFinite(node.x) && Number.isFinite(node.y)) &&
    new Set(nodes.map(node => node.node_id)).size === nodes.length &&
    links.every(link => link.every(id => typeof id === 'string' && id)) &&
    new Set(links.map(link => link[0])).size === links.length, 'The active graph has ambiguous node or link identities');
  return {nodes, links};
}

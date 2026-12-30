import {makeAccessCode} from './access-manage.mjs';
import {prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const key = 'canvas.nodes.palette_navigation';
const actions = {enum: ['open_list', 'open_entry', 'go_to_base']};
const sections = {enum: ['derived', 'connections']};
const ids = {operation_id: STUDIO_ID_SCHEMA, document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA};
const guid = {type: 'string', minLength: 1, maxLength: 128};

export const nodesPaletteNavigationOp = {
  tool: {
    name: 'dock_canvas_nodes_palette_navigation',
    description: 'Visit the owning module’s derived component list, a derived base node or connections manager through the palette menu, verify the destination and return to the prepared scenario.',
    inputSchema: studioObjectSchema({
      ...ids, action: actions, section: sections, guid,
      path: {type: 'array', minItems: 1, maxItems: 32, items: {type: 'string', maxLength: 240}},
    }, [...Object.keys(ids), 'action', 'section', 'path']),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, capability: key, revision: '1', timeout_ms: 20_000,
    output_schema: studioObjectSchema({
      document_id: ids.document_id, workflow_id: ids.workflow_id, action: actions, section: sections,
      selected_guid: {type: ['string', 'null']}, row_count: {type: 'integer', minimum: 0}, base_node_id: ids.workflow_id,
      applied: {type: 'boolean'}, package_saved: {const: false},
    }, ['document_id', 'workflow_id', 'action', 'section', 'selected_guid', 'applied', 'package_saved']),
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  mutates_package: false,
  prepare(request, context) {
    const {action, section, path, guid} = request;
    const local = path[0] === 'Текущий модуль';
    if ((!local && (section !== 'derived' || action === 'open_list')) ||
      (action === 'go_to_base' && section !== 'derived') ||
      (action === 'open_list' ? path.length !== 1 || guid : path.length < 2 || !guid))
      throw Error('Address the current module folder or an exact supported entry by path and GUID');
    return prepareStudioScenario(request, context, {writable: false, extraTask: {writable: false, actionKey: key}});
  },
  browserCode: task => makeAccessCode(task, navigateFromPalette),
  verifyCode: task => makeAccessCode(task, navigateFromPalette, true),
  validateReceipt({parameters}, {status, output}) {
    if (status === 'SUCCEEDED' && (output.document_id !== parameters.document_id ||
      output.workflow_id !== parameters.workflow_id || output.section !== parameters.section ||
      output.action !== parameters.action || output.selected_guid !== (parameters.guid ?? null) ||
      (parameters.action === 'go_to_base' ? !output.base_node_id : !Number.isInteger(output.row_count))))
      throw Error('The confirmed palette navigation belongs to a different target');
  },
  uncertainCode: 'ACCESS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original navigation before clicking the palette again.',
};

async function navigateFromPalette({ui, task, context, entry, active, wait, matching, click, ready, guard, close, refuse, readStoreRows, contextMenu}) {
  const {action, section, path, guid} = task.parameters;
  const {model, prefix, workflow, pkg, controller} = context;
  const derived = section === 'derived';
  const baseRoute = action === 'go_to_base';
  const local = path[0] === 'Текущий модуль';
  const packageBase = baseRoute && !local && path[0] === pkg.DisplayName;
  const external = !local && !packageBase;
  if (baseRoute && external) refuse('DERIVED_BASE_UNVERIFIED');
  let module, rootModule;
  const ancestors = new Set();
  let ancestor = workflow.ParentNode;
  while (ancestor && ancestor !== pkg && !ancestors.has(ancestor)) {
    ancestors.add(ancestor);
    if (ancestor.FWorkflowNode?.ParentNode === ancestor) {
      module ??= ancestor;
      if (ancestor.ParentNode === pkg && ancestor.constructor?.name === 'ModelUnitItemTreeNode') rootModule = ancestor;
    }
    ancestor = ancestor.ParentNode;
  }
  if (ancestor !== pkg || !module) refuse('ACCESS_MODULE_UNAVAILABLE');
  const targetModule = packageBase ? rootModule : module;
  const target = external ? null : baseRoute ? targetModule?.FWorkflowNode : derived ? ui.one((module.FSubNodes?.FItems ?? []).filter(node =>
    node.constructor.name === 'VendorsTreeNode' || node.DisplayName === 'Компоненты'), 'module components list') :
    module.FConnectionsNode;
  if (!external && (!target || target.ParentNode !== targetModule)) refuse('ACCESS_MODULE_UNAVAILABLE');

  const treeName = derived ? 'pnlDerivedVendors' : 'pnlConnections';
  const modelForm = model.FView?.el?.dom;
  const pane = matching(prefix + ';ModelForm;' + treeName + 'Container', modelForm);
  const accordion = matching(prefix + ';ModelForm;pnlVendorsAccordeon', modelForm);
  const element = matching(prefix + ';ModelForm;' + treeName, pane);
  const tree = ui.native(element);
  if (!tree || !accordion?.contains(pane) || ui.native(pane)?.collapsed !== false)
    refuse('ACCESS_PALETTE_SECTION_UNAVAILABLE');
  const view = tree.getView?.() ?? ui.native(matching(prefix + ';ModelForm;' + treeName + ';tree', pane));
  const store = tree.getStore?.();
  const normalization = value => String(value ?? '').replace(/^\{|\}$/g, '').toLowerCase();
  const recordId = async data => {
    if (derived) {
      const definition = await data?.Data;
      return normalization((await data?.vendorGuid) ?? (await definition?.VendorGuid) ?? (await definition?.Guid) ?? (await data?.guid));
    }
    const node = await (data?.modelNode ?? data?.node ?? data?.Node ?? data?.Data);
    return normalization((await node?.Guid) ?? (await node?.FConnectionNode?.Guid) ??
      (await data?.guid) ?? (await data?.Guid) ?? (await data?.connectionGuid));
  };
  const entryOpen = action !== 'open_list';
  const record = await wait(async () => {
    if (store?.isLoading?.()) return null;
    let branch = store?.getRoot?.();
    for (const [i, label] of path.entries()) {
      if (!Array.isArray(branch?.childNodes) || branch.isLoading?.()) return null;
      const candidates = branch.childNodes.filter(child => child.data?.text === label);
      const addressed = entryOpen && i === path.length - 1
        ? (await Promise.all(candidates.map(async child => (await recordId(child.data)) === normalization(guid) ? child : null))).filter(Boolean)
        : candidates;
      branch = ui.one(addressed, 'palette navigation path');
    }
    const leaf = branch?.isLeaf?.() ?? branch?.data?.leaf;
    const currentConnectionsList = !entryOpen && section === 'connections' && path.length === 1 && !external;
    return branch && (Boolean(leaf) === entryOpen || currentConnectionsList) ? branch : null;
  }, 'ACCESS_PALETTE_ROW_UNAVAILABLE');
  if (!local && !await record.data.remoteNode) refuse('ACCESS_PALETTE_OWNER_UNVERIFIED');
  const modelNodeChildren = () => (target.FSubNodes?.FItems ?? []).filter(node =>
    node.ParentNode === target && node.constructor?.name === 'ModelNodeTreeNode');
  const baseId = async () => {
    const unit = await (packageBase ? targetModule.FModelUnit : model.FModelUnit);
    if (typeof unit?.FindReferringVendor === 'function') {
      const nodes = packageBase ? modelNodeChildren() : model.FDiagram?.FNodes?.FCollection ?? [];
      const matches = (await Promise.all(nodes.map(async node => {
        const data = await (packageBase ? node.FModelNode : node.GetData?.());
        const item = data && await unit.FindReferringVendor(data);
        return normalization(await item?.VendorGuid) === normalization(guid) ? node : null;
      }))).filter(Boolean);
      if (matches.length) return matches.length === 1 ? normalization(matches[0].FGuid) : '';
    }
    const type = globalThis.bg?.IBGDerivedModelComponentVendor;
    if (!type || typeof globalThis.safeCast !== 'function') return '';
    const vendor = await globalThis.safeCast(await record.data.vendor, type);
    const base = await vendor?.BaseComponent;
    return normalization(await (await base?.ParentNode)?.Guid);
  };
  const verifyBase = baseRoute && !external;
  const baseGuid = verifyBase ? await baseId() : null;
  if (verifyBase && (!/^[\w.:-]{1,128}$/.test(baseGuid) || controller.FMapStore?.GetNodeByRef(target)?.data?.node !== target))
    refuse('DERIVED_BASE_UNVERIFIED');
  const baseChildren = verifyBase ? modelNodeChildren().filter(node => normalization(node.FGuid) === baseGuid) : [];
  if (baseChildren.length > 1 || (packageBase && baseChildren.length !== 1)) refuse('DERIVED_BASE_UNVERIFIED');
  const [baseChild] = baseChildren;
  const row = ui.one(ui.all('[data-tid]', element).filter(label => {
    if (!label.getAttribute('data-tid').endsWith(';TreeText')) return false;
    const tr = label.closest('tr');
    const table = tr?.closest('table[data-boundview]');
    return ((table && view?.getRecord?.(table)) ?? (tr && view?.getRecord?.(tr))) === record;
  }), 'visible palette navigation row');
  const selection = tree.getSelectionModel?.();
  if (!row || !selection) refuse('ACCESS_PALETTE_ROW_UNAVAILABLE');

  const before = selection.getSelection().slice();
  entry.restoreView = () => {
    if (before.length) selection.select(before);
    else selection.deselectAll();
  };
  guard();
  if (before.length !== 1 || before[0] !== record) selection.select(record);
  const command = baseRoute ? 'mniGoToBaseNodeOfDerived' : derived ? entryOpen ? 'mniGoToDerivedVendor' : 'mniGoToDerivedVendors' :
    entryOpen ? 'mniGoToConnection' : 'mniGoToConnections';
  const {control, menu} = await contextMenu(row, 'mn;' + command);
  const menuOwner = ui.native(menu)?.ownerCmp?.el?.dom;
  if (menuOwner && !element.contains(menuOwner) && !menuOwner.contains(element)) {
    delete entry.menu;
    refuse('ACCESS_PALETTE_MENU_UNVERIFIED');
  }
  const targetChild = target && entryOpen && !baseRoute ? ui.one((await Promise.all(
    (target.FSubNodes?.FItems ?? []).map(async node => {
      if (node.ParentNode !== target || (derived && node.constructor?.name !== 'VendorTreeNode')) return null;
      const id = derived
        ? normalization((await node.FVendor?.VendorGuid) ?? (await node.FVendor?.get_VendorGuid?.()))
        : await recordId({node});
      return id === normalization(guid) ? node : null;
    }),
  )).filter(Boolean), 'addressed list entry') : null;
  const recordStillMatches = !entryOpen || await recordId(record.data) === normalization(guid);
  const baseStillMatches = !verifyBase || (await baseId() === baseGuid && target.ParentNode === targetModule &&
    (!baseChild || baseChild.ParentNode === target));
  const picked = selection.getSelection();
  if (!menu?.contains(control) || picked.length !== 1 || picked[0] !== record ||
    !recordStillMatches || !baseStillMatches)
    refuse('ACCESS_PALETTE_MENU_UNVERIFIED');

  if (target) entry.routes.add(target);
  // wait() guards the active node before it reads the destination form.
  if (targetChild) entry.routes.add(targetChild);
  if (baseChild) entry.routes.add(baseChild);
  click(control, {menu, effect: true});
  if (external) {
    const {box,no} = await wait(() => {
      const message = matching('msgbox;cnt;cnt;cmp') ?? matching('msgbox;cnt;cnt');
      const box = message?.closest('.x-message-box');
      if (!box || ui.text(matching('msgbox;p.h;p.t',box)) !== 'Loginom 7.4.2') return null;
      const text = ui.text(message);
      const question = text.match(/^В открытых пакетах не найден связанный производный компонент:\s*(.+?)\s*Попробовать открыть пакет\?$/i);
      if (!question) return null;
      const subject = question[1].toLowerCase();
      const identifies = value => {
        const index = value ? subject.indexOf(value) : -1;
        const word = /[\p{L}\p{N}_-]/u;
        return index >= 0 && !word.test(subject[index - 1] ?? '') &&
          !word.test(subject[index + value.length] ?? '');
      };
      if (!identifies(normalization(guid)) && !identifies(path.at(-1).toLowerCase())) return null;
      const no = matching('msgbox;tlb;no',box), yes = matching('msgbox;tlb;yes',box);
      return ui.text(no) === 'Нет' && ui.text(yes) === 'Открыть' && ready(box) ? {box,no} : null;
    }, 'ACCESS_EXTERNAL_OWNER_UNVERIFIED');
    entry.dialogs.add(box);
    await close(box,no);
    await wait(() => active() === workflow && ready(), 'ACCESS_PALETTE_DESTINATION_UNVERIFIED');
    entry.effect = false;
    refuse('ACCESS_EXTERNAL_OWNER_CLOSED');
  }
  if (baseRoute) {
    const node = await wait(() => {
      const view = controller.FController;
      const root = matching(prefix + ';ModelForm');
      const canvas = root && matching(prefix + ';ModelForm;cmpDiagram',root);
      const diagram = view?.FDiagram;
      const current = active();
      const verifiedChild = baseChild && current === baseChild && baseChild.ParentNode === target &&
        normalization(baseChild.FGuid) === baseGuid;
      if ((!verifiedChild && (packageBase || current !== target)) || !root || !canvas || view.FView?.el?.dom !== root ||
        diagram?.FmxGraph?.container !== canvas || !ready()) return null;
      return ui.one((diagram.FNodes?.FCollection ?? []).filter(node => normalization(node.FGuid) === baseGuid),
        'verified base node');
    }, 'DERIVED_BASE_UNVERIFIED');
    return {section, selected_guid: guid, base_node_id: node.FGuid};
  }
  const result = await wait(async () => {
    const view = controller.FController;
    const name = derived ? 'VendorsListForm' : 'ConnectionsViewWizard';
    const root = matching(prefix + ';' + name);
    const currentNode = active();
    const owned = currentNode === target || (currentNode === targetChild && targetChild?.ParentNode === target);
    if (!root || !owned || target.ParentNode !== module || view?.FView?.el?.dom !== root || !ready()) return null;
    const list = derived ? ui.native(matching('ListView', root)) : view.ListView;
    const rows = readStoreRows(derived ? list?.getStore?.() : view.Store);
    if (!rows.complete) return null;
    if (entryOpen) {
      const current = derived ? list?.getSelectionModel?.()?.getSelection?.() :
        globalThis.bg.ext.GetSelectedGridRecords?.(list);
      if (current?.length !== 1 || !rows.items.includes(current[0]) ||
        await recordId(current[0].data) !== normalization(guid)) return null;
    }
    return {selected_guid: guid ?? null, row_count: rows.items.length};
  }, 'ACCESS_PALETTE_DESTINATION_UNVERIFIED');
  return {section, ...result};
}

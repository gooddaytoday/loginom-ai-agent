import {makeAccessCode} from './access-manage.mjs';
import {prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const key = 'canvas.nodes.palette_navigation';
const actions = {enum: ['open_list', 'open_entry']};
const sections = {enum: ['derived', 'connections']};
const ids = {operation_id: STUDIO_ID_SCHEMA, document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA};
const guid = {type: 'string', minLength: 1, maxLength: 128};

export const nodesPaletteNavigationOp = {
  tool: {
    name: 'dock_canvas_nodes_palette_navigation',
    description: 'Visit the current module’s derived component list or connections manager through its palette menu, verify the destination, and return to the prepared scenario.',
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
      selected_guid: {type: ['string', 'null']}, row_count: {type: 'integer', minimum: 0},
      applied: {type: 'boolean'}, package_saved: {const: false},
    }),
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const {action, path, guid} = request;
    if (path[0] !== 'Текущий модуль' || (action === 'open_entry' ? path.length < 2 || !guid : path.length !== 1 || guid))
      throw Error('Address the current module folder, or an exact entry inside it by path and GUID');
    return prepareStudioScenario(request, context, {writable: false, extraTask: {writable: false, actionKey: key}});
  },
  browserCode: task => makeAccessCode(task, navigateFromPalette),
  verifyCode: task => makeAccessCode(task, navigateFromPalette, true),
  validateReceipt({parameters}, {status, output}) {
    if (status === 'SUCCEEDED' && (output.document_id !== parameters.document_id ||
      output.workflow_id !== parameters.workflow_id || output.section !== parameters.section ||
      output.action !== parameters.action || output.selected_guid !== (parameters.guid ?? null)))
      throw Error('The confirmed palette navigation belongs to a different target');
  },
  uncertainCode: 'ACCESS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original navigation before clicking the palette again.',
};

async function navigateFromPalette({ui, task, context, entry, active, wait, matching, click, ready, refuse, readStoreRows, contextMenu}) {
  const {action, section, path, guid} = task.parameters;
  const {model, prefix, workflow, pkg, controller} = context;
  const derived = section === 'derived';
  const module = workflow.ParentNode;
  if (!module || module === pkg) refuse('ACCESS_MODULE_UNAVAILABLE');
  const target = derived ? ui.one((module.FSubNodes?.FItems ?? []).filter(node =>
    node.constructor.name === 'VendorsTreeNode' || node.DisplayName === 'Компоненты'), 'module components list') :
    module.FConnectionsNode;
  if (!target || (!derived && module.FWorkflowNode !== workflow)) refuse('ACCESS_MODULE_UNAVAILABLE');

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
    if (derived) return normalization(data?.vendorGuid ?? (await data?.Data?.VendorGuid) ?? (await data?.Data?.Guid));
    const node = data?.modelNode ?? data?.node ?? data?.Node ?? data?.Data;
    return normalization((await node?.Guid) ?? data?.guid ?? data?.Guid ?? data?.connectionGuid);
  };
  const entryOpen = action === 'open_entry';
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
    return branch && Boolean(leaf) === entryOpen ? branch : null;
  }, 'ACCESS_PALETTE_ROW_UNAVAILABLE');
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
  if (before.length !== 1 || before[0] !== record) selection.select(record);
  const command = derived ? entryOpen ? 'mniGoToDerivedVendor' : 'mniGoToDerivedVendors' :
    entryOpen ? 'mniGoToConnection' : 'mniGoToConnections';
  const {control, menu} = await contextMenu(row, 'mn;' + command);
  const menuOwner = ui.native(menu)?.ownerCmp?.el?.dom;
  const picked = selection.getSelection();
  if (!menu || picked.length !== 1 || picked[0] !== record ||
    (entryOpen && await recordId(record.data) !== normalization(guid)) ||
    (menuOwner && !element.contains(menuOwner) && !menuOwner.contains(element)))
    refuse('ACCESS_PALETTE_MENU_UNVERIFIED');

  entry.routes.add(target);
  click(control, {menu, effect: true});
  const result = await wait(async () => {
    const view = controller.FController;
    const name = derived ? 'VendorsListForm' : 'ConnectionsViewWizard';
    const root = matching(prefix + ';' + name);
    if (!root || active() !== target || view?.FView?.el?.dom !== root || !ready()) return null;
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

import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {panelSurface} from './preview-panel-browser.mjs';
import {runPreviewPanel, previewPanelWireBytes} from './preview-panel-actions.mjs';

const key = 'preview.panel';
const uncertain = 'PREVIEW_PANEL_UNCONFIRMED';
const id = STUDIO_ID_SCHEMA;
const bool = {type: 'boolean'};
const str = {type: 'string'};
const count = {type: 'integer', minimum: 0};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const kinds = ['table', 'variables', 'tree'];
const actions = ['inspect', 'open', 'set_placement', 'select_tab', 'select_canvas', 'inspect_port_menu'];
const triggers = ['port_menu', 'double_click', 'f3', 'splitter'];
const placements = ['dock_bottom', 'maximize', 'restore', 'close', 'collapse_splitter', 'backdrop_click', 'escape'];
const identity = {document_id: id, workflow_id: id};
const target = ['node_id', 'port_kind', 'port_index'];
const select = [...target, 'node_ids'];
const requestFields = {
  inspect: [],
  open: ['trigger', ...select, 'keep_selection', 'keep_focus'],
  set_placement: ['placement', 'focus_target'],
  select_tab: ['tab_index', 'tab_title'],
  select_canvas: [...select, 'toggle_inspector'],
  inspect_port_menu: [...target, 'port_direction'],
};

function normalize(request) {
  const {action, node_id, node_ids, port_kind, port_index, keep_selection, keep_focus, placement, focus_target,
    tab_index, tab_title, trigger = 'port_menu'} = request;
  const hasSelection = node_id !== undefined || node_ids !== undefined;
  const valid = (condition, reason) => {
    if (!condition) throw Error('PREVIEW_PANEL_INVALID: ' + reason);
  };
  valid(Object.keys(request).every(field => ['operation_id', ...Object.keys(identity), 'action',
    ...requestFields[action]].includes(field)), 'Unexpected field for the action');
  valid(!(node_id && node_ids) && (!(port_kind || port_index !== undefined) || node_id), 'Specify one target');
  valid(port_kind !== 'order' || action === 'inspect_port_menu', 'Order ports are available for menu inspection');
  if (action === 'open') {
    valid(trigger === 'f3' || (keep_selection === undefined && keep_focus === undefined && !node_ids),
      'Selection and focus options require F3');
    valid(!(keep_selection && hasSelection) && !(keep_focus && (hasSelection || keep_selection === false)),
      'Preserved selection or focus conflicts with an explicit selection change');
    valid(trigger === 'splitter' ? !hasSelection : trigger === 'f3' || node_id, 'Invalid target for trigger');
    return {...request, trigger};
  }
  if (action === 'set_placement') {
    valid(placement && (!focus_target || placement === 'escape'), 'Specify placement and use focus_target with escape');
    return {...request, ...(placement === 'escape' ? {focus_target: focus_target ?? 'current'} : {})};
  }
  if (action === 'select_tab') valid((tab_index !== undefined) !== (tab_title !== undefined), 'Specify one tab selector');
  if (action === 'select_canvas') {
    valid(node_ids || (node_id && port_kind) || (!hasSelection && request.toggle_inspector === true),
      'Specify node_ids, an output port, or an inspector toggle');
  }
  if (action === 'inspect_port_menu') {
    valid(node_id && port_kind && request.port_direction, 'Specify a node, port kind and direction');
  }
  return request;
}

const menu = studioObjectSchema({
  items: {type: 'array', items: studioObjectSchema({tid: str, label: str, disabled: bool})},
  has_preview: bool, has_configure: bool, has_rename: bool, has_delete: bool,
});
const output = studioObjectSchema({
  ...identity, action: {enum: actions}, package_saved: {const: false}, execution_started: {const: false},
  visible: bool, placement: {enum: ['closed', 'window', 'maximized', 'docked_bottom']}, panel_collapsed: bool,
  stored_enabled: bool, stored_position: {enum: [0, 1, 2]}, inspector_visible: bool,
  state: {enum: ['closed', 'no_selection', 'inactive', 'empty_table', 'ready']}, status_message: str,
  active_node_id: nullable(id), active_port_guid: nullable(id), active_port_kind: nullable({enum: kinds}),
  title: str, tabs: {type: 'array', items: studioObjectSchema({index: count, title: str, active: bool})},
  view_kind: nullable({enum: ['grid', 'form', 'variables', 'tree']}),
  summary: studioObjectSchema(Object.fromEntries(
    ['row_count', 'column_count', 'variable_count', 'visible_tree_rows'].map(name => [name, nullable(count)]))),
  focused_inside: bool, focused_control: {enum: ['none', 'cell', 'search', 'row_number', 'toolbar', 'window']},
  selected_canvas_nodes: {type: 'array', items: id}, menu,
}, [...Object.keys(identity), 'action', 'package_saved', 'execution_started', 'visible', 'placement', 'panel_collapsed',
  'stored_enabled', 'stored_position', 'inspector_visible', 'state', 'status_message', 'active_node_id', 'active_port_guid',
  'active_port_kind', 'title', 'tabs', 'view_kind', 'summary', 'focused_inside', 'focused_control', 'selected_canvas_nodes']);

const browserArgs = [panelSurface, makeStudioReceipt, previewPanelWireBytes, USER_PREVIEW_WIRE_BUDGET];
export const previewPanelOp = {
  mutates_package: false,
  tool: {
    name: 'dock_preview_panel',
    description: 'Inspect and control the Quick Preview shell in a prepared Studio 7.4.2 workflow, including read-only packages. '
      + 'Open via port_menu, double_click, f3 or splitter, change placement, select tabs or canvas targets, '
      + 'and inspect input/output port menus. See references/studio/preview-panel.md.',
    inputSchema: studioObjectSchema({
      operation_id: id, ...identity, action: {enum: actions}, trigger: {enum: triggers},
      node_id: id, node_ids: {type: 'array', items: id, uniqueItems: true},
      port_kind: {enum: [...kinds, 'order']}, port_index: {...count, maximum: 99},
      port_direction: {enum: ['input', 'output']}, keep_selection: bool, keep_focus: bool,
      placement: {enum: placements}, focus_target: {enum: ['current', 'cell', 'search', 'row_number', 'canvas']},
      tab_index: count, tab_title: {...str, minLength: 1}, toggle_inspector: bool,
    }, ['operation_id', ...Object.keys(identity), 'action']),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 20_000, output_schema: output},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Quick Preview operation before repeating any UI action.',
  prepare(request, context) {
    return prepareStudioScenario(normalize(request), context, {writable: false});
  },
  browserCode: task => makeStudioBrowserCode(runPreviewPanel, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runPreviewPanel, task, ...browserArgs),
  validateReceipt(operation, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const o = receipt.output;
    if (Object.keys(identity).some(name => o[name] !== operation.parameters[name])
        || o.action !== operation.parameters.action || o.package_saved !== false || o.execution_started !== false
        || Boolean(o.menu) !== (o.action === 'inspect_port_menu')
        || o.visible !== (o.placement !== 'closed') || o.visible !== (o.state !== 'closed')
        || previewPanelWireBytes(receipt) > USER_PREVIEW_WIRE_BUDGET) {
      throw Error('Invalid Quick Preview receipt');
    }
  },
};

import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';
import { bindConnectionSelection, runConnectionSelection } from './connection-selection-browser.mjs';

const key = 'connection.selection';
const buttons = {
  configure: 'btnConfigConnection', access_modifier: 'btnAccessModification',
  clone: 'btnCloneConnection', test: 'btnTestConnection', activate: 'btnConnect', delete: 'btnDeleteConnection',
};
const captions = { everywhere: 'Везде', group: 'Группа', label: 'Метка', path: 'Путь подключения' };
const fields = { group: 'Group', label: 'Title', path: 'ConnectionPath' };
const modes = ['single', 'right_click', 'ctrl_toggle', 'shift_range', 'ctrl_all', 'clear', 'click_empty_bottom'];
const selectors = ['connection_id', 'connection_ids', 'label', 'labels'];
const actions = {
  inspect_empty_menus: [],
  select_and_inspect_menus: [...selectors, 'mode', 'view_mode', 'menu_target', 'menu_ctrl', 'toggle_inspector_inputs'],
  inspect_view_controls: [],
  inspect_search_filter_dialogs: [],
  preview_delete_prompt: [...selectors, 'view_mode', 'method'],
};
const enumOf = (...values) => ({ enum: values });
const array = (items, maxItems = 200) => ({ type: 'array', items, maxItems });
const boolean = { type: 'boolean' };
const text = { type: 'string', minLength: 1, maxLength: 200 };
const guid = STUDIO_GUID_SCHEMA;
const view = enumOf('tiles', 'table');
const method = enumOf('row_cross', 'delete_key');
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: enumOf(...Object.keys(actions)) };
const commandFields = {
  command: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]{0,80}$' }, enabled: boolean, checked: boolean,
};
const requiredCommandFields = ['command', 'enabled'];
const menu = array(studioObjectSchema(commandFields, requiredCommandFields), 32);
const columnMenu = array(studioObjectSchema({
  ...commandFields,
  data_tid: text, data_tid_redacted: { const: true }, caption: text, caption_redacted: { const: true },
}, requiredCommandFields), 32);
const labelFields = {
  label: { type: 'string', maxLength: 5000 }, label_redacted: { const: true },
};
const selection = {
  selected_connection_ids: array(guid),
  buttons: studioObjectSchema(Object.fromEntries(Object.keys(buttons).map(name => [name, boolean]))),
  activate_pressed: boolean,
  menu,
};
const placeholder = 'Выделите узел, чтобы посмотреть его свойства';
const inspectorInputs = { anyOf: [
  studioObjectSchema({ present: { const: true }, expanded: boolean }),
  studioObjectSchema({ present: { const: false } }),
  { type: 'null' },
] };
const outputs = {
  inspect_empty_menus: {
    ...selection, empty: boolean, menu_closed_by_escape: { const: true }, tree_filter_present: { const: false },
    category_enter_no_op: { const: true }, leaf_click_no_op: { const: true },
    inspector_placeholder: { const: placeholder },
  },
  select_and_inspect_menus: {
    ...selection, menu_kind: enumOf('background', 'single', 'group'), view_mode: view, inspector_inputs_toggled: boolean,
    inspector_inputs: inspectorInputs,
  },
  inspect_view_controls: {
    initial_view: view, alternate_view: view, groups_preserved: boolean, selection_preserved: boolean,
    grouping_pressed: boolean, grouping_selection_preserved: boolean, grouping_field: enumOf('none', 'group', 'label', 'other'),
    column_menu: columnMenu, sort_menu: menu,
  },
  inspect_search_filter_dialogs: {
    search_scope: enumOf(...Object.keys(captions)), search_scopes: array(enumOf(...Object.keys(captions)), 4),
    filter_scope: enumOf(...Object.keys(fields)), filter_scopes: array(enumOf(...Object.keys(fields)), 3),
    search_input_focused: boolean, search_draft_retained: boolean, search_scope_reset: boolean,
    filter_unchecked_input_disabled: boolean, filter_label_input_disabled: boolean,
    filter_unchecked_draft_retained: boolean, filter_draft_reset: boolean, filter_scope_reset: boolean,
    search_arrows_preserved_selection: boolean, list_preserved: { const: true }, applied: { const: false },
  },
  preview_delete_prompt: {
    method, targets: array(studioObjectSchema({ connection_id: guid, ...labelFields }, ['connection_id']), 3),
    selected_connection_ids: array(guid), confirmed: { const: false }, deleted: { const: false },
    inventory_preserved: { const: true },
  },
};

function normalizeGuid(value) {
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

function sensitive(value) {
  return /[/\\]|\b(?:https?|ftp|mailto|file|data):|\bwww\.|[^\s@]+@[^\s@]+|:\d{2,}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu.test(value)
    || /^\s*REST:\s*\S|\b(?:localhost|[\w-]+(?:\.[\w-]+)+):\w/iu.test(value)
    || /\b(?:[a-z0-9-]+\.)+(?:local|com|net|org|io|db|sqlite3?|lgp|lgx|xsd)\b/iu.test(value)
    || /(?:pass(?:word|wd)?|pwd|token|secret|(?:api|access|private)[ _-]?key|key|auth(?:orization)?|парол[ья]|токен|секрет|ключ|connection\s*string|строка\s*подключения)\s*[:=]|bearer\s+\S/iu.test(value);
}

export const connectionSelectionOp = {
  tool: {
    name: 'dock_connection_selection',
    description: 'Inspect Connections selection, menus, view controls and unapplied search/filter drafts, or preview a deletion and cancel with Нет. Use a prepared scenario and see references/studio/connections-selection.md. Never supply secrets.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: guid, connection_ids: array(guid), label: text,
      labels: array(text), mode: enumOf(...modes), view_mode: view, menu_target: enumOf('selection', 'background'),
      menu_ctrl: boolean, toggle_inspector_inputs: boolean, method,
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...scope, ...Object.assign({}, ...Object.values(outputs)), package_saved: { const: false },
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  mutates_package: false,
  prepare(request, context) {
    const { operation_id: _operation, document_id, workflow_id, action, ...args } = request;
    if (!Object.hasOwn(actions, action) || Object.keys(args).some(name => !actions[action].includes(name))
      || args.view_mode !== undefined && !view.enum.includes(args.view_mode)
      || args.menu_target !== undefined && !['selection', 'background'].includes(args.menu_target)
      || ['menu_ctrl', 'toggle_inspector_inputs'].some(name => Object.hasOwn(args, name) && typeof args[name] !== 'boolean')) {
      throw Error('Supply only the arguments for the selected connection selection action');
    }
    const names = selectors.filter(name => Object.hasOwn(args, name));
    if (names.length > 1) throw Error('Supply one connection selector');
    const name = names[0];
    const values = name ? name.endsWith('s') ? args[name] : [args[name]] : [];
    const byId = name?.startsWith('connection_id');
    const targets = Array.isArray(values) && values.map(value => byId ? normalizeGuid(value) : value);
    if (!targets || name && !targets.length || targets.length > 200 || new Set(targets).size !== targets.length
      || targets.some(value => typeof value !== 'string' || (byId ? !value
        : !value.trim() || value.length > 200 || sensitive(value) || /[;|<>"'\p{Cc}]/u.test(value)))) {
      throw Error('Supply distinct Studio GUIDs or safe exact labels');
    }
    const count = targets.length;
    const writable = action === 'preview_delete_prompt';
    if (writable && (!method.enum.includes(args.method) || count < 1 || count > (args.method === 'row_cross' ? 1 : 3))
      || action === 'select_and_inspect_menus' && (!modes.includes(args.mode)
        || (['single', 'right_click'].includes(args.mode) && count !== 1)
        || (args.mode === 'shift_range' && count !== 2)
        || (args.mode === 'ctrl_toggle' && count === 0)
        || (['ctrl_all', 'clear', 'click_empty_bottom'].includes(args.mode) && count !== 0))) {
      throw Error('Supply the selection mode or preview method and its required targets');
    }
    const prepared = prepareStudioScenario(request, context, { writable, extraTask: {
      key, writable, byId: Boolean(byId), targets,
    } });
    return { ...prepared, parameters: { document_id, workflow_id, action } };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runConnectionSelection, task, bindConnectionSelection, bindConnectionUi,
      makeStudioReceipt, normalizeGuid, sensitive, { buttons, captions, fields, placeholder });
  },
  validateReceipt({ parameters, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const { output } = outcome;
    const { action } = parameters;
    const expected = Object.keys(outputs[action]);
    const preview = action === 'preview_delete_prompt';
    const ids = output.selected_connection_ids ?? [];
    if (!outcome.cleanup_complete || outcome.effect_possible || output.package_saved !== false
      || Object.keys(parameters).some(name => output[name] !== parameters[name])
      || expected.some(name => !Object.hasOwn(output, name))
      || Object.keys(output).some(name => ![...Object.keys(scope), 'package_saved', ...expected].includes(name))
      || new Set(ids.map(normalizeGuid)).size !== ids.length || ids.some(id => !normalizeGuid(id))
      || (preview && (output.method !== browserTask.parameters.method || output.targets.length !== browserTask.targets.length
        || new Set(output.targets.map(row => normalizeGuid(row.connection_id))).size !== output.targets.length
        || output.targets.some(row => !normalizeGuid(row.connection_id)
          || Object.hasOwn(row, 'label') === Object.hasOwn(row, 'label_redacted')
          || Object.hasOwn(row, 'label') && (sensitive(row.label) || /\p{Cc}/u.test(row.label)))
        || (browserTask.byId && !browserTask.targets.every(id => output.targets.some(row => normalizeGuid(row.connection_id) === id)))
        || output.deleted !== false || output.confirmed !== false || output.inventory_preserved !== true))) {
      throw Error('Connection selection receipt does not match the admitted request');
    }
  },
  redactForLog(outcome) {
    if (!outcome.output?.action) return outcome;
    const { document_id, workflow_id, action, package_saved } = outcome.output;
    return { ...outcome, output: { document_id, workflow_id, action, package_saved } };
  },
  uncertainCode: 'CONNECTION_SELECTION_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and prepared scenario before retrying.',
};

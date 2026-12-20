import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { runConnectionUi, bindConnectionUi } from './connection-ui-browser.mjs';

const key = 'connection.ui';
const readable = ['inspect_workbench', 'inspect_properties', 'search', 'inspect_scenario_connections'];
const fields = { group: 'Group', label: 'Title', path: 'ConnectionPath' };
const actions = {
  inspect_workbench: [],
  create_blank: ['provider_name', 'label'],
  inspect_properties: ['connection_id', 'label'],
  configure_view: ['view_mode', 'tree_visible', 'group_by', 'collapsed_groups', 'expand_all_groups', 'sort'],
  search: ['scope', 'query'],
  filter: ['clear_all', 'field', 'enabled', 'value'],
  inspect_scenario_connections: [],
  add_derived: ['connection_id', 'label'],
  repair_reference: ['node_id', 'target_connection_id', 'target_label'],
};

const string = { type: 'string', minLength: 1, maxLength: 200 };
const boolean = { type: 'boolean' };
const enumeration = (...values) => ({ enum: values });
const array = (items, maxItems = 200) => ({ type: 'array', items, maxItems });
const field = enumeration(...Object.keys(fields));
const direction = enumeration('asc', 'desc');
const viewMode = enumeration('tiles', 'table');
const groupBy = enumeration('none', 'group');
const guid = STUDIO_GUID_SCHEMA;
const sort = studioObjectSchema({ field, direction });
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: enumeration(...Object.keys(actions)) };
const view = { view_mode: viewMode, tree_visible: boolean, group_by: enumeration(...groupBy.enum, 'label', 'other'),
  sort: { oneOf: [studioObjectSchema({ field: string, direction }), { const: null }] } };
const labelFields = { label: { type: 'string', maxLength: 5000 }, label_redacted: { const: true } };
const connection = {
  connection_id: guid, provider: string, group: { type: 'string' }, status: enumeration('untested', 'on', 'off', 'error'),
  active: boolean, generated_title: boolean,
};
const row = studioObjectSchema({ ...connection, ...labelFields }, Object.keys(connection));
const count = { type: 'integer', minimum: 0, maximum: 200 };
const inventory = {
  total_count: count, visible_count: count, hidden_count: count, visible_connections: array(row),
};
const filters = array(studioObjectSchema({ field, enabled: boolean, active: boolean }), 3);
const outputFor = {
  inspect_workbench: {
    ...view, ...inventory, filters,
    catalog: array(studioObjectSchema({ family: string, provider_name: string, icon_cls: string })),
    buttons: studioObjectSchema(Object.fromEntries(
      ['configure', 'access_modifier', 'clone', 'test', 'activate', 'delete'].map(name => [name, boolean]))),
  },
  create_blank: { ...connection, ...labelFields, provider_name: string },
  inspect_properties: {
    connection_id: guid, properties: array(studioObjectSchema({
      name: string, depth: { type: 'integer', minimum: 0 }, type: string,
      value: { oneOf: [{ type: 'string' }, boolean, { const: null }] }, value_redacted: { const: true },
    }, ['name', 'depth', 'type']), 400),
  },
  configure_view: { ...view, ...inventory, groups: array(studioObjectSchema({ ...labelFields, collapsed: boolean }, ['collapsed'])) },
  search: { matched: boolean, selected_connection_id: guid, hidden_in_collapsed_group: boolean, visible_count: count },
  filter: { ...inventory, filters },
  inspect_scenario_connections: {
    references: array(studioObjectSchema({
      node_id: guid, source_connection_id: { oneOf: [guid, { const: null }] }, broken: boolean,
      consumers: array(studioObjectSchema({ link_id: guid, node_id: guid, input_index: count }), 400),
    })),
    derived_nodes: array(studioObjectSchema({ node_id: guid, ports: array(string, 32) })),
    palette: array(studioObjectSchema({ connection_id: guid, ...labelFields }, ['connection_id'])),
  },
  add_derived: { node_id: guid, source_connection_id: guid, ports: array(string, 32) },
  repair_reference: { node_id: guid, target_connection_id: guid, consumers_preserved: { const: true } },
};
const optional = ['label', 'label_redacted', 'selected_connection_id'];
const requiredFor = action => Object.keys(outputFor[action]).filter(name => !optional.includes(name));

function normalizeGuid(value) {
  const pattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return pattern.test(id) ? id.toLowerCase() : null;
}

function sensitive(value) {
  return /[/\\]|\b(?:https?|ftp|mailto|file|data):|\bwww\.|[^\s@]+@[^\s@]+|:\d{2,}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu.test(value)
    || /[^\s:@]+:[^\s:@]+@|^\s*REST:\s*\S/iu.test(value)
    || /(?:^|[^\p{L}\p{N}_])(?:auth(?:orization)?|key)\s*[:=]/iu.test(value)
    || /(?:^|[^\p{L}\p{N}_.-])(?:localhost|[a-z0-9]+(?:[.-][a-z0-9]+)+):\w/iu.test(value)
    || /\b(?:[a-z0-9-]+\.)+(?:local|com|net|org|io|db|sqlite3?|lgp|lgx|xsd)\b/iu.test(value)
    || /(?:pass(?:word|wd)?|pwd|token|secret|(?:api|access|private)[ _-]?key|authorization|парол[ья]|токен|секрет|ключ|connection\s*string|строка\s*подключения)\s*[:=]|bearer\s+\S/iu.test(value);
}

function safePropertyValue(names, value) {
  const known = /^(?:управляющие переменные|controlvariables|required|обязательный|enabled|включено)$/iu;
  return names.length > 0 && names.every(name => typeof name === 'string' && known.test(name.trim()))
    && (value === null || typeof value === 'boolean'
      || (typeof value === 'string' && /^(?:true|false|да|нет)$/iu.test(value)));
}

function safeProperties(rows) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const path = [];
  return rows.every(row => {
    const { name, type, depth, value_redacted: redacted } = row;
    if (!Number.isInteger(depth) || depth < 0 || depth > path.length
      || [name, type].some(text => typeof text !== 'string' || sensitive(text) || /\p{Cc}/u.test(text))) return false;
    path.splice(depth, path.length, row);
    return redacted === true ? !Object.hasOwn(row, 'value')
      : path.every(entry => !entry.value_redacted && safePropertyValue([entry.name], entry.value));
  });
}

export const connectionUiOp = {
  tool: {
    name: 'dock_connection_ui',
    description: 'Inspect the Connections workbench and scenario, create a blank provider card, inspect properties, configure the view, search, filter, add a derived connection node or repair a connection reference. Use the prepared scenario IDs and see references/studio/connections-ui.md. Never supply secrets. Package changes stay in memory.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...scope,
      provider_name: string, label: string, connection_id: guid, view_mode: viewMode, tree_visible: boolean,
      group_by: groupBy, collapsed_groups: array(string), expand_all_groups: { const: true },
      sort: { oneOf: [{ const: 'reset' }, sort] },
      scope: enumeration('everywhere', ...field.enum), query: string,
      clear_all: { const: true }, field, enabled: boolean, value: { ...string, minLength: 0 },
      node_id: guid, target_connection_id: guid, target_label: string,
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...scope, ...Object.assign({}, ...Object.values(outputFor)), package_saved: { const: false },
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const { operation_id: _operation, document_id, workflow_id, action, ...args } = request;
    const allowed = Object.hasOwn(actions, action) && actions[action];
    const has = name => Object.hasOwn(args, name);
    const one = (...names) => names.filter(has).length === 1;
    const valid = allowed && Object.keys(args).every(name => allowed.includes(name)) && {
      create_blank: has('provider_name'),
      inspect_properties: one('connection_id', 'label'),
      add_derived: one('connection_id', 'label'),
      repair_reference: has('node_id') && one('target_connection_id', 'target_label'),
      configure_view: Object.keys(args).length > 0 && !(has('collapsed_groups') && has('expand_all_groups'))
        && (!has('group_by') || groupBy.enum.includes(args.group_by)),
      search: has('scope') && has('query'),
      filter: has('clear_all') ? Object.keys(args).length === 1 : has('field') && has('enabled'),
    }[action] !== false;
    if (!valid) throw Error('Supply only the arguments required by the selected connection UI action');
    for (const [name, value] of Object.entries(args)) {
      if (name.endsWith('_id') && !normalizeGuid(value)) throw Error('Supply a Studio GUID');
      if (['label', 'target_label', 'query', 'value', 'provider_name', 'collapsed_groups'].includes(name)) {
        const values = name === 'collapsed_groups' ? value : [value];
        if (!Array.isArray(values) || values.some(text => typeof text !== 'string' || (name !== 'value' && !text.trim())
          || text.length > 200 || sensitive(text) || /[;|<>"'\p{Cc}]/u.test(text))) {
          throw Error('Supply safe text of at most 200 characters');
        }
      }
    }
    const writable = !readable.includes(action);
    const prepared = prepareStudioScenario(request, context, { writable, extraTask: { writable, key } });
    // Search terms and selectors stay inside the browser task.
    return { ...prepared, parameters: { document_id, workflow_id, action } };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runConnectionUi, task, bindConnectionUi, makeStudioReceipt, normalizeGuid, sensitive, fields, safePropertyValue);
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const allowed = [...Object.keys(scope), 'package_saved', ...Object.keys(outputFor[p.action])];
    const args = browserTask.parameters;
    const labels = [o, ...(o.visible_connections ?? []), ...(o.groups ?? []), ...(o.palette ?? [])];
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action || o.package_saved !== false
      || !outcome.cleanup_complete || (readable.includes(p.action) && outcome.effect_possible !== false)
      || requiredFor(p.action).some(name => !Object.hasOwn(o, name))
      || Object.keys(o).some(name => !allowed.includes(name))
      || labels.some(item => Object.hasOwn(item, 'label') && sensitive(item.label))
      || (o.visible_connections && (o.visible_connections.length !== o.visible_count
        || o.visible_count + o.hidden_count !== o.total_count))
      || (args.connection_id && (o.connection_id ?? o.source_connection_id) !== normalizeGuid(args.connection_id))
      || (args.node_id && o.node_id !== normalizeGuid(args.node_id))
      || (args.target_connection_id && o.target_connection_id !== normalizeGuid(args.target_connection_id))
      || (p.action === 'configure_view' && (args.view_mode && args.view_mode !== o.view_mode
        || args.group_by && args.group_by !== o.group_by || args.tree_visible !== undefined && args.tree_visible !== o.tree_visible
        || (args.sort === 'reset' ? o.sort !== null : args.sort && (o.sort?.field !== args.sort.field
          || o.sort?.direction !== args.sort.direction))))
      || (p.action === 'filter' && (args.clear_all ? o.filters.some(filter => filter.enabled || filter.active)
        : !o.filters.some(filter => filter.field === args.field && filter.enabled === args.enabled)))
      || (p.action === 'repair_reference' && o.consumers_preserved !== true)
      || (p.action === 'inspect_properties' && !safeProperties(o.properties))
      || (p.action === 'create_blank' && (o.provider_name !== args.provider_name || o.status !== 'untested' || o.active
        || (args.label && (o.label !== args.label || o.generated_title !== false))))) {
      throw Error('Connection UI receipt does not match the admitted request');
    }
  },
  redactForLog(outcome) {
    if (!Object.hasOwn(outcome.output ?? {}, 'action')) return outcome;
    const { document_id, workflow_id, action, package_saved } = outcome.output;
    return { ...outcome, output: { document_id, workflow_id, action, package_saved } };
  },
  uncertainCode: 'CONNECTION_UI_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and prepared scenario before retrying a change.',
};

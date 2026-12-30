import { validateActionParameters } from '../action-catalog.mjs';
import { normalizeWarehouseGuid } from '../imports-warehouse-parameters.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';
import { bindConnectionDialog } from './connection-dialog-browser.mjs';
import { runBigQuery } from './connection-bigquery-browser.mjs';
import { bindBigQuery } from './connection-bigquery-browser-state.mjs';
import { bindBigQueryNode, bigQueryVariableControl, bigQueryBindingId } from './connection-bigquery-node.mjs';
import { canvasSurface } from './canvas-nodes-browser.mjs';
import { bigQueryConsumerControl } from './connection-bigquery-consumer.mjs';
import { runBigQueryLink, bindBigQueryLink } from './connection-bigquery-link.mjs';

const key = 'connection.bigquery';
const choices = (...values) => ({ enum: values });
const text = maxLength => ({ type: 'string', maxLength });
const bool = { type: 'boolean' };
const shape = (properties, required = []) => studioObjectSchema(properties, required);
const fields = {
  project: text(1024), label: text(5000), label_mode: choices('auto', 'manual'),
  reset_label: { const: true }, comment: text(6000),
  email: text(320), key_path: text(1024), ca_path: text(1024), system_trust: bool,
  google_drive: bool, quote_names: bool, clear_pool: bool, single_session: bool,
  busy_timeout: { type: ['number', 'null'], minimum: -1, maximum: 2073601 },
};
const identity = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, connection_id: STUDIO_GUID_SCHEMA,
};
const editors = {
  project: 'DatabasePath', email: 'Email', key_path: 'KeyFilePath', ca_path: 'SSLCA',
  system_trust: 'UseSystemTrustStore', google_drive: 'IsRequestGoogleDrive', quote_names: 'QuotedObjectNames',
  clear_pool: 'ClearPoolOnDeactivate', single_session: 'SingleConnectionMode', busy_timeout: 'BusyTimeout',
};
const spec = {
  ids: { label_mode: 'cbxConnectionTitleMode', label: 'fldLabel', comment: 'fldDescription',
    ...Object.fromEntries(Object.entries(editors).map(([field, name]) => [field, 'ped' + name + ';ValueControl'])) },
  text: ['label', 'comment', 'project', 'email', 'key_path', 'ca_path'],
  sensitive: String.raw`[/\\@]|https?:|(?:pass(?:word|wd)?|token|secret|private[ _-]?key|authorization)\s*[:=]|-----BEGIN|\b(?:AIza[\w-]{30,}|ya29\.[\w.-]+|sk-[\w-]{16,})\b`,
};
const snapshot = shape({
  label_mode: fields.label_mode, label: fields.label, comment: fields.comment, project: fields.project,
  system_trust: bool, google_drive: bool, quote_names: bool, clear_pool: bool, single_session: bool,
  busy_timeout: fields.busy_timeout, key_path_configured: bool, ca_path_configured: bool, email_configured: bool,
  ca_editable: bool, busy_timeout_editable: bool,
  bound_fields: { type: 'array', items: choices(...Object.keys(editors)) },
}, ['ca_editable', 'busy_timeout_editable', 'bound_fields']);
const action = choices('read', 'update', 'cancel', 'test', 'connect', 'inspect_consumer', 'reset_derived',
  'link_consumer', 'delete_reference');
const scope = choices('list', 'wizard');
const networkResult = choices('simba_driver_missing', 'validation', 'closed_unverified', 'studio_error');
const consumer = choices('import', 'export', 'sql_script');
const importMode = choices('table', 'sql');
const exportMode = { type: 'integer', minimum: 0, maximum: 5 };
const variableName = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,127}$' };
const availability = choices('available', 'disabled', 'hidden');
const scriptTab = choices('fields', 'variables');
const scriptModes = shape({ run_each_row: bool, split_query: bool, ignore_errors: bool });
const editorState = schema => shape({ availability, value: schema }, ['availability']);
const consumerState = shape({
  missing_source: bool, activation_available: bool, matches_expected_project: bool, source_node_id: STUDIO_GUID_SCHEMA,
  link_id: STUDIO_ID_SCHEMA,
  import_mode: importMode, query_editor_visible: bool, field_descriptions_visible: bool, description_labels_visible: bool,
  export_modes: { type: 'array', minItems: 6, maxItems: 6,
    items: shape({ mode: exportMode, selected: bool, available: bool }, ['mode', 'selected', 'available']) },
  create_table: availability, batch_size: availability, transaction_commit: availability, fast_loader: availability,
  modes_locked_with_variable: bool, export_next: choices('update_not_supported'),
  argument_fields: bool, argument_variables: bool, argument_tab: scriptTab,
  run_each_row: editorState(bool), split_query: editorState(bool), ignore_errors: editorState(bool),
  timeout: editorState({ type: 'number' }), transaction_block_size: editorState({ type: 'number' }),
}, ['missing_source', 'activation_available']);
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, node_id: STUDIO_GUID_SCHEMA, action,
  settings: shape(fields),
  file_picker: choices('key_path', 'ca_path'),
  cancel_file_picker: { const: true },
  keep_then_discard: { const: true },
  scope, allow_network: { const: true }, after_test_comment: fields.comment, validate_before_connect: { const: true },
  project_variable: { oneOf: [variableName, { const: null }] },
  consumer, expected_project: fields.project, missing_source: { const: true }, import_mode: importMode, export_mode: exportMode,
  import_ignore_errors: bool,
  export_variable: variableName, check_export_next: { const: true }, return_to_manual: { const: true },
  script_tab: scriptTab, script_modes: scriptModes,
  source_node_id: STUDIO_GUID_SCHEMA, replace_link_id: STUDIO_ID_SCHEMA, confirm_delete: { const: true },
}, ['operation_id', ...Object.keys(identity), 'action']);

function refused(code) {
  throw Object.assign(Error(code), { code });
}

export const connectionBigQueryOp = {
  tool: {
    name: 'dock_connection_bigquery',
    description: 'Configure an inactive BigQuery card or a selected derived BigQuery node in writable Studio 7.4.2. '
      + 'Inspect a selected database consumer wizard or explicitly link a BigQuery output to a consumer input. '
      + 'Use synthetic values and files. Test and connect require a user request, scope and allow_network:true. '
      + 'See references/studio/connections-bigquery.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 60_000, output_schema: shape({
    ...identity, node_id: STUDIO_GUID_SCHEMA, action, scope, status: choices('untested', 'on', 'off', 'error'), settings: snapshot,
    network_result: networkResult, settings_applied: bool, validation_code: { type: 'string', pattern: '^BIGQUERY_STUDIO_[A-Z_]+$' },
    consumer, consumer_state: consumerState,
    reset_project_verified: { const: true },
    source_node_id: STUDIO_GUID_SCHEMA, link_id: STUDIO_ID_SCHEMA, replaced_link_id: STUDIO_ID_SCHEMA,
    removed_link_ids: { type: 'array', uniqueItems: true, maxItems: 400, items: STUDIO_ID_SCHEMA },
    kept_open: { const: true }, package_saved: { const: false },
  }, [...Object.keys(identity), 'action', 'package_saved']) },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validateActionParameters(inputSchema, request);
    const { action, connection_id, node_id, settings = {}, file_picker, cancel_file_picker, keep_then_discard, after_test_comment } = request;
    const network = action === 'test' || action === 'connect';
    const wizardTest = action === 'test' && request.scope === 'wizard';
    const connectionId = normalizeWarehouseGuid(connection_id);
    if (!connectionId) refused('BIGQUERY_INVALID_CONNECTION_ID');
    const nodeId = node_id === undefined ? undefined : normalizeWarehouseGuid(node_id);
    const sourceNodeId = request.source_node_id === undefined ? undefined : normalizeWarehouseGuid(request.source_node_id);
    if (action === 'delete_reference' ? !nodeId || request.confirm_delete !== true || request.settings
        : request.confirm_delete !== undefined) refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (action === 'link_consumer' ? !nodeId || !sourceNodeId || sourceNodeId === nodeId || request.settings
        : request.source_node_id !== undefined || request.replace_link_id !== undefined)
      refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (node_id !== undefined && (!nodeId || network || file_picker)) refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (request.project_variable !== undefined &&
        (!nodeId || !['update', 'cancel'].includes(action) || (request.project_variable !== null && settings.project !== undefined)))
      refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (action === 'reset_derived' && (!nodeId || request.settings || !request.expected_project))
      refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (request.expected_project !== undefined && !['inspect_consumer', 'reset_derived'].includes(action))
      refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    const consumerFields = ['consumer', 'missing_source', 'import_mode', 'export_mode',
      'export_variable', 'check_export_next', 'return_to_manual', 'script_tab', 'script_modes', 'import_ignore_errors'];
    if (action === 'inspect_consumer'
        ? !nodeId || !request.consumer || request.settings
          || ((request.import_mode || request.import_ignore_errors !== undefined) && request.consumer !== 'import')
          || ((request.export_mode !== undefined || request.export_variable) && request.consumer !== 'export')
          || (request.export_mode !== undefined && request.export_variable)
          || ((request.check_export_next || request.return_to_manual) && !request.export_variable) ||
          ((request.script_tab || request.script_modes) && request.consumer !== 'sql_script') ||
          (request.missing_source && request.expected_project !== undefined)
        : consumerFields.some(field => Object.hasOwn(request, field))) refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (network && (request.allow_network !== true || !request.scope))
      refused(action === 'test' ? 'CONNECTION_EXTERNAL_TEST_BLOCKED' : 'CONNECTION_EXTERNAL_ACTIVATION');
    if (((action === 'read' || action === 'connect' || action === 'test' && !wizardTest) && (request.settings || file_picker))
        || (after_test_comment !== undefined && !wizardTest)
        || (request.validate_before_connect && (action !== 'connect' || request.scope !== 'wizard'))
        || (!network && (request.scope || request.allow_network)) || (keep_then_discard && action !== 'cancel')
        || (cancel_file_picker && (action !== 'cancel' || !file_picker))
        || (file_picker && !settings[file_picker]) || (settings.label !== undefined && settings.label_mode === 'auto')
        || (settings.reset_label && (settings.label !== undefined || settings.label_mode === 'auto')))
      refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (settings.system_trust === true && Object.hasOwn(settings, 'ca_path')) refused('BIGQUERY_CA_SYSTEM_TRUST');
    if (settings.busy_timeout != null && !Number.isFinite(settings.busy_timeout)) refused('BIGQUERY_INVALID_TIMEOUT_INPUT');
    const storagePath = value => value === '' ||
      /^\/?[\p{L}\p{N}_. ()-]+(?:\/[\p{L}\p{N}_. ()-]+)*$/u.test(value)
      && value.replace(/^\//, '').split('/').every(part => part.trim() === part && !/^\.{1,2}$/.test(part));
    if ([settings.ca_path, settings.key_path].some(value => value !== undefined && !storagePath(value)))
      refused('BIGQUERY_INVALID_STORAGE_PATH');
    if (file_picker && !(file_picker === 'key_path' ? /\.(json|p12)$/i : /\.(pem|cer|crt|cert)$/i).test(settings[file_picker]))
      refused('BIGQUERY_INVALID_PICKER_FILE');
    if (settings.project !== undefined && !/^[\p{L}\p{N} :_!$./-]*$/u.test(settings.project))
      refused('BIGQUERY_INVALID_PROJECT_INPUT');
    if (settings.email !== undefined && !/^[A-Za-z0-9._+@-]*$/.test(settings.email))
      refused('BIGQUERY_INVALID_EMAIL_INPUT');
    const sensitiveText = new RegExp(spec.sensitive, 'iu');
    if ([settings.label, settings.comment, after_test_comment, request.expected_project].some(
      value => value !== undefined && sensitiveText.test(value)))
      refused('BIGQUERY_UNSAFE_TEXT');
    const prepared = prepareStudioScenario({ ...request, connection_id: connectionId,
      ...(nodeId ? { node_id: nodeId } : {}), ...(sourceNodeId ? { source_node_id: sourceNodeId } : {}) }, context,
      { extraTask: { key, writable: true } });
    const { settings: _settings, after_test_comment: _comment, expected_project: _project, ...record } = prepared.parameters;
    return { ...prepared, parameters: record };
  },
  browserCode(task) {
    if (['link_consumer', 'delete_reference'].includes(task.parameters.action)) {
      return makeStudioBrowserCode(runBigQueryLink, task, bindBigQueryLink, makeStudioReceipt, canvasSurface,
        normalizeWarehouseGuid, bigQueryBindingId);
    }
    return makeStudioBrowserCode(runBigQuery, task, bindBigQuery, makeStudioReceipt,
      bindConnectionDialog, bindConnectionUi, normalizeWarehouseGuid, spec, bindBigQueryNode, canvasSurface,
      bigQueryVariableControl, bigQueryConsumerControl, bigQueryBindingId);
  },
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const output = outcome.output;
    if ([...Object.keys(identity), 'action', 'scope', 'node_id', 'consumer'].some(name => output[name] !== parameters[name])
        || (!parameters.node_id && !output.status)
        || (parameters.scope ? !output.network_result || !outcome.effect_possible
          : output.network_result || (!parameters.source_node_id && !parameters.confirm_delete &&
            (parameters.consumer ? !output.consumer_state : !output.settings)))
        || (parameters.confirm_delete && (!outcome.effect_possible || !output.removed_link_ids))
        || (parameters.source_node_id && (!outcome.effect_possible || !output.link_id
          || output.source_node_id !== parameters.source_node_id || output.replaced_link_id !== parameters.replace_link_id))
        || (parameters.import_mode && output.consumer_state?.import_mode !== parameters.import_mode)
        || (parameters.import_ignore_errors !== undefined && output.consumer_state?.ignore_errors?.value !== parameters.import_ignore_errors)
        || (parameters.export_mode !== undefined && !output.consumer_state?.export_modes?.some(
          option => option.mode === parameters.export_mode && option.selected && option.available))
        || (parameters.export_variable && !output.consumer_state?.modes_locked_with_variable)
        || (parameters.check_export_next && output.consumer_state?.export_next !== 'update_not_supported')
        || (parameters.script_tab && output.consumer_state?.argument_tab !== parameters.script_tab)
        || Object.entries(parameters.script_modes ?? {}).some(([field, value]) => output.consumer_state?.[field]?.value !== value)
        || (parameters.action === 'reset_derived' && (!output.reset_project_verified || !outcome.effect_possible))
        || (parameters.scope === 'wizard' && parameters.action === 'test' && !output.settings)
        || Boolean(output.kept_open) !== Boolean(parameters.keep_then_discard)) refused('BIGQUERY_UNCONFIRMED');
  },
  redactForLog(outcome) {
    if (!outcome.output?.settings) return outcome;
    const { settings: _settings, ...output } = outcome.output;
    return { ...outcome, output };
  },
  uncertainCode: 'BIGQUERY_UNCONFIRMED',
  inspectInstruction: 'Inspect the original BigQuery operation and prepared module before repeating the action.',
};

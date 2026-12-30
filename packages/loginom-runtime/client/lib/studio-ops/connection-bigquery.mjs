import { validateActionParameters } from '../action-catalog.mjs';
import { normalizeWarehouseGuid as guid } from '../imports-warehouse-parameters.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';
import { bindConnectionDialog } from './connection-dialog-browser.mjs';
import { bindBigQuery, runBigQuery } from './connection-bigquery-browser.mjs';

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
const action = choices('read', 'update', 'cancel', 'test', 'connect');
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, action,
  settings: shape(fields),
  file_picker: choices('key_path', 'ca_path'),
  cancel_file_picker: { const: true },
  keep_then_discard: { const: true },
}, ['operation_id', ...Object.keys(identity), 'action']);

function refused(code) {
  throw Object.assign(Error(code), { code });
}

export const connectionBigQueryOp = {
  tool: {
    name: 'dock_connection_bigquery',
    description: 'Read or edit an inactive BigQuery card by GUID in a writable Studio 7.4.2 module. '
      + 'Create a blank card via dock_connection_ui first. Use synthetic values and storage files only. '
      + 'Cancel discards edits. Test and connect enforce the external connection guard. '
      + 'See references/studio/connections-bigquery.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 60_000, output_schema: shape({
    ...identity, action, status: choices('untested', 'off', 'error'), settings: snapshot, kept_open: { const: true }, package_saved: { const: false },
  }, [...Object.keys(identity), 'action', 'status', 'settings', 'package_saved']) },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validateActionParameters(inputSchema, request);
    const { action, connection_id, settings = {}, file_picker, cancel_file_picker, keep_then_discard } = request;
    if (!guid(connection_id)) refused('BIGQUERY_INVALID_CONNECTION_ID');
    if ((action === 'read' && (request.settings || file_picker)) || (keep_then_discard && action !== 'cancel')
        || (cancel_file_picker && (action !== 'cancel' || !file_picker))
        || (file_picker && !settings[file_picker]) || (settings.label !== undefined && settings.label_mode === 'auto')
        || (settings.reset_label && (settings.label !== undefined || settings.label_mode === 'auto')))
      refused('BIGQUERY_INVALID_ACTION_ARGUMENTS');
    if (action === 'test') refused('CONNECTION_EXTERNAL_TEST_BLOCKED');
    if (action === 'connect') refused('CONNECTION_EXTERNAL_ACTIVATION');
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
    if ([settings.label, settings.comment].some(value => value !== undefined && sensitiveText.test(value)))
      refused('BIGQUERY_UNSAFE_TEXT');
    const prepared = prepareStudioScenario({ ...request, connection_id: guid(connection_id) }, context,
      { extraTask: { key, writable: true } });
    const { settings: _settings, ...record } = prepared.parameters;
    return { ...prepared, parameters: record };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runBigQuery, task, bindBigQuery, makeStudioReceipt,
      bindConnectionDialog, bindConnectionUi, guid, spec);
  },
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const output = outcome.output;
    if ([...Object.keys(identity), 'action'].some(name => output[name] !== parameters[name])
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

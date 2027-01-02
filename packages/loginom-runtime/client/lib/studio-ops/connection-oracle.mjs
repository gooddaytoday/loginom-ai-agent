import { validateActionParameters } from '../action-catalog.mjs';
import { bindConnectionDialog } from './connection-dialog-browser.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';
import { sqliteValue } from './connection-sqlite.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import {
  oraclePromptAuthSchema, prepareOraclePromptAuth, primeOraclePromptAuth, takeOraclePromptAuth, discardOraclePromptAuth,
} from './connection-oracle-auth.mjs';
import { bindOracleTest } from './connection-oracle-test-browser.mjs';
import { runOracle } from './connection-oracle-browser.mjs';
import { bindOracle, bindOracleEditors } from './connection-oracle-surface.mjs';

const key = 'connection.oracle';
const choice = (...values) => ({ enum: values });
const bool = { type: 'boolean' };
const text = maxLength => ({ type: 'string', maxLength });
const shape = (properties, required = []) => studioObjectSchema(properties, required);
const timeout = { type: 'integer', minimum: 0, maximum: 2073600 };
const fields = {
  label_mode: choice('auto', 'manual'), title: text(5001), comment: text(5000),
  connection_string: text(5000), login: text(5000), login_prompt: bool,
  without_client: bool, system_tables: bool, quote_names: bool, clear_pool: bool, single_session: bool,
  connection_timeout: { oneOf: [timeout, { const: null }] }, busy_timeout: { oneOf: [timeout, { const: null }] },
};
const controls = {
  label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
  ...Object.fromEntries(Object.entries({
    connection_string: 'DatabasePath', login: 'Login', login_prompt: 'LoginPrompt',
    without_client: 'WithoutClient', system_tables: 'SystemTables', quote_names: 'QuotedObjectNames',
    clear_pool: 'ClearPoolOnDeactivate', single_session: 'SingleConnectionMode',
    connection_timeout: 'ConnectionTimeout', busy_timeout: 'BusyTimeout',
  }).map(([name, editor]) => [name, 'ped' + editor + ';ValueControl'])),
};
const timerEntry = { oneOf: [{ ...timeout, type: 'number' }, { const: null }] };
const privateFields = ['title', 'comment', 'connection_string', 'login'];
const statuses = ['untested', 'on', 'off', 'error'];
const testResults = ['passed', 'empty_address', 'prompt_cancelled', 'prompt_timeout', 'connection_refused', 'oci_unavailable', 'auth_failed', 'other'];
export const oracleSpec = { controls, privateFields, statuses };
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA,
  action: choice('create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect', 'active_warning') };
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: STUDIO_GUID_SCHEMA,
  settings: shape({ ...fields, busy_timeout: timerEntry, connection_timeout: timerEntry }),
  expect: shape(fields), allow_empty_address: { const: true },
  allow_activation: { const: true }, allow_deactivate: { const: true },
  keep_then_discard: { const: true }, decision: choice('cancel', 'deactivate'), scope: choice('wizard', 'list'),
  verify: bool, prompt_auth: oraclePromptAuthSchema,
  prompt: choice('cancel', 'wait', 'submit_synthetic', 'submit_synthetic_enter'), inspect_tns: { const: true }, reset_title: { const: true },
  inspect_busy_timeout: { const: true }, test_oci_before_apply: { const: true },
}, ['operation_id', ...Object.keys(scope)]);
export const oracleSnapshotSchema = shape({
  ...Object.fromEntries(Object.entries(fields).filter(([name]) => !privateFields.includes(name))),
  ...Object.fromEntries(privateFields.map(name => [name + '_present', bool])),
  editable: studioObjectSchema(Object.fromEntries(Object.keys(fields).map(name => [name, bool]))),
  password_editable: bool, password_masked: bool,
  tns_picker: bool,
}, [...Object.keys(fields).filter(name => !privateFields.includes(name)),
  ...privateFields.map(name => name + '_present'), 'editable', 'password_editable', 'password_masked', 'tns_picker']);
const output = {
  ...scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'oracle' }, status: choice(...statuses),
  package_saved: { const: false }, settings: oracleSnapshotSchema, matches: shape(Object.fromEntries(Object.keys(fields).map(name => [name, bool]))),
  discarded: { const: true }, kept_draft: { const: true },
  connection_timeout_discarded: { const: true }, tns_choice_count: { type: 'integer', minimum: 0 },
  warning_cancelled: { const: true }, live_verified: bool, test_result: choice(...testResults),
  prompt_seen: bool, prompt_initial_focus: choice('login', 'password', 'other'),
  busy_timeout_editable: shape({ fresh: bool, returned_to_pool: bool, reopened: bool }, ['fresh', 'returned_to_pool', 'reopened']),
  direct_address_formats: { type: 'array', minItems: 2, maxItems: 2, uniqueItems: true,
    items: choice('host[:port]/ServiceName', 'host:port:SID') },
};

export function normalizeOracleGuid(value) {
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

export function sensitive(value) {
  return typeof value === 'string' && /(?:password|passwd|pwd|token|secret|authorization)\s*[:=]|bearer\s+\S|[^\s:@]+:[^\s:@]+@/iu.test(value);
}

export const connectionOracleOp = {
  tool: {
    name: 'dock_connection_oracle',
    description: 'Create a blank Oracle card, or read, edit, discard, test, activate or deactivate it by GUID in a prepared Studio 7.4.2 module. Connection details stay private. Wizard connect can verify live authentication with verify:true and prompt_auth. See references/studio/connections-oracle.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 100_000,
    output_schema: shape(output, [...Object.keys(scope), 'connection_id', 'provider', 'status', 'package_saved']) },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); }
    catch { throw Error('Invalid Oracle request'); }
    const { action, connection_id, settings, expect, scope, prompt_auth, verify } = request;
    const verifiedConnect = action === 'connect' && scope === 'wizard' && verify === true;
    const edits = ['update', 'cancel'].includes(action) || action === 'test' && scope !== 'list';
    if ((action === 'create' ? connection_id !== undefined : !normalizeOracleGuid(connection_id))
      || (settings !== undefined && !edits) || (action === 'update' && !Object.keys(settings ?? {}).length && !request.reset_title)
      || (expect !== undefined && !['read', 'update', 'cancel', 'test'].includes(action))
      || (scope !== undefined && !['test', 'connect'].includes(action))
      || (request.prompt !== undefined && action !== 'test')
      || (verify !== undefined && action !== 'connect') || (verify === true && (!verifiedConnect || !prompt_auth))
      || (prompt_auth && (action !== 'test' && !verifiedConnect || request.prompt !== undefined
        || request.test_oci_before_apply || sensitive(prompt_auth.login)))
      || (request.inspect_tns && action !== 'read')
      || (request.inspect_busy_timeout && action !== 'read')
      || (request.test_oci_before_apply && (action !== 'update' || request.allow_empty_address))
      || (request.reset_title && (!edits || settings?.title !== undefined || settings?.label_mode === 'auto'))
      || (request.allow_empty_address && action !== 'update')
      || (request.allow_activation === true) !== (action === 'connect')
      || (['disconnect', 'active_warning'].includes(action) && !request.allow_deactivate)
      || (Object.hasOwn(request, 'decision') !== (action === 'active_warning'))
      || (request.allow_deactivate && !['disconnect', 'active_warning'].includes(action))
      || (request.keep_then_discard && action !== 'cancel')
      || (settings?.title !== undefined && settings.label_mode === 'auto')
      || ([settings?.connection_string, expect?.connection_string].some(value => value !== undefined && /[\p{Cc}@]/u.test(value)))
      || ([settings?.login, settings?.title].some(value => value !== undefined && /\p{Cc}/u.test(value)))
      || [settings, expect].some(input => Object.values(input ?? {}).some(sensitive))) {
      throw Error('Supply only the arguments allowed for the selected Oracle action');
    }
    const prepared = prepareOraclePromptAuth(prepareStudioScenario(request, context));
    const { settings: _settings, expect: _expect, ...record } = prepared.parameters;
    return { ...prepared, parameters: record };
  },
  beforeExecute: primeOraclePromptAuth,
  cleanup: discardOraclePromptAuth,
  browserCode(browserTask) {
    const { task, password } = takeOraclePromptAuth(browserTask);
    return makeStudioBrowserCode(runOracle, task, bindOracle, makeStudioReceipt,
      bindConnectionDialog, bindConnectionUi, bindOracleTest, bindOracleEditors, normalizeOracleGuid, sensitive, sqliteValue,
      oracleSpec, password ?? null);
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const wizard = ['read', 'update', 'cancel'].includes(p.action) || p.action === 'test' && p.scope !== 'list';
    const verifiedConnect = p.action === 'connect' && p.verify === true;
    const test = p.action === 'test' || p.test_oci_before_apply === true || verifiedConnect;
    const args = browserTask.parameters;
    const expectation = Object.keys(args.expect ?? {}).sort();
    if (!outcome.cleanup_complete || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id
      || o.action !== p.action || o.package_saved !== false || o.provider !== 'oracle'
      || (p.connection_id !== undefined && o.connection_id !== normalizeOracleGuid(p.connection_id))
      || Boolean(o.settings) !== wizard
      || Boolean(o.matches) !== (args.expect !== undefined)
      || (o.matches && JSON.stringify(Object.keys(o.matches).sort()) !== JSON.stringify(expectation))
      || (Boolean(o.discarded) !== (p.action === 'cancel')) || Boolean(o.kept_draft) !== Boolean(p.keep_then_discard)
      || (o.test_result !== undefined) !== test || (o.prompt_seen !== undefined) !== test
      || (p.test_oci_before_apply && o.test_result !== 'oci_unavailable')
      || (verifiedConnect && o.test_result !== 'passed')
      || (args.prompt_auth && o.live_verified && o.prompt_seen !== true)
      || (test ? o.live_verified !== (o.test_result === 'passed')
        : o.live_verified !== (p.action === 'connect' ? false : undefined))
      || (p.action === 'connect' && o.status !== 'on') || (p.action === 'disconnect' && o.status === 'on')
      || (p.action === 'active_warning' && (o.warning_cancelled === true) !== (p.decision === 'cancel')
        || p.action === 'active_warning' && (o.status === 'on') !== (p.decision === 'cancel'))
      || (o.tns_choice_count !== undefined) !== Boolean(p.inspect_tns)
      || (o.direct_address_formats !== undefined && (p.action !== 'read' || o.settings?.without_client !== true))
      || (o.busy_timeout_editable !== undefined) !== Boolean(p.inspect_busy_timeout)) {
      throw Error('Oracle receipt does not match the admitted request');
    }
  },
  uncertainCode: 'ORACLE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Oracle operation and prepared scenario before retrying.',
};

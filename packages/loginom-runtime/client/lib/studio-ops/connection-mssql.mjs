import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';
import { runMsSql } from './connection-mssql-browser.mjs';
import { bindMsSql } from './connection-mssql-session.mjs';
import { bindMsSqlWizard } from './connection-mssql-wizard.mjs';

const key = 'connection.mssql';
const choice = (...values) => ({ enum: values });
const text = { type: 'string', maxLength: 5000 };
const bool = { type: 'boolean' };
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const shape = (properties, required = []) => studioObjectSchema(properties, required);
const timeout = integer(0, 2073600);
const lockTimeout = { oneOf: [choice('default', 'infinite'), integer(-1, 2147483647)] };
const languages = [
  'English', 'German', 'French', 'Japanese', 'Danish', 'Spanish', 'Italian', 'Dutch', 'Norwegian', 'Portuguese',
  'Finnish', 'Swedish', 'Czech', 'Hungarian', 'Polish', 'Romanian', 'Croatian', 'Slovak', 'Slovenian',
  'Greek', 'Bulgarian', 'Russian', 'Turkish', 'British English', 'Estonian', 'Latvian', 'Lithuanian',
  'Brazilian', 'Traditional Chinese', 'Korean', 'Simplified Chinese', 'Arabic', 'Thai',
];
const settings = {
  connection_string: text, label_mode: choice('auto', 'custom'), title: text, comment: text, login: text,
  login_prompt: { const: true }, mode: choice('direct', 'odbc'), encrypt: bool, trust_server_certificate: bool,
  system_tables: bool, quote_names: bool, language: choice('', ...languages), clear_pool_on_deactivate: bool,
  single_session: bool, busy_timeout: timeout, connection_timeout: timeout, lock_timeout: lockTimeout,
};
const identity = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA,
  action: choice('create', 'read', 'update', 'cancel', 'test', 'connect'),
};
const scope = choice('wizard', 'list');
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, connection_id: STUDIO_GUID_SCHEMA, label: text,
  settings: shape(settings), scope, create_via: choice('double_click', 'drag'), finish: choice('apply', 'discard'),
  open_via: choice('button', 'double_click', 'enter'), allow_deactivate: bool, keep_then_discard: bool,
  reset_title: bool, allow_odbc_warning: bool,
  expected_address: text, prompt: choice('cancel', 'wait', 'submit_empty'),
  path_dialog: shape({
    action: choice('inspect', 'apply', 'cancel'), server: text, database: text, inspect_servers: { const: true },
  }, ['action']),
}, ['operation_id', ...Object.keys(identity)]);

const errors = [
  ['empty_address', 'не указана строка подключения|empty connection string'],
  ['driver_missing', '(?:драйвер|driver).{0,180}(?:msodbcsql|freetds)|(?:msodbcsql|freetds).{0,180}(?:драйвер|driver)'],
  ['prompt_cancelled', 'подключение прервано'],
  ['prompt_timeout', 'время ожидания ввода логина и пароля'],
  ['unknown_host', 'unknown host|could not resolve|host not found|name or service not known|не удалось разрешить'],
  ['connection_refused', 'connection refused|actively refused|отказано в соединении'],
  ['timeout', 'timed? out|timeout|время ожидания'],
  ['other', ''],
];
const editors = names => Object.fromEntries(Object.entries(names).map(([field, name]) =>
  [field, 'ped' + name + ';ValueControl']));
const spec = {
  icon: 'bg-vendor-icon-mssqloledbunidacdbconnection', errors,
  fields: {
    label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
    ...editors({
      connection_string: 'DatabasePath', login: 'Login', login_prompt: 'LoginPrompt', mode: 'WithoutClient',
      encrypt: 'Encrypt', trust_server_certificate: 'TrustServerCert', system_tables: 'SystemTables',
      quote_names: 'QuotedObjectNames', language: 'CharacterSet', clear_pool_on_deactivate: 'ClearPoolOnDeactivate',
      single_session: 'SingleConnectionMode', busy_timeout: 'BusyTimeout', connection_timeout: 'ConnectionTimeout',
      lock_timeout: 'LockTimeout',
    }),
  },
  choices: {
    label_mode: { auto: true, custom: false }, mode: { direct: true, odbc: false },
    lock_timeout: { default: -1, infinite: 2147483647 },
  },
  strings: ['title', 'comment', 'connection_string', 'login', 'language', 'server', 'database'],
  flags: ['login_prompt', 'encrypt', 'trust_server_certificate', 'system_tables', 'quote_names',
    'clear_pool_on_deactivate', 'single_session'],
};

const resultFields = {
  ...identity, scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'mssql' },
  status: choice('untested', 'on', 'off', 'error'), active: bool, package_saved: { const: false },
};
const { login: _login, login_prompt: _prompt, ...visibleSettings } = settings;
const snapshot = shape({
  ...visibleSettings, login_prompt: bool, login_set: bool, password_editable: bool, title_valid: bool,
  editable: shape(Object.fromEntries(Object.keys(settings).map(name => [name, bool]))),
  lock_timeout: { oneOf: [lockTimeout, { const: null }] },
});
const outputSchema = shape({
  ...resultFields, settings: snapshot, draft: snapshot, applied: bool, warning_accepted: bool,
  deactivated_for_edit: bool, kept_then_discarded: bool, created: bool,
  buttons: shape({ test: bool, done: bool, connect: bool, close: bool, resize: bool }),
  path_dialog: shape({
    server: text, database: text, server_options_count: integer(0, 200),
  }, ['server', 'database']),
  test_passed: bool, test_error_category: choice(...errors.map(([name]) => name)),
  live_verified: { const: false },
}, Object.keys(resultFields));

function guid(value) {
  const pattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return pattern.test(id) ? id.toLowerCase() : null;
}

function safeText(value) {
  return typeof value === 'string' && !/[\x00-\x08\x0b-\x1f\x7f]|(?:pass(?:word|wd)?|pwd|token|secret|authorization|парол[ья])\s*[:=]|bearer\s+\S|[^\s:/@]+:[^\s:/@]+@/iu.test(value);
}

function safeAddress(value, validate = safeText) {
  return validate(value) && !/[\p{Cc}=@;/]/u.test(value);
}

export function syntheticAddress(value) {
  return safeAddress(value) && /^ *(?:(?:(?:[a-z\d-]+\.)+(?:test|invalid)|localhost|127\.0\.0\.1)(?::\d+)?(?::[a-z\d_-]*)?)? *$/i.test(value);
}

export const connectionMsSqlOp = {
  tool: {
    name: 'dock_connection_mssql',
    description: 'Read or edit the MS SQL Server wizard in a writable prepared Studio module. '
      + 'Use create, read, update, cancel, test or connect. Test and connect require the exact synthetic address '
      + 'and explicit scope for list commands. See references/studio/connections-mssql.md. Never supply passwords.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 115_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); }
    catch { throw Error('Invalid MS SQL request'); }
    const { action, connection_id, label, settings: patch, path_dialog: path } = request;
    const creating = action === 'create';
    const list = request.scope === 'list';
    const test = action === 'test';
    const network = test || action === 'connect';
    const edits = !list && ['create', 'update', 'cancel', 'test'].includes(action);
    const apply = action === 'update' || creating && request.finish === 'apply';
    const specified = key => Object.hasOwn(request, key);
    if (Number(connection_id !== undefined) + Number(label !== undefined) !== Number(!creating)
      || (connection_id !== undefined && !guid(connection_id))
      || (label !== undefined && (!label.trim() || !safeText(label)))
      || (!creating && (specified('create_via') || specified('finish')))
      || (request.create_via === 'drag' && specified('open_via'))
      || (!network && specified('scope')) || (network !== specified('expected_address'))
      || (network && !syntheticAddress(request.expected_address))
      || (specified('prompt') && !test) || (list && (specified('allow_deactivate') || specified('open_via')))
      || (specified('allow_odbc_warning') && !apply)
      || (request.keep_then_discard && (list || apply || !edits || !(patch || path || request.reset_title)))
      || (patch && !edits) || (path && !edits && !(action === 'read' && path.action === 'inspect'))
      || (path?.inspect_servers && path.action !== 'inspect')
      || (path?.action === 'inspect' && (path.server !== undefined || path.database !== undefined))
      || (path?.action === 'apply' && (path.server === undefined || path.database === undefined
        || patch?.connection_string !== undefined || path.database.includes(':')))
      || (patch?.title !== undefined && (patch.label_mode === 'auto' || specified('reset_title')))
      || (specified('reset_title') && (!edits || patch?.label_mode === 'auto'))
      || (patch?.mode === 'odbc' && patch.lock_timeout !== undefined)
      || [patch?.title, patch?.comment, patch?.login].some(value => value !== undefined && !safeText(value))
      || [patch?.connection_string, path?.server, path?.database].some(value => value !== undefined && !safeAddress(value))) {
      throw Error('Supply only safe MS SQL arguments for the selected action');
    }
    const admitted = { ...request, scope: request.scope ?? 'wizard' };
    if (patch?.lock_timeout === -1 || patch?.lock_timeout === 2147483647) {
      admitted.settings = { ...patch, lock_timeout: patch.lock_timeout === -1 ? 'default' : 'infinite' };
    }
    const prepared = prepareStudioScenario(admitted, context, { extraTask: { key, writable: true } });
    return { ...prepared, parameters: {
      document_id: request.document_id, workflow_id: request.workflow_id, action, scope: admitted.scope,
      ...(connection_id !== undefined && { connection_id: guid(connection_id) }),
    } };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runMsSql, task, bindMsSql, bindMsSqlWizard, makeStudioReceipt,
      bindConnectionUi, guid, safeText, safeAddress, spec);
  },
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output, p = operation.browserTask.parameters;
    const apply = p.action === 'update' || p.action === 'create' && p.finish === 'apply';
    const test = p.action === 'test', connect = p.action === 'connect';
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
      o.scope !== p.scope || p.connection_id && o.connection_id !== guid(p.connection_id) ||
      o.active !== (o.status === 'on') || o.active !== connect || Boolean(o.created) !== (p.action === 'create') ||
      Boolean(o.applied) !== apply || o.warning_accepted && !p.allow_odbc_warning ||
      o.deactivated_for_edit && !p.allow_deactivate ||
      Boolean(o.settings) !== (p.scope === 'wizard' && !connect) ||
      Boolean(o.path_dialog) !== Boolean(p.path_dialog) ||
      (o.path_dialog?.server_options_count !== undefined) !== Boolean(p.path_dialog?.inspect_servers) ||
      Boolean(o.kept_then_discarded) !== Boolean(p.keep_then_discard) ||
      (typeof o.test_passed === 'boolean') !== test || Boolean(o.test_error_category) !== (o.test_passed === false) ||
      (o.live_verified === false) !== connect) {
      throw Error('MS SQL receipt differs from the admitted action');
    }
  },
  redactForLog(outcome) {
    if (!outcome.output) return outcome;
    const { settings, draft, path_dialog, ...safe } = outcome.output;
    return { ...outcome, output: safe };
  },
  uncertainCode: 'MSSQL_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and prepared module before repeating the MS SQL action.',
};

import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { runClickHouse, bindClickHouse } from './connection-clickhouse-browser.mjs';
import { runClickHouseConsumer } from './connection-clickhouse-consumer.mjs';
import { bindClickHouseConsumer } from './connection-clickhouse-consumer-browser.mjs';
import { inspectClickHouseVisibility, bindClickHouseVisibility } from './connection-clickhouse-visibility.mjs';
import { makeClickHouseImportStatusCode } from './connection-clickhouse-status.mjs';

const key = 'connection.clickhouse';
const enumOf = (...values) => ({ enum: values });
const string = { type: 'string' };
const bool = { type: 'boolean' };
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const shape = (properties, required = []) => studioObjectSchema(properties, required);
const timeout = int(0, 2073600);
const lockTimeout = { oneOf: [enumOf('default', 'infinite'), int(0, 2147483647)] };
const sslFields = {
  use_ssl: bool, cert_check_mode: enumOf('disable', 'full'),
  ca_cert_path: string, client_cert_path: string, client_key_path: string,
};
const fields = {
  label_mode: enumOf('auto', 'custom'), title: { ...string, maxLength: 5000 }, comment: string,
  connection_string: string, login: string, login_prompt: bool, cluster: string,
  local_timezone: bool, compression: enumOf('none', 'lz4'), system_tables: bool, quote_names: bool,
  send_timeout: timeout, recv_timeout: timeout, connection_timeout: timeout,
  single_session: bool, busy_timeout: timeout, lock_timeout: lockTimeout,
};
const secretRef = { oneOf: [
  studioObjectSchema({ env: { ...string, pattern: '^LOGINOM_CH_SECRET_[A-Z0-9_]+$' } }),
  studioObjectSchema({ file: { ...string, minLength: 1 } }),
] };
const identity = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA,
  action: enumOf('create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect', 'ssl_files', 'resize'),
};
const consumerActions = ['inspect_consumer', 'replace_consumer_link', 'configure_import'];
const visibilityAction = 'inspect_visibility';
const importStatusAction = 'read_import_status';
const consumerArgs = {
  target_node_id: STUDIO_ID_SCHEMA, reference_node_id: STUDIO_ID_SCHEMA, old_reference_node_id: STUDIO_ID_SCHEMA,
  expected_address: { ...string, minLength: 1 }, sql: { ...string, minLength: 1, maxLength: 16000 },
  ignore_errors: bool,
  table_filters: studioObjectSchema({ tables: { ...string, maxLength: 200 }, fields: { ...string, maxLength: 200 } }),
};
const scope = enumOf('wizard', 'list');
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, connection_id: STUDIO_GUID_SCHEMA, label: string,
  action: enumOf(...identity.action.enum, ...consumerActions, visibilityAction, importStatusAction), ...consumerArgs,
  settings: shape({ ...fields, ssl: shape(sslFields) }),
  auth: studioObjectSchema({ password_ref: secretRef }),
  prompt_auth: shape({ action: enumOf('submit', 'cancel'), login: string, password_ref: secretRef }, ['action']),
  ssl_key_password_ref: secretRef,
  connection_dialog: shape({ action: enumOf('inspect', 'apply', 'cancel'), server: string, database: string }, ['action']),
  scope, verify: bool, allow_deactivate: bool, verify_stay_open: bool,
  include_properties: bool, include_controls: bool, refresh_title: bool, allow_empty_title: bool, cluster_probe: bool, cancel_ssl: bool,
}, ['operation_id', ...Object.keys(identity)]);

const errors = [
  ['empty_connection_string', 'не указана строка подключения|empty connection string'],
  ['invalid_port', 'invalid port|порт указан неверно|неверн.{0,15}порт|недопустим.{0,15}порт|некорректн.{0,15}порт'],
  ['invalid_format', 'invalid (?:connection string|format)|неверн.{0,15}формат|некорректн.{0,15}формат'],
  ['unknown_host', 'unknown host|could not resolve|host not found|name or service not known|не удалось разрешить|узел не найден'],
  ['connection_refused', 'connection refused|actively refused|отказано в соединении'],
  ['ssl_file_missing', 'no such file|file not found|файл не найден|не уда[её]тся найти указанный файл'],
  ['ssl_key_load_failed', 'unable to load client private key'],
  ['prompt_cancelled', 'подключение прервано'],
  ['prompt_timeout', 'время ожидания ввода логина и пароля'],
  ['auth_failed', 'authentication failed|wrong password|invalid credentials|неверн.{0,20}парол'],
  ['timeout', 'timed? out|timeout|время ожидания|превышен.{0,15}тайм-аут'],
  ['other', ''],
];
const statuses = ['untested', 'on', 'off', 'error'];
const editors = names => Object.fromEntries(Object.entries(names).map(([field, name]) =>
  [field, 'ped' + name + ';ValueControl']));
const browserSpec = {
  statuses, errors,
  fields: {
    label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription', summary: 'edtSSLParams',
    ...editors({
      connection_string: 'DatabasePath', login: 'Login', password: 'Password', login_prompt: 'LoginPrompt',
      cluster: 'Cluster', local_timezone: 'IsLocalTimeZone', compression: 'CompressionMethod',
      system_tables: 'SystemTables', quote_names: 'QuotedObjectNames', without_client: 'WithoutClient',
      send_timeout: 'SendTimeout', recv_timeout: 'RecvTimeout', connection_timeout: 'ConnectionTimeout',
      single_session: 'SingleConnectionMode', busy_timeout: 'BusyTimeout', lock_timeout: 'LockTimeout',
    }),
  },
  pathFields: { server: 'cbxPathServer', database: 'txtPathTable' },
  sslFields: editors({
    use_ssl: 'UseSSL', cert_check_mode: 'CertCheckMode', ca_cert_path: 'SSLCA',
    client_cert_path: 'SSLCert', client_key_path: 'SSLKey', keyPassword: 'SSLKeyPassword',
  }),
  promptFields: { promptLogin: 'edtLogin', promptPassword: 'edtPassword' },
  choices: {
    label_mode: { auto: true, custom: false }, compression: { none: 0, lz4: 1 },
    cert_check_mode: { disable: 0, full: 2 }, lock_timeout: { default: -1, infinite: 2147483647 },
  },
  strings: ['title', 'comment', 'connection_string', 'login', 'cluster', 'summary', 'server', 'database',
    'ca_cert_path', 'client_cert_path', 'client_key_path', 'promptLogin'],
  snapshotFields: [...Object.keys(fields), 'without_client'],
  sslNames: Object.keys(sslFields),
  availability: {
    character_set: 'pedCharacterSet', pool_cleanup: 'pedClearPoolOnDeactivate',
    ...editors({ password: 'Password', login_prompt: 'LoginPrompt', without_client: 'WithoutClient', busy_timeout: 'BusyTimeout' }),
  },
  variableSources: {
    address: 'DatabasePath', login: 'Login', send_timeout: 'SendTimeout', cluster: 'Cluster', local_timezone: 'IsLocalTimeZone',
    password: 'Password', login_prompt: 'LoginPrompt',
  },
  sslVariableSources: { use_ssl: 'UseSSL', cert_check: 'CertCheckMode', ssl_ca: 'SSLCA', ssl_key_password: 'SSLKeyPassword' },
  sslPickers: ['ca_cert_path', 'client_cert_path', 'client_key_path'],
};
const row = {
  ...identity, scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'clickhouse' },
  label: string, status: enumOf(...statuses), active: bool, package_saved: { const: false },
};
const snapshot = studioObjectSchema({
  ...fields, without_client: bool, lock_timeout: { oneOf: [lockTimeout, { const: null }] },
  ssl: studioObjectSchema({ ...sslFields, summary: string }),
});
const controllerAvailability = studioObjectSchema({ present: bool, visible: bool, editable: bool });
const variableSource = studioObjectSchema({
  switch_visible: bool, selector_visible: bool, option_count: { oneOf: [int(0, 1000000), { const: null }] },
});
const controls = studioObjectSchema({
  ...Object.fromEntries(Object.keys(browserSpec.availability).map(name => [name, controllerAvailability])),
  variable_sources: studioObjectSchema(Object.fromEntries(
    Object.keys({ ...browserSpec.variableSources, ...browserSpec.sslVariableSources }).map(name => [name, variableSource]),
  )),
  ssl: studioObjectSchema(Object.fromEntries(
    [...Object.keys(sslFields), 'keyPassword'].map(name => [name, controllerAvailability]),
  )),
});
const cardOutputSchema = shape({
  ...row, settings: snapshot, tested_settings: snapshot, live_verified: bool, stayed_open: bool,
  secret_applied: bool, ssl_key_secret_applied: bool, deactivated_for_edit: { const: true },
  test_passed: bool, test_error_category: enumOf(...errors.map(([category]) => category)),
  controls, cluster_editable: bool, cluster_count: int(0, 200), ssl_dialog_cancelled: { const: true },
  ssl_file_pickers: { type: 'array', minItems: 3, maxItems: 3, items: enumOf(...browserSpec.sslPickers) },
  resize_verified: { const: true },
  connection_dialog_state: studioObjectSchema({
    initial_server: string, initial_database: string, applied_string: { oneOf: [string, { const: null }] },
  }),
  properties: { type: 'array', maxItems: 400, items: shape({
    name: string, depth: int(0, 400), value: enumOf('Двойные кавычки', true, false), value_redacted: { const: true },
  }, ['name', 'depth']) },
}, Object.keys(row));
const consumerFields = {
  kind: enumOf('import', 'export'), target_node_id: STUDIO_ID_SCHEMA, reference_node_id: STUDIO_ID_SCHEMA,
  connection_state: enumOf('missing', 'configured'), connect_enabled: bool, address_verified: bool,
};
const exportOptions = studioObjectSchema({
  modes_enabled: { type: 'array', items: bool, minItems: 6, maxItems: 6 }, mode: int(0, 5),
  batch_size: int(1, 1000000), batch_editable: bool, commit_interval: int(0, 2147483647), commit_editable: bool,
  choose_table_enabled: bool, create_table_enabled: bool, data_linked: bool,
});
const importOptions = shape({
  mode: enumOf('table', 'sql'), mode_enabled: studioObjectSchema({ table: bool, sql: bool }),
  preview_enabled: bool, ignore_errors: bool, ignore_errors_editable: bool, query_verified: { const: true },
}, ['mode', 'mode_enabled', 'preview_enabled', 'ignore_errors', 'ignore_errors_editable']);
const tableOptions = shape({
  table_selected: bool, table_enabled: bool, table_count: int(0, 1000000), object_count: int(0, 1000000),
  no_connection: bool, tables_filter_enabled: bool, fields_filter_enabled: bool, filters_verified: { const: true },
}, ['table_selected', 'table_enabled', 'table_count', 'object_count', 'no_connection', 'tables_filter_enabled', 'fields_filter_enabled']);
const consumerOutputSchema = studioObjectSchema({
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: enumOf(...consumerActions),
  scope: { const: 'wizard' }, provider: { const: 'clickhouse' }, package_saved: { const: false },
  consumer: shape({
    ...consumerFields, old_reference_node_id: STUDIO_ID_SCHEMA, neighbors_preserved: { const: true },
    export_options: exportOptions, import_options: importOptions, table_options: tableOptions,
  }, Object.keys(consumerFields)),
});
const visibilityOutputSchema = studioObjectSchema({
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: { const: visibilityAction },
  connection_id: STUDIO_GUID_SCHEMA, package_saved: { const: false },
  visibility: studioObjectSchema({ current_module: bool, other_module: bool }),
});
const importStatusOutputSchema = studioObjectSchema({
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: { const: importStatusAction },
  target_node_id: STUDIO_ID_SCHEMA, reference_node_id: STUDIO_ID_SCHEMA, package_saved: { const: false },
  import_status: { oneOf: [
    studioObjectSchema({ state: { const: 'inactive' } }),
    shape({ state: { const: 'available' }, error_code: int(0, 2),
      error_category: enumOf(...errors.map(([category]) => category)) }, ['state', 'error_code']),
  ] },
});
const outputSchema = { oneOf: [cardOutputSchema, consumerOutputSchema, visibilityOutputSchema, importStatusOutputSchema] };

function guid(value) {
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

function safeAddress(value) {
  return typeof value === 'string' && !/\p{Cc}|@|\b(?:password|passwd|pwd|token|secret|authorization)\s*=/iu.test(value);
}

const resolvedSecrets = new Map();
const secretError = () => Object.assign(Error('CLICKHOUSE_SECRET_REF_UNAVAILABLE'), { code: 'CLICKHOUSE_SECRET_REF_UNAVAILABLE' });
const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function openLinuxSecret(root, parts, leaf) {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let dir = openSync(root, flags);
  try {
    for (const part of parts) {
      const parent = dir;
      dir = undefined;
      try { dir = openSync(`/proc/self/fd/${parent}/${part}`, flags); }
      finally { closeSync(parent); }
    }
    return openSync(`/proc/self/fd/${dir}/${leaf}`, openFlags);
  } finally {
    if (dir !== undefined) closeSync(dir);
  }
}

function readSecret(ref) {
  try {
    let value;
    if (ref.env) {
      value = process.env[ref.env];
    } else {
      const dir = process.env.LOGINOM_CH_SECRETS_DIR;
      const parts = ref.file.split('/');
      if (!dir || !isAbsolute(dir) || !lstatSync(dir).isDirectory() || /[\\:\p{Cc}]/u.test(ref.file) ||
          parts.some(part => !part || part === '.' || part === '..' || (process.platform === 'win32' && /[. ]$/.test(part)))) {
        throw Error();
      }
      const leaf = parts.pop();
      let fd, before, path, root;
      try {
        if (process.platform === 'linux') {
          fd = openLinuxSecret(dir, parts, leaf);
        } else {
          root = realpathSync(dir);
          let parent = root;
          for (const part of parts) {
            parent = join(parent, part);
            if (!lstatSync(parent).isDirectory()) throw Error();
          }
          path = join(parent, leaf);
          before = lstatSync(path);
          if (!before.isFile() || relative(root, realpathSync(path)) !== relative(root, path)) throw Error();
          fd = openSync(path, openFlags);
        }
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 4096 ||
            (before && (stat.dev !== before.dev || stat.ino !== before.ino ||
              relative(root, realpathSync(path)) !== relative(root, path)))) throw Error();
        const bytes = Buffer.alloc(4097);
        let count = 0;
        while (count < bytes.length) {
          const n = readSync(fd, bytes, count, bytes.length - count);
          if (!n) break;
          count += n;
        }
        if (count > 4096) throw Error();
        value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count));
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    if (!value || /[\0\r\n\x1b]/u.test(value) || Buffer.byteLength(value) > 4096) throw Error();
    return value;
  } catch {
    throw secretError();
  }
}

export const connectionClickHouseOp = {
  tool: {
    name: 'dock_connection_clickhouse',
    description: 'Create, read, update, cancel, test, connect or disconnect a ClickHouse card by GUID or exact label. '
      + 'Wizard connect tests by default. List connect and verify:false only confirm the activation flag. '
      + 'Use inspect_consumer, replace_consumer_link or configure_import for linked consumers. '
      + 'Use inspect_visibility for the scenario palette and ssl_files for TLS pickers. '
      + 'Use password references. See references/studio/connections-clickhouse.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 100_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); }
    catch { throw Error('Invalid ClickHouse request'); }
    const { action, connection_id, label, connection_dialog: dialog, settings, auth, prompt_auth: prompt } = request;
    if (action === visibilityAction) {
      if (!guid(connection_id) || Object.keys(request).length !== 5) throw Error('Supply only a ClickHouse GUID and the prepared scenario IDs');
      return prepareStudioScenario(request, context, { writable: false });
    }
    if (action === importStatusAction) {
      if (!request.target_node_id || !request.reference_node_id || Object.keys(request).length !== 6) {
        throw Error('Supply only the import and ClickHouse reference node IDs and the prepared scenario IDs');
      }
      return prepareStudioScenario(request, context, { writable: false });
    }
    if (consumerActions.includes(action)) {
      const { operation_id, document_id, workflow_id, target_node_id, reference_node_id,
        old_reference_node_id, expected_address, sql, ignore_errors, table_filters, action: _action, ...args } = request;
      const replacing = action === 'replace_consumer_link';
      const configuring = action === 'configure_import';
      if (Object.keys(args).length || !target_node_id || !reference_node_id ||
          (!replacing && old_reference_node_id !== undefined) || old_reference_node_id === reference_node_id ||
          ((replacing || configuring) && !expected_address) || (expected_address !== undefined && !safeAddress(expected_address)) ||
          (configuring ? !sql?.trim() || /[\0\x1b]/u.test(sql) : sql !== undefined || ignore_errors !== undefined) ||
          (table_filters && (action !== 'inspect_consumer' || Object.values(table_filters).some(value => /\p{Cc}/u.test(value))))) {
        throw Error('Supply only the ClickHouse consumer identifiers and expected address');
      }
      const prepared = prepareStudioScenario(request, context);
      const { expected_address: _address, sql: _sql, table_filters: _filters, ...parameters } = prepared.parameters;
      return { ...prepared, parameters };
    }
    if (action === 'connect' && request.scope === 'list' && request.verify === true) {
      throw Object.assign(Error('ClickHouse connect with verify:true requires wizard scope'), {
        code: 'CLICKHOUSE_VERIFY_REQUIRES_WIZARD',
      });
    }
    const targetCount = Number(connection_id !== undefined) + Number(label !== undefined);
    const wizardEdits = ['create', 'update', 'cancel', 'test', 'resize'].includes(action) && request.scope !== 'list';
    const connectDraft = action === 'connect' && request.scope !== 'list' && settings &&
      Object.keys(settings).length > 0 && Object.keys(settings).every(name =>
        ['connection_string', 'connection_timeout'].includes(name));
    if (Object.keys(consumerArgs).some(name => Object.hasOwn(request, name)) ||
        targetCount !== Number(action !== 'create') || (connection_id !== undefined && !guid(connection_id)) ||
        (settings && !wizardEdits && !connectDraft) ||
        ((auth || request.ssl_key_password_ref) && !wizardEdits) ||
        (request.scope !== undefined && !['test', 'connect'].includes(action)) ||
        (request.verify !== undefined && action !== 'connect') ||
        (request.cluster_probe !== undefined && (action !== 'test' || request.scope === 'list')) ||
        (request.cancel_ssl !== undefined && (!wizardEdits ||
          (request.cancel_ssl && !Object.keys(settings?.ssl ?? {}).length && !request.ssl_key_password_ref))) ||
        (request.allow_deactivate !== undefined && (request.scope === 'list' ||
          !['read', 'update', 'cancel', 'test', 'connect', 'ssl_files', 'resize'].includes(action))) ||
        (request.verify_stay_open !== undefined && action !== 'cancel') ||
        ((request.include_properties !== undefined || request.include_controls !== undefined) && action !== 'read') ||
        (request.refresh_title !== undefined && (!wizardEdits || settings?.title !== undefined || settings?.label_mode === 'auto')) ||
        (request.allow_empty_title !== undefined && !wizardEdits) ||
        (dialog && !wizardEdits && !(action === 'read' && dialog.action === 'inspect')) ||
        (dialog?.action === 'inspect' && (dialog.server !== undefined || dialog.database !== undefined)) ||
        (dialog?.action === 'apply' && (dialog.server === undefined || dialog.database === undefined ||
          settings?.connection_string !== undefined)) ||
        (settings?.title !== undefined && settings.label_mode === 'auto') ||
        (settings?.title === '' && request.allow_empty_title !== true) ||
        (prompt && (action !== 'test' && !(action === 'connect' && request.scope !== 'list' && request.verify !== false))) ||
        (prompt && (prompt.action === 'cancel' ? prompt.password_ref || prompt.login !== undefined : !prompt.password_ref))) {
      throw Error('Supply only the ClickHouse arguments required by the selected action');
    }
    if ([settings?.connection_string, dialog?.server, dialog?.database, settings?.ssl?.ca_cert_path,
      settings?.ssl?.client_cert_path, settings?.ssl?.client_key_path].some(value => value !== undefined && !safeAddress(value))) {
      throw Error('Use connection addresses and SSL paths without embedded credentials or control characters');
    }
    const prepared = prepareStudioScenario({ ...request, scope: request.scope ?? (action === 'disconnect' ? 'list' : 'wizard') }, context);
    const { label: _label, settings: _settings, auth: _auth, prompt_auth: _prompt, connection_dialog: _dialog,
      ssl_key_password_ref: _sslSecret, ...record } = prepared.parameters;
    return { ...prepared, parameters: record };
  },
  beforeExecute(operation, _workspace, redactor) {
    const { auth, prompt_auth, ssl_key_password_ref } = operation.browserTask.parameters;
    const values = {};
    for (const [field, ref] of [['password', auth?.password_ref], ['promptPassword', prompt_auth?.password_ref],
      ['keyPassword', ssl_key_password_ref]]) {
      if (!ref) continue;
      const secret = readSecret(ref);
      redactor?.prime?.({ secret });
      values[field] = secret;
    }
    if (Object.keys(values).length) resolvedSecrets.set(operation.id, values);
  },
  browserCode(task) {
    if (task.parameters.action === importStatusAction) return makeClickHouseImportStatusCode(task, errors);
    if (task.parameters.action === visibilityAction) {
      return makeStudioBrowserCode(inspectClickHouseVisibility, task, bindClickHouseVisibility, makeStudioReceipt, guid);
    }
    if (consumerActions.includes(task.parameters.action)) {
      return makeStudioBrowserCode(runClickHouseConsumer, task, bindClickHouseConsumer, makeStudioReceipt);
    }
    const secrets = resolvedSecrets.get(task.operationId) ?? {};
    resolvedSecrets.delete(task.operationId);
    const { auth, prompt_auth, ssl_key_password_ref, ...parameters } = task.parameters;
    if ((auth?.password_ref && !secrets.password) || (prompt_auth?.password_ref && !secrets.promptPassword) ||
        (ssl_key_password_ref && !secrets.keyPassword)) throw secretError();
    if (prompt_auth) parameters.prompt_auth = { action: prompt_auth.action, login: prompt_auth.login };
    return makeStudioBrowserCode(runClickHouse, { ...task, parameters }, bindClickHouse, makeStudioReceipt,
      guid, safeAddress, browserSpec, secrets);
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.error?.code === 'CLICKHOUSE_LOCK_TIMEOUT_ZERO_NOT_APPLIED') {
      const { connection_id, deactivated_for_edit, ...extra } = outcome.output;
      if (outcome.status !== 'FAILED' || outcome.effect_possible !== true || outcome.cleanup_complete !== true ||
          !['create', 'update'].includes(p.action) || browserTask.parameters.settings?.lock_timeout !== 0 ||
          !guid(connection_id) || (p.connection_id !== undefined && connection_id !== guid(p.connection_id)) ||
          (deactivated_for_edit !== undefined && (deactivated_for_edit !== true || !p.allow_deactivate)) ||
          Object.keys(extra).length) throw Error('ClickHouse lock timeout receipt differs from the admitted write');
      return;
    }
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    if (p.action === importStatusAction) {
      if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
          o.target_node_id !== p.target_node_id || o.reference_node_id !== p.reference_node_id ||
          !o.import_status || outcome.effect_possible !== false ||
          Boolean(o.import_status.error_category) !== (o.import_status.error_code > 0)) {
        throw Error('ClickHouse import status receipt differs from the admitted request');
      }
      return;
    }
    if (p.action === visibilityAction) {
      if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
          o.connection_id !== guid(p.connection_id) || !o.visibility || outcome.effect_possible !== false) {
        throw Error('ClickHouse visibility receipt differs from the admitted request');
      }
      return;
    }
    if (consumerActions.includes(p.action)) {
      const c = o.consumer, replacing = p.action === 'replace_consumer_link';
      const configuring = p.action === 'configure_import';
      const probing = Boolean(browserTask.parameters.table_filters);
      const inspectingImport = p.action === 'inspect_consumer' && c?.kind === 'import';
      if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
          c?.target_node_id !== p.target_node_id || c?.reference_node_id !== p.reference_node_id ||
          c.old_reference_node_id !== p.old_reference_node_id || Boolean(c.neighbors_preserved) !== replacing ||
          c.connect_enabled !== (c.connection_state === 'configured') ||
          c.address_verified !== Boolean(browserTask.parameters.expected_address) ||
          Boolean(c.export_options) !== (c.kind === 'export' && p.action === 'inspect_consumer') ||
          Boolean(c.import_options) !== (configuring || inspectingImport) ||
          Boolean(c.table_options) !== (inspectingImport && (probing || c.import_options.mode === 'table')) ||
          Boolean(c.table_options?.filters_verified) !== probing ||
          (configuring && (c.kind !== 'import' || c.import_options.mode !== 'sql' || c.import_options.preview_enabled ||
            c.import_options.query_verified !== true ||
            (p.ignore_errors !== undefined && c.import_options.ignore_errors !== p.ignore_errors))) ||
          (replacing && (c.connection_state !== 'configured' || outcome.effect_possible !== true)) ||
          outcome.effect_possible !== (replacing || configuring)) {
        throw Error('ClickHouse consumer receipt differs from the admitted action');
      }
      return;
    }
    const wizardSettings = p.scope === 'wizard' && p.action !== 'connect';
    const tested = p.action === 'test';
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action || o.scope !== p.scope ||
        (p.connection_id !== undefined && o.connection_id !== guid(p.connection_id)) ||
        o.active !== (o.status === 'on') || o.active !== (p.action === 'connect') ||
        (o.deactivated_for_edit && !p.allow_deactivate) ||
        (p.action === 'connect' && o.live_verified !== (p.scope === 'wizard' && p.verify !== false)) ||
        Boolean(o.settings) !== wizardSettings || Boolean(o.tested_settings) !== (tested && wizardSettings) ||
        (typeof o.test_passed === 'boolean') !== tested || Boolean(o.test_error_category) !== (o.test_passed === false) ||
        Boolean(o.properties) !== Boolean(p.include_properties) || Boolean(o.stayed_open) !== Boolean(p.verify_stay_open) ||
        Boolean(o.controls) !== Boolean(p.include_controls) ||
        (typeof o.cluster_editable === 'boolean') !== Boolean(p.cluster_probe) ||
        (o.cluster_count !== undefined) !== Boolean(p.cluster_probe && o.test_passed) ||
        Boolean(o.ssl_dialog_cancelled) !== Boolean(p.cancel_ssl) ||
        (p.action === 'ssl_files' ? !browserSpec.sslPickers.every((name, i) => o.ssl_file_pickers?.[i] === name) :
          o.ssl_file_pickers !== undefined) ||
        Boolean(o.resize_verified) !== (p.action === 'resize') ||
        (p.action === 'disconnect' && o.status === 'on')) throw Error('ClickHouse receipt differs from the admitted action');
  },
  cleanup(operation) {
    resolvedSecrets.delete(operation.id);
  },
  redactForLog(outcome) {
    if (!outcome.output) return outcome;
    const { label, settings, tested_settings, properties, connection_dialog_state, ...safe } = outcome.output;
    return { ...outcome, output: safe };
  },
  uncertainCode: 'CLICKHOUSE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before repeating the ClickHouse action.',
};

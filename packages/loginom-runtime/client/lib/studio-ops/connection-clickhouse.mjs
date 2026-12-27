import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { runClickHouse, bindClickHouse } from './connection-clickhouse-browser.mjs';

const key = 'connection.clickhouse';
const enumOf = (...values) => ({ enum: values });
const string = { type: 'string' };
const bool = { type: 'boolean' };
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const shape = (properties, required = []) => studioObjectSchema(properties, required);
const timeout = int(0, 2073600);
const lockTimeout = { oneOf: [enumOf('default', 'infinite'), int(1, 2147483647)] };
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
  action: enumOf('create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect'),
};
const scope = enumOf('wizard', 'list');
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, connection_id: STUDIO_GUID_SCHEMA, label: string,
  settings: shape({ ...fields, ssl: shape(sslFields) }),
  auth: studioObjectSchema({ password_ref: secretRef }),
  prompt_auth: shape({ action: enumOf('submit', 'cancel'), login: string, password_ref: secretRef }, ['action']),
  ssl_key_password_ref: secretRef,
  connection_dialog: shape({ action: enumOf('inspect', 'apply', 'cancel'), server: string, database: string }, ['action']),
  scope, verify: bool, allow_deactivate: bool, verify_stay_open: bool,
  include_properties: bool, refresh_title: bool, allow_empty_title: bool,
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
};
const row = {
  ...identity, scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'clickhouse' },
  label: string, status: enumOf(...statuses), active: bool, package_saved: { const: false },
};
const snapshot = studioObjectSchema({
  ...fields, without_client: bool, lock_timeout: { oneOf: [lockTimeout, { const: null }] },
  ssl: studioObjectSchema({ ...sslFields, summary: string }),
});
const outputSchema = shape({
  ...row, settings: snapshot, tested_settings: snapshot, live_verified: bool, stayed_open: bool,
  secret_applied: bool, ssl_key_secret_applied: bool, deactivated_for_edit: { const: true },
  test_passed: bool, test_error_category: enumOf(...errors.map(([category]) => category)),
  connection_dialog_state: studioObjectSchema({
    initial_server: string, initial_database: string, applied_string: { oneOf: [string, { const: null }] },
  }),
  properties: { type: 'array', maxItems: 400, items: shape({
    name: string, depth: int(0, 400), value: enumOf('Двойные кавычки', true, false), value_redacted: { const: true },
  }, ['name', 'depth']) },
}, Object.keys(row));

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
    description: 'Configure and test a ClickHouse connection in a writable prepared Studio module. '
      + 'Use create, read, update, cancel, test, connect or disconnect. Select an existing card by GUID or exact label. '
      + 'Wizard connect tests by default. Explicit verify:true requires wizard scope. '
      + 'List connect and verify:false only confirm the activation flag. '
      + 'Use password references and see references/studio/connections-clickhouse.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 100_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); }
    catch { throw Error('Invalid ClickHouse request'); }
    const { action, connection_id, label, connection_dialog: dialog, settings, auth, prompt_auth: prompt } = request;
    if (action === 'connect' && request.scope === 'list' && request.verify === true) {
      throw Object.assign(Error('ClickHouse connect with verify:true requires wizard scope'), {
        code: 'CLICKHOUSE_VERIFY_REQUIRES_WIZARD',
      });
    }
    const targetCount = Number(connection_id !== undefined) + Number(label !== undefined);
    const wizardEdits = ['create', 'update', 'cancel', 'test'].includes(action) && request.scope !== 'list';
    if (targetCount !== Number(action !== 'create') || (connection_id !== undefined && !guid(connection_id)) ||
        ((settings || auth || request.ssl_key_password_ref) && !wizardEdits) ||
        (request.scope !== undefined && !['test', 'connect'].includes(action)) ||
        (request.verify !== undefined && action !== 'connect') ||
        (request.allow_deactivate !== undefined && (request.scope === 'list' || !['read', 'update', 'cancel', 'test', 'connect'].includes(action))) ||
        (request.verify_stay_open !== undefined && action !== 'cancel') ||
        (request.include_properties !== undefined && action !== 'read') ||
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
    const secrets = resolvedSecrets.get(task.operationId) ?? {};
    resolvedSecrets.delete(task.operationId);
    const { auth, prompt_auth, ssl_key_password_ref, ...parameters } = task.parameters;
    if ((auth?.password_ref && !secrets.password) || (prompt_auth?.password_ref && !secrets.promptPassword) ||
        (ssl_key_password_ref && !secrets.keyPassword)) throw secretError();
    if (prompt_auth) parameters.prompt_auth = { action: prompt_auth.action, login: prompt_auth.login };
    return makeStudioBrowserCode(runClickHouse, { ...task, parameters }, bindClickHouse, makeStudioReceipt,
      guid, safeAddress, browserSpec, secrets);
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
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

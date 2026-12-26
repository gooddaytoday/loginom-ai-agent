import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { runWarehouse, bindWarehouse } from './connection-warehouse-browser.mjs';

const key = 'connection.warehouse';
const actions = ['create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect'];
const statuses = ['untested', 'on', 'off', 'error'];
const protocols = ['tcpip', 'netbeui', 'spx_ipx'];
const characterSets = [
  'ASCII', 'BIG_5', 'CYRL', 'DOS437', 'DOS850', 'DOS852', 'DOS857', 'DOS860', 'DOS861', 'DOS863', 'DOS865',
  'DOS866', 'EUCJ_0208', 'ISO8859_1', 'NEXT', 'NONE', 'OCTETS', 'SJIS_0208', 'UNICODE_FSS', 'WIN1250',
  'WIN1251', 'WIN1252', 'WIN1253', 'WIN1254', 'WIN1255', 'WIN1256', 'WIN1257', 'WIN1258', 'UTF8',
];
const errors = [
  ['empty_connection_string', 'не указана строка подключения|empty connection string', 'Не указана строка подключения'],
  ['unknown_host', 'failed to locate host|host was not found|unknown host|domain name services', 'Хост не найден'],
  ['connection_refused', 'failed to establish a connection|connection refused', 'Сервер отклонил соединение'],
  ['file_not_found', 'no such file or directory|file not found|файл не найден', 'Файл базы данных не найден'],
  ['invalid_path', 'invalid (database )?path|i/o error|unavailable database|path not found|недопустимый путь|не удалось получить путь к бд', 'Недопустимый путь к базе данных'],
  ['charset_transliterate', 'transliterat|транслитер|malformed string|character set', 'Ошибка преобразования кодировки'],
  ['missing_login', 'rejected by remote interface|не указан логин|missing login', 'Не указан логин'],
  ['auth_failed', 'user name and password are not defined|authentication failed|неверн.{0,12}парол', 'Учётные данные отклонены'],
  ['prompt_cancelled', 'подключение прервано', 'Подключение прервано'],
  ['prompt_timeout', 'время ожидания ввода логина и пароля|prompt timed out', 'Время ожидания ввода логина и пароля истекло'],
  ['other', '', 'Ошибка проверки подключения'],
];
const enumOf = (...values) => ({ enum: values });
const string = { type: 'string' };
const bool = { type: 'boolean' };
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const shape = (properties, required = []) => studioObjectSchema(properties, required);
const fields = {
  label_mode: enumOf('auto', 'custom'), title: { ...string, maxLength: 5000 }, comment: string,
  connection_string: string, login_prompt: bool, system_tables: bool, quote_names: bool, clear_pool: bool,
  character_set: nullable(enumOf(...characterSets)),
};
const required = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: enumOf(...actions) };
const scope = enumOf('wizard', 'list');
const mode = enumOf('local', 'remote');
const protocol = enumOf(...protocols);
const secretName = /^LOGINOM_DW_SECRET_[A-Z0-9_]+$/;
const secretRef = { oneOf: [
  studioObjectSchema({ env: { ...string, pattern: secretName.source } }),
  studioObjectSchema({ file: { ...string, minLength: 1 } }),
] };
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...required, connection_id: STUDIO_GUID_SCHEMA, label: string,
  settings: shape({ ...fields, login: string }),
  auth: shape({ password_ref: secretRef, clear_password: bool }),
  prompt_auth: shape({ action: enumOf('submit', 'cancel'), login: string, password_ref: secretRef }),
  connection_dialog: shape({ mode, protocol, server: string, database: string, action: enumOf('inspect', 'apply', 'cancel') }),
  scope, verify: bool, allow_deactivate: bool, include_properties: bool, verify_stay_open: bool,
  refresh_title: bool, allow_empty_title: bool,
}, ['operation_id', ...Object.keys(required)]);
const rowFields = {
  ...required, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'warehouse' }, label: string,
  status: enumOf(...statuses), active: bool, package_saved: { const: false }, scope,
};
const snapshot = studioObjectSchema({ ...fields, without_client: { const: false } });
const browserSpec = {
  vendor: 'Deductor Warehouse [Firebird]', protocols, characterSets, errors,
  fields: {
    label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
    ...Object.fromEntries(Object.entries({
      connection_string: 'DatabasePath', login: 'Login', password: 'Password', login_prompt: 'LoginPrompt',
      system_tables: 'SystemTables', quote_names: 'QuotedObjectNames', clear_pool: 'ClearPoolOnDeactivate',
      character_set: 'CharacterSet', without_client: 'WithoutClient',
    }).map(([name, ped]) => [name, 'ped' + ped + ';ValueControl'])),
  },
  fieldKinds: { system_tables: 'check', quote_names: 'check', clear_pool: 'check', character_set: 'combo' },
  pathFields: { protocol: 'cbxPathProtocol', server: 'txtPathServer', database: 'txtPathTable' },
  snapshotFields: Object.keys(snapshot.properties),
};
const outputSchema = shape({
  ...rowFields, settings: snapshot, tested_settings: snapshot, live_verified: bool, stayed_open: bool,
  auth: studioObjectSchema({ login_set: bool, password_masked: bool, secret_applied: bool, login_prompt: bool }),
  test_passed: bool, test_message: string, test_error_category: enumOf(...errors.map(([category]) => category)),
  deactivated_for_edit: { const: true },
  properties: { type: 'array', items: shape({
    name: string, depth: { type: 'integer', minimum: 0 },
    value: { oneOf: [bool, { type: 'number' }, string, { const: null }] }, value_redacted: { const: true },
  }, ['name', 'depth']) },
  connection_dialog_state: studioObjectSchema({
    initial_mode: mode, initial_protocol: nullable(protocol), initial_server: string, initial_database: string,
    applied_string: nullable(string),
  }),
}, Object.keys(rowFields));

function guid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

function safeAddress(value) {
  return typeof value === 'string' && !/\p{Cc}|\bpassword\s*=|[^\s:/\\;=@]+:[^\s:/\\;=@]*@/iu.test(value);
}

const resolvedSecrets = new Map();
const refusal = code => Object.assign(Error(code), { code });
const fileParts = value => value.split('/');
const safeFileRef = value => !/[\\\p{Cc}]/u.test(value) && fileParts(value).every(part =>
  part && part !== '.' && part !== '..' && (process.platform !== 'win32' || !/:|[. ]$/.test(part)));
const secretOpenFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function openLinuxSecret(root, parts, leaf) {
  const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let dirFd = openSync(root, directoryFlags);
  try {
    if (!fstatSync(dirFd).isDirectory()) throw Error();
    for (const part of parts) {
      const parentFd = dirFd;
      dirFd = undefined;
      try {
        dirFd = openSync(`/proc/self/fd/${parentFd}/${part}`, directoryFlags);
      } finally {
        closeSync(parentFd);
      }
    }
    return openSync(`/proc/self/fd/${dirFd}/${leaf}`, secretOpenFlags);
  } finally {
    if (dirFd !== undefined) closeSync(dirFd);
  }
}

function readSecret(ref) {
  try {
    let value;
    if (ref.env) {
      value = process.env[ref.env];
    } else {
      const dir = process.env.LOGINOM_DW_SECRETS_DIR;
      if (!dir || !isAbsolute(dir) || !safeFileRef(ref.file) || !lstatSync(dir).isDirectory()) throw Error();
      const root = realpathSync(dir);
      const parts = fileParts(ref.file);
      const leaf = parts.pop();
      let fd, before, path;
      try {
        if (process.platform === 'linux') {
          fd = openLinuxSecret(root, parts, leaf);
        } else {
          let parent = root;
          if (!lstatSync(parent).isDirectory()) throw Error();
          for (const part of parts) {
            parent = join(parent, part);
            if (!lstatSync(parent).isDirectory()) throw Error();
          }
          path = join(parent, leaf);
          before = lstatSync(path);
          if (!before.isFile() || relative(root, realpathSync(path)) !== relative(root, path)) throw Error();
          fd = openSync(path, secretOpenFlags);
        }
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 4096) throw Error();
        if (before && (stat.dev !== before.dev || stat.ino !== before.ino ||
            relative(root, realpathSync(path)) !== relative(root, path))) throw Error();
        const bytes = Buffer.alloc(4097);
        let count = 0;
        while (count < bytes.length) {
          const read = readSync(fd, bytes, count, bytes.length - count);
          if (!read) break;
          count += read;
        }
        if (count > 4096) throw Error();
        value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count)).replace(/\r?\n$/, '');
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    if (!value || /[\0\r\n]/.test(value)) throw Error();
    return value;
  } catch {
    throw refusal('WAREHOUSE_SECRET_REF_UNAVAILABLE');
  }
}

export const connectionWarehouseOp = {
  tool: {
    name: 'dock_connection_warehouse',
    description: 'Configure or test a Deductor Warehouse [Firebird] card in a writable prepared Studio module. '
      + 'Use create, read, update, cancel, test, connect or disconnect. Except for create, select by GUID or exact label. '
      + 'Wizard connect tests by default. List connect and verify:false only set the activation flag. '
      + 'Supply passwords via LOGINOM_DW_SECRET_* or a relative file under LOGINOM_DW_SECRETS_DIR. '
      + 'clear_password requires an effective login_prompt: true. '
      + 'Use UTF8 or WIN1251 for Cyrillic DW data. See references/studio/connections-warehouse.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 100_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); }
    catch { throw Error('Invalid Warehouse request'); }

    const { action, connection_id, label, connection_dialog: dialog, settings, auth, prompt_auth: prompt } = request;
    const target = Number(connection_id !== undefined) + Number(label !== undefined);
    const wizardEdits = ['create', 'update', 'cancel', 'test'].includes(action) && request.scope !== 'list';
    const dialogAction = dialog?.action ?? 'apply';
    if (target !== Number(action !== 'create') || (connection_id !== undefined && !guid(connection_id)) ||
        ((settings || auth) && !wizardEdits) ||
        (request.scope !== undefined && !['test', 'connect'].includes(action)) ||
        (request.verify !== undefined && action !== 'connect') ||
        (request.allow_deactivate !== undefined && (request.scope === 'list' || !['read', 'update', 'cancel', 'test', 'connect'].includes(action))) ||
        (request.verify_stay_open !== undefined && action !== 'cancel') ||
        (request.include_properties !== undefined && action !== 'read') ||
        (request.refresh_title !== undefined && (action !== 'update' || settings?.title !== undefined || settings?.label_mode === 'auto')) ||
        (request.allow_empty_title !== undefined && !wizardEdits) ||
        (dialog && !wizardEdits && !(action === 'read' && dialogAction === 'inspect')) ||
        (dialogAction === 'inspect' && ['mode', 'protocol', 'server', 'database'].some(field => Object.hasOwn(dialog, field))) ||
        (settings?.title !== undefined && settings.label_mode === 'auto') ||
        (settings?.title === '' && request.allow_empty_title !== true) ||
        (auth?.password_ref && (auth.clear_password || settings?.login_prompt === true)) ||
        (prompt && (action !== 'test' && !(action === 'connect' && request.scope !== 'list' && request.verify !== false))) ||
        (prompt && (prompt.action === 'cancel' ? prompt.password_ref || prompt.login !== undefined : !prompt.password_ref))) {
      throw Error('Supply only the Warehouse arguments required by the selected action');
    }
    if (auth?.clear_password === true && (settings?.login_prompt === false ||
        ((action === 'create' || request.allow_deactivate === true) && settings?.login_prompt !== true))) {
      throw refusal('WAREHOUSE_PASSWORD_CLEAR_REQUIRES_LOGIN_PROMPT');
    }
    if ([settings?.connection_string, dialog?.server, dialog?.database].some(value => value !== undefined && !safeAddress(value))) {
      throw Error('Use a Firebird connection string without embedded credentials or control characters');
    }
    const prepared = prepareStudioScenario({ ...request, scope: request.scope ?? (action === 'disconnect' ? 'list' : 'wizard') }, context);
    const { label: _label, settings: _settings, auth: _auth, prompt_auth: _prompt, connection_dialog: _dialog, ...record } = prepared.parameters;
    return { ...prepared, parameters: record };
  },
  beforeExecute(operation, _workspace, redactor) {
    const { auth, prompt_auth } = operation.browserTask.parameters;
    const values = {};
    for (const [field, ref] of [['password', auth?.password_ref], ['promptPassword', prompt_auth?.password_ref]]) {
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
    const { auth, prompt_auth, ...parameters } = task.parameters;
    if ((auth?.password_ref && !secrets.password) || (prompt_auth?.password_ref && !secrets.promptPassword)) {
      throw refusal('WAREHOUSE_SECRET_REF_UNAVAILABLE');
    }
    if (auth?.clear_password) parameters.auth = { clear_password: true };
    if (prompt_auth) parameters.prompt_auth = { action: prompt_auth.action ?? 'submit', login: prompt_auth.login };
    return makeStudioBrowserCode(runWarehouse, { ...task, parameters }, bindWarehouse, makeStudioReceipt,
      guid, safeAddress, browserSpec, secrets);
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output, test = p.action === 'test';
    const settings = p.action !== 'connect' && p.action !== 'disconnect' && !(test && p.scope === 'list');
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action || o.scope !== p.scope ||
        (p.connection_id && o.connection_id !== guid(p.connection_id)) || o.provider !== 'warehouse' ||
        o.active !== (o.status === 'on') || (p.action !== 'connect' && o.active) ||
        (o.deactivated_for_edit && !p.allow_deactivate) || (p.action === 'connect' &&
          (o.live_verified !== (p.scope === 'wizard' && p.verify !== false) || (o.live_verified && !o.active))) ||
        Boolean(o.settings && o.auth) !== settings || Boolean(o.properties) !== Boolean(p.include_properties) ||
        Boolean(o.tested_settings) !== (test && p.scope === 'wizard') ||
        (typeof o.test_passed === 'boolean' && typeof o.test_message === 'string') !== test ||
        Boolean(o.test_error_category) !== (o.test_passed === false) || Boolean(o.stayed_open) !== Boolean(p.verify_stay_open)) {
      throw Error('Warehouse receipt differs from the admitted action');
    }
  },
  redactForLog(outcome) {
    if (!outcome.output) return outcome;
    const { label, settings, tested_settings, properties, connection_dialog_state, ...safe } = outcome.output;
    return { ...outcome, output: safe };
  },
  cleanup(operation) {
    resolvedSecrets.delete(operation.id);
  },
  uncertainCode: 'WAREHOUSE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before retrying.',
};

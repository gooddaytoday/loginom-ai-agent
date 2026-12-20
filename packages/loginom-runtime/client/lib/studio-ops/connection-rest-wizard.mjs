import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { validateActionParameters } from '../action-catalog.mjs';
import { createTextRedactor } from '../redact.mjs';
import { restVendor } from './connection-rest.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';

const key = 'connection.rest';
const actions = ['create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect'];
const statuses = ['untested', 'on', 'off', 'error'];
const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']; // Studio 7.4.2 wire order.
const modes = ['query', 'segments', 'replace'];
const types = ['boolean', 'datetime', 'real', 'integer', 'string', 'variant'];
const authModes = ['none', 'user_password', 'basic', 'oauth', 'client_cert_store', 'client_cert_files'];
const authFields = {
  mode: 'pedAuthMode', username: 'pedUserName', cert_path: 'pedSSLCert', key_path: 'pedSSLKey',
  password: 'pedPassword', token: 'pedToken', key_password: 'pedSSLKeyPassword',
};
const fieldNames = {
  label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
  base_url: 'pedURL', method: 'pedVerb', request_content_type: 'pedRequestContentType',
  response_content_type: 'pedResponseContentType', timeout_ms: 'pedTimeOut',
  skip_cert_verify: 'pedIgnoreCertificateErrors', url_param_mode: 'pedFieldType',
};
const enumOf = values => ({ enum: values });
const string = { type: 'string' };
const bool = { type: 'boolean' };
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: enumOf(actions) };
const wizardScope = enumOf(['wizard', 'list']);
const typeSchema = enumOf(types);
const urlParameters = {
  type: 'array', maxItems: 32, items: studioObjectSchema({
    name: { ...string, minLength: 1 }, type: typeSchema,
  }, ['name']),
};
const inputUrlParameters = { ...urlParameters, items: studioObjectSchema({
  ...urlParameters.items.properties, rename_from: { ...string, minLength: 1 },
}, ['name']) };
const settings = {
  label_mode: enumOf(['auto', 'custom']), title: string, comment: string, base_url: string,
  method: enumOf(methods), request_content_type: string, response_content_type: string,
  timeout_ms: { type: 'integer', minimum: 0, maximum: 2147483647 }, skip_cert_verify: bool,
  url_param_mode: enumOf(modes), url_parameters: urlParameters,
};
const secretName = /^LOGINOM_REST_SECRET_[A-Z0-9_]+$/;
const secretRef = {
  oneOf: [
    studioObjectSchema({ env: { ...string, pattern: secretName.source } }),
    studioObjectSchema({ file: { ...string, minLength: 1 } }),
  ],
};
const passwordFields = { username: string, password_ref: secretRef, clear_password: bool };
const secretFields = ['password', 'token', 'key_password'];
const auth = Object.fromEntries([
  ['none', { clear_auth_fields: bool }], ['user_password', passwordFields], ['basic', passwordFields],
  ['oauth', { token_ref: secretRef, clear_token: bool }], ['client_cert_store', {}],
  ['client_cert_files', { cert_path: string, key_path: string, key_password_ref: secretRef, clear_key_password: bool }],
].map(([mode, fields]) => [mode, studioObjectSchema({ mode: { ...string, const: mode }, ...fields }, ['mode'])]));
const authOutput = studioObjectSchema({
  auth_mode: enumOf(authModes), username_set: bool, secret_applied: bool, client_cert_configured: bool,
});
const outputSettings = studioObjectSchema({
  ...settings, url_parameters: { type: 'array', items: urlParameters.items },
}, Object.keys(settings).filter(name => name !== 'request_content_type'));
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: STUDIO_GUID_SCHEMA, label: { ...string, minLength: 1 },
  settings: studioObjectSchema({
    ...settings, url_parameters: inputUrlParameters, extract_url_params: bool, refresh_example: bool,
  }, []),
  auth: { oneOf: Object.values(auth) }, scope: wizardScope, accept_empty: bool, accept_invalid_url: bool,
  refresh_title: bool, allow_deactivate: bool,
}, ['operation_id', ...Object.keys(scope)]);
const receiptFields = {
  ...scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'rest' }, label: string,
  status: enumOf(statuses), active: bool, package_saved: { const: false },
};
const receiptRequired = [...Object.keys(scope), 'connection_id', 'provider', 'status', 'active', 'package_saved'];
const wizardFields = { settings: outputSettings, example_url: string, auth: authOutput };
const testFields = { test_passed: bool, test_message: string };

const resolvedSecrets = new Map();
const refusal = code => Object.assign(Error(code), { code });
function guid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}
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
      const dir = process.env.LOGINOM_REST_SECRETS_DIR;
      if (!dir || !isAbsolute(dir) || !safeFileRef(ref.file)) throw Error();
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
    throw refusal('REST_SECRET_REF_UNAVAILABLE');
  }
}

function classifyRestURL(url) {
  if (!url) return 'empty';
  const parsed = URL.parse(url);
  const authority = url.trimStart().replace(/^(?:[a-z][a-z0-9+.-]*:)?\/*/i, '').split(/[/?#]/, 1)[0];
  if (/[\\\p{Cc}]/u.test(url) || authority.includes('@') || parsed?.username || parsed?.password) return 'unsafe';
  return /^https?:\/\/[^/?#\s]+/i.test(url) && !/\s/u.test(url) && parsed?.hostname ? 'valid' : 'invalid';
}

function validate(request) {
  try { validateActionParameters(inputSchema, request); } catch { throw Error('Invalid REST connection arguments'); }
  const { action, connection_id, label, settings: patch = {}, auth: credentials, refresh_title } = request;
  const editing = ['create', 'update', 'cancel', 'test'].includes(action);
  const list = request.scope === 'list';
  const finishing = ['create', 'update'].includes(action);
  const own = name => Object.hasOwn(request, name);
  if (Number(connection_id !== undefined) + Number(label !== undefined) !== Number(action !== 'create') ||
      (connection_id !== undefined && !guid(connection_id)) ||
      (label !== undefined && !label.trim()) || ((!editing || list) && (own('settings') || credentials)) ||
      (own('scope') && !['test', 'connect'].includes(action)) ||
      (own('refresh_title') && action !== 'update') ||
      ((own('accept_empty') || own('accept_invalid_url')) && !finishing) ||
      (own('allow_deactivate') && (list || !['read', 'update', 'cancel', 'test'].includes(action))) ||
      (refresh_title && patch.label_mode === 'auto') ||
      (patch.title !== undefined && (!patch.title.trim() || patch.label_mode === 'auto' || refresh_title)))
    throw Error('Invalid arguments for REST action');

  const url = patch.base_url;
  const urlKind = classifyRestURL(url);
  if (urlKind === 'unsafe' || (urlKind === 'invalid' && finishing && !request.accept_invalid_url))
    throw Error('Use an HTTP(S) base URL without userinfo');
  if (finishing && (url === '' || (action === 'create' && url === undefined)) && !request.accept_empty)
    throw Error('Empty base_url requires accept_empty: true');
  const mime = value => /^[^/;\s]+\/[^/;\s]+(?:\s*;.*)?$/.test(value) && !/\p{Cc}/u.test(value);
  if (patch.request_content_type !== undefined && (!mime(patch.request_content_type) ||
      patch.request_content_type.split(';')[0].trim() === '*/*' || ['GET', 'DELETE'].includes(patch.method))) {
    throw Error('request_content_type requires POST, PUT or PATCH and a concrete MIME type');
  }
  if (patch.response_content_type !== undefined && !mime(patch.response_content_type))
    throw Error('Invalid response_content_type');
  if (patch.extract_url_params && patch.url_param_mode && patch.url_param_mode !== 'replace')
    throw Error('extract_url_params requires replace mode');
  const names = patch.url_parameters?.map(row => row.name.toLowerCase()) ?? [];
  const renames = patch.url_parameters?.filter(row => row.rename_from) ?? [];
  const sources = renames.map(row => row.rename_from.toLowerCase());
  const invalidName = name => name.trim() !== name || /\p{Cc}/u.test(name);
  if (new Set(names).size !== names.length || names.some(invalidName))
    throw Error('Use unique, nonempty URL parameter names');
  if (sources.length && (patch.url_param_mode === 'replace' || patch.extract_url_params ||
      new Set(sources).size !== sources.length || renames.some(({ name, rename_from }, index) =>
        invalidName(sources[index]) || (rename_from.toLowerCase() !== name.toLowerCase() && names.includes(sources[index])))))
    throw Error('Use distinct rename_from names in query or segments mode');
  if (credentials?.mode === 'client_cert_store' && process.platform === 'linux')
    throw refusal('REST_AUTH_UNSUPPORTED');
  for (const name of secretFields) {
    const ref = credentials?.[name + '_ref'];
    if (ref && (credentials['clear_' + name] || (ref.file && !safeFileRef(ref.file))))
      throw refusal('REST_SECRET_REF_UNAVAILABLE');
  }
  for (const path of [credentials?.cert_path, credentials?.key_path]) {
    if (path && (!/^\/(?!\/)/.test(path) || /[\\\p{Cc}]/u.test(path) || path.split('/').includes('..')))
      throw Error('Use an absolute Studio storage path or an empty string');
  }
}

export const connectionRestWizardOp = {
  tool: {
    name: 'dock_connection_rest',
    description: [
      'Use a writable prepared Studio module. create adds an inactive REST card, read inspects it, update saves wizard',
      'settings, cancel discards a trial patch, test checks URL syntax, connect activates, disconnect deactivates.',
      'With scope: list, test checks the configured host and connect activates from the list without opening the wizard.',
      'Outside create select exactly one GUID connection_id or exact label. Use allow_deactivate for active read/update/cancel/test.',
      'accept_empty permits saving an empty base_url; accept_invalid_url permits saving a malformed draft URL.',
      'refresh_title resets a custom title on update without switching modes.',
      'settings include base_url, label_mode, title, comment, method, request_content_type (POST/PUT/PATCH), response_content_type,',
      'timeout_ms, skip_cert_verify, url_param_mode (query, segments, replace), url_parameters (ordered typed rows),',
      'extract_url_params (replace only) and refresh_example. Query and segments support rename_from on parameter rows.',
      'auth.mode selects none, user_password, basic, oauth, client_cert_files or client_cert_store (unsupported on Linux).',
      'none accepts clear_auth_fields. user_password/basic accept username, password_ref and clear_password.',
      'oauth accepts token_ref and clear_token. client_cert_files accepts cert_path, key_path, key_password_ref and clear_key_password.',
      'Supply only indirect secret references: {env: LOGINOM_REST_SECRET_*} or {file: relative path under LOGINOM_REST_SECRETS_DIR}.',
      'Codes: CONNECTION_NOT_FOUND, CONNECTION_LABEL_AMBIGUOUS, CONNECTION_CAPACITY, REST_EDIT_UNAVAILABLE,',
      'REST_ACTIVE_DEACTIVATE_REQUIRED, REST_SECRET_REF_UNAVAILABLE, REST_AUTH_UNSUPPORTED,',
      'REST_AUTH_SECRET_FILL_FAILED, REST_UNCONFIRMED.',
    ].join(' '),
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 90_000,
    output_schema: { oneOf: [
      studioObjectSchema({
        ...receiptFields, action: { const: 'test' }, scope: { const: 'list' }, ...testFields,
      }, [...receiptRequired, 'scope', ...Object.keys(testFields)]),
      studioObjectSchema({
        ...receiptFields, action: { const: 'test' }, scope: { const: 'wizard' },
        ...wizardFields, ...testFields, tested_settings: outputSettings,
      }, [...receiptRequired, ...Object.keys(wizardFields), ...Object.keys(testFields), 'tested_settings']),
      studioObjectSchema({
        ...receiptFields, action: enumOf(actions.filter(action => action !== 'test')), scope: wizardScope, ...wizardFields,
        enabled: studioObjectSchema(Object.fromEntries(
          [...Object.keys(settings), 'extract_url_params', 'refresh_example', 'auth', 'test', 'connect', 'finish']
            .map(name => [name, bool]),
        ), []),
      }, receiptRequired),
    ] },
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validate(request);
    const prepared = prepareStudioScenario(request, context);
    const { label, settings, auth, ...recordParameters } = prepared.parameters;
    return { ...prepared, parameters: recordParameters };
  },
  beforeExecute(operation, _workspace, redactor) {
    const patch = operation.browserTask.parameters.auth;
    const values = {};
    for (const name of secretFields) {
      const ref = patch?.[name + '_ref'];
      if (ref) {
        const value = readSecret(ref);
        redactor?.prime?.({ secret: value });
        values[name] = value;
      }
    }
    if (Object.keys(values).length) resolvedSecrets.set(operation.id, values);
  },
  browserCode(task) {
    const values = resolvedSecrets.get(task.operationId) ?? {};
    resolvedSecrets.delete(task.operationId);
    const { auth, ...parameters } = task.parameters;
    if (auth) {
      if (secretFields.some(name => auth[name + '_ref'] && !Object.hasOwn(values, name)))
        throw refusal('REST_SECRET_REF_UNAVAILABLE');
      parameters.auth = Object.fromEntries(Object.entries(auth).filter(([name]) => !name.endsWith('_ref')));
    }
    return makeStudioBrowserCode(runRestWizard, { ...task, parameters }, restSurface, makeStudioReceipt, guid, {
      fieldNames, authFields, modes, types, methods, authModes, statuses, restVendor, secretFields,
    }, values, createTextRedactor, createRestTextRedactor, classifyRestURL);
  },
  cleanup(operation) {
    resolvedSecrets.delete(operation.id);
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const listTest = p.action === 'test' && p.scope === 'list';
    const hasSettings = ['create', 'read', 'update', 'cancel', 'test'].includes(p.action) && !listTest;
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
        o.scope !== p.scope || (listTest && o.status !== (o.test_passed ? 'off' : 'error')) ||
        (p.connection_id && o.connection_id !== guid(p.connection_id)) || o.provider !== 'rest' ||
        o.active !== (p.action === 'connect') || o.active !== (o.status === 'on') ||
        Boolean(o.settings && o.auth && typeof o.example_url === 'string') !== hasSettings ||
        Boolean(o.enabled) !== (p.action === 'read') || Boolean(o.tested_settings) !== (p.action === 'test' && !listTest) ||
        (typeof o.test_passed === 'boolean' && typeof o.test_message === 'string') !== (p.action === 'test'))
      throw Error('REST receipt differs from admitted action');
  },
  redactForLog(outcome) {
    const privateKeys = new Set(['label', 'title', 'comment', 'base_url', 'example_url', 'test_message', 'username', 'cert_path', 'key_path']);
    const strip = value => Array.isArray(value) ? value.map(strip) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([name]) =>
        !privateKeys.has(name) && (!/secret|password|token/i.test(name) || name === 'secret_applied'))
        .map(([name, item]) => [name, strip(item)]))
      : value;
    return outcome.output ? { ...outcome, output: strip(outcome.output) } : outcome;
  },
  uncertainCode: 'REST_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before retrying.',
};

function createRestTextRedactor(createTextRedactor) {
  const { text, secretField } = createTextRedactor();
  const marker = '[redacted]';
  const credentialName = /(?:^|[_-])(?:auth|key|sig|signature|credential|code)(?:$|[_-])/i;
  const sensitive = key => secretField(key) || credentialName.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
  const scrub = raw => text(raw.replace(/\b(?:Bearer|Basic)\s+[^\s,;&}#]+/gi, marker)
    .replace(/([?&])([^=\s&#]+)=([^\s&#]+)/g, (pair, delimiter, key) => {
      try { return sensitive(decodeURIComponent(key)) ? delimiter + key + '=' + marker : pair; }
      catch { return delimiter + marker; }
    }));
  const parts = /(https?:\/\/[^\s<>"`]+|\b(?:access[_-]?token|token|api[_-]?key|password|passwd|secret|auth|key|sig|signature|credential)\s*=\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&}]+))/gi;

  return value => value.split(parts).map((part, index) => {
    if (index % 2 === 0) return scrub(part);
    if (!/^https?:\/\//i.test(part)) return part.slice(0, part.indexOf('=') + 1) + marker;
    try {
      const url = new URL(part);
      const original = url.href;
      url.username = '';
      url.password = '';
      for (const segment of url.pathname.split('/')) {
        const decoded = decodeURIComponent(segment);
        if (secretField(decoded) || [...decoded.matchAll(/;([^;=]+)=/g)].some(([, key]) => sensitive(key)))
          return url.origin + '/';
      }
      const query = new URLSearchParams(Array.from(url.searchParams, ([key, value]) => [
        key, sensitive(key) ? marker : scrub(value),
      ])).toString();
      if (query !== url.searchParams.toString()) url.search = query;
      const fragment = decodeURIComponent(url.hash);
      if (/(?:token|password|passwd|secret|key|auth|sig|credential|cookie)/i.test(fragment) || scrub(fragment) !== fragment)
        url.hash = marker;
      return url.href === original ? part : url.href.replaceAll('%5Bredacted%5D', marker);
    } catch { return '[URL omitted: invalid]'; }
  }).join('');
}

async function runRestWizard(page, task, runtime, poll, _evaluate, surface, receipt, guid, spec, secrets,
  createTextRedactor, createRestTextRedactor, classifyRestURL) {
  const p = task.parameters, patch = p.settings ?? {}, credentials = p.auth;
  const { action, document_id, workflow_id } = p;
  let handle, initial, target, result, failure, cancelBaseline, created = false, committed = false;
  let effect = false, clean = false, restoring = false, secretApplied = false;
  let resultAcknowledged = false, closeClick;
  const send = (phase, value) => handle.evaluate((dispatch, args) => dispatch(...args), [phase, value]);
  const wait = step => poll(page, Math.min(Date.now() + 4000, task.deadline - (restoring ? 0 : 8000)), step);
  const waitNetwork = step => poll(page, task.deadline - 8000, step);
  const control = name => send('control', name);
  const requireState = where => wait(async () => await send('where') === where && await send('quiet'));
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  async function gesture(name, method = 'click', value, before) {
    const selector = await wait(() => control(name));
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await control(name) !== selector) throw Error('REST control changed');
    if (['btnConfigConnection', 'btnClose', 'btnURLTest', 'btnExecute', 'btnDeleteConnection',
      'btnTestConnection', 'btnConnect'].includes(name))
      await send('arm', name);
    before?.();
    if (method === 'fill' || method === 'secret' || method === 'enter') {
      try {
        await locator.fill(String(value), options);
        await locator.press(method === 'enter' ? 'Enter' : 'Tab', options);
      } catch {
        throw Error(method === 'secret' ? 'REST_AUTH_SECRET_FILL_FAILED' : 'REST_EDIT_UNAVAILABLE');
      }
    } else if (method === 'commit') await locator.press('Enter', options);
    else await locator[method](options);
  }

  const acknowledgeResult = () => gesture('resultOK', 'click', undefined, () => { resultAcknowledged = true; });

  async function toModule() {
    if (await control('crumb')) await gesture('crumb');
    else {
      if (await control('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await requireState('module');
  }
  const rows = () => wait(() => send('rows'));
  const currentRow = () => wait(async () => (await rows()).find(row => row.connection_id === target.connection_id));
  async function select(row) {
    await send('target', row.connection_id);
    await gesture('row');
  }
  async function open(row) {
    if (row.status === 'on' && !p.allow_deactivate) {
      failure = 'REST_ACTIVE_DEACTIVATE_REQUIRED';
      return false;
    }
    await select(row);
    closeClick = undefined;
    await gesture('btnConfigConnection');
    const stage = await wait(async () => await send('where') === 'wizard' ? 'wizard'
      : await control('deactivateNo') ? 'deactivate' : null);
    if (stage === 'deactivate' && !p.allow_deactivate) {
      await gesture('deactivateNo');
      await requireState('list');
      if ((await currentRow()).status !== 'on') {
        effect = true;
        throw Error('REST_UNCONFIRMED');
      }
      failure = 'REST_ACTIVE_DEACTIVATE_REQUIRED';
      return false;
    }
    if (stage === 'deactivate') await gesture('deactivateYes', 'click', undefined, () => { effect = true; });
    if (row.status === 'on') effect = true;
    await requireState('wizard');
    return true;
  }
  async function close() {
    if (!closeClick) {
      if (await control('authCancel')) {
        await gesture('authCancel');
        await requireState('wizard');
      }
      await gesture('btnClose', 'click', undefined, () => { closeClick = 'btnClose'; });
    }
    if (closeClick === 'btnClose') {
      const stage = await wait(async () => await send('where') === 'list' ? 'list'
        : await control('closeYes') ? 'confirm' : null);
      if (stage === 'confirm') await gesture('closeYes', 'click', undefined, () => { closeClick = 'closeYes'; });
    }
    await requireState('list');
  }

  async function choose(name, wire) {
    await gesture(['picker', name]);
    await gesture(['option', name, wire]);
  }
  async function edit(name, value) {
    const field = () => send('field', [name, value]);
    const { kind, matches } = await wait(field);
    if (matches) return;
    if (kind === 'choice') {
      const map = { method: spec.methods, url_param_mode: spec.modes, mode: spec.authModes };
      const wire = name === 'label_mode' ? value === 'auto' : map[name].indexOf(value);
      await choose(name, wire);
    } else if (kind === 'check') await gesture(['check', name]);
    else await gesture(['input', name], 'fill', name === 'timeout_ms' && value === 0 ? '' : value);
    await wait(async () => (await field())?.matches);
  }

  async function authState(apply = false) {
    await gesture('authOpen');
    await wait(() => send('auth'));
    if (apply && credentials) {
      if (credentials.clear_auth_fields) {
        for (const [mode, fields] of [
          ['user_password', ['username', 'password']], ['oauth', ['token']],
          ['client_cert_files', ['cert_path', 'key_path', 'key_password']],
        ]) {
          await edit('mode', mode);
          for (const name of fields) {
            if (spec.secretFields.includes(name)) await gesture(['input', name], 'secret', '');
            else await edit(name, '');
          }
        }
      }
      await edit('mode', credentials.mode);
      for (const name of ['username', 'cert_path', 'key_path']) {
        if (credentials[name] !== undefined) await edit(name, credentials[name]);
      }
      for (const name of spec.secretFields) {
        if (!Object.hasOwn(secrets, name) && !credentials['clear_' + name]) continue;
        await gesture(['input', name], 'secret', secrets[name] ?? '');
        if (Object.hasOwn(secrets, name)) secretApplied = true;
      }
    }
    const state = await wait(() => send('auth'));
    await gesture(apply && credentials ? 'authOK' : 'authCancel');
    await requireState('wizard');
    return state;
  }
  async function snapshot() {
    const state = await wait(() => send('snapshot'));
    return { ...state, auth: await authState() };
  }
  const sameSaved = (left, right) => left.settingsVersion === right.settingsVersion && same(left.auth, right.auth);
  async function verifySaved(expected) {
    await open(await currentRow());
    const actual = await snapshot();
    await close();
    if (!sameSaved(actual, expected)) throw Error('REST_UNCONFIRMED');
    return actual;
  }

  async function verifyCancelled(expected) {
    cancelBaseline = undefined;
    const previousEffect = effect;
    effect = true;
    const row = await currentRow();
    if (row.titleVersion !== target.titleVersion || row.status === 'on' ||
        (target.status !== 'on' && row.status !== target.status)) throw Error('REST_UNCONFIRMED');
    const actual = await verifySaved(expected);
    effect = previousEffect;
    return actual;
  }

  const params = () => wait(() => send('params'));
  async function renameParameter(from, to) {
    await gesture(['nameCell', from], 'dblclick');
    await gesture('nameEditor', 'enter', to);
    await wait(async () => (await params()).some(row => row.name === to) && !(await control('nameEditor')));
  }
  async function synchronize(requested, mode) {
    let list = await params();
    const names = new Set(requested.map(row => row.name));
    const renames = requested.filter(row => row.rename_from);
    if (mode === 'replace' && (renames.length || list.length !== requested.length || list.some(row => !names.has(row.name))))
      throw Error('REST_EDIT_UNAVAILABLE');
    const existing = new Map(list.map(row => [row.name, row]));
    const existingNames = new Map(list.map(row => [row.name.toLowerCase(), row.name]));
    if (renames.some(row => {
      const current = existingNames.get(row.name.toLowerCase());
      return !existing.has(row.rename_from) || (current !== undefined && current !== row.rename_from);
    }))
      throw Error('REST_EDIT_UNAVAILABLE');
    const desired = requested.map(({ name, type, rename_from }) => ({
      name, type: type ?? existing.get(rename_from)?.type ?? 'string',
    }));
    for (const row of renames) {
      if (row.rename_from !== row.name) await renameParameter(row.rename_from, row.name);
    }
    if (renames.length) list = await params();
    for (const row of list.filter(item => !names.has(item.name))) {
      await gesture(['paramRow', row.name]);
      await gesture(['paramAction', 'btnDelete', row.name]);
      await wait(async () => !(await params()).some(item => item.name === row.name));
    }
    for (const row of desired) {
      list = await params();
      let position = list.findIndex(item => item.name === row.name);
      if (position < 0) {
        const previous = list;
        await gesture('btnAdd');
        const added = await wait(async () => {
          const next = await params();
          const extra = next.filter(item => !previous.some(old => old.name === item.name));
          return next.length === previous.length + 1 && extra.length === 1 ? extra[0] : null;
        });
        if (added.name !== row.name) await renameParameter(added.name, row.name);
        list = await params();
        position = list.findIndex(item => item.name === row.name);
        if (position < 0) throw Error('REST_EDIT_UNAVAILABLE');
      }
      if (list[position].type !== row.type) {
        await gesture(['typeCell', row.name], 'dblclick');
        await choose('typeEditor', spec.types.indexOf(row.type) + 1);
        if (await control('typeEditorInput')) await gesture('typeEditorInput', 'commit');
        await wait(async () => (await params()).find(item => item.name === row.name)?.type === row.type);
      }
    }
    async function move(name, from, to) {
      const step = Math.sign(to - from);
      const button = step > 0 ? 'btnMoveDown' : 'btnMoveUp';
      for (let position = from; position !== to; position += step) {
        await gesture(['paramRow', name]);
        await gesture(['paramAction', button, name]);
        await wait(async () => (await params())[position + step]?.name === name);
      }
    }
    for (const [index, row] of desired.entries()) {
      list = await params();
      const position = list.findIndex(item => item.name === row.name);
      const displaced = list[index];
      if (position === index + 1 && displaced.name === desired.at(-1).name)
        await move(displaced.name, index, list.length - 1);
      else if (position > index) await move(row.name, position, index);
    }
    if (!same(desired, await params())) throw Error('REST_EDIT_UNAVAILABLE');
  }

  async function configure(before) {
    const mode = patch.url_param_mode ?? before.settings.url_param_mode;
    const method = patch.method ?? before.settings.method;
    const labelMode = patch.label_mode ?? before.settings.label_mode;
    if ((patch.extract_url_params && mode !== 'replace') ||
        (patch.request_content_type !== undefined && ['GET', 'DELETE'].includes(method)) ||
        (patch.title !== undefined && labelMode !== 'custom') || (p.refresh_title && labelMode !== 'custom')) {
      throw Error('REST_EDIT_UNAVAILABLE');
    }
    // Apply dependencies first. The current mode controls which fields Studio enables.
    for (const name of Object.keys(spec.fieldNames)) {
      if (name !== 'title' && Object.hasOwn(patch, name)) await edit(name, patch[name]);
    }
    if (patch.title !== undefined) await edit('title', patch.title);
    if (labelMode === 'auto' && (patch.base_url !== undefined || patch.label_mode !== undefined)) {
      const baseURL = patch.base_url ?? before.settings.base_url;
      const title = baseURL ? 'REST: ' + baseURL : 'REST-сервис';
      await wait(async () => (await send('field', ['title', title, true]))?.matches);
    }
    if (p.refresh_title) {
      const title = () => send('field', ['title', 'REST-сервис']);
      if (!(await title())?.matches) await gesture('refreshTitle');
      await wait(async () => (await title())?.matches);
    }
    if (patch.extract_url_params) {
      if (await wait(() => send('extractState')) === 'ready') {
        await gesture('btnGetURLParam');
        await wait(async () => await send('extractState') === 'disabled');
      }
      if (patch.url_parameters) await wait(async () => {
        const extracted = await params();
        return extracted.length === patch.url_parameters.length &&
          patch.url_parameters.every(row => extracted.some(item => item.name === row.name));
      });
    }
    if (patch.url_parameters) await synchronize(patch.url_parameters, mode);
    if (patch.refresh_example && await control('btnExampleURLRefresh')) {
      await gesture('btnExampleURLRefresh');
      await wait(async () => !(await control('btnExampleURLRefresh')));
    }
    const expectedAuth = credentials ? await authState(true) : before.auth;
    const after = await snapshot();
    const changed = Object.keys(spec.fieldNames).filter(name => Object.hasOwn(patch, name));
    if (!same(expectedAuth, after.auth)) throw Error('REST_EDIT_UNAVAILABLE');
    for (const name of changed) {
      const expected = typeof patch[name] === 'string' ? await send('redact', patch[name]) : patch[name];
      if (after.settings[name] !== expected) throw Error('REST_EDIT_UNAVAILABLE');
    }
    return after;
  }

  async function newBlank() {
    const current = await rows();
    const added = current.filter(row => !initial.some(old => old.connection_id === row.connection_id));
    return added.length === 1 && (!target || target.connection_id === added[0].connection_id) &&
      added[0].blank && current.length === initial.length + 1 &&
      initial.every(old => current.some(row => same(old, row))) ? added[0] : null;
  }

  async function execute() {
    handle = await page.evaluateHandle(
      `(${surface})(${JSON.stringify(task)},${runtime},${guid},${JSON.stringify(spec)},(${createRestTextRedactor})(${createTextRedactor}),${classifyRestURL})`);
    await requireState('scenario');
    await toModule();
    await gesture('connections', 'dblclick');
    await requireState('list');
    initial = await rows();
    if (action === 'create') {
      if (initial.length >= 200) { failure = 'CONNECTION_CAPACITY'; return; }
      await gesture('vendor', 'dblclick', undefined, () => { created = true; effect = true; });
      target = await wait(newBlank);
    } else {
      const matches = initial.filter(row => p.connection_id ? row.connection_id === guid(p.connection_id) : row.matches_label);
      if (matches.length !== 1) { failure = matches.length ? 'CONNECTION_LABEL_AMBIGUOUS' : 'CONNECTION_NOT_FOUND'; return; }
      target = matches[0];
    }
    if (!target.rest || (target.status === 'on' && (action === 'connect' || p.scope === 'list'))) {
      failure = 'REST_EDIT_UNAVAILABLE';
      return;
    }
    if (action === 'disconnect' && target.status !== 'on') {
      result = {};
      return;
    }
    if (p.scope === 'list' || action === 'disconnect') {
      await select(target);
      const testing = action === 'test';
      const expectedStatus = action === 'disconnect' ? 'off' : 'on';
      await gesture(testing ? 'btnTestConnection' : 'btnConnect', 'click', undefined, () => { effect = true; });
      const observed = await waitNetwork(async () => {
        const dialog = await send('result');
        if (dialog) return dialog;
        if (!testing && await send('quiet') && (await send('rows'))?.some(row =>
          row.connection_id === target.connection_id && row.status === expectedStatus)) return { completed: true };
        return null;
      });
      if (!observed.completed) {
        await acknowledgeResult();
        await requireState('list');
        if (!testing) {
          effect = (await currentRow()).status !== target.status;
          throw Error('REST_UNCONFIRMED');
        }
        await waitNetwork(async () => (await send('rows'))?.some(row =>
          row.connection_id === target.connection_id && row.status === (observed.test_passed ? 'off' : 'error')));
      }
      result = testing ? observed : {};
      return;
    }
    if (!await open(target)) return;
    if (action === 'connect') {
      await gesture('btnExecute', 'click', undefined, () => { effect = true; });
      const stage = await waitNetwork(() => send('result'));
      if (stage !== 'list') {
        await acknowledgeResult();
        throw Error('REST_UNCONFIRMED');
      }
      await waitNetwork(async () => (await send('rows'))?.some(row =>
        row.connection_id === target.connection_id && row.status === 'on'));
      result = {};
      return;
    }
    const before = await snapshot();
    if (action === 'read') {
      await close();
      result = before;
      return;
    }
    if (action === 'cancel') cancelBaseline = before;
    const trial = Object.keys(patch).length || credentials || p.refresh_title ? await configure(before) : before;
    if (['create', 'update'].includes(action)) {
      const urlKind = await wait(() => send('urlKind'));
      const warning = urlKind === 'empty' ? 'Не указан URL сервиса'
        : urlKind === 'invalid' ? 'Неверный формат URL сервиса' : null;
      if ((urlKind === 'empty' && !p.accept_empty) ||
          (urlKind === 'invalid' && !p.accept_invalid_url)) throw Error('REST_EDIT_UNAVAILABLE');
      await gesture('btnDone', 'click', undefined, () => { if (!warning) { committed = true; effect = true; } });
      const stage = await wait(async () => await send('where') === 'list' ? 'list'
        : warning && await control(['acceptWarning', warning]) ? 'warning' : null);
      if (stage === 'warning') {
        await gesture(['acceptWarning', warning], 'click', undefined, () => { committed = true; effect = true; });
      }
      committed = true;
      effect = true;
      await requireState('list');
      if (warning && stage !== 'warning') throw Error('REST_UNCONFIRMED');
      result = await verifySaved(trial);
      delete result.enabled;
      return;
    }
    let tested;
    if (action === 'test') {
      await gesture('btnURLTest', 'click', undefined, () => { effect = true; });
      tested = await waitNetwork(() => send('result'));
      await acknowledgeResult();
    }
    await close();
    if (action === 'cancel') result = await verifyCancelled(before);
    else {
      if ((await currentRow()).titleVersion !== target.titleVersion) throw Error('REST_UNCONFIRMED');
      result = await verifySaved(before);
    }
    delete result.enabled;
    if (tested) Object.assign(result, tested, { tested_settings: trial.settings });
  }

  try {
    await execute();
  } catch (error) {
    const code = error?.message;
    failure ??= code === 'REST_AUTH_SECRET_FILL_FAILED' || code === 'REST_UNCONFIRMED' ? code
      : effect && (!created || committed) ? 'REST_UNCONFIRMED' : 'REST_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (handle) {
        if (!resultAcknowledged && await control('resultOK')) await acknowledgeResult();
        if (await control('deactivateNo')) await gesture('deactivateNo');
        if (await send('where') === 'wizard') await close();
        if (failure && created && !committed) {
          if (!target) failure = 'REST_UNCONFIRMED';
          else {
            if (!same(initial, await rows())) {
              await select(await wait(newBlank));
              await gesture('btnDeleteConnection');
              await gesture('deleteCardYes');
              await wait(async () => same(initial, await rows()));
            }
            effect = false;
          }
        }
        if (failure && cancelBaseline && await send('where') === 'list') {
          try { await verifyCancelled(cancelBaseline); }
          catch { failure = 'REST_UNCONFIRMED'; }
        }
        const row = result && !failure ? await currentRow() : null;
        if (await send('where') === 'list') await toModule();
        if (await send('where') === 'module') await gesture('scenario', 'dblclick');
        await requireState('scenario');
        clean = true;
        if (row) {
          const preserveStatus = ['cancel', 'read'].includes(action) && target.status !== 'on';
          const preserveLabel = ['cancel', 'test'].includes(action);
          if ((preserveStatus && row.status !== target.status) || (preserveLabel && row.titleVersion !== target.titleVersion) ||
              (row.status === 'on') !== (action === 'connect') ||
              (p.scope === 'list' && action === 'test' && row.status !== (result.test_passed ? 'off' : 'error'))) {
            effect = true;
            throw Error('REST_UNCONFIRMED');
          }
          if (action === 'test' && row.status === target.status) effect = false;
          Object.assign(result, { document_id, workflow_id, action, connection_id: row.connection_id,
            provider: 'rest', label: row.label, status: row.status, active: row.status === 'on' });
          if (p.scope) result.scope = p.scope;
          delete result.settingsVersion;
          if (result.auth) {
            delete result.auth.version;
            if (['create', 'update'].includes(action)) result.auth.secret_applied = secretApplied;
          }
        }
      }
      clean = true;
    } catch { failure ??= 'REST_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }
  return receipt(task, {
    actionKey: 'connection.rest', status: !clean || (failure && effect) ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    output: clean && !failure ? result : {}, cleanupComplete: clean, effectPossible: effect || !clean, code: failure,
  });
}

function restSurface(task, runtime, guid, spec, redactText, classifyRestURL) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = ui.requireSession();
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const listTid = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const inner = wizardTid + ';ConnectionWizard;', authTid = wizardTid + ';AuthModalWindow';
  const exact = (tid, root) => root === null ? null : ui.one(ui.exact(tid, root));
  const tid = el => el?.getAttribute('data-tid');
  const enabled = cmp => Boolean(cmp && !cmp.disabled && !cmp.readOnly);
  const selector = (el, cmp = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || cmp?.disabled || el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]'))
      return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const id = async node => guid(await node?.Guid) ?? guid(await node?.FConnectionNode?.Guid);
  const status = row => spec.statuses[row.ConnectionStatus];
  const isRest = row => row.IconCls === 'bg-vendor-icon-restclientconnection' && row.Group === 'REST-сервис';
  const blank = row => isRest(row) && row.Title === 'REST-сервис' && row.ConnectionPath === '' &&
    row.GeneratedTitle === true && row.ConnectionStatus === 0 && row.Deletable === true;
  const errorBox = () => ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const idle = cmp => {
    if (!cmp) return true;
    const queue = Object.getOwnPropertySymbols(cmp).find(symbol => symbol.description === 'LockQueue');
    return cmp[queue]?.IsEmpty !== false;
  };

  function completeRows(store, limit) {
    const source = ext.GetStoreSource?.(store) ?? store;
    const complete = ui.readCompleteStoreRows(source, { maxItems: limit });
    if (complete.complete) return complete.items;
    // The local Ext data source may expose getRange without load tracking.
    const rows = source?.getRange?.();
    if (complete.reason === 'store_not_loaded' && source.isLoaded === undefined && source.complete === undefined &&
        source.loadCount === undefined && Array.isArray(rows) && rows.length === source.getCount?.() &&
        !(source.getTotalCount?.() > rows.length) && !source.isFiltered?.() && rows.length <= limit) return rows;
    return null;
  }

  const settingsVersions = new Map(), titleVersions = new Map(), authVersions = new Map();
  let target, submission;
  return async (phase, value) => {
    const controller = card.Controller, current = controller?.Node?.data?.node, view = controller?.FController;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      pkg.ReadOnly === false && pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');

    if (phase === 'redact') return redactText(String(value ?? ''));
    const parent = current?.ParentNode;
    const where = current === workflow ? 'scenario' : current === module ? 'module'
      : current === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : target && parent?.ParentNode === connections && view?.FModelNode === parent.FConnectionNode &&
        await id(parent) === target ? 'wizard' : null;
    if (card.Controller !== controller || controller.Node?.data?.node !== current || controller.FController !== view) return null;
    const wizard = where === 'wizard' ? exact(wizardTid) : null, root = view?.FView?.el?.dom;
    const gridHost = wizard && exact(inner + 'grdParams', wizard);
    const gridView = wizard && exact(inner + 'grdParams;tbl', wizard);
    const grid = ui.native(gridHost)?.getStore ? ui.native(gridHost) : ui.native(gridView)?.ownerGrid;
    const wizardIdle = !wizard || (idle(ui.native(wizard)) && idle(grid));
    const overlays = ui.classifyOverlays();
    const [dialog] = overlays.dialogs;
    const modalOverlays = dialog && overlays.dialogs.length === 1
      ? ui.classifyOverlays({ ownedWizard: wizard, expectedModal: dialog }) : null;
    // Studio marks the background list panels while its confirmation is open.
    const owned = modalOverlays && !modalOverlays.foreignDialogs.length && !modalOverlays.menus.length &&
      modalOverlays.blockingMasks.every(mask => where === 'list' && root &&
        mask.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') &&
        (mask === card.el?.dom || mask === root));
    const form = owned && ui.native(dialog), title = form?.cfg?.title ?? form?.title;
    const message = ui.text(form?.msg?.el?.dom ?? exact('msgbox;cnt;cnt;cmp', dialog ?? null) ?? dialog);
    const authWindow = wizard && form?.$className === 'bg.connections.webservice.view.AuthModalWindow' &&
      dialog === exact(authTid) && title === 'Настройка аутентификации' ? dialog : null;
    const normal = form && form === globalThis.Ext.Msg && form.cfg !== submission?.normal;
    const error = form && form === errorBox() && form.cfg !== submission?.error && title === 'Loginom ' + task.build;
    const armed = button => submission?.button === button;
    const listTest = where === 'list' && armed('btnTestConnection');
    const wizardTest = wizard && armed('btnURLTest');
    const testPassed = normal && message === 'Тестирование соединения прошло успешно' &&
      ((wizardTest && title === 'Тестирование соединения') || (listTest && title === 'Loginom ' + task.build));
    // ErrorMsg can include native details and server text with credentials. Return known diagnostics only.
    const dialogText = error ? ui.text(dialog) : '';
    const urlError = dialogText.match(/Не указан URL сервиса|Неверный формат URL сервиса/)?.[0];
    const testFailed = error && (listTest || wizardTest);
    const connectFailed = error && ((armed('btnExecute') && (wizard || where === 'list')) ||
      (where === 'list' && ['connect', 'disconnect'].includes(task.parameters.action) && armed('btnConnect')));
    const msg = (button, caption) => {
      const match = new RegExp('^msgbox(?:-\\d+)?;tlb;' + button + '$');
      const el = dialog && ui.one(ui.all('[data-tid]', dialog).filter(node => match.test(tid(node))));
      return ui.text(el) === caption && ui.native(el) ? selector(el) : null;
    };

    if (phase === 'where') return where;
    if (phase === 'quiet') return !overlays.hasBlockingOverlay && wizardIdle;
    if (phase === 'target') { target = value; return true; }
    if (phase === 'arm') {
      submission = { button: value, normal: globalThis.Ext.Msg?.cfg, error: errorBox()?.cfg };
      return true;
    }
    if (phase === 'result') {
      if (testPassed) return { test_passed: true, test_message: redactText(message) };
      if (testFailed) {
        const diagnostic = urlError ?? dialogText.match(/Не удалось установить соединение/)?.[0]
          ?? 'Ошибка тестирования соединения';
        return { test_passed: false, test_message: redactText(diagnostic) };
      }
      if (connectFailed) return 'failed';
      return armed('btnExecute') && where === 'list' && !overlays.hasBlockingOverlay ? 'list' : null;
    }

    const [command, name, argument] = Array.isArray(value) ? value : [value];
    if (phase === 'control') {
      if (command === 'resultOK') return (testPassed || testFailed || connectFailed) && msg('ok', 'OK');
      if (command === 'closeYes' && wizard && armed('btnClose') && normal) {
        const confirm = ui.findCloseConfirmDialog({ prep, ownedWizard: wizard });
        return confirm ? selector(confirm.yesButton) : title === 'Подтвердить' &&
          message.includes('Вы действительно хотите закрыть мастер настройки?') && msg('yes', 'Да');
      }
      if (['deactivateNo', 'deactivateYes'].includes(command) && where === 'list' && armed('btnConfigConnection') &&
          normal && title === 'Loginom ' + task.build && message.includes('Настройка узла приведет к его деактивации.')) {
        return command === 'deactivateNo' ? msg('no', 'Нет') ?? msg('cancel', 'Нет') : msg('yes', 'Да');
      }
      if (command === 'deleteCardYes' && where === 'list' && armed('btnDeleteConnection') &&
          normal && title === 'Удаление подключения' && message === 'Действительно удалить подключение REST-сервис?') {
        const [record, ...others] = ext.GetSelectedGridRecords(view.ListView) ?? [];
        return record && !others.length && blank(record.data) && await id(record.data.Data) === target && msg('yes', 'Удалить');
      }
      if (authWindow && ['authOK', 'authCancel'].includes(command))
        return selector(exact(authTid + (command === 'authOK' ? ';btnOK' : ';btnCancel'), authWindow));
    }

    const authForm = name => exact(authTid + ';AuthenticationForm;' + spec.authFields[name] + ';ValueControl', authWindow);
    const wizardField = name => {
      const field = spec.fieldNames[name];
      if (!field) return null;
      const suffix = field.startsWith('ped') ? field + ';ValueControl' : field;
      return exact(inner + suffix, wizard) ?? exact(wizardTid + ';' + suffix, wizard);
    };
    // Closing must remain available when a stuck queue prevents normal wizard actions.
    if (!wizardIdle && !authWindow && !(phase === 'control' && command === 'btnClose')) return null;
    const renderGrid = grid?.getView?.() ?? ui.native(gridView);
    const editor = name => {
      const kind = name === 'typeEditor' ? 'cbx' : 'txt';
      const suffix = new RegExp(';grdParams;tbl;celleditor(?:-\\d+)?;' + kind + '$');
      return wizard && ui.one(ui.all('[data-tid]', wizard).filter(el => suffix.test(tid(el))));
    };
    const choices = { method: spec.methods, url_param_mode: spec.modes, mode: spec.authModes };
    const field = name => authWindow ? authForm(name)
      : ['typeEditor', 'nameEditor'].includes(name) ? editor(name) : wizardField(name);
    const state = name => {
      // Only safe fields are ever read, even when a secret editor is visible.
      if (spec.secretFields.includes(name)) return null;
      const cmp = ui.native(field(name)), raw = cmp?.getValue?.();
      if (raw === undefined) return null;
      const kind = name === 'skip_cert_verify' ? 'check' : (name === 'label_mode' || choices[name]) ? 'choice' : 'input';
      const value = name === 'label_mode' ? (raw === true ? 'auto' : raw === false ? 'custom' : null)
        : choices[name] ? (choices[name][raw] ?? null) : name === 'timeout_ms' && (raw === null || raw === '') ? 0 : raw ?? '';
      return { value, kind, enabled: enabled(cmp) };
    };

    if (phase === 'auth' && authWindow) {
      const auth_mode = state('mode')?.value;
      if (!auth_mode) return null;
      const username = state('username')?.value;
      const certPath = state('cert_path')?.value, keyPath = state('key_path')?.value;
      // Compare non-secret fields in the page and return only the snapshot identity.
      const key = JSON.stringify([auth_mode, username, certPath, keyPath]);
      if (!authVersions.has(key)) authVersions.set(key, authVersions.size);
      return {
        auth_mode, username_set: ['basic', 'user_password'].includes(auth_mode) && Boolean(username),
        client_cert_configured: auth_mode === 'client_cert_files' && Boolean(certPath && keyPath),
        secret_applied: false,
        version: authVersions.get(key),
      };
    }

    if (phase === 'control' && command === 'option' && (wizard || authWindow)) {
      const cmp = ui.native(field(name)), picker = cmp?.isExpanded && cmp.getPicker?.();
      const node = picker?.el?.dom;
      if (!enabled(cmp) || !ui.visible(node) || overlays.foreignDialogs?.some(entry => entry !== authWindow) ||
          overlays.menus.some(menu => menu !== node && !node.contains(menu)) ||
          ui.classifyOverlays({ expectedModal: authWindow, ownedWizard: wizard }).blockingMasks.length) return null;
      const rows = completeRows(cmp.getStore(), 50);
      const record = rows && ui.one(rows.filter(row => row.get(cmp.valueField) === argument));
      if (!record) return null;
      const item = picker.getNode?.(record) ??
        ui.one(ui.all('.x-boundlist-item', node).filter(option => ui.text(option) === String(record.get(cmp.displayField))));
      return node.contains(item) ? selector(item) : null;
    }

    if (authWindow || (wizard && !overlays.hasBlockingOverlay)) {
      if (phase === 'field') {
        const [fieldName, expected, masked] = value;
        const field = state(fieldName);
        if (!field) return null;
        const matches = masked ? redactText(field.value) === redactText(expected) : field.value === expected;
        return { kind: field.kind, matches };
      }
      if (phase === 'control' && ['input', 'picker', 'check'].includes(command)) {
        const el = field(name), cmp = ui.native(el);
        if (!enabled(cmp)) return null;
        if (command === 'input') return selector(cmp.inputEl?.dom);
        const suffix = command === 'check' ? ';DisplayEl' : ';trg_picker';
        return el && selector(exact(tid(el) + suffix, el));
      }
    }

    if (overlays.hasBlockingOverlay) return null;
    if (wizard) {
      const fixed = {
        authOpen: inner + 'txtAuth;trg_triggerAuthSettings', refreshTitle: wizardTid + ';fldLabel;trg_trgReturnDefaultConnectionTitle',
        btnClose: wizardTid + ';btnClose', btnDone: wizardTid + ';btnDone',
        acceptWarning: wizardTid + ';btnDone', btnExecute: wizardTid + ';btnExecute', btnURLTest: inner + 'btnURLTest',
        btnGetURLParam: inner + 'grdParams;btnGetURLParam', btnExampleURLRefresh: inner + 'btnExampleURLRefresh',
        btnAdd: inner + 'grdParams;btnAdd',
      };
      const wizardButton = name => {
        const id = fixed[name];
        return id && (exact(id, wizard) ?? ui.one(ui.all('[data-tid$=' + JSON.stringify(';' + id.split(';').at(-1)) + ']', wizard)));
      };
      if (phase === 'extractState') {
        const el = wizardButton('btnGetURLParam');
        return ui.native(el) ? selector(el) ? 'ready' : 'disabled' : null;
      }
      if (phase === 'urlKind') return classifyRestURL(state('base_url')?.value);
      if (phase === 'control' && fixed[command]) {
        const el = wizardButton(command);
        if (command === 'btnDone' && ui.text(el) !== 'Готово') return null;
        if (command === 'acceptWarning' && (ui.text(el) !== 'Всё равно продолжить' ||
            !ui.one(ui.all('[data-tid$=";btnError"]', wizard))?.getAttribute('data-qtip')?.includes(name))) return null;
        return selector(el);
      }
      if (phase === 'control' && command === 'nameEditor') return selector(ui.native(editor('nameEditor'))?.inputEl?.dom ?? editor('nameEditor'));
      if (phase === 'control' && command === 'typeEditorInput') return selector(ui.native(editor('typeEditor'))?.inputEl?.dom);
      const records = completeRows(grid?.getStore?.(), 200);
      const columns = grid?.getColumnManager?.()?.getColumns?.() ?? [];
      const dataIndex = name => columns.find(column =>
        column.getItemId?.() === name || tid(column.el?.dom)?.endsWith(';' + name))?.dataIndex;
      const nameKey = dataIndex('colName'), typeKey = dataIndex('colDataType');
      const params = records && nameKey && typeKey && records.map(record => ({
        name: record.get(nameKey), type: spec.types[record.get(typeKey) - 1],
      }));
      const valid = Array.isArray(params) && params.every(row => typeof row.name === 'string' && row.type) &&
        new Set(params.map(row => row.name)).size === params.length;
      if (phase === 'params') return valid ? params : null;
      if (phase === 'snapshot') {
        if (!valid) return null;
        const settings = {}, enabledControls = { url_parameters: enabled(grid) };
        for (const name of Object.keys(spec.fieldNames)) {
          const field = state(name);
          enabledControls[name] = field?.enabled === true;
          if (!field) {
            if (name === 'request_content_type') continue;
            return null;
          }
          if (field.value === null) return null;
          settings[name] = field.value;
        }
        settings.url_parameters = params;
        // Compare exact settings across wizard opens without exporting their raw values.
        const key = JSON.stringify(settings);
        if (!settingsVersions.has(key)) settingsVersions.set(key, settingsVersions.size);
        for (const [name, value] of Object.entries(settings)) {
          if (typeof value === 'string') settings[name] = redactText(value);
        }
        settings.url_parameters = params.map(row => ({ ...row, name: redactText(row.name) }));
        const example = ui.native(exact(inner + 'txtExampleURL', wizard))?.getValue?.();
        if (example === undefined) return null;
        for (const [name, button] of Object.entries({
          auth: 'authOpen', test: 'btnURLTest', connect: 'btnExecute', finish: 'btnDone',
          refresh_example: 'btnExampleURLRefresh', extract_url_params: 'btnGetURLParam',
        })) enabledControls[name] = Boolean(selector(wizardButton(button)));
        return { settings, settingsVersion: settingsVersions.get(key),
          example_url: redactText(String(example ?? '')), enabled: enabledControls };
      }
      if (phase === 'control' && valid && ['paramRow', 'paramAction', 'nameCell', 'typeCell'].includes(command)) {
        const record = records[params.findIndex(row => row.name === (command === 'paramAction' ? argument : name))];
        if (!record) return null;
        const row = renderGrid?.getNode?.(record);
        if (!row || !wizard.contains(row) || renderGrid.getRecord?.(row) !== record) return null;
        if (command === 'paramAction') {
          const selected = grid.getSelectionModel?.()?.getSelection?.() ?? ext.GetSelectedGridRecords?.(grid);
          if (selected?.length !== 1 || selected[0] !== record) return null;
          const el = exact(inner + 'grdParams;' + name, wizard) ??
            ui.one(ui.all('[data-tid$=' + JSON.stringify(';' + name) + ']', gridHost ?? wizard));
          return selector(el);
        }
        const cell = command === 'typeCell' ? 'colDataType_' : 'colName_';
        const el = ui.one(ui.all('[data-tid$=' + JSON.stringify(';' + cell + name) + ']', row));
        return selector(el);
      }
      return null;
    }

    if (phase === 'control' && ['scenario', 'list'].includes(where)) {
      if (command === 'crumb') return selector(ui.one(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
        .filter(el => ui.native(el)?._node?.data?.node === module)));
      const tree = exact('MF;MapTreeForm;tree');
      if (command === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      if (command === 'navigatorRow' && tree) {
        const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
        return selector(ui.one(ui.all('[data-tid$=";TreeText"]', tree).filter(el =>
          render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
      }
    }
    if (phase === 'control' && where === 'module' && ['connections', 'scenario'].includes(command)) {
      const label = command === 'connections' ? 'Подключения' : task.workflowRef.navigation_path.at(-1).label;
      return root && selector(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root).filter(el => ui.text(el) === label)));
    }
    if (where !== 'list' || !ui.visible(root) || view.Store?.isLoading?.() || view.Store?.getRemoteFilter?.()) return null;

    const records = completeRows(view.Store, 200);
    if (!records) return null;
    const rows = await Promise.all(records.map(async ({ data }) => ({
      connection_id: await id(data.Data),
      status: status(data), rest: isRest(data), blank: blank(data),
    })));
    const currentRecords = completeRows(view.Store, 200);
    if (controller.FController !== view || !currentRecords || currentRecords.length !== records.length ||
        !records.every((record, index) => currentRecords[index] === record) || rows.some(row => !row.connection_id || !row.status) ||
        new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (phase === 'rows') return rows.map((row, index) => {
      const { Title: label, ConnectionPath: path } = records[index].data;
      if (!titleVersions.has(label)) titleVersions.set(label, titleVersions.size);
      return { ...row, path: typeof path === 'string' ? redactText(path) : path,
        label: redactText(String(label ?? '')), matches_label: label === task.parameters.label, titleVersion: titleVersions.get(label) };
    });
    if (phase === 'control' && command === 'vendor') return rows.length < 200 && selector(exact(listTid + spec.restVendor, root));
    if (phase !== 'control') return null;
    const index = rows.findIndex(row => row.connection_id === target && row.rest), record = records[index];
    if (!record) return null;
    const list = view.ListView, render = list.getView?.() ?? list, element = render.getNode(record);
    if (command === 'row') return root.contains(element) && render.getRecord(element) === record && selector(element);
    if (!['btnConfigConnection', 'btnConnect', 'btnDeleteConnection', 'btnTestConnection'].includes(command)) return null;
    const selected = ext.GetSelectedGridRecords(list);
    const active = rows[index].status === 'on';
    if (selected?.length !== 1 || selected[0] !== record ||
        (command === 'btnConnect' && active !== (task.parameters.action === 'disconnect')) ||
        (command === 'btnTestConnection' && active) ||
        (command === 'btnDeleteConnection' && !rows[index].blank)) return null;
    return selector(exact(listTid + ';tbrActions;' + command, root));
  };
}

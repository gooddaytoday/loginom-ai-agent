import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { validateActionParameters } from '../action-catalog.mjs';
import { createTextRedactor } from '../redact.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { runSoapWizard, soapSurface } from './connection-soap-browser.mjs';

const key = 'connection.soap';
const actions = ['create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect'];
const statuses = ['untested', 'on', 'off', 'error'];
const authModes = ['none', 'user_password', 'basic', 'oauth', 'client_cert_store', 'client_cert_files'];
const authNames = ['wsdl_auth', 'client_auth'];
const secretFields = ['password', 'token', 'key_password'];

const string = { type: 'string' };
const bool = { type: 'boolean' };
const enumOf = values => ({ enum: values });
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: enumOf(actions) };
const sources = ['primary', 'reserve'];
const settings = {
  wsdl_source: string, reserve_enabled: bool, reserve_source: string,
  xslt_enabled: bool, xslt_source: string,
  label_mode: enumOf(['auto', 'custom']), title: string, comment: string,
  timeout_ms: { oneOf: [{ type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, { const: null }] },
  skip_cert_verify: bool, client_uses_wsdl_auth: bool,
};
const secretName = /^LOGINOM_SOAP_SECRET_[A-Z0-9_]+$/;
const secretRef = { oneOf: [
  studioObjectSchema({ env: { ...string, pattern: secretName.source } }),
  studioObjectSchema({ file: { ...string, minLength: 1 } }),
] };
const passwordFields = { username: string, password_ref: secretRef, clear_password: bool };
const auth = { oneOf: [
  ['none', {}], ['user_password', passwordFields], ['basic', passwordFields],
  ['oauth', { token_ref: secretRef, clear_token: bool }], ['client_cert_store', {}],
  ['client_cert_files', { cert_path: string, key_path: string, key_password_ref: secretRef, clear_key_password: bool }],
].map(([mode, fields]) => studioObjectSchema({ mode: { const: mode }, ...fields }, ['mode'])) };
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: STUDIO_GUID_SCHEMA,
  label: { ...string, minLength: 1 }, settings: studioObjectSchema(settings, []),
  wsdl_auth: auth, client_auth: auth, scope: enumOf(['wizard', 'list']), source: enumOf(sources),
  accept_empty: bool, refresh_title: bool, allow_deactivate: bool,
}, ['operation_id', ...Object.keys(scope)]);

const authSummary = studioObjectSchema({
  mode: enumOf(authModes), username_set: bool, client_cert_configured: bool, secret_applied: bool,
});
const outputSettings = studioObjectSchema(settings,
  Object.keys(settings).filter(name => name !== 'skip_cert_verify' && name !== 'title'));
const outputFields = {
  ...scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'soap' },
  label: string, label_redacted: { const: true }, status: enumOf(statuses), active: bool, package_saved: { const: false },
  scope: enumOf(['wizard', 'list']), source: enumOf(sources), test_passed: bool, diagnostic: string,
  settings: outputSettings, tested_settings: outputSettings,
  wsdl_auth: authSummary, client_auth: authSummary, effective_client_auth_mode: enumOf(authModes),
};
const refusal = code => Object.assign(Error(code), { code });
const resolvedSecrets = new Map();

function guid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

function safeStorageFile(value) {
  return !/[\\:?*#\p{Cc}]/u.test(value) && value.replace(/^\//, '').split('/')
    .every(part => part && part !== '.' && part !== '..');
}

function safeSource(value) {
  if (value === '') return true;
  if (!/^https?:\/\//i.test(value)) return safeStorageFile(value) && !value.includes('@');
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\\\s\p{Cc}]/u.test(value) || /^https?:\/\/[^/?#]*@/i.test(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    const sensitive = /password|passwd|secret|token|key|auth|credential|signature|(?:^|[_-])sig(?:$|[_-])/i;
    return Boolean(url.hostname) && !url.username && !url.password &&
      ![...url.searchParams.keys()].some(name => sensitive.test(name)) &&
      !sensitive.test(decodeURIComponent(url.hash));
  } catch {
    return false;
  }
}

function validate(request) {
  validateActionParameters(inputSchema, request);
  const { action, label, connection_id, scope, source, accept_empty, allow_deactivate, refresh_title } = request;
  const patch = request.settings ?? {};
  const editing = ['create', 'update', 'cancel'].includes(action) || (action === 'test' && scope !== 'list');
  if ((action === 'create' ? label !== undefined || connection_id !== undefined : Boolean(label) === Boolean(connection_id)) ||
      (connection_id && !guid(connection_id)) || (label && !label.trim()) ||
      (!editing && ['settings', ...authNames, 'refresh_title'].some(name => Object.hasOwn(request, name))) ||
      (Object.hasOwn(request, 'scope') && !['test', 'connect'].includes(action)) ||
      (source !== undefined && (action !== 'test' || scope === 'list')) ||
      (allow_deactivate !== undefined && (!['read', 'update', 'cancel', 'test'].includes(action) || scope === 'list')) ||
      (accept_empty !== undefined && !['create', 'update'].includes(action)) ||
      (action === 'create' && !patch.wsdl_source && !accept_empty) ||
      (patch.wsdl_source === '' && ['create', 'update'].includes(action) && !accept_empty) ||
      (patch.title !== undefined && (patch.label_mode === 'auto' || refresh_title)) ||
      (refresh_title && patch.label_mode === 'auto') ||
      (request.client_auth && patch.client_uses_wsdl_auth === true)) {
    throw refusal('SOAP_INVALID_ARGUMENTS');
  }
  for (const value of [patch.wsdl_source, patch.reserve_source, patch.xslt_source]) {
    if (value !== undefined && !safeSource(value)) throw refusal('SOAP_INVALID_SOURCE');
  }
  for (const name of authNames) {
    const credentials = request[name];
    if (!credentials) continue;
    if (credentials.mode === 'client_cert_store') throw refusal('SOAP_CERT_STORE_UNSUPPORTED');
    for (const secret of secretFields) {
      const ref = credentials[secret + '_ref'];
      if (ref && (credentials['clear_' + secret] || (ref.file && !safeFileRef(ref.file)))) {
        throw refusal('SOAP_SECRET_REF_UNAVAILABLE');
      }
    }
    for (const path of [credentials.cert_path, credentials.key_path]) {
      if (path && (!path.startsWith('/') || !safeStorageFile(path))) throw refusal('SOAP_INVALID_SOURCE');
    }
  }
}

export const connectionSoapOp = {
  tool: {
    name: 'dock_connection_soap',
    description: 'Manage one SOAP service in a prepared writable Studio 7.4.2 module. Create uses settings; other actions select an exact connection_id or label. Read, update, cancel (discard a trial patch), test (wizard primary/reserve or list), connect and disconnect. WSDL and XSLT use HTTP(S) or a FileStorage path. Use wsdl_auth/client_auth with indirect SOAP secret references. Active edit requires allow_deactivate. Never saves the package.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 90_000,
    output_schema: studioObjectSchema(outputFields, [
      ...Object.keys(scope), 'connection_id', 'provider', 'status', 'active', 'package_saved',
    ]),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validate(request);
    const prepared = prepareStudioScenario(request, context);
    const { label, settings, wsdl_auth, client_auth, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  beforeExecute(operation, _workspace, redactor) {
    const secrets = {};
    for (const name of authNames) {
      const auth = operation.browserTask.parameters[name];
      for (const secret of secretFields) {
        const ref = auth?.[secret + '_ref'];
        if (!ref) continue;
        const value = readSecret(ref);
        redactor?.prime?.({ secret: value });
        (secrets[name] ??= {})[secret] = value;
      }
    }
    if (Object.keys(secrets).length) resolvedSecrets.set(operation.id, secrets);
  },
  browserCode(task) {
    const secrets = resolvedSecrets.get(task.operationId) ?? {};
    resolvedSecrets.delete(task.operationId);
    const parameters = { ...task.parameters };
    for (const name of authNames) {
      if (!parameters[name]) continue;
      for (const field of secretFields) {
        if (parameters[name][field + '_ref'] && !Object.hasOwn(secrets[name] ?? {}, field)) {
          throw refusal('SOAP_SECRET_REF_UNAVAILABLE');
        }
      }
      parameters[name] = Object.fromEntries(Object.entries(parameters[name]).filter(([field]) => !field.endsWith('_ref')));
    }
    return makeStudioBrowserCode(runSoapWizard, { ...task, parameters }, soapSurface, makeStudioReceipt, guid,
      { authModes, authNames, statuses, secretFields }, secrets, createTextRedactor);
  },
  cleanup(operation) {
    resolvedSecrets.delete(operation.id);
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const testing = p.action === 'test';
    const wizardTest = testing && p.scope !== 'list';
    const hasSettings = ['create', 'read', 'update', 'cancel'].includes(p.action) || wizardTest;
    const hasLabel = typeof o.label === 'string';
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
        o.scope !== p.scope || o.source !== (wizardTest ? p.source ?? 'primary' : undefined) ||
        (p.connection_id && o.connection_id !== guid(p.connection_id)) || o.provider !== 'soap' ||
        hasLabel === (o.label_redacted === true) ||
        o.active !== (o.status === 'on') || (o.active && p.action !== 'connect') ||
        (p.action === 'connect' && !['on', 'error'].includes(o.status)) ||
        (testing && p.scope === 'list' && o.status !== (o.test_passed ? 'off' : 'error')) ||
        hasSettings !== Boolean(o.settings && o.wsdl_auth && o.effective_client_auth_mode) ||
        wizardTest !== Boolean(o.tested_settings) || testing !== (typeof o.test_passed === 'boolean') ||
        (hasSettings && (o.settings.client_uses_wsdl_auth
          ? o.client_auth || o.effective_client_auth_mode !== o.wsdl_auth.mode
          : o.effective_client_auth_mode !== o.client_auth?.mode))) {
      throw Error('SOAP receipt differs from admitted action');
    }
  },
  redactForLog(outcome) {
    if (!outcome.output) return outcome;
    const { label, settings, tested_settings, ...output } = outcome.output;
    return { ...outcome, output };
  },
  uncertainCode: 'SOAP_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before retrying.',
};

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
      const dir = process.env.LOGINOM_SOAP_SECRETS_DIR;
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
    if (!value || Buffer.byteLength(value) > 4096 || /[\0\r\n]/.test(value)) throw Error();
    return value;
  } catch {
    throw refusal('SOAP_SECRET_REF_UNAVAILABLE');
  }
}

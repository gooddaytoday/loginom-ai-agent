import {closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {isAbsolute, join, relative} from 'node:path';
import {validateActionParameters} from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import {normalizePostgresGuid} from '../imports-database-postgres-connection.mjs';
import {runWarehouseManage, bindWarehouse} from './connection-warehouse-manage-browser.mjs';

const key = 'connection.warehouse.manage';
const id = STUDIO_ID_SCHEMA, guid = STUDIO_GUID_SCHEMA, bool = {type: 'boolean'};
const actions = ['inspect_references', 'replace_reference', 'inspect_consumer', 'activate_consumer'];
const scope = {document_id: id, workflow_id: id, action: {enum: actions}};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const list = items => ({type: 'array', items});
const text = {type: 'string', minLength: 1, maxLength: 512};
const kinds = ['auto', 'import', 'export'];
const object = studioObjectSchema({id: nullable(text), label: nullable(text)});
const consumer = {
  target_node_id: id, consumer_kind: {enum: kinds.slice(1)}, connection_state: {enum: ['none', 'configured', 'error']},
  activated: bool, connect_enabled: bool, processes: list(object), dimensions: list(object),
};
const importFields = studioObjectSchema({
  saved: list(studioObjectSchema({...object.properties, checked: nullable(bool)})), source: list(object),
});
const secretName = '^LOGINOM_DW_SECRET_[A-Z0-9_]+$';
const passwordRef = {oneOf: [
  studioObjectSchema({env: {...text, pattern: secretName}}),
  studioObjectSchema({file: text}),
]};
const promptAuth = {oneOf: [
  studioObjectSchema({action: {const: 'cancel'}}),
  studioObjectSchema({action: {const: 'submit'}, login: {...text, minLength: 0}, password_ref: passwordRef}, ['password_ref']),
]};
const resolvedSecrets = new Map();
const reference = studioObjectSchema({
  node_id: id, canvas_label: {const: null}, connection_id: nullable(guid),
  orphaned: bool, card_active: bool, consumer_node_ids: list(id),
  output_port: {enum: ['Output_Connection-0', 'Output_Undefined-0']},
});

export const connectionWarehouseManageOp = {
  tool: {
    name: 'dock_connection_warehouse_manage',
    description: 'Inspect DW Firebird scenario references and consumer wizards, replace one consumer link, or activate a consumer. '
      + 'For inspect_references, pass only operation_id, document_id, workflow_id, and action (omit connection_id and target_node_id). '
      + 'Use a prepared root scenario. Does not save the package.',
    inputSchema: studioObjectSchema({
      operation_id: id, ...scope, connection_id: guid, target_node_id: id,
      consumer_kind: {enum: kinds}, inspect_object: text, prompt_auth: promptAuth,
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 75_000,
    output_schema: {oneOf: [
      studioObjectSchema({...scope, action: {const: 'inspect_references'}, package_saved: {const: false}, references: list(reference)}),
      studioObjectSchema({...scope, action: {const: 'replace_reference'}, package_saved: {const: false},
        target_node_id: id, connection_id: guid, old_reference_node_id: nullable(id), new_reference_node_id: id}),
      studioObjectSchema({...scope, action: {const: 'inspect_consumer'}, package_saved: {const: false}, ...consumer}),
      studioObjectSchema({...scope, action: {const: 'activate_consumer'}, package_saved: {const: false}, ...consumer,
        already_activated: bool, prompt_cancelled: bool, object_fields: importFields},
      [...Object.keys(scope), 'package_saved', ...Object.keys(consumer), 'already_activated', 'prompt_cancelled']),
    ]},
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validateActionParameters(connectionWarehouseManageOp.tool.inputSchema, request);
    const {action, target_node_id, inspect_object, prompt_auth, consumer_kind} = request;
    const connection_id = normalizePostgresGuid(request.connection_id);
    const inspection = action === 'inspect_references', replace = action === 'replace_reference';
    if (inspection === Boolean(target_node_id) || replace !== Boolean(connection_id)
        || !replace && request.connection_id !== undefined
        || (inspection || replace) && consumer_kind !== undefined
        || action !== 'activate_consumer' && (prompt_auth !== undefined || inspect_object !== undefined))
      throw Error('Unexpected Warehouse management arguments');
    if (prompt_auth && /[\p{Cc}]/u.test(prompt_auth.login ?? '')
        || inspect_object !== undefined && /[\p{Cc}]/u.test(inspect_object))
      throw Error('Invalid Warehouse consumer arguments');
    const prepared = prepareStudioScenario({...request, ...(connection_id ? {connection_id} : {})}, context,
      {writable: replace || action === 'activate_consumer', extraTask: {key}});
    const parameters = {...prepared.parameters};
    delete parameters.prompt_auth;
    delete parameters.inspect_object;
    return {...prepared, parameters};
  },
  beforeExecute(operation, _workspace, redactor) {
    const prompt = operation.browserTask.parameters.prompt_auth;
    if (!prompt?.password_ref) return;
    const secret = readSecret(prompt.password_ref);
    redactor?.prime?.({secret});
    if (prompt.login) redactor?.prime?.({secret: prompt.login});
    resolvedSecrets.set(operation.id, secret);
  },
  browserCode(task) {
    const password = resolvedSecrets.get(task.operationId);
    resolvedSecrets.delete(task.operationId);
    const {prompt_auth, ...parameters} = task.parameters;
    if (prompt_auth?.password_ref && !password) throw Error('WAREHOUSE_SECRET_REF_UNAVAILABLE');
    const auth = prompt_auth && {action: prompt_auth.action ?? 'submit', login: prompt_auth.login, password};
    return makeStudioBrowserCode(runWarehouseManage, {...task, parameters}, bindWarehouse, makeStudioReceipt,
      normalizePostgresGuid, auth ?? null);
  },
  cleanup(operation) {
    resolvedSecrets.delete(operation.id);
  },
  validateReceipt({parameters: p}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const output = outcome.output;
    if (Object.keys(scope).some(name => p[name] !== output[name]) || p.target_node_id !== output.target_node_id
        || p.connection_id !== output.connection_id
        || p.consumer_kind && p.consumer_kind !== 'auto' && p.consumer_kind !== output.consumer_kind
        || p.action.startsWith('inspect_') && outcome.effect_possible)
      throw Error('Warehouse receipt differs from the admitted request');
  },
  redactForLog(outcome) {
    const {processes, dimensions, object_fields, ...output} = outcome.output ?? {};
    return {...outcome, output};
  },
  uncertainCode: 'WAREHOUSE_MANAGE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and scenario before retrying.',
};

// Linux resolves each child relative to an open directory, so an exchanged path cannot escape the root.
function openSecret(root, parts, flags) {
  if (process.platform !== 'linux') {
    const path = join(root, ...parts);
    const before = lstatSync(path);
    if (!before.isFile() || relative(root, realpathSync(path)) !== relative(root, path)) throw Error();
    const fd = openSync(path, flags);
    try {
      const after = fstatSync(fd);
      if (before.dev !== after.dev || before.ino !== after.ino ||
          relative(root, realpathSync(path)) !== relative(root, path)) throw Error();
      return fd;
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }
  const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let parent = openSync(root, directoryFlags);
  try {
    for (const part of parts.slice(0, -1)) {
      const child = openSync(`/proc/self/fd/${parent}/${part}`, directoryFlags);
      closeSync(parent);
      parent = child;
    }
    return openSync(`/proc/self/fd/${parent}/${parts.at(-1)}`, flags);
  } finally {
    closeSync(parent);
  }
}

function readSecret(ref) {
  try {
    let secret;
    if (ref.env) {
      secret = process.env[ref.env];
    } else {
      const dir = process.env.LOGINOM_DW_SECRETS_DIR;
      const parts = ref.file.split('/');
      if (!dir || !isAbsolute(dir) || parts.some(part =>
        !part || part === '.' || part === '..' || /[:\\\p{Cc}]/u.test(part)
        || process.platform === 'win32' && /[. ]$/.test(part))) throw Error();
      const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
      const fd = openSecret(realpathSync(dir), parts, flags);
      const buffer = Buffer.alloc(4097);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 4096) throw Error();
        let size = 0;
        while (size < buffer.length) {
          const read = readSync(fd, buffer, size, buffer.length - size);
          if (!read) break;
          size += read;
        }
        if (size > 4096) throw Error();
        secret = new TextDecoder('utf-8', {fatal: true}).decode(buffer.subarray(0, size)).replace(/\r?\n$/, '');
      } finally {
        buffer.fill(0);
        closeSync(fd);
      }
    }
    if (!secret || Buffer.byteLength(secret) > 4096 || /[\0\r\n]/.test(secret)) throw Error();
    return secret;
  } catch {
    throw Error('WAREHOUSE_SECRET_REF_UNAVAILABLE');
  }
}

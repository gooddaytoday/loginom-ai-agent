import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { validateActionParameters } from '../action-catalog.mjs';
import { createTextRedactor } from '../redact.mjs';
import { connectionRestWizardOp } from './connection-rest-wizard.mjs';
import { runRestScenario, openRestScenario, wizardAction, wizardSurface, restUrlCredentials } from './connection-rest-scenario-browser.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema,
  prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';

const key = 'connection.rest.scenario';
const id = STUDIO_ID_SCHEMA, guidSchema = STUDIO_GUID_SCHEMA, shape = studioObjectSchema;
const str = { type: 'string' };
const bool = { type: 'boolean' };
const label = { ...str, minLength: 1, maxLength: 5000 };
const byGuid = { connection_id: guidSchema };
const byNode = { node_id: id };
const sourceNode = { source_node_id: id };
const target = { target_node_id: id };
const connectionIds = { type: 'array', items: guidSchema, minItems: 1, maxItems: 200, uniqueItems: true };
const fields = {
  base_url: 'pedURL', method: 'pedVerb', url_param_mode: 'pedFieldType',
  request_content_type: 'pedRequestContentType', response_content_type: 'pedResponseContentType',
  timeout_ms: 'pedTimeOut', skip_cert_verify: 'pedIgnoreCertificateErrors',
};
const authFields = {
  username: 'pedUserName', password: 'pedPassword', token: 'pedToken',
  cert_path: 'pedSSLCert', key_path: 'pedSSLKey', key_password: 'pedSSLKeyPassword',
};
const names = [...Object.keys(fields), ...Object.keys(authFields)];
const array = items => ({ type: 'array', items });
const enumOf = (...values) => ({ enum: values });
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const variableName = { ...str, minLength: 1, maxLength: 256 };
const bindings = shape(Object.fromEntries(names.map(name => [name, { oneOf: [
  shape({ mode: { const: 'direct' } }),
  shape({ mode: { const: 'variable' }, variable: variableName }),
] }])), []);
const card = connectionRestWizardOp;
const cardArgs = card.tool.inputSchema.properties;
const cardOutput = card.action.output_schema.oneOf
  .find(branch => branch.properties?.settings && branch.properties?.auth).properties;
const settingsKeys = [...Object.keys(fields), 'url_parameters', 'extract_url_params', 'refresh_example'];
const settings = shape({
  ...Object.fromEntries(settingsKeys.map(name => [name, cardArgs.settings.properties[name]])),
  url_parameters: { ...cardArgs.settings.properties.url_parameters, items: cardOutput.settings.properties.url_parameters.items },
  accept_empty: bool,
}, []);
const edits = { settings, auth: cardArgs.auth, variable_bindings: bindings, accept_empty: bool };
const deletion = { confirm_force_delete: { const: true }, cleanup_orphans: bool };
const sources = [byGuid, sourceNode];
const actions = {
  inspect_scenario: [{}],
  add_derived: [byGuid, { label }],
  retarget_reference: [{ ...byNode, ...byGuid }, { ...byNode, clear_source: { const: true } }],
  read_derived: [byNode],
  update_derived: [byNode],
  cancel_derived: [byNode],
  restore_derived: [byNode],
  update_derived_from_base: [byNode],
  link_consumer: sources.map(source => ({ ...target, ...source })),
  replace_consumer_link: sources.map(source => ({ ...target, ...source })),
  unlink_consumer: [target],
  force_delete: [{ ...byGuid, confirm_force_delete: deletion.confirm_force_delete },
    { connection_ids: connectionIds, confirm_force_delete: deletion.confirm_force_delete }],
};
const optional = {
  update_derived: edits, cancel_derived: edits,
  replace_consumer_link: { remove_old_reference: bool }, force_delete: { cleanup_orphans: bool },
};
const scope = { document_id: id, workflow_id: id };
const input = { type: 'object', additionalProperties: true, oneOf: Object.entries(actions).flatMap(([action, choices]) => choices.map(choice => {
  const required = { operation_id: id, ...scope, action: { const: action }, ...choice };
  return shape({ ...required, ...optional[action] }, Object.keys(required));
})) };
const status = ['untested', 'on', 'off', 'error'];
const link = shape({ target_node_id: id, target_port_id: { const: 'Input_Connection-0' }, link_id: id });
const node = { node_id: id, canvas_label: str, orphaned: bool, output_port: nullable(enumOf('Output_Connection-0', 'Output_Undefined-0')),
  consumers: array(link) };
const references = array(shape({ ...node, node_kind: { const: 'reference' }, connection_id: nullable(guidSchema) }));
const derived = array(shape({ ...node, node_kind: { const: 'derived' }, has_control_variables_port: bool, update_available: bool }));
const consumers = array(shape({ node_id: id, input_port: { const: 'Input_Connection-0' },
  status: enumOf('free', 'occupied'), source_node_id: nullable(id), link_id: nullable(id) }));
const outputScope = { ...scope, action: enumOf(...Object.keys(actions)), package_saved: { const: false } };
const output = shape({
  ...outputScope, ...byNode, ...target, source_node_id: nullable(id), link_id: nullable(id),
  connection_id: nullable(guidSchema), node_kind: enumOf('reference', 'derived'),
  output_port: node.output_port, has_control_variables_port: bool,
  connections: array(shape({ ...byGuid, label: nullable(str), label_redacted: bool, status: enumOf(...status), active: bool, deletable: bool })),
  references, derived_nodes: derived, consumers, orphaned_references: references, orphaned_derived_nodes: derived,
  deleted_connection_ids: connectionIds, removed_orphans: array(id), affected_consumers: consumers,
  settings: shape(Object.fromEntries(settingsKeys.slice(0, -2).map(name => [name, cardOutput.settings.properties[name]])), []),
  example_url: str, auth: cardOutput.auth,
  variable_bindings: shape(Object.fromEntries(names.map(name => [name, shape({
    mode: enumOf('direct', 'variable'), variable: nullable(str), switch_available: bool,
  })]))),
  available_variables: shape(Object.fromEntries(names.map(name => [name, array(str)]))),
}, Object.keys(outputScope));

const refusal = code => Object.assign(Error(code), { code });
function normalizeGuid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

const resolved = new WeakMap();
const secretFields = ['password', 'token', 'key_password'];
export const connectionRestScenarioOp = {
  tool: {
    name: 'dock_connection_rest_scenario',
    description: 'Inspect REST cards and REST nodes on a prepared root scenario, place and retarget nodes, edit inherited REST settings and variable bindings, manage REST request connections and explicitly force-delete REST cards. See references/studio/connections-rest-scenario.md.',
    inputSchema: input,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, capability: key, revision: '1', timeout_ms: 60_000, output_schema: output },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(input, request); } catch { throw Error('Invalid REST scenario arguments'); }
    const { action, connection_id, connection_ids, label, settings: draft, auth, variable_bindings } = request;
    const { accept_empty: nestedAccept, ...settings } = draft ?? {};
    if (nestedAccept !== undefined && request.accept_empty !== undefined && nestedAccept !== request.accept_empty)
      throw Error('Conflicting accept_empty values');
    const accept_empty = request.accept_empty ?? nestedAccept;
    const ids = (connection_ids ?? (connection_id ? [connection_id] : [])).map(normalizeGuid);
    if (ids.includes(null) || new Set(ids).size !== ids.length || (label !== undefined && !label.trim()))
      throw Error('Use unique REST connection GUIDs or a nonempty exact label');
    const url = settings.base_url ? URL.parse(settings.base_url) : null;
    const { secretField } = createTextRedactor();
    const { sensitiveName, sensitiveFragment } = restUrlCredentials(secretField);
    if (url && ([...url.searchParams.keys()].some(sensitiveName) || sensitiveFragment(url.hash)))
      throw Error('Use an indirect reference for REST authentication');
    const writable = action !== 'inspect_scenario';
    const normalized = { ...request, ...(draft && { settings }), ...(accept_empty !== undefined && { accept_empty }) };
    const prepared = prepareStudioScenario(normalized, context, { writable });
    if (draft || auth || accept_empty !== undefined) {
      card.prepare({ ...scopeFrom(request), operation_id: request.operation_id, action: 'update',
        label: 'REST scenario validation', ...(draft && { settings }), ...(auth && { auth }),
        ...(accept_empty !== undefined && { accept_empty }) }, context);
    }
    for (const [name, binding] of Object.entries(variable_bindings ?? {})) {
      if (binding.mode === 'variable' && (Object.hasOwn(settings ?? {}, name) || Object.hasOwn(auth ?? {}, name)
        || Object.hasOwn(auth ?? {}, name + '_ref') || Object.hasOwn(auth ?? {}, 'clear_' + name)))
        throw Error('Variable bindings and direct values cannot target the same field');
    }
    const { label: _label, settings: _settings, auth: _auth, variable_bindings: _bindings, ...record } = prepared.parameters;
    return { ...prepared, parameters: record };
  },
  beforeExecute(operation, _workspace, redactor) {
    const values = {};
    for (const name of secretFields) {
      const ref = operation.browserTask.parameters.auth?.[name + '_ref'];
      if (!ref) continue;
      values[name] = readSecret(ref);
      redactor?.prime?.({ secret: values[name] });
    }
    resolved.set(operation.browserTask.parameters, values);
  },
  browserCode(task) {
    const values = resolved.get(task.parameters) ?? {};
    resolved.delete(task.parameters);
    const { auth, ...parameters } = task.parameters;
    if (auth) {
      if (secretFields.some(name => auth[name + '_ref'] && !Object.hasOwn(values, name)))
        throw refusal('REST_SECRET_REF_UNAVAILABLE');
      parameters.auth = Object.fromEntries(Object.entries(auth).filter(([name]) => !name.endsWith('_ref')));
    }
    return makeStudioBrowserCode(runRestScenario, { ...task, parameters }, openRestScenario, wizardAction, wizardSurface, makeStudioReceipt,
      normalizeGuid, createTextRedactor, restUrlCredentials, { key, fields, authFields, status }, values);
  },
  cleanup(operation) { resolved.delete(operation.browserTask.parameters); },
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const result = outcome.output;
    const reject = () => { throw Error('REST scenario receipt differs from admitted action'); };
    const { action, connection_id, connection_ids, node_id, target_node_id, source_node_id } = parameters;
    if (['document_id', 'workflow_id', 'action'].some(name => result[name] !== parameters[name]) ||
      result.package_saved !== false || (node_id && result.node_id !== node_id) ||
      (target_node_id && result.target_node_id !== target_node_id)) reject();

    const requested = normalizeGuid(connection_id);
    if (action === 'add_derived' && (result.node_kind !== 'derived' || !result.node_id ||
      !normalizeGuid(result.connection_id) || (requested && normalizeGuid(result.connection_id) !== requested))) reject();
    if (action === 'retarget_reference' && (result.node_kind !== 'reference' ||
      (parameters.clear_source ? result.connection_id !== null : !requested || normalizeGuid(result.connection_id) !== requested))) reject();
    if (action === 'link_consumer' || action === 'replace_consumer_link') {
      if (!result.source_node_id || !result.link_id ||
        (source_node_id && result.source_node_id !== source_node_id) ||
        (requested && normalizeGuid(result.connection_id) !== requested)) reject();
    }
    if (action === 'unlink_consumer' && (result.source_node_id !== null || result.link_id !== null)) reject();
    if (action === 'force_delete') {
      const expected = (connection_ids ?? [connection_id]).map(normalizeGuid);
      const actual = result.deleted_connection_ids?.map(normalizeGuid);
      if (!actual || actual.length !== expected.length || actual.includes(null) ||
        !expected.every(guid => actual.includes(guid))) reject();
    }
  },
  redactForLog(outcome) {
    const privateKeys = new Set(['label', 'canvas_label', 'module_label', 'title', 'comment', 'path',
      'base_url', 'example_url', 'username', 'cert_path', 'key_path', 'variable', 'available_variables',
      'account', 'origin', 'pathname', 'authorization', 'packagePath']);
    const strip = value => Array.isArray(value) ? value.map(strip) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([name]) =>
        !privateKeys.has(name) && (!/secret|password|token/i.test(name) || name === 'secret_applied'))
        .map(([name, nested]) => [name, strip(nested)])) : value;
    return strip(outcome);
  },
  uncertainCode: 'REST_SCENARIO_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and the prepared scenario before retrying or saving.',
};

function scopeFrom({ document_id, workflow_id }) {
  return { document_id, workflow_id };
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

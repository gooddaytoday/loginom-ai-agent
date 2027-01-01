import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { runKafkaWizard } from './connection-kafka-browser.mjs';
import { bindKafkaSurface } from './connection-kafka-surface.mjs';
import { bindKafkaForm, editKafkaProperties, kafkaSubmissionError } from './connection-kafka-form.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';

const key = 'connection.kafka';
const actions = ['create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect'];
const protocols = ['PLAINTEXT', 'SASL_PLAINTEXT', 'SSL', 'SASL_SSL'];
const mechanisms = ['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512'];
const statuses = ['untested', 'on', 'off', 'error'];
const choices = values => ({ enum: values });
const text = maxLength => ({ type: 'string', maxLength });
const bool = { type: 'boolean' };
const index = { type: 'integer', minimum: 0, maximum: 199 };
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: choices(actions) };
const secretRef = studioObjectSchema({ env: { ...text(128), pattern: '^LOGINOM_KAFKA_SECRET_[A-Z0-9_]+$' } });
const property = (action, fields) => studioObjectSchema({ action: { const: action }, ...fields });
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: STUDIO_GUID_SCHEMA,
  scope: choices(['wizard', 'list']), create_via: choices(['double_click', 'drag']),
  allow_deactivate: { const: true }, close_decision: { const: 'keep_then_discard' },
  settings: studioObjectSchema({
    brokers: text(2048), label_mode: choices(['auto', 'manual']), title: text(215), comment: text(4096),
    reset_title: { const: true }, protocol: choices(protocols), mechanism: choices(mechanisms),
    username: text(512), password_ref: secretRef, clear_password: { const: true },
    cert_path: text(2048), key_path: text(2048), ca_path: text(2048),
    key_password_ref: secretRef, clear_key_password: { const: true },
    select_files: bool, cancel_file_selection: { const: true },
  }, []),
  properties: { type: 'array', maxItems: 40, items: { oneOf: [
    property('add', { name: text(128), value: text(640) }),
    studioObjectSchema({ action: { const: 'edit' }, index, name: text(128), value: text(640), discard: { const: true } },
      ['action', 'index', 'name', 'value']),
    property('move', { index, direction: choices(['up', 'down']) }),
    studioObjectSchema({ action: { const: 'delete' }, index, via: choices(['cell', 'toolbar', 'menu']) },
      ['action', 'index']),
    studioObjectSchema({ action: { const: 'delete_selected' },
      indices: { type: 'array', minItems: 2, maxItems: 40, uniqueItems: true, items: index },
      selection: choices(['control', 'shift']), via: choices(['toolbar', 'menu']),
    }, ['action', 'indices', 'selection', 'via']),
    property('clear', { confirm: { const: true } }),
  ] } },
}, ['operation_id', ...Object.keys(scope)]);

const summary = studioObjectSchema({
  protocol: choices(protocols), mechanism: choices(mechanisms), label_mode: choices(['auto', 'manual']),
  brokers_set: bool, username_set: bool, cert_configured: bool, key_configured: bool, comment_set: bool,
  property_count: { type: 'integer', minimum: 0 }, blocked_properties: bool,
});
const output = studioObjectSchema({
  ...scope, connection_id: STUDIO_GUID_SCHEMA, status: choices(statuses),
  connected: bool, deactivated_for_edit: { const: true }, settings_applied: bool, package_saved: { const: false },
  settings: summary, tested_settings: summary, test_passed: bool, kept_open: bool,
  diagnostic: choices(['KAFKA_TRANSPORT_ERROR', 'KAFKA_STUDIO_REJECTED']),
}, [...Object.keys(scope), 'connection_id', 'status', 'connected', 'settings_applied', 'package_saved']);

const secretFields = ['password', 'key_password'];
const resolvedSecrets = new WeakMap();
const refusal = code => Object.assign(Error(code), { code });

function writesSaslFields({ mechanism, username, password_ref }) {
  return mechanism !== undefined || username !== undefined || password_ref !== undefined;
}

function guid(value) {
  const pattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return pattern.test(id) ? id.toLowerCase() : null;
}

// A property can change Kafka's effective security configuration even when its editor is disabled.
function allowedProperty(name, value, isSafePath = safePath) {
  if (name === 'client.id') return typeof value === 'string' && !/[\p{Cc}]/u.test(value);
  if (name === 'socket.timeout.ms' || name === 'request.timeout.ms') return typeof value === 'string' && /^\d{1,9}$/.test(value);
  if (name === 'ssl.ca.location') return isSafePath(value);
  return false;
}

function safePath(value) {
  return typeof value === 'string' && !/[\\:*?\p{Cc}]/u.test(value) && !value.startsWith('//') &&
    value.split('/').slice(value.startsWith('/') ? 1 : 0).every(part => part !== '..' && part !== '.');
}

function validate(request) {
  try {
    validateActionParameters(inputSchema, request);
  } catch {
    throw refusal('KAFKA_INVALID_ARGUMENTS');
  }
  const { action, connection_id, settings: patch = {}, properties = [], scope, close_decision } = request;
  const editing = ['create', 'update', 'cancel', 'test', 'connect'].includes(action) && scope !== 'list';
  if ((action === 'create' ? connection_id !== undefined : !guid(connection_id)) ||
      (!editing && (request.settings || request.properties)) ||
      (scope && !['test', 'connect'].includes(action)) ||
      (close_decision && action !== 'cancel') ||
      (request.create_via && action !== 'create') ||
      (request.allow_deactivate && (scope === 'list' || !['read', 'update', 'cancel', 'test', 'connect'].includes(action))) ||
      (patch.title !== undefined && (patch.label_mode === 'auto' || patch.reset_title)) ||
      (patch.reset_title && patch.label_mode === 'auto') ||
      (patch.cancel_file_selection && (action !== 'cancel' || patch.select_files !== true ||
        !(patch.cert_path || patch.key_path))) ||
      (action !== 'cancel' && properties.some(edit => edit.discard)) ||
      (patch.brokers !== undefined && !/^[\p{L}\p{N}\[\]:.,_% -]*$/u.test(patch.brokers)) ||
      (patch.cert_path !== undefined && !safePath(patch.cert_path)) ||
      (patch.key_path !== undefined && !safePath(patch.key_path)) ||
      (patch.ca_path !== undefined && !allowedProperty('ssl.ca.location', patch.ca_path)) ||
      secretFields.some(field => patch[field + '_ref'] && patch['clear_' + field])) {
    throw refusal('KAFKA_INVALID_ARGUMENTS');
  }
  const protocol = patch.protocol ?? (action === 'create' ? 'PLAINTEXT' : undefined);
  if (protocol && !protocol.startsWith('SASL') && writesSaslFields(patch)) {
    throw refusal('KAFKA_SASL_PROTOCOL_REQUIRED');
  }
  if (action === 'create' && patch.protocol?.startsWith('SASL') &&
      (!patch.username?.trim() || !patch.password_ref)) throw refusal('KAFKA_SASL_INCOMPLETE');
  for (const edit of properties) {
    if (edit.selection === 'shift' && !edit.indices.every((value, i) => value === edit.indices[0] + i)) {
      throw refusal('KAFKA_PROPERTY_INDEX');
    }
    if (edit.name !== undefined && (edit.name === 'ssl.ca.location' || !allowedProperty(edit.name, edit.value))) {
      throw refusal('KAFKA_PROPERTY_BLOCKED');
    }
  }
}

export const connectionKafkaOp = {
  tool: {
    name: 'dock_connection_kafka',
    description: 'Create, inspect, edit, discard, test, connect or disconnect a Kafka card in a prepared Studio 7.4.2 module. Supply connection_id for existing cards. Passwords require indirect environment references. Test and connect are explicit. Package changes stay in memory.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 90_000, output_schema: output },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validate(request);
    const prepared = prepareStudioScenario(request, context);
    const { document_id, workflow_id, action } = prepared.parameters;
    return { ...prepared, parameters: { document_id, workflow_id, action } };
  },
  beforeExecute(operation, _workspace, redactor) {
    const parameters = operation.browserTask.parameters;
    const patch = parameters.settings;
    const secrets = {};
    for (const field of secretFields) {
      const ref = patch?.[field + '_ref'];
      if (!ref) continue;
      const value = process.env[ref.env];
      if (!value || !value.trim() || Buffer.byteLength(value) > 4096 ||
          /\p{Cc}/u.test(value) || /^\*+$/.test(value)) throw refusal('KAFKA_SECRET_REF_UNAVAILABLE');
      redactor?.prime?.({ secret: value });
      secrets[field] = value;
    }
    if (Object.keys(secrets).length) resolvedSecrets.set(parameters, secrets);
  },
  cleanup(operation) {
    resolvedSecrets.delete(operation.browserTask.parameters);
  },
  browserCode(task) {
    const secrets = resolvedSecrets.get(task.parameters) ?? {};
    resolvedSecrets.delete(task.parameters);
    const settings = { ...task.parameters.settings };
    for (const name of secretFields) {
      if (settings[name + '_ref'] && !Object.hasOwn(secrets, name)) throw refusal('KAFKA_SECRET_REF_UNAVAILABLE');
      delete settings[name + '_ref'];
    }
    return makeStudioBrowserCode(runKafkaWizard, { ...task, parameters: { ...task.parameters,
      ...(task.parameters.settings ? { settings } : {}) } }, bindKafkaSurface, makeStudioReceipt, kafkaBrowserSpec,
      guid, bindKafkaForm, allowedProperty, safePath, kafkaSubmissionError, bindConnectionUi, secrets, editKafkaProperties,
      writesSaslFields(task.parameters.settings ?? {}));
  },
  validateReceipt({ browserTask: { parameters: admitted } }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const p = admitted;
    const o = outcome.output;
    const rejectedConnect = o.status === 'error' || (p.scope !== 'list' && o.status === 'untested');
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
        (p.connection_id && o.connection_id !== guid(p.connection_id)) ||
        o.connected !== (o.status === 'on') ||
        (p.action === 'disconnect' && o.connected !== false) ||
        (p.action === 'test') !== (typeof o.test_passed === 'boolean') ||
        (p.action === 'test' && o.test_passed === Boolean(o.diagnostic)) ||
        (o.deactivated_for_edit && !p.allow_deactivate) ||
        (p.action === 'connect' && (o.diagnostic ? !rejectedConnect : o.status !== 'on')) ||
        (['create', 'update'].includes(p.action) && !o.settings_applied) ||
        ((p.scope === 'list' || ['read', 'test', 'cancel', 'disconnect'].includes(p.action)) && o.settings_applied) ||
        (['create', 'read', 'update', 'cancel'].includes(p.action) && !o.settings) ||
        (p.action === 'test' && p.scope !== 'list' && (!o.settings || !o.tested_settings))) {
      throw Error('Kafka receipt differs from admitted action');
    }
  },
  uncertainCode: 'KAFKA_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before retrying.',
};

const kafkaBrowserSpec = { protocols, mechanisms, statuses, secretFields };

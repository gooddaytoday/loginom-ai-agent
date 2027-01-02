import { validateActionParameters } from '../action-catalog.mjs';
import { canvasSurface, canvasNodeBody } from './canvas-nodes-browser.mjs';
import { normalizeOracleGuid, oracleSnapshotSchema, oracleSpec, sensitive } from './connection-oracle.mjs';
import { bindOracleEditors } from './connection-oracle-surface.mjs';
import {
  oraclePromptAuthSchema, prepareOraclePromptAuth, primeOraclePromptAuth, takeOraclePromptAuth, discardOraclePromptAuth,
} from './connection-oracle-auth.mjs';
import { bindOracleTest } from './connection-oracle-test-browser.mjs';
import { oracleVariableSurface } from './connection-oracle-variable-browser.mjs';
import { oracleConsumerSurface } from './connection-oracle-consumer-browser.mjs';
import { runOracleScenario, bindOracleScenario } from './connection-oracle-scenario-browser.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, STUDIO_NAME_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';

const key = 'connection.oracle.scenario';
const bool = { type: 'boolean' };
const choice = (...values) => ({ enum: values });
const scope = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, node_id: STUDIO_GUID_SCHEMA,
  action: choice('read_inherited', 'update_inherited', 'inspect_consumer', 'update_consumer',
    'link_consumer', 'bind_direct', 'inspect_variables', 'reset_inherited'),
};
const address = { type: 'string', maxLength: 5000 };
const kinds = choice('import', 'export', 'sql');
const consumerVariables = {
  import: { timeout: 'pedTimeout', ignore_errors: 'pedSilentActivation', table: 'pedTableName', field_description: 'pedFieldDescAsDisplayName' },
  export: { export_mode: 'pedExportType', batch_size: 'pedMaxParamSets' },
  sql: { timeout: 'pedTimeout', ignore_errors: 'pedSilentActivation', run_each_row: 'pedRun4EachRow',
    split_query: 'pedSplitQuery', transaction_block_size: 'pedTransactionBlockSize' },
};
const variableFields = choice(...Object.keys(oracleSpec.controls).filter(name => oracleSpec.controls[name].startsWith('ped')), 'password');
const input = studioObjectSchema({ operation_id: STUDIO_ID_SCHEMA, ...scope, expect_address: address, address,
  consumer_kind: kinds, source_node_id: STUDIO_GUID_SCHEMA, replace_existing: { const: true },
  import_view: choice('sql', 'filter', 'activate_cancel', 'activate_live'), prompt_auth: oraclePromptAuthSchema,
  variable_field: variableFields, variable_name: STUDIO_NAME_SCHEMA, expect_direct: bool, ignore_errors: bool,
  timeout_entry: { type: 'string', pattern: '^-?[0-9]{1,8}([,.][0-9]{1,6})?$' },
  batch_size: { type: 'integer', minimum: 1, maximum: 1000000 },
  consumer_variable: choice(...new Set(Object.values(consumerVariables).flatMap(Object.keys))) },
  ['operation_id', ...Object.keys(scope)]);

const nullableInt = { oneOf: [{ type: 'integer' }, { const: null }] };
const bounds = studioObjectSchema({ min: { type: 'integer' }, max: { type: 'integer' } }, ['min', 'max']);
const consumer = studioObjectSchema({
  connected: bool, connection_read_only: { const: true }, mode: choice('sql', 'table', 'filter'),
  missing_connection: { const: true }, live_verified: { const: true },
  timeout: nullableInt, tree_count: { type: 'integer', minimum: 0 }, can_activate: bool, can_preview: bool, prompt_cancelled: { const: true },
  commit_every: nullableInt, batch_size: nullableInt, can_create_table: bool, mode_count: { type: 'integer' },
  export_mode: { type: 'integer', minimum: -1, maximum: 5 }, transaction_block_size: nullableInt,
  run_each_row: bool, split_query: bool, silent_activation: bool, ignore_errors_editable: bool,
  timeout_bounds: bounds, batch_size_bounds: bounds,
  variable: studioObjectSchema({ bound: bool, available: bool, choice_count: { type: 'integer', minimum: 0 } }, ['bound', 'available']),
  export_modes_disabled: { const: true },
}, ['connected', 'connection_read_only']);

export const connectionOracleScenarioOp = {
  tool: {
    name: 'dock_connection_oracle_scenario',
    description: 'Read or override the address of an inherited Oracle node, connect its output to a database consumer, or inspect a consumer. Select the target node on the canvas first. Address and login stay private. See references/studio/connections-oracle.md.',
    inputSchema: input,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...scope, package_saved: { const: false }, settings: oracleSnapshotSchema, address_matched: bool, consumer,
      source_node_id: STUDIO_GUID_SCHEMA, link_id: STUDIO_GUID_SCHEMA,
      direct: studioObjectSchema({ bound: bool, effective: bool, matched: bool }, ['bound', 'effective']),
      variable: studioObjectSchema({
        field: variableFields, available: bool, bound: bool, choice_count: { type: 'integer', minimum: 0 },
      }, ['field', 'available', 'bound']),
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(input, request); }
    catch { throw Error('Invalid Oracle scenario request'); }
    if (sensitive(request.prompt_auth?.login)) throw Error('Use an Oracle login without embedded credentials');
    const edit = request.action === 'update_inherited';
    const updateConsumer = request.action === 'update_consumer';
    const consumerAction = updateConsumer || request.action === 'inspect_consumer';
    const link = request.action === 'link_consumer';
    const bind = request.action === 'bind_direct';
    const variable = request.action === 'inspect_variables';
    const reset = request.action === 'reset_inherited';
    const { source_node_id, consumer_kind, import_view, consumer_variable } = request;
    const liveImport = import_view === 'activate_live';
    const draftModeBinding = consumer_kind === 'export' && consumer_variable === 'export_mode';
    if (reset && request.expect_address === undefined || bind !== Object.hasOwn(request, 'expect_direct')
      || (!bind && !draftModeBinding && request.variable_name !== undefined)
      || variable !== Object.hasOwn(request, 'variable_field')
      || !normalizeOracleGuid(request.node_id) || consumerAction !== (consumer_kind !== undefined)
      || updateConsumer !== Object.hasOwn(request, 'ignore_errors')
      || updateConsumer && (consumer_kind !== 'sql' || !source_node_id)
      || (request.timeout_entry !== undefined && (request.action !== 'inspect_consumer'
        || consumer_kind !== 'import' || import_view !== undefined))
      || (request.batch_size !== undefined && (request.action !== 'inspect_consumer' || consumer_kind !== 'export'))
      || (consumer_variable !== undefined && (request.action !== 'inspect_consumer' || import_view !== undefined
        || !Object.hasOwn(consumerVariables[consumer_kind] ?? {}, consumer_variable)))
      || (consumer_variable === 'timeout' && request.timeout_entry !== undefined)
      || (consumer_variable === 'batch_size' && request.batch_size !== undefined)
      || (source_node_id !== undefined && (!consumerAction && !link || !normalizeOracleGuid(source_node_id)
        || normalizeOracleGuid(source_node_id) === normalizeOracleGuid(request.node_id)))
      || (link && !source_node_id) || (request.replace_existing && !link)
      || (import_view !== undefined && consumer_kind !== 'import') || (import_view === 'activate_cancel' && !source_node_id)
      || liveImport !== (request.prompt_auth !== undefined)
      || liveImport && (request.action !== 'inspect_consumer' || !source_node_id)
      || ((consumerAction || link || bind || variable) && request.expect_address !== undefined)
      || edit !== Object.hasOwn(request, 'address')
      || edit && (!request.address.trim() || request.expect_address !== undefined)
      || [request.address, request.expect_address].some(value => value !== undefined &&
        /[\p{Cc}@]|\b(?:password|passwd|pwd|token|secret|authorization)\s*[:=]/iu.test(value))) {
      throw Error('Use an Oracle node GUID and an address without embedded credentials');
    }
    const prepared = prepareOraclePromptAuth(prepareStudioScenario(request, context, { extraTask: { writable: true } }));
    const { address: _address, expect_address: _expected, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  beforeExecute: primeOraclePromptAuth,
  cleanup: discardOraclePromptAuth,
  browserCode(browserTask) {
    const { task, password } = takeOraclePromptAuth(browserTask);
    return makeStudioBrowserCode(runOracleScenario, task, bindOracleScenario, makeStudioReceipt, canvasSurface, canvasNodeBody,
      bindOracleEditors, oracleConsumerSurface, oracleVariableSurface, bindOracleTest,
      normalizeOracleGuid, { ...oracleSpec, consumerVariables }, password ?? null);
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const updateConsumer = p.action === 'update_consumer';
    const consumerAction = updateConsumer || p.action === 'inspect_consumer';
    const link = p.action === 'link_consumer';
    const bind = p.action === 'bind_direct';
    const variable = p.action === 'inspect_variables';
    const reset = p.action === 'reset_inherited';
    if (!outcome.cleanup_complete || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id
      || o.node_id !== normalizeOracleGuid(p.node_id) || o.action !== p.action || o.package_saved !== false
      || Boolean(o.settings) !== (!consumerAction && !link && !bind && !variable) || Boolean(o.consumer) !== consumerAction
      || Boolean(o.direct) !== bind || Boolean(o.variable) !== variable
      || bind && (o.direct.bound !== Boolean(p.variable_name) || o.direct.effective !== p.expect_direct
        || p.variable_name && o.direct.matched !== true)
      || variable && o.variable.field !== p.variable_field
      || Boolean(o.link_id) !== link || Boolean(o.source_node_id) !== link
      || link && o.source_node_id !== normalizeOracleGuid(p.source_node_id)
      || consumerAction && (o.consumer.connected !== Boolean(p.source_node_id)
        || Boolean(o.consumer.prompt_cancelled) !== (p.import_view === 'activate_cancel')
        || Boolean(o.consumer.live_verified) !== (p.import_view === 'activate_live')
        || p.import_view === 'activate_live' && !(o.consumer.tree_count > 0))
      || updateConsumer && o.consumer.silent_activation !== p.ignore_errors
      || Boolean(o.consumer?.timeout_bounds) !== (p.timeout_entry !== undefined)
      || Boolean(o.consumer?.batch_size_bounds) !== (p.batch_size !== undefined)
      || p.batch_size !== undefined && o.consumer.batch_size !== p.batch_size
      || Boolean(o.consumer?.variable) !== (p.consumer_variable !== undefined)
      || Boolean(o.consumer?.export_modes_disabled) !== (p.consumer_kind === 'export' && p.variable_name !== undefined)
      || (o.address_matched !== undefined) !== (p.action === 'update_inherited'
        || Object.hasOwn(browserTask.parameters, 'expect_address'))
      || (p.action === 'update_inherited' || reset) && (!outcome.effect_possible || !o.address_matched)) {
      throw Error('Oracle scenario receipt does not match the admitted request');
    }
  },
  uncertainCode: 'ORACLE_SCENARIO_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Oracle operation and prepared scenario before retrying.',
};

import { validateActionParameters } from '../action-catalog.mjs';
import { canvasSurface, canvasNodeBody } from './canvas-nodes-browser.mjs';
import { normalizeOracleGuid, oracleSnapshotSchema, oracleSpec } from './connection-oracle.mjs';
import { bindOracleEditors } from './connection-oracle-surface.mjs';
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
  action: choice('read_inherited', 'update_inherited', 'inspect_consumer', 'link_consumer', 'bind_direct', 'inspect_variables', 'reset_inherited'),
};
const address = { type: 'string', maxLength: 5000 };
const kinds = choice('import', 'export', 'sql');
const variableFields = choice(...Object.keys(oracleSpec.controls).filter(name => oracleSpec.controls[name].startsWith('ped')), 'password');
const input = studioObjectSchema({ operation_id: STUDIO_ID_SCHEMA, ...scope, expect_address: address, address,
  consumer_kind: kinds, source_node_id: STUDIO_GUID_SCHEMA, replace_existing: { const: true }, import_view: choice('sql', 'filter', 'activate_cancel'),
  variable_field: variableFields, variable_name: STUDIO_NAME_SCHEMA, expect_direct: bool },
  ['operation_id', ...Object.keys(scope)]);

const nullableInt = { oneOf: [{ type: 'integer' }, { const: null }] };
const consumer = studioObjectSchema({
  connected: bool, connection_read_only: { const: true }, mode: choice('sql', 'table', 'filter'),
  timeout: nullableInt, tree_count: { type: 'integer', minimum: 0 }, can_activate: bool, can_preview: bool, prompt_cancelled: { const: true },
  commit_every: nullableInt, batch_size: nullableInt, can_create_table: bool, mode_count: { type: 'integer' },
  export_mode: { type: 'integer', minimum: -1, maximum: 5 }, transaction_block_size: nullableInt,
  run_each_row: bool, split_query: bool, silent_activation: bool,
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
    const edit = request.action === 'update_inherited';
    const inspect = request.action === 'inspect_consumer';
    const link = request.action === 'link_consumer';
    const bind = request.action === 'bind_direct';
    const variable = request.action === 'inspect_variables';
    const reset = request.action === 'reset_inherited';
    const { source_node_id, consumer_kind, import_view } = request;
    if (reset && request.expect_address === undefined || bind !== Object.hasOwn(request, 'expect_direct') || (!bind && request.variable_name !== undefined)
      || variable !== Object.hasOwn(request, 'variable_field')
      || !normalizeOracleGuid(request.node_id) || inspect !== (consumer_kind !== undefined)
      || (source_node_id !== undefined && (!inspect && !link || !normalizeOracleGuid(source_node_id)
        || normalizeOracleGuid(source_node_id) === normalizeOracleGuid(request.node_id)))
      || (link && !source_node_id) || (request.replace_existing && !link)
      || (import_view !== undefined && consumer_kind !== 'import') || (import_view === 'activate_cancel' && !source_node_id) || ((inspect || link || bind || variable) && request.expect_address !== undefined)
      || edit !== Object.hasOwn(request, 'address')
      || edit && (!request.address.trim() || request.expect_address !== undefined)
      || [request.address, request.expect_address].some(value => value !== undefined &&
        /[\p{Cc}@]|\b(?:password|passwd|pwd|token|secret|authorization)\s*[:=]/iu.test(value))) {
      throw Error('Use an Oracle node GUID and an address without embedded credentials');
    }
    const prepared = prepareStudioScenario(request, context, { extraTask: { writable: true } });
    const { address: _address, expect_address: _expected, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runOracleScenario, task, bindOracleScenario, makeStudioReceipt, canvasSurface, canvasNodeBody,
      bindOracleEditors, oracleConsumerSurface, oracleVariableSurface, bindOracleTest, normalizeOracleGuid, oracleSpec);
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const inspect = p.action === 'inspect_consumer';
    const link = p.action === 'link_consumer';
    const bind = p.action === 'bind_direct';
    const variable = p.action === 'inspect_variables';
    const reset = p.action === 'reset_inherited';
    if (!outcome.cleanup_complete || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id
      || o.node_id !== normalizeOracleGuid(p.node_id) || o.action !== p.action || o.package_saved !== false
      || Boolean(o.settings) !== (!inspect && !link && !bind && !variable) || Boolean(o.consumer) !== inspect
      || Boolean(o.direct) !== bind || Boolean(o.variable) !== variable
      || bind && (o.direct.bound !== Boolean(p.variable_name) || o.direct.effective !== p.expect_direct
        || p.variable_name && o.direct.matched !== true)
      || variable && o.variable.field !== p.variable_field
      || Boolean(o.link_id) !== link || Boolean(o.source_node_id) !== link
      || link && o.source_node_id !== normalizeOracleGuid(p.source_node_id)
      || inspect && (o.consumer.connected !== Boolean(p.source_node_id)
        || Boolean(o.consumer.prompt_cancelled) !== (p.import_view === 'activate_cancel'))
      || (o.address_matched !== undefined) !== (p.action === 'update_inherited'
        || Object.hasOwn(browserTask.parameters, 'expect_address'))
      || (p.action === 'update_inherited' || reset) && (!outcome.effect_possible || !o.address_matched)) {
      throw Error('Oracle scenario receipt does not match the admitted request');
    }
  },
  uncertainCode: 'ORACLE_SCENARIO_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Oracle operation and prepared scenario before retrying.',
};

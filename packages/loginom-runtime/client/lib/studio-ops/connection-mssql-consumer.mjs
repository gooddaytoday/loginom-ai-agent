import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import { syntheticAddress } from './connection-mssql.mjs';
import { bindMsSqlLinks } from './connection-mssql-consumer-links.mjs';
import { runMsSqlConsumer, bindMsSqlConsumer } from './connection-mssql-consumer-browser.mjs';

const key = 'connection.mssql.consumer';
const id = STUDIO_ID_SCHEMA;
const bool = { type: 'boolean' };
const importMode = { enum: ['table', 'sql'] };
const syntheticName = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$' };
const exportMode = { type: 'integer', minimum: 0, maximum: 5 };
const count = { type: 'integer', minimum: 0 };
const kinds = { enum: ['import', 'export', 'script'] };
const removals = ['preview_unlink', 'unlink'];
const graphActions = ['link', ...removals];
const actions = { enum: ['inspect', 'activate_import', ...graphActions] };
const identity = { document_id: id, workflow_id: id, node_id: id, kind: kinds, action: actions };
const inputSchema = studioObjectSchema({
  operation_id: id, ...identity, source_node_id: id, link_id: id, ignore_errors: bool, import_mode: importMode, run_for_each_row: bool, export_mode: exportMode,
  export_variable: syntheticName, import_table_name: syntheticName, expected_address: { type: 'string', maxLength: 5000 },
}, ['operation_id', ...Object.keys(identity)]);
const filter = studioObjectSchema({ visible_rows: count, connect_enabled: bool });
const connection = studioObjectSchema({
  state: { enum: ['none', 'configured', 'error'] }, address_matches: { enum: [true, false, null] },
  connect_enabled: bool,
});

export const connectionMsSqlConsumerOp = {
  tool: {
    name: 'dock_connection_mssql_consumer',
    description: 'Inspect the connection control or edit the Connection edge of an MS SQL Server consumer in a prepared Studio scenario. '
      + 'Activation requires an exact synthetic address and an existing MS SQL import binding. Never saves.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: { oneOf: [
      studioObjectSchema({ ...identity, action: { const: 'inspect' }, connection, package_saved: { const: false },
        ignore_errors: bool, import_filter: filter, import: studioObjectSchema({ mode: importMode, query_editor_visible: bool }),
        export: studioObjectSchema({ mode: { oneOf: [exportMode, { const: null }] },
          max_param_sets: count, commit_count: count, create_table_enabled: bool, variable_matches: bool,
        }, ['mode', 'max_param_sets', 'commit_count', 'create_table_enabled']),
        script: studioObjectSchema({ run_for_each_row: bool, script_controls_transactions: bool }),
      }, [...Object.keys(identity), 'connection', 'package_saved']),
      studioObjectSchema({ ...identity, action: { const: 'activate_import' }, connection,
        initial_connection: connection, source_node_id: id, package_saved: { const: false }, import_filter: filter,
      }, [...Object.keys(identity), 'connection', 'initial_connection', 'source_node_id', 'package_saved']),
      studioObjectSchema({ ...identity, action: { const: 'link' }, source_node_id: id, link_id: id, package_saved: { const: false } }),
      studioObjectSchema({ ...identity, action: { enum: removals }, source_node_id: id, link_id: id,
        removed: bool, package_saved: { const: false } }),
    ] },
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    validateActionParameters(inputSchema, request);
    const graph = graphActions.includes(request.action);
    const activate = request.action === 'activate_import';
    if ((graph || activate) !== (request.source_node_id !== undefined) || request.source_node_id === request.node_id
      || activate && (request.kind !== 'import' || !request.expected_address?.trim() || !syntheticAddress(request.expected_address))
      || graph && request.expected_address !== undefined
      || (request.export_mode !== undefined || request.export_variable !== undefined)
        && (request.action !== 'inspect' || request.kind !== 'export')
      || request.export_mode !== undefined && request.export_variable !== undefined
      || request.import_table_name !== undefined && (graph || request.kind !== 'import' || request.import_mode === 'sql')
      || request.ignore_errors !== undefined && (request.action !== 'inspect' || request.kind === 'script')
      || request.import_mode !== undefined && (request.action !== 'inspect' || request.kind !== 'import')
      || request.run_for_each_row !== undefined && (request.action !== 'inspect' || request.kind !== 'script')
      || removals.includes(request.action) !== (request.link_id !== undefined)) {
      throw Error('Invalid MS SQL consumer arguments');
    }
    const prepared = prepareStudioScenario(request, context);
    const { expected_address, export_variable, import_table_name, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runMsSqlConsumer, task, bindMsSqlConsumer, bindMsSqlLinks, makeStudioReceipt, key);
  },
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const p = operation.browserTask.parameters;
    if (Object.keys(identity).some(name => p[name] !== outcome.output[name])
      || (p.action === 'inspect'
        ? (p.expected_address === undefined) !== (outcome.output.connection.address_matches === null)
        : p.source_node_id !== outcome.output.source_node_id)
      || (p.action === 'activate_import' && (outcome.output.initial_connection?.address_matches !== true
        || outcome.output.connection?.state !== 'error'))
      || (p.import_table_name !== undefined) !== Boolean(outcome.output.import_filter)
      || (p.ignore_errors !== undefined && outcome.output.ignore_errors !== p.ignore_errors)
      || (p.import_mode !== undefined && outcome.output.import?.mode !== p.import_mode)
      || (p.export_variable !== undefined && (outcome.output.export?.mode !== null
        || outcome.output.export.variable_matches !== true))
      || (p.export_mode !== undefined && outcome.output.export?.mode !== p.export_mode)
      || (p.run_for_each_row !== undefined && outcome.output.script?.run_for_each_row !== p.run_for_each_row)
      || (removals.includes(p.action) && (outcome.output.link_id !== p.link_id
        || outcome.output.removed !== (p.action === 'unlink')))) {
      throw Error('MS SQL consumer receipt differs from the admitted action');
    }
  },
  uncertainCode: 'MSSQL_CONSUMER_UNCONFIRMED',
  inspectInstruction: 'Inspect the original wizard and prepared scenario before repeating the MS SQL consumer action.',
};

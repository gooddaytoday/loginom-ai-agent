import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario,
  STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {previewSurface, runWizardPreview} from './visualizer-table-wizard-preview-browser.mjs';

const key = 'visualizer.table.wizard_preview';
const budget = USER_PREVIEW_WIRE_BUDGET - 1000;
const uncertain = 'WIZARD_PREVIEW_UNCONFIRMED';
const shape = studioObjectSchema;
const id = STUDIO_ID_SCHEMA;
const bool = {type: 'boolean'};
const str = {type: 'string'};
const count = {type: 'integer', minimum: 0};
const column = shape({index: str, label: str, visible: bool, pinned: bool});
const commands = ['show', 'unpin', 'pin', 'hide'];
const names = {type: 'array', uniqueItems: true, items: {...str, minLength: 1}};
const capabilities = {
  sort: false, filter: false, format: false, search: false, column_visibility: true, column_pin: true,
};
const identity = {document_id: id, workflow_id: id, node_id: id};
const args = [previewSurface, makeStudioReceipt];

export const visualizerTableWizardPreviewOp = {
  tool: {
    name: 'dock_visualizer_table_wizard_preview',
    description: 'Read displayed values in a Studio 7.4.2 wizard preview or adjust temporary columns. '
      + 'From the graph, supply node_id and, for active nodes, allow_deactivate=true. '
      + 'For columns:{hide,show,pin,unpin}, a zero-based string index takes precedence over an exact label. '
      + "For numeric labels, use the column's own index from the returned columns. "
      + 'reopen_preview reads the reset layout. close_preview defaults true. '
      + 'return_to_scenario defaults true from the graph, false in an open wizard. '
      + 'max_rows defaults to 20 (cap 100), max_columns to 10 (cap 20).',
    inputSchema: shape({
      operation_id: id, ...identity, action: {enum: ['read', 'columns']},
      allow_deactivate: {...bool, default: false}, max_rows: {...count, maximum: 100, default: 20},
      max_columns: {...count, minimum: 1, maximum: 20, default: 10},
      columns: shape(Object.fromEntries(commands.map(command => [command, names])), []),
      reopen_preview: {...bool, default: false}, close_preview: {...bool, default: true},
      return_to_scenario: bool,
    }, ['operation_id', 'document_id', 'workflow_id', 'action']),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: shape({
      ...identity, wizard_opened_by_tool: bool, wizard_open: bool, preview_open: bool,
      returned_to_scenario: bool, package_saved: {const: false},
      row_cap: {const: 100}, row_count: {...count, maximum: 100}, row_cap_reached: bool, rows_truncated: bool,
      columns_total: count, columns_truncated: bool, columns: {type: 'array', items: column},
      rows: {type: 'array', items: {type: 'array', items: {oneOf: [str, {const: null}]}}},
      capabilities: shape(Object.fromEntries(Object.entries(capabilities).map(([name, value]) => [name, {const: value}]))),
    }),
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  mutates_package: false,
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original wizard preview operation before repeating any change.',
  prepare(request, context) {
    const changes = request.columns ?? {};
    if ((request.action === 'columns') !== Boolean(request.columns)
      || commands.some(command => new Set(changes[command]).size !== (changes[command]?.length ?? 0))
      || [['hide', 'show'], ['hide', 'pin'], ['pin', 'unpin']].some(([left, right]) =>
        changes[left]?.some(name => changes[right]?.includes(name)))) {
      throw Error('WIZARD_PREVIEW_INVALID: use distinct columns and compatible commands');
    }
    const normalized = {
      allow_deactivate: false, max_rows: 20, max_columns: 10, reopen_preview: false, close_preview: true, ...request,
    };
    try {
      return prepareStudioScenario(normalized, context, {extraTask: {key, uncertain, budget, capabilities, commands}});
    } catch (error) {
      throw Error('WIZARD_PREVIEW_SCENARIO_REQUIRED: prepare the matching writable Studio 7.4.2 scenario', {cause: error});
    }
  },
  browserCode: task => makeStudioBrowserCode(runWizardPreview, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runWizardPreview, task, ...args),
  validateReceipt({parameters: q}, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const r = receipt.output;
    const returns = q.return_to_scenario ?? r.wizard_opened_by_tool;
    const width = r.columns.filter(c => c.visible).length;
    if (r.document_id !== q.document_id || r.workflow_id !== q.workflow_id || q.node_id && r.node_id !== q.node_id
      || r.returned_to_scenario !== returns || r.wizard_open === returns
      || r.preview_open !== (!returns && !q.close_preview)
      || r.columns.length > Math.min(r.columns_total, q.max_columns) || r.rows.length > Math.min(r.row_count, q.max_rows)
      || r.columns_truncated !== (r.columns.length < r.columns_total)
      || r.row_cap_reached !== (r.row_count >= r.row_cap)
      || r.rows_truncated !== (r.rows.length < r.row_count || r.row_cap_reached)
      || r.rows.some(row => row.length !== width)
      || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > budget) throw Error(uncertain);
  },
};

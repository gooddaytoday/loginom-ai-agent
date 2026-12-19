import assert from 'node:assert/strict';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {runLive} from './studio-live.mjs';

async function seedQualitySource({page, state, execute}) {
  const targetBuild = '7.4.2';
  const targetOrigin = new URL(page.url()).origin;
  const redactor = createRedactor();
  const runtime = createActionRuntime({
    targetBuild, targetOrigin, redactor, allowCandidate: true,
    pinned: {actions: new Map(), selectors: new Map()}, execute, onRecord: async event => event,
    ...createJavascriptCodeNodeSupport({targetBuild, targetOrigin, redactor}),
  });
  const result = await runtime.runNodeApply({
    operation_id: 'data-quality-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: {kind: 'new', type: 'programming.javascript', position: {x: 240, y: 160}},
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: {ports: [0], sample_rows: 5, require_exact_numbers: false},
    budgets: {configure_ms: 180000, execute_ms: 60000, total_ms: 300000},
    parameters: {
      schema_mode: 'code', input_state: 'unconnected',
      source_text: `import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Category",DataType:DataType.String},{Name:"Amount",DataType:DataType.Float},
  {Name:"Flag",DataType:DataType.Boolean}
]);
for (const [category,amount,flag] of [["A",-2.5,true],["A",0,false],["",4.25,true],[null,8.5,false],["B",null,true]]) {
  OutputTable.Append();
  OutputTable.Set("Category",category);
  OutputTable.Set("Amount",amount);
  OutputTable.Set("Flag",flag);
}`,
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  return result.output.node.node_id;
}

export function dataQualityCases(node_id) {
  const tool = 'dock_visualizer_data_quality';
  const identity = {node_id, output_port: 'Output_Data-0'};
  const step = (id, action, settings = {}, expected = {}) => ({
    id: 'data-quality-' + id, tool, args: {...identity, action, ...settings},
    expected: {package_saved: false, returned_to_scenario: true, ...expected},
  });
  const refuse = (id, action, settings, code) => ({
    ...step(id, action, settings), status: 'NOT_APPLIED', code, expected: {},
  });
  const indicators = {qvitUniqueCount: true, qvitMin: true, qvitMax: true, qvitMean: true, qvitMedian: true};
  return [
    refuse('missing', 'read', {}, 'VISUALIZER_CARD_NOT_FOUND'),
    step('create', 'read', {create_if_missing: true}, {created: true, ready: false}),
    refuse('below-zero', 'configure', {max_nulls_percent: -1}, 'DQ_SETTING_INVALID'),
    refuse('above-hundred', 'configure', {max_nulls_percent: 101}, 'DQ_SETTING_INVALID'),
    step('cancel', 'configure', {max_nulls_percent: 20, discard_dialog: true}, {settings: {max_nulls_percent: 50}}),
    step('empty-fields', 'configure', {selected_fields: []}, {ready: true, dataset: {columns: '0', rpv: '0,00'}}),
    step('configure', 'configure', {
      selected_fields: ['Flag', 'Category', 'Amount'], indicators, outlier_method: 'iqr',
      iqr_outlier: 2, max_nulls_percent: 75, calculate: false, return_to_scenario: false,
    }, {ready: false, returned_to_scenario: false,
      settings: {indicators, outlier_method: 'iqr', iqr_outlier: 2, max_nulls_percent: 75}}),
    step('calculate', 'calculate', {}, {
      ready: true, dataset: {rows: '5', columns: '3'},
      fields: ['Category', 'Amount', 'Flag'].map(name => ({name, selected: true})),
    }),
    step('passive-continuous', 'read', {tab: 'continuous', max_rows: 1}, {results: {tab: 'continuous'}}),
    step('absolute', 'view', {tab: 'summary', units: 'absolute', dataset_panel_collapsed: true}, {
      units: 'absolute', dataset_panel_collapsed: true,
    }),
    step('sort', 'view', {tab: 'continuous', units: 'percent', sort: {column: 'qvitMean', direction: 'desc'}}, {
      active_tab: 'continuous', units: 'percent', view_layout: {sort: {column: 'qvitMean', direction: 'desc'}},
    }),
    step('sort-clear', 'view', {tab: 'continuous', sort: {clear: true}}, {view_layout: {sort: null}}),
    refuse('detail-form-hidden', 'inspect', {detail_mode: 'form'}, 'DQ_TAB_UNAVAILABLE'),
    refuse('detail-statistics-hidden', 'inspect', {detail_mode: 'statistics'}, 'DQ_TAB_UNAVAILABLE'),
    refuse('detail-no-numbering', 'inspect', {
      show_row_number: false, show_record_number: false,
    }, 'DQ_SETTING_INVALID'),
    step('detail', 'inspect', {
      field: 'Category', metric: 'qvitNullCount', detail_open: true, detail_mode: 'table', histogram_open: true,
      histogram_mode: 'all', show_row_number: false, show_record_number: true,
    }, {
      detail: {mode: 'table', row_count: 1, rows: [{Category: null}], show_row_number: false, show_record_number: true},
      histogram: {mode: 'all'},
    }),
    step('histogram', 'inspect', {
      field: 'Category', metric: 'qvitHistogram', detail_open: false, histogram_open: true, histogram_mode: 'frequent',
    }, {detail_open: false, histogram: {mode: 'frequent'}}),
    step('close-panels', 'inspect', {detail_open: false, histogram_open: false}, {
      detail_open: false, histogram_open: false,
    }),
  ];
}

if (import.meta.main) {
  runLive(async context => context.run(dataQualityCases(await seedQualitySource(context)))).then(report => {
    console.log(JSON.stringify(report));
  }).catch(error => {
    console.error('Studio Data Quality smoke failed', error.name);
    process.exitCode = 1;
  });
}

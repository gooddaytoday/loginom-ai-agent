import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { runLive } from './studio-live.mjs';

async function seedCube({ page, state, execute }) {
  const targetBuild = '7.4.2';
  const targetOrigin = new URL(page.url()).origin;
  const redactor = createRedactor();
  const runtime = createActionRuntime({
    targetBuild, targetOrigin, redactor, allowCandidate: true,
    pinned: { actions: new Map(), selectors: new Map() }, execute, onRecord: async event => event,
    ...createJavascriptCodeNodeSupport({ targetBuild, targetOrigin, redactor }),
  });
  const result = await runtime.runNodeApply({
    operation_id: 'cube-filters-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: { kind: 'new', type: 'programming.javascript', position: { x: 240, y: 160 } },
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: { ports: [0], sample_rows: 5, require_exact_numbers: false },
    budgets: { configure_ms: 180000, execute_ms: 60000, total_ms: 300000 },
    parameters: {
      schema_mode: 'code', input_state: 'unconnected',
      source_text: `import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([{Name:"Region",DataType:DataType.String},{Name:"Amount",DataType:DataType.Integer}]);
for (const [region,amount] of [["North",72],["South",8]]) {
  OutputTable.Append();
  OutputTable.Set("Region",region);
  OutputTable.Set("Amount",amount);
}`,
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  return result.output.node.node_id;
}

export function cubeFilterCases(node_id) {
  const identity = { node_id, output_port: 'Output_Data-0' };
  const entry = (id, action, settings = {}, expected = {}) => ({
    id, tool: 'dock_visualizer_cube_filters', args: { ...identity, action, ...settings },
    expected: { ...expected, package_saved: false, returned_to_scenario: true },
  });
  return [
    { id: 'cube-filters-card', tool: 'dock_visualizer_chart_cube',
      args: { ...identity, kind: 'cube', dimension: 'Region', fact: 'Amount' },
      expected: { created: true, returned_to_scenario: true } },
    entry('cube-filters-search', 'read', { dimension: 'Region', search: 'outh', limit: 1 },
      { values: { total: 2, items_truncated: true, match: { label: 'South' } } }),
    entry('cube-filters-mask-preview', 'dimension_mask',
      { dimension: 'Region', pattern: 'south', condition: 'equals', mask_action: 'check', apply: false },
      { mask: { applied: false, checked_count: 1, total: 2 } }),
    entry('cube-filters-mask', 'dimension_mask',
      { dimension: 'Region', pattern: 'South', condition: 'equals', mask_action: 'uncheck' },
      { mask: { applied: true, checked_count: 1, total: 2 } }),
    entry('cube-filters-mask-empty', 'dimension_mask',
      { dimension: 'Region', pattern: 'south', condition: 'starts_with', mask_action: 'check', case_sensitive: true, apply: true },
      {
        mask: { applied: true, checked_count: 0, total: 2 },
        dimensions: [{ name: 'Region', enabled: true, checked_count: 0 }],
        matrix: { rows_total: 0, cols_total: 0, cells: [] },
      }),
    entry('cube-filters-restore', 'dimension_values', { dimension: 'Region', select_all: true },
      { dimensions: [{ name: 'Region', checked_count: 2 }], matrix: { cells: [[{ value_kind: 'number' }]] } }),
    entry('cube-filters-single', 'dimension_values', { dimension: 'Region', mode: 'single', set_values: ['North'], loop: true }),
    entry('cube-filters-step', 'dimension_step', { dimension: 'Region', direction: 'next' }, { steps_moved: 1 }),
    entry('cube-filters-combined', 'dimension_values', { dimension: 'Region', mode: 'combined', set_values: ['South'] }),
    entry('cube-filters-multiple', 'dimension_values', { dimension: 'Region', mode: 'multiple', select_all: true }),
    entry('cube-filters-fact', 'fact_filter', { dimension: 'Region', fact: 'Amount', agg: 0, relation: 'lt', value: 10 },
      { fact_filter: { enabled: true, relation: 3, value: 10 }, hidden_fact_filter: false }),
    entry('cube-filters-share', 'fact_filter',
      { dimension: 'Region', fact: 'Amount', agg: 0, relation: 'share_percent', share_percent: 20, return_to_scenario: true },
      { fact_filter: { enabled: true, relation: 2, part_of_total: Math.fround(0.2) }, hidden_fact_filter: false }),
    entry('cube-filters-share-change', 'fact_filter',
      { dimension: 'Region', fact: 'Amount', agg: 0, relation: 'share_percent', share_percent: 35, return_to_scenario: true },
      { fact_filter: { enabled: true, relation: 2, part_of_total: Math.fround(0.35) }, hidden_fact_filter: false }),
    entry('cube-filters-clear-fact', 'fact_filter', { clear: true },
      { fact_filter: { enabled: false }, hidden_fact_filter: false }),
  ];
}

// Use the isolated 7.4.2 profile and run-cli-attempt.sh.
if (import.meta.main) {
  runLive(async context => context.run(cubeFilterCases(await seedCube(context)))).then(report => {
    console.log(JSON.stringify(report));
  }).catch(error => {
    console.error('Studio Cube filters smoke failed', error.name);
    process.exitCode = 1;
  });
}

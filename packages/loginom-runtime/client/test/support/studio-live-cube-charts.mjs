import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

// Run via run-cli-attempt.sh with the isolated Studio 7.4.2 configuration.
async function seedCubeSource({ page, state, execute }) {
  const targetBuild = '7.4.2';
  const targetOrigin = new URL(page.url()).origin;
  const redactor = createRedactor();
  const runtime = createActionRuntime({
    targetBuild, targetOrigin, redactor, allowCandidate: true,
    pinned: { actions: new Map(), selectors: new Map() }, execute, onRecord: async event => event,
    ...createJavascriptCodeNodeSupport({ targetBuild, targetOrigin, redactor }),
  });
  const result = await runtime.runNodeApply({
    operation_id: 'cube-charts-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: { kind: 'new', type: 'programming.javascript', position: { x: 240, y: 160 } },
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: { ports: [0], sample_rows: 5, require_exact_numbers: false },
    budgets: { configure_ms: 180000, execute_ms: 60000, total_ms: 300000 },
    parameters: {
      schema_mode: 'code', input_state: 'unconnected',
      source_text: `import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Region",DataType:DataType.String},{Name:"Shop",DataType:DataType.String},
  {Name:"Amount",DataType:DataType.Integer}
]);
for (const [region,shop,amount] of [["North","A",12],["North","B",0],["South","A",-12],["South","B",null]]) {
  OutputTable.Append();
  OutputTable.Set("Region",region);
  OutputTable.Set("Shop",shop);
  OutputTable.Set("Amount",amount);
}`,
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  return result.output.node.node_id;
}


async function cubeCharts(context) {
  const node_id = await seedCubeSource(context);
  const identity = { node_id, output_port: 'Output_Data-0' };
  const entry = (id, action, settings = {}, expected = {}) => ({
    id, tool: 'dock_visualizer_cube_charts', args: { ...identity, action, ...settings },
    expected: { ...expected, package_saved: false },
  });
  const selected = { chart_index: 0, return_to_scenario: false };
  const passed = await context.run([
    {
      id: 'cube-charts-layout', tool: 'dock_visualizer_cube_layout',
      args: { ...identity, action: 'configure', rows: ['Region'], columns: ['Shop'] },
      expected: { package_saved: false },
    },
    {
      id: 'cube-charts-seed', tool: 'dock_visualizer_cube_measures',
      args: { ...identity, action: 'configure', facts: [{ field: 'Amount', aggregations: [{ agg: 'sum', displays: ['value'] }] }] },
      expected: { package_saved: false },
    },
    entry('cube-charts-add', 'add', { title: 'Regions' }, { chart_index: 0 }),
    entry('cube-charts-configure', 'configure', {
      ...selected, chart_type: 'columns', series_position: 'columns', show_totals: false,
      tooltip_mode: 'single', limits: { series: 3, points: 10 },
    }),
    entry('cube-charts-hover', 'interact', {
      ...selected, interaction: 'hover_tooltip', series_index: 0, point_index: 0,
    }, { tooltip_visible: true }),
    entry('cube-charts-tooltip-off', 'configure', { ...selected, tooltip_mode: 'none' }),
    entry('cube-charts-hover-off', 'interact', {
      ...selected, interaction: 'hover_tooltip', series_index: 0, point_index: 0,
    }, { tooltip_visible: false }),
    entry('cube-charts-tooltip-group', 'configure', { ...selected, tooltip_mode: 'group' }),
    entry('cube-charts-hover-group', 'interact', {
      ...selected, interaction: 'hover_tooltip', series_index: 0, point_index: 0,
    }, { tooltip_visible: true }),
    entry('cube-charts-set-color', 'legend', {
      ...selected, legend_action: 'set_color', series_index: 0, color: '#ff00aa',
    }, { charts: [{ series: [{ index: 0, color: '#ff00aa' }] }] }),
    entry('cube-charts-reset-color', 'legend', {
      ...selected, legend_action: 'reset_color', series_index: 0,
    }, { charts: [{ series: [{ index: 0, color: '#1f77b4' }] }] }),
    entry('cube-charts-select', 'interact', {
      ...selected, interaction: 'select_point', series_index: 0, point_index: 0,
    }, { plot_point: { series_index: 0, point_index: 0 } }),
    entry('cube-charts-highlight', 'interact', {
      ...selected, interaction: 'highlight_cell', row_index: 0, col_index: 0,
    }, { pivot_cell: { row_index: 0, col_index: 0 } }),
    entry('cube-charts-zoom', 'interact', {
      ...selected, interaction: 'zoom_box', axis_ranges: { x: [0, 1], y: [5, 15] },
    }),
    entry('cube-charts-reset-y', 'interact', { ...selected, interaction: 'reset_y' }, { axis_ranges: { x: [0, 1] } }),
    entry('cube-charts-reset', 'interact', { ...selected, interaction: 'reset_zoom' }),
    entry('cube-charts-clear-facts', 'configure', { ...selected, facts: [] }, { charts: [{ series_total: 0 }] }),
    entry('cube-charts-collapse', 'toggle', { expanded: false, return_to_scenario: false }),
    entry('cube-charts-expand', 'toggle', { expanded: true, return_to_scenario: false }),
    entry('cube-charts-restore-amount', 'configure', { ...selected, facts: ['Amount'], return_to_scenario: true }),
    entry('cube-charts-second', 'add'),
    entry('cube-charts-third', 'add', { title: 'Bottom' }),
    { ...entry('cube-charts-fourth', 'add'), status: 'NOT_APPLIED', code: 'CUBE_CHART_LIMIT_REACHED', expected: {} },
    entry('cube-charts-move-bottom', 'move', { chart_title: 'Bottom', direction: 'down', return_to_scenario: false }),
    entry('cube-charts-rotate-grouped', 'move', { chart_title: 'Regions', direction: 'rotate', return_to_scenario: false }),
    {
      ...entry('cube-charts-rotate-ungrouped', 'move', { chart_title: 'Bottom', direction: 'rotate' }),
      status: 'NOT_APPLIED', code: 'CUBE_CHART_UNAVAILABLE', expected: {},
    },
  ]);
  const { page, state, execute } = context;
  const artifacts = join(process.env.ATTEMPT_DIR, 'artifacts');
  await mkdir(artifacts, { recursive: true, mode: 0o700 });
  const metadata = { artifacts, sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
    workspacePreparation: { operation_id: 'prepare', state } };
  const runtime = createActionRuntime({ studioWorkspace: { metadata, loginomUrl: page.url() },
    pinned: { actions: new Map(), selectors: new Map() }, execute });
  for (const format of ['png', 'jpeg', 'pdf', 'svg']) {
    const id = 'cube-charts-export-' + format;
    const outcome = await runtime.runStudioOp(findStudioOp('dock_visualizer_cube_charts'), {
      ...identity, chart_index: 0, operation_id: id, document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
      action: 'export', format,
    });
    assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.code);
    const exported = outcome.output.export;
    assert.equal(exported.format, format === 'jpeg' ? 'jpg' : format);
    assert.ok(exported.signature_verified && exported.temp_cleaned && !outcome.output.package_saved);
    assert.equal((await readFile(join(artifacts, exported.relative_path))).length, exported.size_bytes);
    passed.push(id);
  }
  passed.push(...await context.run([entry('cube-charts-delete-third', 'delete', { chart_index: 2 })]));
  return passed;
}

if (import.meta.main) {
  runLive(cubeCharts).then(report => {
    console.log(JSON.stringify(report));
  }).catch(error => {
    console.error('Studio Cube charts smoke failed', error.name);
    process.exitCode = 1;
  });
}

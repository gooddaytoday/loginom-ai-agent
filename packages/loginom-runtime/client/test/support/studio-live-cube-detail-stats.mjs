import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { runLive } from './studio-live.mjs';

async function seedCube({ page, state, execute }) {
  const targetBuild = '7.4.2', targetOrigin = new URL(page.url()).origin, redactor = createRedactor();
  const runtime = createActionRuntime({
    targetBuild, targetOrigin, redactor, allowCandidate: true,
    pinned: { actions: new Map(), selectors: new Map() }, execute, onRecord: async event => event,
    ...createJavascriptCodeNodeSupport({ targetBuild, targetOrigin, redactor }),
  });
  const result = await runtime.runNodeApply({
    operation_id: 'cube-detail-stats-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: { kind: 'new', type: 'programming.javascript', position: { x: 240, y: 160 } },
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: { ports: [0], sample_rows: 6, require_exact_numbers: false },
    budgets: { configure_ms: 180000, execute_ms: 60000, total_ms: 300000 },
    parameters: {
      schema_mode: 'code', input_state: 'unconnected',
      source_text: `import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Region",DataType:DataType.String},{Name:"Shop",DataType:DataType.String},
  {Name:"Amount",DataType:DataType.Float},{Name:"Kind",DataType:DataType.String}
]);
for (const [region,shop,amount,kind] of [
  ["North","A",10,"X"],["North","A",20,"Y"],
  ["South","B",30,"X"],["South","B",null,"X"],["South","B",40,"Y"],["South","B",50,null]
]) {
  OutputTable.Append();
  OutputTable.Set("Region",region);
  OutputTable.Set("Shop",shop);
  OutputTable.Set("Amount",amount);
  OutputTable.Set("Kind",kind);
}`,
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  return result.output.node.node_id;
}

export function cubeDetailStatsCases(node_id) {
  const target = { node_id, output_port: 'Output_Data-0' };
  const entry = (id, tool, args, expected = {}) => ({
    id, tool, args: { ...target, ...args }, expected: { ...expected, package_saved: false },
  });
  const layout = 'dock_visualizer_cube_layout';
  const stats = 'dock_visualizer_cube_detail_stats';
  const north = { cell_path: { row_path: ['North'], col_path: ['A'], fact: 'Amount' } };
  const discrete = {
    action: 'histogram', field: 'Kind', sort: 'value_asc',
    display: ['frequency', 'percentage', 'cumulative'],
    cell_path: { row_path: ['South'], col_path: ['B'], fact: 'Amount' },
  };
  return [
    entry('detail-stats-create', 'dock_visualizer_chart_cube', { kind: 'cube', dimension: 'Region', fact: 'Amount' }),
    entry('detail-stats-layout', layout, { action: 'configure', rows: ['Region'], columns: ['Shop'] }),
    entry('detail-stats-hide-totals', layout, { action: 'options', totals: 'none' }),
    entry('detail-stats-read', stats, { action: 'read', ...north }, { row_count: 2, statistics_status: 'computed' }),
    entry('detail-stats-empty', stats, { action: 'read', cell: { row_index: 0, col_index: 1 } },
      { row_count: 0, statistics_status: 'not_computed', export_available: false }),
    entry('detail-stats-configure', stats, { action: 'configure', ...north,
      fields: ['Amount', 'Kind'], statistics: [2, 3, 4, 8], stats_in_rows: true },
    { row_count: 2, fields: ['Amount', 'Kind'], stats_in_rows: true }),
    entry('detail-stats-histogram', stats, { action: 'histogram', ...north, field: 'Amount', min: 10, max: 20,
      bins: 2, sort: 'frequency_desc', display: ['frequency', 'percentage', 'cumulative'] },
    { row_count: 2, stats_in_rows: true, histogram: { field: 'Amount', min: 10, max: 20, bins: 2, sort: 'frequency_desc' } }),
    entry('detail-stats-histogram-exclude-null', stats, { ...discrete, include_null: false }, {
      row_count: 4, histogram: {
        field: 'Kind', include_null: false, intervals_total: 2,
        intervals: [{ mark: 'X', frequency: 2 }, { mark: 'Y', frequency: 1 }],
      },
    }),
    entry('detail-stats-histogram-include-null', stats, { ...discrete, include_null: true }, {
      row_count: 4, histogram: {
        field: 'Kind', include_null: true, intervals_total: 3, display: discrete.display,
        intervals: [{ index: -1, mark: '<Null>', frequency: 1, percentage: 25, cumulative: 1 }],
      },
    }),
  ];
}

if (import.meta.main) {
  runLive(async context => context.run(cubeDetailStatsCases(await seedCube(context)))).then(report => {
    console.log(JSON.stringify(report));
  }).catch(error => {
    console.error('Studio Cube detail stats smoke failed', error.name);
    process.exitCode = 1;
  });
}

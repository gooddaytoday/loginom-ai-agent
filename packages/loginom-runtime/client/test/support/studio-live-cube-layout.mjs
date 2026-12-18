import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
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
    operation_id: 'cube-layout-source', contract_revision: '1.0.0', document_id: state.document_id,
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

export function cubeLayoutCases(node_id) {
  const tool = 'dock_visualizer_cube_layout';
  const identity = { node_id, output_port: 'Output_Data-0' };
  const entry = (id, action, settings = {}, expected = {}) => ({
    id, tool, args: { ...identity, action, ...settings },
    expected: { ...expected, package_saved: false },
  });
  const totals = { totals: 'none' };
  return [
    { ...entry('cube-layout-missing', 'read'), status: 'NOT_APPLIED', code: 'VISUALIZER_CARD_NOT_FOUND', expected: {} },
    entry('cube-layout-create', 'read', { create_if_missing: true }, { created: true, returned_to_scenario: true }),
    {
      id: 'cube-layout-seed-fact', tool: 'dock_visualizer_chart_cube',
      args: { ...identity, kind: 'cube', dimension: 'Region', fact: 'Amount' },
      expected: { package_saved: false },
    },
    entry('cube-layout-place', 'configure', { rows: ['Region', 'Shop'] }),
    entry('cube-layout-collapse', 'hierarchy', { scope: 'rows', state: 'collapse' }),
    entry('cube-layout-expand', 'hierarchy', { scope: 'rows', state: 'expand' }),
    entry('cube-layout-sort', 'sort', { dimension: 'Region', order: 'desc' }),
    entry('cube-layout-totals', 'options', totals, totals),
    entry('cube-layout-read', 'read', { max_rows: 1, max_cols: 1 }, { returned_to_scenario: true }),
  ];
}

if (import.meta.main) {
  runLive(async context => context.run(cubeLayoutCases(await seedCubeSource(context)))).then(report => {
    console.log(JSON.stringify(report));
  }).catch(error => {
    console.error('Studio Cube layout smoke failed', error.name);
    process.exitCode = 1;
  });
}

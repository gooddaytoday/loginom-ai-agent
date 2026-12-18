import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { runLive } from './studio-live.mjs';

// Run via run-cli-attempt.sh with an isolated Studio 7.4.2 configuration.
async function seed({ page, state, execute }) {
  const targetBuild = '7.4.2';
  const targetOrigin = new URL(page.url()).origin;
  const redactor = createRedactor();
  const runtime = createActionRuntime({
    targetBuild, targetOrigin, redactor, allowCandidate: true,
    pinned: { actions: new Map(), selectors: new Map() }, execute, onRecord: async event => event,
    ...createJavascriptCodeNodeSupport({ targetBuild, targetOrigin, redactor }),
  });
  const result = await runtime.runNodeApply({
    operation_id: 'cube-format-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: { kind: 'new', type: 'programming.javascript', position: { x: 240, y: 160 } },
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: { ports: [0], sample_rows: 2, require_exact_numbers: false },
    budgets: { configure_ms: 180000, execute_ms: 60000, total_ms: 300000 },
    parameters: {
      schema_mode: 'code', input_state: 'unconnected',
      source_text: `import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Region",DataType:DataType.String},{Name:"Period",DataType:DataType.Integer},
  {Name:"Amount",DataType:DataType.Integer},{Name:"Day",DataType:DataType.DateTime}
]);
for (const [region,period,amount] of [["North",2025,12],["South",2026,-12]]) {
  OutputTable.Append();
  OutputTable.Set("Region",region);
  OutputTable.Set("Period",period);
  OutputTable.Set("Amount",amount);
  OutputTable.Set("Day",new Date(2026,0,1));
}`,
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  return result.output.node.node_id;
}

async function smoke(context) {
  const identity = { node_id: await seed(context), output_port: 'Output_Data-0' };
  const entry = (id, tool, settings, expected = {}) => ({
    id, tool: 'dock_visualizer_' + tool, args: { ...identity, ...settings },
    expected: { ...expected, package_saved: false },
  });
  const format = (id, action, settings, expected) => entry(id, 'cube_format', { action, ...settings }, expected);
  const { agg, display } = await context.page.evaluate(() => ({
    agg: globalThis.bg.TBGCubeFunctionType.cfSum,
    display: globalThis.bg.TBGCubeSubFunctionType.csfValue,
  }));
  const fact = { target_type: 'fact', fact: 'Amount', agg, display };
  const dimension = { target_type: 'dimension', dimension: 'Period' };
  const day = { target_type: 'dimension', dimension: 'Day' };
  const date_format = 'DD MMMM YYYY';
  const standardDay = {
    dimensions: [{ name: 'Day', date_format, format_enabled: true, use_custom_format: false, custom_format: null }],
    rendered: [{ target_type: 'dimension', name: 'Day', text: '01 января 2026' }],
  };
  const custom_format = '-0.0"p";(0.0)"n"';
  return context.run([
    {
      id: 'cube-format-seed-fact', tool: 'dock_visualizer_chart_cube',
      args: { ...identity, kind: 'cube', dimension: 'Region', fact: 'Amount' }, expected: {},
    },
    entry('cube-format-axes', 'cube_layout', { action: 'configure', rows: ['Region'], columns: ['Period'] }),
    format('cube-format-read', 'read'),
    format('cube-format-mask-and-axis', 'configure', {
      targets: [{ ...fact, custom_format, negative_red: true }, { ...dimension, reset_custom_format: true, decimals: 2 }],
    }, { facts: [{ fact: 'Amount', custom_format, use_custom_format: true, negative_red: true }] }),
    {
      ...format('cube-format-invalid', 'configure', { targets: [{ ...fact, custom_format: '0;0;0;0;0' }] }),
      status: 'NOT_APPLIED', code: 'CUBE_FORMAT_INVALID',
    },
    format('cube-format-reset', 'configure', { targets: [{ ...fact, custom_format: null }] },
      { facts: [{ fact: 'Amount', use_custom_format: false }], returned_to_scenario: true }),
    entry('cube-format-date-axis', 'cube_layout', {
      action: 'configure', rows: ['Region', 'Period'], columns: ['Day'],
    }),
    format('cube-format-date-preset', 'configure', { targets: [{ ...day, date_format }] }, standardDay),
    format('cube-format-date-mask', 'configure', { targets: [{ ...day, custom_format: 'YYYY-MM-DD' }] }, {
      dimensions: [{ name: 'Day', custom_format: 'YYYY-MM-DD', use_custom_format: true, date_format: null }],
      rendered: [{ target_type: 'dimension', name: 'Day', text: '2026-01-01' }],
    }),
    format('cube-format-date-reset', 'configure', {
      targets: [{ ...day, reset_custom_format: true, date_format }],
    }, standardDay),
    {
      ...format('cube-format-date-disable', 'configure', { targets: [{ ...day, format_enabled: false }] }),
      status: 'NOT_APPLIED', code: 'CUBE_FORMAT_UNSUPPORTED',
    },
    format('cube-format-date-after-refusal', 'read', {}, { dimensions: standardDay.dimensions }),
  ]);
}

if (import.meta.main) {
  runLive(smoke).then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error('Studio Cube formatting smoke failed', error.name);
    process.exitCode = 1;
  });
}

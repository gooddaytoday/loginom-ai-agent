import assert from 'node:assert/strict';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createJavascriptCodeNodeSupport } from '../../lib/javascript-code-node.mjs';
import { createRedactor } from '../../lib/redact.mjs';
import { runLive } from './studio-live.mjs';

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
    operation_id: 'cube-measures-source', contract_revision: '1.0.0', document_id: state.document_id,
    workflow_ref: state.workflow_ref,
    target: { kind: 'new', type: 'programming.javascript', position: { x: 240, y: 160 } },
    mode: 'script', inputs: [], mappings: [], finish: 'execute',
    read: { ports: [0], sample_rows: 5, require_exact_numbers: false },
    budgets: { configure_ms: 180000, execute_ms: 60000, total_ms: 300000 },
    parameters: {
      schema_mode: 'code', input_state: 'unconnected',
      source_text: `import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Shop",DataType:DataType.String},
  {Name:"Amount",DataType:DataType.Integer},
  {Name:"Extra",DataType:DataType.Integer},
]);
for (const [shop,amount] of [["North",12],["North",0],["South",32],["South",null]]) {
  OutputTable.Append();
  OutputTable.Set("Shop",shop);
  OutputTable.Set("Amount",amount);
  OutputTable.Set("Extra",1);
}`,
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  return result.output.node.node_id;
}

export function cubeMeasuresCases(node_id) {
  const identity = { node_id, output_port: 'Output_Data-0' };
  const entry = (id, action, settings = {}, expected = {}) => ({
    id: 'cube-measures-' + id, tool: 'dock_visualizer_cube_measures',
    args: { ...identity, action, ...settings }, expected: { ...expected, package_saved: false },
  });
  const refusal = (id, action, settings, code) => ({
    ...entry(id, action, settings), status: 'NOT_APPLIED', code, expected: {},
  });
  const derived = { name: 'Derived', data_type: 'float', expression: 'Amount.Sum * 2' };
  const rename = {
    name: 'Derived', new_name: 'DerivedAgain', label: 'Revised', data_type: 'integer',
    agg_icon: 'max', expression: 'Amount.Sum * 3', displays: ['value', 'pct_total'],
  };
  const dependent = { name: 'Dependent', data_type: 'float', expression: 'Derived + 1' };
  return [
    entry('add-amount', 'configure', {
      create_if_missing: true, facts: [{ field: 'Amount', aggregations: [{ agg: 'sum', displays: ['value'] }] }],
    }),
    {
      id: 'cube-measures-place-axis', tool: 'dock_visualizer_cube_layout',
      args: { ...identity, action: 'configure', rows: ['Shop'] }, expected: { package_saved: false },
    },
    entry('add-derived', 'add_calculated', { ...derived, include_matrix: true },
      { facts: [{ name: 'Derived', formula: derived.expression, is_custom: true }] }),
    refusal('invalid-expression', 'edit_calculated', { name: 'Derived', expression: '4]' }, 'CUBE_FORMULA_INVALID'),
    refusal('name-conflict', 'add_calculated', derived, 'CUBE_CASE_NAME_CONFLICT'),
    refusal('ordinary-name-conflict', 'add_calculated', { name: 'Amount', data_type: 'float', expression: '50' },
      'CUBE_CASE_NAME_CONFLICT'),
    entry('add-free-column-name', 'add_calculated', { name: 'Extra', data_type: 'float', expression: '6' },
      { facts: [{ name: 'Extra', formula: '6', is_custom: true }] }),
    entry('edit-derived', 'edit_calculated', { name: 'Derived', label: 'New label', expression: 'Amount.Sum * 4' },
      { facts: [{ name: 'Derived', label: 'New label', formula: 'Amount.Sum * 4' }] }),
    entry('add-dependent', 'add_calculated', dependent,
      { facts: [{ name: 'Dependent', formula: dependent.expression }] }),
    refusal('rename-without-consent', 'edit_calculated', rename, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED'),
    entry('read-after-refused-rename', 'read', {},
      { facts: [{ name: 'Derived', label: 'New label', formula: 'Amount.Sum * 4' },
        { name: 'Dependent', formula: dependent.expression }] }),
    entry('rename-with-consent', 'edit_calculated', { ...rename, confirm_dependants: true, include_matrix: true }, {
      facts: [{ name: 'DerivedAgain', label: rename.label, data_type: rename.data_type,
        agg_icon: rename.agg_icon, formula: rename.expression, aggregations: [{ agg: 'max', displays: [
          { display: 'value', enabled: true }, { display: 'pct_total', enabled: true },
        ] }] }, { name: 'Dependent', formula: dependent.expression }],
      warnings: ['renamed_fact_dependants: Renaming Derived to DerivedAgain can leave these calculated facts empty: Dependent'],
    }),
    entry('hide-amount', 'configure', { facts: [{ field: 'Amount', uncheck_all: true }] },
      { facts: [{ source_name: 'Amount', aggregations: [{ agg: 'sum', enabled: false }] }] }),
    refusal('delete-protected', 'delete_fact', { name: 'CountCase' }, 'CUBE_BUILTIN_FACT_PROTECTED'),
    refusal('delete-without-consent', 'delete_fact', { name: 'Amount' }, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED'),
    entry('delete-with-consent', 'delete_fact', { name: 'Amount', confirm_dependants: true }),
    entry('final-read', 'read', { include_matrix: true }, { returned_to_scenario: true }),
  ];
}

// Run through run-cli-attempt.sh with the isolated Studio 7.4.2 configuration.
if (import.meta.main) {
  runLive(async context => context.run(cubeMeasuresCases(await seedCubeSource(context)))).then(report => {
    console.log(JSON.stringify(report));
  }).catch(error => {
    console.error('Studio Cube measures smoke failed', error.name);
    process.exitCode = 1;
  });
}

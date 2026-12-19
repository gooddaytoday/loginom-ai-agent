import assert from 'node:assert/strict';
import test from 'node:test';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { CUBE_MEASURES_TOOL, prepareCubeMeasures } from '../lib/studio-ops/visualizer-cube-measures.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';

test('Dock registers Cube measures with browser execution and verification', () => {
  const op = findStudioOp('dock_visualizer_cube_measures');
  assert.equal(op?.tool, CUBE_MEASURES_TOOL);
  assert.equal(typeof op.browserCode, 'function');
  assert.equal(typeof op.validateReceipt, 'function');
});

function request(action, settings = {}) {
  const { workspaceContext } = createStudioFixture();
  const state = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  return [{
    operation_id: 'cube-measures-test',
    document_id: state.document_id,
    workflow_id: state.workflow_ref.workflow_id,
    node_id: 'node',
    output_port: 'Output_Data-0',
    action,
    ...settings,
  }, workspaceContext];
}

test('Cube measures prepares an edit against the selected Cube without creating another card', () => {
  const expression = 'Amount.Sum.Total.Shop + $Cols.Amount';
  const { browserTask } = prepareCubeMeasures(...request('edit_calculated', {
    name: 'Derived', expression,
  }));
  assert.equal(browserTask.parameters.expression, expression);
  assert.equal(browserTask.parameters.create_if_missing, false);
  assert.equal(browserTask.parameters.return_to_scenario, true);
  assert.equal(browserTask.parameters.confirm_dependants, false);
  assert.equal(browserTask.parameters.displays, undefined);
});

test('Cube measures accepts the eleven aggregations and six displays plus the built-in fact', () => {
  const displays = ['value', 'pct_row', 'pct_col', 'pct_parent_row', 'pct_parent_col', 'pct_total'];
  const aggregations = [
    'sum', 'count', 'avg', 'min', 'max', 'stddev', 'sum_sq', 'unique_count', 'null_count', 'first', 'last',
  ].map(agg => ({ agg, displays, display_order: [...displays].reverse() }));
  const settings = {
    facts: [{ field: 'Amount', aggregations }, { field: 'CountCase', aggregations: [{ agg: 'count', displays: [] }] }],
    fact_order: ['Amount', 'CountCase'],
  };
  const [parameters, context] = request('configure', settings);
  validateActionParameters(CUBE_MEASURES_TOOL.inputSchema, parameters);
  const prepared = prepareCubeMeasures(parameters, context);
  assert.deepEqual(prepared.parameters.facts, settings.facts);
  assert.deepEqual(prepared.parameters.fact_order, settings.fact_order);
  assert.equal(prepared.parameters.replace, false);
  assert.equal(prepared.parameters.uncheck_all, false);
});

test('Cube measures rejects repeated display switches and a repeated fact order item', () => {
  assert.throws(() => prepareCubeMeasures(...request('configure', {
    facts: [{ field: 'Amount', aggregations: [{ agg: 'sum', displays: ['value', 'value'] }] }],
  })), /Duplicate display/);
  assert.throws(() => prepareCubeMeasures(...request('configure', {
    fact_order: ['CountCase', 'CountCase'],
  })), /Duplicate fact order/);
});

test('Cube measures passes the native formula through and requires explicit dependency consent', () => {
  const expression = 'CountCase.Count + Amount.Sum.Total.Shop + $Cols.Amount';
  const add = prepareCubeMeasures(...request('add_calculated', { name: 'Derived', data_type: 'float', expression }));
  assert.equal(add.parameters.expression, expression);
  assert.equal(add.parameters.agg_icon, 'custom_value');
  assert.deepEqual(add.parameters.displays, ['value']);
  assert.equal(add.parameters.confirm_dependants, false);
  const remove = prepareCubeMeasures(...request('delete_fact', { name: 'Derived' }));
  assert.equal(remove.parameters.confirm_dependants, false);
  assert.throws(() => prepareCubeMeasures(...request('read', { confirm_dependants: true })), /unavailable for read/);
  assert.throws(() => prepareCubeMeasures(...request('add_calculated', {
    name: 'Derived', data_type: 'float',
  })), /requires expression/);
});

test('Cube configuration hides a fact without removing it, and can order all three levels', async () => {
  const { planCubeMeasureConfiguration } = await import('../lib/studio-ops/visualizer-cube-measures-helpers.mjs');
  const display = (display, enabled) => ({ display, enabled });
  const count = { agg: 'count', displays: [display('value', true)] };
  const sum = { agg: 'sum', displays: [display('value', true), display('pct_row', false)] };
  const before = [
    { name: 'CountCase', source_name: 'CountCase', is_custom: false, aggregations: [count] },
    { name: 'Amount', source_name: 'Amount', is_custom: false, aggregations: [count, sum] },
    { name: 'Derived', source_name: null, is_custom: true, formula: 'Amount.Sum', aggregations: [sum] },
  ];
  const result = planCubeMeasureConfiguration(before, {
    action: 'configure',
    fact_order: ['Amount'],
    facts: [
      { field: 'Amount', aggregations: [{ agg: 'sum', displays: ['pct_row'], display_order: ['pct_row'] }] },
      { field: 'CountCase', uncheck_all: true },
    ],
  });
  assert.deepEqual(result.facts.map(({ name }) => name), ['Amount', 'CountCase', 'Derived']);
  assert.deepEqual(result.facts[0].aggregations, [
    { agg: 'sum', displays: [display('pct_row', true), display('value', false)] }, count,
  ]);
  assert.deepEqual(result.facts[1].aggregations[0].displays, [display('value', false)]);
  assert.deepEqual(result.facts[2], before[2]);
  assert.deepEqual(before[0].aggregations[0].displays, [display('value', true)]);

  const replaced = planCubeMeasureConfiguration(before, { replace: true, facts: [{ field: 'Amount' }] });
  assert.deepEqual(replaced.facts.map(({ name }) => name), ['CountCase', 'Amount', 'Derived']);
  assert.equal(replaced.facts[2].formula, 'Amount.Sum');
  assert.ok(replaced.facts[2].aggregations.every(agg => agg.displays.every(value => !value.enabled)));
});

test('Cube configuration refuses an aggregation absent from the source fact before any edit', async () => {
  const { planCubeMeasureConfiguration } = await import('../lib/studio-ops/visualizer-cube-measures-helpers.mjs');
  const before = [{
    name: 'Shop', source_name: 'Shop', is_custom: false,
    aggregations: [{ agg: 'count', displays: [{ display: 'value', enabled: true }] }],
  }];
  const result = planCubeMeasureConfiguration(before, {
    uncheck_all: true, facts: [{ field: 'Shop', aggregations: [{ agg: 'sum', displays: ['value'] }] }],
  });
  assert.deepEqual(result, { refusal: 'CUBE_AGGREGATION_UNSUPPORTED' });
  assert.equal(before[0].aggregations[0].displays[0].enabled, true);
});

test('Dock reads complete native facts and applies order and displays without resetting the hidden filter', async () => {
  const ui = await measuresFixture({ withFilter: true });
  const result = await ui.run({ action: 'read', include_matrix: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  const { name, source_name, is_custom } = result.output.facts[0];
  assert.deepEqual({ name, source_name, is_custom }, {
    name: 'CountCase', source_name: 'CountCase', is_custom: false,
  });
  assert.equal(result.output.facts[1].aggregations.length, 11);
  assert.equal(result.output.facts[1].aggregations[0].displays.length, 6);
  assert.equal(result.output.facts[2].is_custom, true);
  assert.equal(result.output.facts[2].formula, 'Amount.Sum');
  assert.equal(result.output.facts_truncated, false);
  assert.ok(result.output.matrix.sample.length);
  assert.equal(result.output.matrix.rows_truncated, false);
  assert.equal(result.output.package_saved, false);
  assert.equal(ui.applies(), 0);

  const changed = await ui.run({
    action: 'configure', fact_order: ['Amount'],
    facts: [{ field: 'Amount', uncheck_all: true, aggregations: [
      { agg: 'avg', displays: [], display_order: ['pct_total', 'pct_row'] },
    ] }],
  });
  assert.equal(changed.status, 'SUCCEEDED', changed.error?.message);
  assert.deepEqual(changed.output.facts.map(fact => fact.name), ['Amount', 'CountCase', 'Derived']);
  assert.equal(changed.output.facts[0].aggregations[0].agg, 'avg');
  assert.deepEqual(changed.output.facts[0].aggregations[0].displays.slice(0, 2).map(d => d.display), ['pct_total', 'pct_row']);
  assert.equal(changed.output.case_filter.enabled, true);
  assert.equal(changed.output.hidden_fact_filter, true);
  assert.equal(changed.output.hide_single_fact, true);

  const bad = await ui.run({ action: 'configure', facts: [{ field: 'Shop', aggregations: [{ agg: 'sum', displays: ['value'] }] }] });
  assert.equal(bad.error?.code, 'CUBE_AGGREGATION_UNSUPPORTED');
  assert.equal(bad.status, 'NOT_APPLIED');
  assert.equal(ui.additions(), 0);
  const added = await ui.run({ action: 'configure', facts: [{ field: 'Budget', aggregations: [{ agg: 'max', displays: ['value'] }] }] });
  assert.equal(added.status, 'SUCCEEDED', added.error?.message);
  assert.equal(added.output.facts.at(-1).name, 'Budget');
  assert.equal(ui.additions(), 1);
  const all = await ui.run({ action: 'configure', facts: [{ field: 'Amount', check_all: true }, { field: 'CountCase', check_all: true }] });
  assert.equal(all.status, 'SUCCEEDED', all.error?.message);
  for (const fact of all.output.facts.filter(fact => ['Amount', 'CountCase'].includes(fact.name))) {
    assert.ok(fact.aggregations.every(agg => agg.displays.length === 6 && agg.displays.every(d => d.enabled)));
  }
});

test('Dock reads absolute Cube rows without reusing the scrolled viewport cell', async () => {
  const ui = await measuresFixture();
  const configured = await ui.run({ action: 'configure', replace: true, facts: [{ field: 'Amount' }] });
  assert.equal(configured.status, 'SUCCEEDED', configured.error?.message);
  ui.setGrid({
    FromRow: 1, FRowHeadersRaw: [[{ Caption: 'North' }], [{ Caption: 'South' }]],
    FColHeadersRaw: [[{ CaseNode: { CaseName: 'Amount' } }]],
    FCellRawData: [[10], [20]], FCellEls: [[{ textContent: '20' }]],
  });
  const result = await ui.run({ action: 'read', include_matrix: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.matrix, {
    rows_total: 2, cols_total: 1, rows_truncated: false, sample: [
      { row: 0, column: 0, fact: 'Amount', text: '10' },
      { row: 1, column: 0, fact: 'Amount', text: '20' },
    ],
  });

  ui.setGrid({
    FromRow: 6, FromCol: 8, FRowHeadersRaw: [[{ Caption: 'North' }]],
    FCellRawData: [[30]], FCellEls: [[{ textContent: '30.00' }]],
  });
  const scrolled = await ui.run({ action: 'read', include_matrix: true });
  assert.equal(scrolled.status, 'SUCCEEDED', scrolled.error?.message);
  assert.deepEqual(scrolled.output.matrix, {
    rows_total: 7, cols_total: 9, rows_truncated: true,
    sample: [{ row: 6, column: 8, fact: 'Amount', text: '30.00' }],
  });
});

for (const [axis, row, column] of [['row', 1, 0], ['column', 0, 1]]) {
  test(`Dock flags a Cube matrix sampled from a scrolled ${axis} viewport as truncated`, async () => {
    const ui = await measuresFixture();
    const configured = await ui.run({ action: 'configure', replace: true, facts: [{ field: 'Amount' }] });
    assert.equal(configured.status, 'SUCCEEDED', configured.error?.message);
    ui.setHeaderCounts(row + 1, column + 1);
    ui.setGrid({
      FromRow: row, FromCol: column,
      FRowHeadersRaw: [[{ Caption: 'North' }]],
      FColHeadersRaw: [[{ CaseNode: { CaseName: 'Amount' } }]],
      FCellRawData: [[20]], FCellEls: [[{ textContent: '20' }]],
    });
    const result = await ui.run({ action: 'read', include_matrix: true });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.matrix, {
      rows_total: row + 1, cols_total: column + 1, rows_truncated: true,
      sample: [{ row, column, fact: 'Amount', text: '20' }],
    });
  });
}

test('Dock reads and configures measures under the native Cube pause mask and closes the tune dialog', async () => {
  const ui = await measuresFixture({ paused: true });
  const read = await ui.run({ action: 'read' });
  assert.equal(read.status, 'SUCCEEDED', read.error?.message);
  assert.equal(read.output.auto_calculate, false);
  assert.equal(ui.tuneOpen(), false);
  assert.equal(ui.applies(), 0);

  const changed = await ui.run({ action: 'configure', facts: [{ field: 'CountCase', uncheck_all: true }] });
  assert.equal(changed.status, 'SUCCEEDED', changed.error?.message);
  assert.equal(changed.output.auto_calculate, false);
  assert.equal(changed.output.facts.find(fact => fact.name === 'CountCase').aggregations[0].enabled, false);
  assert.equal(ui.tuneOpen(), false);
  assert.equal(ui.applies(), 1);
});

test('Dock refuses a blocking mask that appears after opening the paused Cube tune dialog', async () => {
  const ui = await measuresFixture({ paused: true, maskOnTune: true });
  const blocked = await ui.run({ action: 'configure', facts: [{ field: 'CountCase', uncheck_all: true }] });
  assert.equal(blocked.status, 'AMBIGUOUS');
  assert.equal(blocked.error?.code, 'CUBE_RESULT_UNCONFIRMED');
  assert.equal(blocked.effect_possible, false);
  assert.equal(ui.applies(), 0);
});

test('Dock waits for a transient Cube overlay and refuses a persistent overlay without changes', async () => {
  const ui = await measuresFixture();
  ui.mask({ transient: true });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);

  ui.mask();
  const blocked = await ui.run({ action: 'configure', facts: [{ field: 'Budget' }] });
  assert.equal(blocked.status, 'NOT_APPLIED');
  assert.equal(blocked.error?.code, 'VISUALIZER_PREFLIGHT');
  assert.equal(blocked.effect_possible, false);
  assert.equal(ui.additions(), 0);
});

test('Dock refuses unsupported aggregations on a new Variant field before adding any facts', async () => {
  const ui = await measuresFixture();
  for (const agg of ['sum', 'avg', 'min', 'max', 'stddev', 'sum_sq']) {
    const result = await ui.run({
      action: 'configure',
      facts: [{ field: 'Budget' }, { field: 'TextA', aggregations: [{ agg, displays: ['value'] }] }],
    });
    assert.deepEqual({
      status: result.status, code: result.error?.code, effect_possible: result.effect_possible, additions: ui.additions(),
    }, {
      status: 'NOT_APPLIED', code: 'CUBE_AGGREGATION_UNSUPPORTED', effect_possible: false, additions: 0,
    }, agg);
  }
});

test('Dock adds a new Variant field with its supported aggregations', async () => {
  const ui = await measuresFixture();
  const supported = ['count', 'unique_count', 'null_count', 'first', 'last'];
  const result = await ui.run({
    action: 'configure',
    facts: [{ field: 'TextA', aggregations: supported.map(agg => ({ agg, displays: ['value'] })) }],
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  const variant = result.output.facts.find(fact => fact.name === 'TextA');
  assert.deepEqual(variant.aggregations.map(({ agg }) => agg), supported);
  assert.ok(variant.aggregations.every(({ displays }) => displays.some(d => d.display === 'value' && d.enabled)));
  assert.equal(ui.additions(), 1);
});

test('Dock supports DateTime average and deviation and refuses both sums before adding any facts', async () => {
  const ui = await measuresFixture();
  for (const agg of ['sum', 'sum_sq']) {
    const result = await ui.run({
      action: 'configure',
      facts: [{ field: 'Budget' }, { field: 'Day', aggregations: [{ agg, displays: ['value'] }] }],
    });
    assert.deepEqual({
      status: result.status, code: result.error?.code, effect_possible: result.effect_possible, additions: ui.additions(),
    }, {
      status: 'NOT_APPLIED', code: 'CUBE_AGGREGATION_UNSUPPORTED', effect_possible: false, additions: 0,
    }, agg);
  }

  const result = await ui.run({
    action: 'configure',
    facts: [{ field: 'Day', aggregations: ['avg', 'stddev'].map(agg => ({ agg, displays: ['value'] })) }],
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  const fact = result.output.facts.find(fact => fact.name === 'Day');
  assert.deepEqual(fact.aggregations.map(({ agg }) => agg),
    ['avg', 'stddev', 'count', 'min', 'max', 'unique_count', 'null_count', 'first', 'last']);
  assert.ok(fact.aggregations.slice(0, 2).every(({ displays }) => displays.some(d => d.display === 'value' && d.enabled)));
  assert.equal(ui.additions(), 1);
});

test('Dock adds and edits a formula, returns Studio errors and verifies the unchanged expression after refusal', async () => {
  const ui = await measuresFixture();
  const expression = 'Amount.Sum.Total.Shop + $Cols.Amount';
  const added = await ui.run({ action: 'add_calculated', name: 'CalcB', label: 'New', data_type: 'float', expression, include_matrix: true });
  assert.equal(added.status, 'SUCCEEDED', added.error?.message);
  assert.equal(added.output.facts.at(-1).formula, expression);
  assert.equal(added.output.facts.at(-1).agg_icon, 'custom_value');
  assert.ok(added.output.matrix.sample.some(cell => cell.fact === 'CalcB'));

  const edited = await ui.run({ action: 'edit_calculated', name: 'CalcB', new_name: 'CalcC', label: 'Renamed', displays: ['pct_total'] });
  assert.equal(edited.status, 'SUCCEEDED', edited.error?.message);
  assert.equal(edited.output.facts.at(-1).formula, expression);
  assert.equal(edited.output.facts.at(-1).name, 'CalcC');
  assert.equal(edited.output.facts.at(-1).label, 'Renamed');
  const labelOnly = await ui.run({ action: 'edit_calculated', name: 'CalcC', label: 'New caption' });
  assert.equal(labelOnly.status, 'SUCCEEDED', labelOnly.error?.message);
  assert.deepEqual(labelOnly.output.facts.at(-1).aggregations[0].displays.filter(d => d.enabled).map(d => d.display),
    ['pct_total']);

  const invalid = await ui.run({ action: 'edit_calculated', name: 'CalcC', expression: '4]' });
  assert.equal(invalid.status, 'NOT_APPLIED', invalid.error?.message);
  assert.equal(invalid.error.code, 'CUBE_FORMULA_INVALID');
  assert.match(invalid.error.message, /Недопустимый символ/);
  const conflict = await ui.run({ action: 'add_calculated', name: 'derived', data_type: 'float', expression: '1' });
  assert.equal(conflict.error?.code, 'CUBE_CASE_NAME_CONFLICT');
  const nativeConflict = await ui.run({ action: 'add_calculated', name: 'NativeTaken', data_type: 'float', expression: '1' });
  assert.equal(nativeConflict.status, 'NOT_APPLIED', nativeConflict.error?.message);
  assert.equal(nativeConflict.error.code, 'CUBE_CASE_NAME_CONFLICT');
  assert.equal(ui.facts().at(-1).formula, expression);
  assert.equal(ui.applies(), 3);
});

test('Dock closes an unnumbered formula error and accepts a corrected add in the same session', async () => {
  const ui = await measuresFixture();
  const input = { action: 'add_calculated', name: 'CalcB', data_type: 'float' };
  const invalid = await ui.run({ ...input, expression: 'Amount.Sum + )' });
  assert.equal(invalid.status, 'NOT_APPLIED', invalid.error?.message);
  assert.equal(invalid.error.code, 'CUBE_FORMULA_INVALID');
  assert.match(invalid.error.message, /Неправильно расставлены скобки/);
  assert.equal(invalid.effect_possible, false);
  assert.equal(invalid.cleanup_complete, true);
  assert.equal(ui.tuneOpen(), false);
  assert.equal(ui.applies(), 0);

  const corrected = await ui.run({ ...input, expression: 'Amount.Sum + 1' });
  assert.equal(corrected.status, 'SUCCEEDED', corrected.error?.message);
  assert.equal(corrected.output.facts.at(-1).formula, 'Amount.Sum + 1');
  assert.equal(corrected.output.package_saved, false);
});

test('Dock requires consent for rename dependants and verifies the renamed fact after reopening', async () => {
  const ui = await measuresFixture({ dependants: [
    ['Dependent', 'dErIvEd + 1'],
    ['Unrelated', '$Cols.Derived + 1 /* Derived */ + "Derived" // Derived'],
  ] });
  const edit = {
    action: 'edit_calculated', name: 'Derived', new_name: 'DerivedAgain', label: 'Revised',
    data_type: 'integer', agg_icon: 'max', expression: 'Amount.Sum * 3', displays: ['value', 'pct_total'],
    include_matrix: true,
  };
  const before = structuredClone(ui.facts());
  const refused = await ui.run(edit);
  assert.equal(refused.status, 'NOT_APPLIED', refused.error?.message);
  assert.equal(refused.error.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  assert.match(refused.error.message, /Dependent$/);
  assert.equal(refused.effect_possible, false);
  assert.equal(ui.applies(), 0);
  assert.deepEqual(ui.facts(), before);

  const edited = await ui.run({ ...edit, confirm_dependants: true });
  assert.equal(edited.status, 'SUCCEEDED', edited.error?.message);
  const fact = edited.output.facts.find(fact => fact.name === 'DerivedAgain');
  assert.deepEqual(fact, {
    name: 'DerivedAgain', source_name: 'DerivedAgain', label: 'Revised', data_type: 'integer',
    is_custom: true, agg_icon: 'max', formula: 'Amount.Sum * 3',
    aggregations: [{ agg: 'max', enabled: true, displays: [
      { display: 'value', enabled: true }, { display: 'pct_row', enabled: false },
      { display: 'pct_col', enabled: false }, { display: 'pct_parent_row', enabled: false },
      { display: 'pct_parent_col', enabled: false }, { display: 'pct_total', enabled: true },
    ] }],
  });
  assert.equal(edited.output.facts.find(fact => fact.name === 'Dependent').formula, 'dErIvEd + 1');
  assert.match(edited.output.warnings.find(warning => warning.startsWith('renamed_fact_dependants:')) ?? '', /Dependent$/);
  assert.ok(edited.output.matrix.sample.some(cell => cell.fact === 'DerivedAgain'));
  assert.equal(ui.applies(), 1);
});

test('Dock declines dependency deletion, then confirms it and returns the actual reset filter', async () => {
  const ui = await measuresFixture({ withFilter: true });
  const protectedFact = await ui.run({ action: 'delete_fact', name: 'CountCase' });
  assert.equal(protectedFact.error?.code, 'CUBE_BUILTIN_FACT_PROTECTED');
  const declined = await ui.run({ action: 'delete_fact', name: 'Amount' });
  assert.equal(declined.status, 'NOT_APPLIED', declined.error?.message);
  assert.equal(declined.error.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  assert.equal(ui.facts().length, 3);
  assert.equal(ui.applies(), 0);
  const deleted = await ui.run({ action: 'delete_fact', name: 'Amount', confirm_dependants: true, return_to_scenario: true });
  assert.equal(deleted.status, 'SUCCEEDED', deleted.error?.message);
  assert.equal(deleted.output.case_filter_reset, true);
  assert.equal(deleted.output.case_filter, null);
  assert.equal(deleted.output.returned_to_scenario, true);
  assert.equal(deleted.output.package_saved, false);
  assert.deepEqual(deleted.output.facts.map(fact => fact.name), ['CountCase', 'Derived']);
  assert.equal(ui.applies(), 1);
});

test('Dock handles a numbered deletion dialog and reports a filter reset for a dependent fact', async () => {
  const ui = await measuresFixture({ withFilter: true, filteredFact: 'Derived', deleteMessageTid: 'msgbox-1' });
  const declined = await ui.run({ action: 'delete_fact', name: 'Amount' });
  assert.equal(declined.status, 'NOT_APPLIED', declined.error?.message);
  assert.equal(declined.error.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  const deleted = await ui.run({ action: 'delete_fact', name: 'Amount', confirm_dependants: true });
  assert.equal(deleted.status, 'SUCCEEDED', deleted.error?.message);
  assert.equal(deleted.output.case_filter_reset, true);
});

test('Dock reports the interrupted stage when Cube changes may have applied', async () => {
  const ui = await measuresFixture({ loseApplyReply: true });
  const result = await ui.run({ action: 'configure', fact_order: ['Amount'] });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.message, 'CUBE_RESULT_UNCONFIRMED (stage=apply)');
});

test('Dock reads ordinary and calculated RankAmt facts from the same Cube', async () => {
  const ui = await measuresFixture({ rankAmount: 'both' });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.facts.filter(fact => fact.name === 'RankAmt').map(({ is_custom, formula }) =>
    ({ is_custom, formula })), [{ is_custom: false, formula: null }, { is_custom: true, formula: '6' }]);
  assert.equal(ui.applies(), 0);
});

test('Dock edits displays of a calculated fact that shares its name with an ordinary fact', async () => {
  const ui = await measuresFixture({ rankAmount: 'both' });
  const edited = await ui.run({ action: 'edit_calculated', name: 'RankAmt', displays: ['pct_total'] });
  assert.equal(edited.status, 'SUCCEEDED', edited.error?.code);
  const calculated = edited.output.facts.find(fact => fact.name === 'RankAmt' && fact.is_custom);
  assert.deepEqual(calculated.aggregations[0].displays.filter(d => d.enabled).map(d => d.display), ['pct_total']);

  const renamed = await ui.run({ action: 'edit_calculated', name: 'Derived', new_name: 'RankAmt' });
  assert.equal(renamed.status, 'NOT_APPLIED');
  assert.equal(renamed.error?.code, 'CUBE_CASE_NAME_CONFLICT');
});

test('Dock refuses a calculated name already used by an ordinary fact regardless of consent', async () => {
  const ui = await measuresFixture();
  const before = structuredClone(ui.facts());
  for (const confirm_dependants of [false, true]) {
    const result = await ui.run({
      action: 'add_calculated', name: 'Amount', data_type: 'float', expression: '50', confirm_dependants,
    });
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error?.code, 'CUBE_CASE_NAME_CONFLICT');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
  }
  assert.equal(ui.applies(), 0);
  assert.deepEqual(ui.facts(), before);
});

test('Dock requires consent to add a calculated fact that would shadow a free source column', async () => {
  const ui = await measuresFixture({ derivedFormula: 'Extra.Sum' });
  const before = structuredClone(ui.facts());
  const add = { action: 'add_calculated', name: 'Extra', data_type: 'float', expression: '6' };
  const result = await ui.run(add);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  assert.match(result.error?.message, /Derived/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.applies(), 0);
  assert.deepEqual(ui.facts(), before);

  const added = await ui.run({ ...add, confirm_dependants: true });
  assert.equal(added.status, 'SUCCEEDED', added.error?.message);
  assert.ok(added.output.warnings.some(warning => /shadowed_fact_formulas:.*Derived/.test(warning)));
  assert.equal(added.output.facts.find(fact => fact.is_custom && fact.name === 'Extra')?.formula, '6');
});

test('Dock requires consent when apostrophes in comments surround a formula reference', async () => {
  const ui = await measuresFixture({
    derivedFormula: "// customer's revenue\nRankAmt.Sum\n// customer's revenue",
  });
  const result = await ui.run({ action: 'add_calculated', name: 'RankAmt', data_type: 'float', expression: '6' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  assert.equal(ui.applies(), 0);
});

for (const [kind, derivedFormula] of [
  ['block', '/* RankAmt.Sum */ Amount.Sum'],
  ['line', '// RankAmt.Sum\nAmount.Sum'],
]) {
  test(`Dock permits shadowing when the only reference is in a ${kind} comment`, async () => {
    const ui = await measuresFixture({ derivedFormula });
    const result = await ui.run({ action: 'add_calculated', name: 'RankAmt', data_type: 'float', expression: '6' });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.warnings, []);
  });
}

test('Dock requires consent to rename a calculated fact that would shadow another formula reference', async () => {
  const ui = await measuresFixture({ derivedFormula: '2 * rankamt.Avg' });
  const original = await ui.run({ action: 'add_calculated', name: 'Candidate', data_type: 'float', expression: 'RankAmt.Sum' });
  assert.equal(original.status, 'SUCCEEDED', original.error?.message);
  const before = structuredClone(ui.facts());
  const edit = { action: 'edit_calculated', name: 'Candidate', new_name: 'RankAmt' };
  const declined = await ui.run(edit);
  assert.equal(declined.status, 'NOT_APPLIED');
  assert.equal(declined.error?.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  assert.match(declined.error?.message, /Derived/);
  assert.doesNotMatch(declined.error?.message, /Candidate/);
  assert.equal(declined.effect_possible, false);
  assert.equal(declined.cleanup_complete, true);
  assert.equal(ui.applies(), 1);
  assert.deepEqual(ui.facts(), before);

  const edited = await ui.run({ ...edit, confirm_dependants: true });
  assert.equal(edited.status, 'SUCCEEDED', edited.error?.message);
  const warning = edited.output.warnings.find(warning => warning.startsWith('shadowed_fact_formulas:'));
  assert.match(warning, /Derived/);
  assert.doesNotMatch(warning, /Candidate/);
  const sameName = await ui.run({ action: 'edit_calculated', name: 'RankAmt', label: 'New caption' });
  assert.equal(sameName.status, 'SUCCEEDED', sameName.error?.message);
  assert.deepEqual(sameName.output.warnings, []);
});

test('Dock adds a calculated Extra before the ordinary Extra and deletes each by type', async () => {
  const ui = await measuresFixture({
    derivedFormula: `If("Extra.Sum" = 'Extra.Avg', ExtraOther.Sum, $Cols.Extra.Sum)`,
  });
  const added = await ui.run({ action: 'add_calculated', name: 'Extra', data_type: 'float', expression: '6' });
  assert.equal(added.status, 'SUCCEEDED', added.error?.message);
  assert.deepEqual(added.output.warnings, []);
  const edited = await ui.run({ action: 'edit_calculated', name: 'Extra', expression: '7', displays: ['pct_total'] });
  assert.equal(edited.status, 'SUCCEEDED', edited.error?.message);
  const calculated = edited.output.facts.find(fact => fact.name === 'Extra');
  assert.equal(calculated.formula, '7');
  assert.deepEqual(calculated.aggregations[0].displays.filter(d => d.enabled).map(d => d.display), ['pct_total']);
  const duplicate = await ui.run({ action: 'add_calculated', name: 'extra', data_type: 'float', expression: '1' });
  assert.equal(duplicate.error?.code, 'CUBE_CASE_NAME_CONFLICT');
  const reserved = await ui.run({ action: 'edit_calculated', name: 'Extra', new_name: 'countcase' });
  assert.equal(reserved.error?.code, 'CUBE_CASE_NAME_CONFLICT');

  const configured = await ui.run({ action: 'configure', facts: [{ field: 'Extra' }] });
  assert.equal(configured.status, 'SUCCEEDED', configured.error?.message);
  const extraFacts = result => result.output.facts.filter(fact => fact.name === 'Extra');
  const [computed, ordinary] = extraFacts(configured);
  assert.equal(ordinary.is_custom, false);
  assert.deepEqual(computed, calculated);
  const deleted = await ui.run({ action: 'delete_fact', name: 'Extra', is_custom: true });
  assert.equal(deleted.status, 'SUCCEEDED', deleted.error?.message);
  assert.deepEqual(extraFacts(deleted), [ordinary]);
  const removed = await ui.run({ action: 'delete_fact', name: 'Extra', is_custom: false });
  assert.equal(removed.status, 'SUCCEEDED', removed.error?.message);
  assert.deepEqual(extraFacts(removed), []);
});

test('Dock configures the ordinary RankAmt and refuses ambiguous fact ordering before edits', async () => {
  const ui = await measuresFixture({ rankAmount: 'calculated' });
  const ambiguous = await ui.run({ action: 'configure', fact_order: ['RankAmt'], facts: [{ field: 'RankAmt' }] });
  assert.equal(ambiguous.status, 'NOT_APPLIED', ambiguous.error?.message);
  assert.equal(ambiguous.error.code, 'CUBE_FIELD_UNAVAILABLE');
  assert.equal(ui.additions(), 0);
  const changed = await ui.run({
    action: 'configure', facts: [{ field: 'RankAmt', aggregations: [{ agg: 'sum', displays: ['pct_row'] }] }],
  });
  assert.equal(changed.status, 'SUCCEEDED', changed.error?.message);
  const [calculated, field] = changed.output.facts.filter(fact => fact.name === 'RankAmt');
  assert.equal(calculated.formula, '6');
  assert.deepEqual(calculated.aggregations[0].displays.filter(d => d.enabled).map(d => d.display), ['value']);
  assert.equal(field.is_custom, false);
  assert.deepEqual(field.aggregations[0].displays.filter(d => d.enabled).map(d => d.display), ['pct_row']);
});

test('Dock requires the type to delete a RankAmt with an ordinary and calculated match', async () => {
  const ui = await measuresFixture({ rankAmount: 'both', withFilter: true, filteredFact: 'RankAmt' });
  const ambiguous = await ui.run({ action: 'delete_fact', name: 'RankAmt' });
  assert.equal(ambiguous.status, 'NOT_APPLIED', ambiguous.error?.message);
  assert.equal(ambiguous.error.code, 'CUBE_FIELD_UNAVAILABLE');
  assert.equal(ui.applies(), 0);
  const deleted = await ui.run({ action: 'delete_fact', name: 'RankAmt', is_custom: true });
  assert.equal(deleted.status, 'SUCCEEDED', deleted.error?.message);
  assert.deepEqual(deleted.output.facts.filter(fact => fact.name === 'RankAmt').map(fact => fact.is_custom), [false]);
  assert.equal(deleted.output.case_filter.enabled, true);
  assert.equal(deleted.output.case_filter_reset, false);
});

test('Dock reads a large Cube within the wire budget with the matrix disabled', async () => {
  const ui = await measuresFixture({ numericFacts: 8 });
  const read = await ui.run({ action: 'read', include_matrix: false });
  assert.equal(read.status, 'SUCCEEDED', read.error?.message);
  assert.equal(read.output.facts_truncated, true);
  assert.equal(read.output.facts.length, 11);
  assert.equal(read.output.matrix, undefined);
  const withMatrix = await ui.run({ action: 'read', include_matrix: true });
  assert.equal(withMatrix.status, 'SUCCEEDED', withMatrix.error?.message);
  assert.equal(withMatrix.output.matrix.rows_truncated, true);
  assert.deepEqual(withMatrix.output.matrix.sample, []);
});

test('Dock stores a verified receipt after changing a large Cube with the matrix disabled', async () => {
  const ui = await measuresFixture({ numericFacts: 8 });
  const edit = await ui.run({
    action: 'configure', include_matrix: false,
    facts: [{ field: 'Numeric8', aggregations: [{ agg: 'sum', displays: ['pct_row'], display_order: ['value'] }] }],
  });
  assert.equal(edit.status, 'SUCCEEDED', edit.error?.message);
  assert.equal(edit.output.facts_truncated, true);
  assert.equal(edit.output.facts.length, 11);
  assert.deepEqual(edit.output.facts.at(-1).aggregations, [
    { agg: 'sum', enabled: true, displays: [{ display: 'pct_row', enabled: true }] },
  ]);
  assert.deepEqual(structuredClone(ui.proof()?.output), edit.output);
  assert.equal(ui.applies(), 1);
});

test('Dock retains the edited fact when enabled displays alone exceed the receipt budget', async () => {
  const ui = await measuresFixture({ numericFacts: 8, allNumericDisplays: true });
  const edit = await ui.run({
    action: 'configure', facts: [{ field: 'Numeric8', aggregations: [{ agg: 'sum', displays: ['pct_row'] }] }],
  });
  assert.equal(edit.status, 'SUCCEEDED', edit.error?.message);
  assert.equal(edit.output.facts_truncated, true);
  assert.ok(edit.output.facts.length < 11);
  assert.equal(edit.output.facts.at(-1).name, 'Numeric8');
  assert.deepEqual(edit.output.facts.at(-1).aggregations[0].displays, [{ display: 'pct_row', enabled: true }]);
  assert.equal(ui.facts().length, 11);
});

async function measuresFixture({
  withFilter = false, filteredFact = 'Amount', loseApplyReply = false, rankAmount, numericFacts = 0,
  allNumericDisplays = false, derivedFormula = 'Amount.Sum', paused = false, maskOnTune = false, dependants = [],
  deleteMessageTid = null,
} = {}) {
  const { runInNewContext } = await import('node:vm');
  const { createActionRuntime } = await import('../lib/executor.mjs');
  const { CUBE_AGGREGATIONS } = await import('../lib/studio-ops/visualizer-cube-measures.mjs');
  const f = createStudioFixture();
  const { document, controller, workflow, workspaceContext, prepReceipt, addElement } = f;
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const prefix = workflow_ref.prefix + ';ViewsForm';
  const cubeId = prefix + ';CubeView';
  const tuneId = cubeId + ';CasesTunePanel', calcId = cubeId + ';CasesCalcPanel';
  const root = addElement(document.body, 'div', { tid: prefix });
  const cube = addElement(root, 'div', { tid: cubeId });
  if (paused) {
    const pivot = addElement(cube, 'div', {
      tid: cubeId + ';cmpPivotGrid', className: 'bg-viewers-cube-monochrome x-item-disabled',
    });
    addElement(pivot, 'div', { className: 'x-mask x-border-box' });
  }
  const view = '22222222-2222-2222-2222-222222222222';
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const port = { FGuid: '11111111-1111-1111-1111-111111111111', parent: node, data: { Socket: socket }, FCell: { parent: node.FCell } };
  node.FPorts = [{ FCollection: [port] }];
  prepReceipt.cubeTarget = { node, output: port, socket, outputTid: prefix + ';Source;Output_Data-0' };
  const dom = element => ({ el: { dom: element } });
  const panel = dom(addElement(root, 'div', { tid: prefix + ';cntPorts;' + port.FGuid }));
  const scenario = controller.FController;
  const graph = addElement(document.body, 'div', { tid: workflow_ref.prefix + ';ModelForm;cmpDiagram' });
  scenario.FDiagram = { FmxGraph: { container: graph } };
  graph.style.display = 'none';
  let serial = 0;
  const button = (parent, tid, activate) => {
    const element = addElement(parent, 'button', { tid, ext: {} });
    element.rect = { x: 90 + (++serial % 32) * 32, y: 120, width: 25, height: 24 };
    element.activate = activate;
    return element;
  };
  const crumbTid = workflow_ref.prefix + ';workflow-crumb';
  workflow_ref.navigation_path = [{ tid: crumbTid }];
  const crumb = button(document.body, crumbTid, () => {
    graph.style.display = '';
    root.style.display = 'none';
    controller.Node.data.node = workflow;
    controller.FController = scenario;
  });
  f.components.get(crumb.id)._node = { data: { node: workflow } };

  const agIcons = ['Sum', 'Count', 'Avg', 'Min', 'Max', 'StdDev', 'SumSq', 'UniqueCount', 'NullCount', 'First', 'Last', 'CustomValue'];
  const dsIcons = ['Value', 'PercentByRow', 'PercentByCol', 'PercentByRowParent', 'PercentByColParent', 'PercentByGrandTotal'];
  const typeNames = ['None', 'Boolean', 'DateTime', 'Float', 'Integer', 'String', 'Variant'];
  const make = (name, type, indexes, formula = null) => ({
    name, label: name, type, formula, icon: formula === null ? null : indexes[0],
    aggs: indexes.map(index => ({
      index, leaves: dsIcons.map((_, i) => ({ index: i, checked: i === 0 && index === indexes[0] })),
    })),
  });
  let facts = [make('CountCase', 4, [1]), make('Amount', 4, CUBE_AGGREGATIONS.map((_, i) => i)),
    make('Derived', 3, [11], derivedFormula), ...dependants.map(([name, formula]) => make(name, 3, [11], formula))];
  if (rankAmount === 'ordinary' || rankAmount === 'both') facts.push(make('RankAmt', 4, [0, 1]));
  if (rankAmount === 'calculated' || rankAmount === 'both') facts.push(make('RankAmt', 3, [11], '6'));
  for (let i = 1; i <= numericFacts; i++) {
    const fact = make('Numeric' + i, 4, CUBE_AGGREGATIONS.map((_, j) => j));
    if (allNumericDisplays) for (const leaf of fact.aggs.flatMap(agg => agg.leaves)) leaf.checked = true;
    facts.push(fact);
  }
  let selected, draft, tune, calc, cancel, applies = 0, additions = 0;
  const rpc = fields => Object.fromEntries(Object.entries(fields).map(([field, value]) => ['get_' + field, async () => value]));
  const model = fact => rpc({
    Name: fact.name, SourceName: fact.name, DisplayName: fact.label,
    IsCustomCase: fact.name === 'CountCase' || fact.formula !== null,
  });
  const store = { getRoot: () => draft };
  const grid = { FRowHeadersRaw: [[{ Caption: 'North' }]], FColHeadersRaw: [], FCellRawData: [[]] };
  const render = () => {
    grid.FColHeadersRaw = facts.flatMap(fact => fact.aggs.flatMap(agg => agg.leaves.filter(leaf => leaf.checked)
      .map(leaf => [{ CaseNode: { CaseName: fact.name, DisplayFunctionType: agg.index, Type: leaf.index } }])));
    grid.FCellRawData = [grid.FColHeadersRaw.map(() => '42')];
  };
  const cache = {
    Cases: { get_Count: async () => facts.length, getItem: async i => model(facts[i]) },
    FHideSingleCaseHeader: true, FSuspendUpdate: paused,
  };
  if (withFilter) {
    const filtered = facts.find(fact => fact.name === filteredFact);
    const CubeFunction = rpc({
      CubeCase: model(filtered), FunctionType: filtered.aggs[0].index, DisplayFunctionType: filtered.aggs[0].index,
      SubFunctions: { get_Count: async () => 1,
        getItem: async () => rpc({ Usable: facts.find(fact => fact.name === filteredFact).aggs[0].leaves.some(d => d.checked) }) },
    });
    cache.CaseFilter = rpc({
      Enabled: true, Dimension: rpc({ Name: 'Shop', SourceName: 'Shop', DisplayName: 'Shop' }), CubeFunction,
      FilterRelation: 3, TopBottomN: 6, PartOfTotal: 0.5, Value: 0, Min: -12, Max: 8,
    });
  }
  class CubeView {}
  class ViewsForm {}
  class CubeViewVendor {}
  const fields = f.makeStore(Object.entries({ Shop: 5, Budget: 4, Extra: 4, RankAmt: 4, TextA: 6, Day: 2 })
    .map(([Name, DataType]) => ({ data: { Name, DataType, IsFreeColumn: true } })));
  const aggregationIndexes = {
    1: [1, 3, 4, 7, 8, 9, 10],
    2: [1, 2, 3, 4, 5, 7, 8, 9, 10],
    5: [1, 3, 4, 7, 8, 9, 10],
    6: [1, 7, 8, 9, 10],
  };
  const tp = {
    FCachedCubeView: cache, FCaseStore: store,
    OnAddMenuSelect(menu, field) {
      additions++;
      const { Name, DataType } = field.data;
      const indexes = aggregationIndexes[DataType] ?? CUBE_AGGREGATIONS.map((_, i) => i);
      const fact = make(Name, DataType, indexes);
      facts.push(fact);
      draft.childNodes.push(record(fact, draft));
      cancel.className = 'x-btn-disabled';
    },
  };
  const base = Object.assign(new CubeView(), {
    FView: dom(cube), FStatus: 4, FCachedCubeView: cache, FPivotGrid: grid, FColumnsStore: fields, FCasesTunePanel: tp,
  });
  const viewForm = Object.assign(new ViewsForm(), {
    FView: dom(root), FModelNode: node.data, FActiveViewGuid: view,
    FPortList: { [port.FGuid]: { Type: 0, Panel: panel } },
    FViewDescList: { [view]: { PortPanel: panel, Vendor: new CubeViewVendor(), BaseView: base } },
  });
  controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
  controller.FController = viewForm;

  function record(fact, parentNode) {
    const data = {
      NodeType: fact.name === 'CountCase' ? 3 : fact.formula === null ? 1 : 2,
      SourceName: fact.name, text: fact.label, iconCls: 'bg-TBGDataType-dt' + typeNames[fact.type],
    };
    const parent = { data, parentNode, fact };
    parent.childNodes = fact.aggs.map(agg => {
      const row = { parentNode: parent, data: { NodeType: 4, iconCls: 'bg-TBGCubeFunctionType-cf' + agIcons[agg.index] }, agg };
      row.childNodes = agg.leaves.map(leaf => ({
        parentNode: row, leaf, data: { NodeType: 5, checked: leaf.checked, iconCls: 'bg-TBGCubeSubFunctionType-csf' + dsIcons[leaf.index] },
        set(key, value) { this.data[key] = value; },
      }));
      return row;
    });
    return parent;
  }

  function message(tid, body, buttons) {
    const dialog = addElement(document.body, 'div', { tid, text: body, className: 'x-window x-message-box' });
    for (const [label, action] of Object.entries(buttons)) button(dialog, (tid ?? 'msgbox') + ';tlb;' + label, () => {
      dialog.style.visibility = 'hidden';
      action();
    });
  }
  function editor(previous) {
    calc = addElement(document.body, 'div', { tid: calcId, className: 'x-window' });
    const data = { edtName: previous?.name ?? 'Expr', edtDisplayName: previous?.label ?? 'Expression',
      cbbDataType: previous?.type ?? 3, cbbFunctionType: previous?.icon ?? 11 };
    for (const key of Object.keys(data)) addElement(calc, 'div', { tid: calcId + ';' + key, ext: {
      getValue: () => data[key], setValue: value => { data[key] = value; }, valueField: 'value',
      getStore: () => ({ findRecord: () => ({}) }), fireEvent() {},
    } });
    const editorRoot = addElement(calc, 'div', { tid: calcId + ';CubeCalcWizard;CubeCalcWizard;cmpExpression' });
    const cm = addElement(editorRoot, 'div', { className: 'CodeMirror' });
    let formula = previous?.formula ?? '';
    cm.CodeMirror = { getValue: () => formula, setValue: value => { formula = value; } };
    button(calc, calcId + ';btnCancel', () => calc.remove());
    button(calc, calcId + ';btnApply', () => {
      if (data.edtName === 'NativeTaken') {
        message('msgbox-1', 'Факт с именем "NativeTaken" уже существует', { ok() {} });
        return;
      }
      if (formula === 'Amount.Sum + )') {
        message('msgbox', 'Неправильно расставлены скобки', { ok() {} });
        return;
      }
      if (formula.includes(']')) {
        message('msgbox-1', 'Недопустимый символ ]', { ok() {} });
        return;
      }
      const edited = { ...make(data.edtName, data.cbbDataType, [data.cbbFunctionType], formula), label: data.edtDisplayName };
      const index = previous ? draft.childNodes.findIndex(row => row.fact === previous) : draft.childNodes.length;
      const modelIndex = previous ? facts.findIndex(fact => fact.name === previous.name && fact.formula !== null) : facts.length;
      facts.splice(modelIndex, previous ? 1 : 0, structuredClone(edited));
      const updated = record(edited, draft);
      if (previous) updated.data.SourceName = draft.childNodes[index].data.SourceName;
      draft.childNodes.splice(index, previous ? 1 : 0, updated);
      calc.remove();
    });
  }
  button(cube, cubeId + ';btnTuneCase', () => {
    draft = { childNodes: [] };
    draft.childNodes = structuredClone(facts).map(fact => record(fact, draft));
    tune = addElement(document.body, 'div', { tid: tuneId, className: 'x-window' });
    if (maskOnTune) addElement(cube, 'div', { className: 'x-mask x-border-box' });
    addElement(tune, 'div', { tid: tuneId + ';pnlCases', ext: {
      getStore: () => store, getSelectionModel: () => ({
        select: row => { selected = row; }, getSelection: () => [selected],
      }),
      fireEvent(event, row, enabled) { assert.equal(event, 'checkchange'); row.leaf.checked = enabled; },
    } });
    button(tune, tuneId + ';btnUp', () => {
      const rows = selected.parentNode.childNodes;
      const index = rows.indexOf(selected);
      assert.ok(index > 0);
      rows.splice(index - 1, 0, rows.splice(index, 1)[0]);
    });
    button(tune, tuneId + ';btnAddCalc', () => editor());
    button(tune, tuneId + ';btnEditCalc', () => editor(selected.fact));
    button(tune, tuneId + ';btnDelete', () => {
      const name = selected.fact.name;
      const remove = () => {
        draft.childNodes = draft.childNodes.filter(row => row !== selected);
        facts = facts.filter(fact => fact.name !== name || (fact.formula === null) !== (selected.fact.formula === null));
        if (name === 'Amount') cache.CaseFilter = null;
        cancel.className = 'x-btn-disabled';
      };
      if (name === 'Amount') message(deleteMessageTid, 'При удалении обычного факта произойдут следующие изменения состояния Куба: • станет неактивным зависимый от него другой вычисляемый факт Продолжить действие?', { yes: remove, no() {} });
      else remove();
    });
    cancel = button(tune, tuneId + ';btnCancel', () => tune.remove());
    button(tune, tuneId + ';btnApply', () => {
      applies++;
      facts = draft.childNodes.map(row => ({ ...row.fact, aggs: row.childNodes.map(group => ({
        index: group.agg.index, leaves: group.childNodes.map(({ leaf }) => leaf),
      })) }));
      render();
      tune.remove();
      if (loseApplyReply) throw Error('Apply reply lost');
    });
  });
  render();
  let time = Date.now(), opId = 0;
  let transientMask;
  class Clock extends Date { static now() { return time; } }
  const page = {
    evaluate: async code => structuredClone(await runInNewContext(code, { ...f.globals, Date: Clock })),
    waitForTimeout: async ms => {
      time += ms;
      transientMask?.remove();
      transientMask = undefined;
    },
    mouse: { click: async (x, y) => document.elementFromPoint(x, y).activate() },
  };
  const runtime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace, pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, { Date: Clock })(page),
  });
  return { facts: () => facts, applies: () => applies, additions: () => additions, proof: () => prepReceipt.cubeProof?.result,
    tuneOpen: () => tune?.isConnected ?? false,
    setGrid: properties => Object.assign(grid, properties),
    setHeaderCounts(rows, columns) {
      base.FPivotDataSource = {
        RowHeaderStore: { ItemsCount: rows },
        ColHeaderStore: { ItemsCount: columns },
      };
    },
    mask({ transient = false } = {}) {
      const mask = addElement(document.body, 'div', { className: 'x-mask x-border-box' });
      if (transient) transientMask = mask;
    },
    run: settings => runtime.runStudioOp(findStudioOp('dock_visualizer_cube_measures'), {
      operation_id: 'measures-' + (++opId), document_id, workflow_id: workflow_ref.workflow_id, node_id: node.FGuid,
      output_port: 'Output_Data-0', return_to_scenario: false, ...settings,
    }),
  };
}

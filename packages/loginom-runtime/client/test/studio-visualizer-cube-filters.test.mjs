import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createStudioFixture } from './support/studio-fixture.mjs';

test('cube filter preparation validates fact parameter ranges before opening Studio', async () => {
  const { prepareCubeFilters } = await import('../lib/studio-ops/visualizer-cube-filters.mjs');
  const { workspaceContext } = createStudioFixture();
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const request = {
    operation_id: 'filter-test', document_id, workflow_id: workflow_ref.workflow_id,
    node_id: 'node', output_port: 'Output_Data-0', action: 'fact_filter',
    dimension: 'Region', fact: 'Amount', agg: 1,
  };
  for (const parameters of [
    { relation: 'between', min: 8, max: 2 },
    { relation: 'top_n', top_n: -1 },
    { relation: 'bottom_n', top_n: 2 ** 31 },
    { relation: 'share_percent', share_percent: 101 },
    { relation: 'eq', value: '' },
  ]) assert.throws(() => prepareCubeFilters({ ...request, ...parameters }, workspaceContext), /CUBE_FILTER_INVALID/);
  const prepared = prepareCubeFilters({ ...request, relation: 'eq', value: 0 }, workspaceContext);
  assert.equal(prepared.parameters.value, 0);
  assert.equal(prepared.parameters.return_to_scenario, true);
});

test('both ranking relations accept a zero threshold in the schema and preparation', async () => {
  const { CUBE_FILTERS_TOOL, prepareCubeFilters } = await import('../lib/studio-ops/visualizer-cube-filters.mjs');
  const { workspaceContext } = createStudioFixture();
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  for (const relation of ['top_n', 'bottom_n']) {
    const prepared = prepareCubeFilters({
      operation_id: 'filter-zero', document_id, workflow_id: workflow_ref.workflow_id,
      node_id: 'node', output_port: 'Output_Data-0', action: 'fact_filter',
      dimension: 'Region', fact: 'Amount', agg: 1, relation, top_n: 0,
    }, workspaceContext);
    assert.equal(prepared.parameters.top_n, 0);
  }
  assert.equal(CUBE_FILTERS_TOOL.inputSchema.properties.top_n.minimum, 0);
});

test('member search and paging include rows beyond the rendered buffer', async () => {
  const { cubeMemberWindow } = await import('../lib/studio-ops/visualizer-cube-filters-helpers.mjs');
  const items = Array.from({ length: 50_001 }, (_, index) => ({
    index, label: index % 25_000 === 0 ? 'Match' : String(index), value: index, checked: true,
  }));
  const q = { search: 'match', offset: 49_999, limit: 50 };
  const page = cubeMemberWindow(items, { ...q, search_step: 'next' }, 25_000);
  assert.equal(page.match.index, 50_000);
  assert.deepEqual(page.items.map(({ value }) => value), [49_999, 50_000]);
  assert.equal(page.items_truncated, true);
  assert.equal(page.search_matches, 3);
  assert.equal(cubeMemberWindow(items, { ...q, search_step: 'prev' }, 25_000).match.index, 0);
});

test('Cube inventory includes an active filter on a removed dimension and omits unused free fields', async () => {
  const { cubeFilterInventory } = await import('../lib/studio-ops/visualizer-cube-filters-browser.mjs');
  const dim = (name, enabled, usable) => ({
    get_Name: async () => name, get_SourceName: async () => name, get_DisplayName: async () => name,
    get_FilterEnabled: async () => enabled, get_FilterUsable: async () => usable,
  });
  const list = (...items) => ({
    get_Count: async () => items.length, getItem: async i => items[i],
  });
  const cache = {
    RowsDimensions: list(dim('Region', false, true)),
    ColsDimensions: list(),
    FreeDimensions: list(dim('Shop', true, true), dim('Hidden', true, false), dim('Unused', false, false)),
  };
  const out = await cubeFilterInventory(cache, (condition, message) => assert.ok(condition, message));
  assert.deepEqual(out.map(({ name, axis, enabled, hidden }) => ({ name, axis, enabled, hidden })), [
    { name: 'Region', axis: 'rows', enabled: false, hidden: false },
    { name: 'Shop', axis: 'filters', enabled: true, hidden: false },
    { name: 'Hidden', axis: 'filters', enabled: true, hidden: true },
  ]);
});

test('batch selection preserves typed member identities and rejects unresolved values atomically', async () => {
  const { cubeValueChecks } = await import('../lib/studio-ops/visualizer-cube-filters-helpers.mjs');
  const items = [null, '', '0', 0, false].map(value => ({ value, checked: false }));
  assert.deepEqual(cubeValueChecks(items, { set_values: [null, '0', false], include_values: [0] }), {
    checks: [true, false, true, true, true],
  });
  assert.deepEqual(cubeValueChecks(items, { set_values: [null, 'missing'] }), {
    refusal: 'CUBE_FILTER_VALUE_NOT_FOUND',
  });
  assert.ok(items.every(item => !item.checked));
});

test('Cube filters are available through the local Studio action registry', async () => {
  const { findStudioOp } = await import('../lib/studio-ops/registry.mjs');
  const op = findStudioOp('dock_visualizer_cube_filters');
  assert.equal(op?.action.action_key, 'visualizer.cube_filters');
  assert.equal(typeof op.browserCode, 'function');
});

test('Dock retries the bound Cube target after a transient mask', async () => {
  const ui = await filterCube();
  const mask = ui.addMask();
  ui.onNextWait(() => mask.remove());

  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(mask.isConnected, false);
});

test('Dock refuses a persistently masked Cube target without entering node selection', async () => {
  const ui = await filterCube();
  ui.addMask();
  const start = ui.now();

  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'VISUALIZER_PREFLIGHT');
  assert.match(result.error.message, /stage=target\)/);
  assert.equal(result.effect_possible, false);
  assert.equal(ui.now() - start, 2000);
});

test('Dock reads buffered members, confirms applied marks and steps a single selection', async () => {
  const ui = await filterCube();
  const read = await ui.run({ action: 'read', dimension: 'Region', search: 'ou', limit: 1 });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.equal(read.output.values.match.value, 'South');
  assert.equal(read.output.values.items_truncated, true);
  assert.equal(read.output.dimensions[0].checked_count, 2);

  const invalid = await ui.run({ action: 'dimension_values', dimension: 'Region', set_values: ['Absent'] });
  assert.equal(invalid.status, 'NOT_APPLIED', JSON.stringify(invalid.error));
  assert.equal(invalid.error.code, 'CUBE_FILTER_VALUE_NOT_FOUND');

  const one = await ui.run({ action: 'dimension_values', dimension: 'Region', set_values: ['North'], policy: 'exclude' });
  assert.equal(one.status, 'SUCCEEDED', JSON.stringify(one.error));
  assert.equal(one.output.dimensions[0].checked_count, 1);
  assert.equal(one.output.dimensions[0].policy, 'exclude');
  assert.equal(one.output.matrix.cells[0][0].numeric_value, 72);
  assert.equal(one.output.package_saved, false);

  const single = await ui.run({ action: 'dimension_values', dimension: 'Region', mode: 'single', set_values: ['South'], loop: false });
  assert.equal(single.status, 'SUCCEEDED', JSON.stringify(single.error));
  assert.equal(single.output.dimensions[0].selected_index, 1);
  const boundary = await ui.run({ action: 'dimension_step', dimension: 'Region', direction: 'next' });
  assert.equal(boundary.status, 'SUCCEEDED', JSON.stringify(boundary.error));
  assert.equal(boundary.output.steps_moved, 0);
  const wrap = await ui.run({ action: 'dimension_step', dimension: 'Region', direction: 'next', loop: true });
  assert.equal(wrap.status, 'SUCCEEDED', JSON.stringify(wrap.error));
  assert.equal(wrap.output.steps_moved, 1);
  assert.equal(wrap.output.matrix.cells[0][0].numeric_value, 72);
});

test('Dock applies a hidden fact filter with the initially disabled facts grid and verifies clearing it', async () => {
  const ui = await filterCube();
  const apply = await ui.run({ action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'lt', value: 10 });
  assert.equal(apply.status, 'SUCCEEDED', JSON.stringify(apply.error));
  assert.equal(apply.output.hidden_fact_filter, true);
  assert.equal(apply.output.fact_filter.value, 10);
  assert.equal(apply.output.matrix.cells[0][0].numeric_value, 8);
  const clear = await ui.run({ action: 'fact_filter', clear: true, return_to_scenario: true });
  assert.equal(clear.status, 'SUCCEEDED', JSON.stringify(clear.error));
  assert.equal(clear.output.hidden_fact_filter, false);
  assert.equal(clear.output.fact_filter.enabled, false);
  assert.equal(clear.output.matrix.cells[0][0].numeric_value, 80);
  assert.equal(clear.output.returned_to_scenario, true);
  assert.equal(clear.output.package_saved, false);
});

test('Dock confirms an empty slice after a case-sensitive dimension mask and can restore it', async () => {
  const ui = await filterCube();
  const mask = await ui.run({ action: 'dimension_mask', dimension: 'Region', pattern: 'south',
    condition: 'starts_with', mask_action: 'check', case_sensitive: true, apply: true });
  assert.equal(mask.status, 'SUCCEEDED', JSON.stringify(mask.error));
  assert.deepEqual(mask.output.mask, { applied: true, checked_count: 0, total: 2 });
  assert.partialDeepStrictEqual(mask.output, {
    dimensions: [{ name: 'Region', enabled: true, checked_count: 0 }],
    fact_filter: { enabled: false }, hidden_fact_filter: false,
    matrix: { rows_total: 0, cols_total: 0, cells: [] },
  });

  const read = await ui.run({ action: 'read', dimension: 'Region' });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.deepEqual(read.output.matrix, mask.output.matrix);
  assert.equal(read.output.values.items.filter(item => item.checked).length, 0);

  const restore = await ui.run({ action: 'dimension_values', dimension: 'Region', select_all: true });
  assert.equal(restore.status, 'SUCCEEDED', JSON.stringify(restore.error));
  assert.equal(restore.output.dimensions[0].checked_count, 2);
  assert.equal(restore.output.matrix.cells[0][0].numeric_value, 80);
});

test('Dock confirms an empty slice and the active fact filter when no groups match', async () => {
  const ui = await filterCube();
  const apply = await ui.run({ action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'lt', value: 8 });
  assert.equal(apply.status, 'SUCCEEDED', JSON.stringify(apply.error));
  assert.partialDeepStrictEqual(apply.output, {
    dimensions: [{ name: 'Region', enabled: false, checked_count: 2 }],
    fact_filter: {
      enabled: true, dimension: { name: 'Region' }, fact: { name: 'Amount' },
      cube_function: { display_function_type: 0 }, relation: 3, value: 8,
    },
    hidden_fact_filter: true, matrix: { rows_total: 0, cols_total: 0, cells: [] },
  });

  const clear = await ui.run({ action: 'fact_filter', clear: true });
  assert.equal(clear.status, 'SUCCEEDED', JSON.stringify(clear.error));
  assert.equal(clear.output.fact_filter.enabled, false);
  assert.equal(clear.output.matrix.cells[0][0].numeric_value, 80);
});

test('Dock reads and applies dimension filters with the Cube pause mask visible', async () => {
  const ui = await filterCube({ paused: true });
  const read = await ui.run({ action: 'read', dimension: 'Region' });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.equal(read.output.values.total, 2);

  const applied = await ui.run({ action: 'dimension_values', dimension: 'Region', set_values: ['North'] });
  assert.equal(applied.status, 'SUCCEEDED', JSON.stringify(applied.error));
  assert.equal(applied.output.dimensions[0].checked_count, 1);
  assert.equal(applied.output.auto_calculate, false);
  assert.ok(applied.output.warnings.includes('cube_calculation_suspended'));
  assert.equal(applied.output.matrix.cells[0][0].numeric_value, 80);
});

test('Dock applies and verifies a fact filter with the Cube pause mask visible', async () => {
  const ui = await filterCube({ paused: true });
  const result = await ui.run({ action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'lt', value: 10 });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.fact_filter.enabled, true);
  assert.equal(result.output.fact_filter.value, 10);
  assert.equal(result.output.auto_calculate, false);
  assert.equal(result.output.matrix.cells[0][0].numeric_value, 80);
});

test('Dock blocks a foreign editor mask even when the Cube is paused', async () => {
  const ui = await filterCube({ paused: true, foreignEditorMask: true });
  const result = await ui.run({ action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'lt', value: 10 });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.match(result.error.message, /stage=editor\)/);
  assert.equal(result.effect_possible, false);
});

test('Dock refuses to apply a fact filter while the disabled facts grid shows a loading mask', async () => {
  const ui = await filterCube({ factMaskClass: 'x-mask x-mask-msg', factMaskText: 'Loading…' });
  const apply = await ui.run({ action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'lt', value: 10 });
  assert.equal(apply.status, 'AMBIGUOUS');
  assert.equal(apply.error.code, 'CUBE_RESULT_UNCONFIRMED');
  assert.match(apply.error.message, /stage=editor/);
});

test('Dock reads and selects missing and literal <null> members independently', async () => {
  const ui = await filterCube({ names: ['<null>', '<null>'], values: [null, '<null>'] });
  const dimension = 'Region';
  const read = () => ui.run({ action: 'read', dimension });
  const initial = await read();
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));
  assert.deepEqual(initial.output.values.items.map(item => item.value), [null, '<null>']);

  for (const value of [null, '<null>']) {
    const update = await ui.run({ action: 'dimension_values', dimension, set_values: [value] });
    assert.equal(update.status, 'SUCCEEDED', JSON.stringify(update.error));
    const selected = (await read()).output.values.items.filter(item => item.checked);
    assert.deepEqual(selected.map(item => item.value), [value]);
  }
});

test('single selection uses typed values even when captions coincide', async () => {
  const action = { action: 'dimension_values', dimension: 'Region', mode: 'single' };
  const strings = await filterCube({ names: [null, ''] });
  const blank = await strings.run({ ...action, set_values: [''] });
  assert.equal(blank.status, 'SUCCEEDED', JSON.stringify(blank.error));
  assert.equal(blank.output.dimensions[0].selected_index, 1);
});

test('single and combined reject a string caption for a numeric member', async () => {
  const numbers = await filterCube({ names: ['0', '1'], values: [0, 1], dataType: 1 });
  for (const mode of ['single', 'combined']) {
    const request = { action: 'dimension_values', dimension: 'Region', mode };
    const rejected = await numbers.run({ ...request, set_values: ['0'] });
    assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected.error));
    assert.equal(rejected.error.code, 'CUBE_FILTER_VALUE_NOT_FOUND');
    const selected = await numbers.run({ ...request, set_values: [0] });
    assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
    assert.equal(selected.output.dimensions[0].selected_index, 0);
  }
});

test('a clipboard refusal before writing reports NOT_APPLIED', async () => {
  const ui = await filterCube({ secureClipboard: false });
  for (const action of ['read', 'dimension_values']) {
    const result = await ui.run({ action, dimension: 'Region', copy_selected: true });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'CUBE_FILTER_INVALID');
    assert.equal(ui.getClipboard(), '');
  }
});

test('clipboard write failure and refusal after applying marks remain ambiguous', async () => {
  const request = { dimension: 'Region', copy_selected: true };
  const failedWrite = await filterCube({ clipboardWriteFails: true });
  const copy = await failedWrite.run({ ...request, action: 'read' });
  assert.equal(copy.status, 'AMBIGUOUS');
  assert.equal(copy.error.code, 'CUBE_RESULT_UNCONFIRMED');
  const refused = await filterCube({ secureClipboard: false });
  const change = await refused.run({ ...request, action: 'dimension_values', set_values: ['North'] });
  assert.equal(change.status, 'AMBIGUOUS');
  assert.equal(change.error.code, 'CUBE_RESULT_UNCONFIRMED');
});

test('Dock confirms a share filter read back as float32', async () => {
  const ui = await filterCube();
  const fact = { action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0 };
  const initial = await ui.run({ ...fact, relation: 'lt', value: 10 });
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));

  const request = { ...fact, relation: 'share_percent', share_percent: 20 };
  const change = await ui.run(request);
  assert.equal(change.status, 'SUCCEEDED', JSON.stringify(change.error));
  assert.equal(change.output.fact_filter.part_of_total, Math.fround(0.2));
  assert.equal(change.effect_possible, true);

  const repeat = await ui.run(request);
  assert.equal(repeat.status, 'SUCCEEDED', JSON.stringify(repeat.error));
  assert.equal(repeat.effect_possible, false);
});

for (const [relation, operand, before, after, output, expected] of [
  ['share_percent', 'share_percent', 20, 35, 'part_of_total', Math.fround(0.35)],
  ['top_n', 'top_n', 2, 3, 'top_bottom_n', 3],
]) {
  test(`Dock updates ${relation} after returning to the scenario`, async () => {
    const ui = await filterCube();
    const request = {
      action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation, return_to_scenario: true,
    };
    const initial = await ui.run({ ...request, [operand]: before });
    assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));
    assert.equal(initial.output.returned_to_scenario, true);

    const change = await ui.run({ ...request, [operand]: after });
    assert.equal(change.status, 'SUCCEEDED', JSON.stringify(change.error));
    assert.equal(change.effect_possible, true);
    assert.equal(change.output.fact_filter[output], expected);
    assert.equal(change.output.returned_to_scenario, true);
  });
}

test('Dock refuses a share percentage that Studio rounds to two decimal places', async () => {
  const ui = await filterCube();
  const request = { action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'share_percent' };
  const initial = await ui.run({ ...request, share_percent: 20 });
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));
  assert.equal(initial.output.fact_filter.part_of_total, Math.fround(0.2));

  const change = await ui.run({ ...request, share_percent: 20.000005 });
  assert.equal(change.status, 'NOT_APPLIED', JSON.stringify(change.error));
  assert.equal(change.error.code, 'CUBE_FILTER_INVALID');
  assert.match(change.error.message, /stage=edit_fact\)/);
  assert.equal(change.effect_possible, false);
  assert.equal((await ui.run({ action: 'read' })).output.fact_filter.part_of_total, Math.fround(0.2));
});

test('Dock refuses a replacement value when the reopened field is invalid', async () => {
  const ui = await filterCube({ isShareValid: value => value !== 35 });
  const request = {
    action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0,
    relation: 'share_percent', return_to_scenario: true,
  };
  const initial = await ui.run({ ...request, share_percent: 20 });
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));

  const change = await ui.run({ ...request, share_percent: 35 });
  assert.equal(change.status, 'NOT_APPLIED', JSON.stringify(change.error));
  assert.equal(change.error.code, 'CUBE_FILTER_INVALID');
  assert.match(change.error.message, /stage=edit_fact\)/);
  assert.equal(change.effect_possible, false);
  assert.equal((await ui.run({ action: 'read' })).output.fact_filter.part_of_total, Math.fround(0.2));
});

test('Dock refuses to confirm a different share read back from Studio', async () => {
  const ui = await filterCube({ readPartOfTotal: () => Math.fround(0.2001) });
  const result = await ui.run({
    action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'share_percent', share_percent: 20,
  });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'CUBE_RESULT_UNCONFIRMED');
});

test('Dock changes a string fact filter to a distinct date-like string', async () => {
  const ui = await filterCube();
  const request = { action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'eq' };
  const initial = await ui.run({ ...request, value: '2026-01-01T00:00:00.000Z' });
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));

  const change = await ui.run({ ...request, value: '2026-01-01' });
  assert.equal(change.status, 'SUCCEEDED', JSON.stringify(change.error));
  assert.equal(change.output.fact_filter.value, '2026-01-01');
  assert.equal(change.effect_possible, true);
});

test('Dock matches an equivalent date without reapplying a Date fact filter', async () => {
  const ui = await filterCube({ dateFact: true });
  const request = { action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'eq' };
  const initial = await ui.run({ ...request, value: '2026-01-01' });
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));
  assert.equal(initial.output.fact_filter.value, '2026-01-01T00:00:00.000Z');
  assert.equal(initial.effect_possible, true);

  const equivalent = await ui.run({ ...request, value: '2026-01-01T00:00:00Z' });
  assert.equal(equivalent.status, 'SUCCEEDED', JSON.stringify(equivalent.error));
  assert.equal(equivalent.output.fact_filter.value, '2026-01-01T00:00:00.000Z');
  assert.equal(equivalent.effect_possible, false);
});

test('Dock refuses an invalid fact date before sending it to the editor', async () => {
  const ui = await filterCube({ dateFact: true });
  const request = { action: 'fact_filter', dimension: 'Region', fact: 'Amount', agg: 0, relation: 'eq' };
  const bad = await ui.run({ ...request, value: 'not-a-date' });
  assert.equal(bad.status, 'NOT_APPLIED', JSON.stringify(bad.error));
  assert.equal(bad.error.code, 'CUBE_FILTER_INVALID');
  const good = await ui.run({ ...request, value: '2025-01-01T00:00:00.000Z' });
  assert.equal(good.status, 'SUCCEEDED', JSON.stringify(good.error));
  assert.equal(good.output.fact_filter.value, '2025-01-01T00:00:00.000Z');
});

test('an invalid date from Studio has a Cube read-back error', async () => {
  const { cubeFilterScalar } = await import('../lib/studio-ops/visualizer-cube-filters-helpers.mjs');
  assert.throws(() => cubeFilterScalar(new Date('not-a-date')), { message: 'CUBE_RESULT_UNCONFIRMED' });
});

async function filterCube({
  factMaskClass = 'x-mask x-border-box', factMaskText = '', names = ['North', 'South'], values = names, dataType = 5,
  secureClipboard = true, clipboardWriteFails = false, dateFact = false, paused = false, foreignEditorMask = false,
  readPartOfTotal = Math.fround, isShareValid = () => true,
} = {}) {
  const { createActionRuntime } = await import('../lib/executor.mjs');
  const { findStudioOp } = await import('../lib/studio-ops/registry.mjs');
  const ui = createStudioFixture();
  const { controller, document, globals, workflow, workspaceContext, prepReceipt, addElement } = ui;
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const { prefix } = workflow_ref;
  const view = '22222222-2222-2222-2222-222222222222';
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const port = { FGuid: '11111111-1111-1111-1111-111111111111', parent: node, data: { Socket: socket },
    FCell: { parent: node.FCell } };
  node.FPorts = [{ FCollection: [port] }];
  prepReceipt.cubeTarget = { node, output: port, socket, outputTid: prefix + ';Graph;Source;Output_Data-0' };
  const dom = el => ({ el: { dom: el } });
  const scenario = controller.FController;
  const graph = addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  graph.style.display = 'none';
  scenario.FDiagram = { FmxGraph: { container: graph } };
  const viewsTid = prefix + ';ViewsForm';
  const root = addElement(document.body, 'div', { tid: viewsTid });
  const portPanel = dom(addElement(root, 'div', { tid: viewsTid + ';cntPorts;' + port.FGuid }));
  const cubeTid = viewsTid + ';CubeView';
  const cube = addElement(root, 'div', { tid: cubeTid });
  if (paused) {
    const pivot = addElement(cube, 'div', {
      tid: cubeTid + ';cmpPivotGrid', className: 'bg-viewers-cube-monochrome x-item-disabled',
    });
    addElement(pivot, 'div', { className: 'x-mask x-border-box' });
  }
  let serial = 0;
  const button = (parent, tid, click, ext = {}) => {
    const el = addElement(parent, 'button', { tid, ext });
    el.rect = { x: 180 + serial++ * 24, y: 120, width: 20, height: 24 };
    el.activate = click;
    return el;
  };
  const crumbTid = prefix + ';workflow-crumb';
  workflow_ref.navigation_path = [{ tid: crumbTid }];
  button(document.body, crumbTid, () => {
    root.style.display = 'none';
    graph.style.display = '';
    controller.Node.data.node = workflow;
    controller.FController = scenario;
  }, { _node: { data: { node: workflow } } });

  const show = el => { el.style.display = ''; };
  const hide = el => { el.style.display = 'none'; };
  const rpc = fields => Object.fromEntries(Object.entries(fields).map(([field, value]) => [
    'get_' + field, typeof value === 'function' ? value : async () => value,
  ]));
  let applied = names.map(() => true), draft = [...applied], mode = 0, exclusive = false, loop = false, selected = 0;
  let activeFact = false, relation = 3, operand = 0;
  let partOfTotal = 0, topBottomN = 0;
  const included = i => mode === 0 ? applied[i] : i === selected;
  const amounts = [72, 8];
  const retained = i => included(i) && (!activeFact || amounts[i] < operand);
  const cells = () => [[amounts.reduce((sum, amount, i) => sum + amount * retained(i), 0)]];
  const empty = () => !paused && !names.some((_, i) => retained(i));
  const pausedCells = paused ? cells() : null;
  const matrix = {
    get FRowHeadersRaw() { return empty() ? [] : [[{ Caption: 'Total' }]]; },
    get FColHeadersRaw() {
      return empty() ? [] : [[{ Caption: 'Amount',
        CaseNode: { CaseName: 'Amount', DisplayFunctionType: 1, Type: 0 } }]];
    },
    FRowTotalIdx: [true], FColTotalIdx: [true],
    get FCellRawData() { return empty() ? null : pausedCells ?? cells(); },
  };
  const records = items => ({ get_Count: async () => items.length, getItem: async i => items[i] });
  const maskCalls = [];
  let clipboard = '', writeResult;
  const list = {
    get_Count: async () => mode === 2 ? draft.filter(Boolean).length : names.length,
    get_ChangedCount: async () => draft.filter((value, i) => value !== applied[i]).length,
    CheckAll: async () => { draft = names.map(() => true); },
    UncheckAll: async () => { draft = names.map(() => false); },
    ReverseCheckAll: async () => { draft = draft.map(value => !value); },
    SetUsableConditional: async (text, relation, action, sensitive) => {
      maskCalls.push([text, relation, action, sensitive]);
      const pattern = sensitive ? text : text.toLowerCase();
      draft = draft.map((check, i) => {
        const name = sensitive ? names[i] : names[i].toLowerCase();
        const matches = [name.includes(pattern), name === pattern, name.startsWith(pattern), name.endsWith(pattern)];
        const match = matches[relation >> 1] !== Boolean(relation & 1);
        return [check || match, check && !match, match, !match][action];
      });
    },
    AcquireClipboardOperation: async () => {
      let text = '';
      return {
        WriteNext: async chunk => { text += chunk; return true; },
        EndOperation: async (_, abort) => {
          assert.equal(abort, false);
          let rejected = 0;
          for (const value of text.split('\n')) {
            const index = names.indexOf(value);
            if (index >= 0 && typeof values[index] === 'string') draft[index] = !exclusive;
            else rejected++;
          }
          writeResult = { RejectedCount: rejected, UnrecognizedCount: 0 };
        },
      };
    },
    get_ClipboardWriteResult: async () => writeResult,
  };
  const dim = rpc({
    Name: 'Region', SourceName: 'Region', DisplayName: 'Region', FilterUsable: true, Count: names.length,
    FilterEnabled: async () => mode !== 0 || !applied.every(Boolean), AcceptedCount: async () => applied.filter(Boolean).length,
    FilterItemIndex: async () => selected, DataType: dataType, ValueList: list,
    Filter: rpc({ FilterType: async () => mode, Exclusive: async () => exclusive, Rollable: async () => loop }),
    CanMoveFilterForward: async () => loop || selected < 1, CanMoveFilterBackward: async () => loop || selected > 0,
  });
  const amount = rpc({ Name: 'Amount', SourceName: 'Amount', DisplayName: 'Amount', IsCustomCase: false });
  const sum = rpc({
    CubeCase: amount, FunctionType: 0, DisplayFunctionType: 0,
    SubFunctions: records([rpc({ Usable: false })]),
  });
  const cache = {
    FSuspendUpdate: paused,
    RowsDimensions: records([dim]), ColsDimensions: records([]), FreeDimensions: records([]),
    CaseFilter: rpc({
      Enabled: async () => activeFact, Dimension: dim, CubeFunction: sum, FilterRelation: async () => relation,
      Value: async () => operand, TopBottomN: async () => topBottomN,
      PartOfTotal: async () => partOfTotal, Min: null, Max: null,
    }),
  };
  const dfpTid = cubeTid + ';DimensionsFilterPanel';
  const dfp = addElement(cube, 'div', { tid: dfpTid, ext: {} });
  const ctrl = {
    Items: { btnApply: {}, btnExclusive: {}, btnRollable: {}, btnFilterType: { menu: {} } },
    FOwner: { GetDimension: () => dim }, FValueList: list,
    ReadData: async () => names.filter((_, i) => draft[i] !== exclusive).join('\n'),
    OnFilterTypeChange: async (_, item) => { ctrl.FNewState.FilterType = item; },
    OnExclusiveToggle: (_, value) => { ctrl.FNewState.Exclusive = value; },
    OnRollableToggle: (_, value) => { ctrl.FNewState.Rollable = value; },
  };
  globals.Ext.getCmp(dfp.id).Controller = ctrl;
  button(cube, cubeTid + ';tlbRowDimReciever;Region;btnCaption', () => {
    draft = [...applied];
    ctrl.FNewState = { FilterType: mode, Exclusive: exclusive, Rollable: loop, CheckedIndex: selected };
    show(dfp);
  });
  button(cube, cubeTid + ';tlbRowDimReciever;Region;btnForward', () => {});
  button(dfp, dfpTid + ';btnCancel', () => { draft = [...applied]; hide(dfp); });
  button(dfp, dfpTid + ';btnApply', () => {
    mode = ctrl.FNewState.FilterType;
    exclusive = ctrl.FNewState.Exclusive;
    loop = ctrl.FNewState.Rollable;
    selected = ctrl.FNewState.CheckedIndex;
    applied = [...draft];
    hide(dfp);
  });
  hide(dfp);
  globals.isSecureContext = secureClipboard;
  globals.navigator = { clipboard: {
    readText: async () => clipboard,
    writeText: async text => {
      if (clipboardWriteFails) throw Error('Clipboard write failed');
      clipboard = text;
    },
  } };
  globals.Ref = class Ref {};
  globals.bg.LINE_BREAK = '\n';
  globals.bg.TBGClipboardAdapterMode = { camWrite: 1 };
  globals.bg.TBGClipboardFormat = { cfText: 0 };
  globals.bg.TBGDataType = { dtInteger: 1, dtString: 5 };
  globals.bg.TBGCubeDimensionFilterType = {};
  globals.bg.ext = { GetEnumMenuItem: (menu, values, type) => type };
  globals.bg.selectRange = (source, start, stop, selector) => selector;
  globals.bg.selectAsync = async (target, select) => {
    assert.equal(target, list);
    const count = await target.get_Count();
    return read => read({
      Count: count, Items: i => ({
        Index: i, DisplayName: names[i], Value: values[i], get Usable() { return draft[i]; },
        set_Usable: async value => { draft[i] = value; },
      }),
    });
  };

  const cfpTid = cubeTid + ';CasesFilterPanel';
  const panel = addElement(cube, 'div', { tid: cfpTid, className: 'x-window' });
  const factsGrid = addElement(panel, 'div', { tid: cfpTid + ';grdCases', className: 'x-grid' });
  const factMask = addElement(factsGrid, 'div', { className: factMaskClass, text: factMaskText });
  const setFactsDisabled = disabled => {
    if (disabled) {
      factsGrid.classList.add('x-item-disabled');
      show(factMask);
    } else {
      factsGrid.classList.remove('x-item-disabled');
      hide(factMask);
    }
  };
  const disabled = { data: { Index: -1, DisplayName: '(Не фильтровать)' } };
  const region = { data: { Index: 0, SourceName: 'Region', $self: dim } };
  const fact = { data: { Self: sum, DisplayFunctionType: 0, CaseDisplayName: 'Amount' } };
  const apply = { disabled: false };
  const refreshApply = () => {
    cfp.FPreviousValidity = cfp.CheckInputValidity(false);
    apply.disabled = !cfp.FPreviousValidity;
  };
  const factField = (key, normalize, isValid = () => true) => ({
    setValue(value) {
      cfp.FCachedFilter[key] = normalize(value);
      apply.disabled = !cfp.CheckInputValidity(true);
    },
    getValue: () => cfp.FCachedFilter[key],
    isValid: () => isValid(cfp.FCachedFilter[key]),
    fireEvent(event, field, valid) {
      assert.equal(event, 'validitychange');
      assert.equal(field, this);
      assert.equal(valid, this.isValid());
      refreshApply();
    },
  });
  const cfp = {
    FDisabledFilterRecord: disabled, FDimensionStore: ui.makeStore([]), FCaseStore: ui.makeStore([]),
    FCachedFilter: {}, FPreviousValidity: false,
    Items: {
      btnApply: apply, grdDimensions: { setSelection: row => {
        if (cfp.FCachedFilter.Dimension === row) return;
        cfp.FCachedFilter.Dimension = row;
        setFactsDisabled(row === disabled);
        refreshApply();
      } },
      grdCases: { setSelection: row => {
        if (cfp.FCachedFilter.CubeFunction === row) return;
        cfp.FCachedFilter.CubeFunction = row;
        refreshApply();
      } },
      cbbRelation: { getStore: () => ({ findRecord: () => true }),
        setValue: value => {
          if (cfp.FCachedFilter.FilterRelation === value) return;
          cfp.FCachedFilter.FilterRelation = value;
          refreshApply();
        } },
      edtPartOfTotal: factField('PartOfTotal', value => Number(value.toFixed(2)), isShareValid),
      edtTopBottom: factField('TopBottomN', value => value, value => Number.isInteger(value) && value >= 0),
    },
    CheckInputValidity(useCached) {
      if (useCached) return this.FPreviousValidity;
      if (this.FCachedFilter.Dimension === disabled) return true;
      if (this.FCachedFilter.FilterRelation === 2) return this.Items.edtPartOfTotal.isValid();
      if ([0, 1].includes(this.FCachedFilter.FilterRelation)) return this.Items.edtTopBottom.isValid();
      return true;
    },
    ValueEditor: { CurrentEditor: {
      ...factField('Value', value => value),
      isXType: type => dateFact && type === 'datefield',
    } },
  };
  for (const [store, items] of [[cfp.FDimensionStore, [disabled, region]], [cfp.FCaseStore, [fact]]]) {
    store.getData = () => ({ items });
    store.getCount = () => items.length;
    store.getTotalCount = store.getCount;
  }
  button(cube, cubeTid + ';btnFilterCase', () => {
    cfp.FCachedFilter = activeFact ? {
      Dimension: region, CubeFunction: fact, FilterRelation: relation, Value: operand,
      PartOfTotal: Number((partOfTotal * 100).toFixed(2)), TopBottomN: topBottomN,
    } : { PartOfTotal: 0, TopBottomN: 0 };
    cfp.FPreviousValidity = false;
    apply.disabled = true;
    setFactsDisabled(!activeFact);
    show(panel);
    if (foreignEditorMask) addElement(cube, 'div', { className: 'x-mask x-border-box' });
  });
  const closeFactPanel = () => {
    hide(factMask);
    hide(panel);
  };
  button(panel, cfpTid + ';btnApply', () => {
    assert.equal(apply.disabled, false);
    activeFact = cfp.FCachedFilter.Dimension !== disabled;
    if (activeFact) {
      relation = cfp.FCachedFilter.FilterRelation;
      operand = cfp.FCachedFilter.Value;
      if (relation === 2) partOfTotal = readPartOfTotal(cfp.FCachedFilter.PartOfTotal / 100);
      if (relation === 0 || relation === 1) topBottomN = cfp.FCachedFilter.TopBottomN;
    }
    closeFactPanel();
  });
  button(panel, cfpTid + ';btnCancel', closeFactPanel);
  closeFactPanel();
  class CubeView {}
  class ViewsForm {}
  class CubeViewVendor {}
  const base = Object.assign(new CubeView(), {
    FView: dom(cube), FStatus: 4, FCachedCubeView: cache, FPivotGrid: matrix, FCasesFilterPanel: cfp,
    FDDController: { OnMoveFilterForward: async () => { selected = (selected + 1) % names.length; } },
  });
  const visualizers = Object.assign(new ViewsForm(), {
    FView: dom(root), FModelNode: node.data, FActiveViewGuid: view,
    FPortList: { [port.FGuid]: { Type: 0, Panel: portPanel } },
    FViewDescList: { [view]: { PortPanel: portPanel, Vendor: new CubeViewVendor(), BaseView: base } },
  });
  let time = Date.now(), opId = 0, onNextWait;
  class Clock extends Date { static now() { return time; } }
  const page = {
    evaluate: async code => structuredClone(await runInNewContext(code, { ...globals, Date: Clock })),
    waitForTimeout: async ms => {
      time += ms;
      const callback = onNextWait;
      onNextWait = undefined;
      callback?.();
    },
    context: () => ({ grantPermissions: async () => {} }),
    mouse: { click: async (x, y) => document.elementFromPoint(x, y).activate() },
  };
  const runtime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace, pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, { Date: Clock })(page),
  });
  const addMask = () => addElement(document.body, 'div', { className: 'x-mask x-border-box' });
  return { maskCalls, addMask, now: () => time, onNextWait: callback => { onNextWait = callback; },
    getClipboard: () => clipboard, setClipboard: value => { clipboard = value; }, run: patch => {
    root.style.display = '';
    graph.style.display = 'none';
    controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
    controller.FController = visualizers;
    return runtime.runStudioOp(findStudioOp('dock_visualizer_cube_filters'), {
      operation_id: 'filter-' + (++opId), document_id, workflow_id: workflow_ref.workflow_id, node_id: node.FGuid,
      output_port: 'Output_Data-0', return_to_scenario: false, ...patch,
    });
  } };
}

test('mask preview returns up to 100 typed checked members and leaves the active filter intact', async () => {
  const values = [null, ...Array.from({ length: 101 }, (_, index) => index)];
  const names = values.map(value => value === null ? '<null>' : String(value));
  const ui = await filterCube({ names, values, dataType: 1 });
  await ui.run({ action: 'dimension_values', dimension: 'Region', set_values: [0] });
  const result = await ui.run({ action: 'dimension_mask', dimension: 'Region', pattern: 'absent',
    condition: 'not_equals', mask_action: 'check', apply: false });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.mask, {
    applied: false, checked_count: 102, total: 102, checked_items_truncated: true,
    checked_items: values.slice(0, 100).map((value, index) => ({
      index, label: names[index], value, is_null: value === null,
    })),
  });
  const read = await ui.run({ action: 'read', dimension: 'Region' });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
  assert.deepEqual(read.output.values.items.filter(item => item.checked).map(item => item.value), [0]);
});

test('mask preview and application use the native 8×4 relation and action enums', async () => {
  const ui = await filterCube();
  const conditions = [
    ['contains', 0], ['not_contains', 1], ['equals', 2], ['not_equals', 3],
    ['starts_with', 4], ['not_starts_with', 5], ['ends_with', 6], ['not_ends_with', 7],
  ];
  const actions = [['add', 0], ['remove', 1], ['check', 2], ['uncheck', 3]];
  const args = { action: 'dimension_mask', dimension: 'Region', pattern: 'nOrTh', case_sensitive: true };
  for (const [condition, relation] of conditions) {
    for (const [mask_action, action] of actions) {
      const result = await ui.run({ ...args, condition, mask_action, apply: false });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(ui.maskCalls.at(-1), ['nOrTh', relation, action, true]);
      assert.equal(result.output.mask.applied, false);
      assert.equal(result.output.matrix.cells[0][0].numeric_value, 80);
    }
  }
  const complement = await ui.run({ ...args, condition: 'equals', mask_action: 'uncheck', case_sensitive: false });
  assert.equal(complement.status, 'SUCCEEDED', JSON.stringify(complement.error));
  assert.equal(complement.output.matrix.cells[0][0].numeric_value, 8);
});

test('native clipboard applies all valid values or discards the entire draft', async () => {
  const ui = await filterCube();
  const action = { action: 'dimension_values', dimension: 'Region' };
  const set = await ui.run({ ...action, set_values: ['North'], copy_selected: true });
  assert.equal(set.status, 'SUCCEEDED', JSON.stringify(set.error));
  assert.equal(ui.getClipboard(), 'North');
  ui.setClipboard('South\nAbsent');
  const rejected = await ui.run({ ...action, paste_values: true });
  assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected.error));
  assert.equal(rejected.error.code, 'CUBE_FILTER_VALUE_NOT_FOUND');
  assert.equal((await ui.run({ action: 'read' })).output.matrix.cells[0][0].numeric_value, 72);
  ui.setClipboard('South');
  const pasted = await ui.run({ ...action, paste_values: true });
  assert.equal(pasted.status, 'SUCCEEDED', JSON.stringify(pasted.error));
  assert.equal(pasted.output.matrix.cells[0][0].numeric_value, 80);
});

test('large typed selections can retain a missing member or a numeric member', async () => {
  const names = ['<null>', ...Array.from({ length: 68 }, (_, index) => String(index))];
  const values = [null, ...Array.from({ length: 68 }, (_, index) => index)];
  for (const value of [null, 0]) {
    const ui = await filterCube({ names, values, dataType: 1 });
    const update = await ui.run({ action: 'dimension_values', dimension: 'Region', set_values: [value] });
    assert.equal(update.status, 'SUCCEEDED', JSON.stringify(update.error));
    const read = await ui.run({ action: 'read', dimension: 'Region' });
    assert.deepEqual(read.output.values.items.filter(item => item.checked).map(item => item.value), [value]);
  }
});

test('the native list reader takes complete range batches outside the rendered window', async () => {
  const { readCubeMembers } = await import('../lib/studio-ops/visualizer-cube-filters-helpers.mjs');
  const count = 50_001;
  const calls = [];
  const list = { Count: count, get_Count: async () => count };
  const bg = {
    selectRange: (source, start, stop) => { calls.push([start, stop]); },
    selectAsync: async (source, select) => {
      select(source);
      return read => read({
        Count: count, Items: i => ({ Index: i, Usable: true, DisplayName: String(i) }),
      });
    },
  };
  const result = await runInNewContext(`(${readCubeMembers})(list, Number)`, { list, bg });
  assert.equal(result.items.length, count);
  assert.equal(result.items.at(-1).value, 50_000);
  assert.equal(calls.length, 25);
  assert.deepEqual(calls.at(-1), [49_152, 50_001]);
});

test('share read-back matches the requested fraction, including 0% and 100%', async () => {
  const { factFilterArguments, cubeFactMatches } = await import('../lib/studio-ops/visualizer-cube-filters-helpers.mjs');
  const request = { dimension: 'Region', fact: 'Amount', agg: 0, relation: 'share_percent' };
  const fact = {
    enabled: true, dimension: { name: 'Region' }, fact: { name: 'Amount' },
    cube_function: { display_function_type: 0 }, relation: 2,
  };
  for (const [share_percent, part_of_total, matches] of [
    [0, null, false],
    [0, 0, true],
    [20, 0.2, true],
    [20, 0.20001, false],
    [33.33, Math.fround(33.33 / 100), true],
    [100, 1, true],
  ]) {
    const q = { ...request, share_percent };
    const state = { fact_filter: { ...fact, part_of_total } };
    assert.equal(cubeFactMatches(state, q, factFilterArguments(q)), matches, `${share_percent}% vs ${part_of_total}`);
  }
});

test('all fact relations use their native IDs and verify only their applicable operands', async () => {
  const { factFilterArguments, cubeFactMatches } = await import('../lib/studio-ops/visualizer-cube-filters-helpers.mjs');
  const variants = [
    ['top_n', { top_n: 1 }, { top_bottom_n: 1 }],
    ['bottom_n', { top_n: 2 }, { top_bottom_n: 2 }],
    ['share_percent', { share_percent: 37.5 }, { part_of_total: 0.375 }],
    ...['lt', 'lte', 'gt', 'gte', 'eq', 'neq'].map(relation => [relation, { value: 0 }, { value: 0 }]),
    ['is_null', {}, {}], ['not_null', {}, {}],
    ['between', { min: -4, max: 0 }, { min: -4, max: 0 }],
    ['not_between', { min: 2, max: 5 }, { min: 2, max: 5 }],
    ['is_true', {}, {}], ['is_false', {}, {}],
  ];
  for (const [id, [relation, fields, native]] of variants.entries()) {
    const q = { dimension: 'Region', fact: 'Amount', agg: 0, relation, ...fields };
    const operands = factFilterArguments(q);
    assert.deepEqual(operands, { relation: id, fields });
    assert.ok(cubeFactMatches({
      fact_filter: { enabled: true, dimension: { name: 'Region' }, fact: { name: 'Amount' },
        cube_function: { display_function_type: 0 }, relation: id, ...native },
    }, q, operands));
  }
});

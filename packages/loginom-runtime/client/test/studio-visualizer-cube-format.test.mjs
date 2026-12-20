import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { studioBrowserRuntime } from '../lib/studio-ops/shared-browser.mjs';
import { createCubeSurface } from '../lib/studio-ops/visualizer-cube-common.mjs';
import { cubeFormatSurface } from '../lib/studio-ops/visualizer-cube-format-browser.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';

const tool = 'dock_visualizer_cube_format';

test('Cube formatting is available through the Dock studio registry', () => {
  assert.equal(findStudioOp(tool)?.tool.name, tool);
});

test('read lists each display and only dimensions on the axes', async () => {
  const ui = activeCube();
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.facts.map(({ fact, agg, display }) => [fact, agg, display]),
    [['Amount', 1, 0], ['Amount', 1, 1]]);
  assert.deepEqual(result.output.dimensions.map(({ name }) => name), ['Period', 'Region', 'Day']);
  assert.equal(result.output.dimensions[1].format_enabled, null);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.returned_to_scenario, true);
  assert.equal(ui.applies(), 0);
});

test('read waits for the first Cube render before clicking Format once', async () => {
  const ui = activeCube({ initialRenderPending: true });
  const result = await ui.run({ action: 'read', view_guid: ui.view, return_to_scenario: false });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.facts.map(({ fact, display }) => [fact, display]), [['Amount', 0], ['Amount', 1]]);
  assert.deepEqual(result.output.dimensions.map(({ name }) => name), ['Period', 'Region', 'Day']);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.returned_to_scenario, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(ui.formatClicks, ['ready']);
  assert.equal(ui.cancels(), 1);
  assert.equal(ui.applies(), 0);
});

test('read opens the format dialog on an initialized Cube with an empty matrix', async () => {
  const ui = activeCube({ emptyMatrix: true });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.dimensions[0].name, 'Period');
  assert.deepEqual(ui.formatClicks, ['ready']);
  assert.equal(ui.cancels(), 1);
  assert.equal(ui.applies(), 0);
});

test('read waits for a temporary mask before resolving the Cube target', async () => {
  const ui = activeCube({ initialMaskMs: 160 });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(ui.elapsed(), 160);
  assert.equal(result.output.facts[0].fact, 'Amount');
});

test('a persistent target mask refuses at preflight before selecting a node', async () => {
  const ui = activeCube({ initialMaskMs: Infinity });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'VISUALIZER_PREFLIGHT');
  assert.match(result.error.message, /stage=target/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.elapsed(), 2000);
});

test('read lists the sole active fact when its global index is 1', async () => {
  const ui = activeCube({ singleFact: true });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.facts.map(({ fact, agg, display }) => [fact, agg, display]),
    [['Amount', 1, 0]]);
  assert.equal(ui.applies(), 0);
});

const amount = { target_type: 'fact', fact: 'Amount', agg: 1, display: 0 };
const period = { target_type: 'dimension', dimension: 'Period' };
const day = { target_type: 'dimension', dimension: 'Day' };
const mask = '-0.0"p";(0.0)"n"';
const invalidMask = '0;0;0;0;0';

test('read opens and closes the format dialog on a paused Cube', async () => {
  const ui = activeCube({ paused: true, initialRenderPending: true });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.facts[0].fact, 'Amount');
  assert.equal(result.output.returned_to_scenario, true);
  assert.deepEqual(ui.formatClicks, ['pending']);
  assert.equal(ui.cancels(), 1);
  assert.equal(ui.applies(), 0);
});

test('the format dialog exposes Apply through the pause mask but blocks a foreign mask', async () => {
  const ui = activeCube({ paused: true });
  assert.deepEqual(await ui.formatApplyPoint(), { x: 320, y: 292 });
  assert.equal(await ui.formatApplyPoint({ foreignMask: true }), null);
  assert.equal(await activeCube().formatApplyPoint({ maskText: 'Loading…' }), null);
});

test('configure refuses before Apply when the paused grid cannot confirm rendering', async () => {
  const ui = activeCube({ paused: true });
  const result = await ui.run({ action: 'configure', targets: [{ ...amount, decimals: 2 }] });
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'CUBE_RESULT_UNCONFIRMED');
  assert.match(result.error.message, /stage=format_render_baseline/);
  assert.equal(ui.applies(), 0);
});

test('format preview evaluates the supplied sample and cancels the draft without Apply', async () => {
  const ui = activeCube({ paused: true });
  const result = await ui.run({ action: 'configure', apply: false, sample_value: 0,
    targets: [{ ...amount, custom_format: mask }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.applied, false);
  assert.equal(result.output.facts[0].custom_format, mask);
  assert.equal(result.output.facts[0].sample_result, '0,0p');
  assert.equal(ui.applies(), 0);
  const live = await ui.run({ action: 'read' });
  assert.equal(live.status, 'SUCCEEDED', live.error?.message);
  assert.equal(live.output.facts[0].custom_format, null);
});

for (const [name, factType] of [['Integer', 4], ['Float', 3]]) {
  test('Russian native preview formats a fractional negative sample for ' + name, async () => {
    const ui = activeCube({ factType, russianSample: true });
    const result = await ui.run({ action: 'configure', apply: false, sample_value: -12.34,
      targets: [{ ...amount, custom_format: mask }] });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.applied, false);
    assert.equal(result.output.facts[0].custom_format, mask);
    assert.equal(result.output.facts[0].sample_result, '(12,3)n');
    assert.equal(ui.applies(), 0);
    const live = await ui.run({ action: 'read' });
    assert.equal(live.status, 'SUCCEEDED', live.error?.message);
    assert.equal(live.output.facts[0].custom_format, null);
  });
}

test('date preview keeps the native Russian example and cancels the draft', async () => {
  const ui = activeCube();
  const result = await ui.run({ action: 'configure', apply: false, sample_value: '07.02.2025',
    targets: [{ ...day, custom_format: 'DD MMMM YYYY' }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.dimensions.find(row => row.name === 'Day').sample_result, '07 февраля 2025');
  assert.equal(result.output.applied, false);
  assert.equal(ui.applies(), 0);
});

test('applied format returns the result for the supplied sample', async () => {
  const ui = activeCube();
  const result = await ui.run({ action: 'configure', sample_value: '0',
    targets: [{ ...amount, custom_format: mask }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.applied, true);
  assert.equal(result.output.facts[0].sample_result, '0,0p');
  assert.equal(ui.applies(), 1);
});

test('batch applies once, rereads both targets and verifies colour from rendered sign', async () => {
  const ui = activeCube();
  const result = await ui.run({ action: 'configure', return_to_scenario: false, targets: [
    { ...amount, custom_format: mask, align: 'center', negative_red: true },
    { ...period, decimals: 2 },
  ] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(ui.applies(), 1);
  assert.equal(result.output.facts[0].custom_format, mask);
  assert.equal(result.output.facts[0].sample_result, '-1234,6p');
  assert.equal(result.output.facts[1].decimals, 0);
  assert.equal(result.output.dimensions[0].decimals, 2);
  assert.deepEqual(result.output.rendered.map(({ text, negative_red }) => [text, negative_red]),
    [['-12,0p', true], ['(12,0)n', false], ['2 025,00', null]]);
  const withoutReset = await ui.run({ action: 'configure', targets: [{ ...amount, decimals: 2 }] });
  assert.equal(withoutReset.status, 'NOT_APPLIED', withoutReset.error?.message);
  assert.equal(withoutReset.error.code, 'CUBE_FORMAT_INVALID');
  assert.equal(ui.applies(), 1);
  const reset = await ui.run({ action: 'configure', targets: [{ ...amount, custom_format: null }] });
  assert.equal(reset.status, 'SUCCEEDED', reset.error?.message);
  assert.equal(reset.output.facts[0].use_custom_format, false);
  assert.equal(reset.output.facts[0].align, 'center');
});

test('scientific notation toggles around changes to grouping and currency', async () => {
  const ui = activeCube({ exponentialFact: true });
  for (const [exponential, thousands_separator, currency] of [[false, true, 'RUB'], [true, false, '']]) {
    const format = { exponential, thousands_separator, currency };
    const result = await ui.run({ action: 'configure', targets: [{ ...amount, ...format }] });
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    const fact = result.output.facts[0];
    assert.deepEqual({
      exponential: fact.exponential, thousands_separator: fact.thousands_separator, currency: fact.currency,
    }, format);
  }
  assert.equal(ui.applies(), 2);
});

test('refuses the whole batch before Apply when any target or format is unavailable', async () => {
  for (const [target, code] of [
    [{ ...amount, display: 88 }, 'CUBE_FORMAT_TARGET_NOT_FOUND'],
    [{ ...amount, display: 1, custom_format: invalidMask }, 'CUBE_FORMAT_INVALID'],
    [{ ...amount, decimals: 1 }, 'CUBE_FORMAT_INVALID'],
    [{ ...period, negative_red: false }, 'CUBE_FORMAT_UNSUPPORTED'],
    [{ ...period, dimension: 'Region', decimals: 1 }, 'CUBE_FORMAT_UNSUPPORTED'],
    [{ ...period, dimension: 'FilterOnly', decimals: 1 }, 'CUBE_FORMAT_DIMENSION_UNAVAILABLE'],
  ]) {
    const ui = activeCube();
    const result = await ui.run({ action: 'configure', targets: [{ ...amount, decimals: 3 }, target] });
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, code);
    assert.equal(result.cleanup_complete, true);
    assert.equal(ui.applies(), 0);
  }
});

test('a mask rejected by the preview RPC is refused before Apply', async () => {
  const ui = activeCube({ rejectMaskOnServer: true });
  const result = await ui.run({ action: 'configure', targets: [{ ...amount, custom_format: invalidMask }] });
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'CUBE_FORMAT_INVALID');
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.applies(), 0);
});

test('read reports no active standard settings for a dimension with an empty custom mask', async () => {
  const ui = activeCube({ emptyDimensionMask: true });
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.dimensions[0].use_custom_format, false);
  assert.equal(result.output.dimensions[0].decimals, null);
  assert.equal(result.output.dimensions[0].thousands_separator, null);
});

for (const custom_format of ['', null]) {
  test(`a dimension with a ${custom_format === null ? 'null' : 'blank'} mask accepts standard settings`, async () => {
    const ui = activeCube({ emptyDimensionMask: true, periodFormat: { custom_format } });
    const result = await ui.run({ action: 'configure', targets: [{ ...period, decimals: 2 }] });
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.dimensions[0].use_custom_format, false);
    assert.equal(result.output.dimensions[0].decimals, 2);
    assert.equal(result.output.dimensions[0].thousands_separator, true);
    assert.equal(result.output.rendered[0].text, '2 025,00');
    assert.equal(ui.applies(), 1);
  });
}

for (const reset of [{ reset_custom_format: true }, { custom_format: null }]) {
  test(`explicit ${Object.keys(reset)[0]} activates standard formatting for an empty dimension mask`, async () => {
    const ui = activeCube({ emptyDimensionMask: true });
    const result = await ui.run({ action: 'configure', targets: [{ ...period, ...reset }] });
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    const { use_custom_format, custom_format, decimals, thousands_separator } = result.output.dimensions[0];
    assert.deepEqual({ use_custom_format, custom_format, decimals, thousands_separator }, {
      use_custom_format: false, custom_format: null, decimals: 2, thousands_separator: true,
    });
    assert.equal(result.output.rendered[0].text, '2 025,00');
    assert.equal(ui.applies(), 1);
  });
}

test('enabling standard formatting clears a disabled dimension’s retained mask', async () => {
  const ui = activeCube({ periodFormat: { format_enabled: false, use_custom_format: true, custom_format: mask } });
  const result = await ui.run({ action: 'configure', targets: [{ ...period, format_enabled: true, decimals: 2 }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  const { format_enabled, use_custom_format, custom_format, decimals } = result.output.dimensions[0];
  assert.deepEqual({ format_enabled, use_custom_format, custom_format, decimals }, {
    format_enabled: true, use_custom_format: false, custom_format: null, decimals: 2,
  });
  assert.equal(result.output.rendered[0].text, '2 025,00');
  assert.equal(ui.applies(), 1);
});

test('an exact date preset is reread and verified on a column header', async () => {
  const ui = activeCube({ regionMask: true });
  const result = await ui.run({ action: 'configure', targets: [
    { ...day, date_format: 'DD MMMM YYYY' },
  ] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.dimensions.find(row => row.name === 'Day').date_format, 'DD MMMM YYYY');
  assert.deepEqual(result.output.rendered, [
    { target_type: 'dimension', name: 'Day', text: '01 января 2025', negative_red: null },
  ]);
});

test('date preset verification waits for the grid to load after reopening', async () => {
  const ui = activeCube({ delayDatePresetsOnReopen: true });
  const date_format = 'DD MMMM YYYY';
  const result = await ui.run({ action: 'configure', targets: [{ ...day, date_format }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.dimensions.find(row => row.name === 'Day').date_format, date_format);
  assert.equal(ui.applies(), 1);
  assert.equal(ui.dialogOpens(), 2);
  assert.ok(ui.elapsed() > 0);
});

test('a date preset is confirmed when an unchanged fact gets a new index on reopening', async () => {
  const ui = activeCube({ singleFact: true, renumberFactsOnReopen: true });
  const date_format = 'DD MMMM YYYY';
  const result = await ui.run({ action: 'configure', targets: [{ ...day, date_format }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(ui.applies(), 1);
  assert.equal(ui.dialogOpens(), 2);
  assert.equal(result.output.dimensions.find(row => row.name === 'Day').date_format, date_format);
  assert.deepEqual(result.output.facts.map(({ fact, agg, display, decimals }) => [fact, agg, display, decimals]),
    [['Amount', 1, 0, 0]]);
  assert.equal(result.output.rendered[0].text, '01 января 2025');
});

test('a date mask and its reset work while the disabled date grid has an ExtJS mask', async () => {
  const ui = activeCube({ dateGridMask: true });
  const custom_format = 'YYYY-MM-DD';
  const custom = await ui.run({ action: 'configure', targets: [{ ...day, custom_format }] });
  assert.equal(custom.status, 'SUCCEEDED', custom.error?.message);
  const customRow = custom.output.dimensions.find(row => row.name === 'Day');
  assert.equal(customRow.custom_format, custom_format);
  assert.equal(customRow.use_custom_format, true);
  assert.equal(customRow.date_format, null);
  assert.equal(custom.output.rendered[0].text, '2025-01-01');

  const date_format = 'DD MMMM YYYY';
  const reset = await ui.run({ action: 'configure', targets: [{ ...day, reset_custom_format: true, date_format }] });
  assert.equal(reset.status, 'SUCCEEDED', reset.error?.message);
  const standardRow = reset.output.dimensions.find(row => row.name === 'Day');
  assert.equal(standardRow.custom_format, null);
  assert.equal(standardRow.use_custom_format, false);
  assert.equal(standardRow.date_format, date_format);
  assert.equal(reset.output.rendered[0].text, '01 января 2025');
  assert.equal(ui.applies(), 2);
});

test('format_enabled false is refused for numeric facts and dates without staging changes', async () => {
  for (const targets of [
    [{ ...amount, format_enabled: false }],
    [{ ...amount, decimals: 2 }, { ...day, format_enabled: false }],
    [{ ...day, format_enabled: false, date_format: 'DD MMMM YYYY' }],
  ]) {
    const ui = activeCube();
    const result = await ui.run({ action: 'configure', targets });
    assert.deepEqual(ui.displayFormatWrites, []);
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'CUBE_FORMAT_UNSUPPORTED');
    assert.equal(result.cleanup_complete, true);
    assert.equal(ui.applies(), 0);
    assert.equal(ui.dialogOpens(), 0);
  }
});

test('fact formatting is confirmed when a rendered row is missing from the cell grid', async () => {
  const ui = activeCube({ sparseFactRows: true });
  const result = await ui.run({ action: 'configure', targets: [{ ...amount, align: 'center' }] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.facts[0].align, 'center');
  assert.deepEqual(result.output.rendered, [
    { target_type: 'fact', name: 'Amount', agg: 1, display: 0, text: '-12', negative_red: true },
  ]);
  assert.equal(ui.applies(), 1);
});

for (const [headers, data, indices] of [
  ['full', 'full', 'absolute'],
  ['full', 'viewport', 'local'],
  ['viewport', 'full', 'absolute'],
  ['viewport', 'viewport', 'local'],
]) {
  test(`configure verifies scrolled Cube with ${headers} headers, ${data} raw data and ${indices} header indices`, async () => {
    const ui = activeCube({ scroll: {
      fullHeaders: headers === 'full', fullData: data === 'full', absoluteHeaderIndices: indices === 'absolute',
    } });
    const result = await ui.run({ action: 'configure', targets: [
      { ...amount, display: 1, custom_format: mask },
      { ...period, decimals: 2 },
      { ...day, date_format: 'DD MMMM YYYY' },
    ] });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(ui.applies(), 1);
    assert.deepEqual(result.output.rendered, [
      { target_type: 'fact', name: 'Amount', agg: 1, display: 1, text: '(12,0)n', negative_red: false },
      { target_type: 'dimension', name: 'Period', text: '2 025,00', negative_red: null },
      { target_type: 'dimension', name: 'Day', text: '01 января 2025', negative_red: null },
    ]);
  });
}

test('an incorrect negative-cell class after Apply leaves the result unconfirmed', async () => {
  const ui = activeCube({ wrongColour: true });
  const result = await ui.run({ action: 'configure', targets: [{ ...amount, custom_format: mask }] });
  assert.equal(result.status, 'AMBIGUOUS', result.error?.message);
  assert.equal(result.error.code, 'CUBE_RESULT_UNCONFIRMED');
  assert.equal(ui.applies(), 1);
});

function activeCube({
  wrongColour = false, singleFact = false, rejectMaskOnServer = false, emptyDimensionMask = false,
  exponentialFact = false, periodFormat = {}, sparseFactRows = false, initialMaskMs = 0, paused = false,
  scroll = null, regionMask = false, dateGridMask = false, delayDatePresetsOnReopen = false,
  renumberFactsOnReopen = false, factType = 4, russianSample = false, initialRenderPending = false, emptyMatrix = false,
} = {}) {
  const fixture = createStudioFixture();
  const { controller, document, globals, workflow, workspaceContext, prepReceipt, addElement } = fixture;
  const state = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const { prefix } = state.workflow_ref;
  const scenario = controller.FController;
  const graph = addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  scenario.FDiagram = { FmxGraph: { container: graph } };
  const crumbTid = prefix + ';workflow-crumb';
  state.workflow_ref.navigation_path = [{ tid: crumbTid }];
  const crumb = addElement(document.body, 'button', { tid: crumbTid, ext: { _node: { data: { node: workflow } } } });
  crumb.rect = { x: 600, y: 80, width: 40, height: 24 };
  const dom = el => ({ el: { dom: el } });
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const port = { FGuid: '11111111-1111-1111-1111-111111111111', parent: node, data: { Socket: socket },
    FCell: { parent: node.FCell } };
  node.FPorts = [{ FCollection: [port] }];
  prepReceipt.cubeTarget = { node, output: port, socket, outputTid: prefix + ';Graph;Source;Output_Data-0' };
  const viewsTid = prefix + ';ViewsForm';
  const views = addElement(document.body, 'div', { tid: viewsTid });
  const portPanel = dom(addElement(views, 'div', { tid: viewsTid + ';cntPorts;' + port.FGuid }));
  const cubeTid = viewsTid + ';CubeView';
  const cube = addElement(views, 'div', { tid: cubeTid });
  if (paused) {
    const pivot = addElement(cube, 'div', {
      tid: cubeTid + ';cmpPivotGrid', className: 'bg-viewers-cube-monochrome x-item-disabled',
    });
    addElement(pivot, 'div', { className: 'x-mask x-border-box' });
  }
  const dialogTid = cubeTid + ';CubeFormatPanel';
  const dialog = addElement(document.body, 'div', { tid: dialogTid, className: 'x-window' });
  const btn = (parent, tid, x, activate) => {
    const el = addElement(parent, 'button', { tid, ext: {} });
    el.rect = { x, y: 280, width: 40, height: 24 };
    el.activate = activate;
  };
  const field = initial => {
    let value = initial;
    return { getValue: () => value, setValue: next => { value = next; },
      isValid: () => rejectMaskOnServer || value !== invalidMask };
  };
  const defaultSettings = {
    decimals: 0, format_enabled: true, thousands_separator: true, currency: '', exponential: false,
    align: 1, negative_red: true, custom_format: '', use_custom_format: false,
  };
  const facts = (singleFact ? [0] : [0, 1]).map(display => ({
    ...defaultSettings, name: 'Amount', display, type: factType,
    ...(display === 0 && exponentialFact && { exponential: true, thousands_separator: false }),
  }));
  const dimensions = [['Period', 4, 1], ['Region', 5, 1], ['Day', 2, 0], ['FilterOnly', 4, 2]]
    .map(([name, type, axis]) => ({ ...defaultSettings, name, type, axis, date_format: 'DD/MM/YYYY',
      ...(name === 'Period' && {
        ...(emptyDimensionMask && { use_custom_format: true, decimals: 2, thousands_separator: false }),
        ...periodFormat,
      }),
    }));
  const dimension = name => ({ get_SourceName: async () => name });
  const collection = items => ({ get_Count: async () => items.length, getItem: async i => items[i] });
  const displayFormatWrites = [];
  let finishDatePresetLoad;
  const editorTab = (name, data, fact) => {
    addElement(dialog, 'button', { tid: dialogTid + ';pnlCasesDimensions;t.br;' + name });
    const tab = addElement(dialog, 'div');
    const tableEl = addElement(tab, 'div', { tid: dialogTid + (fact ? ';grdCases' : ';grdDimensions') });
    const formatFields = addElement(tab, 'div');
    const dateGridEl = addElement(formatFields, 'div', { tid: dialogTid + ';grdDateFormat' });
    const setDisabledMask = (el, disabled) => {
      el.className = disabled ? 'x-item-disabled' : '';
      el.querySelectorAll('.x-mask').find(mask => mask.parentElement === el)?.remove();
      if (disabled) addElement(el, 'div', { className: 'x-mask x-border-box' });
    };
    const presets = ['DD/MM/YYYY', 'DD MMMM YYYY',
      ...Array.from({ length: 19 }, (_, i) => `DD/MM/YYYY "sample ${i + 1}"`),
    ].map(format => ({ get: () => format }));
    const presetStore = {
      getCount: () => presets.length,
      findRecord: (_field, format) => presets.find(preset => preset.get() === format),
    };
    let date, selected, draft, store, dateStore;
    const controls = {
      cbbHAlignment: field(1), cbNegValuesRedColor: field(true), cntFormat: { checkboxCmp: field(true) },
      cbFormatStr: field(false), edtFormatStr: field(''), edtDecimalDigit: field(0), cbThousand: field(true),
      edtCurrency: field(''), cbScientific: field(false), edtSampleSource: field('1234,5678'), edtSampleResult: field(''),
      grdDateFormat: {
        isDisabled: () => dateGridEl.matches('.x-item-disabled'),
        getStore: () => dateStore,
        getSelectionModel: () => ({ getSelection: () => date ? [date] : [], select: preset => { date = preset; } }),
      },
      colDateFormat: { dataIndex: 'Format' },
    };
    const setCustomMode = controls.cbFormatStr.setValue;
    controls.cbFormatStr.setValue = next => {
      if (controls.cbFormatStr.getValue() && next === false && !controls.edtFormatStr.getValue()) {
        controls.cbThousand.setValue(true);
      }
      setCustomMode(next);
      setDisabledMask(dateGridEl, dateGridMask && selected?.data.DataType === 2 && next);
    };
    controls.edtDecimalDigit.isDisabled = () => controls.cbFormatStr.getValue();
    controls.cbThousand.isDisabled = controls.edtCurrency.isDisabled = () => controls.cbScientific.getValue();
    const byKey = {
      align: controls.cbbHAlignment, negative_red: controls.cbNegValuesRedColor,
      format_enabled: controls.cntFormat.checkboxCmp, use_custom_format: controls.cbFormatStr,
      custom_format: controls.edtFormatStr, decimals: controls.edtDecimalDigit, thousands_separator: controls.cbThousand,
      currency: controls.edtCurrency, exponential: controls.cbScientific,
    };
    const items = data.map(item => fact ? { get_CubeCase: async () => ({ get_Name: async () => item.name }) }
      : dimension(item.name));
    const records = data.map((item, index) => ({
      data: { Index: fact && singleFact ? 1 : index, DataType: item.type,
        ...(fact && singleFact ? { $self: items[index] } : {}),
        SubFunctionType: item.display, DisplayFunctionType: 1,
        CaseDisplayName: item.name, DisplayName: item.name, DimensionType: item.axis,
        DisplayFormat: item.date_format ?? '0' },
      set(key, value) {
        if (key === 'DisplayFormat') displayFormatWrites.push(value);
        this.data[key] = value;
      },
    }));
    const visible = records.filter(record => record.data.DimensionType !== 2);
    const selection = {
      getSelection: () => selected ? [selected] : [],
      select(record) {
        if (selected === record) return;
        editor.ApplyChanges();
        selected = record;
        const row = draft[records.indexOf(record)];
        date = dateStore.findRecord('Format', row.date_format);
        setDisabledMask(formatFields, regionMask && row.type === 5);
        for (const [key, cmp] of Object.entries(byKey)) cmp.setValue(row[key]);
      },
      deselectAll() {
        editor.ApplyChanges();
        selected = null;
        setDisabledMask(formatFields, false);
        setDisabledMask(dateGridEl, false);
      },
    };
    const nativeSample = async (sample, mask, dataType) => {
      if (rejectMaskOnServer && mask === invalidMask) throw new Error('Invalid float format');
      if (russianSample && /^-12[.,]34$/.test(sample)) {
        if (sample !== '-12,34' || dataType !== 3) throw new Error('Invalid sample for Studio locale and type');
        return '(12,3)n';
      }
      if (sample === '07.02.2025' && mask === 'DD MMMM YYYY') return '07 февраля 2025';
      return sample === '0' && mask ? '0,0p' : mask ? '-1234,6p' : '1 235';
    };
    const editor = {
      Items: controls,
      FDateFormatStore: null,
      GetSample: type => type === 2 ? '1234,5678' : '1234',
      FFormatController: { TestDisplayFormat: nativeSample },
      ApplyChanges() {
        if (!selected) return;
        const row = draft[records.indexOf(selected)];
        for (const [key, cmp] of Object.entries(byKey)) row[key] = cmp.getValue();
        if (date) row.date_format = date.get();
      },
      async TestDisplayFormat(mask) {
        const sample = controls.edtSampleSource.getValue();
        controls.edtSampleResult.setValue(await nativeSample(sample, mask, selected?.data.DataType));
      },
    };
    return {
      ...dom(tab), table: { ...dom(tableEl), getSelectionModel: () => selection, getStore: () => store }, editor,
      open(delayDatePresets, renumberFacts) {
        selected = null;
        setDisabledMask(formatFields, false);
        setDisabledMask(dateGridEl, false);
        draft = structuredClone(data);
        records.forEach((record, index) => {
          record.data.DisplayFormat = draft[index].date_format ?? '0';
          if (fact && renumberFacts) record.data.Index++;
        });
        editor.FDateFormatStore = null;
        dateStore = { getCount: () => 0, findRecord: () => undefined };
        const loadDatePresets = () => { dateStore = editor.FDateFormatStore = presetStore; };
        if (delayDatePresets && !fact) finishDatePresetLoad = loadDatePresets;
        else loadDatePresets();
        store = fixture.makeStore(records, { visibleRows: visible, filtered: !fact });
        store.getProxy = () => ({ getCollection: () => collection(items) });
      },
      apply() { editor.ApplyChanges(); data.splice(0, data.length, ...draft); },
    };
  };
  const tabs = [editorTab('tb', facts, true), editorTab('tb-1', dimensions, false)];
  let active;
  const tabsCmp = { items: { getAt: i => tabs[i] }, getActiveTab: () => active, setActiveTab(tab) { active = tab; } };
  const panel = { View: dom(dialog), Items: { pnlCasesDimensions: tabsCmp, grdCases: tabs[0].table, grdDimensions: tabs[1].table },
    FCasesFormatPanelController: tabs[0].editor, FDimensionsFormatPanelController: tabs[1].editor };
  const cells = addElement(cube, 'table');
  const headers = addElement(cube, 'table');
  const headerAttrs = { 'data-x': scroll?.absoluteHeaderIndices ? '1' : '0', 'data-y': '0' };
  const header = addElement(headers, 'td', { attrs: headerAttrs });
  const label = addElement(header, 'div');
  const columnHeaders = addElement(cube, 'table');
  const dateHeader = addElement(columnHeaders, 'td', { attrs: { ...headerAttrs } });
  const dateLabel = addElement(dateHeader, 'div');
  const grid = {
    Elements: { CellsContentEl: cells, RowHeaderTableEl: headers, ColHeaderTableEl: columnHeaders },
    FCellStoreVersion: 0, FRowHeaderStoreVersion: 0, FColHeaderStoreVersion: 0,
    FCasesStoreVersion: initialRenderPending ? -1 : 2,
    FCellsRenderMode: initialRenderPending ? 3 : 0,
    FromRow: scroll ? 1 : 0, FromCol: scroll ? 1 : 0,
    FCellEls: scroll ? [[]] : [[], []],
  };
  if (sparseFactRows) delete grid.FCellEls[0];
  const paint = () => {
    const { use_custom_format, decimals, thousands_separator } = dimensions[0];
    const whole = !use_custom_format && thousands_separator ? '2 025' : '2025';
    const caption = !use_custom_format && decimals ? whole + ',' + '0'.repeat(decimals) : whole;
    label.textContent = caption;
    const dayFormat = dimensions[2];
    dateLabel.textContent = dayFormat.use_custom_format ? '2025-01-01'
      : dayFormat.date_format === 'DD MMMM YYYY' ? '01 января 2025' : '01/01/2025';
    grid.FColHeadersRaw = facts.map(({ display }, x) => [
      { Level: 0, Caption: scroll && x === 0 ? '31/12/2024' : dateLabel.textContent },
      { CaseNode: { CaseName: 'Amount', DisplayFunctionType: 1, Type: display } }]);
    grid.FRowHeadersRaw = [[{ Level: 0, Caption: scroll ? '2024' : caption }], [{ Level: 0, Caption: caption }]];
    if (scroll && !scroll.fullHeaders) {
      grid.FRowHeadersRaw = grid.FRowHeadersRaw.slice(grid.FromRow);
      grid.FColHeadersRaw = grid.FColHeadersRaw.slice(grid.FromCol);
    }
    grid.FCellRawData = [12, -12].map((n, y) => facts.map((fact, x) => {
      const row = grid.FCellEls[y - grid.FromRow];
      const text = fact.use_custom_format ? (n > 0 ? '-12,0p' : '(12,0)n') : String(n);
      if (!row || x < grid.FromCol) return scroll ? text : null;
      const cell = row[x - grid.FromCol] ??= addElement(cells, 'td');
      cell.textContent = text;
      cell.style.textAlign = ['left', 'right', 'center'][fact.align];
      cell.className = fact.negative_red && text.startsWith('-') && !wrongColour
        ? 'bg-viewers-cube-pivot-negativecell' : '';
      return text;
    }));
    if (scroll && !scroll.fullData) {
      grid.FCellRawData = grid.FCellRawData.slice(grid.FromRow).map(row => row.slice(grid.FromCol));
    }
  };
  if (initialRenderPending || emptyMatrix) {
    grid.FCellEls = [];
    grid.FCellRawData = [];
    panel.View = undefined;
  } else paint();
  let applies = 0, dialogOpens = 0, cancels = 0;
  const formatClicks = [];
  const openFormat = () => {
    dialogOpens++;
    panel.View = dom(dialog);
    tabs.forEach(tab => tab.open(delayDatePresetsOnReopen && dialogOpens === 2,
      renumberFactsOnReopen && dialogOpens > 1));
    dialog.style.display = '';
  };
  btn(cube, cubeTid + ';btnFormatCube', 200, () => {
    formatClicks.push(initialRenderPending ? 'pending' : 'ready');
    if (!initialRenderPending || paused) openFormat();
  });
  const close = () => {
    dialog.style.display = 'none';
    dialog.querySelectorAll('.x-mask').forEach(mask => mask.remove());
  };
  close();
  btn(dialog, dialogTid + ';btnCancel', 250, () => {
    cancels++;
    close();
  });
  btn(dialog, dialogTid + ';btnApply', 300, () => {
    applies++;
    tabs.forEach(tab => tab.apply());
    grid.FCellStoreVersion++;
    grid.FRowHeaderStoreVersion++;
    grid.FColHeaderStoreVersion++;
    paint();
    close();
  });
  class CubeView {}
  class ViewsForm {}
  class CubeViewVendor {}
  const view = '22222222-2222-2222-2222-222222222222';
  const base = Object.assign(new CubeView(), { FView: dom(cube), FStatus: 4, FCubeFormatPanel: panel, FPivotGrid: grid,
    FPivotDataSource: { RowHeaderStore: { ItemsCount: 2 }, ColHeaderStore: { ItemsCount: facts.length } },
    FCachedCubeView: { FSuspendUpdate: paused, RowsDimensions: collection(dimensions.slice(0, 2).map(row => dimension(row.name))),
      ColsDimensions: collection([dimension('Day')]) } });
  const model = Object.assign(new ViewsForm(), { FView: dom(views), FModelNode: node.data, FActiveViewGuid: view,
    FPortList: { [port.FGuid]: { Type: 0, Panel: portPanel } },
    FViewDescList: { [view]: { PortPanel: portPanel, Vendor: new CubeViewVendor(), BaseView: base } } });
  Object.assign(globals.bg, {
    TBGDataType: { dtInteger: 4, dtFloat: 3, dtDateTime: 2, dtString: 5 },
    TBGCubeDimensionType: { cdtCols: 0, cdtRows: 1, cdtFree: 2 },
  });
  const startedAt = Date.now();
  const initialMask = initialMaskMs ? addElement(document.body, 'div', { className: 'x-mask x-border-box' }) : null;
  let time = startedAt, opId = 0;
  class Clock extends Date { static now() { return time; } }
  const page = {
    evaluate: async code => structuredClone(await runInNewContext(code, { ...globals, Date: Clock })),
    waitForTimeout: async ms => {
      time += ms;
      if (time - startedAt >= initialMaskMs) initialMask?.remove();
      if (initialRenderPending && !paused) {
        initialRenderPending = false;
        grid.FCasesStoreVersion = 2;
        grid.FCellsRenderMode = 0;
        grid.FCellEls = [[], []];
        paint();
      }
      finishDatePresetLoad?.();
      finishDatePresetLoad = undefined;
    },
    mouse: { click: async (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (el === crumb) {
        views.remove();
        graph.style.display = '';
        controller.Node.data.node = workflow;
        controller.FController = scenario;
      } else el.activate();
    } },
  };
  const runtime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace, pinned: { actions: new Map(), selectors: new Map() },
    now: () => time, execute: code => runInNewContext(code, { Date: Clock })(page),
  });
  const showCube = () => {
    if (!views.isConnected) document.body.appendChild(views);
    graph.style.display = 'none';
    controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
    controller.FController = model;
  };
  const op = findStudioOp(tool);
  const request = args => ({
    operation_id: 'format-' + (++opId), document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
    node_id: node.FGuid, output_port: 'Output_Data-0', ...args,
  });
  return {
    view, formatClicks,
    applies: () => applies,
    dialogOpens: () => dialogOpens,
    cancels: () => cancels,
    displayFormatWrites,
    elapsed: () => time - startedAt,
    run(args) {
      showCube();
      return runtime.runStudioOp(op, request(args));
    },
    formatApplyPoint({ foreignMask = false, maskText } = {}) {
      showCube();
      openFormat();
      if (foreignMask || maskText) {
        const disabled = addElement(foreignMask ? cube : dialog, 'div', { className: 'x-item-disabled' });
        addElement(disabled, 'div', { className: 'x-mask x-border-box', text: maskText ?? '' });
      }
      const { browserTask } = op.prepare(request({ action: 'read' }), workspaceContext);
      const task = { ...browserTask, deadline: time + 5000 };
      const payload = { task, port: port.FGuid, view, step: 'format_apply', arg: [0, 0, 0] };
      return page.evaluate(
        `(${createCubeSurface})((${studioBrowserRuntime})(${JSON.stringify(task)}), ${JSON.stringify(payload)}, ${cubeFormatSurface})`,
      );
    },
  };
}

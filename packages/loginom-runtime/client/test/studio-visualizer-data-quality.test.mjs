import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {QUALITY} from '../lib/studio-ops/visualizer-data-quality-helpers.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_visualizer_data_quality';
const request = {
  operation_id: 'quality-1', document_id: 'doc-1', workflow_id: 'wf-1',
  node_id: 'node-1', output_port: 'Output_Data-0',
};

test('Dock exposes passive Data Quality reads with creation disabled by default', () => {
  const {workspaceContext} = createStudioFixture();
  const op = findStudioOp(tool);
  assert.ok(op, 'Data Quality is registered');
  const {parameters} = op.prepare({...request, action: 'read'}, workspaceContext);
  assert.equal(parameters.create_if_missing, false);
  assert.equal(parameters.return_to_scenario, true);
});

test('opens the prepared output gallery, creates one card on request, and returns to the scenario', async () => {
  const ui = qualityFixture({startOnGraph: true});
  const missing = await ui.run({action: 'read'});
  assert.equal(missing.error.code, 'VISUALIZER_CARD_NOT_FOUND');
  const created = succeeded(await ui.run({action: 'read', create_if_missing: true, return_to_scenario: true})).output;
  assert.equal(created.created, true);
  assert.equal(created.ready, false);
  assert.equal(created.returned_to_scenario, true);
  const existing = succeeded(await ui.run({action: 'read', view_guid: created.view_guid})).output;
  assert.equal(existing.created, false);
  assert.equal(existing.view_guid, created.view_guid);
  assert.equal(ui.calculations(), 0);
});

test('configure waits for the overview source to load after creating a card', async () => {
  const ui = qualityFixture({startOnGraph: true, delayedOverview: true});
  const {output} = succeeded(await ui.run({
    action: 'configure', create_if_missing: true, selected_fields: ['Flag'], return_to_scenario: true,
  }));
  assert.equal(output.created, true);
  assert.equal(output.ready, true);
  assert.deepEqual(output.fields.filter(field => field.selected).map(field => field.name), ['Flag']);
  assert.equal(ui.onGraph(), true);
});

test('read waits for overview rows and accepts a loaded store with zero fields', async () => {
  for (const emptyOverview of [false, true]) {
    const ui = qualityFixture({startOnGraph: true, delayedOverview: true, emptyOverview});
    const {output} = succeeded(await ui.run({action: 'read', create_if_missing: true}));
    assert.equal(output.fields_total, emptyOverview ? 0 : 3);
  }
});

test('configure settles a missing field refusal after creating a card and returning to the graph', async () => {
  const ui = qualityFixture({startOnGraph: true});
  const result = await ui.run({action: 'configure', create_if_missing: true, selected_fields: ['Missing']});
  assert.equal(result.error.code, 'DQ_FIELD_UNAVAILABLE');
  assert.equal(result.status, 'FAILED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.onGraph(), true);
  assert.equal(ui.calculations(), 0);
  succeeded(await ui.run({action: 'read', view_guid: ui.viewGuid, return_to_scenario: true}));
});

test('opens the gallery when the selected node needs a click to reveal the launcher', async () => {
  const ui = qualityFixture({startOnGraph: true, selectedWithHiddenLauncher: true});
  const {output} = succeeded(await ui.run({action: 'read', create_if_missing: true}));
  assert.equal(output.created, true);
});

test('reads an uncalculated QualityView with a static overview mask and returns to the scenario', async () => {
  const ui = qualityFixture({overviewMask: true});
  const read = succeeded(await ui.run({action: 'read', include_settings: true})).output;
  assert.equal(read.ready, false);
  assert.ok(read.settings);
  const returned = succeeded(await ui.run({action: 'read', return_to_scenario: true})).output;
  assert.equal(returned.returned_to_scenario, true);
  assert.equal(ui.onGraph(), true);
  assert.equal(ui.calculations(), 0);
});

test('configures and calculates a QualityView with a static overview mask', async () => {
  const ui = qualityFixture({overviewMask: true, startOnGraph: true});
  const edited = succeeded(await ui.run({
    action: 'configure', max_nulls_percent: 25, calculate: false,
  })).output;
  assert.equal(edited.ready, false);
  assert.equal(edited.settings.max_nulls_percent, 25);
  const discarded = succeeded(await ui.run({
    action: 'configure', max_nulls_percent: 40, discard_dialog: true,
  })).output;
  assert.equal(discarded.ready, false);
  assert.equal(discarded.settings.max_nulls_percent, 25);
  assert.equal(ui.calculations(), 0);

  const calculated = succeeded(await ui.run({action: 'calculate', return_to_scenario: true})).output;
  assert.equal(calculated.ready, true);
  assert.equal(calculated.returned_to_scenario, true);
  assert.equal(ui.onGraph(), true);
  assert.equal(ui.calculations(), 1);
});

test('returns to the scenario after a failed calculation with the static overview mask still visible', async () => {
  const ui = qualityFixture({overviewMask: true, failCalculation: true});
  const result = await ui.run({action: 'calculate', return_to_scenario: true});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.message, 'DQ_RESULT_UNCONFIRMED (stage=control)');
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.onGraph(), true);
  assert.equal(ui.calculations(), 1);
});

test('recovers the original calculation once the owned scenario return settles', async () => {
  const ui = qualityFixture({startOnGraph: true, stallReturn: true});
  const operationId = 'quality-original';
  const result = await ui.run({action: 'calculate', operation_id: operationId, return_to_scenario: true});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal((await ui.runtime.inspect({operationId})).output.state, 'pending');
  assert.equal(ui.runtime.hasUnsettledWork(), true);

  const recover = async recoveryOperationId => {
    const observed = await ui.runtime.observe({scope: 'all'});
    return ui.runtime.recover(operationId, {
      strategy: 'accept_observed_state', recoveryOperationId, observationId: observed.output.observation_id,
    });
  };
  await assert.rejects(recover('too-early'), /Data Quality evidence unavailable/);
  ui.finishReturn();
  ui.socket.Status = 2;
  await assert.rejects(recover('inactive-output'), /Data Quality source changed/);
  ui.socket.Status = 3;
  const recovered = succeeded(await recover('settled-return'));
  assert.equal(recovered.output.ready, true);
  assert.equal(recovered.output.returned_to_scenario, true);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(ui.calculations(), 1);
  assert.equal((await ui.runtime.inspect({operationId})).output.state, 'resolved');
  assert.equal(ui.runtime.hasUnsettledWork(), false);
});

for (const extraMask of ['message', 'foreign', 'ready']) {
  test(`keeps the ${extraMask} mask blocking Data Quality actions`, async () => {
    const ui = qualityFixture({ready: extraMask === 'ready', overviewMask: true, extraMask});
    const result = await ui.run({action: 'calculate'});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.message, 'VISUALIZER_PREFLIGHT (stage=target)');
    assert.equal(ui.calculations(), 0);
  });
}

test('passive reads preserve state and use the exact store indicator indices', async () => {
  const ui = qualityFixture({ready: true});
  const result = await ui.run({action: 'read', tab: 'continuous', include_settings: true});
  const {output} = succeeded(result);
  assert.equal(output.active_tab, 'summary');
  assert.equal(output.dataset.method, 'Стандартное отклонение');
  assert.equal(Object.keys(output.dataset).length, 7);
  assert.equal(output.fields.find(field => field.name === 'Flag').selected, false);
  assert.equal(output.settings.indicators.qvitMean, false);
  assert.equal(output.results.tab, 'continuous');
  assert.equal(output.results.rows[0].metrics.qvitMean.value, 18);
  assert.equal(output.results.rows[0].metrics.qvitMin.value, 16);
  assert.equal(output.results.rows[0].metrics.qvitNullCount.value, 0);
  assert.equal(ui.calculations(), 0);
});

test('configure uses technical names, supports zero fields, and verifies Apply', async () => {
  const ui = qualityFixture({ready: true});
  const extra = ['qvitUniqueCount', 'qvitMin', 'qvitMax', 'qvitMean', 'qvitMedian'];
  const indicators = Object.fromEntries(extra.map(id => [id, true]));
  const changed = succeeded(await ui.run({
    action: 'configure', selected_fields: ['Flag'], indicators,
    outlier_method: 'iqr', iqr_outlier: 2, max_nulls_percent: 100, calculate: false,
  })).output;
  assert.equal(changed.ready, false);
  assert.deepEqual(changed.fields.filter(field => field.selected).map(field => field.name), ['Flag']);
  for (const id of extra) assert.equal(changed.settings.indicators[id], true);
  assert.equal(changed.settings.outlier_method, 'iqr');
  assert.equal(changed.settings.iqr_outlier, 2);
  assert.equal(changed.settings.max_nulls_percent, 100);

  assert.equal(ui.calculations(), 0);

  const zero = succeeded(await ui.run({action: 'configure', selected_fields: []})).output;
  assert.equal(zero.ready, true);
  assert.equal(zero.dataset.columns, '0');
  assert.equal(zero.dataset.rpv, '0,00');
  assert.equal(ui.calculations(), 1);
  succeeded(await ui.run({action: 'calculate', recalculate: false}));
  assert.equal(ui.calculations(), 1);
  succeeded(await ui.run({action: 'calculate'}));
  assert.equal(ui.calculations(), 2);
  const all = succeeded(await ui.run({action: 'configure', select_all: true, deselect_fields: ['Flag'], calculate: false})).output;
  assert.deepEqual(all.fields.filter(field => field.selected).map(field => field.name).sort(), ['Amount', 'Text']);
  const some = succeeded(await ui.run({
    action: 'configure', deselect_all: true, select_fields: ['Flag'], calculate: false,
  })).output;
  assert.deepEqual(some.fields.filter(field => field.selected).map(field => field.name), ['Flag']);
});

test('reads and applies settings with the quality settings tab unrendered', async () => {
  const ui = qualityFixture({deferredSettings: true});
  const before = succeeded(await ui.run({action: 'read', include_settings: true})).output.settings;
  assert.equal(before.outlier_method, 'std');
  assert.equal(before.max_nulls_percent, 50);
  const changes = {
    indicators: {qvitMean: true}, outlier_method: 'iqr', std_outlier: 4, std_extreme: 6,
    iqr_outlier: 2, iqr_extreme: 4, max_nulls_percent: 75,
  };
  const edited = succeeded(await ui.run({action: 'configure', ...changes, calculate: false})).output.settings;
  const expected = {...before, ...changes, indicators: {...before.indicators, ...changes.indicators}};
  assert.deepEqual(edited, expected);
  assert.deepEqual(succeeded(await ui.run({action: 'read', include_settings: true})).output.settings, expected);
});

test('preserves applied indicators through settings readback, passive reads and unchanged configure', async () => {
  const ui = qualityFixture({ready: true});
  const params = {action: 'configure', indicators: {qvitMean: true}, calculate: false};
  const configured = succeeded(await ui.run(params));
  assert.equal(configured.output.settings.indicators.qvitMean, true);
  const read = succeeded(await ui.run({action: 'read', include_settings: true}));
  assert.equal(read.output.settings.indicators.qvitMean, true);
  assert.equal(read.effect_possible, false);
  const unchanged = succeeded(await ui.run(params));
  assert.equal(unchanged.output.settings.indicators.qvitMean, true);
  assert.equal(unchanged.effect_possible, false);
  assert.equal(ui.indicatorRejects(), 0);
});

test('discards indicator and threshold edits with one Cancel and confirms the previous values', async () => {
  const ui = qualityFixture({ready: true});
  const discarded = succeeded(await ui.run({
    action: 'configure', indicators: {qvitMean: true}, max_nulls_percent: 0, discard_dialog: true,
  }));
  assert.equal(discarded.output.settings.indicators.qvitMean, false);
  assert.equal(discarded.output.settings.max_nulls_percent, 50);
  assert.equal(discarded.output.ready, true);
  assert.equal(discarded.effect_possible, false);
  assert.equal(ui.indicatorRejects(), 1);
});

for (const rejectSetting of [false, true]) {
  test(`preserves pending indicators when settings are ${rejectSetting ? 'refused' : 'discarded'}`, async () => {
    const ui = qualityFixture({ready: true, rejectSetting});
    const applied = succeeded(await ui.run({
      action: 'configure', indicators: {qvitMean: true}, calculate: false,
    })).output.settings;
    assert.equal(applied.indicators.qvitMean, true);
    assert.equal(applied.indicators.qvitMin, false);

    const result = await ui.run({
      action: 'configure', indicators: {qvitMin: true}, outlier_method: 'iqr',
      std_outlier: 4, max_nulls_percent: 75, calculate: false, discard_dialog: !rejectSetting,
    });
    const readback = succeeded(await ui.run({action: 'read', include_settings: true}));
    assert.deepEqual(readback.output.settings, applied);
    if (rejectSetting) {
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'DQ_SETTING_INVALID');
    } else {
      assert.deepEqual(succeeded(result).output.settings, applied);
    }
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(ui.indicatorRejects(), 0);
  });
}

test('reads, views and inspects filtered result tabs backed by the complete overview store', async () => {
  const ui = qualityFixture({ready: true, chainedTabs: true});
  for (const [tab, rowCount] of [['continuous', 1], ['discrete', 2]]) {
    const {output} = succeeded(await ui.run({action: 'read', tab}));
    assert.equal(output.active_tab, 'summary');
    assert.equal(output.results.tab, tab);
    assert.equal(output.results.row_count, rowCount);
  }
  const viewed = succeeded(await ui.run({action: 'view', tab: 'continuous'})).output;
  assert.equal(viewed.active_tab, 'continuous');
  assert.equal(viewed.results.row_count, 1);
  const inspected = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_open: true, histogram_open: true,
  })).output;
  assert.equal(inspected.active_tab, 'discrete');
  assert.equal(inspected.detail.row_count, 1);
  assert.equal(inspected.histogram.row_count, 2);
});

test('refuses a result tab when the chained source is incomplete', async () => {
  const ui = qualityFixture({ready: true, chainedTabs: true, overviewTotal: 4});
  const result = await ui.run({action: 'read', tab: 'discrete'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.message, 'VISUALIZER_PREFLIGHT (stage=snapshot)');
});

test('sorts and clears custom Studio sorters in both ChainedStore tabs', async () => {
  const ui = qualityFixture({ready: true, chainedTabs: true, customSorters: true});
  for (const [tab, column, direction] of [
    ['continuous', 'qvitMean', 'asc'], ['discrete', 'qvitNullCount', 'desc'],
  ]) {
    const {view_layout} = succeeded(await ui.run({action: 'view', tab, sort: {column, direction}})).output;
    assert.deepEqual(view_layout.sort, {column, direction});
    const {view_layout: cleared} = succeeded(await ui.run({action: 'view', tab, sort: {clear: true}})).output;
    assert.equal(cleared.sort, null);
  }
});

test('reads the sort result and reuses the card after Studio leaves unmasked containers marked', async () => {
  const ui = qualityFixture({ready: true, chainedTabs: true, staleMasksOnSort: true});
  succeeded(await ui.run({action: 'view', tab: 'continuous', sort: {column: 'qvitMean', direction: 'asc'}}));
  const {view_layout} = succeeded(await ui.run({
    action: 'view', tab: 'discrete', sort: {column: 'qvitNullCount', direction: 'desc'},
  })).output;
  assert.deepEqual(view_layout.sort, {column: 'qvitNullCount', direction: 'desc'});
  const {output} = succeeded(await ui.run({action: 'read', return_to_scenario: true}));
  assert.equal(output.active_tab, 'discrete');
  assert.equal(ui.onGraph(), true);
});

for (const mask of ['viewsRoot', 'root', 'message']) {
  test(`keeps an active ${mask} mask blocking even with the container markers`, async () => {
    const ui = qualityFixture({ready: true, activeContainerMask: mask});
    const result = await ui.run({action: 'view', tab: 'discrete'});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.message, 'VISUALIZER_PREFLIGHT (stage=target)');
    assert.equal(result.effect_possible, false);
  });
}

test('view switches units, sorts and clears in Index order, and checks column and panel state', async () => {
  const ui = qualityFixture({ready: true});
  const sorted = succeeded(await ui.run({
    action: 'view', tab: 'continuous', units: 'absolute', dataset_panel_collapsed: true,
    sort: {column: 'qvitMean', direction: 'desc'}, columns: {hide: ['qvitMean']},
  })).output;
  assert.equal(sorted.units, 'absolute');
  assert.equal(sorted.dataset_panel_collapsed, true);
  assert.deepEqual(sorted.view_layout.sort, {column: 'qvitMean', direction: 'desc'});
  assert.equal(sorted.view_layout.columns.find(col => col.id === 'qvitMean').visible, false);
  const asc = succeeded(await ui.run({action: 'view', sort: {column: 'qvitMean', direction: 'asc'}})).output;
  assert.deepEqual(asc.view_layout.sort, {column: 'qvitMean', direction: 'asc'});
  const cleared = succeeded(await ui.run({
    action: 'view', units: 'percent', sort: {clear: true}, columns: {show: ['qvitMean']},
  })).output;
  assert.equal(cleared.units, 'percent');
  assert.equal(cleared.view_layout.sort, null);
  assert.equal(cleared.ready, false);
  assert.deepEqual(cleared.warnings, ['column_visibility_requires_recalculation']);
});

test('warns when leaving with changed field selection pending calculation', async () => {
  const warning = 'field_selection_requires_calculate_before_leaving';
  const ui = qualityFixture({startOnGraph: true});
  const left = succeeded(await ui.run({
    action: 'configure', selected_fields: ['Flag'], calculate: false, return_to_scenario: true,
  })).output;
  assert.deepEqual(left.warnings, [warning]);
  assert.equal(left.returned_to_scenario, true);

  const stayed = succeeded(await ui.run({action: 'configure', select_all: true, calculate: false})).output;
  assert.deepEqual(stayed.warnings, []);
  assert.equal(stayed.returned_to_scenario, false);
  const calculated = succeeded(await ui.run({action: 'calculate', return_to_scenario: true})).output;
  assert.deepEqual(calculated.warnings, []);
  assert.equal(calculated.dataset.columns, '3');
  assert.deepEqual(calculated.fields.filter(field => field.selected).map(field => field.name).sort(),
    ['Amount', 'Flag', 'Text']);
});

test('collapses and expands the dataset panel with the ExtJS collapse direction', async () => {
  const ui = qualityFixture({ready: true});
  const collapsed = succeeded(await ui.run({action: 'view', dataset_panel_collapsed: true})).output;
  assert.equal(collapsed.dataset_panel_collapsed, true);
  assert.equal(succeeded(await ui.run({action: 'read'})).output.dataset_panel_collapsed, true);
  const expanded = succeeded(await ui.run({action: 'view', dataset_panel_collapsed: false})).output;
  assert.equal(expanded.dataset_panel_collapsed, false);
});

test('waits for the pressed tab to move onscreen and ignores offscreen metric cells', async () => {
  const ui = qualityFixture({ready: true, offsetTabs: true});
  const viewed = succeeded(await ui.run({
    action: 'view', tab: 'continuous', sort: {column: 'qvitMean', direction: 'asc'},
  })).output;
  assert.equal(viewed.active_tab, 'continuous');
  assert.deepEqual(viewed.view_layout.sort, {column: 'qvitMean', direction: 'asc'});
  const {output} = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_open: true,
  }));
  assert.equal(output.detail.field, 'Text');
  assert.deepEqual(ui.metricClicks, ['discrete']);
});

test('inspect re-clicks the metric after a mask absorbs the first click', async () => {
  const ui = qualityFixture({ready: true, metricBlock: 'transient'});
  const {detail} = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_open: true,
  })).output;
  assert.equal(detail.field, 'Text');
  assert.equal(detail.metric, 'qvitNullCount');
  assert.deepEqual(ui.metricClicks, ['discrete']);
});

test('inspect stays ambiguous when metric clicks never select a cell', async () => {
  const ui = qualityFixture({ready: true, metricBlock: 'unconfirmed'});
  const result = await ui.run({action: 'inspect', field: 'Text', metric: 'qvitNullCount'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'DQ_RESULT_UNCONFIRMED');
  assert.match(result.error.message, /stage=metric_selected/);
  assert.equal(result.effect_possible, true);
  assert.ok(ui.metricClicks.length > 1);
});

test('inspect reports a preflight refusal when a mask blocks every metric click', async () => {
  const ui = qualityFixture({ready: true, metricBlock: 'permanent'});
  succeeded(await ui.run({action: 'view', tab: 'discrete'}));
  const result = await ui.run({action: 'inspect', field: 'Text', metric: 'qvitNullCount'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'VISUALIZER_PREFLIGHT');
  assert.match(result.error.message, /stage=metric\)/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.metricClicks, []);
});

test('finds detail search and paging through the active view manager and grid owner', async () => {
  const ui = qualityFixture({
    ready: true, managedDetail: true, bufferedDetail: 'absolute', detailValues: ['First', 'Second', 'Third'],
  });
  const {output} = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount',
    detail_mode: 'table', detail_search: 'Third', detail_page: 2,
  }));
  assert.equal(output.detail.search, 'Third');
  assert.equal(output.detail.page, 2);
  assert.equal(output.detail.row_count, 3);
  assert.deepEqual(output.detail.rows, [{Text: 'Third', Amount: '0,00'}]);
  assert.equal(ui.searchOverlaysOpen(), false);
  for (const mode of ['form', 'statistics']) {
    const {output} = succeeded(await ui.run({action: 'inspect', detail_mode: mode}));
    assert.equal(output.detail.mode, mode);
  }
});

test('confirms a detail search miss and closes both the toast and the menu', async () => {
  const ui = qualityFixture({ready: true, managedDetail: true, searchMiss: true});
  const result = await ui.run({action: 'inspect', detail_search: 'missing', return_to_scenario: true});
  const {detail} = succeeded(result).output;
  assert.equal(detail.search, 'missing');
  assert.deepEqual(detail.rows, [{Text: null, Amount: '0,00'}]);
  assert.equal(ui.searches(), 1);
  assert.equal(ui.searchOverlaysOpen(), false);
  assert.equal(ui.onGraph(), true);
  assert.equal(result.cleanup_complete, true);
});

test('detail search retries reopening the menu and preserves the toast baseline for a miss', async () => {
  const ui = qualityFixture({ready: true, managedDetail: true, searchMiss: 'missing', menuVetoes: {btnHeaderSearch: 2}});
  const first = succeeded(await ui.run({action: 'inspect', detail_search: 'test'}));
  assert.equal(first.output.detail.search, 'test');
  const next = succeeded(await ui.run({action: 'inspect', detail_search: 'missing'}));
  assert.equal(next.output.detail.search, 'missing');
  assert.equal(ui.searches(), 2);
  assert.equal(ui.searchOverlaysOpen(), false);
  const [firstBaseline, ...missBaselines] = ui.searchToastBaselines;
  assert.equal(missBaselines.length, 3);
  assert.notEqual(missBaselines[0], firstBaseline);
  assert.ok(missBaselines.every(baseline => baseline === missBaselines[0]));
});

for (const vetoes of [2, Infinity]) {
  test(`histogram mode handles ${vetoes} vetoes reopening its menu`, async () => {
    const ui = qualityFixture({ready: true, menuVetoes: {btnHistogramDisplayType: vetoes}});
    const first = succeeded(await ui.run({action: 'inspect', tab: 'discrete', histogram_mode: 'rare'}));
    assert.equal(first.output.histogram.mode, 'rare');

    const next = await ui.run({action: 'inspect', histogram_mode: 'frequent'});
    if (vetoes === 2) {
      assert.equal(succeeded(next).output.histogram.mode, 'frequent');
    } else {
      assert.equal(next.status, 'AMBIGUOUS');
      assert.equal(next.error.code, 'DQ_RESULT_UNCONFIRMED');
      assert.match(next.error.message, /stage=open_mode/);
      assert.equal(next.cleanup_complete, true);
    }
  });
}

test('detail search waits for a transient mask before recording its result', async () => {
  const ui = qualityFixture({ready: true, managedDetail: true, rememberMask: true});
  const result = await ui.run({action: 'inspect', detail_search: 'test'});
  const {detail} = succeeded(result).output;
  assert.equal(detail.search, 'test');
  assert.equal(ui.searches(), 1);
  assert.equal(ui.onGraph(), false);
  assert.equal(result.cleanup_complete, true);
});

test('opens the default table with a hidden, uninitialized mode selector and refuses other modes', async () => {
  const ui = qualityFixture({ready: true, hiddenPreviewType: true});
  for (const detail_mode of ['form', 'statistics']) {
    const result = await ui.run({action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_mode});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'DQ_TAB_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(ui.detailMenuOpen(), false);
  }
  assert.deepEqual(ui.metricClicks, []);
  const {output} = succeeded(await ui.run({action: 'read'}));
  assert.equal(output.active_tab, 'summary');
  assert.equal(output.detail_open, false);
  const table = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_mode: 'table',
  })).output;
  assert.equal(table.detail.mode, 'table');
  assert.equal(ui.detailMenuOpens(), 0);
});

test('refuses to disable both detail number columns before making changes', async () => {
  const ui = qualityFixture({ready: true});
  const result = await ui.run({action: 'inspect', show_row_number: false, show_record_number: false});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'DQ_SETTING_INVALID');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(succeeded(await ui.run({action: 'read'})).output.detail_open, false);
});

test('refuses to disable the only active detail number column', async () => {
  const ui = qualityFixture({ready: true});
  const first = await ui.run({action: 'inspect', show_row_number: false});
  assert.equal(first.status, 'FAILED', JSON.stringify(first));
  assert.equal(first.error.code, 'DQ_SETTING_INVALID');
  assert.equal(first.cleanup_complete, true);
  const retry = await ui.run({action: 'inspect', show_row_number: false});
  assert.equal(retry.status, 'NOT_APPLIED', JSON.stringify(retry));
  assert.equal(retry.error.code, 'DQ_SETTING_INVALID');
  assert.equal(retry.effect_possible, false);
  assert.equal(retry.cleanup_complete, true);
});

test('enables the other detail number column before disabling the active one', async () => {
  const ui = qualityFixture({ready: true});
  for (const show_row_number of [false, true]) {
    const {detail} = succeeded(await ui.run({
      action: 'inspect', show_row_number, show_record_number: !show_row_number,
    })).output;
    assert.equal(detail.show_row_number, show_row_number);
    assert.equal(detail.show_record_number, !show_row_number);
  }
});

test('serializes a style-only detail cell as null', async () => {
  const ui = qualityFixture({ready: true, detailValues: [{HorizontalAlignment: 2, Style: 2}]});
  const {detail} = succeeded(await ui.run({action: 'inspect', detail_open: true})).output;
  assert.deepEqual(detail.rows, [{Text: null, Amount: '0,00'}]);
});

test('inspect scopes metric clicks to the active result grid and keeps the two panels independent', async () => {
  const ui = qualityFixture({ready: true});
  const empty = succeeded(await ui.run({
    action: 'inspect', field: 'Amount', metric: 'qvitNullCount', detail_open: true, histogram_open: false,
  })).output;
  assert.equal(empty.detail.row_count, 0);
  assert.deepEqual(empty.detail.rows, []);
  assert.equal(empty.detail.mode, 'table');
  assert.equal(empty.histogram_open, false);

  const both = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_open: true, histogram_open: true,
    detail_mode: 'form', histogram_mode: 'frequent', show_row_number: true, show_record_number: true,
    histogram_offset: 1, histogram_max_rows: 1, detail_max_columns: 1,
  })).output;
  assert.equal(both.detail.field, 'Text');
  assert.equal(both.detail.mode, 'form');
  assert.equal(both.detail.show_row_number, true);
  assert.equal(both.detail.show_record_number, true);
  assert.deepEqual(both.detail.rows, [{Text: null}]);
  assert.equal(both.detail.columns_truncated, true);
  assert.equal(both.histogram.mode, 'frequent');
  assert.equal(both.histogram.rows[0].mark, 'Пустое');
  assert.equal(both.histogram.rows_truncated, true);

  const stats = succeeded(await ui.run({action: 'inspect', detail_mode: 'statistics', histogram_open: false})).output;
  assert.equal(stats.detail.mode, 'statistics');
  assert.equal(stats.histogram_open, false);
  const search = succeeded(await ui.run({action: 'inspect', detail_mode: 'table', detail_search: 'test'})).output;
  assert.equal(search.detail.search, 'test');
  assert.equal(ui.searches(), 1);
  assert.deepEqual(ui.metricClicks, ['continuous', 'discrete']);
});

test('inspect reads displayed browse values and maps Studio null cells to null', async () => {
  const ui = qualityFixture({ready: true});
  const {detail} = succeeded(await ui.run({action: 'inspect', detail_open: true})).output;
  assert.deepEqual(detail.rows, [{Text: null, Amount: '0,00'}]);
});

test('inspect scrolls an already mounted offscreen metric cell into the viewport', async () => {
  const ui = qualityFixture({ready: true});
  const {detail} = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitModa', detail_open: true,
  })).output;
  assert.equal(detail.metric, 'qvitModa');
  assert.deepEqual(ui.metricScrolls, [{block: 'nearest', inline: 'nearest'}]);
});

for (const metric of [undefined, 'qvitHistogram']) {
  test(`DQ-181 opens the field histogram with a hidden indicator (metric: ${metric})`, async () => {
    const ui = qualityFixture({ready: true, lockableHistogram: true});
    const configured = succeeded(await ui.run({action: 'configure', indicators: {qvitHistogram: false}})).output;
    assert.equal(configured.ready, true);
    assert.equal(configured.settings.indicators.qvitHistogram, false);
    const {histogram, histogram_open} = succeeded(await ui.run({
      action: 'inspect', field: 'Text', ...(metric && {metric}), histogram_open: true,
    })).output;
    assert.equal(histogram_open, true);
    assert.equal(histogram.field, 'Text');
    assert.deepEqual(histogram.rows.map(({mark}) => mark), ['A', 'Пустое']);
  });
}

test('DQ-181 reads open detail when selecting a field for a hidden histogram indicator', async () => {
  const ui = qualityFixture({ready: true, lockableHistogram: true});
  succeeded(await ui.run({action: 'configure', indicators: {qvitHistogram: false}}));
  const {detail: initialDetail} = succeeded(await ui.run({
    action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_open: true, return_to_scenario: false,
  })).output;
  assert.equal(initialDetail.row_count, 1);

  const {detail, histogram} = succeeded(await ui.run({
    action: 'inspect', field: 'Text', histogram_open: true, return_to_scenario: false,
  })).output;
  assert.equal(histogram.rows.length, 2);
  assert.equal(detail.row_count, 1);
  assert.deepEqual(detail.rows, initialDetail.rows);
  assert.equal(detail.metric, 'qvitQualityIndex');
});

test('DQ-181 reads detail when opening it with a hidden histogram indicator', async () => {
  for (const options of [{detail_open: true}, {detail_search: 'Test value'}]) {
    const ui = qualityFixture({ready: true, lockableHistogram: true, detailValues: ['Test value']});
    const configured = succeeded(await ui.run({action: 'configure', indicators: {qvitHistogram: false}})).output;
    assert.equal(configured.settings.indicators.qvitHistogram, false);
    assert.equal(configured.detail_open, false);

    const {detail, histogram, detail_open} = succeeded(await ui.run({
      action: 'inspect', field: 'Text', histogram_open: true, ...options, return_to_scenario: false,
    })).output;
    assert.equal(detail_open, true);
    assert.equal(histogram.rows.length, 2);
    assert.equal(detail.row_count, 1);
    assert.deepEqual(detail.rows, [{Text: 'Test value', Amount: '0,00'}]);
    assert.equal(detail.search, options.detail_search ?? null);
  }
});

for (const detail_open of [undefined, true, false]) {
  test(`DQ-181 requests the hidden histogram metric with detail already open (detail_open: ${detail_open})`, async () => {
    const ui = qualityFixture({ready: true, lockableHistogram: true});
    succeeded(await ui.run({action: 'configure', indicators: {qvitHistogram: false}}));
    succeeded(await ui.run({
      action: 'inspect', field: 'Text', metric: 'qvitNullCount', detail_open: true, return_to_scenario: false,
    }));

    const result = await ui.run({
      action: 'inspect', field: 'Text', metric: 'qvitHistogram', histogram_open: true,
      ...(detail_open !== undefined && {detail_open}), return_to_scenario: false,
    });
    if (detail_open === false) {
      const {output} = succeeded(result);
      assert.equal(output.detail_open, false);
      assert.equal(output.histogram_open, true);
      assert.equal(output.histogram.rows.length, 2);
    } else {
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'DQ_INDICATOR_INVALID');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
    }
  });
}

test('inspect accepts an empty local histogram before a field is selected', async () => {
  const ui = qualityFixture({ready: true, lockableHistogram: true});
  const {histogram} = succeeded(await ui.run({
    action: 'inspect', tab: 'discrete', histogram_open: true,
  })).output;
  assert.equal(histogram.row_count, 0);
  assert.deepEqual(histogram.rows, []);
});

test('inspect reads native detail pages and defaults back to the first page', async () => {
  const ui = qualityFixture({ready: true, detailValues: ['A', 'B', 'C', 'D', 'E']});
  const {detail: second} = succeeded(await ui.run({action: 'inspect', detail_page: 2})).output;
  assert.deepEqual(second.rows.map(({Text}) => Text), ['C', 'D']);
  assert.equal(second.page, 2);
  assert.equal(second.page_count, 3);
  assert.equal(second.page_size, 2);
  assert.equal(second.row_offset, 2);
  assert.equal(second.row_count, 5);
  assert.equal(second.rows_truncated, true);

  const {detail: last} = succeeded(await ui.run({action: 'inspect', detail_page: 3})).output;
  assert.deepEqual(last.rows.map(({Text}) => Text), ['E']);
  assert.equal(last.row_offset, 4);
  assert.equal(last.rows_truncated, true);
  assert.equal((await ui.run({action: 'inspect', detail_page: 4})).error.code, 'VISUALIZER_PAGE_OUT_OF_RANGE');

  const {detail: first} = succeeded(await ui.run({action: 'inspect'})).output;
  assert.deepEqual(first.rows.map(({Text}) => Text), ['A', 'B']);
  assert.equal(first.page, 1);
  assert.equal(first.row_offset, 0);
  assert.equal(first.row_count, 5);
  assert.equal(first.rows_truncated, true);

  succeeded(await ui.run({action: 'inspect', detail_mode: 'form'}));
  const {detail: table} = succeeded(await ui.run({action: 'inspect', detail_page: 2})).output;
  assert.equal(table.mode, 'table');
  assert.equal(table.page, 2);
  await assert.rejects(ui.run({action: 'inspect', detail_page: 0}), /detail_page/);
});

test('inspect reads buffered detail pages with local and absolute indexes', async () => {
  for (const bufferedDetail of ['page', 'absolute']) {
    const ui = qualityFixture({ready: true, bufferedDetail, detailValues: ['A', null, 'C', null, 'E']});
    const first = succeeded(await ui.run({action: 'inspect', detail_open: true})).output.detail;
    assert.deepEqual(first.rows, [{Text: 'A', Amount: '0,00'}, {Text: null, Amount: '0,00'}]);
    assert.equal(first.row_offset, 0);

    const second = succeeded(await ui.run({action: 'inspect', detail_page: 2})).output.detail;
    assert.deepEqual(second.rows, [{Text: 'C', Amount: '0,00'}, {Text: null, Amount: '0,00'}]);
    assert.equal(second.row_offset, 2);
    assert.equal(second.row_count, 5);
  }
});

test('inspect reads an empty buffered detail page', async () => {
  const ui = qualityFixture({ready: true, bufferedDetail: 'page', detailValues: []});
  const {detail} = succeeded(await ui.run({action: 'inspect', detail_open: true})).output;
  assert.deepEqual(detail.rows, []);
  assert.equal(detail.page, 1);
  assert.equal(detail.row_count, 0);
  assert.equal(detail.rows_truncated, false);
});

test('rejects invalid parameters, unsupported ports, inactive outputs and unavailable data before editing', async () => {
  const ui = qualityFixture();
  const cases = [
    [{action: 'configure', max_nulls_percent: -1}, 'DQ_SETTING_INVALID'],
    [{action: 'configure', max_nulls_percent: 101}, 'DQ_SETTING_INVALID'],
    [{action: 'configure', std_extreme: 0}, 'DQ_SETTING_INVALID'],
    [{action: 'configure', indicators: {qvitUnknown: true}}, 'DQ_INDICATOR_INVALID'],
    [{action: 'configure', selected_fields: ['missing']}, 'DQ_FIELD_UNAVAILABLE'],
    [{action: 'inspect', field: 'Text', metric: 'qvitNullCount'}, 'DQ_NOT_CALCULATED'],
    [{action: 'view', tab: 'discrete'}, 'DQ_NOT_CALCULATED'],
    [{action: 'read', output_port: 'Output_Var-0'}, 'VISUALIZER_VARIABLE_PORT'],
    [{action: 'read', output_port: 'Output_DataTree-0'}, 'VISUALIZER_TREE_PORT'],
  ];
  for (const [args, code] of cases) {
    const result = await ui.run(args);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, code);
  }
  ui.socket.Status = 2;
  assert.equal((await ui.run({action: 'read'})).error.code, 'VISUALIZER_INACTIVE');
  ui.socket.Status = 3;
  ui.model.FActiveViewGuid = null;
  assert.equal((await ui.run({action: 'read', view_guid: ui.otherGuid})).error.code, 'VISUALIZER_CARD_NOT_FOUND');
  ui.model.FViewDescList[ui.otherGuid] = ui.model.FViewDescList[ui.viewGuid];
  assert.equal((await ui.run({action: 'read'})).error.code, 'VISUALIZER_CARD_REQUIRED');
  assert.equal(ui.calculations(), 0);
  const calculated = qualityFixture({ready: true});
  assert.equal((await calculated.run({action: 'inspect', field: 'Amount', histogram_mode: 'rare'})).error.code,
    'DQ_TAB_UNAVAILABLE');
  const graph = qualityFixture({startOnGraph: true});
  assert.equal((await graph.run({action: 'read', node_id: 'missing'})).error.code, 'VISUALIZER_PREFLIGHT');
  const locked = createStudioFixture({readOnly: true}).workspaceContext;
  assert.throws(() => findStudioOp(tool).prepare({...request, action: 'read'}, locked), /VISUALIZER_SCENARIO_REQUIRED/);
});

test('budget drops complete preview rows and receipt validation rejects mismatch', async () => {
  const ui = qualityFixture({ready: true});
  ui.text.data.DisplayName = 'я'.repeat(25000);
  const result = succeeded(await ui.run({action: 'read', tab: 'discrete', row_offset: 0, max_rows: 1}));
  assert.equal(result.output.fields_truncated, true);
  assert.equal(result.output.results.rows_truncated, true);
  assert.equal(result.output.results.row_count, 2);
  assert.ok(previewWireSize(result) + Buffer.byteLength(JSON.stringify(result)) <= USER_PREVIEW_WIRE_BUDGET - 1000);
  assert.throws(() => findStudioOp(tool).validateReceipt({parameters: {
    ...request, row_offset: 0, max_rows: 1, action: 'read', return_to_scenario: false,
  }}, {...result, output: {...result.output, package_saved: true}}), /DQ_RESULT_UNCONFIRMED/);
});

test('a fresh QualityView calculates after Studio ignores the first click', async () => {
  const ui = qualityFixture({startOnGraph: true, overviewMask: true, ignoredCalculationClicks: 1});
  const result = await ui.run({action: 'calculate', create_if_missing: true, return_to_scenario: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.ready, true);
  assert.equal(ui.calculations(), 2);
  assert.equal(ui.onGraph(), true);
});

test('calculation stops retrying after three ignored clicks and returns to the scenario', async () => {
  const ui = qualityFixture({overviewMask: true, ignoredCalculationClicks: Infinity});
  const result = await ui.run({action: 'calculate', return_to_scenario: true});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.deepEqual(result.error, {code: 'DQ_RESULT_UNCONFIRMED', message: 'DQ_RESULT_UNCONFIRMED (stage=ready)'});
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.calculations(), 3);
  assert.equal(ui.onGraph(), true);
});

test('a submitted calculation without ready readback remains uncertain without a replay', async () => {
  for (const stallCalculation of [true, 'clear_calculating']) {
    const ui = qualityFixture({stallCalculation});
    const result = await ui.run({action: 'calculate'});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.deepEqual(result.error, {code: 'DQ_RESULT_UNCONFIRMED', message: 'DQ_RESULT_UNCONFIRMED (stage=ready)'});
    assert.equal(ui.calculations(), 1);
  }
});

test('a failed calculation click returns the serialized runner receipt with cleanup and stage', async () => {
  const ui = qualityFixture({failCalculation: true});
  const result = await ui.run({action: 'calculate'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.deepEqual(result.error, {code: 'DQ_RESULT_UNCONFIRMED', message: 'DQ_RESULT_UNCONFIRMED (stage=control)'});
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.calculations(), 1);
});

test('a failed detail mode change closes the menu and leaves the reused card open', async () => {
  const ui = qualityFixture({ready: true, failDetailMode: true});
  const result = await ui.run({action: 'inspect', detail_mode: 'form', return_to_scenario: false});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'DQ_RESULT_UNCONFIRMED');
  assert.equal(ui.detailMenuOpen(), false);
  assert.equal(ui.model.FActiveViewGuid, ui.viewGuid);
  assert.equal(result.cleanup_complete, true);
});

for (const feedback of ['message', 'toast']) {
  test(`a failed search closes its ${feedback} and menu before returning from the reused card to the scenario`, async () => {
    const ui = qualityFixture({ready: true, failSearch: feedback});
    const result = await ui.run({action: 'inspect', detail_search: 'missing', return_to_scenario: true});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'DQ_RESULT_UNCONFIRMED');
    assert.equal(ui.searchOverlaysOpen(), false);
    assert.equal(ui.onGraph(), true);
    assert.equal(result.cleanup_complete, true);
  });
}

test('an unclosed menu on the reused card leaves cleanup unconfirmed', async () => {
  const ui = qualityFixture({ready: true, failDetailMode: true, stuckDetailMenu: true});
  const result = await ui.run({action: 'inspect', detail_mode: 'form', return_to_scenario: false});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'DQ_RESULT_UNCONFIRMED');
  assert.equal(ui.detailMenuOpen(), true);
  assert.equal(result.cleanup_complete, false);
});

test('an unconfirmed return from the reused card leaves cleanup unconfirmed after closing the menu', async () => {
  const ui = qualityFixture({ready: true, failDetailMode: true, stallReturn: true});
  const result = await ui.run({action: 'inspect', detail_mode: 'form', return_to_scenario: true});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'DQ_RESULT_UNCONFIRMED');
  assert.equal(ui.detailMenuOpen(), false);
  assert.equal(ui.onGraph(), false);
  assert.equal(result.cleanup_complete, false);
});

function succeeded(result) {
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result).slice(0, 1000));
  assert.equal(result.output.package_saved, false);
  return result;
}

function qualityFixture({
  ready = false, startOnGraph = false, selectedWithHiddenLauncher = false,
  stallCalculation = false, failCalculation = false, ignoredCalculationClicks = 0, overviewMask = false, extraMask,
  detailValues = [null], bufferedDetail, managedDetail = false, failDetailMode = false, stuckDetailMenu = false,
  failSearch, searchMiss = false, stallReturn = false, deferredSettings = false, chainedTabs = false, overviewTotal, delayedOverview = false, emptyOverview = false, offsetTabs = false,
  customSorters = false, hiddenPreviewType = false, staleMasksOnSort = false, activeContainerMask, rejectSetting = false, lockableHistogram = false, rememberMask = false,
  menuVetoes = {}, metricBlock,
} = {}) {
  const ui = createStudioFixture();
  const {document, controller, workflow, workspaceContext, addElement, components, prepReceipt} = ui;
  const ref = workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  const scenario = controller.FController;
  const {prefix} = ref;
  const portGuid = '11111111-1111-1111-1111-111111111111';
  const viewGuid = '22222222-2222-2222-2222-222222222222';
  const otherGuid = '33333333-3333-3333-3333-333333333333';
  const node = {FGuid: request.node_id, data: {Status: 4}, FCell: {}};
  const socket = {Status: 3};
  const output = {FGuid: portGuid, FType: 1, parent: node, data: {Socket: socket}, FCell: {parent: node.FCell}};
  node.FPorts = [{FCollection: [output]}];
  prepReceipt.qualityTarget = {node, output, socket, outputTid: prefix + ';Graph;Source;' + request.output_port};
  const viewsTid = prefix + ';ViewsForm';
  const viewsRoot = addElement(document.body, 'div', {
    tid: viewsTid, ext: {isMasked: () => activeContainerMask === 'viewsRoot'},
  });
  const root = addElement(viewsRoot, 'div', {
    tid: viewsTid + ';QualityView', ext: {isMasked: () => activeContainerMask === 'root'},
  });
  const markContainers = () => {
    viewsRoot.classList.add('bg-mask-message');
    root.classList.add('bg-mask-message');
  };
  if (activeContainerMask) markContainers();
  if (activeContainerMask === 'message') addElement(root, 'div', {className: 'x-mask-msg'});
  let x = 20;
  const el = (parent, tid, props = {}, activate) => {
    const element = addElement(parent, 'div', {tid, ext: props});
    element.rect = {x, y: 120, width: 12, height: 12};
    element.getBoundingClientRect = () => {
      const {x, y, width, height} = element.rect;
      return {x, y, width, height, top: y, right: x + width, bottom: y + height};
    };
    x += 16;
    element.activate = activate;
    return element;
  };
  const make = (...args) => components.get(el(...args).id);
  const panel = make(viewsRoot, viewsTid + ';cntPorts;' + portGuid);
  class ViewsForm {}
  class QualityView {}
  class QualityViewVendor {}
  const base = Object.assign(new QualityView(), {FView: {el: {dom: root}}, FStatus: 4, FReadyFlag: ready, FCalculating: false, Items: {}});
  const model = Object.assign(new ViewsForm(), {
    FView: {el: {dom: viewsRoot}}, FModelNode: node.data, FActiveViewGuid: viewGuid,
    FPortList: {[portGuid]: {Type: 0, Panel: panel}},
    FViewDescList: {[viewGuid]: {PortPanel: panel, Vendor: new QualityViewVendor(), BaseView: base}},
  });
  controller.Node.data.node = {ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data};
  controller.FController = model;
  const cardContext = controller.Node.data.node;

  const items = base.Items;
  const makeButton = (id, activate, parent = root, props = {}) => make(parent, id, {pressed: false, ...props}, activate);
  const canOpenMenu = key => {
    let attempts = 0;
    return () => ++attempts === 1 || attempts > 1 + (menuVetoes[key] ?? 0);
  };
  const store = rows => {
    let current;
    const collection = {items: rows};
    return {
      isLoaded: () => true, getData: () => collection, getCount: () => collection.items.length,
      indexOf: row => collection.items.indexOf(row),
      getSorters: () => ({getAt: () => current, removeAll: () => {current = undefined;}}),
      sort: (key, direction) => {
        current = {
          getProperty: () => customSorters && key !== 'Index' ? null : key,
          getId: () => key,
          getDirection: () => direction,
        };
        collection.items.sort((a, b) => (direction === 'ASC' ? 1 : -1) * (a.data.Index - b.data.Index));
      },
    };
  };
  const rec = data => ({data, set: (key, value) => {data[key] = value;}});
  const field = (Name, Index, DataKind = 2, DataType = 5, Selected = true) => rec({
    Name, DisplayName: Name, Index, DataKind, DataType, Selected, Calculated: (1 << 22) - 1, NotAvailable: 0,
    StatisticValues: Array.from({length: 22}, (_, i) => i === 1 ? Number(Name === 'Text') : i),
  });
  const text = field('Text', 1), amount = field('Amount', 0, 1, 3), flag = field('Flag', 2, 2, 1, false);
  const fields = [text, flag, amount];
  const dataset = QUALITY.dataset.map((_, ParamId) => rec({ParamId, ProgressValue: {Text: ParamId === 0 ? 'Стандартное отклонение' : '5'}}));
  base.FDataSetQualityStore = store(dataset);
  base.FDataSetQualityStore.getTotalCount = () => 0;
  const grids = {summary: store(fields), discrete: store([text, flag]), continuous: store([amount])};
  if (delayedOverview) {
    const source = store([]);
    const collection = source.getData();
    let attempts = 0;
    source.loadCount = 0;
    source.isLoaded = () => {
      if (++attempts === 3) {
        collection.items = emptyOverview ? [] : fields;
        source.loadCount = 1;
      }
      return source.loadCount > 0;
    };
    base.FColumnsStatsStore = source;
    grids.summary = {...source, getSource: () => source};
  }
  if (chainedTabs) {
    grids.summary.getTotalCount = () => overviewTotal ?? fields.length;
    for (const chained of [grids.discrete, grids.continuous]) {
      chained.isFiltered = () => true;
      chained.getSource = () => grids.summary;
      chained.getData().getSource = () => grids.summary.getData();
    }
  }
  let activeTab = 'summary', position, tabFrames = 0;
  const updateTabOffsets = () => {
    for (const [tab, [, grid]] of Object.entries(QUALITY.tabs)) {
      items[grid].el.dom.rect.y = tab === activeTab && !tabFrames ? 120 : -9895;
    }
  };
  const selectTab = selected => {
    activeTab = selected;
    for (const [tab, [btn, grid]] of Object.entries(QUALITY.tabs)) {
      items[btn].pressed = tab === selected;
      items[btn].disabled = !base.FReadyFlag && tab !== 'summary';
      if (!offsetTabs) items[grid].el.dom.style.display = tab === selected ? '' : 'none';
    }
    if (offsetTabs) updateTabOffsets();
  };
  const column = (tab, key) => ({
    dataIndex: key, sortable: true, getItemId: () => key, fireEvent: () => true,
    setHidden(hidden) {
      this.hidden = hidden;
      if (!hidden && key === 'qvitMean') base.SetReadyFlag(false);
    },
    sort: direction => {
      assert.equal(tabFrames, 0, 'sort must wait for the tab to move onscreen');
      grids[tab].sort(key, direction);
      if (staleMasksOnSort && tab === 'discrete') markContainers();
    },
  });
  const metricClicks = [], metricScrolls = [];
  let histogramCell, histogramColumn, histogramSelection;
  for (const [tab, [btn, grid]] of Object.entries(QUALITY.tabs)) {
    const cols = [column(tab, tab === 'summary' ? 'colOverviewSelected' : 'qvitMean')];
    const nameColumn = column(tab, 'DisplayName');
    const qualityColumn = column(tab, 'qvitQualityIndex');
    let nameCell, qualityCell;
    if (tab === 'discrete') {
      histogramColumn = column(tab, 'qvitHistogram');
      cols.push(nameColumn, histogramColumn, column(tab, 'qvitNullCount'));
      if (lockableHistogram) {
        nameColumn.locked = true;
        cols.splice(0, 1, qualityColumn);
      }
    }
    items[btn] = makeButton(btn, () => {
      if (offsetTabs) tabFrames = 3;
      selectTab(tab);
    });
    items[grid] = make(root, grid, {
      getStore: () => grids[tab], getColumnManager: () => ({getColumns: () => cols}),
      getSelectionModel: () => ({getSelection: () => histogramSelection ? [histogramSelection] : []}),
      getView: () => ({
        getNavigationModel: () => ({getPosition: () => position}),
        getCell: (row, col) => {
          if (row !== text) return null;
          const cell = col === nameColumn ? nameCell : col === qualityColumn ? qualityCell : null;
          return lockableHistogram && cell ? {dom: cell} : cell;
        },
      }),
    });
    if (tab === 'discrete') {
      if (offsetTabs) {
        el(items[grid].el.dom, 'qvitNullCount');
        el(items[grid].el.dom, 'qvitNullCount_1').rect.y = -9895;
      }
      nameCell = el(items[grid].el.dom, 'colDiscreteField_1', {}, () => {
        if (!lockableHistogram) position = {record: text, column: nameColumn};
      });
      if (lockableHistogram) {
        qualityCell = el(items[grid].el.dom, 'quality-index-cell', {}, () => {histogramSelection = text;});
      }
      histogramCell = el(items[grid].el.dom, 'qvitHistogram_1', {}, () => {
        position = {record: text, column: histogramColumn};
      });
    }
    for (const row of tab === 'continuous' ? [amount, text] : tab === 'discrete' ? [text, amount] : []) {
      el(items[grid].el.dom, 'qvitNullCount_' + row.data.Index, {}, () => {
        assert.equal(activeTab, tab);
        metricClicks.push(tab);
        if (metricBlock !== 'unconfirmed') position = {record: row, column: {dataIndex: 'qvitNullCount'}};
      });
    }
  }
  const moda = el(items.grdDiscreteFields.el.dom, 'qvitModa_1', {}, () => {
    position = {record: text, column: {dataIndex: 'qvitModa'}};
  });
  const modaX = moda.rect.x;
  moda.rect.x = 1217;
  moda.scrollIntoView = ({block, inline}) => {
    metricScrolls.push({block, inline});
    if (inline === 'nearest') moda.rect.x = modaX;
  };
  const hit = document.elementFromPoint.bind(document);
  document.elementFromPoint = (x, y) => x < 1200 ? hit(x, y) : null;
  const overviewBody = overviewMask && addElement(items.grdOverviewFields.el.dom, 'div', {
    tid: viewsTid + ';QualityView;grdOverviewFields;grd-1',
    className: 'grid-quality-overview empty-mask',
  });
  const addMask = (parent, className) => {
    const element = addElement(parent, 'div', {className});
    const checkVisibility = element.checkVisibility.bind(element);
    element.checkVisibility = () => root.checkVisibility() && checkVisibility();
    return element;
  };
  const mask = overviewBody && addMask(overviewBody, 'x-mask x-border-box');
  if (mask && ready) mask.style.display = 'none';
  if (extraMask) addMask(extraMask === 'foreign' ? root : overviewBody,
    extraMask === 'message' ? 'x-mask-msg' : 'x-mask x-border-box');
  base.SetReadyFlag = value => {
    base.FReadyFlag = value;
    if (mask) mask.style.display = value ? 'none' : '';
    selectTab(value ? activeTab : 'summary');
  };
  selectTab('summary');
  let calculations = 0;
  items.btnCalculateQualityStatistics = makeButton('btnCalculateQualityStatistics', () => {
    calculations++;
    if (failCalculation) throw Error('Calculation click failed');
    if (calculations <= ignoredCalculationClicks) return;
    base.FCalculating = true;
    if (stallCalculation) return;
    const count = fields.filter(row => row.data.Selected).length;
    dataset[1].data.ProgressValue.Text = String(count);
    if (!count) dataset[6].data.ProgressValue.Text = '0,00';
    if (!saved.get('cntIndicators;qvitHistogram')) {
      histogramColumn.hidden = true;
      histogramCell.remove();
    }
    base.FCalculating = false;
    base.SetReadyFlag(true);
  });
  items.btnPercentAbsolute = makeButton('btnPercentAbsolute', () => {items.btnPercentAbsolute.pressed = !items.btnPercentAbsolute.pressed;});
  items.grdDataSetQuality = make(root, 'grdDataSetQuality', {collapsed: false});
  const splitter = el(root, 'cntOverview;bordersplitter');
  const collapseHandle = el(splitter, 'splitter', {}, () => {
    const collapsed = items.grdDataSetQuality.collapsed ? false : 'right';
    items.grdDataSetQuality.collapsed = collapsed;
    collapseHandle.className = 'x-collapse-el x-layout-split-' + (collapsed ? 'left' : 'right');
  });
  collapseHandle.className = 'x-collapse-el x-layout-split-right';
  Object.assign(collapseHandle.rect, {width: 4, height: 15});
  for (const [key, btn] of [['pnlPreview', 'btnShowPreview'], ['pnlHistogram', 'btnShowHistogram']]) {
    const target = items[key] = make(root, key);
    target.el.dom.style.display = 'none';
    items[btn] = makeButton(btn, () => {
      const wasOpen = target.el.dom.style.display !== 'none';
      target.el.dom.style.display = wasOpen ? 'none' : '';
    });
  }
  const detail = items.pnlPreview.el.dom, histogram = items.pnlHistogram.el.dom;
  const searchEngine = {};
  const allDetailRows = detailValues.map(Text => rec({
    Text: Text && typeof Text === 'object' ? Text : {ValueText: Text ?? 'Пустое', IsNull: Text === null},
    Amount: {ValueText: '0,00', IsNull: false},
  }));
  const proxy = {FPageIndex: 0, FPageSize: 2, FTotalRowCount: allDetailRows.length};
  let detailRows = allDetailRows.slice(0, proxy.FPageSize);
  const detailStore = store(detailRows);
  if (bufferedDetail) {
    const pageMap = {};
    Object.assign(detailStore, {
      isBufferedStore: true,
      getData: () => pageMap,
      getAt: index => {
        assert.ok(detailRows.length, 'empty buffered store has no records to read');
        return detailRows[index - (bufferedDetail === 'absolute' ? proxy.FPageIndex * proxy.FPageSize : 0)];
      },
      getCount: () => bufferedDetail === 'absolute' ? allDetailRows.length : detailRows.length,
    });
  }
  detailStore.getTotalCount = detailStore.getCount;
  const browse = {FBrowseViewSearch: searchEngine, FBrowseViewDataProxyController: proxy};
  browse.FBrowseViewPagingPanel = {
    Owner: browse,
    SetPageIndex(index) {
      proxy.FPageIndex = index;
      const offset = index * proxy.FPageSize;
      detailRows = allDetailRows.slice(offset, offset + proxy.FPageSize);
      if (!bufferedDetail) detailStore.getData().items = detailRows;
    },
  };
  const viewController = {};
  const embedded = addElement(detail, 'div', {tid: viewsTid + ';EmbeddedBrowseView',
    ext: {...(managedDetail ? {} : browse), getController: () => viewController}});
  browse.FBrowseViewPagingPanel.Owner = components.get(embedded.id);
  if (managedDetail) {
    base.FPreviewController = {
      FDetailingType: 1,
      FViewManagers: {
        0: {FBrowseView: {FBrowseViewSearch: {}}},
        1: {FController: {FBrowseViewSearch: searchEngine}, FView: {FBrowseViewDataProxyController: proxy}},
      },
    };
  }
  make(embedded, viewsTid + ';EmbeddedBrowseView;grdData', {
    ownerCt: managedDetail ? {Controller: {FBrowseViewPagingPanel: browse.FBrowseViewPagingPanel}} : undefined,
    getController: () => viewController,
    getStore: () => detailStore,
    getColumnManager: () => ({getColumns: () => [{dataIndex: 'Text'}, {dataIndex: 'Amount'}]}),
  });
  const rowNo = makeButton('btnShowRowNo', () => toggleNumber(rowNo), detail, {pressed: true, disabled: true});
  const recNo = makeButton('btnShowRecNo', () => toggleNumber(recNo), detail);
  function toggleNumber(button) {
    assert.equal(Boolean(button.disabled), false);
    button.pressed = !button.pressed;
    rowNo.disabled = !recNo.pressed;
    recNo.disabled = !rowNo.pressed;
  }
  let query, searchFeedback, searches = 0;
  make(embedded, 'cbbHeaderSearch', {getValue: () => query, setValue(value) {
    query = value;
    searchButton.disabled = !value;
  }});
  const searchMenu = addElement(document.body, 'div', {className: 'x-menu'});
  searchMenu.style.display = 'none';
  const canOpenSearch = canOpenMenu('btnHeaderSearch');
  const searchToastBaselines = [];
  const searchButton = makeButton('btnHeaderSearch', undefined, embedded, {
    disabled: true,
    showMenu: () => {
      searchToastBaselines.push(prepReceipt.qualitySearch.toasts);
      if (canOpenSearch()) searchMenu.style.display = '';
    },
    getMenu: () => ({el: {dom: searchMenu}}),
  });
  makeButton('btnFind', () => {
    searches++;
    if (failSearch || searchMiss === true || searchMiss === query) {
      const modal = failSearch === 'message';
      searchFeedback = addElement(document.body, 'div', modal
        ? {tid: 'msgbox', className: 'x-message-box'} : {tid: 'toast', className: 'x-window bg-notify-msg-color-info'});
      searchFeedback.textContent = 'Совпадений не найдено';
      makeButton(modal ? 'msgbox;tlb;ok' : 'toast;p.h;close', () => searchFeedback.remove(), searchFeedback);
      if (failSearch) throw Error('Search click failed');
      return;
    }
    searchEngine.FSearchParamsCached = {SearchText: query};
  }, searchMenu);
  makeButton('btnSearchCancel', () => {searchMenu.style.display = 'none';}, searchMenu);
  make(histogram, 'grdHistogram', {getStore: () => {
    const selected = lockableHistogram ? histogramSelection : position?.record;
    if (selected === text) return store([
      rec({Index: 0, Mark: 'A', RefCount: 2, ValueType: 0}), rec({Index: 1, Mark: '', RefCount: 1, ValueType: 5}),
    ]);
    return {...store([]), isLoaded: () => false, loadCount: 0};
  }});
  let detailMenuOpens = 0;
  const makeMode = (key, modes, parent) => {
    const menuEl = addElement(document.body, 'div', {className: 'x-menu'});
    menuEl.style.display = 'none';
    const menu = {el: {dom: menuEl}, hide: () => {
      if (!stuckDetailMenu || key !== 'btnPreviewType') menuEl.style.display = 'none';
    }};
    let selected = null;
    const canOpen = canOpenMenu(key);
    const cmp = makeButton(key, undefined, parent, {
      showMenu: () => {
        if (key === 'btnPreviewType') detailMenuOpens++;
        if (canOpen()) menuEl.style.display = '';
      },
      getActiveItem: () => selected,
      getMenu: () => menu,
    });
    for (const item of Object.values(modes)) {
      const menuItem = makeButton(item, () => {
        if (failDetailMode && key === 'btnPreviewType') throw Error('Detail mode click failed');
        selected = menuItem;
        menu.hide();
      }, menuEl, {getItemId: () => item});
      if (key !== 'btnPreviewType' || !hiddenPreviewType) selected ??= menuItem;
    }
    return cmp;
  };
  items.btnPreviewType = makeMode('btnPreviewType', QUALITY.detailModes, detail);
  if (hiddenPreviewType) items.btnPreviewType.el.dom.style.display = 'none';
  makeMode('btnHistogramDisplayType', QUALITY.histogramModes, histogram);
  const saved = new Map([
    ...QUALITY.indicators.map((id, i) => ['cntIndicators;' + id, i < 15 || i > 19]),
    ...Object.values(QUALITY.thresholds).map((id, i) => [id, [3, 5, 1.5, 3, 50][i]]),
    ['rbDetectSko', true], ['rbDetectQuartile', false],
  ]);
  const committedIndicators = new Map([...saved].filter(([key]) => key.startsWith('cntIndicators;')));
  base.FIndicatorsStore = {
    getModifiedRecords: () => [...committedIndicators.keys()].filter(key => saved.get(key) !== committedIndicators.get(key)),
  };
  let indicatorRejects = 0;
  let dialog;
  items.btnIndicatorsSettings = makeButton('btnIndicatorsSettings', () => {
    const controls = new Map();
    dialog = addElement(document.body, 'div', {
      className: 'x-window', ext: {
        $className: 'bg.viewers.dataquality.view.QualityViewSettings',
        ...(deferredSettings && {query: selector => controls.get(selector) ?? []}),
      },
    });
    const working = new Map(saved);
    for (const id of saved.keys()) {
      const control = {
        getValue: () => working.get(id),
        setValue: value => {
          working.set(id, rejectSetting && id === QUALITY.thresholds.max_nulls_percent && value === 75 ? 70 : value);
          if (id.startsWith('rbDetect')) working.set(id === 'rbDetectSko' ? 'rbDetectQuartile' : 'rbDetectSko', !value);
        },
      };
      const itemId = id.split(';').at(-1);
      if (deferredSettings) controls.set('[itemId=' + itemId + ']', [control]);
      if (!deferredSettings || id.startsWith('cntIndicators;')) {
        addElement(dialog, 'div', {tid: id, ext: control});
      }
    }
    const close = () => {dialog.remove(); x = 740;};
    x = 740;
    makeButton('btnApply', () => {
      if ([...working].some(([key, value]) => saved.get(key) !== value)) {
        for (const [key, value] of working) saved.set(key, value);
        base.SetReadyFlag(false);
      }
      close();
    }, dialog);
    makeButton('btnCancel', () => {
      for (const [key, value] of committedIndicators) saved.set(key, value);
      indicatorRejects++;
      close();
    }, dialog);
  });
  const graph = addElement(document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  const nodeTid = prefix + ';Graph;Source';
  let nodeSelected = selectedWithHiddenLauncher;
  const show = isGraph => {
    graph.style.display = isGraph ? '' : 'none';
    viewsRoot.style.display = isGraph ? 'none' : '';
    root.style.display = 'none';
    controller.Node.data.node = isGraph ? workflow : cardContext;
    controller.FController = isGraph ? scenario : model;
    model.FActiveViewGuid = null;
  };
  const drawing = el(graph, nodeTid, {}, () => {
    nodeSelected = true;
    launcher.style.display = '';
  });
  const launcher = el(graph, nodeTid + ';Visualizers', {}, () => show(false));
  if (selectedWithHiddenLauncher) launcher.style.display = 'none';
  const breadTid = prefix + ';workflow-crumb';
  ref.navigation_path = [{tid: breadTid}];
  el(document.body, breadTid, {_node: {data: {node: workflow}}}, () => {
    if (!stallReturn) show(true);
  });
  scenario.FDiagram = {
    FNodes: {FCollection: [node]}, TestIdentifier: {GetId: () => nodeTid + ';' + request.output_port},
    FmxGraph: {container: graph, getSelectionCells: () => nodeSelected ? [node.FCell] : [],
      view: {getState: () => ({shape: {node: drawing}})}},
  };
  graph.style.display = 'none';
  if (startOnGraph) {
    const card = model.FViewDescList[viewGuid];
    delete model.FViewDescList[viewGuid];
    let vendorSelected = false;
    el(viewsRoot, viewsTid + ';colVendors_Визуализаторы>Табличное_представление>Качество_данных;TreeText',
      {}, () => {vendorSelected = true;});
    model.FCardsContextMenu = {};
    model.Items = {pnlVendors: make(viewsRoot, 'pnlVendors', {
      getSelectionModel: () => ({getSelection: () => vendorSelected
        ? [{data: {text: 'Качество данных', vendor: true}}] : []}),
    })};
    el(panel.el.dom, viewsTid + ';ViewerAddCard', {}, () => {model.FViewDescList[viewGuid] = card;});
    card.ViewerCard = {FView: make(panel.el.dom, viewsTid + ';ViewerCard', {}, () => {
      root.style.display = '';
      model.FActiveViewGuid = viewGuid;
    })};
    show(true);
  }
  const clock = class extends Date {
    static current = Date.now();
    static now() {return this.current += 250;}
  };
  let transientMask, maskTicks = 2;
  let metricMask, metricMaskTicks = 4, metricPlanned = false;
  const page = {
    ...ui.page,
    async waitForTimeout() {
      if (stallCalculation === 'clear_calculating') base.FCalculating = false;
      if (metricBlock === 'transient' && metricMask && --metricMaskTicks === 0) metricMask.remove();
    },
    async evaluate(code, arg) {
      if (typeof code !== 'string') return ui.page.evaluate(code, arg);
      const result = await runInNewContext(code, ui.globals);
      if (tabFrames && --tabFrames === 0) updateTabOffsets();
      if (transientMask && maskTicks > 0 && --maskTicks === 0) transientMask.remove();
      if (rememberMask && !transientMask && result && code.includes('"step":"snapshot"')) {
        transientMask = addMask(root, 'x-mask x-border-box');
      }
      if (metricBlock === 'permanent' && result?.metric && code.includes('"step":"plan"')) metricPlanned = true;
      if (metricPlanned && result && code.includes('"step":"tab"')) {
        metricMask = addMask(root, 'bg-mask-message');
        metricPlanned = false;
      }
      return structuredClone(result);
    },
    mouse: {
      click: async (x, y) => {
        const target = document.elementFromPoint(x, y);
        if (metricBlock === 'transient' && !metricMask && target?.getAttribute('data-tid') === 'qvitNullCount_1') {
          metricMask = addMask(root, 'bg-mask-message');
          metricMask.rect = target.rect;
        }
        return document.elementFromPoint(x, y)?.activate?.();
      },
      move: async () => {},
    },
  };
  const actionRuntime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => code.includes('function workspaceUiCapability(') ? {
      status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1', operation_id: 'observe',
      phase: 'observed', effect_possible: false, error: null, trace: [],
      output: {origin: new URL(workspaceContext.studioWorkspace.loginomUrl).origin,
        loginom_build: '7.4.2', authenticated: true, workflow_ref: ref, ui: {elements: []}},
    } : runInNewContext(code, {Date: clock})(page),
  });
  let operation = 0;
  return {text, socket, model, viewGuid, otherGuid, metricClicks, metricScrolls, searchToastBaselines,
    runtime: actionRuntime, finishReturn: () => show(true),
    calculations: () => calculations, searches: () => searches, indicatorRejects: () => indicatorRejects,
    detailMenuOpens: () => detailMenuOpens,
    detailMenuOpen: () => items.btnPreviewType.getMenu().el.dom.style.display !== 'none',
    searchOverlaysOpen: () => searchFeedback?.isConnected === true || searchMenu.style.display !== 'none',
    onGraph: () => graph.style.display !== 'none',
    run: params => actionRuntime.runStudioOp(findStudioOp(tool), {
      ...request, operation_id: 'quality-' + ++operation, return_to_scenario: false, ...params,
    })};
}

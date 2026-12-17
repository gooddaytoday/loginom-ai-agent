import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCubeHeaderId } from '../lib/studio-ops/visualizer-cube-layout-helpers.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';

test('Cube detail statistics is available through the typed Studio operation registry', () => {
  const operation = findStudioOp('dock_visualizer_cube_detail_stats');
  assert.equal(operation?.action.action_key, 'visualizer.cube_detail_stats');
});

test('Cube detail addresses a unique subtotal by exact header identity and distinguishes its facts', async () => {
  const { resolveCubeDetailCell } = await import('../lib/studio-ops/visualizer-cube-detail-stats-browser.mjs');
  const { createStudioFixture } = await import('./support/studio-fixture.mjs');
  const fixture = createStudioFixture();
  const cell = () => fixture.addElement(fixture.document.body, 'td');
  const id = { DW0: 1, DW1: 2, DW2: 3, DW3: 4 };
  const grid = {
    FRowHeadersRaw: [
      [{ Caption: 'North', HeaderID: id }, { Caption: 'A' }],
      [{ Caption: 'North', HeaderID: id }, { Caption: 'Subtotal', Total: true }],
    ],
    FColHeadersRaw: [
      [{ Caption: 'Total', Total: true }, { CaseNode: { CaseName: 'Amount' } }],
      [{ Caption: 'Total', Total: true }, { CaseNode: { CaseName: 'Quantity' } }],
    ],
    FCellEls: [[cell(), cell()], [cell(), cell()]],
  };

  const cell_path = { row_path: ['1:2:3:4', 'Subtotal'], col_path: ['Total'] };
  assert.deepEqual(resolveCubeDetailCell(grid, { cell_path }, normalizeCubeHeaderId), { refusal: 'CUBE_CELL_AMBIGUOUS' });
  assert.deepEqual(resolveCubeDetailCell(grid, { cell_path: { ...cell_path, fact: 'Amount' } }, normalizeCubeHeaderId),
    { row_index: 1, col_index: 0 });
  assert.deepEqual(resolveCubeDetailCell(grid, { cell: { row_index: 0, col_index: 1 } }, normalizeCubeHeaderId),
    { row_index: 0, col_index: 1 });
  assert.deepEqual(resolveCubeDetailCell(grid, { cell: { row_index: 2, col_index: 0 } }, normalizeCubeHeaderId),
    { refusal: 'CUBE_CELL_NOT_FOUND' });
});

test('Cube detail matches a merged dimension and fact with the native aggregation type', async () => {
  const { resolveCubeDetailCell } = await import('../lib/studio-ops/visualizer-cube-detail-stats-browser.mjs');
  const grid = {
    FRowHeadersRaw: [[{ Caption: 'A', Level: 0, CaseNode: { CaseName: 'Amount', Type: 0, DisplayFunctionType: 1 } }]],
    FColHeadersRaw: [[{ Caption: 'Total', Level: 0, Total: true }]],
    FCellEls: [[{}]],
  };
  const cell_path = { row_path: ['A'], col_path: ['Total'], fact: 'Amount', agg: 0, display: 1 };
  assert.deepEqual(resolveCubeDetailCell(grid, { cell_path }, normalizeCubeHeaderId), { row_index: 0, col_index: 0 });
  assert.deepEqual(resolveCubeDetailCell(grid, { cell_path: { ...cell_path, agg: 1 } }, normalizeCubeHeaderId),
    { refusal: 'CUBE_CELL_NOT_FOUND' });
});

test('Detail row count keeps zero distinct from a missing or inconsistent Studio result', async () => {
  const { readCubeDetailRowCount } = await import('../lib/studio-ops/visualizer-cube-detail-stats-browser.mjs');
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 16\u00a0667', 16667), 16667);
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 0', 0), 0);
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 2', 0), null);
  assert.equal(readCubeDetailRowCount('Не вычислено', 0), null);
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 2 из 20', 2), null);
});

test('the typed operation waits for the selected statistics and reads native values without inventing Variant numbers', async () => {
  const { runInNewContext } = await import('node:vm');
  const { createActionRuntime } = await import('../lib/executor.mjs');
  const { createStudioFixture } = await import('./support/studio-fixture.mjs');
  const f = createStudioFixture();
  const { document, prepReceipt, workspaceContext, workflow, controller, addElement, globals, makeStore } = f;
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const guid = '11111111-1111-1111-1111-111111111111';
  const portGuid = '22222222-2222-2222-2222-222222222222';
  const viewTid = workflow_ref.prefix + ';ViewsForm';
  const cubeTid = viewTid + ';CubeView';
  const statTid = cubeTid + ';EmbeddedStatView';
  const views = addElement(document.body, 'div', { tid: viewTid });
  const panel = { el: { dom: addElement(views, 'div', { tid: viewTid + ';cntPorts;' + portGuid }) } };
  const cube = addElement(views, 'div', { tid: cubeTid });
  const cell = addElement(cube, 'td', { rect: { x: 100, y: 120, width: 30, height: 15 } });
  const enableDetailing = addElement(cube, 'button', { tid: cubeTid + ';btnDetailing',
    ext: { enableToggle: true, pressed: true } });
  const detailingButton = globals.Ext.getCmp(enableDetailing.id);
  const detailPanel = addElement(cube, 'div', { tid: cubeTid + ';pnlDetailing' });
  const embedded = addElement(detailPanel, 'div', { tid: statTid });
  const toolbar = addElement(embedded, 'div', { tid: statTid + ';tlbTopToolBar' });
  const label = addElement(toolbar, 'span', { tid: statTid + ';lblRowCount', text: 'Кол-во строк данных: 99' });
  const selected = [];
  let fieldStore;
  const columns = addElement(embedded, 'div', { tid: statTid + ';grdStatisticsInColumns', ext: {
    getStore: () => fieldStore, getSelectionModel: () => ({ getSelection: () => selected }),
  } });
  const rows = addElement(embedded, 'div', { tid: statTid + ';grdStatisticsInRows' });
  // ExtJS keeps both grids in the DOM and moves the inactive one offscreen.
  rows.classList.add('x-hidden-offsets');
  const fieldLabel = addElement(columns, 'span', { tid: statTid + ';grdStatisticsInColumns;colDisplayName_Amount' });
  const transpose = addElement(toolbar, 'button', { tid: statTid + ';btnStatisticsInRows' });
  const showHistogram = addElement(toolbar, 'button', { tid: statTid + ';btnShowHistogram' });
  const tuneFields = addElement(toolbar, 'button', { tid: statTid + ';btnShowTuneColumns' });
  const tuneStatistics = addElement(toolbar, 'button', { tid: statTid + ';btnShowTuneStatistics' });
  const extractUnique = addElement(toolbar, 'button', { tid: statTid + ';btnExtractUniqueValues',
    ext: { enableToggle: false, disabled: true } });
  const orderStatistics = addElement(toolbar, 'button', { tid: statTid + ';btnCalculateOrderStatistics',
    ext: { enableToggle: false, isDisabled: () => true } });
  const histogram = addElement(embedded, 'section', { tid: statTid + ';pnlSideHistogram' });
  histogram.style.display = 'none';
  let bins = 4;
  addElement(histogram, 'div', { tid: statTid + ';pnlSideHistogram;fldIntervalCount', ext: {
    getValue: () => bins, setValue: value => { bins = value; },
  } });
  const apply = addElement(histogram, 'button', { tid: statTid + ';pnlSideHistogram;btnModifyOk' });
  apply.style.display = 'none';
  const records = [
    { get: key => ({ index: 0, mark: '[0,5)', count: 1, percentage: 50 })[key] },
    { get: key => ({ index: 1, mark: '[5,10]', count: 1, percentage: 50 })[key] },
  ];
  let histogramWaits = 0;
  const store = makeStore(records, { buffered: true });
  store.isLoading = () => histogramWaits === 0;
  store.getCount = () => histogramWaits === 1 ? 1 : records.length;
  store.getRange = () => [];
  store.getAt = index => histogramWaits === 2 && index === 1 ? null : records[index];
  const sorters = [];
  store.getSorters = () => ({ getRange: () => sorters });
  const histogramColumns = ['Index', 'Mark', 'Count', 'Percentage'].map((id, index) => {
    const dataIndex = ['index', 'mark', 'count', 'percentage'][index];
    let hidden = false;
    return {
      dataIndex, getItemId: () => 'colHistogram' + id,
      isHidden: () => hidden, setHidden: value => { hidden = value; },
      sort: direction => sorters.splice(0, 1, { getProperty: () => dataIndex, getDirection: () => direction }),
    };
  });
  addElement(histogram, 'div', { tid: statTid + ';pnlSideHistogram;grdHistogram', ext: {
    getStore: () => store, getColumnManager: () => ({ getColumns: () => histogramColumns }),
  } });
  const st = {
    FView: { el: { dom: embedded } }, FStatus: 4, FRowCount: 99,
    FConfigController: {
      FStatIndicatorsConfig: makeStore([2, 4, 14].map(Index => ({ data: { Index, Visible: true } }))),
      FColumnInfosConfig: makeStore([{ data: { Index: 0, Visible: false } }]),
      FStatViewColumns: makeStore([
        { data: { Index: 0, Name: 'Amount', Visible: true } },
        { data: { Index: 1, Name: 'V', Visible: true } },
        { data: { Index: 2, Name: 'Hidden', Visible: false } },
        { data: { Index: 3, Name: 'Hidden2', Visible: false } },
      ]),
    },
    FStatisticsStore: makeStore([]), FHistogramGridController: {},
  };
  const original = { Status: 4 };
  const manager = { FState: original, FAppliedState: original, FController: st };
  const det = { FDetailing: {}, FDetailingType: 2, FViewManagers: [null, null, manager] };
  class CubeView {}
  class CubeViewVendor {}
  class ViewsForm {}
  const base = Object.assign(new CubeView(), {
    FView: { el: { dom: cube } }, FStatus: 4, FDetailingController: det,
    FPivotGrid: { FCellEls: [[cell]] },
  });
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const output = { FGuid: portGuid, FType: 1, parent: node, data: { Socket: socket }, FCell: { parent: node.FCell } };
  node.FPorts = [{ FCollection: [output] }];
  prepReceipt.cubeTarget = { node, output, outputTid: 'Graph;Source;Output_Data-0', socket };
  controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
  controller.FController = Object.assign(new ViewsForm(), {
    FView: { el: { dom: views } }, FModelNode: node.data,
    FPortList: { [portGuid]: { Type: 0, Panel: panel } }, FActiveViewGuid: guid,
    FViewDescList: { [guid]: { PortPanel: panel, Vendor: new CubeViewVendor(), BaseView: base } },
  });
  const controls = [cell, transpose, fieldLabel, showHistogram, apply, enableDetailing, extractUnique, orderStatistics,
    tuneFields, tuneStatistics];
  controls.forEach((element, index) => { element.rect = { x: 100 + 50 * index, y: 120, width: 30, height: 15 }; });
  document.elementFromPoint = x => controls[Math.floor((x - 100) / 50)];
  const click = new Map([
    [enableDetailing, () => {
      assert.equal(detailingButton.pressed, false, 'An already open detail panel must not be toggled');
      detailingButton.pressed = true;
      detailPanel.style.display = 'block';
    }],
    [cell, () => { det.FCoordsDirty = true; manager.FState = { Status: 4 }; }],
    [transpose, () => {
      const active = rows.classList.contains('x-hidden-offsets') ? columns : rows;
      const inactive = active === columns ? rows : columns;
      active.classList.add('x-hidden-offsets');
      inactive.classList.remove('x-hidden-offsets');
    }],
    [fieldLabel, () => {
      assert.equal(columns.classList.contains('x-hidden-offsets'), false);
      assert.equal(rows.classList.contains('x-hidden-offsets'), true);
      selected.splice(0, 1, fieldStore.getData().items[0]);
    }],
    [showHistogram, () => {
      histogram.style.display = histogram.style.display === 'none' ? 'block' : 'none';
      apply.style.display = histogram.style.display;
    }],
    [apply, () => { apply.style.display = 'none'; }],
  ]);
  let pendingSelection;
  const selectorClicks = [];
  const addSelector = (button, config, key, withSource) => {
    const tid = cubeTid + ';ModalWindow_RecordsSelector';
    const dialog = addElement(document.body, 'div', { tid, attrs: { role: 'dialog' } });
    dialog.style.display = 'none';
    const configRecords = config.getData().items;
    const records = configRecords.map(({ data }) => ({
      selected: data.Visible, getId: () => data[key], get(property) { return this[property]; },
    }));
    // The local search filter is installed even when there is no search text.
    const visibleRows = withSource ? records.slice(0, 2) : records;
    const store = makeStore(records, { filtered: true, loaded: false, visibleRows });
    store.getRange = () => visibleRows;
    if (!withSource) store.getData = () => ({ items: records });
    addElement(dialog, 'input', { tid: tid + ';txtFilterField', ext: { getValue: () => withSource ? 'search' : '' } });
    const column = addElement(dialog, 'div', { tid: tid + ';grdRecords;colSelectFlag' });
    addElement(dialog, 'div', { tid: tid + ';grdRecords', ext: {
      getStore: () => store,
      getColumnManager: () => ({ getColumns: () => [{ el: { dom: column }, dataIndex: 'selected' }] }),
    } });
    const addControl = (name, handler) => {
      const element = addElement(dialog, 'button', { tid: tid + ';' + name });
      element.rect = { x: 100 + 50 * controls.length, y: 120, width: 30, height: 15 };
      controls.push(element);
      click.set(element, handler);
    };
    visibleRows.forEach(record => addControl('colSelectFlag_' + record.getId(), () => {
      selectorClicks.push(record.getId());
      assert.equal(pendingSelection, undefined, 'Wait for the previous checkbox change before clicking again');
      pendingSelection = { record, polls: 0 };
    }));
    addControl('btnApply', () => {
      assert.equal(pendingSelection, undefined, 'Wait for the last checkbox change before applying');
      configRecords.forEach(({ data }, index) => { data.Visible = records[index].selected; });
      dialog.style.display = 'none';
    });
    addControl('btnCancel', () => { dialog.style.display = 'none'; });
    click.set(button, () => { dialog.style.display = 'block'; });
  };
  addSelector(tuneFields, st.FConfigController.FStatViewColumns, 'Name', false);
  addSelector(tuneStatistics, st.FConfigController.FStatIndicatorsConfig, 'Index', true);
  let sliceRows = 2;
  const page = {
    ...f.page,
    async evaluate(code, arg) {
      const expression = typeof code === 'string' ? code : `(${code})(${JSON.stringify(arg)})`;
      return structuredClone(await runInNewContext(expression, globals));
    },
    mouse: { click: async (x, y) => click.get(document.elementFromPoint(x, y))() },
    waitForTimeout: async () => {
      if (pendingSelection) {
        if (++pendingSelection.polls === 2) {
          const { record } = pendingSelection;
          record.selected = !record.selected;
          pendingSelection = undefined;
        }
        return;
      }
      if (histogram.style.display === 'block' && !det.FCoordsDirty) {
        assert.ok(histogramWaits < 3, 'All histogram records are available now');
        histogramWaits++;
        return;
      }
      assert.ok(det.FCoordsDirty, "Unexpected wait in the fixture");
      det.FCoordsDirty = false;
      manager.FAppliedState = manager.FState;
      label.textContent = 'Кол-во строк данных: ' + sliceRows;
      st.FRowCount = sliceRows;
      fieldStore = st.FStatisticsStore = makeStore([
        { data: { Name: 'Amount', DataType: 4, DataKind: 1, HasSimpleStatistics: true, Min: 0, Mean: 5, NullCount: 0 } },
        { data: { Name: 'V', DataType: 6, HasConvertError: true, ConvertErrorMsg: 'Неверное вещественное значение', Min: 0 } },
        { data: { Name: 'Hidden', Index: 2 } },
        { data: { Name: 'Hidden2', Index: 3 } },
      ]);
    },
  };
  const runtime = createActionRuntime({
    ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, globals)(page),
  });
  const op = findStudioOp('dock_visualizer_cube_detail_stats');
  const request = {
    operation_id: 'detail-read', document_id, workflow_id: workflow_ref.workflow_id,
    node_id: 'source', output_port: 'Output_Data-0', view_guid: guid,
    action: 'read', cell: { row_index: 0, col_index: 0 }, return_to_scenario: false,
  };
  await assert.rejects(runtime.runStudioOp(op, { ...request, field: 'Amount' }), /require action=histogram/);
  const result = await runtime.runStudioOp(op, request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.stats_in_rows, false);
  assert.equal(result.output.row_count, 2);
  assert.deepEqual(result.output.fields, ['Amount', 'V']);
  assert.deepEqual(result.output.statistics, [2, 4, 14]);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.field_stats.map(field => field.values), [{ Min: 0, Mean: 5, NullCount: 0 }, {}]);
  assert.match(result.output.warnings[0], /^variant: V .*Неверное/);
  assert.deepEqual(await runtime.runStudioOp(op, request), result);
  const configured = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-configure', action: 'configure', stats_in_rows: true,
  });
  assert.equal(configured.status, 'SUCCEEDED', JSON.stringify(configured.error));
  assert.equal(configured.output.stats_in_rows, true);
  const chart = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-histogram', action: 'histogram',
    field: 'Amount', bins: 2, sort: 'frequency_desc', display: ['frequency', 'cumulative'],
  });
  assert.equal(chart.status, 'SUCCEEDED', JSON.stringify(chart.error));
  assert.equal(chart.output.histogram.bins, 2);
  assert.equal(chart.output.histogram.sort, 'frequency_desc');
  assert.equal(histogramWaits, 3);
  assert.deepEqual(chart.output.histogram.intervals.map(({ frequency, cumulative }) => [frequency, cumulative]), [[1, 1], [1, 2]]);
  assert.equal(histogram.style.display, 'none');
  assert.equal(chart.output.stats_in_rows, true);
  assert.equal(chart.output.package_saved, false);

  const columnsAgain = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-configure-columns', action: 'configure', stats_in_rows: false,
  });
  assert.equal(columnsAgain.status, 'SUCCEEDED', JSON.stringify(columnsAgain.error));
  assert.equal(columnsAgain.output.stats_in_rows, false);

  const { cubeDetailStatsSurface } = await import('../lib/studio-ops/visualizer-cube-detail-stats-browser.mjs');
  const { studioBrowserRuntime } = await import('../lib/studio-ops/shared-browser.mjs');
  const rt = runInNewContext(`(${studioBrowserRuntime})({})`, globals);
  for (const name of ['extract_unique', 'order_statistics']) {
    assert.deepEqual(cubeDetailStatsSurface({
      base, root: cube, clear: () => true, rt, task: { parameters: {} },
      step: 'detail_toggle', arg: { name, value: true },
    }), { refusal: 'CUBE_DETAIL_CONTROL_UNAVAILABLE' }, name);
  }

  sliceRows = 0;
  detailingButton.pressed = false;
  detailPanel.style.display = 'none';
  const empty = await runtime.runStudioOp(op, { ...request, operation_id: 'detail-empty' });
  assert.equal(empty.status, 'SUCCEEDED', JSON.stringify(empty.error));
  assert.equal(empty.output.row_count, 0);
  assert.equal(empty.output.statistics_status, 'not_computed');
  assert.equal(empty.output.export_available, false);
  assert.deepEqual(empty.output.field_stats.map(field => field.values), [{}, {}]);

  sliceRows = 2;
  const tuned = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-tune', action: 'configure', fields: ['Amount'], statistics: [14],
  });
  assert.deepEqual(selectorClicks, ['V', 2, 4], 'Each changed checkbox receives exactly one click');
  assert.equal(tuned.status, 'SUCCEEDED', JSON.stringify(tuned.error));
  assert.deepEqual(tuned.output.fields, ['Amount']);
  assert.deepEqual(tuned.output.statistics, [14]);
  assert.equal(tuned.output.package_saved, false);
});

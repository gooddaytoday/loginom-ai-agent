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
  const embedded = addElement(cube, 'div', { tid: statTid });
  const toolbar = addElement(embedded, 'div', { tid: statTid + ';tlbTopToolBar' });
  const label = addElement(toolbar, 'span', { tid: statTid + ';tlbTopToolBar;lblRowCount', text: 'Кол-во строк данных: 99' });
  const selected = [];
  let fieldStore;
  const columns = addElement(embedded, 'div', { tid: statTid + ';grdStatisticsInColumns', ext: {
    getStore: () => fieldStore, getSelectionModel: () => ({ getSelection: () => selected }),
  } });
  const rows = addElement(embedded, 'div', { tid: statTid + ';grdStatisticsInRows' });
  rows.style.display = 'none';
  const fieldLabel = addElement(columns, 'span', { tid: statTid + ';grdStatisticsInColumns;colDisplayName_Amount' });
  const transpose = addElement(toolbar, 'button', { tid: statTid + ';tlbTopToolBar;btnStatisticsInRows' });
  const showHistogram = addElement(toolbar, 'button', { tid: statTid + ';tlbTopToolBar;btnShowHistogram' });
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
  const store = makeStore(records);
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
    FConfigController: { FStatIndicatorsConfig: [2, 4, 14].map(Index => ({ Index, Visible: true })) },
    FStatisticsStore: makeStore([]), FHistogramGridController: {},
  };
  const original = { Status: 4 };
  const manager = { FState: original, FAppliedState: original, FController: st };
  const det = { FDetailing: true, FDetailingType: 2, FViewManagers: [null, null, manager] };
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
  const controls = [cell, transpose, fieldLabel, showHistogram, apply];
  controls.forEach((element, index) => { element.rect = { x: 100 + 50 * index, y: 120, width: 30, height: 15 }; });
  document.elementFromPoint = x => controls[Math.floor((x - 100) / 50)];
  const click = new Map([
    [cell, () => { det.FCoordsDirty = true; manager.FState = { Status: 4 }; }],
    [transpose, () => {
      const wasInRows = rows.style.display === 'block';
      rows.style.display = wasInRows ? 'none' : 'block';
      columns.style.display = wasInRows ? 'block' : 'none';
    }],
    [fieldLabel, () => selected.splice(0, 1, fieldStore.getData().items[0])],
    [showHistogram, () => {
      histogram.style.display = histogram.style.display === 'none' ? 'block' : 'none';
      apply.style.display = histogram.style.display;
    }],
    [apply, () => { apply.style.display = 'none'; }],
  ]);
  let sliceRows = 2;
  const page = {
    ...f.page,
    async evaluate(code, arg) {
      const expression = typeof code === 'string' ? code : `(${code})(${JSON.stringify(arg)})`;
      return structuredClone(await runInNewContext(expression, globals));
    },
    mouse: { click: async (x, y) => click.get(document.elementFromPoint(x, y))() },
    waitForTimeout: async () => {
      assert.ok(det.FCoordsDirty, "Unexpected wait in the fixture");
      det.FCoordsDirty = false;
      manager.FAppliedState = manager.FState;
      label.textContent = 'Кол-во строк данных: ' + sliceRows;
      st.FRowCount = sliceRows;
      fieldStore = st.FStatisticsStore = makeStore([
        { data: { Name: 'Amount', DataType: 4, DataKind: 1, HasSimpleStatistics: true, Min: 0, Mean: 5, NullCount: 0 } },
        { data: { Name: 'V', DataType: 6, HasConvertError: true, ConvertErrorMsg: 'Неверное вещественное значение', Min: 0 } },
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
  assert.equal(result.output.row_count, 2);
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
  assert.deepEqual(chart.output.histogram.intervals.map(({ frequency, cumulative }) => [frequency, cumulative]), [[1, 1], [1, 2]]);
  assert.equal(histogram.style.display, 'none');
  assert.equal(chart.output.stats_in_rows, true);
  assert.equal(chart.output.package_saved, false);
  sliceRows = 0;
  const empty = await runtime.runStudioOp(op, { ...request, operation_id: 'detail-empty' });
  assert.equal(empty.status, 'SUCCEEDED', JSON.stringify(empty.error));
  assert.equal(empty.output.row_count, 0);
  assert.equal(empty.output.statistics_status, 'not_computed');
  assert.equal(empty.output.export_available, false);
  assert.deepEqual(empty.output.field_stats.map(field => field.values), [{}, {}]);
});

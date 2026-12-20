import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { readCubeMatrix } from '../lib/studio-ops/visualizer-cube-layout-helpers.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

test('matrix window preserves absolute coordinates, totals and zero versus an empty cell', () => {
  const fixture = createStudioFixture();
  const cell = (text, className) => fixture.addElement(fixture.document.body, 'td', { text, className });
  const grid = {
    FRowHeadersRaw: [[{ Caption: 'North', Level: 0 }], [{ Caption: 'Total', Level: 0 }]],
    FColHeadersRaw: [[{ Caption: 'A', Level: 0 }], [{ Caption: 'B', Level: 0 }], [{ Caption: 'Total', Level: 0 }]],
    FRowTotalIdx: [false, true],
    FColTotalIdx: [false, false, true],
    FCellEls: [
      [cell('0'), cell(''), cell('0')],
      [cell('0'), cell('-12', 'bg-viewers-cube-pivot-negativecell'), cell('-12')],
    ],
    FCellRawData: [['0', '', '0'], ['0', '-12', '-12']],
  };
  const page = readCubeMatrix(grid, { row_offset: 0, col_offset: 0, max_rows: 1, max_cols: 2 });
  assert.equal(page.rows_total, 2);
  assert.equal(page.cols_total, 3);
  assert.equal(page.rows_truncated, true);
  assert.equal(page.cols_truncated, true);
  assert.equal(page.cells_truncated, true);
  assert.equal(page.cells[0][0].value_kind, 'number');
  assert.equal(page.cells[0][0].numeric_value, 0);
  assert.equal(page.cells[0][1].value_kind, 'empty_or_null');
  assert.equal(page.cells[0][1].numeric_value, null);

  const tail = readCubeMatrix(grid, { row_offset: 1, col_offset: 1, max_rows: 1, max_cols: 2 });
  assert.equal(tail.rows[0].row_index, 1);
  assert.equal(tail.rows[0].total, true);
  assert.equal(tail.columns[1].col_index, 2);
  assert.equal(tail.columns[1].total, true);
  assert.equal(tail.cells[0][0].negative, true);
  assert.equal(tail.cells[0][0].numeric_value, -12);
});

test('matrix keeps unsafe integer strings exact and preserves numeric values in range', () => {
  const raw = ['9007199254740993', '-9007199254740993', '9007199254740991', '-9007199254740991', '1.25', '1e2'];
  const matrix = readCubeMatrix({
    FRowHeadersRaw: [[]],
    FColHeadersRaw: raw.map(() => []),
    FCellRawData: [raw],
  }, { row_offset: 0, col_offset: 0, max_rows: 1, max_cols: raw.length });

  assert.deepEqual(matrix.cells[0].map(cell => cell.raw), raw);
  assert.deepEqual(matrix.cells[0].map(cell => cell.numeric_value), [
    null, null, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, 1.25, 100,
  ]);
  assert.deepEqual(matrix.cells[0].map(cell => cell.value_kind), [
    'text', 'text', 'number', 'number', 'number', 'number',
  ]);
  assert.equal(matrix.cells[0][1].negative, true);
});

test('matrix reads localized decimals without changing their original strings', () => {
  const raw = ['378,00', '0,00', '-1 234,56', '-1\u00a0234,56', '1\u202f234.56', ',5e2',
    '50,00%', '1.2.3', '9 007 199 254 740 993', ''];
  const matrix = readCubeMatrix({
    FRowHeadersRaw: [[]],
    FColHeadersRaw: raw.map(() => []),
    FCellRawData: [raw],
  }, { row_offset: 0, col_offset: 0, max_rows: 1, max_cols: raw.length });

  assert.deepEqual(matrix.cells[0].map(cell => cell.raw), raw);
  assert.deepEqual(matrix.cells[0].map(cell => cell.text), raw);
  assert.deepEqual(matrix.cells[0].map(cell => cell.numeric_value), [
    378, 0, -1234.56, -1234.56, 1234.56, 50, null, null, null, null,
  ]);
  assert.deepEqual(matrix.cells[0].map(cell => cell.value_kind), [
    'number', 'number', 'number', 'number', 'number', 'number', 'text', 'text', 'text', 'empty_or_null',
  ]);
});

test('matrix keeps unsafe integers with a decimal suffix exact', () => {
  const raw = ['9 007 199 254 740 993,00', '-9 007 199 254 740 993,00', '9007199254740993.00'];
  const matrix = readCubeMatrix({
    FRowHeadersRaw: [[]],
    FColHeadersRaw: raw.map(() => []),
    FCellRawData: [raw],
    FCellEls: [raw.map(textContent => ({ textContent, classList: { contains: () => false } }))],
  }, { row_offset: 0, col_offset: 0, max_rows: 1, max_cols: raw.length });

  const cells = matrix.cells[0].map(({ raw, text, value_kind, numeric_value, negative }) =>
    [raw, text, value_kind, numeric_value, negative]);
  assert.deepEqual(cells, raw.map(value => [value, value, 'text', null, value.startsWith('-')]));
});

test('Cube lifecycle binds an active output and inventories only its Cube cards', async () => {
  const { createCubeSurface } = await import('../lib/studio-ops/visualizer-cube-common.mjs');
  const { prepareStudioScenario, studioBrowserRuntime } = await import('../lib/studio-ops/shared-browser.mjs');
  const fixture = createStudioFixture();
  const { document, workspaceContext, workflow, controller, addElement, globals } = fixture;
  const meta = workspaceContext.studioWorkspace.metadata;
  const { document_id, workflow_ref } = meta.workspacePreparation.state;
  const { prefix, workflow_id } = workflow_ref;
  const parameters = { document_id, workflow_id, node_id: 'node', output_port: 'Output_Data-0' };
  const task = { ...prepareStudioScenario(parameters, workspaceContext).browserTask, deadline: Date.now() + 5000 };
  const nodeTid = prefix + ';Graph;Source';
  const graph = addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const drawing = addElement(graph, 'div', { tid: nodeTid });
  const node = { FGuid: 'node', FCell: {}, data: { Status: 4 } };
  const port = { FGuid: '11111111-1111-1111-1111-111111111111', FType: 1, parent: node,
    FCell: { parent: node.FCell }, data: { Socket: { Status: 3 } } };
  node.FPorts = [{ FCollection: [port] }];
  controller.FController.FDiagram = {
    FNodes: { FCollection: [node] }, TestIdentifier: { GetId: () => nodeTid + ';' + parameters.output_port },
    FmxGraph: { container: graph, view: { getState: () => ({ shape: { node: drawing } }) } },
  };
  const inspect = async (step, state = {}) => structuredClone(await runInNewContext(
    `(${createCubeSurface})((${studioBrowserRuntime})(${JSON.stringify(task)}),${JSON.stringify({ task, step, ...state })})`,
    globals,
  ));
  assert.deepEqual(await inspect('target'), { port: port.FGuid });
  const graphMask = addElement(document.body, 'div', { className: 'x-mask x-border-box' });
  assert.deepEqual(await inspect('target'), { busy: true });
  graphMask.remove();
  port.data.Socket.Status = 2;
  assert.deepEqual(await inspect('target'), { refusal: 'VISUALIZER_INACTIVE' });
  port.data.Socket.Status = 3;
  for (const [suffix, refusal] of [
    ['Output_Var-0', 'VISUALIZER_VARIABLE_PORT'], ['Output_DataTree-0', 'VISUALIZER_TREE_PORT'],
  ]) {
    parameters.output_port = suffix;
    task.parameters.output_port = suffix;
    assert.deepEqual(await inspect('target'), { refusal });
  }
  parameters.output_port = 'Output_Data-0';
  task.parameters.output_port = 'Output_Data-0';

  const viewsTid = prefix + ';ViewsForm';
  const scenario = controller.FController;
  const views = addElement(document.body, 'div', { tid: viewsTid });
  const panel = { el: { dom: addElement(views, 'div', { tid: viewsTid + ';cntPorts;' + port.FGuid }) } };
  const vendors = addElement(views, 'div');
  class ViewsForm {}
  class CubeViewVendor {}
  class BrowseViewVendor {}
  controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
  controller.FController = Object.assign(new ViewsForm(), {
    FView: { el: { dom: views } }, FModelNode: node.data,
    FCardsContextMenu: {}, Items: { pnlVendors: { el: { dom: vendors } } },
    FPortList: { [port.FGuid]: { Type: 0, Panel: panel } },
    FViewDescList: {
      cube: { PortPanel: panel, Vendor: new CubeViewVendor() },
      table: { PortPanel: panel, Vendor: new BrowseViewVendor() },
      otherPort: { PortPanel: {}, Vendor: new CubeViewVendor() },
    },
  });
  const viewsModel = controller.FController;
  const selectedNode = controller.Node.data.node;
  controller.FController = scenario;
  controller.Node.data.node = workflow;
  const socket = port.data.Socket;
  Object.defineProperty(port.data, 'Socket', {
    configurable: true,
    async get() {
      controller.FController = viewsModel;
      controller.Node.data.node = selectedNode;
      return socket;
    },
  });
  assert.equal(await inspect('inventory', { port: port.FGuid }), null);
  Object.defineProperty(port.data, 'Socket', { value: socket });
  assert.deepEqual(await inspect('inventory', { port: port.FGuid }), {
    all: ['cube', 'table', 'otherPort'], matches: ['cube'],
  });
  assert.deepEqual(await inspect('target'), { port: port.FGuid, view: null, gallery: true });
  controller.FController.FViewDescList.secondCube = { PortPanel: panel, Vendor: new CubeViewVendor() };
  assert.deepEqual(await inspect('target'), { refusal: 'VISUALIZER_CARD_REQUIRED' });
  task.parameters.view_guid = 'cube';
  assert.deepEqual(await inspect('target'), { port: port.FGuid, view: null, gallery: true });
});

test('Cube selection requires an explicit GUID when the output has multiple cards', async () => {
  const { selectCubeCard } = await import('../lib/studio-ops/visualizer-cube-common.mjs');
  assert.deepEqual(selectCubeCard(['a', 'b'], {}), { refusal: 'VISUALIZER_CARD_REQUIRED' });
  assert.deepEqual(selectCubeCard(['a', 'b'], { view_guid: 'b' }), { view: 'b' });
  assert.deepEqual(selectCubeCard(['a'], { view_guid: 'b', create_if_missing: true }), {
    refusal: 'VISUALIZER_CARD_NOT_FOUND',
  });
  assert.deepEqual(selectCubeCard([], { create_if_missing: false }), { refusal: 'VISUALIZER_CARD_NOT_FOUND' });
  assert.deepEqual(selectCubeCard([], { create_if_missing: true }), { view: null });
});

test('wire budget in a bare VM omits whole matrix rows without changing cells or totals', async () => {
  const { boundCubeReceipt } = await import('../lib/studio-ops/visualizer-cube-common.mjs');
  const { trimCubeMatrix } = await import('../lib/studio-ops/visualizer-cube-layout-helpers.mjs');
  const { previewWireSize, USER_PREVIEW_WIRE_BUDGET } = await import('../lib/user-preview-budget.mjs');
  const text = 'Сумма 😀'.repeat(1000);
  const matrix = readCubeMatrix({
    FRowHeadersRaw: [[{ Caption: 'North' }], [{ Caption: 'Total' }]],
    FColHeadersRaw: [[{ Caption: 'A' }]],
    FCellEls: [[{ textContent: '0' }], [{ textContent: text }]],
    FCellRawData: [['0'], [text]],
  }, { row_offset: 0, col_offset: 0, max_rows: 2, max_cols: 1 });
  const result = structuredClone(runInNewContext(
    `(${boundCubeReceipt})(${JSON.stringify({ output: { matrix } })}, ${trimCubeMatrix}, ${USER_PREVIEW_WIRE_BUDGET})`,
  ));
  assert.ok(previewWireSize(result) < USER_PREVIEW_WIRE_BUDGET);
  assert.equal(result.output.matrix.rows_total, 2);
  assert.equal(result.output.matrix.rows_truncated, true);
  assert.equal(result.output.matrix.cells_truncated, true);
  assert.deepEqual(result.output.matrix.rows.map(row => row.row_index), [0]);
  assert.equal(result.output.matrix.cells[0][0].numeric_value, 0);
});

test('layout planning keeps unspecified axes and validates the whole target before editing', async () => {
  const { planCubeAxes } = await import('../lib/studio-ops/visualizer-cube-layout-helpers.mjs');
  const current = { rows: ['Region', 'Shop'], columns: ['Year'], filters: ['Kind'] };
  const fields = ['Region', 'Shop', 'Year', 'Kind'];
  assert.deepEqual(planCubeAxes(current, fields, { rows: ['Shop', 'Region'] }), {
    axes: { rows: ['Shop', 'Region'], columns: ['Year'], filters: ['Kind'] },
  });
  assert.deepEqual(planCubeAxes(current, fields, { rows: [], filters: ['Shop', 'Kind'] }), {
    axes: { rows: [], columns: ['Year'], filters: ['Shop', 'Kind'] },
  });
  assert.deepEqual(planCubeAxes(current, fields, { clear_all: true, columns: ['Region'] }), {
    axes: { rows: [], columns: ['Region'], filters: [] },
  });
  assert.deepEqual(planCubeAxes(current, fields, { rows: ['Shop', 'Year'] }), {
    refusal: 'CUBE_DUPLICATE_FIELD',
  });
  assert.deepEqual(planCubeAxes(current, fields, { rows: ['Missing'] }), {
    refusal: 'CUBE_FIELD_UNAVAILABLE',
  });
  assert.deepEqual(current.rows, ['Region', 'Shop']);
});

test('Cube summary reads the async fact filter independently of matrix headers', async () => {
  const { readCubeSummary } = await import('../lib/studio-ops/visualizer-cube-common.mjs');
  const rpc = fields => Object.fromEntries(Object.entries(fields).map(([field, value]) => [
    'get_' + field, async () => value,
  ]));
  const dimension = rpc({ Name: 'Shop', SourceName: 'Shop', DisplayName: 'Shop' });
  const fact = rpc({ Name: 'Amount', SourceName: 'Amount', DisplayName: 'Amount', IsCustomCase: false });
  let usable = false;
  const sub = { get_Usable: async () => usable };
  const CubeFunction = rpc({
    CubeCase: fact, FunctionType: 17, DisplayFunctionType: 17,
    SubFunctions: { get_Count: async () => 1, getItem: async () => sub },
  });
  const CaseFilter = rpc({
    Enabled: true, Dimension: dimension, CubeFunction, FilterRelation: 3, TopBottomN: 6,
    PartOfTotal: 0.5, Value: 0, Min: -12, Max: 8,
  });
  const base = { FStatus: 4, FCachedCubeView: {
    FShowRowsTotal: true, FShowColsTotal: false, FRepeatHeaders: true,
    FHideSingleCaseHeader: false, FColumnWidthMode: 0, FSuspendUpdate: true, CaseFilter,
  }, FPivotGrid: { FColHeadersRaw: [[{ CaseNode: { CaseName: 'Amount', DisplayFunctionType: 1 } }]] } };
  const summary = await readCubeSummary(base);
  assert.equal(summary.ready, true);
  assert.equal(summary.totals, 'rows');
  assert.equal(summary.auto_calculate, false);
  assert.equal(summary.hidden_fact_filter, true);
  assert.equal(summary.case_filter.fact.name, 'Amount');
  assert.equal(summary.case_filter.dimension.source_name, 'Shop');
  assert.equal(summary.case_filter.cube_function.display_function_type, 17);
  assert.equal(summary.case_filter.value, 0);
  usable = true;
  assert.equal((await readCubeSummary(base)).hidden_fact_filter, false);
  fact.get_Usable = async () => false;
  assert.equal((await readCubeSummary(base)).hidden_fact_filter, true);
  usable = false;
  base.FPivotGrid.FColHeadersRaw[0][0].CaseNode.DisplayFunctionType = 17;
  assert.equal((await readCubeSummary(base)).hidden_fact_filter, false);
  assert.deepEqual(await readCubeSummary({ FStatus: 2 }), { ready: false, studio_status: 2 });
});

test('Cube entry creates once only when the bound port has no matching card', async () => {
  const { openCubeCard } = await import('../lib/studio-ops/visualizer-cube-common.mjs');
  const events = [];
  let inventory = { all: ['table'], matches: [] };
  const gestures = {
    selectNode: async () => events.push('select'),
    click: async (step, arg, mutates) => events.push([step, arg, mutates]),
    wait: async step => step === 'inventory' ? inventory : 'added',
  };
  assert.deepEqual(await openCubeCard({}, { create_if_missing: true }, gestures), {
    view: 'added', created: true,
  });
  assert.deepEqual(events, [
    'select', ['launch', undefined, undefined], ['vendor', undefined, undefined],
    ['add_card', ['table'], true], ['card', 'added', undefined],
  ]);

  events.length = 0;
  inventory = { all: ['a', 'table', 'b'], matches: ['a', 'b'] };
  assert.deepEqual(await openCubeCard({ gallery: true }, { create_if_missing: true }, gestures), {
    refusal: 'VISUALIZER_CARD_REQUIRED',
  });
  assert.deepEqual(events, []);
  assert.deepEqual(await openCubeCard({ gallery: true }, { view_guid: 'b' }, gestures), {
    view: 'b', created: false,
  });
  assert.deepEqual(events, [['card', 'b', undefined]]);
});

test('Cube input contract defaults by action and requires the hierarchy target', async () => {
  const { CUBE_LAYOUT_TOOL, prepareCubeLayout } = await import('../lib/studio-ops/visualizer-cube-layout.mjs');
  const { validateActionParameters } = await import('../lib/action-catalog.mjs');
  const { workspaceContext } = createStudioFixture();
  const state = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const base = { operation_id: 'cube-test', document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
    node_id: 'node', output_port: 'Output_Data-0' };
  const prepare = patch => {
    const input = { ...base, ...patch };
    validateActionParameters(CUBE_LAYOUT_TOOL.inputSchema, input);
    return prepareCubeLayout(input, workspaceContext).parameters;
  };
  const read = prepare({ action: 'read' });
  assert.equal(read.create_if_missing, false);
  assert.equal(read.return_to_scenario, true);
  assert.deepEqual([read.row_offset, read.col_offset, read.max_rows, read.max_cols], [0, 0, 20, 10]);
  assert.equal(prepare({ action: 'configure', rows: ['Region'] }).create_if_missing, true);
  assert.equal(prepare({ action: 'configure' }).confirm_dependants, false);
  assert.throws(() => prepare({ action: 'read', max_cols: 21 }), /max_cols/);
  assert.throws(() => prepare({ action: 'read', rows: [] }), /rows/);
  assert.throws(() => prepare({ action: 'hierarchy', scope: 'node', state: 'expand', axis: 'rows' }), /path/);
  assert.throws(() => prepare({ action: 'sort', order: 'asc' }), /dimension/);
  assert.deepEqual(prepare({ action: 'hierarchy', scope: 'node', state: 'expand', axis: 'rows', path: [''] }).path, ['']);
});

test('Dock reads filter dimensions and native sort and filter settings', async () => {
  const ui = await activeCube();
  ui.filters.push('Shop');
  ui.sort.set('Region', 3);
  ui.sort.set('Shop', 'cdsoDesc');
  const read = await ui.run({ action: 'read' });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.axes, {
    rows: [{ name: 'Region', label: 'Region', sort: 'custom', is_filtered: false }],
    columns: [],
    filters: [{ name: 'Shop', label: 'Shop', sort: 'desc', is_filtered: true }],
  });
  assert.equal(read.output.warnings.includes('dimension_settings_unavailable'), false);
  assert.equal(read.output.fields.find(field => field.name === 'Shop').is_free, false);
});

test('Dock retries the bound Cube target after a transient overlay', async () => {
  const ui = await activeCube();
  const mask = ui.addMask();
  ui.onNextWait(() => mask.remove());
  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(mask.isConnected, false);

  const persistentMask = ui.addMask();
  const start = ui.now();
  const blocked = await ui.run({ action: 'read' });
  assert.equal(blocked.error?.code, 'VISUALIZER_PREFLIGHT');
  assert.equal(ui.now() - start, 2000);
  assert.equal(blocked.effect_possible, false);

  const wrongTarget = await ui.run({ action: 'read', node_id: 'other' });
  assert.equal(wrongTarget.error?.code, 'VISUALIZER_SCENARIO_REQUIRED');
  assert.equal(ui.now() - start, 2000);
  persistentMask.remove();
});

test('Dock waits for cells after opening and after resuming recalculation', async () => {
  const ui = await activeCube();
  const emptyViewport = () => {
    ui.grid.FCellRawData = [];
    ui.grid.FCellEls = [];
  };
  const loadCells = () => { ui.grid.FCellRawData = [['42'], ['']]; };
  emptyViewport();
  ui.onNextWait(loadCells);
  const opened = await ui.run({ action: 'read' });
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened));
  assert.equal(opened.output.matrix.cells[0][0].numeric_value, 42);

  const paused = await ui.run({ action: 'options', auto_calculate: false });
  assert.equal(paused.status, 'SUCCEEDED', JSON.stringify(paused));
  emptyViewport();
  const start = ui.now();
  const pausedRead = await ui.run({ action: 'read' });
  assert.equal(pausedRead.output.matrix.cells[0][0].value_kind, 'unavailable');
  assert.equal(ui.now(), start);

  ui.onNextWait(loadCells);
  const resumed = await ui.run({ action: 'options', auto_calculate: true });
  assert.equal(resumed.status, 'SUCCEEDED', JSON.stringify(resumed));
  assert.equal(resumed.output.matrix.cells[0][0].numeric_value, 42);
});

test('Dock bounds the wait for missing cells to a loaded matrix window', async () => {
  const ui = await activeCube();
  ui.grid.FCellRawData = [];
  ui.grid.FCellEls = [];
  ui.dataSource.ColHeaderStore = { ItemsCount: 26 };

  const start = ui.now();
  const outside = await ui.run({ action: 'read', col_offset: 25 });
  assert.equal(outside.output.matrix.cells[0][0].value_kind, 'unavailable');
  assert.equal(ui.now(), start);

  const loaded = await ui.run({ action: 'read' });
  assert.equal(loaded.output.matrix.cells[0][0].value_kind, 'unavailable');
  assert.ok(ui.now() - start >= 3000 && ui.now() - start < 3200);
});

test('Dock reports the full matrix dimensions when Studio loads only the first columns', async () => {
  const ui = await activeCube();
  ui.dataSource.ColHeaderStore = { ItemsCount: 23 };
  ui.grid.FColHeadersRaw = Array.from({ length: 8 }, (_, col) => [{ Caption: 'Col ' + col }]);
  ui.grid.FCellRawData = ui.grid.FRowHeadersRaw.map(() => Array(8).fill('1'));

  const result = await ui.run({ action: 'read', max_cols: 8 });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  const { matrix } = result.output;
  assert.equal(matrix.cols_total, 23);
  assert.equal(matrix.cols_truncated, true);
  assert.equal(matrix.cells_truncated, true);
});

for (const mode of ['ScrollToCell', 'ScrollToIdx', 'DOM']) {
  test(`Dock waits for an off-screen matrix window after ${mode} pivot scrolling`, async () => {
    const ui = await activeCube();
    ui.dataSource.RowHeaderStore = { ItemsCount: 40 };
    ui.dataSource.ColHeaderStore = { ItemsCount: 30 };
    const moves = [];
    const scroll = (col, row) => {
      moves.push([col, row]);
      Object.assign(ui.grid, { FromRow: row, FromCol: col });
      ui.onScrollTick(() => Object.assign(ui.grid, {
        FRowHeadersRaw: [[{ Caption: 'Row ' + row }]],
        FColHeadersRaw: [[{ Caption: 'Col ' + col }]],
        FCellRawData: [[125]],
        FCellEls: [[{ textContent: '125 ₽' }]],
      }));
    };
    if (mode !== 'DOM') ui.grid[mode] = scroll;
    else {
      const pane = ui.addPivotScroller();
      pane.dispatchEvent = event => {
        assert.equal(event.type, 'scroll');
        assert.equal(pane.scrollTop, 200);
        assert.equal(pane.scrollLeft, 150);
        scroll(pane.scrollLeft / 10, pane.scrollTop / 10);
      };
      ui.grid.FCellEls = [[pane.querySelectorAll('td')[0]]];
    }
    const result = await ui.run({ action: 'read', row_offset: 20, col_offset: 15, max_rows: 1, max_cols: 1 });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(moves, [[15, 20]]);
    assert.equal(result.output.matrix.rows[0].parts[0].caption, 'Row 20');
    assert.equal(result.output.matrix.columns[0].parts[0].caption, 'Col 15');
    assert.equal(result.output.matrix.cells[0][0].numeric_value, 125);
  });
}

test('Dock reads R141–R150 through the Studio pivot scroller', async () => {
  const ui = await activeCube();
  ui.dataSource.RowHeaderStore = { ItemsCount: 161 };
  ui.dataSource.ColHeaderStore = { ItemsCount: 1 };
  const { scroller, inner, makeCell } = ui.addVirtualPivot();
  const render = from => {
    const rows = Array.from({ length: 28 }, (_, i) => from + i + 1);
    ui.grid.FRowHeadersRaw = rows.map(row => [{ Caption: 'R' + row }]);
    ui.grid.FCellRawData = rows.map(row => [String(row * 10)]);
    ui.grid.FCellEls = rows.map(row => [makeCell((row * 10).toLocaleString('ru-RU'))]);
  };
  Object.assign(ui.grid, { FromRow: 0, FromCol: 0, FColHeadersRaw: [[{ Caption: 'Amount' }]], SetScrollPos() {} });
  render(0);
  scroller.dispatchEvent = event => {
    assert.equal(event.type, 'scroll');
    ui.grid.FromRow = Math.round(scroller.scrollTop * 133 / 3479);
    ui.onScrollTick(() => render(ui.grid.FromRow));
  };
  const result = await ui.run({ action: 'read', row_offset: 140, max_rows: 10, max_cols: 1 });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  const { matrix } = result.output;
  assert.deepEqual(matrix.rows.map(row => row.parts[0]?.caption),
    Array.from({ length: 10 }, (_, i) => 'R' + (141 + i)));
  for (const [i, [cell]] of matrix.cells.entries()) {
    const value = (141 + i) * 10;
    assert.equal(cell.value_kind, 'number');
    assert.equal(cell.raw, String(value));
    assert.equal(cell.text, value.toLocaleString('ru-RU'));
  }
  assert.equal(inner.scrollTop, 0);
});

test('Dock reads the scrolled matrix window at absolute row and column coordinates', async () => {
  const ui = await activeCube();
  ui.dataSource.RowHeaderStore = { ItemsCount: 4 };
  ui.dataSource.ColHeaderStore = { ItemsCount: 8 };
  Object.assign(ui.grid, {
    FromRow: 2, FromCol: 3,
    FRowHeadersRaw: [[{ Caption: 'Row 2' }], [{ Caption: 'Row 3' }]],
    FColHeadersRaw: Array.from({ length: 5 }, (_, i) => [{ Caption: 'Col ' + (3 + i) }]),
    FCellRawData: [['23', '24', '25', '26', '27'], ['33', '34', '35', '36', '37']],
    FCellEls: [[{ textContent: '23 ₽' }], [{ textContent: '33 ₽' }]],
  });

  const visible = await ui.run({ action: 'read', row_offset: 2, col_offset: 3 });
  assert.equal(visible.status, 'SUCCEEDED', JSON.stringify(visible));
  const matrix = visible.output.matrix;
  assert.equal(matrix.rows_total, 4);
  assert.equal(matrix.cols_total, 8);
  assert.equal(matrix.rows[0].parts[0].caption, 'Row 2');
  assert.equal(matrix.columns[0].parts[0].caption, 'Col 3');
  assert.deepEqual(matrix.cells[0][0], {
    row_index: 2, col_index: 3, raw: '23', text: '23 ₽', numeric_value: 23, value_kind: 'number', negative: false,
  });

  const full = await ui.run({ action: 'read' });
  assert.equal(full.status, 'SUCCEEDED', JSON.stringify(full));
  assert.deepEqual(full.output.matrix.rows[0].parts, []);
  assert.deepEqual(full.output.matrix.columns[0].parts, []);
  assert.deepEqual(full.output.matrix.cells[0][0], {
    row_index: 0, col_index: 0, raw: null, text: '', numeric_value: null, value_kind: 'unavailable', negative: false,
  });
  assert.equal(full.output.matrix.rows_truncated, true);
  assert.equal(full.output.matrix.cols_truncated, true);
  assert.equal(full.output.matrix.cells_truncated, true);
});

test('Dock keeps viewport DOM text aligned when the raw matrix starts at column zero', async () => {
  const ui = await activeCube();
  Object.assign(ui.grid, {
    FromCol: 3,
    FColHeadersRaw: Array.from({ length: 5 }, (_, col) => [{ Caption: 'Col ' + col }]),
    FCellRawData: [['11', '12', '13', '42', '43'], ['21', '22', '23', '52', '53']],
    FCellEls: [[{ textContent: '42 ₽' }, { textContent: '43 ₽' }]],
  });

  const result = await ui.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  const { matrix } = result.output;
  assert.equal(matrix.cols_total, 5);
  assert.equal(matrix.cols_truncated, false);
  assert.equal(matrix.cells[0][0].text, '11');
  assert.equal(matrix.cells[0][3].text, '42 ₽');
  assert.equal(matrix.cells[0][3].raw, '42');
});

test('Dock read filters and sorts the field list without changing the axes', async () => {
  const ui = await activeCube();
  const sorted = await ui.run({ action: 'read', fields_search: 'o', fields_sort: 'desc' });
  assert.equal(sorted.status, 'SUCCEEDED', JSON.stringify(sorted));
  assert.deepEqual(sorted.output.fields.map(field => field.name), ['Shop', 'Region']);
  const filtered = await ui.run({ action: 'read', fields_search: 'SHOP', fields_sort: 'asc' });
  assert.equal(filtered.status, 'SUCCEEDED', JSON.stringify(filtered));
  assert.deepEqual(filtered.output.fields.map(field => field.name), ['Shop']);
  assert.deepEqual(filtered.output.axes.rows.map(dim => dim.name), ['Region']);
  assert.equal(filtered.effect_possible, false);
});

test('Dock reads structured header IDs and resolves repeated prefixes by ID value', async () => {
  const ui = await activeCube();
  const header = ui.grid.FRowHeadersRaw[0][0];
  header.HeaderID = { DW0: 0, DW1: 2, DW2: 30, DW3: 4 };
  ui.grid.FRowHeadersRaw[1][0] = { ...header, HeaderID: { ...header.HeaderID } };
  const request = { action: 'hierarchy', scope: 'node', axis: 'rows', path: ['North'], state: 'collapse' };
  const read = await ui.run(request);
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.matrix.rows.map(row => row.parts[0].header_id), ['0:2:30:4', '0:2:30:4']);
  assert.equal(read.output.hierarchy.target_count, 1);
  assert.deepEqual(ui.transforms, []);
  ui.grid.FRowHeadersRaw[1][0].HeaderID.DW3++;
  assert.equal((await ui.run(request)).error.code, 'CUBE_NODE_NOT_FOUND');
});

test('Dock passes native header arrays and mode to node expansion and collapse', async () => {
  const ui = await activeCube();
  ui.addGhostChip();
  const read = await ui.run({ action: 'read', view_guid: ui.view, max_rows: 1 });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.package_saved, false);
  assert.equal(read.output.matrix.cells[0][0].numeric_value, 0);
  assert.equal(read.output.matrix.rows_truncated, true);
  assert.deepEqual(read.output.axes.rows.map(row => row.name), ['Region']);
  assert.ok(read.output.warnings.includes('dim_chip_mismatch'));
  const expanded = await ui.run({ action: 'hierarchy', scope: 'node', axis: 'rows', path: ['North'], state: 'expand' });
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded));
  assert.deepEqual(ui.transforms, [['rows', ui.grid.FRowHeadersRaw[0], 0, 'e']]);
  assert.equal(expanded.output.matrix.rows[0].parts[0].expanded, true);
  const closed = await ui.run({ action: 'hierarchy', scope: 'node', axis: 'rows', path: ['North'], state: 'collapse' });
  assert.equal(closed.status, 'SUCCEEDED', JSON.stringify(closed));
  assert.deepEqual(ui.transforms.at(-1), ['rows', ui.grid.FRowHeadersRaw[0], 0, 'c']);
  const column = await ui.run({ action: 'hierarchy', scope: 'node', axis: 'columns', path: ['Sum'], state: 'expand' });
  assert.equal(column.status, 'SUCCEEDED', JSON.stringify(column));
  assert.deepEqual(ui.transforms.at(-1), ['columns', ui.grid.FColHeadersRaw[0], 0, 'e']);
  const missing = await ui.run({ action: 'hierarchy', scope: 'node', axis: 'rows', path: ['Missing'], state: 'expand' });
  assert.equal(missing.error.code, 'CUBE_NODE_NOT_FOUND');
});

test('Dock checks all moving dimensions for dependencies before editing and preserves omitted axes', async () => {
  const ui = await activeCube();
  const refused = await ui.run({ action: 'configure', rows: [], filters: ['Region'] });
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  assert.equal(refused.error.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  assert.deepEqual(ui.dependencyChecks, ['Region']);
  const edited = await ui.run({ action: 'configure', columns: ['Shop'], fields_search: 'shop' });
  assert.equal(edited.status, 'SUCCEEDED', JSON.stringify(edited));
  assert.deepEqual(edited.output.axes.rows.map(row => row.name), ['Region']);
  assert.deepEqual(edited.output.axes.columns.map(row => row.name), ['Shop']);
  assert.deepEqual(edited.output.fields.map(row => row.name), ['Shop']);
});

test('Dock validates widths before applying any option and verifies the native row panel width', async () => {
  const ui = await activeCube();
  const invalid = await ui.run({ action: 'options', repeat_headers: true, rows_panel_width: 12 });
  assert.equal(invalid.error.code, 'CUBE_WIDTH_INVALID');
  assert.equal(ui.cache.FRepeatHeaders, false);
  const result = await ui.run({
    action: 'options', repeat_headers: true, hide_single_fact: true, column_width_mode: 'equal_columns',
    rows_panel_width: 200, return_to_scenario: true,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.rows_panel_width, 200);
  assert.equal(result.output.hide_single_fact, true);
  assert.equal(result.output.returned_to_scenario, true);
});

test('Dock sorts by native menu TIDs and treats leaf dimension hierarchy as a no-op', async () => {
  const ui = await activeCube();
  for (const order of ['asc', 'desc', 'original']) {
    const result = await ui.run({ action: 'sort', dimension: 'Region', order });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.axes.rows[0].sort, order);
  }
  for (const state of ['expand', 'collapse']) {
    const leaf = await ui.run({ action: 'hierarchy', scope: 'dimension', dimension: 'Region', state });
    assert.equal(leaf.status, 'SUCCEEDED', JSON.stringify(leaf));
    assert.equal(leaf.output.hierarchy.target_count, 0);
    assert.equal(leaf.effect_possible, false);
  }
  ui.rows.push('Shop');
  for (const scope of ['all', 'rows', 'columns', 'dimension']) {
    const extra = scope === 'dimension' ? { dimension: 'Region' } : {};
    assert.equal((await ui.run({ action: 'hierarchy', scope, state: 'expand', ...extra })).status, 'SUCCEEDED');
    const result = await ui.run({ action: 'hierarchy', scope, state: 'collapse', ...extra });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.hierarchy.scope, scope);
  }
});

test('Dock expands all rows when already expanded visible headers cover only part of the axis', async () => {
  for (const { count, from } of [{ count: 3, from: 0 }, { count: 2, from: 1 }]) {
    const ui = await activeCube();
    ui.grid.FRowHeadersRaw.flat().forEach(part => { part.Expanded = true; });
    ui.dataSource.RowHeaderStore = { ItemsCount: count };
    ui.grid.FromRow = from;

    const result = await ui.run({ action: 'hierarchy', scope: 'rows', state: 'expand' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(ui.hierarchyMenus, ['mniExpandAllRows'], JSON.stringify({ count, from }));
  }
});

test('Dock waits for an expanded dimension to appear below a collapsed parent', async () => {
  const country = { Caption: 'Country', Level: 0, Expandable: true, Expanded: false };
  const region = { Caption: 'Region', Level: 1, Expandable: true, Expanded: true };
  const headers = [[{ ...country, Expanded: true }, region, { Caption: 'Shop', Level: 2 }]];
  const ui = await activeCube(['Country'], headers);
  ui.rows.splice(0, 1, 'Country', 'Region', 'Shop');
  ui.grid.FRowHeadersRaw = [[country]];

  const result = await ui.run({ action: 'hierarchy', scope: 'dimension', dimension: 'Region', state: 'expand' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.hierarchy.target_count, 1);
  assert.equal(result.output.matrix.rows[0].parts[1].expanded, true);
});

test('Dock refreshes the matrix and can expand Region after moving filters to rows', async () => {
  const country = { Caption: 'AP', Level: 0, Expandable: true };
  const region = { Caption: 'East', Level: 1, Expandable: true, Expanded: true };
  const headers = [[{ ...country, Expanded: true }, region, { Caption: 'Shop 1', Level: 2 }]];
  const ui = await activeCube(['Country'], headers, grid => {
    grid.FRowHeadersRaw = [[country]];
  });
  ui.rows.splice(0, 1, 'Country');
  ui.filters.push('Region', 'Shop');
  ui.grid.FRowHeadersRaw = [[{ ...country, Expandable: false }]];

  const moved = await ui.run({
    action: 'configure', rows: ['Country', 'Region', 'Shop'], filters: [], confirm_dependants: true,
  });
  assert.equal(moved.status, 'SUCCEEDED', JSON.stringify(moved));
  assert.deepEqual(moved.output.axes.rows.map(dim => dim.name), ['Country', 'Region', 'Shop']);

  const expanded = await ui.run({ action: 'hierarchy', scope: 'dimension', dimension: 'Region', state: 'expand' });
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded));
  assert.equal(expanded.output.hierarchy.target_count, 1);
  assert.equal(moved.output.matrix.rows[0].parts[0].expandable, true);
  const parts = expanded.output.matrix.rows[0].parts;
  assert.deepEqual(parts.map(({ caption, level }) => [caption, level]), [['AP', 0], ['East', 1], ['Shop 1', 2]]);
  assert.equal(parts[1].expanded, true);
});

test('Dock reorders and transfers dimensions by native insertion and refreshes the chips', async () => {
  const ui = await activeCube();
  ui.rows.push('Shop');
  const reordered = await ui.run({ action: 'configure', rows: ['Shop', 'Region'] });
  assert.equal(reordered.status, 'SUCCEEDED', JSON.stringify(reordered));
  assert.deepEqual(reordered.output.axes.rows.map(dim => dim.name), ['Shop', 'Region']);
  const moved = await ui.run({
    action: 'configure', rows: ['Shop'], filters: ['Region'], confirm_dependants: true,
  });
  assert.equal(moved.status, 'SUCCEEDED', JSON.stringify(moved));
  assert.deepEqual(moved.output.axes.filters.map(dim => dim.name), ['Region']);
  const returned = await ui.run({
    action: 'configure', filters: [], columns: ['Region'], confirm_dependants: true,
  });
  assert.equal(returned.status, 'SUCCEEDED', JSON.stringify(returned));
  assert.deepEqual(returned.output.axes.columns.map(dim => dim.name), ['Region']);
  assert.deepEqual(ui.edits, [
    ['insert', 'rows', 'Shop', 0], ['refresh'],
    ['insert', 'filters', 'Region', 0], ['refresh'],
    ['insert', 'columns', 'Region', 0], ['refresh'],
  ]);
  assert.deepEqual(ui.dependencyChecks, ['Region', 'Region']);
});

test('Dock confirms deletion of a dependent dimension through its native menu', async () => {
  const ui = await activeCube();
  const refused = await ui.run({ action: 'configure', clear_all: true });
  assert.equal(refused.error.code, 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED');
  const result = await ui.run({ action: 'configure', clear_all: true, confirm_dependants: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.axes.rows, []);
  assert.equal(ui.accepted(), 1);
});

test('Dock sorts a row dimension with the Cube pause mask visible', async () => {
  const ui = await activeCube();
  assert.equal((await ui.run({ action: 'options', auto_calculate: false })).status, 'SUCCEEDED');
  assert.ok(ui.pauseMask()?.isConnected);

  const result = await ui.run({ action: 'sort', dimension: 'Region', order: 'desc' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.axes.rows[0].sort, 'desc');
  assert.equal(result.output.auto_calculate, false);
});

test('Dock confirms removal of a dependent dimension with the Cube pause mask visible', async () => {
  const ui = await activeCube();
  assert.equal((await ui.run({ action: 'options', auto_calculate: false })).status, 'SUCCEEDED');
  assert.ok(ui.pauseMask()?.isConnected);

  const result = await ui.run({ action: 'configure', rows: [], confirm_dependants: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.axes.rows, []);
  assert.equal(result.output.auto_calculate, false);
  assert.equal(ui.accepted(), 1);
});

test('Dock clears all axes when Studio retains removed dimensions in FreeDimensions', async () => {
  const ui = await activeCube();
  const result = await ui.run({ action: 'configure', clear_all: true, confirm_dependants: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.axes, { rows: [], columns: [], filters: [] });
  assert.equal(result.output.warnings.includes('dim_chip_mismatch'), false);
  assert.ok(result.output.fields.every(field => field.is_free));
  assert.deepEqual([...ui.inactiveFilters], ['Region']);
});

test('Dock removes a filter dimension while keeping its inactive Studio object', async () => {
  const ui = await activeCube();
  const setup = await ui.run({ action: 'configure', filters: ['Shop'] });
  assert.equal(setup.status, 'SUCCEEDED', JSON.stringify(setup));

  const result = await ui.run({ action: 'configure', filters: [] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.axes.filters, []);
  assert.deepEqual(result.output.axes.rows.map(dim => dim.name), ['Region']);
  assert.equal(result.output.warnings.includes('dim_chip_mismatch'), false);
  assert.equal(result.output.fields.find(field => field.name === 'Shop').is_free, true);
  assert.equal(ui.inactiveFilters.has('Shop'), true);
});

test('Dock reactivates a retained filter dimension and refreshes its chip and matrix', async () => {
  const ui = await activeCube([], undefined, grid => {
    grid.FCellRawData[0][0] = '42';
  });
  for (const filters of [['Shop'], []]) {
    const setup = await ui.run({ action: 'configure', filters });
    assert.equal(setup.status, 'SUCCEEDED', JSON.stringify(setup));
  }
  assert.equal(ui.inactiveFilters.has('Shop'), true);

  const result = await ui.run({ action: 'configure', filters: ['Shop'] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.axes.filters.map(dim => dim.name), ['Shop']);
  assert.equal(result.output.warnings.includes('dim_chip_mismatch'), false);
  assert.equal(result.output.fields.find(field => field.name === 'Shop').is_free, false);
  assert.equal(result.output.matrix.cells[0][0].numeric_value, 42);
  assert.deepEqual(ui.edits, [['filter_usable', 'Shop', true], ['refresh']]);
});

for (const [action, filters] of [['reorders', ['C', 'B']], ['inserts', ['B', 'D', 'C']]]) {
  test('Dock ' + action + ' active filters after retained inactive dimensions', async () => {
    const ui = await activeCube(['A', 'B', 'C', 'D']);
    const setup = await ui.run({ action: 'configure', filters: ['A', 'B', 'C'] });
    assert.equal(setup.status, 'SUCCEEDED', JSON.stringify(setup));
    const removed = await ui.run({ action: 'configure', filters: ['B', 'C'] });
    assert.equal(removed.status, 'SUCCEEDED', JSON.stringify(removed));
    assert.deepEqual(ui.filters, ['A', 'B', 'C']);

    const result = await ui.run({ action: 'configure', filters });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.axes.filters.map(dim => dim.name), filters);
    assert.deepEqual(ui.filters, ['A', ...filters]);
    assert.equal(result.output.warnings.includes('dim_chip_mismatch'), false);
  });
}

test('Dock verifies transpose, the facts receiver, and native display control changes', async () => {
  const ui = await activeCube();
  const layout = await ui.run({ action: 'configure', transpose: true, facts_axis: 'columns' });
  assert.equal(layout.status, 'SUCCEEDED', JSON.stringify(layout));
  assert.deepEqual(layout.output.axes.columns.map(dim => dim.name), ['Region']);
  assert.equal(layout.output.facts_axis, 'columns');
  assert.deepEqual(ui.casePositions, [0]);
  const moved = await ui.run({ action: 'configure', facts_axis: 'rows' });
  assert.equal(moved.status, 'SUCCEEDED', JSON.stringify(moved));
  assert.equal(moved.output.facts_axis, 'rows');
  assert.deepEqual(ui.casePositions, [0, 1]);
  const options = await ui.run({ action: 'options', totals: 'none', fields_panel_open: true, auto_calculate: false,
    column_widths: [{ col_index: 0, width: 120 }] });
  assert.equal(options.status, 'SUCCEEDED', JSON.stringify(options));
  assert.deepEqual(options.output.column_widths, [120]);
  assert.equal(options.output.totals, 'none');
  assert.equal(options.output.fields_panel_open, true);
  assert.equal(options.output.auto_calculate, false);
  assert.equal((await ui.run({ action: 'options', auto_calculate: true })).output.auto_calculate, true);
});

test('Dock reads and toggles the fields panel when its collapsed element is CSS-visible', async () => {
  const ui = await activeCube();
  const read = await ui.run({ action: 'read' });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.fields_panel_open, false);

  for (const [open, clicks] of [[false, 0], [true, 1], [false, 2]]) {
    const result = await ui.run({ action: 'options', fields_panel_open: open });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.fields_panel_open, open);
    assert.equal(ui.fieldsPanelClicks(), clicks);
  }
});

test('Dock resumes calculation before changing totals', async () => {
  const ui = await activeCube();
  assert.equal((await ui.run({ action: 'options', auto_calculate: false })).status, 'SUCCEEDED');

  const result = await ui.run({ action: 'options', auto_calculate: true, totals: 'none' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.auto_calculate, true);
  assert.equal(result.output.totals, 'none');
});

test('Dock resizes columns before pausing calculation', async () => {
  const ui = await activeCube();
  const result = await ui.run({
    action: 'options', auto_calculate: false, column_widths: [{ col_index: 0, width: 120 }],
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.auto_calculate, false);
  assert.deepEqual(result.output.column_widths, [120]);
});

test('Dock pauses and resumes through the native toggle and can leave the paused Cube', async () => {
  const ui = await activeCube();
  const paused = await ui.run({ action: 'options', auto_calculate: false, return_to_scenario: true });
  assert.equal(paused.status, 'SUCCEEDED', JSON.stringify(paused));
  assert.equal(paused.output.returned_to_scenario, true);
  assert.equal(paused.output.auto_calculate, false);
  assert.equal(ui.pauseToggles(), 1);
  assert.ok(ui.pauseMask());

  const foreignMask = ui.addMask();
  const blocked = await ui.run({ action: 'options', auto_calculate: true });
  assert.equal(blocked.error?.code, 'VISUALIZER_PREFLIGHT');
  foreignMask.remove();
  ui.pauseMask().textContent = 'Loading';
  const loading = await ui.run({ action: 'options', auto_calculate: true });
  assert.equal(loading.error?.code, 'VISUALIZER_PREFLIGHT');
  ui.pauseMask().textContent = '';
  ui.cache.FSuspendUpdate = false;
  const active = await ui.run({ action: 'read' });
  assert.equal(active.error?.code, 'VISUALIZER_PREFLIGHT');
  ui.cache.FSuspendUpdate = true;
  assert.equal(ui.pauseToggles(), 1);

  const resumed = await ui.run({ action: 'options', auto_calculate: true });
  assert.equal(resumed.status, 'SUCCEEDED', JSON.stringify(resumed));
  assert.equal(resumed.output.auto_calculate, true);
  assert.equal(ui.pauseToggles(), 2);
  assert.equal(ui.pauseMask(), null);
});

test('Dock resizes visible absolute columns without handles and verifies Studio readback', async () => {
  const ui = await activeCube();
  ui.grid.Elements = undefined;
  ui.grid.FromCol = 3;
  const run = width => ui.run({ action: 'options', column_widths: [{ col_index: 3, width }] });
  const fact = await run(116);
  assert.equal(fact.status, 'SUCCEEDED', JSON.stringify(fact));
  assert.deepEqual(fact.output.column_widths, [116]);
  assert.equal(fact.output.column_widths_offset, 3);
  assert.deepEqual(ui.grid.FColumnWidths, [116]);
  assert.deepEqual(ui.widthLookups, [[-3, 3]]);
  assert.deepEqual(ui.widthEdits, [['fact', 1, 116]]);
  const common = await ui.run({
    action: 'options', column_width_mode: 'equal_columns', column_widths: [{ col_index: 3, width: 130 }],
  });
  assert.equal(common.status, 'SUCCEEDED', JSON.stringify(common));
  assert.deepEqual(common.output.column_widths, [130]);
  assert.deepEqual(ui.widthEdits.at(-1), ['common', 130]);
  const start = ui.now();
  const clamped = await run(250);
  assert.equal(clamped.status, 'AMBIGUOUS');
  assert.equal(clamped.error.code, 'CUBE_RESULT_UNCONFIRMED');
  assert.equal(ui.grid.FColumnWidths[0], 200);
  assert.ok(ui.now() - start < 5000);
});

test('Dock refuses absolute columns outside the visible width window before other changes', async () => {
  const ui = await activeCube();
  ui.grid.FromCol = 3;
  for (const col_index of [0, 4]) {
    const result = await ui.run({
      action: 'options', repeat_headers: true, column_widths: [{ col_index, width: 120 }],
    });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'CUBE_WIDTH_INVALID');
  }
  assert.equal(ui.cache.FRepeatHeaders, false);
  assert.deepEqual(ui.grid.FColumnWidths, [96]);
});

test('Dock drags the visible resize handle for an absolute column index', async () => {
  const ui = await activeCube();
  ui.grid.FromCol = 3;
  const result = await ui.run({ action: 'options', column_widths: [{ col_index: 3, width: 120 }] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(ui.grid.FColumnWidths, [120]);
  assert.deepEqual(ui.widthEdits, []);
});

async function activeCube(extraFields = [], expandedRowHeaders, refreshPivot) {
  const { createActionRuntime } = await import('../lib/executor.mjs');
  const { findStudioOp } = await import('../lib/studio-ops/registry.mjs');
  const ui = createStudioFixture();
  const { controller, document, globals, workflow, workspaceContext, prepReceipt, addElement } = ui;
  const meta = workspaceContext.studioWorkspace.metadata;
  const ref = meta.workspacePreparation.state.workflow_ref;
  const { prefix } = ref;
  const { document_id } = meta.workspacePreparation.state;
  const view = '22222222-2222-2222-2222-222222222222';
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const port = { FGuid: '11111111-1111-1111-1111-111111111111', parent: node, data: { Socket: socket },
    FCell: { parent: node.FCell } };
  node.FPorts = [{ FCollection: [port] }];
  const outputTid = prefix + ';Graph;Source;Output_Data-0';
  prepReceipt.cubeTarget = { node, output: port, socket, outputTid };

  const dom = el => ({ el: { dom: el } });
  const scenario = controller.FController;
  const graph = addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  scenario.FDiagram = { FmxGraph: { container: graph } };
  const crumbTid = prefix + ';workflow-crumb';
  ref.navigation_path = [{ tid: crumbTid }];
  const crumb = addElement(document.body, 'button', { tid: crumbTid, ext: { _node: { data: { node: workflow } } } });
  crumb.rect = { x: 420, y: 80, width: 40, height: 24 };
  const viewsTid = prefix + ';ViewsForm';
  const root = addElement(document.body, 'div', { tid: viewsTid });
  const panel = dom(addElement(root, 'div', { tid: viewsTid + ';cntPorts;' + port.FGuid }));
  const cubeTid = viewsTid + ';CubeView';
  const cube = addElement(root, 'div', { tid: cubeTid });
  let serial = 0;
  const position = el => {
    el.rect = { x: 180 + serial++ * 24, y: 120, width: 20, height: 24 };
    return el;
  };
  const button = (parent, tid, action, attrs = {}) => {
    const el = position(addElement(parent, 'button', { tid, ext: attrs, text: attrs.text }));
    el.activate = action;
    return el;
  };
  const colFacts = position(addElement(cube, 'div', { tid: cubeTid + ';cntColCaseReciever' }));
  const rowFacts = position(addElement(cube, 'div', { tid: cubeTid + ';cntRowCaseReciever' }));
  const facts = position(addElement(colFacts, 'div', { tid: cubeTid + ';pnlCaseItem' }));
  const region = position(addElement(cube, 'div', { tid: cubeTid + ';tlbRowDimReciever;Region' }));
  addElement(region, 'div', { tid: cubeTid + ';tlbRowDimReciever;Region;btnCaption' });
  const colDrop = addElement(cube, 'div', { tid: cubeTid + ';cntColDropZone' });
  const filterDrop = addElement(cube, 'div', { tid: cubeTid + ';cntFilterDropZone' });
  const rowsPanel = addElement(cube, 'div', { tid: cubeTid + ';cntRowsDimsPanel' });
  const rows = ['Region'];
  const columns = [];
  const filters = [];
  const inactiveFilters = new Set();
  const sort = new Map();
  const allFields = ['Region', 'Shop', ...extraFields];
  const activeFilters = () => filters.filter(name => !inactiveFilters.has(name));
  const rpc = name => ({
    get_Name: async () => name, get_SourceName: async () => name, get_DisplayName: async () => name,
    get_FilterEnabled: async () => activeFilters().includes(name), get_SortOrder: async () => sort.get(name) ?? 2,
    get_FilterUsable: async () => !inactiveFilters.has(name),
    async set_FilterUsable(value) {
      assert.equal(value, true);
      assert.equal(inactiveFilters.delete(name), true);
      edits.push(['filter_usable', name, value]);
    },
  });
  const collection = names => ({ get_Count: async () => names().length, getItem: async i => rpc(names()[i]) });
  const edits = [];
  const axisLists = { rows, columns, filters };
  const dimensions = axis => ({
    ...collection(() => axisLists[axis]),
    async InsertAt(dim, index) {
      const name = await dim.get_SourceName();
      const source = Object.values(axisLists).find(list => list.includes(name));
      source.splice(source.indexOf(name), 1);
      axisLists[axis].splice(index, 0, name);
      edits.push(['insert', axis, name, index]);
    },
  });
  const fields = allFields.map(name => ({ data: { Name: name, DisplayName: name, DataType: 5,
    get IsFreeColumn() { return ![...rows, ...columns, ...activeFilters()].includes(name); } } }));
  const dependencyChecks = [];
  const cache = {
    RowsDimensions: dimensions('rows'), ColsDimensions: dimensions('columns'),
    FreeDimensions: dimensions('filters'), FilterDimensions: null, Cases: collection(() => []),
    Dimensions: collection(() => [...rows, ...columns, ...filters]),
    CubeView: { CheckDimDependants: async dim => {
      const name = await dim.get_SourceName();
      dependencyChecks.push(name);
      return name === 'Region' ? 1 : 0;
    } },
    FShowRowsTotal: true, FShowColsTotal: true, FSuspendUpdate: false, FRepeatHeaders: false,
    FHideSingleCaseHeader: false, FColumnWidthMode: 0,
    SetRepeatHeaders(value) { this.FRepeatHeaders = value; },
    SetHideSingleCaseHeader(value) { this.FHideSingleCaseHeader = value; },
    SetColumnWidthMode(value) { this.FColumnWidthMode = value; },
  };
  let casePosition = 0, nativeWidth = 96;
  const casePositions = [], widthEdits = [], widthLookups = [];
  const summaries = {
    get_CasePosition: async () => casePosition,
    async set_CasePosition(value) { casePositions.push(casePosition = value); },
    async SetSubFunctionWidth(index, width) { widthEdits.push(['fact', index, width]); nativeWidth = width; },
    async set_CommonCaseWidth(width) { widthEdits.push(['common', width]); nativeWidth = width; },
  };
  const transforms = [];
  const grid = {
    FRowHeadersRaw: ['North', 'South'].map(Caption => [{ Caption, Level: 0, Expandable: true }]),
    FColHeadersRaw: [[{ Caption: 'Sum', Level: 0, Expandable: true }]],
    FColumnWidths: [96], FCellRawData: [['0'], ['']],
    async DoRefresh() {
      assert.equal(cache.FSuspendUpdate, false, 'Column widths require an active Cube');
      this.FColumnWidths[0] = Math.min(nativeWidth, 200);
    },
    async TransformRowHeader(headers, level, mode) {
      assert.equal(headers, this.FRowHeadersRaw[0]);
      transforms.push(['rows', headers, level, mode]);
      headers[level].Expanded = mode === 'e';
    },
    async TransformColHeader(headers, level, mode) {
      assert.equal(headers, this.FColHeadersRaw[0]);
      transforms.push(['columns', headers, level, mode]);
      headers[level].Expanded = mode === 'e';
    },
  };
  const header = position(addElement(cube, 'div'));
  header.getBoundingClientRect = () => ({ ...header.rect, right: header.rect.x + header.rect.width,
    bottom: header.rect.y + header.rect.height, top: header.rect.y });
  const colCell = position(addElement(cube, 'td'));
  colCell.textContent = '0';
  colCell.getBoundingClientRect = () => ({ ...colCell.rect, right: header.getBoundingClientRect().right });
  grid.Elements = { ColHeaderTableEl: header };
  grid.FCellEls = [[colCell]];
  const nativeStyle = globals.getComputedStyle;
  globals.getComputedStyle = el => ({ ...nativeStyle(el), cursor: el === header ? 'col-resize' : 'auto' });
  const changeHeaders = (axis, expanded) => {
    if (axis !== 'columns') grid.FRowHeadersRaw.flat().forEach(part => { part.Expanded = expanded; });
    if (axis !== 'rows') grid.FColHeadersRaw.flat().forEach(part => { part.Expanded = expanded; });
  };
  const menuButton = (tid, items, parent = cube) => {
    const menu = addElement(document.body, 'div', { className: 'x-menu' });
    menu.style.display = 'none';
    for (const [id, label, action] of items) {
      button(menu, tid + ';' + id, () => { menu.style.display = 'none'; action(); }, { text: label });
    }
    button(parent, tid, null, { getMenu: () => dom(menu), showMenu: () => { menu.style.display = ''; } });
  };
  const filterChips = new Map();
  const refreshFilterChips = () => {
    for (const name of activeFilters()) {
      if (filterChips.has(name)) {
        cube.appendChild(filterChips.get(name));
        continue;
      }
      const tid = cubeTid + ';tlbFilterDimReciever;' + name;
      const chip = addElement(cube, 'div', { tid });
      addElement(chip, 'div', { tid: tid + ';btnCaption' });
      menuButton(tid + ';btnArrow', [['DestroyMniItemId', '', () => {
        inactiveFilters.add(name);
        filterChips.delete(name);
        chip.remove();
      }]], chip);
      filterChips.set(name, chip);
    }
  };
  let confirmations = 0, rowExpansionPending = false;
  menuButton(cubeTid + ';tlbRowDimReciever;Region;btnArrow', [
    ...['mniAscSort', 'mniDescSort', 'mniUnsort'].map((id, i) => [id, '', () => sort.set('Region', i)]),
    ['mniExpand', '', () => {
      if (!grid.FRowHeadersRaw[0]?.[0]?.Expandable) return;
      if (expandedRowHeaders) rowExpansionPending = true;
      else changeHeaders('rows', true);
    }],
    ['mniCollapse', '', () => changeHeaders('rows', false)],
    ['DestroyMniItemId', '', () => {
      const modal = ui.showCloseConfirm(null, { message: 'Измерение используется в формулах. Продолжить?' });
      modal.dialog.setAttribute('data-tid', 'msgbox');
      modal.dialog.setAttribute('role', 'alertdialog');
      button(modal.dialog, 'msgbox;tlb;no', () => { throw Error('Unexpected cancellation'); });
      position(modal.yesButton).activate = () => {
        rows.splice(0, 1);
        filters.push('Region');
        inactiveFilters.add('Region');
        region.remove();
        modal.mask.remove();
        modal.dialog.remove();
        confirmations++;
      };
    }],
  ], region);
  const hierarchyMenus = [];
  for (const [verb, expanded] of [['Expand', true], ['Collapse', false]]) {
    menuButton(cubeTid + ';btn' + verb, [['', 'all'], ['Rows', 'rows'], ['Cols', 'columns']].map(([suffix, axis]) => {
      const item = 'mni' + verb + 'All' + suffix;
      return [item, axis, () => {
        hierarchyMenus.push(item);
        changeHeaders(axis, expanded);
      }];
    }));
  }
  menuButton(cubeTid + ';btnShowTotal', [['mniShowTotalNone', 'None', () => {
    assert.equal(cache.FSuspendUpdate, false, 'Totals require an active Cube');
    cache.FShowRowsTotal = cache.FShowColsTotal = false;
  }]]);
  const fieldsPanel = addElement(cube, 'div', { tid: cubeTid + ';pnlParams' });
  const pnlParams = { ...dom(fieldsPanel), collapsed: 'left' };
  const btnFields = { pressed: false };
  fieldsPanel.rect.width = 0;
  // Chromium's CSS visibility check can pass even when the panel has zero width.
  fieldsPanel.checkVisibility = () => true;
  let fieldsPanelClicks = 0;
  button(cube, cubeTid + ';btnFields', () => {
    fieldsPanelClicks++;
    btnFields.pressed = !btnFields.pressed;
    pnlParams.collapsed = btnFields.pressed ? false : 'left';
    fieldsPanel.rect.width = btnFields.pressed ? 340 : 0;
  });
  const pivot = addElement(cube, 'div', { tid: cubeTid + ';cmpPivotGrid',
    className: 'bg-viewers-cube-monochrome x-item-disabled' });
  let pauseMask = null, pauseToggles = 0;
  button(cube, cubeTid + ';btnSuspendAutoCalculate', () => {
    pauseToggles++;
    cache.FSuspendUpdate = !cache.FSuspendUpdate;
    if (cache.FSuspendUpdate) pauseMask = addElement(pivot, 'div', { className: 'x-mask x-border-box' });
    else {
      pauseMask.remove();
      pauseMask = null;
    }
  });
  button(cube, cubeTid + ';btnTranspose', () => {
    columns.push(...rows.splice(0));
    casePosition = 1;
    rowFacts.appendChild(facts);
  });
  class CubeView {}
  class ViewsForm {}
  class CubeViewVendor {}
  let width = 150;
  const colZone = dom(colDrop);
  const filterZone = dom(filterDrop);
  const base = Object.assign(new CubeView(), {
    FView: dom(cube), FStatus: 4, FCachedCubeView: cache, FPivotGrid: grid, FColumnsStore: ui.makeStore(fields),
    FCubeView: { get_Summaries: async () => summaries },
    FPivotDataSource: {
      CaseStore: { GetRightMostSubFunction: (level, col) => {
        widthLookups.push([level, col]);
        return col % 2;
      } },
      async Refresh() {},
    },
    async RefreshCaseItem() { (casePosition === 1 ? rowFacts : colFacts).appendChild(facts); },
    Items: { pnlParams, btnFields, cntColDropZone: colZone, cntFilterDropZone: filterZone, cntRowsDimsPanel: {
      ...dom(rowsPanel), getWidth: () => width, setWidth: value => { width = value; },
    } },
    FDDController: {
      EmulateDropFromColumnGrid(record, zone) {
        if (zone === filterZone) {
          if (inactiveFilters.has(record.data.Name)) return;
          filters.push(record.data.Name);
          refreshFilterChips();
          return;
        }
        assert.equal(zone, colZone);
        columns.push(record.data.Name);
      },
      RefreshDimensionItems() {
        edits.push(['refresh']);
        refreshFilterChips();
      },
    },
  });
  if (refreshPivot) {
    let pivotRefreshPending = false;
    base.UpdateCubeView = async mutate => {
      const before = edits.length;
      await mutate();
      pivotRefreshPending = edits.length > before;
    };
    base.UpdatePivotGrid = async (position, force) => {
      assert.equal(position, 0);
      assert.equal(force, true);
      if (pivotRefreshPending) refreshPivot(grid);
      pivotRefreshPending = false;
    };
  }
  const visualizers = Object.assign(new ViewsForm(), {
    FView: dom(root), FModelNode: node.data, FActiveViewGuid: view,
    FPortList: { [port.FGuid]: { Type: 0, Panel: panel } },
    FViewDescList: { [view]: { PortPanel: panel, Vendor: new CubeViewVendor(), BaseView: base } },
  });
  const activate = () => {
    root.style.display = '';
    if (pauseMask && !pauseMask.isConnected) pivot.appendChild(pauseMask);
    graph.style.display = 'none';
    controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
    controller.FController = visualizers;
  };
  activate();
  let time = Date.now(), opId = 0, start, point;
  let onNextWait;
  class Clock extends Date { static now() { return time; } }
  const page = {
    evaluate: async code => structuredClone(await runInNewContext(code, { ...globals, Date: Clock })),
    waitForTimeout: async ms => {
      time += ms;
      const callback = onNextWait;
      onNextWait = undefined;
      callback?.();
      if (rowExpansionPending) {
        rowExpansionPending = false;
        grid.FRowHeadersRaw = expandedRowHeaders;
      }
    },
    mouse: {
      click: async (x, y) => {
        const element = document.elementFromPoint(x, y);
        if (element === crumb) {
          root.style.display = 'none';
          pauseMask?.remove();
          graph.style.display = '';
          controller.Node.data.node = workflow;
          controller.FController = scenario;
          return;
        }
        assert.equal(typeof element.activate, 'function');
        element.activate();
      },
      move: async (x, y) => { point = { x, y, el: document.elementFromPoint(x, y) }; },
      down: async () => { start = point; },
      up: async () => {
        assert.equal(start.el, header);
        assert.equal(cache.FSuspendUpdate, false, 'Column widths require an active Cube');
        grid.FColumnWidths[0] += point.x - start.x;
      },
    },
  };
  const runtime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace, pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, { Date: Clock })(page),
  });
  const run = patch => {
    activate();
    const op = findStudioOp('dock_visualizer_cube_layout');
    assert.ok(op);
    return runtime.runStudioOp(op, {
      operation_id: 'cube-' + (++opId), document_id, workflow_id: ref.workflow_id, node_id: node.FGuid,
      output_port: 'Output_Data-0', return_to_scenario: false, ...patch,
    });
  };
  let scrollTick;
  const style = globals.getComputedStyle;
  globals.getComputedStyle = el => ({ ...style(el), overflowX: el.style.overflow, overflowY: el.style.overflow });
  globals.Event = Event;
  globals.setTimeout = callback => {
    const tick = scrollTick;
    scrollTick = undefined;
    tick?.();
    callback();
  };
  return {
    run, view, transforms, dependencyChecks, cache, rows, filters, inactiveFilters, sort, grid, edits, casePositions,
    dataSource: base.FPivotDataSource, hierarchyMenus,
    widthEdits, widthLookups, fieldsPanelClicks: () => fieldsPanelClicks,
    pauseMask: () => pauseMask, pauseToggles: () => pauseToggles,
    addMask: () => addElement(document.body, 'div', { className: 'x-mask x-border-box' }),
    onNextWait: callback => { onNextWait = callback; },
    onScrollTick: callback => { scrollTick = callback; },
    addPivotScroller: () => {
      const pane = addElement(cube, 'div', { tid: cubeTid + ';cmpPivotGrid' });
      addElement(pane, 'td');
      pane.style.overflow = 'auto';
      return Object.assign(pane, { scrollTop: 0, scrollLeft: 0,
        clientHeight: 10, scrollHeight: 400, clientWidth: 10, scrollWidth: 300 });
    },
    addVirtualPivot: () => {
      const pane = addElement(cube, 'div', { tid: cubeTid + ';cmpPivotGrid' });
      const scroller = addElement(pane, 'div', { className: 'bg-viewers-cube-pivot-cells-scroller' });
      const inner = addElement(pane, 'div', { className: 'bg-viewers-cube-pivot-cells' });
      scroller.style.overflow = 'auto';
      inner.style.overflow = 'hidden';
      Object.assign(scroller, { scrollTop: 0, clientHeight: 700, scrollHeight: 4179 });
      Object.assign(inner, { scrollTop: 0, clientHeight: 700, scrollHeight: 722, dispatchEvent() {} });
      return { scroller, inner, makeCell: text => addElement(inner, 'td', { text }) };
    },
    addGhostChip: () => addElement(cube, 'div', { tid: cubeTid + ';tlbColDimReciever;Ghost;btnCaption' }),
    accepted: () => confirmations, now: () => time,
  };
}

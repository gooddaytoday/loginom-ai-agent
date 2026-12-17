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

test('wire budget omits whole matrix rows without changing cell content or totals', async () => {
  const { boundCubeReceipt } = await import('../lib/studio-ops/visualizer-cube-common.mjs');
  const { trimCubeMatrix } = await import('../lib/studio-ops/visualizer-cube-layout-helpers.mjs');
  const { previewWireSize, USER_PREVIEW_WIRE_BUDGET } = await import('../lib/user-preview-budget.mjs');
  const text = 'Сумма '.repeat(1300);
  const matrix = readCubeMatrix({
    FRowHeadersRaw: [[{ Caption: 'North' }], [{ Caption: 'Total' }]],
    FColHeadersRaw: [[{ Caption: 'A' }]],
    FCellEls: [[{ textContent: '0' }], [{ textContent: text }]],
    FCellRawData: [['0'], [text]],
  }, { row_offset: 0, col_offset: 0, max_rows: 2, max_cols: 1 });
  const result = boundCubeReceipt({ output: { matrix } }, trimCubeMatrix);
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

test('Dock reads the addressed Cube and confirms node expansion with the native third argument', async () => {
  const ui = await activeCube();
  const read = await ui.run({ action: 'read', view_guid: ui.view, max_rows: 1 });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.package_saved, false);
  assert.equal(read.output.matrix.cells[0][0].numeric_value, 0);
  assert.equal(read.output.matrix.rows_truncated, true);
  assert.deepEqual(read.output.axes.rows.map(row => row.name), ['Region']);
  assert.ok(read.output.warnings.includes('dim_chip_mismatch'));
  const expanded = await ui.run({ action: 'hierarchy', scope: 'node', axis: 'rows', path: ['North'], state: 'expand' });
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded));
  assert.deepEqual(ui.transforms, [[0, 0, true]]);
  assert.equal(expanded.output.matrix.rows[0].parts[0].expanded, true);
  const closed = await ui.run({ action: 'hierarchy', scope: 'node', axis: 'rows', path: ['North'], state: 'collapse' });
  assert.equal(closed.status, 'SUCCEEDED', JSON.stringify(closed));
  assert.deepEqual(ui.transforms.at(-1), [0, 0, false]);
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

test('Dock sorts in all three orders and uses native hierarchy scope menus', async () => {
  const ui = await activeCube();
  for (const order of ['asc', 'desc', 'original']) {
    const result = await ui.run({ action: 'sort', dimension: 'Region', order });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.axes.rows[0].sort, order);
  }
  for (const scope of ['all', 'rows', 'columns', 'dimension']) {
    const extra = scope === 'dimension' ? { dimension: 'Region' } : {};
    assert.equal((await ui.run({ action: 'hierarchy', scope, state: 'expand', ...extra })).status, 'SUCCEEDED');
    const result = await ui.run({ action: 'hierarchy', scope, state: 'collapse', ...extra });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.hierarchy.scope, scope);
  }
});

test('Dock confirms a dependent transfer only when explicitly requested and verifies its destination', async () => {
  const ui = await activeCube();
  const result = await ui.run({ action: 'configure', rows: [], filters: ['Region'], confirm_dependants: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.axes.filters.map(dim => dim.name), ['Region']);
  assert.deepEqual(result.output.axes.rows, []);
  assert.equal(ui.accepted(), 1);
});

test('Dock verifies transpose, the facts receiver, and native display control changes', async () => {
  const ui = await activeCube();
  const layout = await ui.run({ action: 'configure', transpose: true, facts_axis: 'rows' });
  assert.equal(layout.status, 'SUCCEEDED', JSON.stringify(layout));
  assert.deepEqual(layout.output.axes.columns.map(dim => dim.name), ['Region']);
  assert.equal(layout.output.facts_axis, 'rows');
  const options = await ui.run({ action: 'options', totals: 'none', fields_panel_open: true, auto_calculate: false,
    column_widths: [{ col_index: 0, width: 120 }] });
  assert.equal(options.status, 'SUCCEEDED', JSON.stringify(options));
  assert.deepEqual(options.output.column_widths, [120]);
  assert.equal(options.output.totals, 'none');
  assert.equal(options.output.fields_panel_open, true);
  assert.equal(options.output.auto_calculate, false);
  assert.equal((await ui.run({ action: 'options', auto_calculate: true })).output.auto_calculate, true);
});

async function activeCube() {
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
  const filterDrop = position(addElement(cube, 'div', { tid: cubeTid + ';cntFilterDropZone' }));
  const region = position(addElement(cube, 'div', { tid: cubeTid + ';tlbRowDimReciever;Region' }));
  addElement(region, 'div', { tid: cubeTid + ';tlbRowDimReciever;Region;btnCaption' });
  addElement(cube, 'div', { tid: cubeTid + ';tlbColDimReciever;Ghost;btnCaption' });
  const colDrop = addElement(cube, 'div', { tid: cubeTid + ';cntColDropZone' });
  const rowsPanel = addElement(cube, 'div', { tid: cubeTid + ';cntRowsDimsPanel' });
  const rows = ['Region'];
  const columns = [];
  const filters = [];
  const sort = new Map();
  const allFields = ['Region', 'Shop'];
  const rpc = name => ({
    get_Name: async () => name, get_SourceName: async () => name, get_DisplayName: async () => name,
    get_IsFiltered: async () => false, get_SortOrder: async () => sort.get(name) ?? 'original',
  });
  const collection = names => ({ get_Count: async () => names().length, getItem: async i => rpc(names()[i]) });
  const fields = allFields.map(name => ({ data: { Name: name, DisplayName: name, DataType: 5,
    get IsFreeColumn() { return ![...rows, ...columns].includes(name); } } }));
  const dependencyChecks = [];
  const cache = {
    RowsDimensions: collection(() => rows), ColsDimensions: collection(() => columns),
    FreeDimensions: collection(() => allFields.filter(name => ![...rows, ...columns, ...filters].includes(name))),
    Dimensions: collection(() => [...rows, ...columns, ...filters]), Cases: collection(() => []),
    CubeView: { CheckDimDependants: async dim => {
      dependencyChecks.push(await dim.get_SourceName());
      return 1;
    } },
    FShowRowsTotal: true, FShowColsTotal: true, FSuspendUpdate: false, FRepeatHeaders: false,
    FHideSingleCaseHeader: false, FColumnWidthMode: 0,
    SetRepeatHeaders(value) { this.FRepeatHeaders = value; },
    SetHideSingleCaseHeader(value) { this.FHideSingleCaseHeader = value; },
    SetColumnWidthMode(value) { this.FColumnWidthMode = value; },
  };
  const transforms = [];
  const grid = {
    FRowHeadersRaw: ['North', 'South'].map(Caption => [{ Caption, Level: 0, Expandable: true }]),
    FColHeadersRaw: [[{ Caption: 'Sum', Level: 0, Expandable: true }]],
    FColumnWidths: [96], FCellRawData: [['0'], ['']],
    async TransformRowHeader(row, level, expand) {
      transforms.push([row, level, expand]);
      this.FRowHeadersRaw[row][level].Expanded = expand;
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
  const menuButton = (tid, items) => {
    const menu = addElement(document.body, 'div', { className: 'x-menu' });
    menu.style.display = 'none';
    for (const [id, label, action] of items) {
      button(menu, tid + ';' + id, () => { menu.style.display = 'none'; action(); }, { text: label });
    }
    button(cube, tid, null, { getMenu: () => dom(menu), showMenu: () => { menu.style.display = ''; } });
  };
  menuButton(cubeTid + ';tlbRowDimReciever;Region;btnArrow', [
    ...Object.entries({ asc: 'по возрастанию', desc: 'по убыванию', original: 'по исходному порядку' })
      .map(([order, label]) => [order, 'Сортировка ' + label, () => sort.set('Region', order)]),
    ['open', 'Развернуть', () => changeHeaders('rows', true)],
    ['close', 'Свернуть', () => changeHeaders('rows', false)],
  ]);
  for (const [verb, expanded] of [['Expand', true], ['Collapse', false]]) {
    menuButton(cubeTid + ';btn' + verb, [['', 'all'], ['Rows', 'rows'], ['Cols', 'columns']].map(([suffix, axis]) =>
      ['mni' + verb + 'All' + suffix, axis, () => changeHeaders(axis, expanded)]));
  }
  menuButton(cubeTid + ';btnShowTotal', [['mniShowTotalNone', 'None', () => {
    cache.FShowRowsTotal = cache.FShowColsTotal = false;
  }]]);
  const fieldsPanel = addElement(cube, 'div', { tid: cubeTid + ';pnlParams' });
  fieldsPanel.style.display = 'none';
  button(cube, cubeTid + ';btnFields', () => { fieldsPanel.style.display = ''; });
  button(cube, cubeTid + ';btnSuspendAutoCalculate', () => { cache.FSuspendUpdate = !cache.FSuspendUpdate; });
  button(cube, cubeTid + ';btnTranspose', () => {
    columns.push(...rows.splice(0));
    rowFacts.appendChild(facts);
  });
  class CubeView {}
  class ViewsForm {}
  class CubeViewVendor {}
  let width = 150;
  const colZone = dom(colDrop);
  const base = Object.assign(new CubeView(), {
    FView: dom(cube), FStatus: 4, FCachedCubeView: cache, FPivotGrid: grid, FColumnsStore: ui.makeStore(fields),
    Items: { cntColDropZone: colZone, cntRowsDimsPanel: {
      ...dom(rowsPanel), getWidth: () => width, setWidth: value => { width = value; },
    } },
    FDDController: { EmulateDropFromColumnGrid(record, zone) {
      assert.equal(zone, colZone);
      columns.push(record.data.Name);
    } },
  });
  const visualizers = Object.assign(new ViewsForm(), {
    FView: dom(root), FModelNode: node.data, FActiveViewGuid: view,
    FPortList: { [port.FGuid]: { Type: 0, Panel: panel } },
    FViewDescList: { [view]: { PortPanel: panel, Vendor: new CubeViewVendor(), BaseView: base } },
  });
  const activate = () => {
    root.style.display = '';
    graph.style.display = 'none';
    controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
    controller.FController = visualizers;
  };
  activate();
  let time = Date.now(), opId = 0, start, point, confirmations = 0;
  class Clock extends Date { static now() { return time; } }
  const page = {
    evaluate: async code => structuredClone(await runInNewContext(code, { ...globals, Date: Clock })),
    waitForTimeout: async ms => { time += ms; },
    mouse: {
      click: async (x, y) => {
        const element = document.elementFromPoint(x, y);
        if (element === crumb) {
          root.style.display = 'none';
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
        if (start.el === header) {
          grid.FColumnWidths[0] += point.x - start.x;
          return;
        }
        assert.equal(start.el, region);
        assert.equal(point.el, filterDrop);
        const modal = ui.showCloseConfirm(null, { message: 'Измерение используется в формулах. Продолжить?' });
        modal.dialog.setAttribute('data-tid', 'msgbox');
        modal.dialog.setAttribute('role', 'alertdialog');
        button(modal.dialog, 'msgbox;tlb;no', () => { throw Error('Unexpected cancellation'); });
        position(modal.yesButton).activate = () => {
          rows.splice(0);
          filters.push('Region');
          modal.mask.remove();
          modal.dialog.remove();
          confirmations++;
        };
      },
    },
  };
  const runtime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace, pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, { Date: Clock, Buffer })(page),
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
  return { run, view, transforms, dependencyChecks, cache, accepted: () => confirmations };
}

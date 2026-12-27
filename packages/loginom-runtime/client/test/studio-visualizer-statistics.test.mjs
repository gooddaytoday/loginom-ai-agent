import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {trimStatistics} from '../lib/studio-ops/visualizer-statistics.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const portGuid = '11111111-1111-1111-1111-111111111111';
const viewGuid = '22222222-2222-2222-2222-222222222222';
const tool = 'dock_visualizer_statistics';

function statisticsFixture({incomplete = false, active = true, width = 211} = {}) {
  const ui = createStudioFixture();
  const {document, controller, workflow, components} = ui;
  const prefix = 'MF;TF-1';
  const viewsTid = prefix + ';ViewsForm';
  let x = 20;
  const add = (parent, tid, props = {}, click) => {
    const el = ui.addElement(parent, 'div', {tid, ext: props});
    el.rect = {x, y: 120, width: 20, height: 20};
    x += 22;
    el.click = click;
    return components.get(el.id);
  };
  const dom = cmp => cmp.el.dom;
  const graph = add(document.body, prefix + ';ModelForm;cmpDiagram');
  const drawing = add(dom(graph), prefix + ';Graph;Source');
  const outputTid = prefix + ';Graph;Source;Output_Data-0';
  const output = add(dom(graph), outputTid);
  const cell = {};
  const socket = {Status: 3};
  const node = {FGuid: 'node-1', FCell: cell, data: {Status: active ? 4 : 2}};
  const port = {FGuid: portGuid, FType: 1, parent: node, FCell: {parent: cell}, data: {Socket: socket}};
  node.FPorts = [{FCollection: [port]}];
  const ancestor = {ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data};
  const scenario = controller.FController;
  const drawings = new Map([[cell, dom(drawing)], [port.FCell, dom(output)]]);
  scenario.FDiagram = {
    FNodes: {FCollection: [node]},
    TestIdentifier: {GetId: target => target === port.FCell ? outputTid : null},
    FmxGraph: {
      container: dom(graph), getSelectionCells: () => [cell],
      view: {getState: target => ({shape: {node: drawings.get(target)}})},
    },
  };
  class ViewsForm {}
  class StatView {}
  class StatViewVendor {}
  const root = add(document.body, viewsTid);
  const panel = add(dom(root), viewsTid + ';cntPorts;' + portGuid);
  const viewRoot = add(dom(root), viewsTid + ';StatView');
  const label = add(dom(viewRoot), viewsTid + ';StatView;tlbTopToolBar;lblRowCount');
  const rotate = add(dom(viewRoot), viewsTid + ';StatView;btnStatisticsInRows', {pressed: false});
  const fields = Array.from({length: width}, (_, i) => ({data: {
    Name: 'field' + i, DisplayName: 'Field ' + i, DataType: 4, DataKind: 1,
    Statuses: [3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3],
    Strings: [null, null, '0', '9 007 199 254 740 993', ...Array(13).fill(null)],
    Min: 0, Max: 9007199254740993n,
  }}));
  const store = ui.makeStore(fields, {totalCount: incomplete ? width + 1 : 0});
  const grid = add(dom(viewRoot), viewsTid + ';StatView;grdStatisticsInColumns', {
    getStore: () => store,
    getColumnManager: () => ({getColumns: () => [{dataIndex: 'svitMin'}, {dataIndex: 'svitMax'}]}),
  });
  const base = Object.assign(new StatView(), {
    FView: viewRoot, FStatus: 4, FRowCount: 1234, FStatisticsStore: store,
    Items: {lblRowCount: label, grdStatisticsInColumns: grid, btnStatisticsInRows: rotate},
  });
  const views = Object.assign(new ViewsForm(), {
    FView: root, FModelNode: node.data, FCardsContextMenu: {}, Items: {pnlVendors: root},
    FViewDescList: {}, FPortList: {[portGuid]: {Type: 0, Panel: panel}},
  });
  const card = add(dom(panel), viewsTid + ';ViewerCard', {}, () => {
    views.FActiveViewGuid = viewGuid;
    dom(viewRoot).style.display = '';
  });
  views.FViewDescList[viewGuid] = {PortPanel: panel, Vendor: new StatViewVendor(), BaseView: base,
    ViewerCard: {FView: card}};
  dom(root).style.display = 'none';
  dom(viewRoot).style.display = 'none';
  add(dom(graph), prefix + ';Graph;Source;Visualizers', {}, () => {
    controller.FController = views;
    controller.Node.data.node = ancestor;
    dom(graph).style.display = 'none';
    dom(root).style.display = '';
  });
  const {metadata} = ui.workspaceContext.studioWorkspace;
  const breadcrumb = prefix + ';scenario-crumb';
  metadata.workspacePreparation.state.workflow_ref.navigation_path = [{tid: breadcrumb}];
  add(dom(root), breadcrumb, {_node: {data: {node: workflow}}}, () => {
    controller.FController = scenario;
    controller.Node.data.node = workflow;
    views.FActiveViewGuid = null;
    dom(root).style.display = 'none';
    dom(graph).style.display = '';
  });
  const clock = class extends Date {
    static time = Date.now();
    static now() { return this.time += 1000; }
  };
  const gestures = [];
  const page = {
    ...ui.page,
    async evaluate(code) { return structuredClone(await runInNewContext(code, ui.globals)); },
    mouse: {
      async click(x, y, options) {
        const el = document.elementFromPoint(x, y);
        gestures.push(el.getAttribute('data-tid'));
        await el.click?.(options);
      },
    },
  };
  const runtime = createActionRuntime({
    studioWorkspace: ui.workspaceContext.studioWorkspace, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, {Date: clock})(page),
  });
  let seq = 0;
  const run = params => {
    clock.time = Date.now();
    const request = {
      operation_id: 'stat-' + ++seq, action: 'read', document_id: 'doc-1', workflow_id: 'wf-1',
      node_id: 'node-1', output_port: 'Output_Data-0', view_guid: viewGuid, ...params,
    };
    if (request.view_guid === undefined) delete request.view_guid;
    const op = findStudioOp(tool);
    assert.ok(op, 'Statistics matrix operation must be registered');
    return runtime.runStudioOp(op, request);
  };
  return {ui, add, dom, grid, fields, base, viewRoot, gestures, run};
}

test('reads the first and last pages of a wide matrix when ExtJS total is zero', async () => {
  const fixture = statisticsFixture();
  const first = await fixture.run({});
  assert.equal(first.status, 'SUCCEEDED');
  assert.equal(first.output.matrix.offset, 0);
  assert.equal(first.output.matrix.next_offset, 10);
  assert.deepEqual(first.output.matrix.fields.map(field => field.name),
    Array.from({length: 10}, (_, i) => 'field' + i));

  const result = await fixture.run({field_offset: 209});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  const {matrix} = result.output;
  assert.equal(matrix.total, 211);
  assert.equal(matrix.offset, 209);
  assert.equal(matrix.next_offset, null);
  assert.deepEqual(matrix.fields.map(field => field.name), ['field209', 'field210']);
  assert.equal(matrix.fields[0].indicators[2].value, 0);
  assert.equal(matrix.fields[0].indicators[3].value, '9007199254740993');
  assert.equal(matrix.fields[0].indicators[16].state, 'unavailable');
  assert.equal(result.output.package_saved, false);
});

const numericIndicators = [2, 3, 4, 5, 14, 16];

function transposedStatisticsFixture() {
  const names = ['Value', 'Score'];
  const fixture = statisticsFixture({width: names.length});
  const {ui, add, dom, grid, base, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  const fields = names.map((Name, i) => ({data: {
    Name, fpDisplayName: Name + Name, Min: 2 - i,
    HasHistogram: true, HistogramArray: [3, 1], HistogramMarksArray: [0, 2],
    Statuses: [0, 3, 0], Strings: [null, null, String(2 - i)],
  }}));
  const source = ui.makeStore(fields);
  base.FStatisticsStore = source;
  grid.getStore = () => source;
  const rows = Array.from({length: 17}, (_, IndicatorType) => ({data: {
    IndicatorType, Hidden: IndicatorType > 1 && !numericIndicators.includes(IndicatorType),
    $StatIndicators: IndicatorType === 2 ? 'Минимум' : '',
    StatisticsStore: source,
  }}));
  const visibleRows = rows.filter(row => numericIndicators.includes(row.data.IndicatorType));
  const rowStore = ui.makeStore(rows, {filtered: true, visibleRows, totalCount: 0});
  const columns = [{dataIndex: '$StatIndicators'}, ...names.map(dataIndex => ({dataIndex}))];
  const position = {rowIdx: 0, column: columns[0]};
  const rowGrid = add(root, tid + 'grdStatisticsInRows', {
    getStore: () => rowStore,
    getColumnManager: () => ({getColumns: () => columns}),
    getSelectionModel: () => ({getPosition: () => position}),
  });
  const rotate = base.Items.btnStatisticsInRows;
  dom(rowGrid).style.display = 'none';
  dom(rotate).click = () => {
    rotate.pressed = !rotate.pressed;
    dom(grid).style.display = rotate.pressed ? 'none' : '';
    dom(rowGrid).style.display = rotate.pressed ? '' : 'none';
  };
  return {...fixture, rowGrid, rows, visibleRows, position, columns};
}

test('confirms STAT-17 on the same card with the native filtered indicator rows', async () => {
  const fixture = transposedStatisticsFixture();
  const initial = await fixture.run({include_graphs: true});
  assert.equal(initial.status, 'SUCCEEDED');
  assert.equal(initial.output.matrix.orientation, 'columns');
  assert.equal(initial.output.matrix.row_count, 1234);
  assert.deepEqual(initial.output.matrix.fields[0].histogram, {frequencies: [3, 1], marks: [0, 2]});

  const turned = await fixture.run({action: 'orient', orientation: 'rows', include_graphs: true});
  assert.equal(turned.status, 'SUCCEEDED', JSON.stringify(turned.error));
  assert.equal(turned.output.view_guid, initial.output.view_guid);
  assert.equal(turned.output.matrix.orientation, 'rows');
  assert.equal(turned.output.matrix.row_count, initial.output.matrix.row_count);
  assert.ok(turned.output.matrix.fields.every(field => !Object.hasOwn(field, 'histogram')));
  assert.equal(turned.output.matrix.selected_field, null);
  assert.deepEqual(turned.output.matrix.shown_fields, ['Value', 'Score']);
  assert.deepEqual(turned.output.matrix.visible_indicators, numericIndicators);

  fixture.position.column = fixture.columns[2];
  const selected = await fixture.run({});
  assert.equal(selected.status, 'SUCCEEDED');
  assert.equal(selected.output.matrix.selected_field, 'Score');
  assert.equal(selected.output.matrix.fields.find(field => field.name === 'Score').indicators[2].value, 1);

  const restored = await fixture.run({action: 'orient', orientation: 'columns', include_graphs: true});
  assert.equal(restored.status, 'SUCCEEDED', JSON.stringify(restored.error));
  assert.equal(restored.output.view_guid, initial.output.view_guid);
  assert.deepEqual(restored.output.matrix, initial.output.matrix);
  assert.equal(restored.output.package_saved, false);
  assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnStatisticsInRows')).length, 2);
  assert.equal(fixture.gestures.some(tid => /btnSave|Wizard/.test(tid)), false);
});

test('STAT-90 reads buffered Statistics pages beyond the rendered rows', async t => {
  for (const offset of [0, 50, 99]) {
    await t.test(String(offset), async () => {
      const fixture = statisticsFixture({width: 101});
      const {ui, grid, fields, add, dom} = fixture;
      const cell = dom(add(dom(grid), 'MF;TF-1;ViewsForm;StatView;colMin'));
      ui.addElement(cell, 'div', {className: 'cell-msg-status', text: 'Rendered minimum'});
      const makeView = getNode => ({
        getNode,
        getCell(record) {
          if (!getNode(record)) throw Error('ExtJS has no rendered row for this record');
          return cell;
        },
      });
      grid.getView = () => makeView(record => record === fields[0] ? cell : null);
      grid.normalGrid = {getView: () => makeView(record => record === fields[offset] ? cell : null)};

      const result = await fixture.run({field_offset: offset, max_fields: 2});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      const {matrix} = result.output;
      assert.equal(matrix.total, 101);
      assert.equal(matrix.next_offset, offset === 99 ? null : offset + 2);
      assert.deepEqual(matrix.fields.map(field => [field.name, field.indicators[2].value]),
        [[`field${offset}`, 0], [`field${offset + 1}`, 0]]);
      assert.deepEqual(matrix.fields.map(field => field.indicators[2].message), ['Rendered minimum', undefined]);
    });
  }
});

test('refuses incomplete, foreign and loading row stores before changing orientation', async () => {
  const fixture = transposedStatisticsFixture();
  const {ui, rowGrid, rows, visibleRows} = fixture;
  assert.equal((await fixture.run({action: 'orient', orientation: 'rows'})).status, 'SUCCEEDED');
  const count = fixture.gestures.length;
  const foreignMin = {data: {...visibleRows[0].data, StatisticsStore: ui.makeStore([])}};
  const cases = [
    {label: 'incomplete source', rows: rows.slice(0, -1), visibleRows: visibleRows.slice(0, -1)},
    {label: 'incomplete selection', rows, visibleRows: visibleRows.slice(0, -1)},
    {label: 'foreign source', rows: rows.map(row => row === visibleRows[0] ? foreignMin : row),
      visibleRows: [foreignMin, ...visibleRows.slice(1)]},
    {label: 'loading', rows, visibleRows, loading: true},
  ];
  for (const candidate of cases) {
    const store = ui.makeStore(candidate.rows, {
      filtered: true, totalCount: 0, visibleRows: candidate.visibleRows, loading: candidate.loading,
    });
    rowGrid.getStore = () => store;
    const result = await fixture.run({action: 'orient', orientation: 'columns'});
    assert.equal(result.status, 'NOT_APPLIED', candidate.label);
    assert.equal(result.error.code, 'STATISTICS_DATA_UNAVAILABLE', candidate.label);
    assert.equal(result.effect_possible, false, candidate.label);
    assert.equal(fixture.gestures.length, count, candidate.label);
  }
});

test('refuses incomplete matrix evidence and never returns a short final page', async () => {
  const ui = statisticsFixture({incomplete: true});
  const result = await ui.run({field_offset: 209});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'STATISTICS_DATA_UNAVAILABLE');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output, {});
});

test('rejects a wrong port, wrong active card and inactive output before dispatching mutations', async () => {
  const ui = statisticsFixture();
  const wrongPort = await ui.run({output_port: 'Output_Data-1', action: 'orient', orientation: 'rows'});
  assert.equal(wrongPort.status, 'NOT_APPLIED');
  assert.deepEqual(ui.gestures, []);
  assert.equal((await ui.run({})).status, 'SUCCEEDED');
  const count = ui.gestures.length;
  const wrongCard = await ui.run({view_guid: '33333333-3333-3333-3333-333333333333', action: 'orient', orientation: 'rows'});
  const wrongOpenPort = await ui.run({output_port: 'Output_Data-1', action: 'orient', orientation: 'rows'});
  assert.equal(wrongOpenPort.error.code, 'STATISTICS_TARGET_CHANGED');
  assert.equal(wrongCard.error.code, 'STATISTICS_TARGET_CHANGED');
  assert.equal(ui.gestures.length, count);
  const inactive = statisticsFixture({active: false});
  assert.equal((await inactive.run({})).error.code, 'VISUALIZER_INACTIVE');
  assert.deepEqual(inactive.gestures, []);
});

test('refuses unsupported output types and conflicting card or orientation arguments', async () => {
  const fixture = statisticsFixture();
  const cases = [
    [{output_port: 'Output_Var-0'}, 'VISUALIZER_VARIABLE_PORT'],
    [{output_port: 'Output_DataTree-0'}, 'VISUALIZER_TREE_PORT'],
    [{create_if_missing: true}, 'STATISTICS_INVALID_REQUEST'],
    [{action: 'orient'}, 'STATISTICS_INVALID_REQUEST'],
    [{orientation: 'rows'}, 'STATISTICS_INVALID_REQUEST'],
  ];
  for (const [request, code] of cases) {
    const result = await fixture.run(request);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, code);
    assert.equal(result.effect_possible, false);
    assert.deepEqual(result.output, {});
  }
  assert.deepEqual(fixture.gestures, []);
});

test('rejects actions and fields outside read and orient at schema validation', async () => {
  const fixture = statisticsFixture();
  for (const action of ['configure', 'calculate', 'histogram', 'manage', 'report']) {
    await assert.rejects(() => fixture.run({action}), /parameters\.action/);
  }
  for (const field of ['configure', 'selector', 'calculate', 'group', 'histogram', 'max_bins']) {
    await assert.rejects(() => fixture.run({[field]: true}), new RegExp(field));
  }
  assert.deepEqual(fixture.gestures, []);
});

test('trims whole fields and leaves a cursor for the first omitted field', async () => {
  const fixture = statisticsFixture({width: 5});
  for (const field of fixture.fields) field.data.DisplayName = 'Wide field '.repeat(400);
  const result = await fixture.run({max_fields: 5});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  const {matrix} = result.output;
  assert.ok(matrix.fields.length > 0 && matrix.fields.length < 5);
  assert.equal(matrix.next_offset, matrix.fields.length);
  const next = await fixture.run({field_offset: matrix.next_offset, max_fields: 1});
  assert.equal(next.status, 'SUCCEEDED');
  assert.equal(next.output.matrix.fields[0].name, 'field' + matrix.next_offset);

  const singleField = structuredClone(next.output);
  assert.equal(trimStatistics(singleField), false);
  assert.deepEqual(singleField, next.output);
});

test('checks successful receipt identity, orientation and cursor', async () => {
  const fixture = transposedStatisticsFixture();
  const receipt = await fixture.run({action: 'orient', orientation: 'rows', max_fields: 1});
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  const op = findStudioOp(tool);
  const {document_id, workflow_id, node_id, output_port, view_guid} = receipt.output;
  const prepared = {parameters: {document_id, workflow_id, node_id, output_port, view_guid,
    action: 'orient', orientation: 'rows', field_offset: 0, max_fields: 1, return_to_scenario: false}};
  assert.doesNotThrow(() => op.validateReceipt(prepared, receipt));
  for (const alter of [
    result => { result.output.view_guid = portGuid; },
    result => { result.output.matrix.orientation = 'columns'; },
    result => { result.output.matrix.next_offset = null; },
    result => { result.output.matrix.fields = []; },
    result => { result.output.package_saved = true; },
    result => { result.cleanup_complete = false; },
  ]) {
    const invalid = structuredClone(receipt);
    alter(invalid);
    assert.throws(() => op.validateReceipt(prepared, invalid), /STATISTICS_RESULT_UNCONFIRMED/);
  }
});

test('returns to the prepared scenario and reopens the same Statistics card by GUID', async () => {
  const fixture = statisticsFixture({width: 2});
  const first = await fixture.run({return_to_scenario: true});
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first.error));
  assert.equal(first.output.returned_to_scenario, true);
  assert.match(fixture.gestures.at(-1), /;scenario-crumb$/);
  const reopened = await fixture.run({view_guid: first.output.view_guid});
  assert.equal(reopened.status, 'SUCCEEDED', JSON.stringify(reopened.error));
  assert.equal(reopened.output.view_guid, first.output.view_guid);
  assert.equal(reopened.output.created, false);
});

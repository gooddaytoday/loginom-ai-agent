import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {reportSurface} from '../lib/studio-ops/visualizer-chart-reports.mjs';
import {statisticsManageSteps} from '../lib/studio-ops/visualizer-statistics-manage-browser.mjs';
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
  const clock = class extends Date {
    static time = Date.now();
    static now() { return this.time += 1000; }
  };
  const gestures = [];
  const page = {...ui.page,
    async evaluate(code) { return structuredClone(await runInNewContext(code, ui.globals)); },
    mouse: {async click(x, y, options) {
    const el = document.elementFromPoint(x, y);
    gestures.push(el.getAttribute('data-tid'));
    await el.click?.(options);
  }, async move() {}}};
  const runtime = createActionRuntime({
    studioWorkspace: ui.workspaceContext.studioWorkspace, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, {Date: clock})(page),
  });
  let seq = 0;
  const run = (name, params) => {
    clock.time = Date.now();
    const request = {
      operation_id: 'stat-' + ++seq, action: 'read', document_id: 'doc-1', workflow_id: 'wf-1',
      node_id: 'node-1', output_port: 'Output_Data-0', view_guid: viewGuid, ...params,
    };
    if (request.view_guid === undefined) delete request.view_guid;
    return runtime.runStudioOp(findStudioOp(name), request);
  };
  return {ui, add, dom, grid, store, fields, base, node, port, views, viewRoot, gestures, graph, scenario, page,
    run: params => run(tool, params), manage: params => run(tool + '_manage', params)};

}

test('waits for the Statistics source to redraw after execution', async t => {
  for (const phase of ['node', 'drawing', 'output']) {
    await t.test(phase, async () => {
      const fixture = statisticsFixture();
      const diagram = fixture.scenario.FDiagram;
      const view = diagram.FmxGraph.view;
      const getState = view.getState;
      const getId = diagram.TestIdentifier.GetId;
      let redrawn = false;
      diagram.FNodes.FCollection = phase === 'node' ? [] : [fixture.node];
      view.getState = cell => redrawn || phase !== 'drawing' ? getState(cell) : null;
      const output = getState(fixture.port.FCell).shape.node;
      if (phase === 'output') {
        output.style.display = 'none';
        diagram.TestIdentifier.GetId = cell => redrawn ? getId(cell) : null;
      }
      fixture.page.waitForTimeout = async () => {
        redrawn = true;
        diagram.FNodes.FCollection = [fixture.node];
        output.style.display = '';
      };

      const result = await fixture.run({max_fields: 1});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.port_guid, portGuid);
    });
  }
});

test('an absent Statistics source remains a clean target refusal', async () => {
  const fixture = statisticsFixture();
  fixture.scenario.FDiagram.FNodes.FCollection = [];
  const result = await fixture.run({max_fields: 1});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'VISUALIZER_PREFLIGHT');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(fixture.gestures, []);
});

test('Statistics cards_list waits for the scenario canvas to return', async () => {
  const fixture = statisticsFixture();
  Object.assign(fixture.views.FViewDescList[viewGuid].ViewerCard, {FId: viewGuid, FDisplayName: 'Statistics'});
  fixture.views.FLinksList = [];
  const graph = fixture.dom(fixture.graph);
  graph.style.display = 'none';
  fixture.page.waitForTimeout = async () => { graph.style.display = ''; };

  const result = await fixture.manage({action: 'cards_list', view_guid: undefined, return_to_scenario: false});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.total, 1);
});

test('Statistics cards_list refuses cleanly if the scenario canvas stays unavailable', async () => {
  const fixture = statisticsFixture();
  fixture.dom(fixture.graph).style.display = 'none';
  const result = await fixture.manage({action: 'cards_list', view_guid: undefined, return_to_scenario: false});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'VISUALIZER_SCENARIO_REQUIRED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(fixture.gestures, []);
});

test('reads the requested window of a wide matrix when ExtJS total is zero', async () => {
  const fixture = statisticsFixture();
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

test('STAT-90 reads buffered Statistics pages beyond the rendered rows', async t => {
  for (const offset of [50, 97]) {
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
      assert.equal(matrix.next_offset, offset + 2);
      assert.deepEqual(matrix.fields.map(field => [field.name, field.indicators[2].value]),
        [[`field${offset}`, 0], [`field${offset + 1}`, 0]]);
      assert.deepEqual(matrix.fields.map(field => field.indicators[2].message), ['Rendered minimum', undefined]);
    });
  }
});

const numericIndicators = [2, 3, 4, 5, 14, 16];

function transposedStatisticsFixture(names = ['Value', 'Score']) {
  const fixture = statisticsFixture();
  const {ui, add, dom, grid, base, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  const fields = names.map((Name, i) => ({data: {
    Name, fpDisplayName: Name + Name, Min: 2 - i,
    Statuses: [3, 3, 0], Strings: [null, null, String(2 - i)],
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
  const initial = await fixture.run({});
  assert.equal(initial.status, 'SUCCEEDED');
  assert.equal(initial.output.matrix.orientation, 'columns');

  const turned = await fixture.run({action: 'orient', orientation: 'rows'});
  assert.equal(turned.status, 'SUCCEEDED', JSON.stringify(turned.error));
  assert.equal(turned.output.view_guid, initial.output.view_guid);
  assert.equal(turned.output.matrix.orientation, 'rows');
  assert.equal(turned.output.matrix.selected_field, null);
  assert.deepEqual(turned.output.matrix.shown_fields, ['Value', 'Score']);
  assert.deepEqual(turned.output.matrix.visible_indicators, numericIndicators);

  fixture.position.column = fixture.columns[2];
  const selected = await fixture.run({});
  assert.equal(selected.status, 'SUCCEEDED');
  assert.equal(selected.output.matrix.selected_field, 'Score');
  assert.equal(selected.output.matrix.fields.find(field => field.name === 'Score').indicators[2].value, 1);

  const restored = await fixture.run({action: 'orient', orientation: 'columns'});
  assert.equal(restored.status, 'SUCCEEDED', JSON.stringify(restored.error));
  assert.equal(restored.output.view_guid, initial.output.view_guid);
  assert.deepEqual(restored.output.matrix, initial.output.matrix);
  assert.equal(restored.output.package_saved, false);
  assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnStatisticsInRows')).length, 2);
  assert.equal(fixture.gestures.some(tid => /btnSave|Wizard/.test(tid)), false);
});

test('reads the cached Score histogram after selecting its minimum in rows mode', async () => {
  const fixture = transposedStatisticsFixture();
  const {ui, add, dom, base, rowGrid, viewRoot, visibleRows, columns, position} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  const scoreColumn = columns[2];
  const scoreCell = add(dom(rowGrid), tid + 'grdStatisticsInRows;Score_0', {},
    () => { position.column = scoreColumn; });
  rowGrid.getView = () => ({
    getNode: record => record === visibleRows[0] ? dom(scoreCell) : null,
    getCell: (record, column) => record === visibleRows[0] && column === scoreColumn ? dom(scoreCell) : null,
  });

  const panel = add(root, tid + 'pnlSideHistogram');
  dom(panel).style.display = 'none';
  const marks = ['до 0', '1', '2', '3', '4', '5', '6', '7', 'от 8'];
  const frequencies = [0, 2, 0, 1, 0, 1, 0, 1, 0];
  const bins = marks.map((Mark, Index) => ({data: {
    Index, Mark, IsNull: Index === 0 || Index === 8,
    Weight: frequencies[Index] / 2, CountOf: frequencies[Index], Percentage: frequencies[Index] * 20,
  }}));
  const buffered = {
    isBufferedStore: true, isLoading: () => false, isLoaded: () => false,
    getCount: () => bins.length, getTotalCount: () => bins.length,
    rangeCached: (start, end) => start >= 0 && end < bins.length,
    getAt: index => bins[index],
  };
  let store = ui.makeStore([], {loaded: false});
  const button = add(root, tid + 'btnShowHistogram', {pressed: false}, () => {
    button.pressed = true;
    dom(panel).style.display = '';
    dom(histogramGrid).style.display = '';
    store = buffered;
  });
  const histogramGrid = add(dom(panel), tid + 'pnlSideHistogram;grdHistogram', {getStore: () => store});
  Object.assign(base.Items, {pnlSideHistogram: panel, grdHistogram: histogramGrid, btnShowHistogram: button});
  dom(histogramGrid).style.display = 'none';

  assert.equal((await fixture.run({action: 'orient', orientation: 'rows'})).status, 'SUCCEEDED');
  position.column = columns[1];
  const result = await fixture.run({action: 'histogram', field: 'Score', max_fields: 2, max_bins: 10});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.view_guid, viewGuid);
  assert.equal(result.output.port_guid, portGuid);
  assert.equal(result.output.matrix.selected_field, 'Score');
  assert.equal(result.output.histogram.status, 'ready');
  assert.equal(result.output.histogram.field, 'Score');
  assert.equal(result.output.histogram.total, 9);
  assert.equal(result.output.histogram.next_offset, null);
  assert.deepEqual(result.output.histogram.rows, bins.map(bin => bin.data));
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(fixture.gestures.slice(-2).map(tid => tid.split(';').at(-1)), ['Score_0', 'btnShowHistogram']);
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

const selectorCases = [['fields', 'field0'], ['indicators', 2]];

function selectorFixture({selector = 'fields', onCancel = () => true} = {}) {
  const fixture = statisticsFixture();
  const {ui, add, dom, viewRoot} = fixture;
  fixture.fields.splice(2);
  const smallStore = ui.makeStore(fixture.fields);
  fixture.base.FStatisticsStore = smallStore;
  fixture.grid.getStore = () => smallStore;
  const keys = selector === 'fields' ? ['field0', 'field1'] : Array.from({length: 17}, (_, i) => i);
  const records = keys.map(key => ({data: {
    Name: key, EnumOrd: key, Visible: selector === 'fields' || key === 2 || key === 3,
  }}));
  let dialog;
  const open = () => {
    const draft = records.map(record => ({data: {...record.data}}));
    dialog = ui.addElement(ui.document.body, 'div', {tid: 'ModalWindow_RecordsSelector', className: 'x-window'});
    const selectorGrid = add(dialog, 'ModalWindow_RecordsSelector;RecordsSelector;grdRecords', {
      getStore: () => ui.makeStore(draft),
    });
    for (const record of draft) {
      const row = add(dom(selectorGrid), 'ModalWindow_RecordsSelector;colSelectFlag_' + record.data.Name, {}, () => {
        record.data.Visible = !record.data.Visible;
      });
      if (record.data.Visible) dom(row).classList.add('x-grid-checkcolumn-checked');
      const click = dom(row).click;
      dom(row).click = () => {
        click();
        if (record.data.Visible) dom(row).classList.add('x-grid-checkcolumn-checked');
        else dom(row).classList.remove('x-grid-checkcolumn-checked');
      };
    }
    add(dialog, 'ModalWindow_RecordsSelector;btnCancel', {}, () => {
      if (onCancel(draft, records)) dialog.remove();
    });
  };
  const opener = selector === 'fields' ? 'btnShowTuneColumns' : 'btnShowTuneStatistics';
  add(dom(viewRoot), 'MF;TF-1;ViewsForm;StatView;' + opener, {}, open);
  return {...fixture, records};
}

test('cancelling a Statistics selector keeps the original visibility', async t => {
  for (const [selector, key] of selectorCases) {
    await t.test(selector, async () => {
      const fixture = selectorFixture({selector});
      const before = await fixture.run({});
      assert.equal(before.status, 'SUCCEEDED');
      const records = fixture.records.map(({data}) => ({key: data.Name, label: null, visible: data.Visible}));
      const result = await fixture.run({
        action: 'configure', selector, deselect: [key], decision: 'cancel', max_fields: 17,
      });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.selection, {selector, outcome: 'cancelled', total: records.length,
        offset: 0, next_offset: null, records});
      assert.deepEqual(result.output.matrix.shown_fields, before.output.matrix.shown_fields);
      assert.deepEqual(result.output.matrix.visible_indicators, before.output.matrix.visible_indicators);
      assert.ok(fixture.gestures.includes('ModalWindow_RecordsSelector;colSelectFlag_' + key));
      assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnCancel')).length, 2);
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
    });
  }
});

test('reports uncertainty if Cancel leaves the edited Statistics selector open', async t => {
  for (const [selector, key] of selectorCases) {
    await t.test(selector, async () => {
      let visibleAtCancel;
      const fixture = selectorFixture({selector, onCancel: draft => {
        visibleAtCancel = draft.find(record => record.data.Name === key).data.Visible;
        return false;
      }});
      assert.equal((await fixture.run({})).status, 'SUCCEEDED');
      const result = await fixture.run({
        action: 'configure', selector, deselect: [key], decision: 'cancel', return_to_scenario: false,
      });
      assert.equal(visibleAtCancel, false);
      assert.match(result.error?.message, /stage=snapshot/);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error?.code, 'STATISTICS_RESULT_UNCONFIRMED');
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
    });
  }
});

test('reports uncertainty when Cancel leaves an unedited Statistics selector open', async t => {
  for (const [label, request] of [
    ['inspect', {decision: 'inspect'}],
    ['missing key', {decision: 'apply', deselect: ['missing']}],
    ['offset out of range', {decision: 'inspect', selector_offset: 3}],
  ]) {
    await t.test(label, async () => {
      const fixture = selectorFixture({onCancel: () => false});
      const result = await fixture.run({action: 'configure', selector: 'fields', ...request});
      assert.ok(fixture.gestures.includes('ModalWindow_RecordsSelector;btnCancel'));
      assert.match(result.error?.message, /stage=snapshot/);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
    });
  }
});

test('reports uncertainty if reopening the Statistics selector disagrees with the original choice', async t => {
  for (const [selector, key] of selectorCases) {
    await t.test(selector, async () => {
      const observedFlags = [];
      const fixture = selectorFixture({selector, onCancel: (draft, records) => {
        const index = draft.findIndex(record => record.data.Name === key);
        observedFlags.push(draft[index].data.Visible);
        if (observedFlags.length === 1) records[index].data.Visible = draft[index].data.Visible;
        return true;
      }});
      assert.equal((await fixture.run({})).status, 'SUCCEEDED');
      const result = await fixture.run({
        action: 'configure', selector, deselect: [key], decision: 'cancel', return_to_scenario: false,
      });
      assert.deepEqual(observedFlags, [false, false]);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error?.code, 'STATISTICS_RESULT_UNCONFIRMED');
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
    });
  }
});

test('refuses an out-of-range Statistics selector page before editing without a possible effect', async t => {
  for (const [selector, key] of selectorCases) {
    await t.test(selector, async () => {
      const fixture = selectorFixture({selector});
      assert.equal((await fixture.run({})).status, 'SUCCEEDED');
      const result = await fixture.run({
        action: 'configure', selector, deselect: [key], selector_offset: 18, decision: 'cancel',
      });
      assert.ok(fixture.gestures.includes('ModalWindow_RecordsSelector;btnCancel'));
      assert.ok(!fixture.gestures.some(tid => tid.includes(';colSelectFlag_')));
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error?.code, 'STATISTICS_OFFSET_OUT_OF_RANGE');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
    });
  }
});

function filteredFieldsSelector(fixture, {
  initial = '', flags = {Value: true, Score: true, Flag: true, Label: true},
  onClose = () => {}, onBulk, onApply, indicators = false, ambiguous = false, keepOpen = false,
} = {}) {
  const {ui, add, dom, viewRoot, page} = fixture;
  let search = initial;
  let applied = initial;
  let samples = 0;
  const labelKey = indicators ? 'EnumItemDesctiption' : 'DisplayName';
  const filter = {
    getProperty: () => labelKey,
    getDisabled: () => applied === '',
    getValue: () => applied,
  };
  const open = () => {
    samples = 0;
    page.keyboard = {async press() {}, async insertText(text) { search = text; }};
    const records = Object.entries(flags).map(([Name, Visible], EnumOrd) => ({
      data: {Name, EnumOrd, [labelKey]: Name, Visible},
    }));
    const filteredRows = () => records.filter(record => record.data[labelKey].includes(applied));
    let current = filteredRows();
    let pending = [];
    const dialog = ui.addElement(ui.document.body, 'div', {tid: 'ModalWindow_RecordsSelector', className: 'x-window'});
    const input = add(dialog, 'ModalWindow_RecordsSelector;txtFilterField', {getValue: () => search});
    input.inputEl = {dom: dom(input)};
    add(dialog, 'ModalWindow_RecordsSelector;RecordsSelector;grdRecords', {
      getStore: () => ({
        isFiltered: () => true,
        isLoading: () => false,
        getCount: () => current.length,
        getFilters: () => ({getRange: () => ambiguous ? [filter, {...filter}] : [filter]}),
        getData: () => {
          if (applied !== search && ++samples === 2) {
            applied = search;
            current = filteredRows();
          }
          pending.shift()?.();
          return {items: current, getSource: () => ({items: records})};
        },
      }),
    });
    if (onApply) {
      for (const {data} of records) {
        const key = indicators ? data.EnumOrd : data.Name;
        const cell = add(dialog, 'ModalWindow_RecordsSelector;colSelectFlag_' + key, {}, () => {
          data.Visible = !data.Visible;
          dom(cell).className = data.Visible ? 'x-grid-checkcolumn-checked' : '';
        });
        if (data.Visible) dom(cell).classList.add('x-grid-checkcolumn-checked');
      }
      add(dialog, 'ModalWindow_RecordsSelector;btnApply', {}, () => {
        for (const {data} of records) flags[data.Name] = data.Visible;
        onApply(records);
        search = applied = '';
        dialog.remove();
      });
    }
    if (onBulk) {
      const header = add(dialog, 'ModalWindow_RecordsSelector;colSelectFlag');
      const inner = add(dom(header), 'ModalWindow_RecordsSelector;colSelectFlag;header', {}, () => {
        onBulk(pending.length);
        const checked = current.every(record => record.data.Visible);
        const updates = current.filter(record => record.data.Visible === checked)
          .map(record => () => { record.data.Visible = !checked; });
        pending = [() => {}, ...updates];
      });
      dom(inner).classList.add('x-column-header-inner');
    }
    add(dialog, 'ModalWindow_RecordsSelector;btnCancel', {}, () => {
      onClose(applied, records);
      if (keepOpen) return;
      search = applied = '';
      dialog.remove();
    });
  };
  const opener = indicators ? 'btnShowTuneStatistics' : 'btnShowTuneColumns';
  add(dom(viewRoot), 'MF;TF-1;ViewsForm;StatView;' + opener, {}, open);
}

const matrixFieldNames = ['Value', 'Score', 'Flag', 'Label'];

function nativeSelectionFixture(afterFieldsApply = () => {}) {
  const fixture = transposedStatisticsFixture(matrixFieldNames);
  const {ui, base, grid, columns, rows, rowGrid} = fixture;
  const sourceRows = base.FStatisticsStore.getData().items;
  const fieldRows = sourceRows.map((Statistics, fpIndex) => {
    const {Name, fpDisplayName} = Statistics.data;
    return {data: {Name, fpName: Name, fpDisplayName, fpIndex, fpDataType: 4, fpDataKind: 1, Statistics, Hidden: false}};
  });
  const makeColumnStore = () => ui.makeStore(fieldRows, {
    filtered: true, totalCount: 0, visibleRows: fieldRows.filter(({data}) => !data.Hidden),
  });
  let columnStore = makeColumnStore();
  grid.getStore = () => columnStore;
  filteredFieldsSelector(fixture, {
    onBulk: () => {},
    onApply(records) {
      for (const [index, {data}] of records.entries()) {
        fieldRows[index].data.Hidden = !data.Visible;
        columns[index + 1].hidden = !data.Visible;
      }
      columnStore = makeColumnStore();
      afterFieldsApply(columnStore, fixture);
    },
  });
  const indicatorColumns = new Map([
    [0, 'Histogram'], [1, 'BoxPlot'], [2, 'Min'], [3, 'Max'], [4, 'Mean'], [5, 'StdDev'],
    [14, 'NullCount'], [16, 'UniqueCount'],
  ].map(([ordinal, key]) => [ordinal, {dataIndex: 'svit' + key}]));
  grid.getColumnManager = () => ({getColumns: () => [...indicatorColumns.values()]});
  const flags = Object.fromEntries(rows.map(({data}) => ['Indicator ' + data.IndicatorType, !data.Hidden]));
  filteredFieldsSelector(fixture, {
    indicators: true,
    flags,
    onApply(records) {
      for (const {data} of records) rows[data.EnumOrd].data.Hidden = !data.Visible;
      for (const [ordinal, column] of indicatorColumns) column.hidden = rows[ordinal].data.Hidden;
      const visibleRows = rows.filter(({data}) => data.IndicatorType >= 2 && !data.Hidden);
      const rowStore = ui.makeStore(rows, {filtered: true, totalCount: 0, visibleRows});
      rowGrid.getStore = () => rowStore;
    },
  });
  return fixture;
}

function assertShownFields(result, names) {
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.matrix.shown_fields, names);
  assert.deepEqual(result.output.matrix.fields.map(({name, shown}) => [name, shown]),
    matrixFieldNames.map(name => [name, names.includes(name)]));
}

test('confirms hiding Score after applying the filtered Statistics fields selector in columns', async () => {
  const fixture = nativeSelectionFixture();
  const request = {action: 'configure', selector: 'fields', decision: 'apply', max_fields: 17};
  assertShownFields(await fixture.run({...request, search: 'Sco', deselect: ['Score']}), ['Value', 'Flag', 'Label']);
  assertShownFields(await fixture.run({...request, search: 'Sco', select: ['Score']}), matrixFieldNames);
  assertShownFields(await fixture.run({...request, select_all: false}), []);
});

test('confirms hiding and restoring Score through field column visibility in rows', async () => {
  const fixture = nativeSelectionFixture();
  const turned = await fixture.run({action: 'orient', orientation: 'rows'});
  assert.equal(turned.status, 'SUCCEEDED', JSON.stringify(turned.error));
  const request = {action: 'configure', selector: 'fields', decision: 'apply', max_fields: 17};
  assertShownFields(await fixture.run({...request, deselect: ['Score']}), ['Value', 'Flag', 'Label']);
  assertShownFields(await fixture.run({...request, select: ['Score']}), matrixFieldNames);
});

test('confirms hiding and restoring Max through Statistics indicator selection in columns and rows', async t => {
  for (const [orientation, visible] of [['columns', [0, 1, ...numericIndicators]], ['rows', numericIndicators]]) {
    await t.test(orientation, async () => {
      const fixture = nativeSelectionFixture();
      if (orientation === 'rows') {
        const turned = await fixture.run({action: 'orient', orientation});
        assert.equal(turned.status, 'SUCCEEDED', JSON.stringify(turned.error));
      }
      const request = {action: 'configure', selector: 'indicators', decision: 'apply', max_fields: 17};
      const hidden = await fixture.run({...request, deselect: [3]});
      assert.equal(hidden.status, 'SUCCEEDED', JSON.stringify(hidden.error));
      assert.deepEqual(hidden.output.matrix.visible_indicators, visible.filter(ordinal => ordinal !== 3));
      const restored = await fixture.run({...request, select: [3]});
      assert.equal(restored.status, 'SUCCEEDED', JSON.stringify(restored.error));
      assert.deepEqual(restored.output.matrix.visible_indicators, visible);
    });
  }
});

test('does not confirm a field Apply with invalid Statistics column-store evidence', async t => {
  const cases = {
    'incomplete source': store => store.getData().getSource().items.pop(),
    'foreign Statistics record': store => {
      const {data} = store.getData().getSource().items[1];
      data.Statistics = {data: {...data.Statistics.data}};
    },
    'duplicate field key': store => {
      const {items} = store.getData().getSource();
      items[1] = items[0];
    },
    'items contradict Hidden': store => {
      const collection = store.getData();
      collection.items[0] = collection.getSource().items[1];
    },
    'loading grid store': store => { store.isLoading = () => true; },
    'unloaded grid store': store => { store.isLoaded = () => false; },
    'remote grid filter': store => { store.getRemoteFilter = () => true; },
    'filtered base store': (_store, {base}) => { base.FStatisticsStore.isFiltered = () => true; },
  };
  for (const [label, invalidate] of Object.entries(cases)) {
    await t.test(label, async () => {
      const fixture = nativeSelectionFixture(invalidate);
      const result = await fixture.run({
        action: 'configure', selector: 'fields', decision: 'apply', search: 'Sco', deselect: ['Score'], max_fields: 17,
      });
      assert.ok(fixture.gestures.some(tid => tid.endsWith(';btnApply')));
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error?.code, 'STATISTICS_RESULT_UNCONFIRMED');
      assert.match(result.error?.message, /stage=snapshot/);
    });
  }
});

test('STAT-23 waits for the exact applied DisplayName filter, including an unchanged result set', async () => {
  for (const [initial, search, keys] of [
    ['', 'Sco', ['Score']],
    ['Sc', 'Sco', ['Score']],
    ['', 'missing', []],
    ['', undefined, ['Value', 'Score', 'Flag', 'Label']],
  ]) {
    const fixture = statisticsFixture();
    let appliedOnClose;
    filteredFieldsSelector(fixture, {initial, onClose: applied => { appliedOnClose = applied; }});
    const result = await fixture.run({
      action: 'configure', selector: 'fields', decision: 'inspect', ...(search === undefined ? {} : {search}),
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.selection.total, keys.length, 'selection count for ' + JSON.stringify({initial, search}));
    assert.deepEqual(result.output.selection.records.map(record => record.key), keys);
    assert.equal(appliedOnClose, search ?? '', 'the dialog must close after the requested filter is applied');
  }
});

test('reports uncertainty if Cancel leaves the selector open after filtering out a requested key', async () => {
  const request = {
    action: 'configure', selector: 'fields', decision: 'apply', search: 'Sco', deselect: ['Value'],
    return_to_scenario: false,
  };
  const closed = statisticsFixture();
  filteredFieldsSelector(closed);
  const refused = await closed.run(request);
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'STATISTICS_SELECTOR_KEY_FILTERED');

  const stuck = statisticsFixture();
  filteredFieldsSelector(stuck, {keepOpen: true});
  const result = await stuck.run(request);
  assert.equal(stuck.gestures.at(-1), 'ModalWindow_RecordsSelector;btnCancel');
  assert.match(result.error?.message, /stage=snapshot/);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
});

test('Statistics resolves indicator labels and refuses ambiguous search evidence', async () => {
  const request = {action: 'configure', selector: 'indicators', decision: 'inspect', search: 'Median'};
  const flags = Object.fromEntries(Array.from({length: 17}, (_, i) => [i === 8 ? 'Median' : 'Indicator ' + i, true]));
  const fixture = statisticsFixture();
  filteredFieldsSelector(fixture, {flags, indicators: true});
  const result = await fixture.run(request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.selection.records, [{key: 8, label: 'Median', visible: true}]);
  const ambiguous = statisticsFixture();
  filteredFieldsSelector(ambiguous, {flags, indicators: true, ambiguous: true});
  const refusal = await ambiguous.run(request);
  assert.equal(refusal.status, 'AMBIGUOUS');
  assert.equal(ambiguous.gestures.some(tid => tid.endsWith(';btnApply')), false);
});

test('select_all waits for the entire filtered selection before clicking the header again', async () => {
  for (const [initial, target, clicks] of [[false, true, [0]], [true, false, [0, 0]]]) {
    const fixture = statisticsFixture();
    const flags = {Value: false, Score: true, Flag: initial, Label: false, Data: false};
    const store = fixture.ui.makeStore(Object.entries(flags).map(([Name, visible]) => ({
      data: {...fixture.fields[0].data, Name, Hidden: !visible},
    })));
    fixture.base.FStatisticsStore = store;
    fixture.grid.getStore = () => store;
    const remainingAtClick = [];
    let draft;
    filteredFieldsSelector(fixture, {
      flags,
      onBulk: remaining => remainingAtClick.push(remaining),
      onClose: (search, records) => {
        if (search) draft = Object.fromEntries(records.map(({data}) => [data.Name, data.Visible]));
      },
    });
    const result = await fixture.run({
      action: 'configure', selector: 'fields', decision: 'cancel', search: 'a', select_all: target,
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(remainingAtClick, clicks, 'wait for every row before reversing the native header');
    assert.deepEqual(draft, {Value: target, Score: true, Flag: target, Label: target, Data: target});
  }
});

test('calculates only the chosen group, then permits the other group independently', async () => {
  const ui = statisticsFixture();
  const {add, dom, fields, viewRoot} = ui;
  let order, unique;
  const button = (name, complete) => add(dom(viewRoot), 'MF;TF-1;ViewsForm;StatView;' + name, {}, complete);
  order = button('btnCalculateOrderStatistics', () => {
    order.disabled = true;
    for (const {data} of fields) {
      data.HasOrderStatistics = true;
      data.HasMedianAbsDev = true;
      data.Median = 5;
    }
  });
  unique = button('btnExtractUniqueValues', () => {
    unique.disabled = true;
    for (const {data} of fields) {
      data.HasHistogram = true;
      data.UniqueCount = 7;
      data.Statuses[16] = 0;
    }
  });
  const first = await ui.run({action: 'calculate', group: 'order'});
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first.error));
  assert.equal(first.output.calculation.outcome, 'completed');
  assert.equal(first.output.calculation.unique_available, true);
  assert.equal(first.output.matrix.fields[0].indicators[8].value, 5);
  const second = await ui.run({action: 'calculate', group: 'unique'});
  assert.equal(second.status, 'SUCCEEDED', JSON.stringify(second.error));
  assert.equal(second.output.matrix.fields[0].indicators[16].value, 7);
  assert.equal(ui.gestures.filter(tid => tid.endsWith(';btnCalculateOrderStatistics')).length, 1);
  assert.equal(ui.gestures.filter(tid => tid.endsWith(';btnExtractUniqueValues')).length, 1);
});

test('calculation waits for MAD and the other applicable fields after the first median', async () => {
  const fixture = statisticsFixture();
  const {add, dom, fields, viewRoot, page} = fixture;
  const tid = 'MF;TF-1;ViewsForm;StatView;';
  fields.splice(3);
  const store = fixture.ui.makeStore(fields);
  fixture.base.FStatisticsStore = store;
  fixture.grid.getStore = () => store;
  // The third field has no applicable order statistics.
  fields[2].data.Statuses[8] = fields[2].data.Statuses[11] = 3;
  let polls = 0;
  let started = false;
  const evaluate = page.evaluate;
  page.evaluate = async code => {
    if (started && ++polls === 2) {
      for (const {data} of fields.slice(0, 2)) {
        data.HasOrderStatistics = data.HasMedianAbsDev = true;
        data.Median = 5;
        data.MedianAbsDev = 2;
      }
    }
    return evaluate(code);
  };
  const button = add(dom(viewRoot), tid + 'btnCalculateOrderStatistics', {}, () => {
    started = true;
    button.disabled = true;
    fields[0].data.HasOrderStatistics = true;
    fields[0].data.Median = 5;
  });
  const result = await fixture.run({action: 'calculate', group: 'order'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.calculation.outcome, 'completed');
  assert.deepEqual(result.output.matrix.fields.map(field => field.indicators[11].value), [2, 2, null]);
});

test('does not report already_unavailable while a calculation is still running', async () => {
  const fixture = statisticsFixture();
  const {add, dom, fields, viewRoot, page} = fixture;
  const tid = 'MF;TF-1;ViewsForm;StatView;';
  for (const {data} of fields) {
    data.HasOrderStatistics = data.HasMedianAbsDev = true;
    data.Median = 5;
    data.MedianAbsDev = 2;
  }
  add(dom(viewRoot), tid + 'btnCalculateOrderStatistics', {disabled: true});
  const cancel = add(dom(viewRoot), tid + 'btnCancelProcess');
  let busyReads = 0;
  const evaluate = page.evaluate;
  page.evaluate = async code => {
    if (code.includes('"step":"calculation_state"') && ++busyReads === 2) {
      dom(cancel).style.display = 'none';
    }
    return evaluate(code);
  };
  const result = await fixture.run({action: 'calculate', group: 'order'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.calculation.outcome, 'already_unavailable');
  assert.equal(dom(cancel).style.display, 'none');
  assert.equal(fixture.gestures.some(tid => tid.endsWith(';btnCalculateOrderStatistics')), false);
});

test('gets a late histogram page and preserves literal, empty, whitespace and NULL marks', async () => {
  const ui = statisticsFixture();
  const {add, dom, grid, viewRoot} = ui;
  const root = dom(viewRoot);
  const tid = 'MF;TF-1;ViewsForm;StatView;';
  grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
  const toggle = add(root, tid + 'btnShowHistogram', {pressed: true});
  const panel = add(root, tid + 'pnlSideHistogram');
  const marks = ['', ' ', '<null>', '<Null>'];
  let requested;
  let prefetched = false;
  const histogramRows = marks.map((Mark, i) => ({data: {
    Index: 25 + i, Mark, IsNull: i === 3, Weight: 0, CountOf: i, Percentage: i * 10,
  }}));
  const histogramStore = {
    isBufferedStore: true, getTotalCount: () => 29, isLoading: () => false,
    rangeCached: () => prefetched, isLoaded: () => false,
    getAt(index) {
      if (!prefetched) throw Error('PageMap asked for range which it does not have');
      return histogramRows[index - 25];
    },
    getRange(start, end) {
      requested = [start, end];
      prefetched = true;
    },
  };
  add(dom(panel), tid + 'pnlSideHistogram;grdHistogram', {
    getStore: () => histogramStore, getColumnManager: () => ({getColumns: () => []}),
  });
  assert.equal(toggle.pressed, true);
  const result = await ui.run({action: 'histogram', field: 'field0', histogram_offset: 25});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(requested, [25, 28]);
  assert.deepEqual(result.output.histogram.rows.map(row => row.Mark), marks);
  assert.deepEqual(result.output.histogram.rows.map(row => row.IsNull), [false, false, false, true]);
  assert.equal(result.output.histogram.rows[0].CountOf, 0);
});

test('STAT-105 waits for a new histogram page on Index ASC and Clear with an unchanged first bin', async () => {
  const fixture = statisticsFixture();
  const {add, dom, grid, page, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
  add(root, tid + 'btnShowHistogram', {pressed: true});
  const panel = dom(add(root, tid + 'pnlSideHistogram'));
  const data = {Index: 0, Mark: 'first', IsNull: false, Weight: 1, CountOf: 3, Percentage: 100};
  let record = {data};
  let cached = true;
  let sorter;
  const store = {
    isBufferedStore: true,
    isLoading: () => false,
    getTotalCount: () => 1,
    rangeCached: () => cached,
    getAt() {
      assert.equal(cached, true, 'Studio cannot read a row from an uncached page');
      return record;
    },
    getSorters: () => ({getRange: () => sorter ? [sorter] : []}),
  };
  const menu = add(root, tid + 'HistogramHeaderMenu');
  dom(menu).setAttribute('role', 'menu');
  dom(menu).style.display = 'none';
  const clear = add(dom(menu), tid + 'HistogramHeaderMenu;clearItem', {}, () => {
    sorter = undefined;
    dom(menu).style.display = 'none';
  });
  menu.getComponent = name => name === 'clearItem' ? clear : null;
  const histogramGrid = add(panel, tid + 'pnlSideHistogram;grdHistogram', {
    getStore: () => store, getColumnManager: () => ({getColumns: () => [column]}),
    headerCt: {getMenu: () => menu},
  });
  const column = add(dom(histogramGrid), tid + 'pnlSideHistogram;grdHistogram;colHistogramIndex', {
    dataIndex: 'Index',
    sort(direction) {
      sorter = {getProperty: () => 'Index', getDirection: () => direction};
    },
  });
  add(dom(column), tid + 'pnlSideHistogram;grdHistogram;colHistogramIndex;HeaderTrg', {}, () => {
    dom(menu).style.display = '';
  });
  const evaluate = page.evaluate;
  let polls = 0;
  page.evaluate = async code => {
    if (code.includes('"step":"histogram_layout_ready"')) {
      if (++polls === 2) cached = false;
      if (polls === 3) {
        cached = true;
        record = {data: {...data}};
      }
    }
    return evaluate(code);
  };
  for (const [direction, expectedSort] of [['asc', 'ASC'], ['clear', null]]) {
    polls = 0;
    const result = await fixture.run({action: 'histogram', field: 'field0', sort: {key: 'Index', direction}});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(polls, 3, 'waits through the old record and the uncached page');
    assert.deepEqual(result.output.histogram.columns, [{key: 'Index', hidden: false, sort: expectedSort}]);
    assert.deepEqual(result.output.histogram.rows, [data]);
  }
});

test('STAT-104 hovers the CountOf header and clears sorting through its visible menu', async () => {
  const fixture = statisticsFixture();
  const {ui, add, dom, grid, page, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
  add(root, tid + 'btnShowHistogram', {pressed: true});
  const panel = dom(add(root, tid + 'pnlSideHistogram'));
  const data = {Index: 0, Mark: 'first', IsNull: false, Weight: 1, CountOf: 3, Percentage: 100};
  let record = {data};
  let sorted = true;
  const store = {
    ...ui.makeStore([record]), getAt: () => record,
    getSorters: () => ({getRange: () => sorted ? [{getProperty: () => 'CountOf', getDirection: () => 'DESC'}] : []}),
  };
  const gridTid = tid + 'pnlSideHistogram;grdHistogram';
  const histogramGrid = add(panel, gridTid, {
    getStore: () => store, getColumnManager: () => ({getColumns: () => [column]}),
  });
  const column = add(dom(histogramGrid), gridTid + ';colHistogramCount', {
    dataIndex: 'CountOf', getOwnerHeaderCt: () => ({getMenu: () => null}),
  });
  const menuTid = gridTid + ';headercontainer;colHistogramCount;mn';
  const foreignTid = tid + 'OtherColumn;mn';
  const menu = dom(add(root, menuTid));
  const foreign = dom(add(root, foreignTid));
  for (const element of [menu, foreign]) {
    element.setAttribute('role', 'menu');
    element.style.display = 'none';
  }
  add(menu, menuTid + ';clearItem', {}, () => {
    assert.equal(foreign.style.display, 'none');
    sorted = false;
    record = {data: {...data}};
    menu.style.display = 'none';
  });
  add(foreign, foreignTid + ';clearItem', {}, () => assert.fail('clicked a foreign menu item'));
  const trigger = dom(add(dom(column), gridTid + ';colHistogramCount;HeaderTrg', {}, () => {
    foreign.style.display = '';
  }));
  trigger.style.display = 'none';
  page.mouse.move = async (x, y) => {
    if (ui.document.elementFromPoint(x, y) === dom(column)) trigger.style.display = '';
  };
  page.waitForTimeout = async () => {
    if (foreign.style.display === 'none') return;
    if (menu.style.display === 'none') menu.style.display = '';
    else foreign.style.display = 'none';
  };

  const result = await fixture.run({action: 'histogram', field: 'field0', sort: {key: 'CountOf', direction: 'clear'}});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.histogram.columns, [{key: 'CountOf', hidden: false, sort: null}]);
  assert.ok(fixture.gestures.includes(menuTid + ';clearItem'));
  assert.ok(!fixture.gestures.includes(foreignTid + ';clearItem'));
});

test('STAT-104 reports an unconfirmed clear-sort menu only after the opening click', async t => {
  for (const [label, triggerVisible] of [['missing clear item', true], ['missing header trigger', false]]) {
    await t.test(label, async () => {
      const fixture = statisticsFixture();
      const {ui, add, dom, grid, viewRoot} = fixture;
      const root = dom(viewRoot);
      const tid = root.getAttribute('data-tid') + ';';
      grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
      add(root, tid + 'btnShowHistogram', {pressed: true});
      const panel = dom(add(root, tid + 'pnlSideHistogram'));
      const gridTid = tid + 'pnlSideHistogram;grdHistogram';
      const store = ui.makeStore([]);
      store.getSorters = () => ({getRange: () => [{getProperty: () => 'CountOf', getDirection: () => 'DESC'}]});
      const histogramGrid = add(panel, gridTid, {
        getStore: () => store, getColumnManager: () => ({getColumns: () => [column]}),
      });
      const columnTid = gridTid + ';colHistogramCount';
      const column = add(dom(histogramGrid), columnTid, {dataIndex: 'CountOf'});
      const menu = dom(add(root, columnTid + ';mn'));
      menu.setAttribute('role', 'menu');
      menu.style.display = 'none';
      const triggerTid = columnTid + ';HeaderTrg';
      const trigger = dom(add(dom(column), triggerTid, {}, () => { menu.style.display = ''; }));
      if (!triggerVisible) trigger.style.display = 'none';

      const result = await fixture.run({
        action: 'histogram', field: 'field0', sort: {key: 'CountOf', direction: 'clear'}, return_to_scenario: false,
      });

      assert.equal(fixture.gestures.includes(triggerTid), triggerVisible);
      assert.equal(menu.style.display === '', triggerVisible);
      assert.deepEqual({
        status: result.status, effect_possible: result.effect_possible, cleanup_complete: result.cleanup_complete,
      }, {
        status: triggerVisible ? 'AMBIGUOUS' : 'NOT_APPLIED',
        effect_possible: triggerVisible,
        cleanup_complete: !triggerVisible,
      }, JSON.stringify(result.error));
    });
  }
});

test('STAT-110 applies integer histogram bounds after their containers become enabled', async t => {
  for (const [key, value] of [['lower', 5], ['upper', 20]]) {
    await t.test(key, async () => {
      const fixture = statisticsFixture({width: 1});
      const {ui, add, dom, grid, page, viewRoot} = fixture;
      Object.assign(fixture.fields[0].data, {Name: 'Value', DisplayName: 'Value'});
      const root = dom(viewRoot);
      const tid = root.getAttribute('data-tid') + ';';
      grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
      add(root, tid + 'btnShowHistogram', {pressed: true});
      const panel = dom(add(root, tid + 'pnlSideHistogram'));
      const prefix = tid + 'pnlSideHistogram;';
      add(panel, prefix + 'grdHistogram', {getStore: () => ui.makeStore([])});
      add(panel, prefix + 'cntContinuousParams');
      let enableBound;
      let commitInput;
      let input;
      let editing = false;
      let applied = 0;
      for (const [side, kind, initial] of [['lower', 'Bottom', 0], ['upper', 'Upper', 24]]) {
        let checked = false;
        const container = add(panel, prefix + 'fc' + kind + 'Bound', {
          disabled: true, isDisabled() { return this.disabled; },
        });
        const checkbox = add(panel, prefix + 'chk' + kind + 'Bound', {getValue: () => checked});
        const display = add(dom(checkbox), prefix + 'chk' + kind + 'Bound;DisplayEl', {}, () => {
          checked = editing = true;
          enableBound = () => { container.disabled = false; };
        });
        checkbox.displayEl = display.el;
        let bound = initial;
        const field = add(dom(container), prefix + 'fc' + kind + 'Bound;Int64Field', {
          getValue: () => bound, isDisabled: () => false, disabled: false,
          getErrors() {
            assert.equal(container.disabled, false);
            assert.equal(side, key);
            return [];
          },
        }, () => {
          assert.equal(container.disabled, false, 'wait for the container before focusing the Int64Field');
          commitInput = () => { bound = Number(input); };
        });
        field.inputEl = field.el;
      }
      page.waitForTimeout = async () => { enableBound?.(); };
      page.keyboard = {
        async insertText(text) { input = text; },
        async press(key) { if (key === 'Tab') commitInput(); },
      };
      add(panel, prefix + 'btnModifyOk', {isDisabled: () => !editing}, () => {
        editing = false;
        applied++;
      });

      const result = await fixture.run({action: 'histogram', field: 'Value', settings: {[key]: value}});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.histogram.edit, {outcome: 'applied', errors: []});
      assert.equal(result.output.histogram.settings[key], value);
      assert.equal(result.output.histogram.settings[key === 'lower' ? 'upper' : 'lower'], null);
      assert.equal(input, String(value));
      assert.equal(applied, 1);
    });
  }
});

function histogramSettingsFixture({editable = true, failValidation = false, restoreOnCancel = true} = {}) {
  const fixture = statisticsFixture();
  const {ui, add, dom, grid, page, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
  add(root, tid + 'btnShowHistogram', {pressed: true});
  const panel = dom(add(root, tid + 'pnlSideHistogram'));
  add(panel, tid + 'pnlSideHistogram;grdHistogram', {getStore: () => ui.makeStore([])});
  add(panel, tid + 'pnlSideHistogram;cntContinuousParams');
  const original = 8;
  let intervals = original;
  let editing = false;
  let input;
  const field = add(panel, tid + 'pnlSideHistogram;fldIntervalCount', {
    getValue: () => intervals,
    getErrors() {
      if (failValidation) throw Error('Histogram validation unavailable');
      return [];
    },
  });
  if (editable) field.inputEl = field.el;
  add(panel, tid + 'pnlSideHistogram;btnModifyCancel', {isDisabled: () => !editing}, () => {
    editing = false;
    if (restoreOnCancel) intervals = original;
  });
  page.keyboard = {
    async insertText(text) { input = text; },
    async press(key) {
      if (key === 'Tab') {
        intervals = Number(input);
        editing = true;
      }
    },
  };
  return {
    ...fixture,
    get intervals() { return intervals; },
    cancelEdit: intervals => fixture.run({action: 'histogram', field: 'field0', settings: {intervals}, cancel: true}),
  };
}

test('reports uncertainty if histogram validation fails after entering new settings', async () => {
  const fixture = histogramSettingsFixture({failValidation: true});
  const result = await fixture.cancelEdit(12);
  assert.equal(fixture.intervals, 12);
  assert.match(result.error?.message, /stage=histogram_validation/);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
});

test('reports uncertainty if the original histogram settings do not return after Cancel', async () => {
  const fixture = histogramSettingsFixture({restoreOnCancel: false});
  const result = await fixture.cancelEdit(12);
  assert.ok(fixture.gestures.some(tid => tid.endsWith(';btnModifyCancel')));
  assert.equal(fixture.intervals, 12);
  assert.match(result.error?.message, /stage=histogram_settled/);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
});

test('confirms histogram cancellation after checking the restored settings', async () => {
  const fixture = histogramSettingsFixture();
  const result = await fixture.cancelEdit(12);
  assert.ok(fixture.gestures.some(tid => tid.endsWith(';btnModifyCancel')));
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.histogram.edit, {outcome: 'cancelled', errors: []});
  assert.equal(result.output.histogram.settings.intervals, 8);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
});

test('reports no effect if the histogram input is unavailable before editing', async () => {
  const fixture = histogramSettingsFixture({editable: false});
  const result = await fixture.cancelEdit(12);
  assert.match(result.error?.message, /stage=histogram_setting\)/);
  assert.equal(fixture.intervals, 8);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
});

test('reports the verified outcome of cancelling a Statistics rename', async t => {
  for (const [label, expectedStatus, failedStage] of [
    ['editor opens without a usable input', 'AMBIGUOUS', 'rename_field'],
    ['editor stays open', 'AMBIGUOUS', 'report_statistics_delta'],
    ['editor is closed and the original name is restored', 'SUCCEEDED'],
    ['card is missing before editing', 'NOT_APPLIED'],
    ['rename button is unavailable', 'NOT_APPLIED', 'button_point'],
  ]) {
    await t.test(label, async () => {
      const fixture = statisticsFixture();
      const {ui, add, dom, views, page} = fixture;
      const card = views.FViewDescList[viewGuid].ViewerCard;
      const prefix = 'MF;TF-1;ViewsForm';
      Object.assign(card, {FId: viewGuid, FDisplayName: 'Statistics'});
      add(dom(card.FView), prefix + ';ViewerCard;dspViewerDisplayName', {}, () => {
        dom(card.FView).classList.add('bg-visualizers-card-selected');
      });
      let editor;
      let draft;
      const rename = add(dom(views.FView), prefix + ';btnRename', {}, () => {
        editor = dom(add(dom(card.FView), prefix + ';ViewerCard;fldDisplayName'));
        editor.querySelector = selector => editor.querySelectorAll(selector)[0] ?? null;
        if (failedStage === 'rename_field') return;
        const input = ui.addElement(editor, 'input');
        input.rect = editor.rect;
        input.focus = () => {};
      });
      if (failedStage === 'button_point') dom(rename).remove();
      page.keyboard = {
        async insertText(text) { draft = text; },
        async press(key) {
          if (key === 'Escape' && expectedStatus === 'SUCCEEDED') editor.remove();
        },
      };
      const missing = expectedStatus === 'NOT_APPLIED' && !failedStage;
      const result = await fixture.manage({
        action: 'card_rename', decision: 'cancel', name: 'Temporary', return_to_scenario: false,
        ...(missing && {view_guid: '33333333-3333-3333-3333-333333333333'}),
      });
      const clickedRename = expectedStatus !== 'NOT_APPLIED';
      assert.equal(fixture.gestures.includes(prefix + ';btnRename'), clickedRename);
      assert.equal(Boolean(editor && dom(card.FView).contains(editor)), expectedStatus === 'AMBIGUOUS');
      assert.equal(draft, clickedRename && failedStage !== 'rename_field' ? 'Temporary' : undefined,
        JSON.stringify(result.error));
      if (failedStage) assert.match(result.error?.message, new RegExp('stage=' + failedStage + '\\)'));
      assert.equal(result.status, expectedStatus, JSON.stringify(result.error));
      assert.equal(result.effect_possible, expectedStatus === 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, expectedStatus !== 'AMBIGUOUS');
      if (missing) assert.equal(result.error.code, 'VISUALIZER_CARD_NOT_FOUND');
      if (failedStage === 'button_point') assert.equal(result.error.code, 'VISUALIZER_PREFLIGHT');
      if (expectedStatus === 'AMBIGUOUS') assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
      if (expectedStatus === 'SUCCEEDED') {
        assert.equal(result.output.details.outcome, 'cancelled');
        assert.equal(result.output.details.name, 'Statistics');
      }
    });
  }
});

test('cancels a single-card deletion without selecting or changing its neighbor', async () => {
  const ui = statisticsFixture();
  const {ui: shared, add, dom, views} = ui;
  const form = dom(views.FView);
  const target = views.FViewDescList[viewGuid].ViewerCard;
  const neighborGuid = '33333333-3333-3333-3333-333333333333';
  const neighbor = {...views.FViewDescList[viewGuid], ViewerCard: {
    FView: add(form, 'MF;TF-1;ViewsForm;ViewerCard-1'), FId: neighborGuid, FDisplayName: 'Neighbor',
  }};
  Object.assign(target, {FId: viewGuid, FDisplayName: 'Statistics'});
  views.FViewDescList[neighborGuid] = neighbor;
  add(dom(target.FView), 'MF;TF-1;ViewsForm;ViewerCard;dspViewerDisplayName', {}, () => {
    dom(target.FView).classList.add('bg-visualizers-card-selected');
  });
  add(dom(neighbor.ViewerCard.FView), 'MF;TF-1;ViewsForm;ViewerCard-1;dspViewerDisplayName');
  add(form, 'MF;TF-1;ViewsForm;btnDelete', {}, () => {
    const dialog = shared.addElement(shared.document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box-question',
      text: 'Удалить выделенное?'});
    add(dialog, 'msgbox;tlb;no', {}, () => dialog.remove());
  });
  const result = await ui.manage({action: 'card_delete', decision: 'cancel', return_to_scenario: false});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.outcome, 'cancelled');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(Object.keys(views.FViewDescList), [viewGuid, neighborGuid]);
  assert.equal(neighbor.ViewerCard.FDisplayName, 'Neighbor');
  assert.equal(ui.gestures.at(-1), 'msgbox;tlb;no');
});

for (const [action, button, prompt] of [
  ['card_delete', 'btnDelete', 'Удалить выделенное?'],
  ['card_delete_all', 'btnDeleteAll', 'Удалить все визуализаторы?'],
]) {
  test(`reports uncertain ${action} cancellation when the confirmation stays open`, async () => {
    const fixture = statisticsFixture();
    const {ui, add, dom, views} = fixture;
    const prefix = 'MF;TF-1;ViewsForm';
    const card = views.FViewDescList[viewGuid].ViewerCard;
    Object.assign(card, {FId: viewGuid, FDisplayName: 'Statistics'});
    dom(card.FView).classList.add('bg-visualizers-card-selected');
    add(dom(views.FView), prefix + ';' + button, {}, () => {
      const dialog = ui.addElement(ui.document.body, 'div', {tid: 'msgbox',
        className: 'x-window x-message-box-question', text: prompt});
      add(dialog, 'msgbox;tlb;no');
    });
    const result = await fixture.manage({action, view_guid: action === 'card_delete' ? viewGuid : undefined,
      decision: 'cancel', return_to_scenario: false});
    assert.equal(fixture.gestures.at(-1), 'msgbox;tlb;no');
    assert.match(result.error?.message, /stage=report_statistics_delta\)/);
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, false);
  });

  test(`reports uncertain ${action} when the opening click loses its acknowledgement`, async () => {
    const fixture = statisticsFixture();
    const {ui, add, dom, views} = fixture;
    const tid = 'MF;TF-1;ViewsForm;' + button;
    const card = views.FViewDescList[viewGuid].ViewerCard;
    Object.assign(card, {FId: viewGuid, FDisplayName: 'Statistics'});
    dom(card.FView).classList.add('bg-visualizers-card-selected');
    views.FLinksList = [];
    add(dom(views.FView), tid, {}, () => {
      ui.addElement(ui.document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box-question', text: prompt});
      throw Error('Click acknowledgement lost');
    });
    const result = await fixture.manage({action, view_guid: action === 'card_delete' ? viewGuid : undefined,
      decision: 'apply', return_to_scenario: false});
    assert.equal(fixture.gestures.at(-1), tid);
    assert.equal(ui.document.querySelectorAll('[data-tid="msgbox"]').length, 1);
    assert.match(result.error?.message, /stage=button_point\)/);
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, false);
  });
}

test('reports the verified outcome of creating or cancelling a Statistics report group', async t => {
  for (const [label, expectedStatus, failedStage, decision = 'cancel', conflict = false] of [
    ['dialog opens without a usable input', 'AMBIGUOUS', 'report_group_prompt'],
    ['dialog stays open', 'AMBIGUOUS', 'report_statistics_delta'],
    ['dialog closes on Cancel', 'SUCCEEDED'],
    ['create group command is unavailable', 'NOT_APPLIED', 'report_add_item'],
    ['apply opens a dialog without a usable input', 'AMBIGUOUS', 'report_group_prompt', 'apply'],
    ['apply opens a dialog without a confirmation button', 'AMBIGUOUS', 'message_ok', 'apply'],
    ['apply has no create group command', 'NOT_APPLIED', 'report_add_item', 'apply'],
    ['apply closes a duplicate group warning', 'NOT_APPLIED', null, 'apply', true],
  ]) {
    await t.test(label, async () => {
      const fixture = statisticsFixture();
      const {ui, add, dom, views, page} = fixture;
      const prefix = 'MF;TF-1;ViewsForm';
      const card = views.FViewDescList[viewGuid].ViewerCard;
      Object.assign(card, {FId: viewGuid, FDisplayName: 'Statistics'});
      add(dom(card.FView), prefix + ';ViewerCard;dspViewerDisplayName', {}, () => {
        dom(card.FView).classList.add('bg-visualizers-card-selected');
      });
      const addReports = add(dom(views.FView), prefix + ';btnAddToReports');
      views.Items.btnAddToReports = addReports;
      let dialog;
      addReports.showMenu = () => {
        const menu = dom(add(ui.document.body, 'MF;mn'));
        menu.className = 'x-menu';
        const items = [];
        if (failedStage !== 'report_add_item') {
          items.push(add(menu, 'MF;mn;createGroup', {text: 'Создать группу...'}, () => {
            menu.remove();
            dialog = ui.addElement(ui.document.body, 'div', {tid: 'msgbox',
              className: 'x-window x-message-box', text: 'Создание группы'});
            const holder = dom(add(dialog, 'msgbox;cnt;cnt;txt'));
            holder.querySelector = selector => holder.querySelectorAll(selector)[0] ?? null;
            if (failedStage !== 'report_group_prompt') {
              const input = ui.addElement(holder, 'input');
              input.rect = holder.rect;
            }
            add(dialog, 'msgbox;tlb;cancel', {}, () => {
              if (!failedStage) dialog.remove();
            });
            if (conflict) add(dialog, 'msgbox;tlb;ok', {}, () => {
              dialog.remove();
              dialog = ui.addElement(ui.document.body, 'div', {tid: 'msgbox',
                className: 'x-window x-message-box', text: 'Группа с именем "NewGroup" уже существует'});
              add(dialog, 'msgbox;tlb;ok', {}, () => dialog.remove());
            });
          }));
        }
        addReports.menu = {el: {dom: menu}, items: {items}};
      };
      let draft;
      page.keyboard = {async press() {}, async insertText(text) { draft = text; }};
      const result = await fixture.manage({
        action: 'report_add', create_group: true, group_path: ['NewGroup'], decision, return_to_scenario: false,
      });
      const clickedCreate = failedStage !== 'report_add_item';
      const edited = clickedCreate && failedStage !== 'report_group_prompt';
      const clickedCancel = edited && decision === 'cancel';
      assert.equal(fixture.gestures.includes('MF;mn;createGroup'), clickedCreate);
      assert.equal(fixture.gestures.includes('msgbox;tlb;cancel'), clickedCancel);
      assert.equal(fixture.gestures.filter(tid => tid === 'msgbox;tlb;ok').length, conflict ? 2 : 0);
      assert.equal(Boolean(dialog && ui.document.body.contains(dialog)), expectedStatus === 'AMBIGUOUS');
      assert.equal(draft, edited ? 'NewGroup' : undefined, JSON.stringify(result.error));
      if (failedStage) assert.match(result.error?.message, new RegExp('stage=' + failedStage + '\\)'));
      assert.equal(result.status, expectedStatus, JSON.stringify(result.error));
      assert.equal(result.effect_possible, expectedStatus === 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, expectedStatus !== 'AMBIGUOUS');
      if (expectedStatus === 'AMBIGUOUS') assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
      if (expectedStatus === 'NOT_APPLIED') {
        assert.equal(result.error.code, conflict ? 'CHART_REPORT_GROUP_CONFLICT' : 'VISUALIZER_PREFLIGHT');
      }
      if (expectedStatus === 'SUCCEEDED') assert.equal(result.output.details.outcome, 'cancelled');
    });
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
  assert.equal(wrongCard.error.code, 'STATISTICS_TARGET_CHANGED');
  assert.equal(ui.gestures.length, count);
  const inactive = statisticsFixture({active: false});
  assert.equal((await inactive.run({})).error.code, 'VISUALIZER_INACTIVE');
  assert.deepEqual(inactive.gestures, []);
});

test('does not read stale histogram groups when the matrix contains no fields', async () => {
  const ui = statisticsFixture();
  const {add, dom, grid, viewRoot} = ui;
  const empty = ui.ui.makeStore([]);
  ui.base.FStatisticsStore = empty;
  grid.getStore = () => empty;
  grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
  const root = dom(viewRoot);
  const tid = 'MF;TF-1;ViewsForm;StatView;';
  add(root, tid + 'btnShowHistogram', {pressed: true});
  const panel = add(root, tid + 'pnlSideHistogram');
  const histogramRows = [{data: {Index: 0, Mark: 'stale', IsNull: false, Weight: 1, CountOf: 10, Percentage: 100}}];
  const store = {...ui.ui.makeStore(histogramRows), getAt: index => histogramRows[index]};
  add(dom(panel), tid + 'pnlSideHistogram;grdHistogram', {
    getStore: () => store, getColumnManager: () => ({getColumns: () => []}),
  });
  const result = await ui.run({action: 'histogram'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.histogram.status, 'no_selection');
  assert.deepEqual(result.output.histogram.rows, []);
});

test('explicit node-wide deletion uses Studio Delete All across ports and checks the result', async () => {
  const ui = statisticsFixture();
  const {ui: shared, add, dom, views, node, port} = ui;
  const form = dom(views.FView);
  const target = views.FViewDescList[viewGuid].ViewerCard;
  Object.assign(target, {FId: viewGuid, FDisplayName: 'Statistics'});
  const otherPort = '44444444-4444-4444-4444-444444444444';
  const tableGuid = '55555555-5555-5555-5555-555555555555';
  node.FPorts[0].FCollection.push({...port, FGuid: otherPort, FCell: {parent: node.FCell}});
  const otherPanel = add(form, 'MF;TF-1;ViewsForm;cntPorts;' + otherPort);
  views.FPortList[otherPort] = {Type: 0, Panel: otherPanel};
  views.FLinksList = [];
  class BrowseViewVendor {}
  views.FViewDescList[tableGuid] = {PortPanel: otherPanel, Vendor: new BrowseViewVendor(), ViewerCard: {
    FView: add(dom(otherPanel), 'MF;TF-1;ViewsForm;ViewerCard-1'), FId: tableGuid, FDisplayName: 'Table',
  }};
  add(form, 'MF;TF-1;ViewsForm;btnDeleteAll', {}, () => {
    const dialog = shared.addElement(shared.document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box-question',
      text: 'Удалить все визуализаторы?'});
    add(dialog, 'msgbox;tlb;yes', {}, () => {
      views.FViewDescList = {};
      dialog.remove();
    });
  });
  const result = await ui.manage({action: 'card_delete_all', view_guid: undefined, scope: 'node',
    decision: 'apply', return_to_scenario: false});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.details.view_guids, [viewGuid, tableGuid]);
  assert.deepEqual(Object.keys(views.FViewDescList), []);
  assert.ok(ui.gestures.some(tid => tid.endsWith(';btnDeleteAll')));
});

function statisticsClipboardFixture({
  replaceOnRefusal = false, onPaste, rpcPorts = false, otherPort = false, refusalTid = 'msgbox',
} = {}) {
  const fixture = statisticsFixture();
  const {ui, add, dom, views} = fixture;
  const {document, globals, workflow} = ui;
  const tid = 'MF;TF-1;ViewsForm';
  const card = views.FViewDescList[viewGuid].ViewerCard;
  Object.assign(card, {FId: viewGuid, FDisplayName: 'Statistics'});
  views.FLinksList = [{ViewGuid: viewGuid}];
  add(dom(card.FView), tid + ';ViewerCard;dspViewerDisplayName', {}, () => {
    dom(card.FView).classList.add('bg-visualizers-card-selected');
  });
  const bufferFor = (cut, sourcePort = portGuid) => ({
    Cut: cut, WorkFlow: workflow, Nodes: [{get_Guid: async () => viewGuid}],
    SourcePorts: [rpcPorts ? {FGuid: null, get_Guid: async () => sourcePort} : sourcePort],
  });
  let buffer;
  let reads = 0;
  let writes = 0;
  globals.bg.viewers = {common: {ModelViewsClipboard: {
    GetWorkflow: () => buffer?.WorkFlow,
    IsPastable: () => !buffer?.Cut && Boolean(buffer?.Nodes.length),
    GetBuffer() {
      reads++;
      const current = buffer;
      if (current?.Cut) buffer = null;
      return current;
    },
    SetBuffer(current) { writes++; buffer = current; },
  }}};
  const form = dom(views.FView);
  add(form, tid + ';btnCopy', {}, () => { buffer = bufferFor(false); });
  add(form, tid + ';btnCut', {}, () => { buffer = bufferFor(true); });
  let targetPanel = views.FViewDescList[viewGuid].PortPanel;
  const paste = () => {
    if (onPaste) {
      onPaste({views, targetPanel, empty: () => { buffer = {...buffer, Nodes: [], SourcePorts: []}; }});
      return;
    }
    const dialog = ui.addElement(document.body, 'div', {tid: refusalTid, className: 'x-window x-message-box x-message-box-error',
      text: 'Не найден исходный модуль'});
    add(dialog, refusalTid + ';tlb;ok', {}, () => {
      buffer = replaceOnRefusal ? foreign : {...buffer, Nodes: [], SourcePorts: []};
      dialog.remove();
    });
  };
  const button = add(form, tid + ';btnPaste', {}, paste);
  if (otherPort) {
    const guid = '44444444-4444-4444-4444-444444444444';
    const targetPort = {...fixture.port, FGuid: guid, FCell: {parent: fixture.node.FCell}};
    fixture.node.FPorts[0].FCollection.push(targetPort);
    const getId = fixture.scenario.FDiagram.TestIdentifier.GetId;
    fixture.scenario.FDiagram.TestIdentifier.GetId = cell =>
      cell === targetPort.FCell ? 'MF;TF-1;Graph;Source;Output_Data-1' : getId(cell);
    targetPanel = add(form, tid + ';cntPorts;' + guid);
    views.FPortList[guid] = {Type: 0, Panel: targetPanel};
    button.menu = {items: {items: []}};
    button.showMenu = () => {
      const menu = ui.addElement(document.body, 'div', {className: 'x-menu'});
      const item = add(menu, tid + ';btnPasteMenu;' + guid, {itemId: guid}, () => {
        menu.remove();
        paste();
      });
      button.menu.items.items = [item];
    };
  }
  const foreign = bufferFor(true, '33333333-3333-3333-3333-333333333333');
  const args = {return_to_scenario: true};
  add(document.body, tid + ';Workflow;TreeText', {_node: {data: {node: workflow}}}, () => {
    ui.controller.FController = fixture.scenario;
    ui.controller.Node.data.node = workflow;
    form.style.display = 'none';
    dom(fixture.graph).style.display = '';
  });
  return {
    ...fixture, bufferFor, foreign,
    get buffer() { return buffer; },
    set buffer(value) { buffer = value; },
    get reads() { return reads; },
    get writes() { return writes; },
    command: (action, params) => fixture.manage({
      ...args, action, view_guid: action === 'card_paste' ? undefined : viewGuid, ...params,
    }),
  };
}

test('Statistics refuses a same-length clipboard whose exact source port changed', async () => {
  const fixture = statisticsClipboardFixture();
  const copy = await fixture.command('card_copy');
  assert.equal(copy.status, 'SUCCEEDED', JSON.stringify(copy.error));
  const readsAfterCopy = fixture.reads;
  fixture.buffer = {...fixture.foreign, WorkFlow: {}};
  const foreign = await fixture.command('card_paste');
  assert.equal(foreign.error.code, 'STATISTICS_CLIPBOARD_CHANGED');
  assert.equal(fixture.reads, readsAfterCopy, 'a foreign workflow must be refused before GetBuffer');
  fixture.buffer = fixture.bufferFor(false, fixture.foreign.SourcePorts[0]);
  const result = await fixture.command('card_paste');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'STATISTICS_CLIPBOARD_CHANGED');
  assert.equal(fixture.gestures.some(tid => tid.endsWith(';btnPaste')), false);
});

test('confirms the STAT-137/138 refusal with Paste still enabled and the Cut buffer exhausted', async () => {
  const fixture = statisticsClipboardFixture();
  const cut = await fixture.command('card_cut');
  assert.equal(cut.status, 'SUCCEEDED', JSON.stringify(cut.error));
  const result = await fixture.command('card_paste');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.outcome, 'studio_refused');
  assert.deepEqual(Object.keys(fixture.views.FViewDescList), [viewGuid]);
  assert.deepEqual(fixture.views.FLinksList, [{ViewGuid: viewGuid}]);
  assert.deepEqual(fixture.buffer.Nodes, []);
  assert.deepEqual(fixture.buffer.SourcePorts, []);
  assert.equal(fixture.buffer.Cut, true);
});

test('confirms the owned cut-paste refusal on the second port when Studio numbers the message box', async () => {
  const fixture = statisticsClipboardFixture({otherPort: true, refusalTid: 'msgbox-1'});
  const cut = await fixture.command('card_cut');
  assert.equal(cut.status, 'SUCCEEDED', JSON.stringify(cut.error));
  const result = await fixture.command('card_paste', {target_output_port: 'Output_Data-1'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.outcome, 'studio_refused');
  assert.equal(result.output.details.target_output_port, 'Output_Data-1');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.returned_to_scenario, true);
  assert.ok(fixture.gestures.includes('msgbox-1;tlb;ok'));
  assert.deepEqual(Object.keys(fixture.views.FViewDescList), [viewGuid]);
  assert.equal(fixture.views.FViewDescList[viewGuid].PortPanel, fixture.views.FPortList[portGuid].Panel);
  assert.deepEqual(fixture.buffer.Nodes, []);
  assert.deepEqual(fixture.buffer.SourcePorts, []);
});

test('observing a refused cut-paste leaves a replacement clipboard untouched', async () => {
  const fixture = statisticsClipboardFixture({replaceOnRefusal: true});
  const cut = await fixture.command('card_cut');
  assert.equal(cut.status, 'SUCCEEDED', JSON.stringify(cut.error));
  const result = await fixture.command('card_paste');
  assert.equal(fixture.reads, 2, 'only Cut verification and Paste preflight read the buffer');
  assert.equal(fixture.writes, 2, 'only those reads restore the owned Cut buffer');
  assert.equal(fixture.buffer, fixture.foreign);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.outcome, 'studio_refused');
  assert.deepEqual(Object.keys(fixture.views.FViewDescList), [viewGuid]);
});

test('Statistics forwards the shared Reports root fallback and implicit menu choice', async () => {
  const root = {};
  const menuItem = {el: {dom: {point: {x: 4, y: 8}}}};
  const showMenu = {menu: {el: {dom: {}}, items: {items: [menuItem]}}};
  const itemElement = {getAttribute: () => 'MF;mn;ShowInReportsItemId'};
  const rt = {
    all: () => [itemElement], one: items => items[0], native: () => showMenu,
    visible: el => Boolean(el), hitPoint: el => el?.point,
  };
  let opened;
  const model = {FReports: root, DoShowNode: node => { opened = node; }};
  const ctx = {views: true, clear: true, menuClear: true, session: {model}};
  const route = (step, arg) => statisticsManageSteps(rt, {
    ...ctx, state: {step, arg, task: {parameters: {}}},
  }, reportSurface);
  assert.deepEqual(await Promise.all([
    route('report_open_reports_root'),
    route('report_show_choice', {name: null}),
  ]), [{opened: true}, {point: {x: 4, y: 8}}]);
  assert.equal(opened, root);
});

function reportsFixture({
  deleteCommandMissing = false, deleteConfirmationMissing = false, reloadDisabled,
  loseSource = false, wrongReport = false, sourceUpdated = true, readOnly = false, deleteOnCancel = false,
  keepSelectorOpen,
} = {}) {
  const fixture = statisticsFixture();
  const {ui, add, dom, graph, scenario, views} = fixture;
  const {document, controller, pkg, workflow} = ui;
  pkg.ReadOnly = readOnly;
  const prefix = 'MF;TF-1';
  const neighbor = '33333333-3333-3333-3333-333333333333';
  class ReportsTreeNode {}
  class ReportsForm {}
  class ReportsView {}
  class ReportViewTreeNode {}
  class StatView {}
  const tree = Object.assign(new ReportsTreeNode(), {ParentNode: pkg});
  const placements = new Map([['placement', viewGuid], ['neighbor', neighbor]].map(([id, guid]) => {
    const node = {get_Guid: async () => guid};
    return [id, {get_ViewNode: async () => node}];
  }));
  const sourceCard = views.FViewDescList[viewGuid].ViewerCard;
  Object.assign(sourceCard, {FId: viewGuid, FDisplayName: 'Statistics'});
  const links = () => [...placements].filter(([id]) => id === 'placement').map(() => ({ViewGuid: viewGuid}));
  views.FLinksList = links();
  let reportsRoot;
  const back = add(document.body, prefix + ';Workflow;TreeText', {_node: {data: {node: workflow}}}, () => {
    reportsRoot?.remove();
    dom(views.FView).style.display = 'none';
    dom(fixture.viewRoot).style.display = 'none';
    views.FActiveViewGuid = null;
    dom(graph).style.display = '';
    controller.Node.data.node = workflow;
    controller.FController = scenario;
  });
  const sourceRows = fixture.fields.slice(0, 2).map(row => ({data: {...row.data}}));
  const reportRows = sourceRows.map(row => ({data: {...row.data}}));
  let neighborSelections = [true, true];
  function addFields(root, rows, apply) {
    const surface = root === dom(fixture.viewRoot) ? 'original' : 'report';
    add(root, root.getAttribute('data-tid') + ';btnShowTuneColumns', {}, () => {
      const flags = rows.map(row => ({data: {Name: row.data.Name, Visible: row.data.Hidden !== true}}));
      const dialog = ui.addElement(document.body, 'div', {tid: 'ModalWindow_RecordsSelector', className: 'x-window'});
      const grid = add(dialog, 'ModalWindow_RecordsSelector;RecordsSelector;grdRecords', {
        getStore: () => ui.makeStore(flags),
      });
      for (const {data} of flags) {
        const cell = dom(add(dom(grid), 'ModalWindow_RecordsSelector;colSelectFlag_' + data.Name, {}, () => {
          data.Visible = !data.Visible;
          if (data.Visible) cell.classList.add('x-grid-checkcolumn-checked');
          else cell.classList.remove('x-grid-checkcolumn-checked');
        }));
        if (data.Visible) cell.classList.add('x-grid-checkcolumn-checked');
      }
      add(dialog, 'ModalWindow_RecordsSelector;btnCancel', {}, () => {
        if (keepSelectorOpen !== surface) dialog.remove();
      });
      add(dialog, 'ModalWindow_RecordsSelector;btnApply', {}, () => {
        apply(flags.map(r => r.data.Visible));
        dialog.remove();
      });
    });
  }
  const setFlags = (rows, flags) => rows.forEach((row, i) => { row.data.Hidden = !flags[i]; });
  fixture.base.FStatisticsStore = ui.makeStore(sourceRows);
  fixture.grid.getStore = () => fixture.base.FStatisticsStore;
  addFields(dom(fixture.viewRoot), sourceRows, flags => setFlags(sourceRows, flags));

  const showView = async report => {
    const node = await report.get_ViewNode();
    reportsRoot.remove();
    const tid = prefix + ';ReportsView';
    const form = add(document.body, tid);
    reportsRoot = dom(form);
    const root = add(reportsRoot, tid + ';StatView');
    const label = add(dom(root), tid + ';StatView;lblRowCount');
    const axis = add(dom(root), tid + ';StatView;btnStatisticsInRows', {pressed: false});
    const isNeighbor = report === placements.get('neighbor');
    const data = isNeighbor ? reportRows.map((row, i) => ({data: {...row.data, Hidden: !neighborSelections[i]}})) : reportRows;
    const rows = ui.makeStore(data);
    addFields(dom(root), data, flags => {
      if (isNeighbor) neighborSelections = flags;
      else {
        setFlags(reportRows, flags);
        if (sourceUpdated) setFlags(sourceRows, flags);
      }
    });
    const grid = add(dom(root), tid + ';StatView;grdStatisticsInColumns', {
      getStore: () => rows, getColumnManager: () => ({getColumns: () => []}),
    });
    controller.Node.data.node = Object.assign(new ReportViewTreeNode(), {
      ParentNode: tree, FReportView: wrongReport ? placements.get('neighbor') : report,
    });
    controller.FController = Object.assign(new ReportsView(), {
      FView: form, FReport: report, FViewNode: node,
      FViewer: Object.assign(new StatView(), {
        FView: root, FModelViewNode: node, FStatus: 4, FRowCount: 1235, FStatisticsStore: rows,
        Items: {lblRowCount: label, btnStatisticsInRows: axis, grdStatisticsInColumns: grid},
      }),
    });
  };
  const showReports = () => {
    reportsRoot?.remove();
    dom(views.FView).style.display = 'none';
    reportsRoot = dom(add(document.body, prefix + ';ReportsForm'));
    const form = Object.assign(new ReportsForm(), {FView: {el: {dom: reportsRoot}}, FReportCards: {}});
    controller.Node.data.node = tree;
    controller.FController = form;
    for (const [id, FData] of placements) {
      const tid = prefix + ';ReportsForm;ReportAnalyticCard-' + (id === 'placement' ? 1 : 2);
      const cmp = add(reportsRoot, tid);
      form.FReportCards[id] = {FId: id, FData, FView: cmp, FDisplayName: 'Statistics', FStatus: 4};
      add(dom(cmp), tid + ';btnEnter', {}, () => showView(FData));
      add(dom(cmp), tid + ';dspViewerDisplayName', {}, options => {
        if (options?.button !== 'right') return;
        const hide = () => {
          dom(toSource).remove();
          if (entry) dom(entry).remove();
          if (reload) dom(reload).remove();
        };
        const toSource = add(document.body, 'MF;mn;mn.i', {text: 'Перейти к исходному визуализатору'}, () => {
          hide();
          dom(back).click();
          dom(graph).children.find(el => el.getAttribute('data-tid')?.endsWith(';Visualizers')).click();
        });
        const entry = deleteCommandMissing ? null : add(document.body, 'MF;mn;btnDelete', {}, () => {
          hide();
          const dialog = ui.addElement(document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box-question',
            text: 'Вы действительно хотите удалить выделенное?'});
          if (!deleteConfirmationMissing) add(dialog, 'msgbox;tlb;yes', {}, () => {
            placements.delete(id);
            views.FLinksList = links();
            if (loseSource) delete views.FViewDescList[viewGuid];
            dialog.remove();
            showReports();
          });
          add(dialog, 'msgbox;tlb;no', {}, () => {
            dialog.remove();
            if (deleteOnCancel) {
              placements.delete(id);
              showReports();
            }
          });
        });
        const reload = reloadDisabled === undefined ? null
          : add(document.body, 'MF;mn;btnReloadViewData', {disabled: reloadDisabled}, () => {
            hide();
            ui.addElement(document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box-question',
              text: 'Перевыполнение расчетов может занять продолжительное время. Продолжить?'});
          });
        form.FViewersContextMenu = {hide};
      });
    }
  };
  add(dom(sourceCard.FView), prefix + ';ViewsForm;ViewerCard;dspViewerDisplayName', {}, options => {
    if (options?.button !== 'right') return;
    const entry = add(document.body, 'MF;mn;ShowInReportsItemId', {}, () => {
      dom(entry).remove();
      showReports();
    });
  });
  // Keep the breadcrumb visible to both the scenario and Reports.
  dom(back).rect.y = 70;
  return {...fixture, placements, sourceCard, sourceRows, reportRows, get neighborSelections() {return neighborSelections;}};
}

test('deletes only the report placement and verifies that the Statistics source survives', async () => {
  const fixture = reportsFixture();
  const result = await fixture.manage({action: 'report_delete', decision: 'apply'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.source_card_retained, true);
  assert.equal(result.output.details.in_reports, false);
  assert.equal(fixture.views.FViewDescList[viewGuid].ViewerCard, fixture.sourceCard);
  assert.deepEqual([...fixture.placements.keys()], ['neighbor']);
});

test('distinguishes an open report deletion dialog from an unavailable delete command', async t => {
  for (const deleteCommandMissing of [false, true]) {
    await t.test(deleteCommandMissing ? 'command missing' : 'confirmation missing', async () => {
      const fixture = reportsFixture({deleteCommandMissing, deleteConfirmationMissing: true});
      const result = await fixture.manage({action: 'report_delete', decision: 'apply', return_to_scenario: false});
      assert.equal(fixture.gestures.includes('MF;mn;btnDelete'), !deleteCommandMissing);
      assert.equal(fixture.ui.document.querySelectorAll('[data-tid="msgbox"]').length, Number(!deleteCommandMissing));
      assert.deepEqual([...fixture.placements.keys()], ['placement', 'neighbor']);
      assert.match(result.error?.message, deleteCommandMissing ? /stage=report_command\)/ : /stage=delete_yes\)/);
      assert.equal(result.status, deleteCommandMissing ? 'NOT_APPLIED' : 'AMBIGUOUS');
      assert.equal(result.error.code, deleteCommandMissing ? 'VISUALIZER_PREFLIGHT' : 'STATISTICS_MANAGE_UNCONFIRMED');
      assert.equal(result.effect_possible, !deleteCommandMissing);
      assert.equal(result.cleanup_complete, deleteCommandMissing);
    });
  }
});

test('cancels report deletion without changing either placement or the source', async () => {
  const fixture = reportsFixture();
  const result = await fixture.manage({action: 'report_delete', decision: 'cancel'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.outcome, 'cancelled');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual([...fixture.placements.keys()], ['placement', 'neighbor']);
  assert.equal(fixture.views.FViewDescList[viewGuid].ViewerCard, fixture.sourceCard);
});

test('distinguishes an open report reload dialog from a disabled reload command', async t => {
  for (const reloadDisabled of [false, true]) {
    await t.test(reloadDisabled ? 'command disabled' : 'confirmation missing', async () => {
      const fixture = reportsFixture({reloadDisabled});
      const result = await fixture.manage({action: 'report_reload', accept_source_reload: true, return_to_scenario: false});
      assert.equal(fixture.gestures.includes('MF;mn;btnReloadViewData'), !reloadDisabled);
      assert.equal(fixture.ui.document.querySelectorAll('[data-tid="msgbox"]').length, Number(!reloadDisabled));
      assert.deepEqual([...fixture.placements.keys()], ['placement', 'neighbor']);
      assert.match(result.error?.message, reloadDisabled ? /stage=report_has_card\)/ : /stage=reload_yes\)/);
      assert.equal(result.status, reloadDisabled ? 'NOT_APPLIED' : 'AMBIGUOUS');
      assert.equal(result.error.code, reloadDisabled ? 'VISUALIZER_PREFLIGHT' : 'STATISTICS_MANAGE_UNCONFIRMED');
      assert.equal(result.effect_possible, !reloadDisabled);
      assert.equal(result.cleanup_complete, reloadDisabled);
    });
  }
});

test('reports uncertain report deletion cancellation when the placement disappears', async () => {
  const fixture = reportsFixture({deleteOnCancel: true});
  const result = await fixture.manage({action: 'report_delete', decision: 'cancel', return_to_scenario: false});
  assert.equal(fixture.gestures.at(-1), 'msgbox;tlb;no');
  assert.deepEqual([...fixture.placements.keys()], ['neighbor']);
  assert.match(result.error?.message, /stage=report_statistics_report_state\)/);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
});

test('refuses to confirm report deletion when the source disappeared', async () => {
  const fixture = reportsFixture({loseSource: true});
  const result = await fixture.manage({action: 'report_delete', decision: 'apply'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(result.output, {});
  assert.deepEqual([...fixture.placements.keys()], ['neighbor']);
});

test('opens the exact Statistics placement and reads the matrix from ReportsView', async () => {
  const fixture = reportsFixture();
  const result = await fixture.manage({action: 'report_open', return_to_scenario: false});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  const {matrix, report_id} = result.output.details;
  assert.equal(report_id, 'placement');
  assert.equal(matrix.row_count, 1235);
  assert.deepEqual(matrix.shown_fields, ['field0', 'field1']);
  assert.ok(fixture.gestures.some(tid => tid.endsWith(';ReportAnalyticCard-1;btnEnter')));
  assert.equal(fixture.gestures.some(tid => tid.endsWith(';ViewsForm;ViewerCard')), false);
  assert.equal(result.effect_possible, false);
});

test('applies fields in ReportsView and verifies the original selector without changing neighbors', async () => {
  const fixture = reportsFixture();
  const result = await fixture.manage({action: 'report_configure', decision: 'apply', deselect: ['field0']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.details.source_fields_verified, true);
  assert.deepEqual(result.output.details.matrix.shown_fields, ['field1']);
  assert.deepEqual(fixture.sourceRows.map(row => Boolean(row.data.Hidden)), [true, false]);
  assert.deepEqual(fixture.neighborSelections, [true, true]);
  assert.deepEqual([...fixture.placements.keys()], ['placement', 'neighbor']);
  assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnApply')).length, 1);
  assert.ok(fixture.gestures.find(tid => tid.endsWith(';ReportsView;StatView;btnShowTuneColumns')));
  assert.ok(fixture.gestures.find(tid => tid.endsWith(';ViewsForm;StatView;btnShowTuneColumns')));
  assert.equal(result.output.package_saved, false);
});

test('reports uncertainty when report field cleanup cannot be confirmed', async t => {
  for (const [surface, field, stage] of [
    ['report', 'missing', 'report_stat_view_snapshot'],
    ['original', 'field0', 'report_stat_view_original_snapshot'],
  ]) {
    for (const failure of ['Cancel leaves selector open', 'snapshot fails after Cancel']) {
      await t.test(surface + ': ' + failure, async () => {
        const stuck = failure.startsWith('Cancel');
        const fixture = reportsFixture({keepSelectorOpen: stuck ? surface : undefined});
        const cancel = 'ModalWindow_RecordsSelector;btnCancel';
        if (!stuck) {
          const evaluate = fixture.page.evaluate;
          fixture.page.evaluate = async code => {
            if (fixture.gestures.at(-1) === cancel && code.includes(`"step":"${stage}"`)) {
              throw Error('Statistics snapshot unavailable after Cancel');
            }
            return evaluate(code);
          };
        }

        const result = await fixture.manage({
          action: 'report_configure', decision: 'apply', deselect: [field], return_to_scenario: false,
        });
        assert.equal(fixture.gestures.at(-1), cancel);
        assert.equal(fixture.ui.document.querySelectorAll('[data-tid="ModalWindow_RecordsSelector"]').length, Number(stuck));
        assert.ok(result.error?.message.includes(`(stage=${stage})`), JSON.stringify(result.error));
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.effect_possible, true);
        assert.equal(result.cleanup_complete, false);
      });
    }
  }
});

test('refuses a missing report field cleanly after Cancel and snapshot succeed', async () => {
  const fixture = reportsFixture();
  const result = await fixture.manage({
    action: 'report_configure', decision: 'apply', deselect: ['missing'], return_to_scenario: false,
  });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'STATISTICS_SELECTOR_KEY_UNAVAILABLE');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
});

test('refuses field edits if the active report belongs to a different placement', async () => {
  const fixture = reportsFixture({wrongReport: true});
  const result = await fixture.manage({action: 'report_configure', decision: 'apply', deselect: ['field0']});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.equal(fixture.gestures.some(tid => /btnShowTuneColumns|btnApply/.test(tid)), false);
  assert.deepEqual(fixture.sourceRows.map(row => Boolean(row.data.Hidden)), [false, false]);
  assert.deepEqual(fixture.neighborSelections, [true, true]);
});

test('refuses report field edits on a read-only package before opening the selector', async () => {
  const fixture = reportsFixture({readOnly: true});
  const result = await fixture.manage({action: 'report_configure', decision: 'apply', deselect: ['field0']});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(fixture.gestures, []);
});

test('returns an uncertain result when the report fields did not propagate to the original', async () => {
  const fixture = reportsFixture({sourceUpdated: false});
  const result = await fixture.manage({action: 'report_configure', decision: 'apply', deselect: ['field0']});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(fixture.sourceRows.map(row => Boolean(row.data.Hidden)), [false, false]);
  assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnApply')).length, 1);
});

test('can leave the verified report open after applying fields', async () => {
  const fixture = reportsFixture();
  const result = await fixture.manage({
    action: 'report_configure', decision: 'apply', deselect: ['field0'], return_to_scenario: false,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.returned_to_scenario, false);
  assert.equal(fixture.ui.controller.FController.FReport, fixture.placements.get('placement'));
  assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnApply')).length, 1);
  assert.equal(fixture.gestures.some(tid => /btnSave|btnReload|Wizard/.test(tid)), false);
});

test('C10 classifies deferred order and string unique indicators before conversion errors', async () => {
  const fixture = statisticsFixture();
  const {add, dom, fields, viewRoot} = fixture;
  const tid = 'MF;TF-1;ViewsForm;StatView;';
  const order = [1, 7, 8, 9, 10, 11];
  const unique = [0, 2, 3, 4, 5, 6, 12, 13, 14, 15, 16];
  add(dom(viewRoot), tid + 'btnCalculateOrderStatistics');
  add(dom(viewRoot), tid + 'btnExtractUniqueValues');
  for (const ordinal of order) fields[0].data.Statuses[ordinal] = 1;
  for (const [index, error, message] of [[1, false, ''], [2, true, ''], [3, false, 'Conversion failed']]) {
    const data = fields[index].data;
    Object.assign(data, {DataType: 5, HasSimpleStatistics: false, HasHistogram: false,
      HasConvertError: error, ConvertErrorMsg: message});
    for (const ordinal of unique) data.Statuses[ordinal] = 2;
  }
  const result = await fixture.run({max_fields: 4});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  const [numeric, pending, broken, warned] = result.output.matrix.fields;
  for (const [field, ordinals, group] of [[numeric, order, 'order'], [pending, unique, 'unique']]) {
    for (const ordinal of ordinals) {
      assert.equal(field.indicators[ordinal].state, 'pending', String(ordinal));
      assert.equal(field.indicators[ordinal].waiting_for, group);
    }
  }
  for (const field of [broken, warned]) {
    for (const ordinal of unique) assert.equal(field.indicators[ordinal].state, 'conversion_error');
  }
  assert.equal(pending.indicators[7].waiting_for, 'order');
});

test('C10 unique calculation waits for the deferred string field after numeric results arrive', async () => {
  const fixture = statisticsFixture();
  const {add, dom, fields, viewRoot, page} = fixture;
  const tid = 'MF;TF-1;ViewsForm;StatView;';
  fields.splice(2);
  const store = fixture.ui.makeStore(fields);
  fixture.base.FStatisticsStore = store;
  fixture.grid.getStore = () => store;
  Object.assign(fields[1].data, {DataType: 5, HasSimpleStatistics: false, HasHistogram: false, HasConvertError: false});
  fields[1].data.Statuses[0] = fields[1].data.Statuses[16] = 2;
  let polls = 0;
  const evaluate = page.evaluate;
  page.evaluate = async code => {
    if (code.includes('"step":"calculation_complete"') && ++polls === 2) complete(fields[1].data, 2);
    return evaluate(code);
  };
  const complete = (data, count) => {
    Object.assign(data, {HasHistogram: true, UniqueCount: count});
    data.Statuses[0] = data.Statuses[16] = 0;
  };
  const button = add(dom(viewRoot), tid + 'btnExtractUniqueValues', {}, () => {
    button.disabled = true;
    complete(fields[0].data, 7);
  });
  const result = await fixture.run({action: 'calculate', group: 'unique'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.calculation.outcome, 'completed');
  assert.deepEqual(result.output.matrix.fields.map(field => field.indicators[16].value), [7, 2]);
});

test('C10 columns scrolls an unrendered row into view and waits for changed histogram contents', async () => {
  const fixture = statisticsFixture();
  const {add, dom, grid, fields, page, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  fields[1].data.Name = 'Score';
  let selected = fields[0];
  const selectionModel = {getPosition: () => null, getSelection: () => [{data: {Statistics: selected}}]};
  grid.getSelectionModel = () => selectionModel;
  const cell = add(dom(grid), tid + 'colDisplayName', {}, () => { selected = fields[1]; });
  grid.getColumnManager = () => ({getColumns: () => [{dataIndex: 'DisplayName'}]});
  const visibilityRequests = [];
  const getNode = record => visibilityRequests.includes(record) ? dom(cell) : null;
  grid.getView = () => ({
    getNode,
    getCell(record) {
      if (!getNode(record)) throw Error('ExtJS has no rendered row for this record');
      return dom(cell);
    },
  });
  grid.ensureVisible = record => { visibilityRequests.push(record); };
  const panel = dom(add(root, tid + 'pnlSideHistogram'));
  panel.style.display = 'none';
  const toggle = add(root, tid + 'btnShowHistogram', {pressed: false}, () => {
    toggle.pressed = true;
    panel.style.display = '';
  });
  const row = {data: {Index: 1, Mark: 'old', IsNull: false, Weight: 1, CountOf: 3n, Percentage: 100}};
  add(panel, tid + 'pnlSideHistogram;grdHistogram', {getStore: () => histogramStore});
  const histogramStore = {
    isBufferedStore: true, isLoading: () => false, rangeCached: () => true,
    getAt: () => row, getTotalCount: () => 1,
  };
  fixture.base.Items.grdHistogram = {getStore: () => histogramStore};
  const evaluate = page.evaluate;
  let polls = 0;
  page.evaluate = async code => {
    if (code.includes('"step":"histogram_rows"') && ++polls === 2) row.data.Mark = 'Score bin';
    return evaluate(code);
  };
  const result = await fixture.run({action: 'histogram', field: 'Score'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(visibilityRequests, [fields[1]]);
  assert.equal(result.output.matrix.selected_field, 'Score');
  assert.equal(result.output.histogram.rows[0].Mark, 'Score bin');
});

test('C10 histogram waits for initial bindings, an enabled bound input and recalculation', async () => {
  const fixture = statisticsFixture();
  const {add, dom, grid, page, viewRoot} = fixture;
  const root = dom(viewRoot);
  const tid = root.getAttribute('data-tid') + ';';
  const panel = dom(add(root, tid + 'pnlSideHistogram'));
  panel.style.display = 'none';
  grid.getSelectionModel = () => ({getPosition: () => ({rowIdx: 0})});
  const toggle = add(root, tid + 'btnShowHistogram', {pressed: false}, () => {
    toggle.pressed = true;
    panel.style.display = '';
  });
  let initialized = false, checked = false, editing = false, applying = false;
  let settingsPolls = 0, inputPolls = 0, settledPolls = 0;
  let lower = 0;
  const store = fixture.ui.makeStore([]);
  store.isLoading = () => applying;
  const prefix = tid + 'pnlSideHistogram;';
  add(panel, prefix + 'grdHistogram', {getStore: () => store});
  add(panel, prefix + 'cntContinuousParams');
  add(panel, prefix + 'chkBottomBound', {getValue: () => checked}, () => {
    checked = editing = true;
  });
  const field = add(panel, prefix + 'fcBottomBound;num', {
    getValue: () => lower,
    isDisabled: () => !checked || inputPolls < 2,
  }, () => {
    assert.equal(field.isDisabled(), false, 'the bound input must be enabled before receiving focus');
  });
  field.inputEl = field.el;
  add(panel, prefix + 'btnModifyOk', {isDisabled: () => initialized && !editing}, () => {
    assert.equal(initialized, true);
    editing = false;
    applying = true;
  });
  add(panel, prefix + 'btnModifyCancel', {isDisabled: () => initialized && !editing});
  page.keyboard = {async press() {}, async insertText(text) { lower = Number(text); }};
  const evaluate = page.evaluate;
  page.evaluate = async code => {
    if (code.includes('"step":"histogram_settings"') && ++settingsPolls === 2) {
      initialized = true;
      lower = 60;
    }
    if (code.includes('"step":"histogram_setting"') && code.includes('"part":"input"')) inputPolls++;
    if (code.includes('"step":"histogram_settled"') && ++settledPolls === 2) applying = false;
    return evaluate(code);
  };
  const result = await fixture.run({action: 'histogram', field: 'field0', settings: {lower: 64}});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.histogram.settings.lower, 64);
  assert.deepEqual([settingsPolls, inputPolls, settledPolls], [2, 2, 2]);
});

function linkedStatisticsFixture({placements = 0, missingCommand = false, hideFails = false, escapeFails = false} = {}) {
  const fixture = statisticsFixture();
  const {ui, add, dom, views, graph, scenario} = fixture;
  const {document, controller, workflow} = ui;
  const tid = 'MF;TF-1;ViewsForm';
  const form = dom(views.FView);
  const neighbor = '33333333-3333-3333-3333-333333333333';
  const desc = views.FViewDescList[viewGuid];
  Object.assign(desc.ViewerCard, {FId: viewGuid, FDisplayName: 'A'});
  views.FViewDescList[neighbor] = {...desc, ViewerCard: {
    FView: add(dom(desc.PortPanel), tid + ';ViewerCard-1'), FId: neighbor, FDisplayName: 'B',
  }};
  views.FLinksList = [{ViewGuid: viewGuid}, {ViewGuid: neighbor}, {ViewGuid: neighbor}];
  let menu, opened = 0, escapes = 0;
  const closeMenu = () => { menu?.remove(); menu = undefined; };
  views.FCardsContextMenu.hide = () => {
    if (hideFails) throw Error('Native menu hide failed');
    closeMenu();
  };
  fixture.page.keyboard = {...fixture.page.keyboard, async press(key) {
    if (key === 'Escape') {
      escapes++;
      if (!escapeFails) closeMenu();
    }
  }};
  for (const [id, desc] of Object.entries(views.FViewDescList)) {
    const card = dom(desc.ViewerCard.FView);
    add(card, card.getAttribute('data-tid') + ';dspViewerDisplayName', {}, options => {
      for (const row of Object.values(views.FViewDescList)) {
        const classes = dom(row.ViewerCard.FView).classList;
        if (row === desc) classes.add('bg-visualizers-card-selected');
        else classes.remove('bg-visualizers-card-selected');
      }
      if (options?.button !== 'right') return;
      opened++;
      menu = ui.addElement(document.body, 'div', {className: 'x-menu'});
      if (!missingCommand || id !== viewGuid) {
        add(menu, 'MF;mn;ShowInReportsItemId', {disabled: id === viewGuid && placements === 0});
      }
    });
  }
  add(form, tid + ';btnDelete', {}, () => {
    const dialog = ui.addElement(document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box-question',
      text: 'Удалить выделенное?'});
    add(dialog, 'msgbox;tlb;yes', {}, () => {
      assert.ok(dom(desc.ViewerCard.FView).classList.contains('bg-visualizers-card-selected'));
      delete views.FViewDescList[viewGuid];
      views.FLinksList = views.FLinksList.filter(link => link.ViewGuid !== viewGuid);
      dialog.remove();
    });
  });
  add(document.body, tid + ';Workflow;TreeText', {_node: {data: {node: workflow}}}, () => {
    controller.FController = scenario;
    controller.Node.data.node = workflow;
    form.style.display = 'none';
    dom(graph).style.display = '';
  });
  return {...fixture, neighbor, get opened() { return opened; }, get escapes() { return escapes; },
    get menu() { return menu; }, removePlacement() { placements--; },
    list: () => fixture.manage({action: 'cards_list', view_guid: undefined}),
    deleteCard: () => fixture.manage({action: 'card_delete', decision: 'apply'}),
  };
}

test('C10 cards_list reports only live links, once per GUID, and closes each menu', async () => {
  const fixture = linkedStatisticsFixture();
  const result = await fixture.list();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.details.linked_view_guids, [fixture.neighbor]);
  assert.equal(fixture.opened, 2);
  assert.equal(fixture.menu, undefined);
});

test('C10 REP-128 preserves a live link when one of two placements remains', async () => {
  const fixture = linkedStatisticsFixture({placements: 2});
  const initial = await fixture.list();
  assert.equal(initial.status, 'SUCCEEDED', JSON.stringify(initial.error));
  assert.deepEqual(initial.output.details.linked_view_guids, [viewGuid, fixture.neighbor]);
  fixture.removePlacement();
  const result = await fixture.list();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.details.linked_view_guids, [viewGuid, fixture.neighbor]);
  assert.equal(fixture.opened, 4);
  assert.equal(fixture.menu, undefined);
});

test('C10 cards_list fails closed for unknown links and skips menus for an empty list', async () => {
  for (const links of [undefined, [null], [{ViewGuid: '44444444-4444-4444-4444-444444444444'}]]) {
    const fixture = linkedStatisticsFixture();
    fixture.views.FLinksList = links;
    const result = await fixture.list();
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
    assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
  }
  const fixture = linkedStatisticsFixture();
  fixture.views.FLinksList = [];
  const empty = await fixture.list();
  assert.equal(empty.status, 'SUCCEEDED', JSON.stringify(empty.error));
  assert.deepEqual(empty.output.details.linked_view_guids, []);
  assert.equal(fixture.opened, 0);
});

test('C10 deletion only requires confirmation for a live link', async () => {
  const linked = linkedStatisticsFixture({placements: 1});
  const refusal = await linked.deleteCard();
  assert.equal(refusal.status, 'NOT_APPLIED', JSON.stringify(refusal.error));
  assert.equal(refusal.error.code, 'STATISTICS_DELETE_LINKS_REQUIRE_CONFIRMATION');
  assert.equal(linked.opened, 1);
  assert.equal(linked.menu, undefined);
  assert.equal(linked.gestures.some(tid => tid.endsWith(';btnDelete')), false);
  const stale = linkedStatisticsFixture();
  const result = await stale.deleteCard();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(Object.keys(stale.views.FViewDescList), [stale.neighbor]);
  assert.equal(stale.views.FLinksList.some(link => link.ViewGuid === viewGuid), false);
  assert.equal(stale.menu, undefined);
});

test('C10 unconfirmed report availability closes the menu and never attempts deletion', async () => {
  const fixture = linkedStatisticsFixture({missingCommand: true, hideFails: true});
  const result = await fixture.deleteCard();
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
  assert.match(result.error.message, /stage=report_show_button/);
  assert.equal(fixture.menu, undefined);
  assert.equal(fixture.escapes, 1);
  assert.equal(fixture.gestures.some(tid => tid.endsWith(';btnDelete')), false);
});

test('C10 a report context menu that cannot be closed blocks deletion', async () => {
  const fixture = linkedStatisticsFixture({hideFails: true, escapeFails: true});
  const result = await fixture.deleteCard();
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  assert.equal(result.error.code, 'STATISTICS_MANAGE_UNCONFIRMED');
  assert.match(result.error.message, /stage=clean_views/);
  assert.equal(result.cleanup_complete, false);
  assert.equal(fixture.gestures.some(tid => tid.endsWith(';btnDelete')), false);
});

test('C10 copy and paste resolve native RPC port GUIDs and refuse a different source port', async () => {
  const pasted = '55555555-5555-5555-5555-555555555555';
  const createFixture = () => statisticsClipboardFixture({rpcPorts: true, onPaste: ({views}) => {
    const source = views.FViewDescList[viewGuid];
    views.FViewDescList[pasted] = {...source, ViewerCard: {...source.ViewerCard, FId: pasted}};
  }});
  const fixture = createFixture();
  const copy = await fixture.command('card_copy');
  assert.equal(copy.status, 'SUCCEEDED', JSON.stringify(copy.error));
  const result = await fixture.command('card_paste');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.details.pasted_view_guids, [pasted]);

  const changed = createFixture();
  const copyAgain = await changed.command('card_copy');
  assert.equal(copyAgain.status, 'SUCCEEDED', JSON.stringify(copyAgain.error));
  changed.buffer = changed.bufferFor(false, '33333333-3333-3333-3333-333333333333');
  const refused = await changed.command('card_paste');
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused.error));
  assert.equal(refused.error.code, 'STATISTICS_CLIPBOARD_CHANGED');
  assert.equal(changed.gestures.some(tid => tid.endsWith(';btnPaste')), false);
});

test('C10 cut-paste without a dialog confirms the exhausted buffer and exact target cards', async t => {
  const newGuid = '55555555-5555-5555-5555-555555555555';
  for (const [mode, expected] of [['same port', viewGuid], ['moved', viewGuid], ['recreated', newGuid]]) {
    await t.test(mode, async () => {
      const otherPort = mode !== 'same port';
      const fixture = statisticsClipboardFixture({otherPort, onPaste: ({views, targetPanel, empty}) => {
        const source = views.FViewDescList[viewGuid];
        views.FViewDescList[expected] = {
          ...source, PortPanel: targetPanel, ViewerCard: {...source.ViewerCard, FId: expected},
        };
        if (expected !== viewGuid) delete views.FViewDescList[viewGuid];
        empty();
      }});
      const cut = await fixture.command('card_cut');
      assert.equal(cut.status, 'SUCCEEDED', JSON.stringify(cut.error));
      const target = otherPort ? 'Output_Data-1' : 'Output_Data-0';
      const result = await fixture.command('card_paste', {target_output_port: target});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.details.pasted_view_guids, [expected]);
      assert.equal(result.output.details.target_output_port, target);
      assert.equal((await fixture.command('card_paste', {target_output_port: target})).error.code,
        'STATISTICS_CLIPBOARD_CHANGED');
    });
  }
});

test('C10 cut-paste leaves a populated Cut intact while waiting for the native outcome', async () => {
  let exhaustBuffer;
  const fixture = statisticsClipboardFixture({onPaste: ({empty}) => { exhaustBuffer = empty; }});
  const cut = await fixture.command('card_cut');
  assert.equal(cut.status, 'SUCCEEDED', JSON.stringify(cut.error));
  const evaluate = fixture.page.evaluate;
  let polls = 0;
  fixture.page.evaluate = async code => {
    if (code.includes('"step":"report_statistics_cut_outcome"') && ++polls === 2) {
      assert.deepEqual(fixture.buffer.Nodes.length, 1);
      exhaustBuffer();
    }
    return evaluate(code);
  };
  const result = await fixture.command('card_paste');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(polls, 2);
});

test('C10 an empty Cut without an exact card outcome remains ambiguous', async () => {
  const fixture = statisticsClipboardFixture({onPaste: ({views, empty}) => {
    views.FViewDescList[viewGuid].ViewerCard.FDisplayName = 'Unexpected name';
    empty();
  }});
  const cut = await fixture.command('card_cut');
  assert.equal(cut.status, 'SUCCEEDED', JSON.stringify(cut.error));
  const result = await fixture.command('card_paste');
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  assert.match(result.error.message, /stage=report_statistics_cut_outcome/);
});

test('C10 copy, cut and paste warm each distinct workflow ObjectId', async () => {
  const fixture = statisticsClipboardFixture();
  const {globals, workflow} = fixture.ui;
  const clipboard = globals.bg.viewers.common.ModelViewsClipboard;
  const cached = {};
  const nativeWorkflow = {};
  clipboard.WorkFlow = cached;
  workflow.FWorkFlow = nativeWorkflow;
  const reads = [];
  const objectIds = [];
  globals.bg.objectId = flow => {
    objectIds.push(flow);
    return 17;
  };
  globals.bg.selectAsyncValue = (flow, select, resolve) => {
    reads.push(flow);
    assert.deepEqual(Array.from(select(flow)), [17]);
    resolve();
  };
  Object.assign(globals, {setTimeout, clearTimeout});
  for (const action of ['card_copy', 'card_cut', 'card_paste']) {
    const result = await fixture.command(action);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(reads.length, 3);
    assert.deepEqual(new Set(reads), new Set([workflow, cached, nativeWorkflow]));
    assert.deepEqual(objectIds, reads);
    reads.length = objectIds.length = 0;
  }
});

test('C10 a stalled or rejected clipboard warm-up uses a bounded timer and clears it', async () => {
  const fixture = statisticsClipboardFixture();
  const {globals, workflow} = fixture.ui;
  const clipboard = globals.bg.viewers.common.ModelViewsClipboard;
  clipboard.WorkFlow = {};
  const attempted = [];
  globals.bg.objectId = () => 17;
  globals.bg.selectAsyncValue = (flow, select) => {
    attempted.push(flow);
    select(flow);
    if (flow === workflow) return Promise.reject(Error('RPC unavailable'));
    // The other RPC never calls the callback.
  };
  const timeouts = [], clears = [];
  globals.setTimeout = (callback, ms) => {
    timeouts.push(ms);
    return setTimeout(callback, 5);
  };
  globals.clearTimeout = timer => {
    clears.push(timer);
    clearTimeout(timer);
  };
  const result = await fixture.command('card_copy');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(new Set(attempted), new Set([workflow, clipboard.WorkFlow]));
  assert.deepEqual(timeouts, [1500]);
  assert.equal(clears.length, 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const portGuid = '11111111-1111-1111-1111-111111111111';
const viewGuid = '22222222-2222-2222-2222-222222222222';
const tool = 'dock_visualizer_statistics';

function statisticsFixture({incomplete = false, active = true} = {}) {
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
  const fields = Array.from({length: 211}, (_, i) => ({data: {
    Name: 'field' + i, DisplayName: 'Field ' + i, DataType: 4, DataKind: 1,
    Statuses: [3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3],
    Strings: [null, null, '0', '9 007 199 254 740 993', ...Array(13).fill(null)],
    Min: 0, Max: 9007199254740993n,
  }}));
  const store = ui.makeStore(fields, {totalCount: incomplete ? 212 : 0});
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
    mouse: {async click(x, y) {
    const el = document.elementFromPoint(x, y);
    gestures.push(el.getAttribute('data-tid'));
    el.click?.();
  }}};
  const runtime = createActionRuntime({
    studioWorkspace: ui.workspaceContext.studioWorkspace, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, {Date: clock})(page),
  });
  let seq = 0;
  const run = (name, params) => {
    const request = {
      operation_id: 'stat-' + ++seq, action: 'read', document_id: 'doc-1', workflow_id: 'wf-1',
      node_id: 'node-1', output_port: 'Output_Data-0', view_guid: viewGuid, ...params,
    };
    if (request.view_guid === undefined) delete request.view_guid;
    return runtime.runStudioOp(findStudioOp(name), request);
  };
  return {ui, add, dom, grid, store, fields, base, node, port, views, viewRoot, gestures,
    run: params => run(tool, params), manage: params => run(tool + '_manage', params)};

}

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

test('cancelling a selector keeps original visibility, including the other field', async () => {
  const fixture = statisticsFixture();
  const {ui, add, dom, viewRoot} = fixture;
  fixture.fields.splice(2);
  const smallStore = ui.makeStore(fixture.fields);
  fixture.base.FStatisticsStore = smallStore;
  fixture.grid.getStore = () => smallStore;
  const records = [{data: {Name: 'field0', Visible: true}}, {data: {Name: 'field1', Visible: true}}];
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
      dom(row).classList.add('x-grid-checkcolumn-checked');
      const click = dom(row).click;
      dom(row).click = () => {
        click();
        if (record.data.Visible) dom(row).classList.add('x-grid-checkcolumn-checked');
        else dom(row).classList.remove('x-grid-checkcolumn-checked');
      };
    }
    add(dialog, 'ModalWindow_RecordsSelector;btnCancel', {}, () => dialog.remove());
  };
  add(dom(viewRoot), 'MF;TF-1;ViewsForm;StatView;btnShowTuneColumns', {}, open);
  const result = await fixture.run({action: 'configure', selector: 'fields', deselect: ['field0'], decision: 'cancel'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.selection, {selector: 'fields', outcome: 'cancelled', total: 2,
    offset: 0, next_offset: null, records: [{key: 'field0', label: null, visible: true},
      {key: 'field1', label: null, visible: true}]});
  assert.ok(fixture.gestures.some(tid => tid.endsWith(';colSelectFlag_field0')));
  assert.equal(fixture.gestures.filter(tid => tid.endsWith(';btnCancel')).length, 2);
  assert.deepEqual(records.map(record => record.data.Visible), [true, true]);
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
    rangeCached: () => prefetched, isLoaded: () => true,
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

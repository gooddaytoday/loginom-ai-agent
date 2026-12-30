import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const portGuid = '11111111-1111-1111-1111-111111111111';
const viewGuid = '22222222-2222-2222-2222-222222222222';
const fields = ['amount', 'score', 'rank', 'json'];
const indicators = ['colHistogram', 'colBoxPlot', 'svitMin', 'svitMax', 'svitMean', 'svitStdDev', 'svitDisp',
  'svitLowerQuartile', 'svitMedian', 'svitUpperQuartile', 'svitIQR', 'svitMedianAbsDev',
  'svitSum', 'svitRange', 'svitNullCount', 'svitNotNullCount', 'svitUniqueCount'];

function fixture({
  partial = false, foreign = false, unconfirmedApply = false, clippedField, maskOn, blockSelector,
  minimumVerification,
} = {}) {
  const ui = createStudioFixture();
  const {document, controller, workflow, components} = ui;
  const {WindowManager} = ui.globals.Ext;
  const {innerWidth, innerHeight} = Object.assign(ui.globals, {innerWidth: 1440, innerHeight: 900});
  const elementFromPoint = document.elementFromPoint.bind(document);
  document.elementFromPoint = (x, y) => {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    const hit = elementFromPoint(x, y);
    const viewport = hit?.parentElement;
    if (viewport?.style.overflowY === 'auto' && y > viewport.rect.y + viewport.rect.height) return document.body;
    return hit;
  };
  const prefix = 'MF;TF-1';
  const viewsTid = prefix + ';ViewsForm';
  const statTid = viewsTid + ';StatView';
  let x = 20;
  const add = (parent, tid, ext = {}, click, className) => {
    const el = ui.addElement(parent, 'div', {tid, ext, className});
    el.rect = {x, y: 120, width: 12, height: 12};
    x += 16;
    el.click = click;
    return el;
  };
  const cmp = el => components.get(el.id);
  const graph = add(document.body, prefix + ';ModelForm;cmpDiagram');
  const nodeTid = prefix + ';Graph;Source';
  const drawing = add(graph, nodeTid);
  const outputTid = nodeTid + ';Output_Data-0';
  const output = add(graph, outputTid);
  const node = {FGuid: 'node-1', FCell: {}, data: {Status: 4}};
  const port = {FGuid: portGuid, FType: 1, parent: node, FCell: {parent: node.FCell}, data: {Socket: {Status: 3}}};
  node.FPorts = [{FCollection: [port]}];
  const drawings = new Map([[node.FCell, drawing], [port.FCell, output]]);
  controller.FController.FDiagram = {
    FNodes: {FCollection: [node]},
    TestIdentifier: {GetId: cell => cell === port.FCell ? outputTid : null},
    FmxGraph: {container: graph, getSelectionCells: () => [node.FCell],
      view: {getState: cell => ({shape: {node: drawings.get(cell)}})}},
  };
  class ViewsForm {}
  class StatView {}
  class StatViewVendor {}
  const form = add(document.body, viewsTid);
  const panel = add(form, viewsTid + ';cntPorts;' + portGuid);
  const root = add(form, statTid);
  const maskOwner = {root, form}[maskOn];
  const label = add(root, statTid + ';tlbTopToolBar;lblRowCount');
  label.textContent = 'Кол-во строк данных: 1 234';
  const rotate = add(root, statTid + ';btnStatisticsInRows', {pressed: false}, () => {
    cmp(rotate).pressed = !cmp(rotate).pressed;
    grid.style.display = cmp(rotate).pressed ? 'none' : '';
    rowGrid.style.display = cmp(rotate).pressed ? '' : 'none';
  });
  const readerRows = fields.map((Name, index) => ({data: {
    Name, DisplayName: Name, DataType: Name === 'json' ? 5 : 4, DataKind: Name === 'json' ? 2 : 1,
    Statuses: Array(17).fill(0), Min: index === 0 ? 2 : 1, Median: 7,
  }}));
  const source = ui.makeStore(readerRows);
  const columnHeaders = indicators.map(dataIndex => ({dataIndex}));
  const fieldHeaders = [{dataIndex: '$StatIndicators'}, ...fields.map(dataIndex => ({dataIndex}))];
  const grid = add(root, statTid + ';grdStatisticsInColumns', {
    getStore: () => source, getColumnManager: () => ({getColumns: () => columnHeaders}),
  });
  const metricRows = indicators.map((_, IndicatorType) => ({data: {
    IndicatorType, Hidden: false, StatisticsStore: source,
  }}));
  const rowGrid = add(root, statTid + ';grdStatisticsInRows', {
    getStore: () => ui.makeStore(metricRows, {filtered: true,
      visibleRows: metricRows.filter(row => row.data.IndicatorType >= 2 && !row.data.Hidden)}),
    getColumnManager: () => ({getColumns: () => fieldHeaders}),
  });
  rowGrid.style.display = 'none';
  const selections = {fields: new Set(fields), indicators: new Set([0, 1, 2, 3])};
  let hiddenMinimum = false;
  let verifyMinimum = false;
  let dismissDialog, afterCatalog;
  const update = () => {
    readerRows.forEach(row => row.data.Hidden = !selections.fields.has(row.data.Name));
    fieldHeaders.slice(1).forEach(col => col.hidden = !selections.fields.has(col.dataIndex));
    columnHeaders.forEach((column, i) => column.hidden = !selections.indicators.has(i) || i === 2 && hiddenMinimum);
    metricRows.forEach((row, i) => row.data.Hidden = !selections.indicators.has(i));
  };
  update();
  function openSelector(kind) {
    const collapsed = minimumVerification && kind === 'indicators' && verifyMinimum;
    verifyMinimum = false;
    const previousX = x;
    x = 450;
    const modalTid = statTid + ';ModalWindow_RecordsSelector';
    const modal = add(document.body, modalTid, {}, null, 'x-window');
    WindowManager.front = cmp(modal);
    const backdrop = add(document.body, '', {}, null, 'x-mask');
    maskOwner?.classList.add('bg-mask-message');
    blockSelector?.({document, maskOwner, add});
    const close = () => {
      modal.remove();
      backdrop.remove();
      maskOwner?.classList.remove('bg-mask-message');
      WindowManager.front = dismissDialog = null;
    };
    dismissDialog = collapsed && minimumVerification === 'unclosed' ? null : close;
    const gridTid = modalTid + ';RecordsSelector;grdRecords';
    const records = (kind === 'fields' ? readerRows.map(row => ({...row.data}))
      : indicators.map((label, EnumOrd) => ({EnumOrd, EnumItemDesctiption: label}))).map(data => {
      const key = data.Name ?? data.EnumOrd;
      return {data: {...data, Visible: selections[kind].has(key)}};
    });
    let clippedFlag;
    const selectorGrid = add(modal, gridTid, {
      getStore: () => partial ? ui.makeStore(records, {filtered: true, visibleRows: records.slice(1)}) : ui.makeStore(records),
      ensureVisible(record) {
        if (record.data.Name === clippedField && clippedFlag) clippedFlag.rect.y = selectorGrid.rect.y;
      },
    });
    selectorGrid.style.overflowY = 'auto';
    if (collapsed) selectorGrid.rect.height = 2;
    if (foreign) ui.showErrorDialog();
    for (const {data} of collapsed ? [] : records) {
      const key = data.Name ?? data.EnumOrd;
      const flag = add(selectorGrid, gridTid + ';colSelectFlag_' + key, {}, () => {
        data.Visible = !data.Visible;
        if (data.Visible) flag.classList.add('x-grid-checkcolumn-checked');
        else flag.classList.remove('x-grid-checkcolumn-checked');
      }, data.Visible ? 'x-grid-checkcolumn x-grid-checkcolumn-checked' : 'x-grid-checkcolumn');
      if (kind === 'fields' && key === clippedField) {
        flag.rect.y += selectorGrid.rect.height;
        clippedFlag = flag;
      }
      add(selectorGrid, gridTid + ';colLabel_' + key).textContent = data.DisplayName ?? data.EnumItemDesctiption;
    }
    add(modal, modalTid + ';btnApply', {}, () => {
      const next = new Set(records.filter(row => row.data.Visible).map(({data}) => data.Name ?? data.EnumOrd));
      if (kind === 'indicators') {
        hiddenMinimum = selections.indicators.size === 0 && next.size === 1 && next.has(2);
        verifyMinimum = hiddenMinimum;
      }
      selections[kind] = next;
      update();
      if (!unconfirmedApply) close();
    });
    const cancel = add(modal, modalTid + ';btnCancel', {}, close);
    if (collapsed) {
      cancel.rect = {x: 62, y: 914, width: 70, height: 26};
      if (minimumVerification === 'disabled') cmp(cancel).disabled = true;
      if (minimumVerification === 'missing') cancel.remove();
    }
    add(modal, modalTid + ';p.h;close', {}, close);
    if (collapsed && minimumVerification === 'covered') {
      cancel.rect.y = 810;
      add(modal, '', {}).rect = {...cancel.rect};
    }
    if (collapsed && minimumVerification === 'replaced') {
      afterCatalog = () => {
        const replacement = add(document.body, modalTid, {}, null, 'x-window');
        replacement.appendChild(cancel);
        modal.remove();
        WindowManager.front = cmp(replacement);
      };
    }
    x = previousX;
  }
  add(root, statTid + ';tlbTopToolBar;btnShowTuneColumns', {}, () => openSelector('fields'));
  add(root, statTid + ';tlbTopToolBar;btnShowTuneStatistics', {}, () => openSelector('indicators'));
  const base = Object.assign(new StatView(), {
    FView: cmp(root), FRowCount: 1234, FStatisticsStore: source,
    Items: {lblRowCount: cmp(label), btnStatisticsInRows: cmp(rotate),
      grdStatisticsInColumns: cmp(grid), grdStatisticsInRows: cmp(rowGrid)},
  });
  const views = Object.assign(new ViewsForm(), {
    FView: cmp(form), FModelNode: node.data, FCardsContextMenu: {}, Items: {pnlVendors: cmp(form)},
    FViewDescList: {}, FPortList: {[portGuid]: {Type: 0, Panel: cmp(panel)}},
  });
  const card = add(panel, viewsTid + ';ViewerCard', {}, () => {
    root.style.display = '';
    views.FActiveViewGuid = viewGuid;
  });
  views.FViewDescList[viewGuid] = {PortPanel: cmp(panel), Vendor: new StatViewVendor(), BaseView: base,
    ViewerCard: {FView: cmp(card)}};
  form.style.display = root.style.display = 'none';
  add(graph, nodeTid + ';Visualizers', {}, () => {
    graph.style.display = 'none';
    form.style.display = '';
    controller.FController = views;
    controller.Node.data.node = {ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data};
  });
  const gestures = [];
  const page = {
    ...ui.page,
    async evaluate(code) {
      const result = await runInNewContext(code, ui.globals);
      if (afterCatalog && Array.isArray(result)) {
        afterCatalog();
        afterCatalog = null;
      }
      return structuredClone(result);
    },
    mouse: {async click(x, y) {
      const el = document.elementFromPoint(x, y);
      gestures.push(el.getAttribute('data-tid'));
      el.click?.();
    }},
    keyboard: {async press(key) {
      assert.equal(key, 'Escape');
      gestures.push(key);
      dismissDialog?.();
    }},
  };
  const clock = class extends Date {
    static time = Date.now();
    static now() { return this.time += 200; }
  };
  const runtime = createActionRuntime({
    studioWorkspace: ui.workspaceContext.studioWorkspace, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, {Date: clock})(page),
  });
  let seq = 0;
  const run = (tool, params) => {
    const op = findStudioOp(tool);
    assert.ok(op, tool + ' must be registered');
    clock.time = Date.now();
    return runtime.runStudioOp(op, {
      operation_id: 'selection-' + ++seq, document_id: 'doc-1', workflow_id: 'wf-1',
      node_id: 'node-1', output_port: 'Output_Data-0', view_guid: viewGuid, ...params,
    });
  };
  return {
    select: params => run('dock_visualizer_statistics_selection', {selector: 'fields', ...params}),
    statistics: params => run('dock_visualizer_statistics', {action: 'read', ...params}),
    gestures,
  };
}

function succeeded(result) {
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.matrix.row_count, 1234);
  return result.output;
}

test('replaces fields across orientations and replaces minimum with median on an open Statistics card', async () => {
  const ui = fixture();
  assert.equal(succeeded(await ui.statistics()).view_guid, viewGuid);
  const initial = succeeded(await ui.select({}));
  assert.deepEqual(initial.catalog.items.map(row => [row.key, row.selected]), fields.map(name => [name, true]));
  assert.deepEqual(initial.catalog.items.at(-1), {
    key: 'json', label: 'json', selected: true, data_type: 5, data_kind: 2, visible_in_matrix: true,
  });

  const amount = succeeded(await ui.select({selection: ['amount']}));
  assert.deepEqual(amount.matrix.fields.filter(row => row.shown).map(row => row.name), ['amount']);
  assert.equal(amount.matrix.fields[0].indicators[2].value, 2);

  succeeded(await ui.statistics({action: 'orient', orientation: 'rows'}));
  const score = succeeded(await ui.select({selection: ['score']}));
  assert.equal(score.matrix.orientation, 'rows');
  assert.deepEqual(score.matrix.fields.filter(row => row.shown).map(row => row.name), ['score']);

  const median = succeeded(await ui.select({selector: 'indicators', selection: [0, 1, 3, 8]}));
  assert.deepEqual(median.matrix.visible_indicators, [3, 8]);
  assert.equal(median.matrix.fields.find(row => row.name === 'score').indicators[8].value, 7);
  assert.equal(median.matrix_matches_selection, true);
  assert.deepEqual(median.catalog.items.map(row => row.key), Array.from({length: 17}, (_, i) => i));
  assert.equal(ui.gestures.filter(tid => tid.endsWith(';btnStatisticsInRows')).length, 1);
  assert.ok(ui.gestures.every(tid => !/Save|Wizard|ViewerAddCard/.test(tid)));
});

test('scrolls to a rendered field checkbox outside the viewport before clicking it', async () => {
  const ui = fixture({clippedField: 'rank'});
  succeeded(await ui.statistics());
  const selection = fields.filter(key => key !== 'rank');
  const out = succeeded(await ui.select({selection}));
  assert.deepEqual(out.catalog.items.filter(row => row.selected).map(row => row.key), selection);
  assert.deepEqual(out.matrix.fields.filter(row => row.shown).map(row => row.name), selection);
  assert.equal(ui.gestures.filter(tid => tid.endsWith(';colSelectFlag_rank')).length, 1);
});

for (const maskOn of ['root', 'form']) {
  test(`reads, applies and cancels while the selector masks its own ${maskOn}`, async () => {
    const ui = fixture({maskOn});
    succeeded(await ui.statistics());

    const read = succeeded(await ui.select());
    assert.deepEqual(read.catalog.items.filter(row => row.selected).map(row => row.key), fields);

    const applied = succeeded(await ui.select({selection: ['score']}));
    assert.deepEqual(applied.catalog.items.filter(row => row.selected).map(row => row.key), ['score']);
    assert.deepEqual(applied.matrix.fields.filter(row => row.shown).map(row => row.name), ['score']);

    const cancelled = succeeded(await ui.select({selection: ['amount'], cancel_with: 'close'}));
    assert.equal(cancelled.action, 'cancel');
    assert.deepEqual(cancelled.catalog.items, applied.catalog.items);
    assert.deepEqual(cancelled.matrix, applied.matrix);
    assert.equal(ui.gestures.filter(tid => tid.endsWith(';btnApply')).length, 1);
    assert.ok(ui.gestures.some(tid => tid.endsWith(';p.h;close')));
  });
}

test('cancels drafts by button and cross, clears all fields, and restores them without duplicates', async () => {
  const ui = fixture();
  succeeded(await ui.statistics());
  for (const [cancel_with, suffix] of [['button', ';btnCancel'], ['close', ';p.h;close']]) {
    const start = ui.gestures.length;
    const cancelled = succeeded(await ui.select({selection: ['score'], cancel_with}));
    assert.equal(cancelled.action, 'cancel');
    assert.equal(cancelled.matrix.shown_field_count, 4);
    assert.deepEqual(cancelled.catalog.items.filter(row => row.selected).map(row => row.key), fields);
    const clicks = ui.gestures.slice(start);
    assert.ok(clicks.some(tid => tid.endsWith(';colSelectFlag_amount')));
    assert.ok(clicks.some(tid => tid.endsWith(suffix)));
    assert.ok(clicks.every(tid => !tid.endsWith(';btnApply')));
  }

  const cleared = succeeded(await ui.select({selection: []}));
  assert.equal(cleared.matrix.shown_field_count, 0);
  assert.ok(cleared.catalog.items.every(row => !row.selected && !row.visible_in_matrix));

  const restored = succeeded(await ui.select({selection: ['amount', 'score']}));
  const repeated = succeeded(await ui.select({selection: ['score', 'amount']}));
  assert.equal(restored.matrix.shown_field_count, 2);
  assert.deepEqual(repeated.matrix.fields.filter(row => row.shown).map(row => row.name), ['amount', 'score']);
  assert.deepEqual(repeated.catalog.items, restored.catalog.items);
});

test('reports selected Minimum separately from its visibility after restoring an empty indicator set', async () => {
  const ui = fixture({minimumVerification: 'offscreen', maskOn: 'root'});
  succeeded(await ui.statistics());
  succeeded(await ui.select({selection: ['score']}));
  const empty = succeeded(await ui.select({selector: 'indicators', selection: []}));
  assert.deepEqual(empty.matrix.visible_indicators, []);
  const start = ui.gestures.length;
  const minimum = succeeded(await ui.select({selector: 'indicators', selection: [2]}));
  assert.equal(minimum.view_guid, viewGuid);
  assert.equal(minimum.matrix.orientation, 'columns');
  assert.deepEqual(minimum.matrix.visible_indicators, []);
  assert.deepEqual(minimum.matrix.fields.filter(row => row.shown).map(row => row.name), ['score']);
  assert.equal(minimum.catalog.items[2].selected, true);
  assert.equal(minimum.catalog.items[2].visible_in_matrix, false);
  assert.equal(minimum.matrix_matches_selection, false);
  assert.deepEqual(ui.gestures.slice(start).map(tid => tid.split(';').at(-1)),
    ['btnShowTuneStatistics', 'colSelectFlag_2', 'btnApply', 'btnShowTuneStatistics', 'Escape']);

  succeeded(await ui.statistics({action: 'orient', orientation: 'rows'}));
  const rows = succeeded(await ui.select({selector: 'indicators'}));
  assert.deepEqual(rows.matrix.visible_indicators, [2]);
  assert.equal(rows.matrix_matches_selection, true);

  succeeded(await ui.statistics({action: 'orient', orientation: 'columns'}));
  const columns = succeeded(await ui.select({selector: 'indicators'}));
  assert.deepEqual(columns.matrix.visible_indicators, []);
  assert.equal(columns.matrix_matches_selection, false);
});

test('does not press Escape when verification cannot safely close its dialog', async t => {
  for (const [mode, name] of [
    ['covered', 'Cancel button is covered in the viewport'],
    ['replaced', 'dialog is replaced after the catalog read'],
    ['disabled', 'Cancel button is disabled offscreen'],
    ['missing', 'Cancel button is missing'],
  ]) {
    await t.test(name, async () => {
      const ui = fixture({minimumVerification: mode});
      succeeded(await ui.statistics());
      succeeded(await ui.select({selector: 'indicators', selection: []}));
      const start = ui.gestures.length;
      const result = await ui.select({selector: 'indicators', selection: [2]});
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, 'STATISTICS_SELECTION_UNCONFIRMED');
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(ui.gestures.slice(start).map(tid => tid.split(';').at(-1)),
        ['btnShowTuneStatistics', 'colSelectFlag_2', 'btnApply', 'btnShowTuneStatistics']);
    });
  }
});

test('keeps an unconfirmed verification close ambiguous after one Escape', async () => {
  const ui = fixture({minimumVerification: 'unclosed'});
  succeeded(await ui.statistics());
  succeeded(await ui.select({selector: 'indicators', selection: []}));
  const start = ui.gestures.length;
  const result = await ui.select({selector: 'indicators', selection: [2]});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.message, 'STATISTICS_SELECTION_UNCONFIRMED (stage=closed)');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures.slice(start).map(tid => tid.split(';').at(-1)),
    ['btnShowTuneStatistics', 'colSelectFlag_2', 'btnApply', 'btnShowTuneStatistics', 'Escape']);
});

test('checks the open card, catalog completeness and keys before any selector edit', async () => {
  const ui = fixture();
  const unopened = await ui.select({selection: ['amount']});
  assert.equal(unopened.error.code, 'STATISTICS_OPEN_VIEW_REQUIRED');
  assert.deepEqual(ui.gestures, []);
  succeeded(await ui.statistics());

  const before = ui.gestures.length;
  const wrong = await ui.select({view_guid: portGuid, selection: ['amount']});
  const duplicate = await ui.select({selection: ['amount', 'amount']});
  assert.equal(wrong.error.code, 'STATISTICS_OPEN_VIEW_REQUIRED');
  assert.equal(duplicate.error.code, 'STATISTICS_SELECTION_INVALID_REQUEST');
  assert.equal(ui.gestures.length, before);

  const missing = await ui.select({selection: ['amount', 'unknown']});
  assert.equal(missing.status, 'NOT_APPLIED');
  assert.equal(missing.error.code, 'STATISTICS_SELECTION_KEY_UNAVAILABLE');
  assert.equal(missing.cleanup_complete, true);
  assert.deepEqual(ui.gestures.slice(before).map(tid => tid.split(';').at(-1)), ['btnShowTuneColumns', 'btnCancel']);

  const partial = fixture({partial: true});
  succeeded(await partial.statistics());
  const start = partial.gestures.length;
  const result = await partial.select({selection: ['amount']});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(partial.gestures.slice(start).map(tid => tid.split(';').at(-1)), ['btnShowTuneColumns', 'btnCancel']);
});

test('leaves a foreign error dialog untouched and does not replay an uncertain Apply', async () => {
  const blocked = fixture({foreign: true, maskOn: 'root'});
  succeeded(await blocked.statistics());
  const start = blocked.gestures.length;
  const interrupted = await blocked.select({selection: ['amount']});
  assert.equal(interrupted.status, 'AMBIGUOUS');
  assert.equal(interrupted.cleanup_complete, false);
  assert.deepEqual(blocked.gestures.slice(start).map(tid => tid.split(';').at(-1)), ['btnShowTuneColumns']);

  const uncertain = fixture({unconfirmedApply: true});
  succeeded(await uncertain.statistics());
  const result = await uncertain.select({selection: ['score']});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(uncertain.gestures.filter(tid => tid.endsWith(';btnApply')).length, 1);
  assert.ok(uncertain.gestures.every(tid => !tid.endsWith(';btnCancel')));
});

test('keeps blocking other overlays when the selector masks its Statistics card', async t => {
  const blockers = {
    'loading text': ({maskOwner, add}) => { add(maskOwner, '', {}, null, 'bg-mask-text').textContent = 'Загрузка'; },
    'slow loading': ({maskOwner}) => maskOwner.classList.add('bg-mask-slow'),
    'ExtJS mask on the card': ({maskOwner}) => maskOwner.classList.add('x-mask'),
    'unrelated ExtJS mask inside the card': ({maskOwner, add}) => add(maskOwner, '', {}, null, 'x-mask'),
    'ExtJS mask message': ({maskOwner, add}) => add(maskOwner, '', {}, null, 'x-mask-msg'),
    'foreign background mask': ({document, add}) => add(document.body, '', {}, null, 'bg-mask-message'),
    'foreign menu': ({document, add}) => add(document.body, '', {}, null, 'x-menu'),
  };
  for (const [name, blockSelector] of Object.entries(blockers)) {
    await t.test(name, async () => {
      const ui = fixture({maskOn: 'root', blockSelector});
      succeeded(await ui.statistics());
      const start = ui.gestures.length;
      const result = await ui.select({selection: ['score']});
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(ui.gestures.slice(start).map(tid => tid.split(';').at(-1)), ['btnShowTuneColumns']);
    });
  }
});

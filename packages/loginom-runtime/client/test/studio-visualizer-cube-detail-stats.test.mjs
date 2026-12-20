import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCubeHeaderId } from '../lib/studio-ops/visualizer-cube-layout-helpers.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';

test('Cube detail statistics is available through the typed Studio operation registry', () => {
  const operation = findStudioOp('dock_visualizer_cube_detail_stats');
  assert.equal(operation?.action.action_key, 'visualizer.cube_detail_stats');
});

test('Cube detail addresses a unique subtotal by exact header identity and distinguishes its facts', async () => {
  const { resolveCubeDetailCell } = await import('../lib/studio-ops/visualizer-cube-detail-stats.mjs');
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

test('Cube detail matches a merged dimension and both native displays of a fact', async () => {
  const { resolveCubeDetailCell } = await import('../lib/studio-ops/visualizer-cube-detail-stats.mjs');
  const grid = {
    FRowHeadersRaw: [0, 1].map(Type => [
      { Caption: 'A', Level: 0, CaseNode: { CaseName: 'Amount', Type, DisplayFunctionType: 1 } },
    ]),
    FColHeadersRaw: [[{ Caption: 'Total', Level: 0, Total: true }]],
    FCellEls: [[{}], [{}]],
  };
  const cell_path = { row_path: ['A'], col_path: ['Total'], fact: 'Amount', agg: 1 };
  for (const display of [0, 1]) {
    assert.deepEqual(resolveCubeDetailCell(grid, { cell_path: { ...cell_path, display } }, normalizeCubeHeaderId),
      { row_index: display, col_index: 0 });
  }
  assert.deepEqual(resolveCubeDetailCell(grid, { cell_path }, normalizeCubeHeaderId), { refusal: 'CUBE_CELL_AMBIGUOUS' });
});

test('Detail row count keeps zero distinct from a missing or inconsistent Studio result', async () => {
  const { readCubeDetailRowCount } = await import('../lib/studio-ops/visualizer-cube-detail-stats.mjs');
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 16\u00a0667', 16667), 16667);
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 0', 0), 0);
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 2', 0), null);
  assert.equal(readCubeDetailRowCount('Не вычислено', 0), null);
  assert.equal(readCubeDetailRowCount('Кол-во строк данных: 2 из 20', 2), null);
});

test('the typed operation waits for the selected statistics and reads native values without inventing Variant numbers', async t => {
  const { runInNewContext } = await import('node:vm');
  const { createActionRuntime } = await import('../lib/executor.mjs');
  const { createStudioFixture } = await import('./support/studio-fixture.mjs');
  const f = createStudioFixture();
  const { document, prepReceipt, workspaceContext, workflow, controller, addElement, globals, makeStore } = f;
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const guid = '11111111-1111-1111-1111-111111111111';
  const portGuid = '22222222-2222-2222-2222-222222222222';
  const viewTid = workflow_ref.prefix + ';ViewsForm';
  const graphModel = controller.FController;
  graphModel.FDiagram = { FmxGraph: { container: addElement(document.body, 'div', {
    tid: workflow_ref.prefix + ';ModelForm;cmpDiagram',
  }) } };
  const crumbTid = 'MF;WorkflowCrumb';
  const navigation_path = [{ tid: crumbTid }];
  workflow_ref.navigation_path = navigation_path;
  workspaceContext.studioWorkspace.metadata.workflowRef.navigation_path = navigation_path;
  const breadcrumb = addElement(document.body, 'button', { tid: crumbTid, ext: { _node: { data: { node: workflow } } } });
  const cubeTid = viewTid + ';CubeView';
  const statTid = cubeTid + ';EmbeddedStatView';
  const views = addElement(document.body, 'div', { tid: viewTid });
  const panel = { el: { dom: addElement(views, 'div', { tid: viewTid + ';cntPorts;' + portGuid }) } };
  const cube = addElement(views, 'div', { tid: cubeTid });
  const cell = addElement(cube, 'td', { rect: { x: 100, y: 120, width: 30, height: 15 } });
  const enableDetailing = addElement(cube, 'button', { tid: cubeTid + ';btnDetailing',
    ext: { enableToggle: true, pressed: true } });
  const detailingButton = globals.Ext.getCmp(enableDetailing.id);
  const detailPanel = addElement(cube, 'div', { tid: cubeTid + ';pnlDetailing', ext: {} });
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
  const addBound = (tid, enabled, editorKey) => {
    let value = 0;
    const numberfield = {
      xtype: 'numberfield',
      getValue: () => value,
      setValue: next => {
        value = next;
        apply.style.display = 'block';
      },
      isValid: () => Number.isFinite(value),
    };
    const wrapper = {};
    if (enabled) wrapper[editorKey] = numberfield;
    addElement(histogram, 'div', { tid: statTid + ';pnlSideHistogram;' + tid, ext: {
      getValue: () => enabled,
      setValue: next => {
        enabled = next;
        wrapper[editorKey] = next ? numberfield : undefined;
      },
    } });
    return wrapper;
  };
  const lowerBound = addBound('chkBottomBound', true, 'CurrentEditor');
  const upperBound = addBound('chkUpperBound', false, 'FCurrentEditor');
  let bottomEditor = lowerBound.CurrentEditor;
  let bins = 4;
  addElement(histogram, 'div', { tid: statTid + ';pnlSideHistogram;fldIntervalCount', ext: {
    getValue: () => bins,
    setValue: value => {
      bins = value;
      apply.style.display = 'block';
    },
  } });
  const apply = addElement(histogram, 'button', { tid: statTid + ';pnlSideHistogram;btnModifyOk' });
  apply.style.display = 'none';
  const cancel = addElement(histogram, 'button', { tid: statTid + ';pnlSideHistogram;btnModifyCancel' });
  const records = [
    { get: key => ({ index: 0, mark: '[0,5)', count: 1, percentage: 25 })[key] },
    { get: key => ({ index: 1, mark: '[5,10]', count: 3, percentage: 75 })[key] },
  ];
  let histogramWaits = 0;
  const store = makeStore(records, { buffered: true });
  let sorting = false;
  let sortReloads = 0;
  store.isLoading = () => histogramWaits === 0 || sorting;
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
      sort: direction => {
        sorters.splice(0, 1, { getProperty: () => dataIndex, getDirection: () => direction });
        sorting = true;
      },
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
    FStatisticsStore: makeStore([]),
    FHistogramGridController: {
      GetBottomBoundEditor: () => bottomEditor,
      GetUpperBoundEditor: () => upperBound,
    },
  };
  const original = { Status: 4 };
  const manager = { FState: original, FAppliedState: original, FController: st };
  const det = { FDetailing: {}, FDetailingType: 2, FViewManagers: [null, null, manager] };
  class CubeView {}
  class CubeViewVendor {}
  class ViewsForm {}
  const base = Object.assign(new CubeView(), {
    FView: { el: { dom: cube } }, FStatus: 4, FDetailingController: det,
    FPivotGrid: {
      FromRow: 1, FromCol: 1,
      FRowHeadersRaw: ['North', 'South', 'Total'].map(Caption => [{ Caption, Level: 0 }]),
      FColHeadersRaw: ['Count', 'Amount', 'Total'].map(Caption => [{ Caption, Level: 0 }]),
      FCellEls: [[cell, null], [null, addElement(cube, 'td')]],
    },
    FPivotDataSource: { RowHeaderStore: { ItemsCount: 3 }, ColHeaderStore: { ItemsCount: 3 } },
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
  const viewsModel = controller.FController;
  const viewsNode = controller.Node.data.node;
  const grid = base.FPivotGrid;
  let selectionPending = false;
  let confirmNativeSelection = false;
  let useStudioSelection = false;
  let cellClicks = 0;
  const controls = [cell, grid.FCellEls[1][1], transpose, fieldLabel, showHistogram, apply, cancel, enableDetailing, extractUnique, orderStatistics,
    tuneFields, tuneStatistics, breadcrumb];
  controls.forEach((element, index) => { element.rect = { x: 100 + 50 * index, y: 120, width: 30, height: 15 }; });
  document.elementFromPoint = x => {
    const control = controls[Math.floor((x - 100) / 50)];
    return x - control?.rect.x < 12 && control.children[0] || control;
  };
  const click = new Map([
    [breadcrumb, () => {
      controller.Node.data.node = workflow;
      controller.FController = graphModel;
    }],
    [enableDetailing, () => {
      assert.equal(detailingButton.pressed, false, 'An already open detail panel must not be toggled');
      detailingButton.pressed = true;
      detailPanel.style.display = 'block';
    }],
    [cell, () => {
      cellClicks++;
      selectionPending = true;
      if (useStudioSelection) {
        grid.FSelectedEl = cell;
        grid.FSelection = { x: 1, y: 1 };
        cell.classList.add('bg-viewers-cube-pivot-cell-item-selected');
        return;
      }
      cell.setAttribute('aria-selected', 'false');
      grid.FCurrentSelectedCell = null;
    }],
    [grid.FCellEls[1][1], () => assert.fail('Clicked another cell in the viewport')],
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
      apply.style.display = 'none';
    }],
    [apply, () => { apply.style.display = 'none'; }],
    [cancel, () => { apply.style.display = 'none'; }],
  ]);
  let pendingSelection;
  const selectorClicks = [];
  const selectorApplies = [];
  const selectorBackdrop = addElement(document.body, 'div', { className: 'x-mask' });
  selectorBackdrop.style.display = 'none';
  let selectorMaskRoot;
  const selectorBlockers = [
    () => addElement(document.body, 'div', { className: 'x-mask-msg' }),
    () => addElement(document.body, 'div', { attrs: { role: 'dialog' } }),
  ];
  let activeSelectorBlocker;
  let selectorBlockerWaits = 0;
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
    for (const record of visibleRows) {
      const field = record.getId();
      const cell = addElement(dialog, 'td', { tid: tid + ';grdRecords;colSelectFlag_' + field });
      const checkbox = addElement(cell, 'span', { className: 'x-grid-checkcolumn' });
      cell.querySelector = selector => cell.querySelectorAll(selector)[0] ?? null;
      cell.rect = { x: 100 + 50 * controls.length, y: 120, width: 44, height: 15 };
      checkbox.rect = { ...cell.rect, width: 12 };
      controls.push(cell);
      click.set(cell, () => assert.fail('Clicked outside the checkcolumn control'));
      click.set(checkbox, () => {
        selectorClicks.push(field);
        assert.equal(pendingSelection, undefined, 'Wait for the previous checkbox change before clicking again');
        pendingSelection = { record, polls: 0 };
      });
    }
    const closeSelector = () => {
      dialog.style.display = 'none';
      selectorMaskRoot?.classList.remove('bg-mask-message');
      selectorBackdrop.style.display = 'none';
    };
    addControl('btnApply', () => {
      assert.equal(pendingSelection, undefined, 'Wait for the last checkbox change before applying');
      selectorApplies.push(key);
      configRecords.forEach(({ data }, index) => { data.Visible = records[index].selected; });
      closeSelector();
    });
    addControl('btnCancel', closeSelector);
    click.set(button, () => {
      dialog.style.display = 'block';
      if (selectorMaskRoot) {
        selectorMaskRoot.classList.add('bg-mask-message');
        selectorBackdrop.style.display = 'block';
        activeSelectorBlocker = selectorBlockers.shift()?.();
      }
    });
  };
  addSelector(tuneFields, st.FConfigController.FStatViewColumns, 'Name', false);
  addSelector(tuneStatistics, st.FConfigController.FStatIndicatorsConfig, 'Index', true);
  let sliceRows = 2;
  let amountExtra = {};
  let targetMask, holdTargetMask, targetTime;
  globals.Date = class extends Date {
    static now() { return targetTime ?? Date.now(); }
  };
  const page = {
    ...f.page,
    async evaluate(code, arg) {
      const expression = typeof code === 'string' ? code : `(${code})(${JSON.stringify(arg)})`;
      return structuredClone(await runInNewContext(expression, globals));
    },
    mouse: { click: async (x, y) => {
      assert.equal(activeSelectorBlocker, undefined, 'Wait for the foreign overlay before clicking');
      click.get(document.elementFromPoint(x, y))();
    } },
    waitForTimeout: async ms => {
      if (targetMask) {
        targetTime += ms;
        if (!holdTargetMask) {
          targetMask.remove();
          targetMask = undefined;
        }
        return;
      }
      if (activeSelectorBlocker) {
        activeSelectorBlocker.remove();
        activeSelectorBlocker = undefined;
        selectorBlockerWaits++;
        return;
      }
      if (selectionPending) {
        selectionPending = false;
        if (useStudioSelection) det.FCoords = { x: 1, y: 1 };
        else if (confirmNativeSelection) grid.FCurrentSelectedCell = [1, 1];
        else cell.setAttribute('aria-selected', 'true');
        det.FCoordsDirty = true;
        manager.FState = { Status: 4 };
        return;
      }
      if (pendingSelection) {
        if (++pendingSelection.polls === 2) {
          const { record } = pendingSelection;
          record.selected = !record.selected;
          pendingSelection = undefined;
        }
        return;
      }
      if (sorting) {
        records.reverse();
        sorting = false;
        sortReloads++;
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
        { data: { Name: 'Amount', DataType: 4, DataKind: 1, HasSimpleStatistics: true, Min: 0, Mean: 5, NullCount: 0, ...amountExtra } },
        { data: { Name: 'V', DataType: 6, HasConvertError: true, ConvertErrorMsg: 'Неверное вещественное значение', Min: 0 } },
        { data: { Name: 'Hidden', Index: 2 } },
        { data: { Name: 'Hidden2', Index: 3 } },
      ]);
    },
  };
  const makeRuntime = () => createActionRuntime({
    ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    execute: code => runInNewContext(code, globals)(page),
  });
  const runtime = makeRuntime();
  const op = findStudioOp('dock_visualizer_cube_detail_stats');
  const request = {
    operation_id: 'detail-read', document_id, workflow_id: workflow_ref.workflow_id,
    node_id: 'source', output_port: 'Output_Data-0', view_guid: guid,
    action: 'read', cell: { row_index: 1, col_index: 1 }, return_to_scenario: false,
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
  assert.deepEqual(result.output.cell, request.cell);
  assert.deepEqual(await runtime.runStudioOp(op, request), result);
  const { cell: coordinates, ...readRequest } = request;
  for (const persistent of [false, true]) {
    await t.test(persistent ? 'refuses a persistent mask at target' : 'waits for the initial mask to clear', async () => {
      const mask = targetMask = addElement(views, 'div', { className: 'x-mask-msg' });
      holdTargetMask = persistent;
      const started = targetTime = Date.now();
      const clicksBefore = cellClicks;
      try {
        const result = await runtime.runStudioOp(op, {
          ...readRequest, operation_id: persistent ? 'target-mask-timeout' : 'target-mask-clears',
        });
        if (persistent) {
          assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
          assert.match(result.error.message, /\(stage=target\)$/);
          assert.equal(result.effect_possible, false);
          assert.equal(targetTime - started, 2000);
          assert.equal(cellClicks, clicksBefore);
        } else {
          assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
          assert.equal(result.output.port_guid, portGuid);
          assert.equal(targetMask, undefined);
        }
      } finally {
        mask.remove();
        targetMask = targetTime = undefined;
      }
    });
  }
  await t.test('scrolls to an off-screen statistics cell before clicking', async () => {
    const original = grid.FCellEls;
    grid.FromRow = 0;
    grid.FCellEls = [[null]];
    const moves = [];
    grid.ScrollToCell = (col, row) => {
      moves.push([col, row]);
      grid.FromRow = row;
      grid.FCellEls = original;
    };
    try {
      const result = await runtime.runStudioOp(op, { ...readRequest, cell: coordinates, operation_id: 'scroll-stats' });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.cell, coordinates);
      assert.deepEqual(moves, [[1, 1]]);
    } finally {
      delete grid.ScrollToCell;
      grid.FromRow = 1;
      grid.FCellEls = original;
    }
  });
  const cell_path = { row_path: ['South'], col_path: ['Amount'] };
  for (const viewportHeaders of [false, true]) {
    if (viewportHeaders) {
      confirmNativeSelection = true;
      grid.FRowHeadersRaw = grid.FRowHeadersRaw.slice(1);
      grid.FColHeadersRaw = grid.FColHeadersRaw.slice(1);
    }
    const before = cellClicks;
    for (const address of [{ cell: coordinates }, { cell_path }]) {
      const read = await runtime.runStudioOp(op, {
        ...readRequest, ...address, operation_id: 'scrolled-' + cellClicks,
      });
      assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read.error));
      assert.deepEqual(read.output.cell, request.cell);
      assert.equal(read.output.row_count, 2);
    }
    assert.equal(cellClicks, before + 2);
  }
  await t.test('reads statistics for the horizontal share by full path and coordinates', async t => {
    const pivot = { ...grid };
    const originalCoords = det.FCoords;
    const originalStatus = det.FVersion;
    const total = base.FPivotDataSource;
    const share = cell;
    const sum = controls[1];
    const originalClick = click.get(share);
    const originalSumClick = click.get(sum);
    Object.assign(grid, {
      FromRow: 0, FromCol: 0, FCellEls: [[sum, share]],
      FRowHeadersRaw: [[{ Caption: 'North', Level: 0 }, { Caption: 'A', Level: 1 }]],
      FColHeadersRaw: ['Значение', '% по горизонтали'].map((Caption, Type) => [
        { Caption: 'Amount', Level: -1 }, { Caption: 'Сумма', Level: -2 },
        { Caption, Level: -3, CaseNode: { CaseName: 'Amount', DisplayFunctionType: 0, Type } },
      ]),
      GetSelectionPos: ({ x, y, SubFunctionIdx }) => ({ ColIdx: x * 2 + SubFunctionIdx, RowIdx: y }),
    });
    base.FPivotDataSource = { RowHeaderStore: { ItemsCount: 1 }, ColHeaderStore: { ItemsCount: 2 } };
    const intersection = { x: 0, y: 0, SubFunctionIdx: 0 };
    const previous = manager.FAppliedState;
    const previousCount = st.FRowCount;
    const previousLabel = label.textContent;
    const previousStore = st.FStatisticsStore;
    try {
      for (const [display, element] of [sum, share].entries()) click.set(element, () => {
        grid.FSelection = { ...intersection, SubFunctionIdx: display };
        grid.FSelectedEl = element;
        det.FCoords = intersection;
        det.FVersion = 2;
        manager.FState = manager.FAppliedState = { Status: 4, Version: 2 };
        st.FRowCount = 1;
        label.textContent = 'Кол-во строк данных: 1';
        st.FStatisticsStore = makeStore([{ data: { Name: 'Amount', HasSimpleStatistics: true, Min: 12, Mean: 12 } }]);
      });
      const path = { row_path: ['North', 'A'], col_path: ['Amount', 'Сумма'], fact: 'Amount', agg: 0 };
      for (const [id, display, address] of [
        ['sum', 0, { cell_path: { ...path, display: 0 } }],
        ['full-share', 1, { cell_path: { ...path, col_path: [...path.col_path, '% по горизонтали'], display: 1 } }],
        ['coordinates-share', 1, { cell: { row_index: 0, col_index: 1 } }],
      ]) {
        await t.test(id, async () => {
          controller.Node.data.node = viewsNode;
          controller.FController = viewsModel;
          const result = await runtime.runStudioOp(op, { ...readRequest, ...address, operation_id: id });
          assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
          assert.deepEqual(result.output.cell, { row_index: 0, col_index: display });
          assert.equal(result.output.row_count, 1);
          assert.equal(result.output.field_stats[0].values.Min, 12);
        });
      }
    } finally {
      delete grid.GetSelectionPos;
      delete grid.FSelection;
      delete grid.FSelectedEl;
      Object.assign(grid, pivot);
      controller.Node.data.node = viewsNode;
      controller.FController = viewsModel;
      delete det.FVersion;
      if (originalStatus !== undefined) det.FVersion = originalStatus;
      det.FCoords = originalCoords;
      base.FPivotDataSource = total;
      manager.FState = manager.FAppliedState = previous;
      st.FRowCount = previousCount;
      label.textContent = previousLabel;
      st.FStatisticsStore = previousStore;
      click.set(share, originalClick);
      click.set(sum, originalSumClick);
    }
  });
  const expectRefusal = async (overrides, code) => {
    const refused = await runtime.runStudioOp(op, { ...request, ...overrides });
    assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
    assert.equal(refused.error.code, code);
    assert.equal(refused.effect_possible, false);
    assert.equal(refused.cleanup_complete, true);
    assert.equal(controller.FController, graphModel);
    controller.Node.data.node = viewsNode;
    controller.FController = viewsModel;
  };
  await expectRefusal({ operation_id: 'offscreen', cell: { row_index: 0, col_index: 0 } }, 'CUBE_CELL_NOT_FOUND');
  const indicators = st.FConfigController.FStatIndicatorsConfig;
  st.FConfigController.FStatIndicatorsConfig = [0, 1, 2, 4, 8, 14, 16].map(Index => ({ Index, Visible: true }));
  const statuses = Array(17).fill(0);
  for (const id of [0, 1, 4, 7, 8, 9, 10, 11, 16]) statuses[id] = 3;
  amountExtra = { Statuses: statuses, UniqueCount: 0, Median: 0, HasHistogram: true, HasOrderStatistics: true };
  const partial = await runtime.runStudioOp(op, { ...request, operation_id: 'partial-statistics' });
  assert.equal(partial.status, 'SUCCEEDED', JSON.stringify(partial.error));
  assert.deepEqual(partial.output.field_stats[0].values, {
    histogram_available: false, box_plot_available: false, Min: 0, NullCount: 0,
  });
  assert.equal(partial.output.extract_unique, false);
  assert.equal(partial.output.order_statistics, false);
  statuses[8] = statuses[16] = 0;
  const computed = await runtime.runStudioOp(op, { ...request, operation_id: 'computed-statistics' });
  assert.equal(computed.status, 'SUCCEEDED', JSON.stringify(computed.error));
  assert.equal(computed.output.field_stats[0].values.UniqueCount, 0);
  assert.equal(computed.output.extract_unique, true);
  assert.equal(computed.output.order_statistics, true);
  st.FConfigController.FStatIndicatorsConfig = indicators;
  amountExtra = {};

  const configured = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-configure', action: 'configure', stats_in_rows: true,
  });
  assert.equal(configured.status, 'SUCCEEDED', JSON.stringify(configured.error));
  assert.equal(configured.output.stats_in_rows, true);
  const warmup = await runtime.runStudioOp(op, {
    ...request, operation_id: 'histogram-page-load', action: 'histogram', field: 'Amount', min: 5,
  });
  assert.equal(warmup.status, 'SUCCEEDED', JSON.stringify(warmup.error));
  assert.equal(histogramWaits, 3);
  assert.deepEqual(warmup.output.histogram.intervals.map(({ frequency }) => frequency), [1, 3]);
  bottomEditor = lowerBound;
  const chart = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-histogram', action: 'histogram',
    field: 'Amount', min: 12, max: 28, bins: 2, sort: 'frequency_desc', display: ['frequency', 'cumulative'],
  });
  assert.equal(chart.status, 'SUCCEEDED', JSON.stringify(chart.error));
  assert.equal(chart.output.histogram.min, 12);
  assert.equal(chart.output.histogram.max, 28);
  assert.equal(chart.output.histogram.bins, 2);
  assert.equal(chart.output.histogram.sort, 'frequency_desc');
  assert.deepEqual(chart.output.histogram.intervals.map(({ frequency, cumulative }) => [frequency, cumulative]),
    [[3, 4], [1, 1]]);
  assert.equal(sortReloads, 1);
  assert.equal(histogram.style.display, 'none');
  assert.equal(chart.output.stats_in_rows, true);
  assert.equal(chart.output.package_saved, false);

  await t.test('reveals clipped histogram buttons and restores the splitter after apply or cancel', async () => {
    const detailCmp = globals.Ext.getCmp(detailPanel.id);
    const hit = document.elementFromPoint;
    const originalRects = [detailPanel, histogram, apply, cancel].map(el => el.rect);
    const heights = [];
    const clicks = [];
    const viewportHeight = 1100;
    const resize = height => {
      detailPanel.rect = { ...detailPanel.rect, height };
      histogram.rect = { ...histogram.rect, bottom: 1097 };
      for (const button of [apply, cancel]) {
        const y = 1199 - (height - 150);
        button.rect = { ...button.rect, y, height: 26, bottom: y + 26 };
      }
    };
    globals.innerHeight = viewportHeight;
    document.elementFromPoint = (x, y) => {
      const el = hit(x, y);
      return (el === apply || el === cancel) && (y >= viewportHeight || y >= histogram.rect.bottom) ? null : el;
    };
    detailCmp.setHeight = height => {
      heights.push(height);
      resize(height);
    };
    const applyClick = click.get(apply);
    const cancelClick = click.get(cancel);
    click.set(apply, () => { clicks.push('apply'); applyClick(); });
    click.set(cancel, () => { clicks.push('cancel'); cancelClick(); });
    try {
      for (const cancelEdit of [false, true]) {
        resize(150);
        const operationId = cancelEdit ? 'clipped-histogram-cancel' : 'clipped-histogram-apply';
        const { browserTask } = op.prepare({
          ...request, operation_id: operationId, action: 'histogram', field: 'Amount', bins: cancelEdit ? 4 : 3,
        }, workspaceContext);
        const code = op.browserCode({ ...browserTask, operationId, deadline: Date.now() + 15000 });
        const receipt = await runInNewContext(code, {
          ...globals,
          page: {
            ...page,
            evaluate: (code, arg) => {
              if (cancelEdit && code.includes('"step":"detail_histogram_apply"')) throw Error('CUBE_HISTOGRAM_UNAVAILABLE');
              return page.evaluate(code, arg);
            },
          },
        });
        assert.equal(receipt.status, cancelEdit ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(receipt.error));
        assert.equal(receipt.cleanup_complete, true);
        if (!cancelEdit) {
          assert.equal(receipt.output.histogram.bins, 3);
          assert.equal(receipt.output.splitter_height, 150);
        }
        assert.deepEqual(heights.splice(0), [326, 150]);
        assert.deepEqual(clicks.splice(0), [cancelEdit ? 'cancel' : 'apply']);
        assert.equal(histogram.style.display, 'none');
      }
    } finally {
      delete globals.innerHeight;
      delete detailCmp.setHeight;
      document.elementFromPoint = hit;
      [detailPanel, histogram, apply, cancel].forEach((el, i) => { el.rect = originalRects[i]; });
      click.set(apply, applyClick);
      click.set(cancel, cancelClick);
    }
    controller.Node.data.node = viewsNode;
    controller.FController = viewsModel;
  });

  const columnsAgain = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-configure-columns', action: 'configure', stats_in_rows: false,
  });
  assert.equal(columnsAgain.status, 'SUCCEEDED', JSON.stringify(columnsAgain.error));
  assert.equal(columnsAgain.output.stats_in_rows, false);

  for (const name of ['extract_unique', 'order_statistics']) {
    await expectRefusal({ operation_id: 'disabled-' + name, action: 'configure', [name]: true },
      'CUBE_DETAIL_CONTROL_UNAVAILABLE');
  }
  await expectRefusal({ operation_id: 'missing-height-control', action: 'configure', splitter_height: 80 },
    'CUBE_DETAIL_CONTROL_UNAVAILABLE');
  await expectRefusal({ operation_id: 'missing-field', action: 'configure', fields: ['Unknown'] },
    'CUBE_FIELD_UNAVAILABLE');
  assert.deepEqual(selectorClicks, []);
  await expectRefusal({ operation_id: 'invalid-histogram', action: 'histogram', field: 'Amount', include_null: true },
    'CUBE_HISTOGRAM_UNAVAILABLE');
  assert.equal(histogram.style.display, 'none');

  bins = '';
  await expectRefusal({ operation_id: 'empty-bins', action: 'histogram', field: 'Amount' },
    'CUBE_HISTOGRAM_UNAVAILABLE');
  bins = 2;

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
  selectorMaskRoot = views;
  const tuned = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-tune', action: 'configure', fields: ['Amount'], statistics: [14],
  });
  assert.equal(tuned.status, 'SUCCEEDED', JSON.stringify(tuned.error));
  assert.equal(selectorBlockerWaits, 2, 'The foreign mask and dialog each block the selector');
  assert.deepEqual(selectorClicks, ['V', 2, 4], 'Each changed checkbox receives exactly one click');
  assert.deepEqual(tuned.output.fields, ['Amount']);
  assert.deepEqual(tuned.output.statistics, [14]);
  assert.equal(tuned.output.package_saved, false);

  selectorClicks.length = 0;
  const replaced = await runtime.runStudioOp(op, {
    ...request, operation_id: 'replace-only-field', action: 'configure', fields: ['Hidden'],
  });
  assert.equal(replaced.status, 'SUCCEEDED', JSON.stringify(replaced.error));
  assert.deepEqual(replaced.output.fields, ['Hidden']);
  assert.deepEqual(selectorClicks, ['Hidden', 'Amount']);

  // Studio 7.4.2 masks the nested EmbeddedStatView when the records selector opens.
  selectorMaskRoot = embedded;
  selectorBlockers.push(
    () => addElement(document.body, 'div', { className: 'x-menu' }),
    () => addElement(detailPanel, 'div', { className: 'bg-mask-message' }),
  );
  selectorClicks.length = 0;
  selectorApplies.length = 0;
  selectorBlockerWaits = 0;
  const embeddedTuned = await runtime.runStudioOp(op, {
    ...request, operation_id: 'detail-tune-embedded', action: 'configure', fields: ['Amount'], statistics: [2, 14],
  });
  assert.equal(embeddedTuned.status, 'SUCCEEDED', JSON.stringify(embeddedTuned.error));
  assert.equal(selectorBlockerWaits, 2, 'The foreign menu and panel mask each block the selector');
  assert.deepEqual(selectorClicks, ['Amount', 'Hidden', 2]);
  assert.deepEqual(selectorApplies, ['Name', 'Index']);
  assert.deepEqual(embeddedTuned.output.fields, ['Amount']);
  assert.deepEqual(embeddedTuned.output.statistics, [2, 14]);

  useStudioSelection = true;
  grid.FCurrentSelectedCell = undefined;
  delete cell.attrs['aria-selected'];
  // The pivot selects the scrolled cell while the detail view still holds the previous rows.
  det.FCoords = { x: 2, y: 2 };
  sliceRows = 3;
  const nativeRead = await runtime.runStudioOp(op, { ...request, operation_id: 'studio-742-selection' });
  assert.equal(nativeRead.status, 'SUCCEEDED', JSON.stringify(nativeRead.error));
  assert.deepEqual(nativeRead.output.cell, request.cell);
  assert.equal(nativeRead.output.row_count, 3, 'Wait for detail coordinates before reading statistics');

  await t.test('returns an ambiguous browser receipt when remember fails after a change', async () => {
    const operationId = 'detail-remember-refused';
    const { browserTask } = op.prepare({
      ...request, operation_id: operationId, action: 'configure', stats_in_rows: true,
    }, workspaceContext);
    const code = op.browserCode({ ...browserTask, operationId, deadline: Date.now() + 15000 });
    const receipt = await runInNewContext(code, {
      ...globals,
      page: {
        ...page,
        evaluate: (code, arg) => code.includes('"step":"remember"') ? false : page.evaluate(code, arg),
      },
    });
    assert.equal(rows.classList.contains('x-hidden-offsets'), false);
    assert.equal(receipt.status, 'AMBIGUOUS');
    assert.equal(receipt.error.code, 'CUBE_RESULT_UNCONFIRMED');
  });

  await t.test('allows a paused pivot during mode and records selection while blocking foreign masks', async () => {
    controller.Node.data.node = viewsNode;
    controller.FController = viewsModel;
    const pivot = addElement(cube, 'div', {
      tid: cubeTid + ';cmpPivotGrid', className: 'bg-viewers-cube-monochrome x-item-disabled',
    });
    addElement(pivot, 'div', { className: 'x-mask x-border-box' });
    base.FCachedCubeView = { FSuspendUpdate: true };
    const mode = addElement(cube, 'button', { tid: cubeTid + ';btnDetailingType' });
    const menu = addElement(document.body, 'div', { className: 'x-menu' });
    menu.style.display = 'none';
    const statisticsMode = addElement(menu, 'button', { tid: cubeTid + ';dtStatistics' });
    for (const element of [mode, statisticsMode]) {
      element.rect = { x: 100 + 50 * controls.length, y: 120, width: 30, height: 15 };
      controls.push(element);
    }
    const foreignMask = () => addElement(cube, 'div', { className: 'x-mask-msg' });
    click.set(mode, () => {
      menu.style.display = 'block';
      activeSelectorBlocker = foreignMask();
    });
    click.set(statisticsMode, () => {
      menu.style.display = 'none';
      det.FDetailingType = 2;
    });
    det.FDetailingType = 1;
    selectorBlockers.push(foreignMask);
    selectorBlockerWaits = 0;
    selectorClicks.length = 0;
    try {
      const paused = await runtime.runStudioOp(op, {
        ...request, operation_id: 'detail-paused-pivot', action: 'configure', fields: ['Amount', 'V'],
      });
      assert.equal(paused.status, 'SUCCEEDED', JSON.stringify(paused.error));
      assert.equal(det.FDetailingType, 2);
      assert.deepEqual(selectorClicks, ['V']);
      assert.deepEqual(paused.output.fields, ['Amount', 'V']);
      assert.equal(selectorBlockerWaits, 2, 'The foreign mask blocks both the mode menu and the records selector');
    } finally {
      pivot.remove();
      menu.remove();
    }
  });

  await t.test('reads the discrete <Null> bin and rejects invalid negative indices', async () => {
    const kind = { data: { Name: 'Kind', DataType: 'String' } };
    const kindLabel = addElement(columns, 'span', { tid: statTid + ';grdStatisticsInColumns;colDisplayName_Kind' });
    kindLabel.rect = { x: 100 + 50 * controls.length, y: 120, width: 30, height: 15 };
    controls.push(kindLabel);
    click.set(kindLabel, () => { selected.splice(0, 1, kind); });
    fieldStore = st.FStatisticsStore = makeStore([kind]);
    ['Index', 'Mark', 'CountOf', 'Percentage'].forEach((key, index) => {
      histogramColumns[index].dataIndex = key;
    });
    const discreteBins = [
      { Index: -1, Mark: '<Null>', IsNull: true, CountOf: 1, Weight: 0.5, Percentage: 25 },
      { Index: 0, Mark: 'X', IsNull: false, CountOf: 2, Percentage: 50 },
      { Index: 1, Mark: 'Y', IsNull: false, CountOf: 1, Percentage: 25 },
    ];
    let includeNull = false;
    addElement(histogram, 'div', { tid: statTid + ';pnlSideHistogram;chkIncludeNullValue', ext: {
      getValue: () => includeNull,
      setValue: value => {
        includeNull = value;
        apply.style.display = 'block';
      },
    } });
    click.set(apply, () => {
      assert.equal(includeNull, true);
      records.splice(0, records.length, ...discreteBins.map(data => ({ get: key => data[key] })));
      apply.style.display = 'none';
    });
    const discrete = {
      ...request, action: 'histogram', field: 'Kind', include_null: true,
      display: ['frequency', 'percentage', 'cumulative'],
    };
    const receipt = await runtime.runStudioOp(op, { ...discrete, operation_id: 'histogram-null-bin' });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
    assert.deepEqual(receipt.output.histogram.display, discrete.display);
    assert.deepEqual(receipt.output.histogram.intervals, [
      { index: -1, mark: '<Null>', frequency: 1, percentage: 25, cumulative: 1 },
      { index: 0, mark: 'X', frequency: 2, percentage: 50, cumulative: 3 },
      { index: 1, mark: 'Y', frequency: 1, percentage: 25, cumulative: 4 },
    ]);
    assert.equal(histogram.style.display, 'none');

    for (const [operation_id, row, invalidIndex] of [
      ['histogram-negative-ordinary-bin', discreteBins[1], -1],
      ['histogram-negative-null-bin', discreteBins[0], -2],
    ]) {
      const originalIndex = row.Index;
      row.Index = invalidIndex;
      includeNull = false;
      controller.Node.data.node = viewsNode;
      controller.FController = viewsModel;
      const refused = await makeRuntime().runStudioOp(op, { ...discrete, operation_id });
      row.Index = originalIndex;
      assert.equal(refused.status, 'AMBIGUOUS', JSON.stringify(refused.error));
      assert.equal(refused.error.code, 'CUBE_RESULT_UNCONFIRMED');
      assert.match(refused.error.message, /stage=detail_histogram_read/);
      assert.equal(refused.cleanup_complete, true);
      assert.equal(histogram.style.display, 'none');
    }
  });
});

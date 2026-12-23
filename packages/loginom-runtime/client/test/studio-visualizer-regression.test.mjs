import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {actionReply} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const portGuid = '11111111-1111-1111-1111-111111111111';
const viewGuid = '22222222-2222-2222-2222-222222222222';
const neighborGuid = '33333333-3333-3333-3333-333333333333';
const request = {document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'node-1', action: 'read'};

export function modelFixture({
  kind = 'linear', trained = true, existing = true, readOnly = false, attribute = 'X'.repeat(12), setup,
  loseReply = false, blockReturn = false, smallTree = false, refreshDelay = 0, sameMetrics = false,
  nestedFinalIcon = false, regressionSteps,
} = {}) {
  const ui = createStudioFixture({readOnly});
  const tool = kind === 'roc' ? 'dock_visualizer_binary_classification' : 'dock_visualizer_regression';
  const baseName = {linear: 'LinRegressReportView', logistic: 'LogRegressReportView', roc: 'ROCView'}[kind];
  const icon = 'bg-vendor-icon-' + baseName.toLowerCase();
  const {document, controller, workflow, addElement, globals, workspaceContext, page, makeStore} = ui;
  const prefix = 'MF;TF-1', viewsTid = prefix + ';ViewsForm';
  const handlers = new Map(), clicks = [], mutations = [];
  let x = 200, y = 40;
  const onClick = (el, handler) => {
    el.rect = {x, y, width: 15, height: 15};
    x += 21;
    if (x > 1100) { x = 200; y += 25; }
    handlers.set(el, handler);
    return el;
  };
  const dom = el => ({el: {dom: el}});
  const scenario = controller.FController;
  const canvas = addElement(document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  const drawing = addElement(canvas, 'div', {tid: prefix + ';Graph;Target'});
  const node = {FGuid: request.node_id, data: {Status: trained ? 4 : 2}, FCell: {},
    FIconCls: kind === 'linear' ? 'bg-vendor-icon-linregression' : 'bg-vendor-icon-logregression'};
  scenario.FDiagram = {FNodes: {FCollection: [node]}, FmxGraph: {
    container: canvas, getSelectionCells: () => [node.FCell],
    view: {getState: () => ({shape: {node: drawing}})},
  }};
  const launch = addElement(drawing, 'button', {tid: prefix + ';Graph;Target;Visualizers'});
  const tree = {ParentNode: workflow};
  const root = addElement(document.body, 'div', {tid: viewsTid});
  const panel = dom(addElement(root, 'div', {tid: viewsTid + ';cntPorts;' + portGuid}));
  const card = addElement(panel.el.dom, 'div', {tid: viewsTid + ';ViewerCard-2'});
  const add = addElement(panel.el.dom, 'button', {tid: viewsTid + ';ViewerAddCard-2'});
  const treeEl = addElement(root, 'div', {tid: viewsTid + ';pnlVendors'});
  const vendorEl = addElement(treeEl, 'div', {className: icon});
  const wrongVendorEl = addElement(treeEl, 'div', {className: 'bg-vendor-icon-other'});
  onClick(wrongVendorEl, () => assert.fail('wrong vendor'));
  const report = addElement(root, 'div', {tid: viewsTid + ';' + baseName});
  const Vendor = {[baseName + 'Vendor']: class {}}[baseName + 'Vendor'];
  const Base = {[baseName]: class {}}[baseName];
  const base = Object.assign(new Base(), {FStatus: trained ? 4 : 2, FView: dom(report), Items: {}});
  const desc = {Vendor: new Vendor(), PortPanel: panel, ViewerCard: {FView: dom(card)}, BaseView: base};
  class ViewsForm {}
  const neighbor = {Vendor: {}, PortPanel: panel};
  let selected = [];
  const views = Object.assign(new ViewsForm(), {
    FView: dom(root), FModelNode: node.data, FCardsContextMenu: {},
    FViewDescList: {[neighborGuid]: neighbor, ...(existing ? {[viewGuid]: desc} : {})},
    FPortList: {[portGuid]: {Type: 1, Panel: panel}},
    Items: {pnlVendors: {...dom(treeEl), getSelectionModel: () => ({getSelection: () => selected})}},
  });
  const control = (id, properties = {}, parent = report) => {
    const el = addElement(parent, 'div', {tid: report.getAttribute('data-tid') + ';' + id});
    return base.Items[id] = Object.assign(properties, dom(el));
  };
  const combo = (id, options, valueField, init, selected = () => {}) => {
    const records = options.map(data => ({data}));
    let value = init;
    return control(id, {
      valueField, getStore: () => makeStore(records), getValue: () => value,
      setValue: next => { mutations.push([id, 'setValue', next]); value = next; },
      fireEvent: (event, cmp, row) => {
        mutations.push([id, event]);
        if (event === 'select') selected(row);
      },
      getSelection: () => records.find(row => row.data[valueField] === value),
    });
  };
  const grid = (id, rows, cols = {}) => {
    const values = () => (typeof rows === 'function' ? rows() : rows).map(data => ({data}));
    return control(id, {
      getStore: () => makeStore(values()),
      getVisibleColumns: () => Object.entries(cols).map(([itemId, dataIndex]) => ({itemId, dataIndex})),
    });
  };
  const toggle = (id, pressed, notify = () => {}) => {
    const cmp = control(id, {pressed});
    onClick(cmp.el.dom, () => { cmp.pressed = !cmp.pressed; notify(cmp.pressed); });
    return cmp;
  };
  const crumbTid = prefix + ';scenario-crumb';
  const crumb = addElement(document.body, 'button', {tid: crumbTid, ext: {_node: {data: {node: workflow}}}});
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path = [{tid: crumbTid}];
  onClick(crumb, () => {
    if (blockReturn) throw Error('Scenario navigation interrupted');
    controller.FController = scenario;
    controller.Node.data.node = workflow;
    views.FActiveViewGuid = null;
  });
  onClick(launch, () => { controller.FController = views; controller.Node.data.node = tree; });
  onClick(vendorEl, () => { selected = [{data: {vendor: desc.Vendor}}]; });
  onClick(add, () => {
    assert.equal(selected[0]?.data.vendor, desc.Vendor);
    views.FViewDescList[viewGuid] = desc;
  });
  onClick(card, ({clickCount}) => { assert.equal(clickCount, 2); views.FActiveViewGuid = viewGuid; });
  page.mouse = {click(x, y, options) {
    const target = document.elementFromPoint(x, y);
    const handler = handlers.get(target);
    assert.ok(handler, 'A verified control is clicked');
    clicks.push(target.getAttribute('data-tid') ?? target.className);
    handler(options);
  }};
  let time = Date.now();
  page.waitForTimeout = async ms => { time += ms; };
  const clock = class extends Date { static now() { return time; } };
  globals.Date = clock;
  page.evaluate = async code => structuredClone(await runInNewContext(code, globals));
  const runtime = createActionRuntime({
    ...workspaceContext, now: () => time, pinned: {actions: new Map(), selectors: new Map()},
    execute: async code => {
      if (code.includes('function workspaceUiCapability(')) {
        return {
          status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1',
          operation_id: code.match(/"operation_id":"([^"]+)"/)?.[1],
          phase: 'observed', effect_possible: false, error: null, trace: [],
          output: {
            authenticated: true, origin: globals.location.origin, loginom_build: globals.bg.app.Version,
            workflow_ref: workspaceContext.studioWorkspace.metadata.workflowRef,
            ui: {elements: []}, nodes: [], links: [],
          },
        };
      }
      const result = structuredClone(await runInNewContext(code, {Date: clock})(page));
      if (loseReply && result.status === 'SUCCEEDED'
        && result.action_key === 'visualizer.regression') {
        loseReply = false;
        throw Error('Visualizer reply lost');
      }
      return result;
    },
  });

  const coefficientTree = (data, {collapsed = false, filtered = true, hideZeros = false} = {}) => {
    const node = (data, expanded = true) => ({
      data: {visible: !(hideZeros && data.FeatureIndex >= 2), ...data},
      childNodes: [], isExpanded: () => expanded,
    });
    const root = node({});
    const rows = data.map(row => node(row, row.text !== 'Category' || !collapsed));
    const category = rows.find(row => row.data.text === 'Category');
    for (const row of rows) {
      const parent = row.data.FeatureIndex === 2 || row.data.FeatureIndex === 3 ? (category ?? root) : root;
      row.parentNode = parent;
      parent.childNodes.push(row);
    }
    if (smallTree && filtered) {
      const excluded = node({text: 'Filtered record', visible: false});
      excluded.parentNode = root;
      root.childNodes.push(excluded);
      rows.push(excluded);
    }
    const visibleRows = rows.filter(row => row.data.visible && row.parentNode.isExpanded());
    const store = makeStore(rows, {visibleRows, filtered, totalCount: rows.length});
    root.getTreeStore = () => store;
    return Object.assign(store, {getRoot: () => root, getRange: () => visibleRows});
  };
  const state = {collapsed: false, filtered: true};
  if (setup) setup({ui, base, report, control, grid, combo, toggle, onClick, coefficientTree});
  else {
    let modelIndex = 0, selectedIndex = 0, dataIndex = 0, order, updateAt = 0;
    const finalIndex = kind === 'logistic' ? 6 : 1;
    const steps = regressionSteps ?? [{Index: 0, text: 'Start', Percent: 30, FactorChanged: 1, Factors: 1},
      {Index: finalIndex, text: 'Final', Percent: 90, FactorChanged: -1, Factors: 2}];
    const records = trained ? steps.map(data => ({data})) : [];
    const modelSteps = control('trpSteps', {getStore: () => makeStore(records)});
    const loading = () => time < updateAt;
    page.waitForTimeout = async ms => {
      time += ms;
      if (!loading()) dataIndex = modelIndex;
    };
    const select = index => {
      selectedIndex = modelIndex = index;
      updateAt = time + refreshDelay;
      if (!loading()) dataIndex = index;
    };
    const model = combo('cbxSelectedModel', trained ? steps.map(({Index}) => ({
      Value: Index, DisplayText: String(Index),
    })) : [], 'Value', trained ? 0 : null, row => select(row.data.Value));
    const limit = kind === 'logistic' ? 5 : 7;
    const criterion = combo('cbxStatParam', Array.from({length: limit}, (_, Value) => ({Value})), 'Value', 0);
    const modelInfo = grid('grdModelInfo', () => trained ? Array.from({length: 13}, (_, n) =>
      ({Name: 'Metric ' + n, Value: 100 + n + (sameMetrics ? 0 : dataIndex)})) : []);
    const events = grid('grdEventInfo', trained && kind === 'logistic'
      ? [{Value: 'Yes', IsEvent: true, Percent: 50, RefCounts: 11}] : []);
    for (const cmp of [modelInfo, events, modelSteps]) {
      cmp.isLoading = loading;
    }
    const infoPanel = control('cntModelInfo');
    infoPanel.el.dom.appendChild(model.el.dom);
    const criterionColumn = control('colStatParam', {}, modelSteps.el.dom);
    criterionColumn.el.dom.appendChild(criterion.el.dom);
    const stepRows = records.map((record, index) => {
      const el = addElement(modelSteps.el.dom, 'div', {
        className: index === records.length - 1 && !nestedFinalIcon ? 'bg-regress-final' : 'x-grid-item',
      });
      if (nestedFinalIcon && index === records.length - 1) {
        addElement(el, 'span', {className: 'bg-regress-final'});
      }
      el.querySelector = selector => el.querySelectorAll(selector)[0] ?? null;
      if (index) {
        addElement(el, 'span', {className: 'x-progress-text-back', text: '90%'});
        addElement(el, 'span', {className: 'x-progress-text-front', text: '90%'});
      }
      return onClick(el, () => {
        model.setValue(record.data.Index);
        select(record.data.Index);
      });
    });
    modelSteps.getView = () => ({
      getNode: row => stepRows[records.indexOf(row)],
      getRecord: el => records[stepRows.indexOf(el)],
    });
    modelSteps.getSelectionModel = () => ({getSelection: () => records.filter(row => row.data.Index === selectedIndex)});
    const showZeros = toggle('btnShowZeroValues', false);
    const visibility = (controls, shown) => {
      for (const cmp of controls) cmp.el.dom.style.display = shown ? '' : 'none';
    };
    toggle('btnShowModelInfo', true, shown => visibility([infoPanel, model], shown));
    toggle('btnShowModelSteps', false, shown => visibility([modelSteps, criterionColumn, criterion], shown));
    visibility([modelSteps, criterionColumn, criterion], false);
    const table = toggle('btnTableView', false, value => { treeView.pressed = !value; });
    const treeView = toggle('btnTreeView', true, value => { table.pressed = !value; });

    const stat = kind === 'linear' ? 'TStat' : 'WaldStat';
    const coefficients = control('trpReport', {isLoading: loading});
    coefficients.getStore = () => {
      const rows = trained ? Array.from({length: smallTree ? 5 : 56}, (_, n) => ({
        text: smallTree && n === 1 ? 'Category' : 'Coefficient ' + n,
        Attribute: attribute, FactorIndex: n - 1, FeatureIndex: n,
        Coefficient: smallTree && n >= 2 ? 0 : n + dataIndex,
        [stat]: n ? Infinity : 0,
      })) : [];
      if (order === 'DESC') rows.reverse();
      return coefficientTree(rows, {
        ...state, hideZeros: smallTree && !showZeros.pressed,
      });
    };
    const cols = [{itemId: 'colRepCoefficient', dataIndex: 'Coefficient', sort: direction => { order = direction; },
      getSortState: () => order}, {itemId: 'colRepWaldStat', dataIndex: stat}];
    coefficients.getVisibleColumns = () => cols;
  }
  let operation = 0;
  return {clicks, mutations, state, document, desc, neighbor, views, controller, scenario, page, runtime,
    run(options = {}) {
      return runtime.runStudioOp(findStudioOp(tool), {...request, operation_id: 'model-' + ++operation, ...options});
    },
    async verify(options = {}) {
      const op = findStudioOp(tool);
      const parameters = {...request, operation_id: 'model-1', ...options};
      const {browserTask} = op.prepare(parameters, {studioWorkspace: workspaceContext.studioWorkspace});
      const code = op.verifyCode({...browserTask, operationId: parameters.operation_id, deadline: time + 5000});
      return runInNewContext(code, {Date: clock})(page);
    },
  };
}

function succeeded(result) {
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual([result.output.package_saved, result.output.save, result.output.save_as, result.output.wizard],
    [false, 0, 0, 0]);
  return result.output;
}

function unrenderStep(trpSteps, index) {
  const view = trpSteps.getView();
  trpSteps.getView = () => ({
    ...view,
    getNode: row => row.data.Index === index ? null : view.getNode(row),
  });
}

if (import.meta.main) {
  test('recovers a lost configuration reply on the original scenario without further clicks', async () => {
    const ui = modelFixture({loseReply: true});
    const options = {action: 'configure', show_zero_values: true};
    assert.equal((await ui.run(options)).status, 'AMBIGUOUS');
    const clicks = [...ui.clicks];
    const inspection = await ui.runtime.inspect({operationId: 'model-1'});
    assert.equal(inspection.output.state, 'resolved');
    const result = inspection.output.outcome;
    assert.equal(succeeded(result).report.show_zero_values, true);
    assert.equal(result.phase, 'verified');
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(await ui.verify(options), result);
    await assert.rejects(() => ui.verify({...options, operation_id: 'foreign'}), /proof/i);
    ui.controller.FController = Object.assign(new ui.scenario.constructor(), ui.scenario);
    await assert.rejects(() => ui.verify(options), /proof/i);
    assert.deepEqual(ui.clicks, clicks);
  });

  test('inspects live settings after losing a configuration reply on an open report', async () => {
    const ui = modelFixture({loseReply: true});
    const options = {action: 'configure', return_to_scenario: false, show_zero_values: true};
    assert.equal((await ui.run(options)).status, 'AMBIGUOUS');
    assert.equal(ui.controller.FController, ui.views);
    const {btnShowZeroValues} = ui.desc.BaseView.Items;
    const {x, y} = btnShowZeroValues.el.dom.rect;
    assert.equal(btnShowZeroValues.pressed, true);

    await ui.page.mouse.click(x, y);
    assert.equal(btnShowZeroValues.pressed, false);
    const changedClicks = [...ui.clicks];
    const pending = await ui.runtime.inspect({operationId: 'model-1'});
    assert.deepEqual(ui.clicks, changedClicks);
    assert.equal(pending.output.state, 'pending');

    await ui.page.mouse.click(x, y);
    const restoredClicks = [...ui.clicks];
    const resolved = await ui.runtime.inspect({operationId: 'model-1'});
    assert.equal(resolved.output.state, 'resolved');
    assert.equal(succeeded(resolved.output.outcome).report.show_zero_values, true);
    assert.deepEqual(ui.clicks, restoredClicks);
  });

  test('verifies an open report after a snapshot timeout without reapplying settings', async () => {
    const ui = modelFixture({blockReturn: true});
    const options = {action: 'configure', return_to_scenario: false, show_zero_values: true};
    const {grdModelInfo, btnShowZeroValues} = ui.desc.BaseView.Items;
    const getStore = grdModelInfo.getStore;
    grdModelInfo.getStore = () => null;
    assert.equal((await ui.run(options)).status, 'AMBIGUOUS');
    assert.equal(ui.controller.FController, ui.views);
    grdModelInfo.getStore = getStore;
    const clicks = [...ui.clicks];
    const result = await ui.verify(options);
    assert.equal(succeeded(result).report.show_zero_values, true);
    assert.equal(result.phase, 'verified');
    assert.equal(result.cleanup_complete, true);
    btnShowZeroValues.pressed = false;
    await assert.rejects(() => ui.verify(options), /timed out/i);
    assert.deepEqual(ui.clicks, clicks);
  });

  test('Dock exposes the full regression report separately from VIEW-09',()=>{
    const op = findStudioOp('dock_visualizer_regression');
    assert.equal(op?.action.action_key, 'visualizer.regression');
    assert.ok(op.enabled({userProfile:true}));
    assert.ok(Buffer.byteLength(op.tool.description) <= 1024);
  });

  test('reads the final marker from a nested step icon', async () => {
    const fixture = modelFixture({nestedFinalIcon: true});
    const {report} = succeeded(await fixture.run({action: 'configure', show_model_steps: true}));
    assert.deepEqual(report.steps.map(step => step.final), [false, true]);
  });

  test('reads the final marker from the step record or row class when steps are hidden', async () => {
    const fixture = modelFixture();
    const steps = fixture.desc.BaseView.Items.trpSteps;
    const [, final] = steps.getStore().getData().items;
    final.data.iconCls = 'x-tree-icon bg-regress-final';
    steps.getView = () => ({getNode: () => null});
    const readMarkers = async () => succeeded(await fixture.run()).report.steps.map(step => step.final);
    assert.deepEqual(await readMarkers(), [null, true]);

    delete final.data.iconCls;
    steps.getView = () => ({getNode: () => null, getRowClass: row => row === final ? 'bg-regress-final' : ''});
    assert.deepEqual(await readMarkers(), [false, true]);
  });

  for (const stepCount of [2, 100]) {
    test(`MLV-169 coefficient pages and ${stepCount} steps with Factors fit the MCP budget`, async t => {
      const longFactors = Array.from({length: 40}, (_, index) => index - 3);
      const regressionSteps = Array.from({length: stepCount}, (_, Index) => ({
        Index, text: 'Step ' + Index, Percent: 90, FactorChanged: -1,
        Factors: Index === 0 ? [-1, 3] : Index === 1 ? 2 : longFactors.slice(0, Index % 41),
      }));
      const fixture = modelFixture({kind: 'logistic', attribute: 'Признак "X" '.repeat(17), regressionSteps});
      const featureIndices = [];
      let pages = 0;
      let maxReceiptBytes = 0;
      let maxWireBytes = 0;
      let truncated;
      do {
        pages++;
        const outcome = await fixture.run({max_rows: 56, row_offset: featureIndices.length});
        const {report} = succeeded(outcome);
        assert.equal(report.steps_total, stepCount);
        assert.equal(report.steps.length, stepCount);
        for (const [index, {Factors}] of report.steps.entries()) {
          const expected = regressionSteps[index].Factors;
          assert.deepEqual(Factors, Array.isArray(expected) ? expected.slice(0, 32) : expected);
        }

        const receiptBytes = previewWireSize(outcome) + Buffer.byteLength(JSON.stringify(outcome));
        assert.ok(receiptBytes <= USER_PREVIEW_WIRE_BUDGET - 1000, `Receipt: ${receiptBytes} bytes`);
        maxReceiptBytes = Math.max(maxReceiptBytes, receiptBytes);
        const result = compactActionResult(outcome);
        const reply = {...actionReply(result, {userProfile: true}), structuredContent: result};
        const delivered = boundedUserToolReply(reply, {tool: 'dock_visualizer_regression'});
        assert.notEqual(delivered.isError, true, delivered.isError ? delivered.content[0].text : undefined);
        const wireBytes = Buffer.byteLength(JSON.stringify(delivered));
        assert.ok(wireBytes <= USER_PREVIEW_WIRE_BUDGET, `MCP reply: ${wireBytes} bytes`);
        maxWireBytes = Math.max(maxWireBytes, wireBytes);

        const page = delivered.structuredContent.output.report.coefficients;
        assert.equal(page.row_offset, featureIndices.length);
        assert.equal(page.total_rows, 56);
        assert.ok(page.rows.length > 0);
        featureIndices.push(...page.rows.map(row => row.FeatureIndex));
        truncated = page.truncated;
        assert.equal(truncated, featureIndices.length < page.total_rows);
      } while (truncated);
      assert.ok(pages > 1);
      assert.deepEqual(featureIndices, Array.from({length: 56}, (_, index) => index));
      t.diagnostic(`Largest receipt: ${maxReceiptBytes} bytes. Largest MCP reply: ${maxWireBytes} bytes.`);
    });
  }

  test('keeps empty coefficient statistics null with and without rendered cells', async () => {
    const zero = {Coefficient: 0, StdErr: 0, TStat: 0, PValue: 0, OddsRatio: 0, OddsLowerBound: 0, OddsUpperBound: 0};
    const keys = Object.keys(zero);
    const fixture = modelFixture({setup({ui, report, grid, combo, control, coefficientTree}) {
      combo('cbxSelectedModel', [{Index: 0}], 'Index', 0);
      combo('cbxStatParam', [{Value: 0}], 'Value', 0);
      grid('trpSteps', []);
      grid('grdModelInfo', [{Name: 'Metric', Value: 1}]);
      const rows = [
        {text: 'Virtual', IsNull: true, ...zero, OddsUpperBound: Infinity},
        {text: 'Empty', IsNull: true, ...zero},
        {text: 'Zero', IsNull: false, ...zero, OddsLowerBound: -Infinity, OddsUpperBound: Infinity},
        {text: 'Empty cell', IsNull: false, ...zero},
      ];
      const coefficients = control('trpReport', {
        getStore: () => coefficientTree(rows),
        getVisibleColumns: () => [
          {itemId: 'colRepNode', dataIndex: 'text'}, {itemId: 'colRepCoefficient', dataIndex: 'Coefficient'},
          {itemId: 'colRepWaldStat', dataIndex: 'TStat'},
        ],
      });
      const empty = ui.addElement(report, 'span', {className: 'bg-cell-null-value'});
      const label = ui.addElement(report, 'span', {text: 'Empty'});
      coefficients.getView = () => ({getCell({data}, {dataIndex}) {
        if (data.text === 'Empty') return dataIndex === 'text' ? label : empty;
        if (data.text === 'Empty cell' && dataIndex === 'Coefficient') return empty;
        return null;
      }});
    }});

    const {report} = succeeded(await fixture.run());
    const [virtual, empty, numeric, renderedEmpty] = report.coefficients.rows;
    for (const row of [virtual, empty]) assert.deepEqual(keys.map(key => row[key]), Array(keys.length).fill(null), row.text);
    assert.deepEqual(virtual.rendered, {});
    assert.deepEqual(empty.rendered, {text: 'Empty', Coefficient: null, TStat: null});
    assert.equal(empty.text, 'Empty');
    assert.deepEqual(keys.map(key => numeric[key]), [0, 0, 0, 0, 0, '−∞', '∞']);
    assert.equal(renderedEmpty.Coefficient, null);
    assert.equal(renderedEmpty.TStat, 0);
  });

  for (const [kind, statistic, codes] of [['linear', 'TStat', 7], ['logistic', 'WaldStat', 5]]) {
    test(kind + ' waits for an active report to finish loading', async () => {
      const fixture = modelFixture({kind});
      let polls = 0;
      Object.defineProperty(fixture.desc.BaseView, 'FStatus', {get: () => ++polls <= 2 ? 2 : 4});
      const outcome = await fixture.run({allow_untrained: true});
      assert.equal(succeeded(outcome).trained, true);
    });

    test(kind + ' creates the right card and reads a long coefficient window', async () => {
      const fixture = modelFixture({kind, existing: false});
      const missing = await fixture.run();
      assert.equal(missing.error.code, 'VISUALIZER_CARD_REQUIRED');
      const created = succeeded(await fixture.run({create_if_missing: true, max_rows: 55}));
      assert.equal(created.created, true);
      assert.equal(created.report.coefficients.statistic, statistic);
      assert.equal(created.report.coefficients.total_rows, 56);
      assert.equal(created.report.coefficients.rows.length, 55);
      assert.equal(created.report.coefficients.truncated, true);
      assert.equal(created.report.coefficients.rows[0][statistic], 0);
      assert.equal(created.report.coefficients.rows[1][statistic], '∞');
      assert.ok(previewWireSize(created) < USER_PREVIEW_WIRE_BUDGET);
      assert.equal(created.report.model_info.length, 13);
      assert.equal(created.report.event_info.length, kind === 'logistic' ? 1 : 0);
      assert.equal(created.report.steps[1].final, true);
      assert.equal(created.report.steps[1].progress_text, '90%');
      assert.equal(fixture.views.FViewDescList[neighborGuid], fixture.neighbor);
      assert.equal(fixture.controller.FController, fixture.scenario);
      const last = succeeded(await fixture.run({view_guid: created.view_guid, row_offset: 55}));
      assert.equal(last.report.coefficients.rows[0].FeatureIndex, 55);
      assert.equal(last.report.coefficients.truncated, false);
    });

    test(kind + ' verifies criteria, step selection and report layout', async () => {
      const fixture = modelFixture({kind});
      for (let criterion = 0; criterion < codes; criterion++) {
        const result = succeeded(await fixture.run({action: 'configure', criterion}));
        assert.equal(result.report.criterion_code, criterion);
        assert.equal(result.report.criteria.length, codes);
      }
      const result = succeeded(await fixture.run({
        action: 'configure', model_index: kind === 'logistic' ? 6 : 1, layout: 'table', show_model_info: false,
        show_model_steps: true, show_zero_values: true, sort: {column: 'colRepCoefficient', direction: 'desc'},
      }));
      assert.equal(result.report.model_index, kind === 'logistic' ? 6 : 1);
      assert.equal(result.report.model_info[0].Value, kind === 'logistic' ? 106 : 101);
      assert.equal(result.report.coefficients.rows[0].Coefficient, kind === 'logistic' ? 61 : 56);
      assert.equal(result.report.layout, 'table');
      assert.equal(result.report.show_model_info, false);
      assert.equal(result.report.show_model_steps, true);
      assert.equal(result.report.show_zero_values, true);
      assert.deepEqual(result.report.sort_state, {column: 'colRepCoefficient', direction: 'desc'});
    });
  }

  test('reports a missing explicit card GUID without creating a card', async () => {
    const fixture = modelFixture();
    for (const view_guid of [neighborGuid, '44444444-4444-4444-4444-444444444444']) {
      const result = await fixture.run({view_guid});
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'VISUALIZER_CARD_NOT_FOUND');
    }
    assert.equal(fixture.views.FViewDescList[neighborGuid], fixture.neighbor);
  });

  for (const kind of ['linear', 'logistic']) {
    for (const layout of ['tree', 'table']) {
      test(kind + ' reads 2 → 5 → 2 coefficients in ' + layout + ' mode and reopens with zeros', async () => {
        const fixture = modelFixture({kind, smallTree: true});
        const run = async show_zero_values => succeeded(await fixture.run({
          action: 'configure', show_zero_values, layout,
        })).report;
        assert.equal((await run(false)).coefficients.total_rows, 2);
        const shown = await run(true);
        assert.equal(shown.layout, layout);
        assert.equal(shown.coefficients.total_rows, 5);
        assert.equal(succeeded(await fixture.run()).report.coefficients.total_rows, 5);
        assert.equal((await run(false)).coefficients.total_rows, 2);
      });
    }
  }

  for (const filtered of [false, true]) {
    test('paginates only expanded coefficient rows with filter active = ' + filtered, async () => {
      const fixture = modelFixture({smallTree: true});
      fixture.state.filtered = filtered;
      const page = async row_offset => succeeded(await fixture.run({row_offset, max_rows: 2})).report.coefficients;
      const options = {action: 'configure', show_zero_values: true};
      succeeded(await fixture.run(options));
      fixture.state.collapsed = true;
      const first = await page(0), last = await page(2);
      assert.equal(first.total_rows, 3);
      assert.equal(first.truncated, true);
      assert.equal(last.truncated, false);
      assert.deepEqual([...first.rows, ...last.rows].map(row => row.FeatureIndex), [0, 1, 4]);
      fixture.state.collapsed = false;
      assert.deepEqual((await page(2)).rows.map(row => row.FeatureIndex), [2, 3]);
    });
  }

  test('waits for the coefficient range to match its expanded tree', async () => {
    const fixture = modelFixture();
    const {trpReport} = fixture.desc.BaseView.Items;
    const getStore = trpReport.getStore;
    let reads = 0;
    trpReport.getStore = () => {
      const store = getStore();
      if (++reads <= 5) store.getRange = () => store.getData().items.slice(1);
      return store;
    };
    const {report} = succeeded(await fixture.run());
    assert.ok(reads > 5);
    assert.equal(report.coefficients.total_rows, 56);
    assert.equal(report.coefficients.rows[0].FeatureIndex, 0);
  });

  test('waits for a local metrics store whose source differs from its visible records', async () => {
    const fixture = modelFixture();
    const {grdModelInfo} = fixture.desc.BaseView.Items;
    const getStore = grdModelInfo.getStore;
    let reads = 0;
    grdModelInfo.getStore = () => {
      const store = getStore();
      if (++reads <= 5) {
        store.isLoaded = () => false;
        store.complete = false;
        store.getData().getSource().items[0] = {data: {Name: 'Old model', Value: 12}};
      }
      return store;
    };
    const {report} = succeeded(await fixture.run());
    assert.ok(reads > 5);
    assert.equal(report.model_info[0].Value, 100);
  });

  test('uses the Value combo with steps hidden and the step rows with info hidden', async () => {
    const fixture = modelFixture();
    const {cbxSelectedModel, trpSteps} = fixture.desc.BaseView.Items;
    const select = async options => succeeded(await fixture.run({action: 'configure', ...options})).report;
    const combo = await select({model_index: 1, show_model_steps: false});
    assert.equal(combo.model_index, 1);
    assert.equal(combo.model_info[0].Value, 101);
    assert.equal(combo.coefficients.rows[0].Coefficient, 1);
    assert.equal(combo.show_model_steps, false);
    const grid = await select({model_index: 0, show_model_info: false, show_model_steps: true});
    assert.equal(grid.model_index, 0);
    assert.equal(grid.show_model_info, false);
    assert.equal(grid.show_model_steps, true);
    assert.equal(trpSteps.getSelectionModel().getSelection()[0].data.Index, 0);
    assert.equal(cbxSelectedModel.getValue(), 0);
    assert.equal(grid.model_info[0].Value, 100);
    assert.equal(grid.coefficients.rows[0].Coefficient, 0);
  });

  for (const [kind, index] of [['linear', 1], ['logistic', 6]]) {
    for (const [rowState, hideSteps] of [['unrendered', false], ['unclickable', false], ['unrendered', true]]) {
      test(`${kind} uses the model combo for an ${rowState} step (hide steps: ${hideSteps})`, async () => {
        const fixture = modelFixture({kind});
        const {trpSteps, cbxSelectedModel} = fixture.desc.BaseView.Items;
        const configure = async options => succeeded(await fixture.run({action: 'configure', ...options})).report;
        await configure({show_model_steps: true});
        if (rowState === 'unrendered') {
          unrenderStep(trpSteps, index);
        } else {
          const row = trpSteps.getStore().getData().items.find(row => row.data.Index === index);
          trpSteps.getView().getNode(row).rect.width = 0;
        }

        const report = await configure({model_index: index, ...(hideSteps && {show_model_steps: false})});
        assert.deepEqual(fixture.mutations, [['cbxSelectedModel', 'setValue', index], ['cbxSelectedModel', 'select']]);
        assert.equal(cbxSelectedModel.getValue(), index);
        assert.deepEqual(trpSteps.getSelectionModel().getSelection().map(row => row.data.Index), [index]);
        assert.equal(report.model_index, index);
        assert.equal(report.steps.find(step => step.selected).Index, index);
        assert.equal(report.model_info[0].Value, 100 + index);
        assert.equal(report.coefficients.rows[0].Coefficient, index);
        assert.equal(report.show_model_steps, !hideSteps);
      });
    }
  }

  test('uses Value by default and supports an explicit Index field', async () => {
    for (const field of [undefined, 'Index']) {
      const fixture = modelFixture();
      const {cbxSelectedModel} = fixture.desc.BaseView.Items;
      cbxSelectedModel.valueField = field;
      if (field) {
        const getStore = cbxSelectedModel.getStore;
        cbxSelectedModel.getStore = () => {
          const store = getStore();
          for (const row of store.getData().items) row.data.Index = row.data.Value;
          return store;
        };
      }
      assert.equal(succeeded(await fixture.run({action: 'configure', model_index: 1})).report.model_index, 1);
    }
  });

  test('opens steps for a standalone criterion or a model with both panels hidden', async () => {
    const fixture = modelFixture();
    const configure = async options => succeeded(await fixture.run({action: 'configure', ...options})).report;
    await configure({show_model_info: false});
    const criterion = await configure({criterion: 'bic'});
    assert.equal(criterion.criterion, 'bic');
    assert.equal(criterion.show_model_steps, false);
    const opened = await configure({show_model_steps: true, criterion: 'aic'});
    assert.equal(opened.criterion, 'aic');
    assert.equal(opened.show_model_steps, true);
    const hidden = await configure({show_model_steps: false, model_index: 1});
    assert.equal(hidden.model_index, 1);
    assert.equal(hidden.show_model_steps, false);
    assert.equal(hidden.show_model_info, false);
    const model = await configure({model_index: 0});
    assert.equal(model.model_index, 0);
    assert.equal(model.show_model_steps, false);
  });

  test('hides model info only after using its model combo', async () => {
    const fixture = modelFixture();
    const {report} = succeeded(await fixture.run({action: 'configure', show_model_info: false, model_index: 1}));
    assert.equal(report.model_index, 1);
    assert.equal(report.show_model_info, false);
    assert.equal(report.show_model_steps, false);
  });

  test('restores a temporarily opened steps panel when the criterion control throws', async () => {
    const fixture = modelFixture();
    const {cbxStatParam, btnShowModelSteps} = fixture.desc.BaseView.Items;
    cbxStatParam.setValue = () => { throw Error('Criterion selection interrupted'); };
    const result = await fixture.run({action: 'configure', criterion: 'bic'});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(btnShowModelSteps.pressed, false);
    assert.equal(fixture.clicks.filter(tid => tid.endsWith(';btnShowModelSteps')).length, 2);
  });

  test('refuses duplicate combo values even when the requested index is already displayed', async () => {
    const fixture = modelFixture();
    const {cbxSelectedModel} = fixture.desc.BaseView.Items;
    const getStore = cbxSelectedModel.getStore;
    cbxSelectedModel.getStore = () => {
      const store = getStore(), items = store.getData().items;
      items[1].data.Value = 0;
      return store;
    };
    const result = await fixture.run({action: 'configure', model_index: 0});
    assert.equal(result.error?.code, 'VISUALIZER_SETTING_UNAVAILABLE');
    assert.deepEqual(fixture.mutations, []);
  });

  test('refuses an unrendered or detached step with the model combo hidden', async () => {
    const fixture = modelFixture();
    succeeded(await fixture.run({action: 'configure', show_model_steps: true, show_model_info: false}));
    const {trpSteps} = fixture.desc.BaseView.Items;
    const row = trpSteps.getView().getNode(trpSteps.getStore().getData().items[1]);
    fixture.clicks.length = 0;
    const select = async () => {
      const result = await fixture.run({action: 'configure', model_index: 1});
      assert.equal(result.error?.code, 'VISUALIZER_SETTING_UNAVAILABLE');
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.effect_possible, false);
    };
    fixture.document.body.appendChild(row);
    await select();
    unrenderStep(trpSteps, 1);
    await select();
    assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnShowModelSteps')));
    assert.deepEqual(fixture.mutations, []);
  });

  for (const [rowState, replacement] of [['duplicate', 1], ['missing', 5]]) {
    test(`refuses a ${rowState} step index still present in the model combo`, async () => {
      const fixture = modelFixture();
      succeeded(await fixture.run({action: 'configure', show_model_steps: true}));
      const {trpSteps} = fixture.desc.BaseView.Items;
      trpSteps.getStore().getData().items[rowState === 'duplicate' ? 0 : 1].data.Index = replacement;
      const result = await fixture.run({action: 'configure', model_index: 1});
      assert.equal(result.error?.code, 'VISUALIZER_SETTING_UNAVAILABLE');
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.effect_possible, false);
      assert.deepEqual(fixture.mutations, []);
    });
  }

  for (const sameMetrics of [false, true]) {
    test('waits for coefficients and metrics to settle, identical metrics = ' + sameMetrics, async () => {
      const fixture = modelFixture({refreshDelay: 1000, sameMetrics});
      const {report} = succeeded(await fixture.run({action: 'configure', model_index: 1, show_model_steps: true}));
      assert.equal(report.model_index, 1);
      assert.equal(report.steps.find(step => step.selected).Index, 1);
      assert.equal(report.coefficients.rows[0].Coefficient, 1);
      assert.equal(report.model_info[0].Value, sameMetrics ? 100 : 101);
    });
  }

  for (const field of ['model_index', 'criterion']) {
    test('open report recovery stays pending after manual ' + field + ' change', async () => {
      const fixture = modelFixture({loseReply: true});
      const options = {action: 'configure', return_to_scenario: false,
        ...(field === 'model_index' ? {model_index: 1, show_model_steps: true} : {criterion: 'bic'})};
      assert.equal((await fixture.run(options)).status, 'AMBIGUOUS');
      const items = fixture.desc.BaseView.Items;
      const control = field === 'model_index' ? items.cbxSelectedModel : items.cbxStatParam;
      assert.notEqual(control.getValue(), 0);
      assert.equal(succeeded(await fixture.verify(options)).report.show_model_steps, field === 'model_index');
      control.setValue(0);
      control.fireEvent('select', control, control.getSelection());
      if (field === 'model_index') unrenderStep(items.trpSteps, 1);
      const effects = [...fixture.clicks, ...fixture.mutations];
      assert.equal((await fixture.runtime.inspect({operationId: 'model-1'})).output.state, 'pending');
      await assert.rejects(() => fixture.verify(options), /timed out/i);
      assert.deepEqual([...fixture.clicks, ...fixture.mutations], effects);
    });
  }

  test('recovery cannot select an unrendered step through the model combo', async () => {
    const fixture = modelFixture({blockReturn: true});
    const {grdModelInfo, cbxSelectedModel, trpSteps} = fixture.desc.BaseView.Items;
    const getStore = grdModelInfo.getStore;
    grdModelInfo.getStore = () => null;
    const options = {action: 'configure', return_to_scenario: false, show_model_steps: true, model_index: 1};
    assert.equal((await fixture.run(options)).status, 'AMBIGUOUS');
    assert.equal(fixture.controller.FController, fixture.views);
    grdModelInfo.getStore = getStore;
    cbxSelectedModel.setValue(0);
    cbxSelectedModel.fireEvent('select', cbxSelectedModel, cbxSelectedModel.getSelection());
    unrenderStep(trpSteps, 1);
    const effects = [...fixture.clicks, ...fixture.mutations];
    const observed = await fixture.runtime.observe({scope: 'all'});
    await assert.rejects(() => fixture.runtime.recover('model-1', {
      strategy: 'accept_observed_state', recoveryOperationId: 'recover-model',
      observationId: observed.output.observation_id,
    }), /timed out waiting for Studio state/i);
    assert.deepEqual([...fixture.clicks, ...fixture.mutations], effects);
  });

  test('refuses mismatched, read-only and inactive models with explicit shell opt-in', async () => {
    const ui = modelFixture({trained: false});
    assert.equal((await ui.run()).error.code, 'VISUALIZER_INACTIVE');
    assert.deepEqual(ui.clicks, []);
    const shell = succeeded(await ui.run({allow_untrained: true, return_to_scenario: false}));
    assert.equal(shell.trained, false);
    assert.equal(shell.returned_to_scenario, false);
    assert.equal(shell.report.coefficients.total_rows, 0);
    assert.equal(ui.views.FActiveViewGuid, viewGuid);
    const readOnly = modelFixture({readOnly: true});
    await assert.rejects(readOnly.run(), /writable/);
    const logistic = modelFixture({kind: 'logistic'});
    assert.equal((await logistic.run({node_id: 'other'})).error.code, 'VISUALIZER_NODE_TYPE');
    assert.equal((await logistic.run({action: 'configure', criterion: 6})).error.code, 'VISUALIZER_CRITERION_UNAVAILABLE');
    await assert.rejects(logistic.run({max_rows: 101}), /max_rows/);
    await assert.rejects(logistic.run({model_index: 1}), /settings/);
  });
}

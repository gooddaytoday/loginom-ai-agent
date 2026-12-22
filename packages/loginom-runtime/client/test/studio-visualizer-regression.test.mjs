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
  loseReply = false, blockReturn = false,
} = {}) {
  const ui = createStudioFixture({readOnly});
  const tool = kind === 'roc' ? 'dock_visualizer_binary_classification' : 'dock_visualizer_regression';
  const baseName = {linear: 'LinRegressReportView', logistic: 'LogRegressReportView', roc: 'ROCView'}[kind];
  const icon = 'bg-vendor-icon-' + baseName.toLowerCase();
  const {document, controller, workflow, addElement, globals, workspaceContext, page, makeStore} = ui;
  const prefix = 'MF;TF-1', viewsTid = prefix + ';ViewsForm';
  const handlers = new Map(), clicks = [];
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
  const control = (id, properties = {}) => {
    const el = addElement(report, 'div', {tid: report.getAttribute('data-tid') + ';' + id});
    return base.Items[id] = Object.assign(properties, dom(el));
  };
  const combo = (id, options, valueField, init, selected = () => {}) => {
    const records = options.map(data => ({data}));
    let value = init;
    return control(id, {
      valueField, getStore: () => makeStore(records), getValue: () => value,
      setValue: next => { value = next; },
      fireEvent: (event, cmp, row) => { if (event === 'select') selected(row); },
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
      const result = structuredClone(await runInNewContext(code, {Date: clock})(page));
      if (loseReply && result.status === 'SUCCEEDED'
        && result.action_key === 'visualizer.regression') {
        loseReply = false;
        throw Error('Visualizer reply lost');
      }
      return result;
    },
  });

  if (setup) setup({ui, base, report, control, grid, combo, toggle, onClick});
  else {
    let modelIndex = 0, selectedIndex = 0, metricsIndex = 0, coefficientIndex = 0, order;
    const steps = [{Index: 0, text: 'Start', Percent: 30, FactorChanged: 1, Factors: 1},
      {Index: 1, text: 'Final', Percent: 90, FactorChanged: -1, Factors: 2}];
    const modelSteps = grid('trpSteps', trained ? steps : []);
    const stepRow = addElement(report, 'div', {className: 'bg-regress-final'});
    addElement(stepRow, 'span', {className: 'x-progress-text-back', text: '90%'});
    addElement(stepRow, 'span', {className: 'x-progress-text-front', text: '90%'});
    modelSteps.getView = () => ({getNode: row => row.data.Index === 1 ? stepRow : null});
    modelSteps.getSelectionModel = () => ({getSelection: () => [{data: steps[selectedIndex]}]});
    let ticks = 0;
    page.waitForTimeout = async ms => {
      time += ms;
      ticks++;
      if (ticks % 3 === 1) selectedIndex = modelIndex;
      if (ticks % 3 === 2) metricsIndex = modelIndex;
      if (ticks % 3 === 0) coefficientIndex = modelIndex;
    };
    combo('cbxSelectedModel', trained ? steps : [], 'Index', trained ? 0 : null, row => { modelIndex = row.data.Index; });
    const limit = kind === 'logistic' ? 5 : 7;
    combo('cbxStatParam', Array.from({length: limit}, (_, Value) => ({Value})), 'Value', 0);
    grid('grdModelInfo', () => trained ? Array.from({length: 13}, (_, n) =>
      ({Name: 'Metric ' + n, Value: 100 + n + metricsIndex})) : []);
    grid('grdEventInfo', trained && kind === 'logistic' ? [{Value: 'Yes', IsEvent: true, Percent: 50, RefCounts: 11}] : []);
    const stat = kind === 'linear' ? 'TStat' : 'WaldStat';
    const coefficients = grid('trpReport', () => trained ? Array.from({length: 56}, (_, n) => ({
      text: 'Coefficient ' + n, Attribute: attribute, FactorIndex: n - 1, FeatureIndex: n,
      Coefficient: n ? coefficientIndex + n : 0, [stat]: n ? Infinity : 0,
    })).sort((a, b) => order === 'DESC' ? b.FactorIndex - a.FactorIndex : a.FactorIndex - b.FactorIndex) : []);
    const cols = [{itemId: 'colRepCoefficient', dataIndex: 'Coefficient', sort: direction => { order = direction; },
      getSortState: () => order}, {itemId: 'colRepWaldStat', dataIndex: stat}];
    coefficients.getVisibleColumns = () => cols;
    toggle('btnShowZeroValues', false);
    toggle('btnShowModelInfo', true);
    toggle('btnShowModelSteps', false);
    const table = toggle('btnTableView', false, value => { treeView.pressed = !value; });
    const treeView = toggle('btnTreeView', true, value => { table.pressed = !value; });
  }
  let operation = 0;
  return {clicks, desc, neighbor, views, controller, scenario, page, runtime,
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

  test('fits both MCP copies of a coefficient page and resumes at the first unread row', async () => {
    const fixture = modelFixture({kind: 'logistic', attribute: 'Признак "X" '.repeat(17)});
    const readPage = async row_offset => {
      const outcome = await fixture.run({max_rows: 56, row_offset});
      succeeded(outcome);
      const result = compactActionResult(outcome);
      const reply = {...actionReply(result, {userProfile: true}), structuredContent: result};
      const delivered = boundedUserToolReply(reply, {tool: 'dock_visualizer_regression'});
      assert.notEqual(delivered.isError, true, delivered.isError ? delivered.content[0].text : undefined);
      assert.ok(Buffer.byteLength(JSON.stringify(delivered)) <= USER_PREVIEW_WIRE_BUDGET);
      return delivered.structuredContent.output.report.coefficients;
    };

    const first = await readPage(0);
    assert.equal(first.total_rows, 56);
    assert.equal(first.truncated, true);
    assert.ok(first.rows.length > 0 && first.rows.length < first.total_rows);
    const second = await readPage(first.rows.length);
    assert.equal(second.truncated, false);
    assert.deepEqual([...first.rows, ...second.rows].map(row => row.FeatureIndex),
      Array.from({length: 56}, (_, index) => index));
  });

  test('keeps empty coefficient statistics null with and without rendered cells', async () => {
    const zero = {Coefficient: 0, StdErr: 0, TStat: 0, PValue: 0, OddsRatio: 0, OddsLowerBound: 0, OddsUpperBound: 0};
    const keys = Object.keys(zero);
    const fixture = modelFixture({setup({ui, report, grid, combo}) {
      combo('cbxSelectedModel', [{Index: 0}], 'Index', 0);
      combo('cbxStatParam', [{Value: 0}], 'Value', 0);
      grid('trpSteps', []);
      grid('grdModelInfo', [{Name: 'Metric', Value: 1}]);
      const coefficients = grid('trpReport', [
        {text: 'Virtual', IsNull: true, ...zero, OddsUpperBound: Infinity},
        {text: 'Empty', IsNull: true, ...zero},
        {text: 'Zero', IsNull: false, ...zero},
        {text: 'Empty cell', IsNull: false, ...zero},
      ], {colRepNode: 'text', colRepCoefficient: 'Coefficient', colRepWaldStat: 'TStat'});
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
    assert.deepEqual(keys.map(key => numeric[key]), Object.values(zero));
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
        action: 'configure', model_index: 1, layout: 'table', show_model_info: false,
        show_model_steps: true, show_zero_values: true, sort: {column: 'colRepCoefficient', direction: 'desc'},
      }));
      assert.equal(result.report.model_index, 1);
      assert.equal(result.report.model_info[0].Value, 101);
      assert.equal(result.report.coefficients.rows[0].Coefficient, 56);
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

  test('reads the local coefficient filter after hiding zero values', async () => {
    const fixture = modelFixture();
    const {trpReport, btnShowZeroValues} = fixture.desc.BaseView.Items;
    btnShowZeroValues.pressed = true;
    const getStore = trpReport.getStore;
    trpReport.getStore = () => {
      const store = getStore();
      if (btnShowZeroValues.pressed) return store;
      const collection = store.getData();
      collection.items = collection.items.filter(row => row.data.Coefficient !== 0);
      return {...store, isFiltered: () => true, getCount: () => collection.items.length, getData: () => collection};
    };
    const {report} = succeeded(await fixture.run({action: 'configure', show_zero_values: false, max_rows: 56}));
    assert.equal(report.show_zero_values, false);
    assert.equal(report.coefficients.total_rows, 55);
    assert.ok(report.coefficients.rows.every(row => row.Coefficient !== 0));
  });

  test('reads and selects a model while the steps panel is hidden and has no selection', async () => {
    const fixture = modelFixture();
    const {trpSteps} = fixture.desc.BaseView.Items;
    trpSteps.el.dom.style.display = 'none';
    trpSteps.getSelectionModel = () => ({getSelection: () => []});
    const outcome = await fixture.run({action: 'configure', show_model_steps: false, model_index: 1});
    const {report} = succeeded(outcome);
    assert.equal(report.show_model_steps, false);
    assert.equal(report.model_index, 1);
    assert.equal(report.model_info[0].Value, 101);
  });

  test('selects a regression model by Index when the combo has no valueField', async () => {
    const fixture = modelFixture();
    delete fixture.desc.BaseView.Items.cbxSelectedModel.valueField;
    const {report} = succeeded(await fixture.run({action: 'configure', model_index: 1}));
    assert.equal(report.model_index, 1);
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

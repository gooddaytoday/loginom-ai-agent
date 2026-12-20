import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

test('Cube chart descriptions explain how to preserve visibility and zoom through export', () => {
  const { tool } = findStudioOp('dock_visualizer_cube_charts');
  for (const description of [tool.description, tool.inputSchema.description]) {
    assert.match(description, /return_to_scenario: false.*\bexport\b/);
    assert.match(description, /resets?.*series visibility.*zoom.*CubeView/);
    assert.match(description, /return_to_scenario: true.*final/);
  }
});

test('CUBE-584 rejects both limits before Studio can partially apply them', () => {
  const { workspaceContext } = createStudioFixture();
  const state = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const op = findStudioOp('dock_visualizer_cube_charts');
  assert.ok(op, 'Cube chart settings must be available through Dock');
  const request = {
    operation_id: 'limits', document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
    node_id: 'source', output_port: 'Output_Data-0', action: 'configure',
  };
  for (const limits of [{ series: 50, points: 1001 }, { series: 0 }, { points: 1.5 }]) {
    assert.throws(() => op.prepare({ ...request, limits }, workspaceContext), /CUBE_CHART_LIMIT_INVALID/);
  }
  assert.deepEqual(op.prepare({ ...request, limits: { series: 1, points: 1000 } }, workspaceContext)
    .browserTask.parameters.limits, { series: 1, points: 1000 });
});

test('Cube chart downloads preserve independent artifacts and discard invalid bytes', async t => {
  const { createHash } = await import('node:crypto');
  const { mkdtemp, readFile, readdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const artifacts = await mkdtemp(join(tmpdir(), 'cube-charts-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const { workspaceContext } = createStudioFixture();
  const metadata = workspaceContext.studioWorkspace.metadata;
  metadata.artifacts = artifacts;
  const state = metadata.workspacePreparation.state;
  const op = findStudioOp('dock_visualizer_cube_charts');
  let seq = 0;
  async function publish(format, bytes) {
    const id = 'export-' + ++seq;
    const prepared = op.prepare({
      operation_id: id, document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
      node_id: 'source', output_port: 'Output_Data-0', action: 'export', format, file_name: 'cube',
    }, workspaceContext);
    const operation = { ...prepared, id, studioOp: op };
    await op.beforeExecute(operation);
    await writeFile(operation.exportPaths.tempDownloadPath, bytes);
    const { document_id, workflow_id, node_id, output_port, action } = prepared.parameters;
    const result = await op.finalize(operation, {
      status: 'SUCCEEDED', phase: 'downloaded', action_key: op.action.action_key, action_revision: '1',
      operation_id: id, effect_possible: true, cleanup_complete: true,
      output: {
        document_id, workflow_id, node_id, output_port, action, returned_to_scenario: true, package_saved: false,
        charts: [],
        export: { format: prepared.parameters.format, file_name: 'cube.' + prepared.parameters.format },
      },
    });
    if (result.status === 'SUCCEEDED') op.validateReceipt(operation, result);
    return result;
  }

  for (const [format, bytes] of [
    ['png', Buffer.from('89504e470d0a1a0a1100', 'hex')],
    ['jpeg', Buffer.from('ffd8ff1100', 'hex')],
    ['pdf', Buffer.from('%PDF-1.6\n')],
    ['svg', Buffer.from('<?xml version="1.0"?>\n<svg/>')],
  ]) {
    const result = await publish(format, bytes);
    assert.equal(result.phase, 'verified');
    const exported = result.output.export;
    assert.equal(exported.format, format === 'jpeg' ? 'jpg' : format);
    assert.match(exported.relative_path, /^cube-charts\/cube\./);
    assert.equal(exported.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(exported.temp_cleaned, true);
    assert.deepEqual(await readFile(join(artifacts, exported.relative_path)), bytes);
  }
  const rejected = await publish('svg', Buffer.from('<html/>'));
  assert.equal(rejected.status, 'NOT_APPLIED');
  assert.equal(rejected.error.code, 'CHART_EXPORT_INVALID_SIGNATURE');
  assert.equal((await publish('svg', Buffer.from('<svg/>'))).output.export.file_name, 'cube-2.svg');
  assert.deepEqual((await readdir(join(artifacts, 'cube-charts'))).sort(),
    ['cube-2.svg', 'cube.jpg', 'cube.pdf', 'cube.png', 'cube.svg']);
});

test('Cube chart surface binds one chart and measures its tooltip in a browser VM', async () => {
  const { studioBrowserRuntime } = await import('../lib/studio-ops/shared-browser.mjs');
  const { cubeChartsSurface } = await import('../lib/studio-ops/visualizer-cube-charts-browser.mjs');
  const { workspaceContext, document, addElement, globals } = createStudioFixture();
  const state = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const op = findStudioOp('dock_visualizer_cube_charts');
  const parameters = {
    operation_id: 'chart-hover', document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id,
    node_id: 'source', output_port: 'Output_Data-0', action: 'interact',
    interaction: 'hover_tooltip', series_index: 0, point_index: 0, chart_title: 'Два',
  };
  const task = op.prepare(parameters, workspaceContext).browserTask;
  const root = addElement(document.body, 'div');
  const makeChart = (title, text, native = false) => {
    const panel = addElement(root, 'div');
    const plot = addElement(panel, 'div', { className: 'js-plotly-plot' });
    const layer = addElement(plot, 'g', { className: 'hoverlayer' });
    const Panel = { el: { dom: panel } };
    const tip = native
      ? addElement(document.body, 'div', { className: 'x-tip bg-plotly-tooltip' })
      : addElement(layer, 'g', { className: 'hovertext', text });
    if (native) {
      addElement(layer, 'g', { className: 'spikeline' });
      addElement(tip, 'table', { className: 'bg-viewers-cube-chart-tooltip', text });
      Panel.FTooltip = { FPanel: { el: { dom: tip } } };
    }
    tip.rect = { x: 10, y: 20, width: 40, height: 12, left: 10, top: 20, right: 50, bottom: 32 };
    const fields = {
      Title: title, ChartType: 0, Show: true, Position: 0, SeriesPosition: 0, HideTotal: true, HideSubLevels: false,
      MaxSeriesCount: 100, MaxDotsCount: 1000, TooltipMode: 1, DragMode: false, PanelWidth: 350, PanelHeight: 180,
      AxisRanges: { x: [0, 1], y: [-4, 4] },
    };
    const Chart = Object.fromEntries(Object.keys(fields).map(key => ['get_' + key, () => fields[key]]));
    return { entry: { Chart, Panel }, fields, tip };
  };
  const first = makeChart('Один', 'Север 12');
  const second = makeChart('Два', 'Юг 24', true);
  const base = { FStatus: 4, FCubeChartController: { FCharts: [first.entry, second.entry], ChartGroupPosition: 0 } };
  const inspect = async (step, arg) => structuredClone(await runInNewContext(`
    (${cubeChartsSurface})({base,root,step,arg,clear:()=>true,rt:(${studioBrowserRuntime})(task),task})
  `, { ...globals, root, base, task, step, arg, innerWidth: 500, innerHeight: 400 }));
  assert.deepEqual(await inspect('hover', { index: 1 }), {
    tooltip_visible: true, tooltip_text: 'Юг 24', tooltip_truncated: false, tooltip_position: { x: 10, y: 20 },
  });
  assert.equal((await inspect('hover', { index: 0 })).tooltip_text, 'Север 12');
  assert.equal(await inspect('tooltip_cleared', { index: 1 }), false);
  second.tip.rect.right = 501;
  assert.equal(await inspect('hover', { index: 1 }), null);
  second.tip.rect.right = 50;
  second.fields.TooltipMode = 2;
  assert.equal(await inspect('hover', { index: 1 }), null);
  second.tip.style.display = 'none';
  assert.equal(await inspect('tooltip_cleared', { index: 1 }), true);
  assert.deepEqual(await inspect('hover', { index: 1 }), { tooltip_visible: false });

  task.parameters = { action: 'rename', title: 'Проверка' };
  assert.deepEqual(await inspect('plan'), { refusal: 'CUBE_CHART_REQUIRED' });
  task.parameters = { action: 'read', chart_title: 'нет' };
  assert.deepEqual(await inspect('plan'), { refusal: 'CUBE_CHART_NOT_FOUND' });
  const third = makeChart('Три', 'Запад 0');
  base.FCubeChartController.FCharts.push(third.entry);
  task.parameters = { action: 'add' };
  assert.deepEqual(await inspect('plan'), { refusal: 'CUBE_CHART_LIMIT_REACHED' });

  for (const [field, value] of [['ChartType', 0], ['SeriesPosition', 0], ['TooltipMode', 2]]) {
    second.fields[field] = 99;
    assert.equal(await inspect('snapshot'), null);
    assert.equal(await inspect('plan'), null);
    second.fields[field] = value;
  }
  second.fields.DragMode = 1;
  assert.equal((await inspect('snapshot')).charts[1].drag_mode, 'pan');
});

function createCubeChartsFixture({ artifacts } = {}) {
  const { workspaceContext, document, workflow, controller, prepReceipt, addElement, globals, showCloseConfirm } =
    createStudioFixture();
  if (artifacts) workspaceContext.studioWorkspace.metadata.artifacts = artifacts;
  const model = controller.FController;
  globals.setTimeout = setTimeout;
  const { document_id, workflow_ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const op = findStudioOp('dock_visualizer_cube_charts');
  const output_port = 'Output_Data-0';
  const node = { FGuid: 'source', FCell: {}, data: { Status: 4 } };
  const socket = { Status: 3 };
  const output = {
    FGuid: '11111111-1111-1111-1111-111111111111', parent: node, FCell: { parent: node.FCell }, data: { Socket: socket },
  };
  node.FPorts = [{ FCollection: [output] }];
  prepReceipt.cubeTarget = { node, output, socket, outputTid: 'Source;' + output_port };

  class ViewsForm {}
  class CubeViewVendor {}
  class CubeView {}
  const viewId = '22222222-2222-2222-2222-222222222222';
  const viewsTid = workflow_ref.prefix + ';ViewsForm';
  const views = addElement(document.body, 'div', { tid: viewsTid });
  const portPanel = { el: { dom: addElement(views, 'div', { tid: viewsTid + ';cntPorts;' + output.FGuid }) } };
  const root = addElement(views, 'div', { tid: viewsTid + ';CubeView' });
  const add = addElement(root, 'button', { tid: viewsTid + ';CubeView;btnChartAdd' });
  const charts = [];
  const fields = {
    Title: 'Диаграмма', ChartType: 3, Show: true, Position: 0, SeriesPosition: 0, HideTotal: true, HideSubLevels: false,
    MaxSeriesCount: 100, MaxDotsCount: 1000, TooltipMode: 1, DragMode: false, PanelWidth: 350, PanelHeight: 180,
    AxisRanges: { x: [0, 1], y: [0, 4] },
  };
  const writes = [];
  const Chart = Object.fromEntries(Object.keys(fields).map(key => ['get_' + key, () => fields[key]]));
  Chart.set_Title = title => { writes.push(['Title', title]); fields.Title = title; };
  Chart.set_DragMode = mode => {
    writes.push(['DragMode', mode]);
    if (typeof mode !== 'boolean') throw Error('Studio expects a boolean DragMode');
    fields.DragMode = mode;
  };
  const base = Object.assign(new CubeView(), {
    FView: { el: { dom: root } }, FStatus: 4, Items: { btnChartAdd: { el: { dom: add } } },
    FCubeChartController: { FCharts: charts, ChartGroupPosition: 0 },
  });
  controller.Node.data.node = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
  controller.FController = Object.assign(new ViewsForm(), {
    FView: { el: { dom: views } }, FModelNode: node.data, FActiveViewGuid: viewId,
    FPortList: { [output.FGuid]: { Type: 0, Panel: portPanel } },
    FViewDescList: { [viewId]: { BaseView: base, PortPanel: portPanel, Vendor: new CubeViewVendor() } },
  });
  const cubeModel = controller.FController;
  const cubeNode = controller.Node.data.node;
  const graphRoot = addElement(document.body, 'div', { tid: workflow_ref.prefix + ';ModelForm;cmpDiagram' });
  graphRoot.style.display = 'none';
  model.FDiagram = { FmxGraph: { container: graphRoot } };
  const breadcrumbTid = workflow_ref.prefix + ';workflow';
  workflow_ref.navigation_path = [{ tid: breadcrumbTid }];
  const breadcrumb = addElement(document.body, 'button', { tid: breadcrumbTid, ext: { _node: { data: { node: workflow } } } });
  breadcrumb.rect = { ...breadcrumb.rect, x: 400 };
  function showCube(open = true) {
    controller.Node.data.node = open ? cubeNode : workflow;
    controller.FController = open ? cubeModel : model;
    if (open) document.body.appendChild(views);
    else views.remove();
    graphRoot.style.display = open ? 'none' : '';
  }
  function pauseCube() {
    base.FCachedCubeView = { FSuspendUpdate: true };
    const pivot = addElement(root, 'div', {
      tid: viewsTid + ';CubeView;cmpPivotGrid',
      className: 'bg-viewers-cube-monochrome x-item-disabled',
    });
    addElement(pivot, 'div', { className: 'x-mask x-border-box' });
  }

  let sequence = 0;
  async function run(parameters, pageOverrides = {}) {
    const operationId = 'chart-' + ++sequence;
    const prepared = op.prepare({
      operation_id: operationId, document_id, workflow_id: workflow_ref.workflow_id,
      node_id: node.FGuid, output_port, return_to_scenario: false, ...parameters,
    }, workspaceContext);
    const evaluate = expression => runInNewContext(expression, globals);
    const page = {
      evaluate: expression => pageOverrides.evaluate ? pageOverrides.evaluate(expression, evaluate) : evaluate(expression),
      mouse: { move: pageOverrides.move, click(x, y) {
        const element = document.elementFromPoint(x, y);
        if (element === breadcrumb) return showCube(false);
        if (pageOverrides.click) return pageOverrides.click(element);
        charts.push({ Chart, Panel: { el: { dom: addElement(root, 'div') } } });
      } },
      keyboard: pageOverrides.keyboard,
      waitForEvent: pageOverrides.waitForEvent,
      waitForTimeout: pageOverrides.waitForTimeout ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
    };
    const operation = { id: operationId, ...prepared, studioOp: op };
    if (operation.exportPaths) await op.beforeExecute(operation);
    const task = { ...prepared.browserTask, operationId, deadline: Date.now() + 5500 };
    const browserReceipt = await runInNewContext(op.browserCode(task), { page });
    const receipt = operation.exportPaths ? await op.finalize(operation, browserReceipt) : browserReceipt;
    if (pageOverrides.rawReceipt) return receipt;
    assert.equal(receipt.status, 'SUCCEEDED', receipt.error?.message);
    validateActionParameters(op.action.output_schema, receipt.output, 'output');
    op.validateReceipt(operation, receipt);
    return receipt.output;
  }
  return {
    run, writes, fields, charts, chartController: base.FCubeChartController, showCloseConfirm, addElement, base, root, views,
    globals, showCube, graphRoot, pauseCube,
    addLoadingMask: () => addElement(root, 'div', { className: 'x-mask' }),
  };
}

test('Cube chart read and configure return to the scenario under a chart limit warning', async () => {
  const { run, charts, fields, addElement, showCube, graphRoot } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Chart, Panel } = charts[0];
  const showWarning = () => addElement(Panel.el.dom, 'div', {
    className: 'bg-mask-message', text: 'Число серий (3) превышает допустимое (2)',
  });
  Chart.set_MaxSeriesCount = value => { fields.MaxSeriesCount = value; showWarning(); };
  const configured = await run({ action: 'configure', limits: { series: 2 }, return_to_scenario: true });
  assert.equal(configured.charts[0].truncated_series, true);
  assert.equal(configured.returned_to_scenario, true);
  assert.equal(graphRoot.style.display, '');
  showCube();
  const foreignMask = addElement(Panel.el.dom, 'div', { className: 'x-mask-msg', text: 'Загрузка серий' });
  const blocked = await run({ action: 'configure', limits: { series: 3 } }, { rawReceipt: true });
  assert.equal(blocked.status, 'NOT_APPLIED');
  assert.equal(blocked.effect_possible, false);
  assert.equal(blocked.error.message, 'VISUALIZER_PREFLIGHT (stage=target)');
  assert.equal(fields.MaxSeriesCount, 2);
  foreignMask.remove();
  const result = await run({ action: 'read', return_to_scenario: true });
  assert.equal(result.charts[0].truncated_series, true);
  assert.equal(result.returned_to_scenario, true);
  assert.equal(graphRoot.style.display, '');
});

test('Paused Cube chart read admits its limit warning and waits for a foreign mask', async () => {
  const { run, charts, addElement, pauseCube } = createCubeChartsFixture();
  await run({ action: 'add' });
  pauseCube();
  const panel = charts[0].Panel.el.dom;
  addElement(panel, 'div', { className: 'x-mask-msg', text: 'Превышено допустимое число точек' });
  const loading = addElement(panel, 'div', { className: 'x-mask-msg', text: 'Загрузка…' });
  const result = await run({ action: 'read' }, {
    waitForTimeout(ms) {
      if (loading.isConnected) loading.remove();
      else return new Promise(resolve => setTimeout(resolve, ms));
    },
  });
  assert.equal(loading.isConnected, false);
  assert.equal(result.charts[0].truncated_points, true);
});

test('Paused Cube chart delete confirms through its limit warning and waits for a foreign mask', async () => {
  const { run, charts, chartController, showCloseConfirm, addElement, views, graphRoot, pauseCube } =
    createCubeChartsFixture();
  await run({ action: 'add' });
  pauseCube();
  const [target] = charts;
  const panel = target.Panel.el.dom;
  const calls = [];
  let prompt, confirm, foreignMask;
  chartController.DeleteChart = async entry => {
    calls.push(entry);
    assert.equal(entry, target);
    await new Promise(resolve => {
      prompt = showCloseConfirm(views, { message: 'Вы действительно хотите удалить диаграмму "Диаграмма"?' });
      prompt.yesButton.textContent = 'Удалить';
      addElement(panel, 'div', { className: 'x-mask-msg', text: 'Превышено допустимое число точек' });
      foreignMask = addElement(panel, 'div', { className: 'x-mask-msg', text: 'Загрузка…' });
      confirm = resolve;
    });
    charts.splice(charts.indexOf(entry), 1);
    panel.remove();
  };
  let closed = false;
  const result = await run({ action: 'delete', return_to_scenario: true }, {
    click(button) {
      assert.equal(foreignMask.isConnected, false);
      assert.equal(button, prompt.yesButton);
      confirm();
    },
    waitForTimeout(ms) {
      if (foreignMask.isConnected) {
        assert.deepEqual(charts, [target]);
        foreignMask.remove();
        return;
      }
      if (charts.length) return new Promise(resolve => setTimeout(resolve, ms));
      assert.equal(charts.length, 0);
      prompt.dialog.remove();
      prompt.mask.remove();
      views.classList.remove('bg-mask-message');
      closed = true;
    },
  });
  assert.deepEqual(calls, [target]);
  assert.equal(closed, true);
  assert.equal(result.charts.length, 0);
  assert.equal(result.returned_to_scenario, true);
  assert.equal(graphRoot.style.display, '');
});

test('Cube chart delete confirms its original panel title after rename and ignores a replacement prompt', async () => {
  const { run, charts, chartController, showCloseConfirm } = createCubeChartsFixture();
  await run({ action: 'add' });
  await run({ action: 'rename', title: 'Выручка' });
  const [target] = charts;
  let prompt, foreign, confirm;
  chartController.DeleteChart = async entry => {
    assert.equal(entry, target);
    await new Promise(resolve => {
      prompt = showCloseConfirm(null, { message: 'Вы действительно хотите удалить диаграмму "Диаграмма 1"?' });
      prompt.yesButton.textContent = 'Удалить';
      confirm = resolve;
      queueMicrotask(() => {
        prompt.dialog.style.display = 'none';
        foreign = showCloseConfirm(null, { message: 'Вы действительно хотите удалить диаграмму "Чужая диаграмма"?' });
        foreign.yesButton.textContent = 'Удалить';
      });
    });
    charts.splice(charts.indexOf(entry), 1);
    prompt.dialog.remove();
    prompt.mask.remove();
  };
  const result = await run({ action: 'delete', chart_title: 'Выручка' }, {
    click(button) {
      assert.equal(button, prompt.yesButton);
      assert.equal(foreign.dialog.isConnected, false);
      confirm();
    },
    waitForTimeout(ms) {
      if (!foreign.dialog.isConnected) return new Promise(resolve => setTimeout(resolve, ms));
      foreign.dialog.remove();
      foreign.mask.remove();
      prompt.dialog.style.display = '';
    },
  });
  assert.equal(result.charts.length, 0);
});

test('Cube chart facts use Studio subfunction indexes and confirm that removing all facts clears the traces', async () => {
  const { run, charts, base, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const cases = [
    { SubFunctionIndex: 2, CaseName: 'Amount' },
    { SubFunctionIndex: 5, CaseName: 'Rate' },
  ];
  Panel.FPivotDataSource = { CaseStore: { SubFunctions: cases } };
  base.FCachedCubeView = { Cases: { get_Count: () => 1, getItem: () => ({ get_Name: () => 'Amount' }) } };
  Panel.FState = { SubFunctionIndexes: [2] };
  plot._fullData = [{ name: 'North', y: [12] }];
  const changes = [];
  let redraw = true;
  Panel.OnCaseCheckChange = (_item, index, checked) => {
    changes.push([index, checked]);
    const indexes = Panel.FState.SubFunctionIndexes;
    Panel.FState.SubFunctionIndexes = checked ? [...indexes, index] : indexes.filter(n => n !== index);
    if (redraw) plot._fullData = Panel.FState.SubFunctionIndexes.map(() => ({ name: 'North', y: [12] }));
  };
  const configure = (facts, rawReceipt = false) => run({ action: 'configure', facts }, { rawReceipt });

  assert.equal((await configure([])).charts[0].series_total, 0);
  assert.deepEqual(Panel.FState.SubFunctionIndexes, []);
  assert.equal((await configure(['Rate'])).charts[0].series_total, 1);
  assert.deepEqual(Panel.FState.SubFunctionIndexes, [5]);
  await configure(['Rate']);
  assert.deepEqual(changes, [[2, false], [5, true]]);

  redraw = false;
  const stale = await configure([], true);
  assert.equal(stale.status, 'AMBIGUOUS', stale.error?.message);
  assert.equal(stale.error.code, 'CUBE_RESULT_UNCONFIRMED');
});

test('Cube chart zoom updates Studio state and resets must restore the rendered ranges', async () => {
  const { run, charts, addElement, showCube } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const defaultX = [-0.5, 1.5], defaultY = [0, 26.32];
  const xaxis = { range: defaultX }, yaxis = { range: defaultY };
  plot._fullLayout = { xaxis, yaxis };
  Panel.FState = { DefaultDotAxisRange: defaultX, DotAxisRange: defaultX, ValueAxisRange: null };
  Panel.SetDotAxisRange = (...range) => { xaxis.range = range; };
  Panel.SetValueAxisRange = (...range) => { yaxis.range = range; };
  let axisUpdateFinished = false;
  Panel.OnAxisRangesChangedAsync = async (...axes) => {
    assert.deepEqual(axes, [true, true]);
    await new Promise(resolve => setImmediate(resolve));
    axisUpdateFinished = true;
  };
  Panel.UpdateZoomControls = () => assert.equal(axisUpdateFinished, true);
  let redraw = false;
  Panel.OnZoomYResetClick = () => {
    if (Panel.FState.ValueAxisRange === null) return;
    Panel.FState.ValueAxisRange = null;
    if (redraw) yaxis.range = defaultY;
  };
  Panel.OnZoomResetClick = () => {
    Panel.OnZoomYResetClick();
    Panel.FState.DotAxisRange = defaultX;
    if (redraw) xaxis.range = defaultX;
  };

  const axis_ranges = { x: [0, 1], y: [5, 15] };
  const zoom = () => run({ action: 'interact', interaction: 'zoom_box', axis_ranges });
  const reset = (interaction, rawReceipt = false) => run({ action: 'interact', interaction }, { rawReceipt });
  for (const interaction of ['reset_y', 'reset_zoom']) {
    Panel.SetDotAxisRange(...axis_ranges.x);
    Panel.SetValueAxisRange(...axis_ranges.y);
    Panel.FState.DotAxisRange = axis_ranges.x;
    Panel.FState.ValueAxisRange = axis_ranges.y;
    const stale = await reset(interaction, true);
    assert.equal(stale.status, 'AMBIGUOUS');
    assert.equal(stale.error.code, 'CUBE_RESULT_UNCONFIRMED');
    showCube();
  }

  redraw = true;
  await zoom();
  assert.equal(axisUpdateFinished, true);
  assert.deepEqual([...Panel.FState.DotAxisRange], axis_ranges.x);
  assert.deepEqual([...Panel.FState.ValueAxisRange], axis_ranges.y);
  assert.deepEqual(structuredClone((await reset('reset_y')).axis_ranges), { x: axis_ranges.x, y: defaultY });
  assert.deepEqual(structuredClone((await reset('reset_zoom')).axis_ranges), { x: defaultX, y: defaultY });
});

test('Cube chart reset_zoom confirms the native reset without a default dot range', async t => {
  const zoomedX = [0, 1], defaultX = [-0.5, 1.5], defaultY = [0, 26.32];
  for (const [label, dotRange, renderedX] of [
    ['X resets in Studio and Plotly', undefined, defaultX],
    ['Studio retains the zoomed X', zoomedX, defaultX],
    ['Plotly retains the zoomed X', undefined, zoomedX],
  ]) {
    await t.test(label, async () => {
      const { run, charts, addElement } = createCubeChartsFixture();
      await run({ action: 'add' });
      const { Panel } = charts[0];
      const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
      const xaxis = { range: zoomedX, autorange: false };
      plot._fullLayout = { xaxis, yaxis: { range: defaultY, autorange: true } };
      Panel.FState = { DotAxisRange: zoomedX, ValueAxisRange: undefined };
      Panel.OnZoomResetClick = () => {
        Panel.FState.DotAxisRange = dotRange;
        xaxis.range = renderedX;
        xaxis.autorange = renderedX === defaultX;
      };

      const receipt = await run({ action: 'interact', interaction: 'reset_zoom' }, { rawReceipt: true });
      if (dotRange === undefined && renderedX === defaultX) {
        assert.equal(receipt.status, 'SUCCEEDED', receipt.error?.code);
        assert.deepEqual(structuredClone(receipt.output.axis_ranges), { x: defaultX, y: defaultY });
      } else {
        assert.equal(receipt.status, 'AMBIGUOUS');
        assert.equal(receipt.error.code, 'CUBE_RESULT_UNCONFIRMED');
      }
    });
  }
});

test('Cube chart interactions map columns before rows and honor the scrolled grid window', async t => {
  for (const [interaction, source, signal, fromRow, fromCol] of [
    ['select_point', 'store', 'element', 1, 0],
    ['highlight_cell', 'store', 'coordinates', 1, 0],
    ['select_point', 'chart', 'class', 1, 0],
    ['highlight_cell', 'chart', 'coordinates', 1, 0],
    ['select_point', 'object', 'element', 3, 5],
    ['highlight_cell', 'object', 'coordinates', 3, 5],
  ]) {
    await t.test(interaction + ' via ' + source, async () => {
      const { run, charts, base, root, addElement } = createCubeChartsFixture();
      await run({ action: 'add' });
      const { Chart, Panel } = charts[0];
      const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
      plot.rect = { ...plot.rect, left: plot.rect.x, top: plot.rect.y };
      plot._fullData = [{ y: [8, 12] }];
      const axis = { _offset: 0, _length: 28, d2p: () => 10 };
      plot._fullLayout = { xaxis: axis, yaxis: axis };

      const cell = addElement(root, 'div');
      cell.rect = { ...cell.rect, y: 40, height: 8 };
      const grid = base.FPivotGrid = { FromRow: fromRow, FromCol: fromCol, FCellEls: [[cell]] };
      if (interaction === 'highlight_cell') {
        const warning = addElement(Panel.el.dom, 'div', { className: 'x-mask-msg', text: 'Превышено число серий' });
        warning.rect = { ...warning.rect, x: 300 };
      }
      Chart.FromPivotIndexes = (col, row, seriesRef, dotRef) => {
        assert.deepEqual([col, row], [fromCol, fromRow]);
        assert.notEqual(source, 'store');
        if (source === 'object') return { SerieIndex: 0, DotIndex: 1 };
        assert.deepEqual([seriesRef.$, dotRef.$], [-1, -1]);
        seriesRef.$ = 0;
        dotRef.$ = 1;
      };
      Chart.ToPivotIndexes = (series, point, colRef, rowRef) => {
        assert.deepEqual([series, point], [0, 1]);
        assert.notEqual(source, 'store');
        if (source === 'object') return { RowIndex: fromRow, ColIndex: fromCol };
        assert.deepEqual([colRef.$, rowRef.$], [-1, -1]);
        colRef.$ = fromCol;
        rowRef.$ = fromRow;
      };
      if (source === 'store') {
        Panel.FStore = {
          ToPivotIndexes(series, point) {
            assert.deepEqual([series, point], [0, 1]);
            return [fromCol, fromRow];
          },
          FromPivotIndexes(col, row) {
            assert.deepEqual([col, row], [fromCol, fromRow]);
            return [0, 1];
          },
        };
      }

      const selecting = interaction === 'select_point';
      const params = selecting ? { series_index: 0, point_index: 1 } : { row_index: fromRow, col_index: fromCol };
      const keys = [];
      const result = await run({ action: 'interact', interaction, ...params }, {
        keyboard: { down: key => keys.push(key), up: key => keys.push(key) },
        click(element) {
          assert.equal(element, selecting ? plot : cell);
          if (signal === 'element') grid.FSelectedEl = cell;
          if (signal === 'class') cell.classList.add('bg-viewers-cube-pivot-cell-item-selected');
          if (signal === 'coordinates') grid.FSelection = { x: fromCol, y: fromRow };
          if (!selecting) plot._fullData[0].selectedpoints = [1];
        },
      });
      assert.deepEqual(keys, ['Alt', 'Alt']);
      assert.deepEqual(structuredClone(result.pivot_cell), { row_index: fromRow, col_index: fromCol });
      assert.deepEqual(structuredClone(result.plot_point), { series_index: 0, point_index: 1 });
    });
  }
});

test('Alt-click that only selects the pivot cell leaves chart highlighting unconfirmed', async t => {
  for (const baseline of ['empty', 'stale']) {
    await t.test(baseline, async () => {
      const { run, charts, base, root, addElement } = createCubeChartsFixture();
      await run({ action: 'add' });
      const { Panel } = charts[0];
      Panel.FStore = { FromPivotIndexes: () => [0, 0] };
      const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
      plot._fullData = [{ y: [-4.5] }];
      const cell = addElement(root, 'div');
      cell.rect = { ...cell.rect, y: 40, height: 8 };
      const grid = base.FPivotGrid = { FCellEls: [[cell]] };
      if (baseline === 'stale') {
        grid.FSelectedEl = cell;
        const marker = addElement(Panel.el.dom, 'div', { className: 'bg-viewers-cube-chart-highlighter' });
        marker.rect = { ...marker.rect, height: 16 };
        plot._fullData[0].selectedpoints = [0];
      }
      const request = { action: 'interact', interaction: 'highlight_cell', row_index: 0, col_index: 0 };
      const clickOnly = {
        rawReceipt: true,
        keyboard: { down() {}, up() {} },
        click(element) {
          assert.equal(element, cell);
          grid.FSelectedEl = cell;
        },
      };
      const receipt = await run(request, clickOnly);
      assert.equal(receipt.status, 'AMBIGUOUS');
      assert.equal(receipt.error.code, 'CUBE_RESULT_UNCONFIRMED');
      assert.match(receipt.error.message, /stage=selection/);
    });
  }
});


test('Alt-click highlights all expanded charts and skips a hidden series', async () => {
  const { run, charts, base, root, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const first = charts.pop();
  const plots = [];
  for (const [title, expanded] of [
    ['Right', true], ['Middle', false], ['Bottom', true],
  ]) {
    const entry = {
      Chart: { ...first.Chart, get_Title: () => title, get_Show: () => expanded },
      Panel: charts.length ? { el: { dom: addElement(root, 'div') } } : first.Panel,
    };
    charts.push(entry);
    entry.Panel.FStore = { FromPivotIndexes: () => [0, 0] };
    const plot = addElement(entry.Panel.el.dom, 'div', { className: 'js-plotly-plot' });
    plot._fullData = [{ name: 'East', y: [-4.5] }];
    plots.push(plot);
  }
  const cell = addElement(root, 'div');
  cell.rect = { ...cell.rect, y: 40, height: 8 };
  const grid = base.FPivotGrid = { FCellEls: [[cell]] };
  const steps = [];
  const markers = [];
  const drawHighlight = index => {
    const panel = charts[index].Panel.el.dom;
    const marker = markers[index] ??= addElement(panel, 'div', { className: 'bg-viewers-cube-chart-highlighter' });
    marker.rect = { ...marker.rect, height: 16 };
    marker.style.display = plots[index]._fullData[0].visible === 'legendonly' ? 'none' : '';
    const restart = 'bg-viewers-cube-chart-highlighter-restart';
    if (marker.classList.contains(restart)) marker.classList.remove(restart);
    else marker.classList.add(restart);
  };
  let drawBottom = false;
  const clickCell = {
    keyboard: { down: key => steps.push('down:' + key), up: key => steps.push('up:' + key) },
    click(element) {
      assert.equal(element, cell);
      steps.push('click');
      grid.FSelectedEl = cell;
      drawHighlight(0);
      if (plots[2]._fullData[0].visible === 'legendonly') drawHighlight(2);
      else drawBottom = true;
    },
    waitForTimeout() {
      if (drawBottom) {
        drawBottom = false;
        drawHighlight(2);
      }
    },
  };
  const request = { action: 'interact', interaction: 'highlight_cell', row_index: 0, col_index: 0 };
  const point = { series_index: 0, point_index: 0 };
  const highlighted = { chart_index: 0, title: 'Right', highlighted: true, skipped_hidden: false, plot_point: point };
  const hidden = { chart_index: 2, title: 'Bottom', highlighted: false, skipped_hidden: true, plot_point: null };
  const both = await run(request, clickCell);
  assert.deepEqual(structuredClone(both.highlighted_charts), [
    highlighted, { ...highlighted, chart_index: 2, title: 'Bottom' },
  ]);
  assert.equal(drawBottom, false);
  plots[2]._fullData[0].visible = 'legendonly';
  steps.length = 0;
  const result = await run(request, clickCell);
  assert.deepEqual(steps, ['down:Alt', 'click', 'up:Alt']);
  assert.deepEqual(structuredClone(result.pivot_cell), { row_index: 0, col_index: 0 });
  assert.deepEqual(structuredClone(result.plot_point), point);
  assert.deepEqual(structuredClone(result.highlighted_charts), [highlighted, hidden]);
  const selected = await run({ ...request, chart_title: 'Bottom' }, clickCell);
  assert.deepEqual(structuredClone(selected.highlighted_charts), [hidden]);
  assert.deepEqual(structuredClone(selected.plot_point), point);
});

test('Cube chart refuses unmapped selections before a chart or grid click', async t => {
  for (const [interaction, indices] of [
    ['highlight_cell', { row_index: 3, col_index: 5 }],
    ['select_point', { series_index: 0, point_index: 0 }],
  ]) {
    await t.test(interaction, async () => {
      const { run, charts, base, root, addElement, fields } = createCubeChartsFixture();
      await run({ action: 'add' });
      assert.equal(fields.HideTotal, true);
      const { Chart, Panel } = charts[0];
      const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
      plot.rect = { ...plot.rect, left: plot.rect.x, top: plot.rect.y };
      plot._fullData = [{ y: [12] }];
      const axis = { _offset: 0, _length: 28, d2p: () => 10 };
      plot._fullLayout = { xaxis: axis, yaxis: axis };
      const cell = addElement(root, 'div');
      cell.rect = { ...cell.rect, y: 40, height: 8 };
      base.FPivotGrid = { FromRow: 3, FromCol: 5, FCellEls: [[cell]] };
      Chart.FromPivotIndexes = () => null;
      Chart.ToPivotIndexes = () => ({ RowIndex: 2, ColIndex: 5 });

      const gestures = [];
      const receipt = await run({ action: 'interact', interaction, ...indices }, {
        rawReceipt: true,
        click: () => gestures.push('click'),
        keyboard: { down: () => gestures.push('down'), up: () => gestures.push('up') },
      });
      assert.equal(receipt.status, 'NOT_APPLIED', receipt.error?.message);
      assert.equal(receipt.error.code, 'CUBE_CHART_POINT_NOT_FOUND');
      assert.equal(receipt.effect_possible, false);
      assert.equal(receipt.cleanup_complete, true);
      assert.deepEqual(gestures, []);
    });
  }
});

test('Cube chart move and rotate pass the chart controller entry', async () => {
  const { run, fields, charts, chartController } = createCubeChartsFixture();
  await run({ action: 'add' });
  chartController.MoveLeft = entry => {
    assert.equal(entry, charts[0]);
    fields.Position = 1;
  };
  chartController.MovePivot = entry => {
    assert.equal(entry, charts[0]);
    chartController.ChartGroupPosition = 1;
  };
  assert.equal((await run({ action: 'move', direction: 'left' })).charts[0].position, 1);
  assert.equal((await run({ action: 'move', direction: 'rotate' })).chart_group_position, 1);
});

test('Cube chart refuses rotation disabled by the refreshed Studio menu or missing a group destination', async t => {
  for (const disabled of [true, false]) {
    await t.test(disabled ? 'disabled menu item' : 'undefined group destination', async () => {
      const { run, charts, fields, chartController } = createCubeChartsFixture();
      await run({ action: 'add' });
      const { Panel } = charts[0];
      fields.Position = 6;
      Object.assign(Panel, { Position: 6, InGroupPosition: 0, Items: { mniMovePivot: { disabled: false } } });
      chartController.UpdateMenuMoveItems = panel => {
        assert.equal(panel, Panel);
        panel.Items.mniMovePivot.disabled = disabled;
      };
      chartController.GetPivotedPosition = (position, inGroupPosition) => {
        assert.equal(position, 6);
        assert.equal(inGroupPosition, 0);
        return { Position: position, GroupPosition: undefined };
      };
      let pivots = 0;
      chartController.MovePivot = () => {
        pivots++;
        throw new Error('Missing group position');
      };

      const receipt = await run({ action: 'move', direction: 'rotate' }, { rawReceipt: true });
      assert.equal(receipt.status, 'NOT_APPLIED', receipt.error?.code);
      assert.equal(receipt.error.code, 'CUBE_CHART_UNAVAILABLE');
      assert.equal(receipt.effect_possible, false);
      assert.equal(pivots, 0);
    });
  }
});

test('Cube chart rotates a chart in a group when Studio permits it', async () => {
  const { run, charts, fields, chartController } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Panel } = charts[0];
  fields.Position = 3;
  Object.assign(Panel, { Position: 3, InGroupPosition: 1, Items: { mniMovePivot: { disabled: false } } });
  chartController.GetPivotedPosition = () => ({ Position: 3, GroupPosition: 1 });
  let pivots = 0;
  chartController.MovePivot = entry => {
    assert.equal(entry, charts[0]);
    pivots++;
    chartController.ChartGroupPosition = 1;
  };

  const result = await run({ action: 'move', direction: 'rotate' });
  assert.equal(result.chart_group_position, 1);
  assert.equal(pivots, 1);
});

test('Cube chart refuses unavailable moves and allows subsequent operations in the same session', async () => {
  const { run, charts, fields, chartController, addElement, showCube, graphRoot } = createCubeChartsFixture();
  await run({ action: 'add' });
  let calls = 0;
  chartController.MoveLeft = () => { calls++; };
  const button = addElement(charts[0].Panel.el.dom, 'button', { tid: 'ChartPanel;btnMoveLeft' });
  const move = { action: 'move', direction: 'left' };
  async function checkRefusal(expectedCalls) {
    const receipt = await run(move, { rawReceipt: true });
    assert.equal(receipt.status, 'NOT_APPLIED', receipt.error?.message);
    assert.equal(receipt.error.code, 'CUBE_CHART_UNAVAILABLE');
    assert.equal(receipt.effect_possible, false);
    assert.equal(receipt.cleanup_complete, true);
    assert.equal(graphRoot.style.display, '');
    assert.equal(calls, expectedCalls);
    showCube();
  }
  button.disabled = true;
  await checkRefusal(0);
  button.disabled = false;
  button.style.display = 'none';
  await checkRefusal(0);
  button.remove();
  await checkRefusal(1);
  delete chartController.MoveLeft;
  await checkRefusal(1);
  chartController.MoveLeft = () => { fields.Position = 1; };
  assert.equal((await run(move)).charts[0].position, 1);
});

test('Cube chart single tooltip appears over the selected grouped bar', async () => {
  const { run, charts, base, root, addElement, globals } = createCubeChartsFixture();
  Object.assign(globals, { innerWidth: 500, innerHeight: 400 });
  await run({ action: 'add' });
  const { Panel } = charts[0];
  const toggle = addElement(root, 'button');
  toggle.rect = { x: 110, y: 38, width: 25, height: 10 };
  base.Items.btnChartToggle = { el: { dom: toggle } };

  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  plot.rect = { ...plot.rect, left: 20, top: 20 };
  plot._fullData = ['A', 'B'].map(name => ({ name, type: 'bar', x: ['North'], y: [10] }));
  plot.calcdata = [[{ x: -0.225, p: 0, b: 0, s: 10 }], [{ x: 0.225, p: 0, b: 0, s: 10 }]];
  const xToPixel = value => 60 + value * 100;
  plot._fullLayout = {
    xaxis: { c2p: xToPixel, _offset: 0, _length: 120 },
    yaxis: { c2p: value => 25 - value * 2, _offset: 0, _length: 28 },
  };
  const tip = addElement(Panel.el.dom, 'div', { className: 'bg-plotly-tooltip', text: 'North A 10' });
  tip.rect = { x: 25, y: 21, width: 60, height: 12, left: 25, top: 21, right: 85, bottom: 33 };
  Panel.FTooltip = { FPanel: { el: { dom: tip } } };
  tip.style.display = 'none';

  const request = { action: 'interact', interaction: 'hover_tooltip', series_index: 0, point_index: 0 };
  const hover = async barCenter => {
    const result = await run(request, {
      move(x, y) {
        const hit = Math.abs(x - (plot.rect.left + xToPixel(barCenter))) <= 10 && y >= 25 && y <= 45;
        tip.style.display = hit ? '' : 'none';
      },
    });
    assert.equal(result.tooltip_visible, true);
    assert.equal(result.tooltip_text, 'North A 10');
  };
  await hover(-0.225);
  plot.calcdata[0][0].x = Infinity;
  await hover(0);
});

test('Cube chart toggle collapses the selected panel and opens its vertical container before expanding it', async () => {
  const { run, charts, fields, chartController } = createCubeChartsFixture();
  await run({ action: 'add', title: 'Bottom' });
  const [entry] = charts;
  const calls = [];
  let collapsed = false;
  let containerCollapsed = false;
  entry.Panel.View = {
    getCollapsed: () => collapsed,
    collapse() {
      calls.push('collapse panel');
      collapsed = 'bottom';
      fields.Show = false;
    },
    expand() {
      calls.push('expand panel');
      collapsed = false;
      fields.Show = true;
    },
  };
  chartController.FVertContainerItems = [entry];
  chartController.FVertContainer = {
    getCollapsed: () => containerCollapsed,
    expand() {
      calls.push('expand container');
      containerCollapsed = false;
    },
  };
  entry.Chart.set_Show = value => { fields.Show = value; };
  const toggle = { action: 'toggle', chart_title: 'Bottom' };

  assert.equal((await run({ ...toggle, expanded: false })).charts[0].expanded, false);
  assert.equal(collapsed, 'bottom');

  containerCollapsed = 'right';
  assert.equal((await run({ ...toggle, expanded: true })).charts[0].expanded, true);
  assert.equal(collapsed, false);
  assert.equal(containerCollapsed, false);
  assert.deepEqual(calls, ['collapse panel', 'expand container', 'expand panel']);
});

test('Cube chart toggle is unconfirmed when Show changes but the panel stays expanded', async () => {
  const { run, charts, fields } = createCubeChartsFixture();
  await run({ action: 'add' });
  const [{ Chart, Panel }] = charts;
  Panel.View = { getCollapsed: () => false, collapse() {}, expand() {} };
  Chart.set_Show = value => { fields.Show = value; };

  const receipt = await run({ action: 'toggle', chart_index: 0, expanded: false }, { rawReceipt: true });
  assert.equal(fields.Show, false);
  assert.equal(receipt.status, 'AMBIGUOUS');
  assert.equal(receipt.error.code, 'CUBE_RESULT_UNCONFIRMED');
});

test('Cube chart toggle all reconciles Show for the bottom panel', async t => {
  for (const expanded of [true, false]) {
    await t.test(expanded ? 'expand all' : 'collapse all', async () => {
      const { run, charts, fields, chartController, root, addElement } = createCubeChartsFixture();
      await run({ action: 'add' });
      fields.Show = !expanded;
      let bottomShown = !expanded;
      const actions = [];
      charts[0].Chart.set_Show = () => assert.fail('Show is already in sync for the first chart');
      charts.push({
        Chart: {
          ...charts[0].Chart,
          get_Title: () => 'Bottom',
          get_Position: () => 8,
          get_Show: () => bottomShown,
          set_Show: value => { actions.push('bottom Show'); bottomShown = value; },
        },
        Panel: { el: { dom: addElement(root, 'div') } },
      });
      const method = expanded ? 'ExpandAllCharts' : 'CollapseAllCharts';
      chartController[method] = () => { actions.push(method); fields.Show = expanded; };

      const result = await run({ action: 'toggle', expanded });
      assert.deepEqual(Array.from(result.charts, chart => chart.expanded), [expanded, expanded]);
      assert.deepEqual(actions, [method, 'bottom Show']);
    });
  }
});

test('Cube chart legend counts only shown series and preserves all series indices', async () => {
  const { run, charts, addElement, globals } = createCubeChartsFixture();
  await run({ action: 'add' });
  const plot = addElement(charts[0].Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  plot._fullData = ['North', 'East', 'West'].map(name => ({ name, y: Array(10).fill(1), visible: true }));
  globals.Plotly = {
    restyle(target, { visible }, indices) {
      indices.forEach((index, i) => { target._fullData[index].visible = visible[i]; });
    },
  };
  const legend = { action: 'legend' };
  const hidden = (await run({ ...legend, legend_action: 'hide', series_index: 1 })).charts[0];
  assert.deepEqual([hidden.series_count, hidden.points_count], [2, 20]);
  assert.deepEqual(Array.from(hidden.series, ({ visible }) => visible), [true, false, true]);
  const allHidden = (await run({ ...legend, legend_action: 'hide_all' })).charts[0];
  assert.deepEqual([allHidden.series_count, allHidden.points_count], [0, 0]);
  assert.equal(allHidden.series_total, 3);
  assert.equal(allHidden.series_truncated, false);
  assert.deepEqual(Array.from(allHidden.series, ({ index, visible }) => [index, visible]),
    [[0, false], [1, false], [2, false]]);
});

test('Cube chart keeps a series hidden through PNG export and restores visibility on reopen', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const artifacts = await mkdtemp(join(tmpdir(), 'cube-charts-'));
  t.after(() => rm(artifacts, { recursive: true, force: true }));
  const { run, charts, addElement, globals, showCube, graphRoot } = createCubeChartsFixture({ artifacts });
  await run({ action: 'add' });
  const { Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const initialSeries = () => ['North', 'East'].map(name => ({ name, y: [1], visible: true }));
  plot._fullData = initialSeries();
  globals.Plotly = {
    restyle(target, { visible }, [index]) {
      target._fullData[index].visible = visible[0];
    },
  };
  let visibilityAtExport;
  Panel.OnExportPNGClick = () => {
    assert.equal(graphRoot.style.display, 'none');
    visibilityAtExport = plot._fullData[0].visible;
  };
  const waitForEvent = async event => {
    assert.equal(event, 'download');
    return {
      saveAs: path => writeFile(path, Buffer.from('89504e470d0a1a0a1100', 'hex')),
      failure: async () => null,
      delete: async () => {},
    };
  };

  const hidden = await run({ action: 'legend', legend_action: 'hide', series_index: 0, return_to_scenario: false });
  assert.equal(hidden.returned_to_scenario, false);
  assert.equal(hidden.charts[0].series[0].visible, false);
  const exported = await run({ action: 'export', format: 'png', return_to_scenario: true }, { waitForEvent });
  assert.equal(visibilityAtExport, 'legendonly');
  assert.equal(exported.returned_to_scenario, true);
  assert.deepEqual(Array.from(exported.charts[0].series, ({ visible }) => visible), [false, true]);
  assert.equal(exported.export.signature_verified, true);
  assert.equal(graphRoot.style.display, '');

  // Studio recreates the plot with default visibility on re-entry.
  plot._fullData = initialSeries();
  showCube();
  const reopened = await run({ action: 'read' });
  assert.deepEqual(Array.from(reopened.charts[0].series, ({ visible }) => visible), [true, true]);
});

test('Cube chart receipt reports omitted hidden series when the inventory exceeds the wire budget', async () => {
  const { run, charts, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const plot = addElement(charts[0].Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const total = 1000;
  plot._fullData = Array.from({ length: total }, (_, index) => ({
    name: ('Series ' + index).padEnd(200, 'x'), y: [1], visible: 'legendonly',
  }));
  const { charts: [chart] } = await run({ action: 'read' });
  assert.equal(chart.series_count, 0);
  assert.ok(chart.series.length < total);
  assert.equal(chart.series_total, total);
  assert.equal(chart.series_truncated, true);
  assert.equal(chart.truncated_series, false);
});

test('Cube chart legend resets a series already rendered in its default color', async t => {
  for (const [name, override] of [['default color', null], ['custom color matching the default', '#1f77b4ff']]) {
    await t.test(name, async () => {
      const { run, charts, addElement } = createCubeChartsFixture();
      await run({ action: 'add' });
      const { Panel } = charts[0];
      const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
      const defaultColor = '#1f77b4';
      const trace = { name: 'Amount', type: 'bar', y: [12], marker: { color: override ?? defaultColor } };
      plot.data = plot._fullData = [trace];
      Panel.FTheme = { ColorWay: [defaultColor] };
      Panel.FClickedTraceInfo = null;
      let savedColor = override;
      let resets = 0;
      Panel.OnTraceColorReset = () => {
        assert.equal(Panel.FClickedTraceInfo.TraceIndex, 0);
        trace.marker.color = defaultColor;
        savedColor = null;
        resets++;
      };

      const result = await run({ action: 'legend', legend_action: 'reset_color', series_index: 0 });
      assert.equal(result.charts[0].series[0].color, defaultColor);
      assert.equal(savedColor, null);
      assert.equal(resets, 1);
    });
  }
});

test('Cube chart legend uses the native trace menu and waits for rendered colors', async () => {
  const { run, charts, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Chart, Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const bars = { name: 'Amount', type: 'bar', y: [12], marker: { color: '#1f77b4' } };
  const line = { name: 'Total', type: 'scatter', mode: 'lines', y: [32], line: { color: '#ff7f0e' } };
  const inputLine = { name: 'Total', type: 'scatter', mode: 'lines', y: [32] };
  plot._fullData = [bars, line];
  plot.data = [bars, inputLine];
  Chart.GetSeriesParams = () => [];
  Panel.FTheme = { ColorWay: ['#1f77b4', '#ff7f0e'] };
  Panel.FClickedTraceInfo = null;
  const calls = [];
  let restyle;
  Panel.OnTraceColorApply = (sender, hex) => {
    assert.equal(sender, null);
    assert.deepEqual({ ...Panel.FClickedTraceInfo }, { Trace: line, TraceIndex: 1, DotIndex: 0 });
    calls.push(['set', hex]);
    restyle = () => { line.line.color = 'rgb(18, 52, 86)'; };
  };
  Panel.OnTraceColorReset = () => {
    assert.equal(Panel.FClickedTraceInfo.Trace, inputLine);
    assert.equal(Panel.FClickedTraceInfo.TraceIndex, 1);
    assert.equal(Panel.FClickedTraceInfo.DotIndex, 0);
    calls.push(['reset']);
    restyle = () => {
      line.line.color = '#ffffff';
      restyle = () => { line.line.color = '#ff7f0e'; };
    };
  };
  const waitForTimeout = () => {
    assert.equal(typeof restyle, 'function');
    const render = restyle;
    restyle = undefined;
    render();
  };
  const legend = { action: 'legend', series_index: 1 };
  const set = await run({ ...legend, legend_action: 'set_color', color: '#123456' }, { waitForTimeout });
  assert.equal(set.charts[0].series[1].color, '#123456');
  const reset = await run({ ...legend, legend_action: 'reset_color' }, { waitForTimeout });
  assert.equal(reset.charts[0].series[1].color, '#ff7f0e');
  assert.equal(reset.charts[0].series[0].color, '#1f77b4');
  assert.deepEqual(calls, [['set', '#123456'], ['reset']]);
});

test('Cube chart legend applies the picker color and returns opaque hex8 as hex6', async () => {
  const { run, charts, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const trace = { name: 'Amount', type: 'bar', y: [12], marker: { color: '#1f77b4' } };
  const inputTrace = { name: 'Amount', type: 'bar', y: [12] };
  plot._fullData = [trace];
  plot.data = [inputTrace];
  Panel.FClickedTraceInfo = null;
  const calls = [];
  const selector = {
    setValue(color) { calls.push(['setValue', color]); },
    fireEvent(event, sender, color) {
      assert.equal(sender, selector);
      calls.push([event, color]);
      trace.marker.color = '#ff3366ff';
    },
  };
  Panel.ShowColorPicker = () => {
    assert.equal(Panel.FClickedTraceInfo.Trace, inputTrace);
    assert.equal(Panel.FClickedTraceInfo.TraceIndex, 0);
    assert.equal(Panel.FClickedTraceInfo.DotIndex, 0);
    assert.ok(Number.isFinite(Panel.FClickedTraceInfo.Pos?.pageX));
    assert.ok(Number.isFinite(Panel.FClickedTraceInfo.Pos?.pageY));
    const menu = addElement(Panel.el.dom, 'div', { className: 'x-menu' });
    Panel.FColorPicker = {
      down(query) {
        assert.equal(query, 'bg_selector');
        return selector;
      },
      hide() {
        calls.push(['hide']);
        menu.remove();
      },
    };
  };

  const result = await run({ action: 'legend', legend_action: 'set_color', series_index: 0, color: '#ff3366' });
  assert.equal(result.charts[0].series[0].color, '#ff3366');
  assert.deepEqual(calls, [['setValue', '#ff3366'], ['ok', '#ff3366'], ['hide']]);
});

test('Cube chart legend waits for first picker render and applies the color before hiding', async () => {
  const { run, charts, addElement, globals } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const trace = { name: 'Amount', type: 'bar', y: [12], marker: { color: '#1f77b4' } };
  plot.data = plot._fullData = [trace];
  const calls = [];
  let value, hidden = false, ticks = 0;
  const selector = {
    rendered: false,
    setValue(color) { value = color + 'ff'; },
    getValue() { return value; },
    fireEvent(event, sender, color) {
      assert.equal(event, 'ok');
      void Panel.OnTraceColorApply(sender, color);
    },
  };
  Panel.ShowColorPicker = () => {
    const original = Panel.FClickedTraceInfo.Trace.marker.color;
    calls.push(['show', Panel.FClickedTraceInfo.OriginalColor]);
    Panel.FColorPicker = {
      queryById: id => id === 'colorselector' ? selector : null,
      down: () => selector,
      hide() { hidden = true; calls.push(['hide']); },
    };
    globals.setTimeout = (resolve, ms) => {
      assert.equal(ms, 10);
      if (++ticks === 35) selector.rendered = true;
      if (ticks === 36) {
        selector.setValue(original);
        calls.push(['render', value]);
      }
      resolve();
    };
  };
  Panel.OnTraceColorApply = async (sender, color) => {
    const rendered = sender.rendered;
    await new Promise(resolve => setTimeout(resolve, 5));
    if (!rendered || hidden || color !== value) return;
    trace.marker.color = color;
    calls.push(['apply', color]);
  };

  Panel.FTheme = { ColorWay: ['#1f77b4'] };
  Panel.OnTraceColorReset = () => { trace.marker.color = '#1f77b4'; };
  const legend = { action: 'legend', series_index: 0 };
  const result = await run({ ...legend, legend_action: 'set_color', color: '#ff00aa' });
  assert.equal(result.charts[0].series[0].color, '#ff00aa');
  assert.deepEqual(calls, [['show', '#1f77b4'], ['render', '#1f77b4ff'], ['apply', '#ff00aaff'], ['hide']]);
  const reset = await run({ ...legend, legend_action: 'reset_color' });
  assert.equal(reset.charts[0].series[0].color, '#1f77b4');
});

test('Cube chart legend keeps the chart API fallback for series colors', async () => {
  const { run, charts, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Chart, Panel } = charts[0];
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  const trace = { name: 'Amount', type: 'bar', y: [12], marker: { color: '#1f77b4' } };
  plot._fullData = [trace];
  Chart.GetSeriesParams = () => ({ HeaderID: 'amount' });
  Chart.SetSerieColor = (header, color) => {
    assert.equal(header, 'amount');
    assert.equal(color, 0x563412);
    trace.marker.color = '#123456';
  };
  Chart.ResetSerieColor = header => {
    assert.equal(header, 'amount');
    trace.marker.color = '#1f77b4';
  };
  const legend = { action: 'legend', series_index: 0 };
  const set = await run({ ...legend, legend_action: 'set_color', color: '#123456' });
  assert.equal(set.charts[0].series[0].color, '#123456');
  const reset = await run({ ...legend, legend_action: 'reset_color' });
  assert.equal(reset.charts[0].series[0].color, '#1f77b4');
});

test('Cube chart add, configure and read use Studio boolean DragMode', async () => {
  const { run, writes } = createCubeChartsFixture();
  const added = await run({ action: 'add' });
  assert.equal(added.charts[0].drag_mode, 'zoom');
  const configured = await run({ action: 'configure', drag_mode: 'pan' });
  assert.equal(configured.charts[0].drag_mode, 'pan');
  assert.equal((await run({ action: 'read' })).charts[0].drag_mode, 'pan');
  await run({ action: 'configure', drag_mode: 'zoom' });
  assert.equal((await run({ action: 'read' })).charts[0].drag_mode, 'zoom');
  assert.deepEqual(writes, [['DragMode', true], ['DragMode', false]]);
});

test('Cube chart configure refreshes native headers before applying facts and plot modes', async () => {
  const { run, charts, fields, globals, addElement } = createCubeChartsFixture();
  await run({ action: 'add' });
  const { Chart, Panel } = charts[0];
  const calls = [];
  Panel.FState = { SubFunctionIndexes: [] };
  Panel.FTooltip = { AnchorMode: 0 };
  Panel.FStore = { Clear: () => calls.push('clear') };
  Panel.FPivotDataSource = { CaseStore: { SubFunctions: [{ CaseName: 'Amount', SubFunctionIndex: 0 }] } };
  for (const name of ['HideTotal', 'HideSubLevels', 'SeriesPosition']) {
    Chart['set_' + name] = value => { fields[name] = value; };
    Panel.FStore['Set' + name] = async value => {
      await Promise.resolve();
      fields[name] = value;
      calls.push(name);
    };
  }
  for (const name of ['ChartType', 'MaxSeriesCount', 'MaxDotsCount', 'TooltipMode']) {
    Chart['set_' + name] = value => { fields[name] = value; };
  }
  Panel.UpdateDefaultDotAxisRange = () => {
    assert.equal(Panel.FState.ChartType, 0);
    calls.push('default X');
  };
  let plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  plot._fullLayout = { hovermode: 'closest' };
  Panel.UpdateChart = async refresh => {
    assert.equal(refresh, true);
    assert.equal(Panel.FState.MaxSeriesCount, 5);
    assert.equal(Panel.FState.MaxDotsCount, 10);
    assert.equal(Panel.FState.DragMode, true);
    await new Promise(resolve => setImmediate(resolve));
    plot.remove();
    plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
    plot._fullLayout = { hovermode: 'closest' };
    calls.push('refresh');
  };
  Panel.OnCaseCheckChange = (_item, index, enabled) => {
    assert.equal(enabled, true);
    Panel.FState.SubFunctionIndexes.push(index);
    calls.push('fact');
  };
  Panel.SetTooltipDisabled = disabled => {
    assert.equal(disabled, false);
    assert.equal(Panel.FState.TooltipMode, 0);
    assert.equal(Panel.FTooltip.AnchorMode, 1);
    calls.push('tooltip');
  };
  globals.Plotly = {
    relayout(target, changes) {
      assert.equal(target, plot);
      Object.assign(target._fullLayout, changes);
    },
  };

  const result = await run({
    action: 'configure', chart_type: 'lines', series_position: 'rows', show_totals: true, show_sublevels: false,
    limits: { series: 5, points: 10 }, facts: ['Amount'], tooltip_mode: 'group', drag_mode: 'pan',
  });
  assert.deepEqual(calls, ['default X', 'SeriesPosition', 'clear', 'HideTotal', 'HideSubLevels', 'refresh', 'fact', 'tooltip']);
  const [chart] = result.charts;
  assert.equal(chart.series_position, 'rows');
  assert.equal(chart.show_totals, true);
  assert.equal(chart.show_sublevels, false);
  assert.equal(plot._fullLayout.hovermode, 'x unified');
  assert.equal(plot._fullLayout.dragmode, 'pan');
});

test('Cube chart tooltip mode changes Plotly and the visible tooltip without reopening', async () => {
  const { run, charts, fields, globals, base, root, addElement } = createCubeChartsFixture();
  Object.assign(globals, { innerWidth: 500, innerHeight: 400 });
  await run({ action: 'add' });
  const { Chart, Panel } = charts[0];
  Chart.set_TooltipMode = mode => { fields.TooltipMode = mode; };
  Panel.FState = { TooltipMode: 1 };
  const calls = [];
  Panel.SetTooltipDisabled = disabled => {
    calls.push([disabled, Panel.FState.TooltipMode]);
  };

  const toggle = addElement(root, 'button');
  toggle.rect = { x: 110, y: 38, width: 25, height: 10 };
  base.Items.btnChartToggle = { el: { dom: toggle } };
  const plot = addElement(Panel.el.dom, 'div', { className: 'js-plotly-plot' });
  plot.rect = { ...plot.rect, left: plot.rect.x, top: plot.rect.y };
  plot._fullData = [{ y: [12] }, { y: [9] }];
  const axis = { _offset: 0, _length: 28, d2p: () => 10 };
  plot._fullLayout = { xaxis: axis, yaxis: axis, hovermode: 'closest' };
  const tip = addElement(Panel.el.dom, 'div', { className: 'bg-plotly-tooltip' });
  tip.rect = { left: 250, top: 21, right: 310, bottom: 33, x: 250, y: 21, width: 60, height: 12 };
  tip.style.display = 'none';
  const content = addElement(tip, 'div', { className: 'bg-viewers-cube-chart-tooltip' });
  content.rect = { ...tip.rect };
  Panel.FTooltip = { FPanel: { el: { dom: tip } } };
  let redraw = true;
  globals.Plotly = {
    relayout(target, { hovermode }) {
      assert.equal(target, plot);
      if (redraw) target._fullLayout.hovermode = hovermode;
    },
  };

  for (const [mode, hovermode, text] of [
    ['group', 'x unified', 'North A 12 B 9'],
    ['single', 'closest', 'A 12'],
    ['none', false, undefined],
    ['group', 'x unified', 'North A 12 B 9'],
  ]) {
    const result = await run({ action: 'configure', tooltip_mode: mode });
    assert.equal(result.charts[0].tooltip_mode, mode);
    assert.equal(plot._fullLayout.hovermode, hovermode);
    const hover = await run({ action: 'interact', interaction: 'hover_tooltip', series_index: 0, point_index: 0 }, {
      move(x) {
        const current = plot._fullLayout.hovermode;
        tip.style.display = x < 110 && current ? '' : 'none';
        content.textContent = current === 'x unified' ? 'A 12 B 9' : 'A 12';
        tip.textContent = 'North ' + content.textContent;
      },
    });
    assert.equal(hover.tooltip_visible, mode !== 'none');
    assert.equal(hover.tooltip_text, text);
  }
  assert.deepEqual(calls, [[false, 0], [false, 1], [true, 2], [false, 0]]);

  redraw = false;
  const stale = await run({ action: 'configure', tooltip_mode: 'single' }, { rawReceipt: true });
  assert.equal(stale.status, 'AMBIGUOUS');
  assert.equal(stale.error.code, 'CUBE_RESULT_UNCONFIRMED');
});

test('Cube chart add waits out a loading mask and add and rename refresh the panel title', async () => {
  const { run, writes, charts, fields, addLoadingMask } = createCubeChartsFixture();
  const titles = [];
  let mask;
  const result = await run({ action: 'add', title: 'Выручка' }, {
    async evaluate(expression, evaluate) {
      const state = await evaluate(expression);
      if (state?.count === 1 && state.index === 0) {
        mask = addLoadingMask();
        const { Panel } = charts[0];
        Panel.FState = { Title: fields.Title };
        Panel.UpdateChart = async refresh => {
          assert.equal(refresh, true);
          await new Promise(resolve => setImmediate(resolve));
          titles.push(Panel.FState.Title);
        };
      }
      return state;
    },
    waitForTimeout(ms) {
      if (mask?.isConnected) {
        assert.deepEqual(writes, []);
        mask.remove();
      }
      return new Promise(resolve => setTimeout(resolve, ms));
    },
  });
  assert.ok(mask && !mask.isConnected);
  assert.equal(result.charts.length, 1);
  assert.equal(result.charts[0].title, 'Выручка');
  assert.deepEqual(writes, [['Title', 'Выручка']]);
  assert.deepEqual(titles, ['Выручка']);
  const renamed = await run({ action: 'rename', title: 'Продажи' });
  assert.equal(renamed.charts[0].title, 'Продажи');
  assert.deepEqual(titles, ['Выручка', 'Продажи']);
});

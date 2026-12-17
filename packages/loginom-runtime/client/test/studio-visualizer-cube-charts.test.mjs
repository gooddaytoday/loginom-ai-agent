import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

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
  const makeChart = (title, text) => {
    const panel = addElement(root, 'div');
    const plot = addElement(panel, 'div', { className: 'js-plotly-plot' });
    const layer = addElement(plot, 'g', { className: 'hoverlayer' });
    const tip = addElement(layer, 'g', { className: 'hovertext', text });
    tip.rect = { x: 10, y: 20, width: 40, height: 12, left: 10, top: 20, right: 50, bottom: 32 };
    const fields = {
      Title: title, ChartType: 0, Show: true, Position: 0, SeriesPosition: 0, HideTotal: true, HideSubLevels: false,
      MaxSeriesCount: 100, MaxDotsCount: 1000, TooltipMode: 1, DragMode: false, PanelWidth: 350, PanelHeight: 180,
      AxisRanges: { x: [0, 1], y: [-4, 4] },
    };
    const Chart = Object.fromEntries(Object.keys(fields).map(key => ['get_' + key, () => fields[key]]));
    return { entry: { Chart, Panel: { el: { dom: panel } } }, fields, tip };
  };
  const first = makeChart('Один', 'Север 12');
  const second = makeChart('Два', 'Юг 24');
  const base = { FStatus: 4, FCubeChartController: { FCharts: [first.entry, second.entry], ChartGroupPosition: 0 } };
  const inspect = async (step, arg) => structuredClone(await runInNewContext(`
    (${cubeChartsSurface})({base,root,step,arg,clear:()=>true,rt:(${studioBrowserRuntime})(task),task})
  `, { ...globals, root, base, task, step, arg, innerWidth: 500, innerHeight: 400 }));
  assert.deepEqual(await inspect('hover', { index: 1 }), {
    tooltip_visible: true, tooltip_text: 'Юг 24', tooltip_truncated: false, tooltip_position: { x: 10, y: 20 },
  });
  second.fields.TooltipMode = 2;
  assert.equal(await inspect('hover', { index: 1 }), null);
  second.tip.remove();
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

function createCubeChartsFixture() {
  const { workspaceContext, document, workflow, controller, prepReceipt, addElement, globals } = createStudioFixture();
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
      mouse: { click: () => charts.push({ Chart, Panel: { el: { dom: addElement(root, 'div') } } }) },
      waitForTimeout: pageOverrides.waitForTimeout ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
    };
    const task = { ...prepared.browserTask, operationId, deadline: Date.now() + 5500 };
    const receipt = await runInNewContext(op.browserCode(task), { page });
    assert.equal(receipt.status, 'SUCCEEDED', receipt.error?.message);
    validateActionParameters(op.action.output_schema, receipt.output, 'output');
    op.validateReceipt({ id: operationId, ...prepared }, receipt);
    return receipt.output;
  }
  return { run, writes, addLoadingMask: () => addElement(root, 'div', { className: 'x-mask' }) };
}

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

test('Cube chart add waits out a loading mask before applying the title once', async () => {
  const { run, writes, addLoadingMask } = createCubeChartsFixture();
  let mask;
  const result = await run({ action: 'add', title: 'Выручка' }, {
    async evaluate(expression, evaluate) {
      const state = await evaluate(expression);
      if (state?.count === 1 && state.index === 0) mask = addLoadingMask();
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
});

import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_COMMON_REFUSALS, CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt,
  createCubeSurface, openCubeCard, selectCubeCard,
} from './visualizer-cube-common.mjs';
import {
  beforeChartExport, cleanupChartExport, cubeChartFormats, downloadCubeChart,
  finalizeCubeChartExport, prepareCubeChartExport,
} from './visualizer-cube-charts-export.mjs';
import { cubeChartsSurface } from './visualizer-cube-charts-browser.mjs';
import { USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';

const key = 'visualizer.cube_charts';
const uncertain = 'CUBE_RESULT_UNCONFIRMED';
const opt = (...values) => ({ enum: values });
const bool = { type: 'boolean' };
const text = { type: 'string' };
const label = { ...text, minLength: 1, maxLength: 200 };
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const chartIndex = { ...count, maximum: 2 };
const range = { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } };
const axisRanges = studioObjectSchema({ x: range, y: range });
const limit = { type: 'integer', minimum: 1, maximum: 1000 };
const hex = { ...text, pattern: '^#[0-9a-fA-F]{6}$' };
const types = ['lines', 'area', 'spline', 'columns', 'area_spline', 'scatter'];
const config = {
  chart_type: opt(...types), series_position: opt('columns', 'rows'), show_totals: bool, show_sublevels: bool,
  facts: { type: 'array', maxItems: 100, uniqueItems: true, items: label },
  limits: studioObjectSchema({ series: limit, points: limit }, []),
  tooltip_mode: opt('group', 'single', 'none'), drag_mode: opt('zoom', 'pan'),
};
const target = { chart_index: chartIndex, chart_title: label };
const indexes = { series_index: count, point_index: count, row_index: count, col_index: count };
const gestures = {
  hover_tooltip: ['series_index', 'point_index'],
  select_point: ['series_index', 'point_index'],
  highlight_cell: ['row_index', 'col_index'],
  zoom_box: ['axis_ranges'], pan_drag: ['axis_ranges'],
  zoom_in: [], zoom_out: [], reset_y: [], reset_zoom: [],
};
const actions = {
  read: target, add: { title: label }, configure: { ...target, ...config }, rename: { ...target, title: label },
  delete: target, toggle: { ...target, expanded: bool }, move: { ...target, direction: opt('left', 'right', 'up', 'down', 'rotate') },
  legend: { ...target, series_index: count,
    legend_action: opt('show', 'hide', 'toggle', 'show_all', 'hide_all', 'invert', 'set_color', 'reset_color'), color: hex },
  interact: { ...target, interaction: opt(...Object.keys(gestures)), ...indexes, axis_ranges: axisRanges },
  export: { ...target, format: opt(...cubeChartFormats), file_name: { ...text, maxLength: 64 } },
};
const required = { rename: ['title'], toggle: ['expanded'], move: ['direction'], legend: ['legend_action'],
  interact: ['interaction'], export: ['format'] };
const refusals = [
  ...CUBE_COMMON_REFUSALS, 'CUBE_CHART_NOT_FOUND', 'CUBE_CHART_REQUIRED', 'CUBE_CHART_LIMIT_REACHED',
  'CUBE_CHART_LIMIT_INVALID', 'CUBE_CHART_UNAVAILABLE', 'CUBE_CHART_FACT_NOT_FOUND', 'CUBE_CHART_POINT_NOT_FOUND',
  'CUBE_CHART_SERIES_NOT_FOUND', 'CUBE_CHART_AXIS_INVALID', 'CHART_EXPORT_DIRECTORY_INVALID',
  'CHART_EXPORT_FILE_NAME_INVALID', 'CHART_EXPORT_INTERRUPTED', 'CHART_EXPORT_INVALID_SIGNATURE',
].join(', ');
const cubeViewChain =
  'Studio 7.4.2 resets temporary series visibility (legend) and zoom/pan when leaving CubeView. ' +
  'Use return_to_scenario: false on every intermediate chart step, including legend or interact before export or read. ' +
  'Use return_to_scenario: true (the default) only on the final step to return to the scenario.';
const input = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...CUBE_IDENTITY_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA,
  return_to_scenario: { ...bool, default: true }, action: opt(...Object.keys(actions)),
  ...Object.assign({}, ...Object.values(actions)),
}, ['operation_id', ...Object.keys(CUBE_IDENTITY_SCHEMA), 'action']);
const highlightTargets = 'highlight_cell targets every expanded chart when chart_index and chart_title are omitted.';
input.description = 'Parameters depend on action. Use chart_index 0..2 or exact chart_title. ' +
  highlightTargets + ' ' + cubeViewChain + ' ' + refusals;

const list = (items, maxItems) => ({ type: 'array', items, maxItems });
const chart = studioObjectSchema({
  index: chartIndex, title: text, chart_type: config.chart_type, series_position: config.series_position,
  show_totals: bool, show_sublevels: bool, tooltip_mode: config.tooltip_mode, drag_mode: config.drag_mode,
  expanded: bool, position: count, panel_width: { type: 'number' }, panel_height: { type: 'number' },
  limits: studioObjectSchema({ series: limit, points: limit }), axis_ranges: axisRanges, series_count: count, points_count: count,
  series_total: count, series_truncated: bool, truncated_series: bool, truncated_points: bool, warning: text,
  series: list(studioObjectSchema({ index: count, name: text, visible: bool, color: text, points: count },
    ['index', 'name', 'visible', 'points']), 1000),
}, ['index', 'title', 'expanded', 'position', 'limits', 'series_count', 'series_total', 'series_truncated', 'series',
  'truncated_series', 'truncated_points']);
const outputIdentity = {
  ...CUBE_IDENTITY_SCHEMA, port_guid: CUBE_VIEW_GUID_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA,
  returned_to_scenario: bool, package_saved: { const: false }, action: input.properties.action,
};
const plotPoint = studioObjectSchema({ series_index: count, point_index: count });
const outputSchema = studioObjectSchema({
  ...outputIdentity, chart_index: chartIndex, charts: list(chart, 3), chart_group_position: count, axis_ranges: axisRanges,
  tooltip_visible: bool, tooltip_text: text, tooltip_truncated: bool, tooltip_position: studioObjectSchema({ x: count, y: count }),
  plot_point: plotPoint,
  highlighted_charts: list(studioObjectSchema({
    chart_index: chartIndex, title: text, highlighted: bool, skipped_hidden: bool,
    plot_point: { oneOf: [plotPoint, { const: null }] },
  }), 3),
  pivot_cell: studioObjectSchema({ row_index: count, col_index: count }),
  export: studioObjectSchema({
    format: opt(...cubeChartFormats.filter(format => format !== 'jpeg')), file_name: text,
    relative_path: { ...text, pattern: '^cube-charts/' }, size_bytes: count, sha256: { ...text, pattern: '^[a-f0-9]{64}$' },
    signature_verified: { const: true }, temp_cleaned: { const: true },
  }),
}, [...Object.keys(outputIdentity), 'charts']);

export const visualizerCubeChartsOp = {
  tool: {
    name: 'dock_visualizer_cube_charts',
    description: [
      'Manage up to three embedded charts on an existing Cube on an active prepared tabular output.',
      'Select the Cube with view_guid when needed, and a chart with chart_index 0..2 or exact chart_title.',
      'read inventories charts; add accepts title; rename needs title; delete removes one.',
      'toggle sets expanded for one chart, or all without a selector; move uses direction left/right/up/down/rotate.',
      'configure accepts chart_type lines/area/spline/columns/area_spline/scatter, series_position rows/columns,',
      'show_totals, show_sublevels, facts (exact technical names), limits {series,points} integers 1..1000 checked together,',
      'tooltip_mode group/single/none and drag_mode zoom/pan.',
      'legend uses legend_action show/hide/toggle/set_color/reset_color (series_index; color #RRGGBB for set_color)',
      'or show_all/hide_all/invert.',
      'interact uses interaction hover_tooltip/select_point (series_index, point_index), highlight_cell (row_index, col_index),',
      highlightTargets,
      'highlighted_charts reports visible mapped points and hidden series skipped by the Alt-click.',
      'zoom_box/pan_drag (axis_ranges with resulting x/y [min,max]), zoom_in/zoom_out/reset_y/reset_zoom.',
      'Indices are zero-based. export uses format png/jpg/jpeg/pdf/svg and optional simple file_name in artifacts/cube-charts.',
      cubeViewChain,
      'No package Save.',
      'Refusals: ' + refusals,
    ].join(' '),
    inputSchema: input,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 75_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube chart operation before repeating any change.',
  prepare(request, context) {
    const { action, chart_index, chart_title, limits, interaction, legend_action } = request;
    if (limits !== undefined && (!limits || !Object.keys(limits).length ||
      Object.values(limits).some(n => !Number.isInteger(n) || n < 1 || n > 1000))) {
      throw Error('CUBE_CHART_LIMIT_INVALID');
    }
    const allowed = actions[action];
    if (!allowed) throw Error('Unknown Cube chart action');
    if (chart_index !== undefined && chart_title !== undefined) throw Error('CUBE_CHART_REQUIRED');
    for (const field of Object.keys(input.properties)) {
      if (Object.hasOwn(request, field) && Object.values(actions).some(options => Object.hasOwn(options, field))
        && !Object.hasOwn(allowed, field)) throw Error(field + ' is unavailable for ' + action);
    }
    const single = ['show', 'hide', 'toggle', 'set_color', 'reset_color'].includes(legend_action);
    const extra = action === 'interact' ? gestures[interaction] ?? []
      : action === 'legend' ? [...(single ? ['series_index'] : []), ...(legend_action === 'set_color' ? ['color'] : [])] : [];
    for (const field of [...(required[action] ?? []), ...extra]) {
      if (!Object.hasOwn(request, field)) throw Error(action + ' requires ' + field);
    }
    if (['legend', 'interact'].includes(action)) {
      for (const field of [...Object.keys(indexes), 'axis_ranges', 'color']) {
        if (Object.hasOwn(request, field) && !extra.includes(field)) throw Error(field + ' is unavailable for this command');
      }
    }
    if (request.axis_ranges && Object.values(request.axis_ranges).some(
      ([min, max]) => !Number.isFinite(min) || !Number.isFinite(max) || min >= max)) throw Error('CUBE_CHART_AXIS_INVALID');
    const q = { return_to_scenario: true, ...request };
    if (q.format === 'jpeg') q.format = 'jpg';
    const prepared = prepareStudioScenario(q, context, { extraTask: { key, uncertain, types } });
    if (action === 'export') {
      prepared.exportPaths = prepareCubeChartExport(q, context.studioWorkspace.metadata);
      const { tempDownloadPath, fileName } = prepared.exportPaths;
      Object.assign(prepared.browserTask, { tempDownloadPath, fileName });
    }
    return prepared;
  },
  browserCode: task => makeStudioBrowserCode(runCubeCharts, task, ...browserArgs),
  beforeExecute: beforeChartExport,
  finalize: finalizeCubeChartExport,
  cleanup: cleanupChartExport,
  validateDownload(operation, outcome) {
    const result = outcome.output.export;
    if (outcome.phase !== 'downloaded' || !outcome.effect_possible || !result ||
      result.format !== operation.parameters.format || result.file_name !== operation.exportPaths.fileName) throw Error(uncertain);
    validateBinding(operation, outcome);
  },
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    validateBinding(operation, outcome);
    if (outcome.output.charts.some(chart => chart.series.length > chart.series_total ||
      chart.series_truncated !== (chart.series.length < chart.series_total) ||
      chart.series_total < chart.series_count)) throw Error(uncertain);
    if (outcome.phase !== 'verified' || operation.exportPaths && (!operation.verifiedExport ||
      JSON.stringify(outcome.output.export) !== JSON.stringify(operation.verifiedExport))) throw Error(uncertain);
  },
};

function validateBinding({ id, parameters: q }, outcome) {
  const out = outcome.output;
  if (outcome.operation_id !== id || outcome.action_key !== key || outcome.action_revision !== '1' ||
    !outcome.cleanup_complete || out.package_saved !== false || out.action !== q.action ||
    out.returned_to_scenario !== q.return_to_scenario || q.view_guid && q.view_guid !== out.view_guid ||
    Object.keys(CUBE_IDENTITY_SCHEMA).some(field => q[field] !== out[field])) throw Error(uncertain);
}

const surface = `(rt,state)=> (${createCubeChartsSurface})(rt,state,${createCubeSurface},${cubeChartsSurface})`;
const browserArgs = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt,
  USER_PREVIEW_WIRE_BUDGET, downloadCubeChart];

async function createCubeChartsSurface(rt, state, cube, charts) {
  if (state.step === 'chart_breadcrumb' && !state.view) {
    const { model } = rt.requireSession({ allowNested: true });
    return cube(rt, { ...state, view: model?.FActiveViewGuid }, charts);
  }
  const result = await cube(rt, state, charts);
  if (state.step !== 'target' || (result && !result.busy)) return result;

  // Only an already bound Cube can admit its own warning masks at the shared target check.
  const { task } = state;
  const { prepare, model } = rt.requireSession({ allowNested: true });
  const binding = prepare.cubeTarget;
  const view = model?.FActiveViewGuid;
  if (!view || binding?.node.FGuid !== task.parameters.node_id ||
    !binding.outputTid.endsWith(';' + task.parameters.output_port)) return result;
  const warnings = await cube(rt, { ...state, step: 'chart_target', port: binding.output.FGuid, view }, charts);
  if (!warnings?.length) return result;
  return cube({ ...rt, classifyOverlays() {
    const overlay = rt.classifyOverlays();
    const blockingMasks = overlay.blockingMasks.filter(mask => !warnings.includes(mask));
    const hasBlockingOverlay = overlay.foreignDialogs.length > 0 || overlay.menus.length > 0 ||
      blockingMasks.length > 0;
    return { ...overlay, blockingMasks, hasBlockingOverlay };
  } }, state, charts);
}

async function runCubeCharts(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, budget, download) {
  const q = task.parameters;
  let port, view, opened = false, returned = false, effect = false, stage = 'target';
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000),
    () => inspect(step, arg), { label: step });
  const clickPoint = point => page.mouse.click(point.x, point.y, point.clickCount ? { clickCount: point.clickCount } : undefined);
  const click = async (step, arg) => {
    const point = await wait(step, arg);
    opened ||= step === 'launch';
    await clickPoint(point);
  };
  const graph = async () => {
    if (!await inspect('stable_graph')) {
      const point = await poll(page, task.deadline, async () =>
        await inspect('breadcrumb') || await inspect('chart_breadcrumb'), { label: 'breadcrumb' });
      await clickPoint(point);
    }
    await wait('stable_graph', null, true);
    returned = true;
  };
  const result = (status, code = null, output = {}, cleanupComplete = true, phase = null) => receipt(task, {
    status, actionKey: task.key, code, output, effectPossible: effect, cleanupComplete, phase,
    message: code ? code + ' (stage=' + stage + ')' : null,
  });
  const refuse = async code => {
    if (opened && !returned) await graph();
    return result(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', code);
  };

  try {
    let target = await inspect('target');
    if (target?.busy) {
      const deadline = Math.min(task.deadline - 5000, Date.now() + 2000);
      ({ target } = await poll(page, deadline, async () => {
        const next = await inspect('target');
        return next?.busy ? null : { target: next };
      }, { label: 'target' }));
    }
    if (!target || target.refusal) return await refuse(target?.refusal ?? 'VISUALIZER_SCENARIO_REQUIRED');
    ({ port } = target);
    opened = target.gallery === true;
    if (target.switchView) {
      await graph();
      opened = returned = target.gallery = false;
    }
    const card = await open(target, q, { wait, click, select, selectNode: async () => {
      const { hover, point } = await wait('select_node');
      if (hover) await page.mouse.move(hover.x, hover.y);
      if (point) await clickPoint(point);
    } });
    if (card.refusal) return await refuse(card.refusal);
    ({ view } = card);
    const plan = await wait('plan');
    if (plan.refusal) return await refuse(plan.refusal);
    const { before } = plan;
    let { index } = plan;
    let extra = {}, after = before, applied;
    const apply = () => poll(page, task.deadline - 5000, async () => {
      const applied = await inspect('apply', { index });
      if (applied === false) throw Error(task.uncertain);
      return applied;
    }, { label: 'apply' });
    if (q.action === 'add') {
      effect = true;
      await clickPoint(plan.point);
      const added = await poll(page, task.deadline - 5000, async () => {
        const current = await inspect('added');
        return current?.count === before.charts.length + 1 ? current : null;
      });
      index = added.index;
      if (q.title !== undefined) await apply();
    } else if (q.action === 'export') {
      effect = true;
      extra.export = await download(page, task, apply);
    } else if (plan.legend) {
      for (const series of plan.legend) {
        effect = true;
        await clickPoint(await wait('legend_point', { index, series }));
        await wait('legend_changed', { index, series, before: before.charts[index].series[series].visible });
      }
    } else if (['hover_tooltip', 'highlight_cell', 'select_point'].includes(q.interaction)) {
      if (q.interaction === 'hover_tooltip') {
        const leave = await wait('leave_point');
        await page.mouse.move(leave.x, leave.y);
        await wait('tooltip_cleared', { index });
      }
      const point = await wait('point', { index });
      if (q.interaction === 'hover_tooltip') {
        await page.mouse.move(point.x, point.y);
        if (before.charts[index].tooltip_mode === 'none') await page.waitForTimeout(150);
        extra = await wait('hover', { index });
      } else {
        effect = true;
        await page.keyboard.down('Alt');
        try { await clickPoint(point); }
        finally { await page.keyboard.up('Alt'); }
        extra = await wait('selection', { index });
      }
    } else if (q.action !== 'read') {
      effect = true;
      applied = await apply();
      if (q.action === 'move' && applied.refusal) {
        effect = false;
        return await refuse(applied.refusal);
      }
    }
    if (q.action !== 'read') {
      if (q.action === 'delete') {
        await click('delete_confirm', { index });
        await wait('deleted');
      }
      after = await poll(page, task.deadline - 5000, async () => {
        const state = await inspect('snapshot');
        return state && matches(state) ? state : null;
      });
    }
    if (q.return_to_scenario) await graph();
    const axis_ranges = after.charts[index]?.axis_ranges;
    const success = result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, returned_to_scenario: q.return_to_scenario, action: q.action,
      ...(q.action !== 'delete' && index !== undefined ? { chart_index: index } : {}),
      ...after, charts: after.charts.map(({ verification, ...chart }) => chart),
      ...(q.action === 'interact' && axis_ranges ? { axis_ranges } : {}), ...extra,
    }, true, extra.export ? 'downloaded' : 'verified');
    return bound(success, output => {
      const largest = output.charts.reduce((a, b) => a?.series?.length >= b.series.length ? a : b, null);
      if (!largest?.series.length) return false;
      largest.series.splice(Math.floor(largest.series.length * 0.75));
      largest.series_truncated = true;
      return true;
    }, budget);

    function matches(state) {
      const selected = state.charts[index];
      if (q.action === 'add') return state.charts.length === before.charts.length + 1 && (q.title === undefined || selected?.title === q.title);
      if (q.action === 'delete') return state.charts.length === before.charts.length - 1;
      if (q.action === 'rename') return selected?.title === q.title;
      if (q.action === 'toggle') return (index === undefined ? state.charts : [selected])
        .every(item => item?.expanded === q.expanded && item.verification.panelExpanded === q.expanded);
      if (q.action === 'configure') return ['chart_type', 'series_position', 'show_totals', 'show_sublevels', 'tooltip_mode', 'drag_mode']
        .every(field => q[field] === undefined || q[field] === selected?.[field]) &&
        Object.entries(q.limits ?? {}).every(([field, value]) => selected?.limits[field] === value) &&
        (q.tooltip_mode === undefined || selected?.verification.tooltipSynced) &&
        (q.facts === undefined || selected?.verification.factsMatch && (q.facts.length > 0 || selected.series_total === 0));
      if (q.action === 'legend' && q.legend_action === 'set_color') {
        return selected?.series[q.series_index]?.color === q.color.toLowerCase();
      }
      if (applied?.defaultColor) {
        return selected?.series[q.series_index]?.color === applied.defaultColor;
      }
      if (q.action === 'interact') {
        if (q.interaction === 'highlight_cell') return true;
        const axes = selected?.axis_ranges;
        if (!axes) return false;
        const previous = before.charts[index];
        const same = (values, expected) => Array.isArray(values) && values.length === expected.length && values.every((n, i) =>
          Math.abs(n - expected[i]) < 1e-8 * Math.max(1, Math.abs(n)));
        if (q.axis_ranges) return ['x', 'y'].every(axis => same(axes[axis], q.axis_ranges[axis]));
        if (q.interaction === 'reset_y' || q.interaction === 'reset_zoom') {
          const current = selected.verification;
          const yReset = current.yAuto || !same(axes.y, previous.axis_ranges.y) ||
            (previous.verification.nativeAxes && previous.verification.valueAxisReset);
          if (!yReset || (current.nativeAxes && !current.valueAxisReset)) return false;
          if (q.interaction === 'reset_y') return same(axes.x, previous.axis_ranges.x);
          if (Array.isArray(current.defaultDotRange)) {
            return same(current.dotRange, current.defaultDotRange) && same(axes.x, current.defaultDotRange);
          }
          const xReset = current.xAuto || !same(axes.x, previous.axis_ranges.x);
          return current.nativeAxes
            ? current.dotRange == null && (xReset || previous.verification.dotRange == null)
            : xReset;
        }
        if (q.interaction === 'zoom_in' || q.interaction === 'zoom_out') {
          const proportion = q.interaction === 'zoom_in' ? 0.5 : 2;
          const span = range => range[1] - range[0];
          return ['x', 'y'].every(axis => same([span(axes[axis])], [span(previous.axis_ranges[axis]) * proportion]));
        }
        return true;
      }
      return true;
    }
  } catch {
    const failed = stage;
    let clean = !opened || returned;
    if (!clean) {
      try { await graph(); clean = true; }
      catch {}
    }
    stage = failed;
    return result(effect || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effect || !clean ? task.uncertain : 'VISUALIZER_PREFLIGHT', {}, clean);
  }
}

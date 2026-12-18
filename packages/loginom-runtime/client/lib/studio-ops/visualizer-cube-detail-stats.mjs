import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_COMMON_REFUSALS, CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt,
  createCubeSurface, openCubeCard, selectCubeCard,
} from './visualizer-cube-common.mjs';
import { normalizeCubeHeaderId } from './visualizer-cube-layout-helpers.mjs';
import { cubeDetailStatsSurface } from './visualizer-cube-detail-stats-browser.mjs';
import { USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';

const key = 'visualizer.cube_detail_stats';
const uncertain = 'CUBE_RESULT_UNCONFIRMED';
const boolean = { type: 'boolean' };
const text = { type: 'string' };
const name = { ...text, minLength: 1 };
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const positive = { ...count, minimum: 1 };
const number = { type: 'number' };
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const array = (items, extra = {}) => ({ type: 'array', items, ...extra });
const choice = (...values) => ({ enum: values });
const selection = (items, extra) => array(items, { uniqueItems: true, ...extra });
const settings = {
  stats_in_rows: boolean, fields: selection(name, { minItems: 1 }),
  statistics: selection({ ...count, maximum: 16 }, { minItems: 1 }),
  extract_unique: boolean, order_statistics: boolean,
};
const histogram = {
  field: name, min: nullable(number), max: nullable(number), bins: positive, include_null: boolean,
  sort: choice('value_asc', 'value_desc', 'frequency_asc', 'frequency_desc'),
  display: selection(choice('frequency', 'percentage', 'cumulative'), { minItems: 1 }),
};
const cell = studioObjectSchema({ row_index: count, col_index: count });
const cell_path = studioObjectSchema({
  row_path: array(name), col_path: array(name), fact: name, agg: count, display: count,
}, ['row_path', 'col_path']);
const identity = { ...CUBE_IDENTITY_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA };
const refusals = [...CUBE_COMMON_REFUSALS, 'CUBE_CELL_NOT_FOUND', 'CUBE_CELL_AMBIGUOUS',
  'CUBE_DETAIL_CONTROL_UNAVAILABLE', 'CUBE_HISTOGRAM_UNAVAILABLE'];
const usage = [
  'Embedded statistics for an existing Cube on a writable active tabular output. Use view_guid for multiple Cubes.',
  'read/configure/histogram: cell indices or exact cell_path (caption/ID, fact, agg, display), or current selection; splitter_height px.',
  'configure: stats_in_rows, fields, statistics IDs 0–16, extract_unique, order_statistics (Studio availability applies).',
  'histogram: field, min/max (null clears), bins (continuous), include_null (discrete),',
  'sort=value_asc/value_desc/frequency_asc/frequency_desc, display=frequency/percentage/cumulative (receipt).',
  'return_to_scenario=true by default. No Save. Refusals: ' + refusals.join(', ') + '.',
].join(' ');
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...identity, action: choice('read', 'configure', 'histogram'),
  cell, cell_path, splitter_height: positive, return_to_scenario: { ...boolean, default: true },
  ...settings, ...histogram,
  display: { ...histogram.display, description: 'Histogram output indicators. For Cube path use cell_path.display instead.' },
}, ['operation_id', ...Object.keys(CUBE_IDENTITY_SCHEMA), 'action']);
inputSchema.description = usage;

const scalar = { oneOf: [text, number, boolean, { const: null }] };
const fieldResult = studioObjectSchema({
  name, data_type: scalar, data_kind: scalar,
  values: studioObjectSchema(Object.fromEntries([
    'histogram_available', 'box_plot_available', 'Min', 'Max', 'Mean', 'StdDev', 'Disp', 'LowerQuartile',
    'Median', 'UpperQuartile', 'IQR', 'MedianAbsDev', 'Sum', 'Range', 'NullCount', 'NotNullCount', 'UniqueCount',
  ].map(key => [key, scalar])), []),
});
const bin = studioObjectSchema({
  index: { ...count, minimum: -1 }, mark: scalar, frequency: count, percentage: scalar, cumulative: count,
}, ['index', 'mark', 'frequency']);
const output = studioObjectSchema({
  ...identity, port_guid: CUBE_VIEW_GUID_SCHEMA, cell: nullable(cell), row_count: count,
  statistics_status: choice('computed', 'not_computed'), export_available: boolean,
  stats_in_rows: boolean, extract_unique: nullable(boolean), order_statistics: nullable(boolean),
  fields: array(name), statistics: array(count), splitter_height: nullable(positive),
  field_stats: array(fieldResult), field_stats_truncated: boolean,
  histogram: studioObjectSchema({
    ...histogram, display: array(histogram.display.items), bins: nullable(positive), include_null: nullable(boolean), sort: nullable(histogram.sort),
    intervals: array(bin), intervals_total: count, intervals_truncated: boolean,
  }),
  warnings: array(text), returned_to_scenario: boolean, package_saved: { const: false },
}, [...Object.keys(identity), 'port_guid', 'cell', 'row_count', 'statistics_status', 'export_available',
  ...Object.keys(settings), 'splitter_height', 'field_stats', 'field_stats_truncated',
  'warnings', 'returned_to_scenario', 'package_saved']);

// Serialized with the Cube surface. Match captions and normalized header IDs literally.
export function resolveCubeDetailCell(grid, request, normalizeHeaderId, totals) {
  const fromRow = grid.FromRow ?? 0, fromCol = grid.FromCol ?? 0;
  const cells = grid.FCellEls;
  const available = (row, col) => Boolean(cells?.[row - fromRow]?.[col - fromCol]);
  if (request.cell) {
    const { row_index, col_index } = request.cell;
    return available(row_index, col_index) ? { row_index, col_index } : { refusal: 'CUBE_CELL_NOT_FOUND' };
  }

  const path = request.cell_path;
  const matches = (headers, wanted) => {
    const parts = headers.filter(part => part.Level >= 0 || (!part.CaseNode && (part.Caption || part.Total)));
    return parts.length === wanted.length && parts.every((part, index) =>
      part.Caption === wanted[index] || String(normalizeHeaderId(part.HeaderID) ?? '') === wanted[index]);
  };
  const intersect = (headers, wanted, from, visible, storeCount = 0) => {
    // Raw headers may cover the whole axis or just the current viewport.
    const start = storeCount <= headers.length && headers.length >= from + visible ? 0 : from;
    return headers.flatMap((parts, index) => matches(parts, wanted) ? [{ parts, index: start + index }] : []);
  };
  const rows = intersect(grid.FRowHeadersRaw ?? [], path.row_path, fromRow, cells?.length ?? 0, totals?.rows);
  const columns = intersect(grid.FColHeadersRaw ?? [], path.col_path, fromCol,
    cells?.[0]?.length ?? grid.FColumnWidths?.length ?? 0, totals?.cols);
  const filterFact = path.fact !== undefined || path.agg !== undefined || path.display !== undefined;
  const matchesFact = ({ CaseNode: fact }) => fact
    && (path.fact === undefined || fact.CaseName === path.fact)
    && (path.agg === undefined || (fact.FunctionType ?? fact.Type) === path.agg)
    && (path.display === undefined || fact.DisplayFunctionType === path.display);
  let result;
  for (const row of rows) {
    for (const col of columns) {
      if (!available(row.index, col.index)) continue;
      if (filterFact && !row.parts.some(matchesFact) && !col.parts.some(matchesFact)) continue;
      if (result) return { refusal: 'CUBE_CELL_AMBIGUOUS' };
      result = { row_index: row.index, col_index: col.index };
    }
  }
  return result ?? { refusal: 'CUBE_CELL_NOT_FOUND' };
}

export function readCubeDetailRowCount(label, modelCount) {
  const match = /^Кол-во строк данных:\s*(\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)$/u.exec(label.trim());
  if (!match) return null;
  const count = Number(match[1].replace(/\s/gu, ''));
  if (!Number.isSafeInteger(count) || typeof modelCount === 'number' && count !== modelCount) return null;
  return count;
}

const surface = `(rt,state) => (${createCubeSurface})(rt,state,ctx =>
  (${cubeDetailStatsSurface})(ctx,${resolveCubeDetailCell},${normalizeCubeHeaderId},${readCubeDetailRowCount}))`;
const extras = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt,
  trimDetailStats, USER_PREVIEW_WIRE_BUDGET];

export const visualizerCubeDetailStatsOp = {
  tool: {
    name: 'dock_visualizer_cube_detail_stats',
    description: usage,
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: output },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube statistics operation before repeating any change.',
  prepare(request, context) {
    if (request.cell && request.cell_path) throw Error('Use either cell or cell_path');
    for (const [action, properties] of [['configure', settings], ['histogram', histogram]]) {
      if (request.action !== action && Object.keys(properties).some(key => request[key] !== undefined)) {
        throw Error('Settings for ' + action + ' require action=' + action);
      }
    }
    for (const key of ['fields', 'statistics', 'display']) {
      if (request[key] && new Set(request[key]).size !== request[key].length) throw Error('Duplicate ' + key);
    }
    if (request.action === 'histogram' && !request.field) throw Error('histogram requires field');
    if (request.min != null && request.max != null && request.min > request.max) throw Error('min exceeds max');
    return prepareStudioScenario({ return_to_scenario: true, ...request }, context, { extraTask: { key, uncertain } });
  },
  browserCode: task => makeStudioBrowserCode(runCubeDetailStats, task, ...extras),
  verifyCode: task => makeStudioVerifyCode(runCubeDetailStats, task, ...extras),
  validateReceipt({ parameters: q }, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const out = receipt.output;
    const histogram = out.histogram;
    const sameSet = (actual, expected) => actual.length === expected.length && expected.every(item => actual.includes(item));
    if (receipt.phase !== 'verified' || !receipt.cleanup_complete || out.package_saved !== false
      || Object.keys(CUBE_IDENTITY_SCHEMA).some(key => q[key] !== out[key])
      || q.view_guid && out.view_guid !== q.view_guid || out.returned_to_scenario !== q.return_to_scenario
      || q.cell && (q.cell.row_index !== out.cell?.row_index || q.cell.col_index !== out.cell?.col_index)
      || q.cell_path && !out.cell
      || (out.row_count === 0) !== (out.statistics_status === 'not_computed')
      || out.row_count === 0 && out.export_available
      || ['stats_in_rows', 'extract_unique', 'order_statistics', 'splitter_height'].some(key =>
        q[key] !== undefined && q[key] !== out[key])
      || q.fields && !sameSet(out.fields, q.fields) || q.statistics && !sameSet(out.statistics, q.statistics)
      || (q.action === 'histogram') !== Boolean(histogram)
      || histogram && (['field', 'min', 'max', 'bins', 'include_null', 'sort'].some(key =>
        q[key] !== undefined && q[key] !== histogram[key])
        || q.display && !sameSet(histogram.display, q.display)
        || histogram.intervals_truncated !== (histogram.intervals.length < histogram.intervals_total))) throw Error(uncertain);
  },
};

function trimDetailStats(output) {
  if (output.histogram?.intervals.length) {
    const intervals = output.histogram.intervals;
    intervals.length -= Math.max(1, Math.floor(intervals.length / 8));
    output.histogram.intervals_truncated = true;
    return true;
  }
  if (!output.field_stats.length) return false;
  output.field_stats.length -= Math.max(1, Math.floor(output.field_stats.length / 8));
  output.field_stats_truncated = true;
  return true;
}

async function runCubeDetailStats(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trim, budget) {
  const q = task.parameters;
  let port, view, opened = false, returned = false, changed = false, stage = 'target';
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  if (task.verifyOnly) return inspect('recover');
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 8000),
    () => inspect(step, arg), { label: step });
  const clickPoint = point => page.mouse.click(point.x, point.y, point.clickCount ? { clickCount: point.clickCount } : undefined);
  const control = async (step, arg, cleanup, trackChange = true) => {
    const next = await wait(step, arg, cleanup);
    if (next.refusal) throw Error(next.refusal);
    changed ||= trackChange && (next.changed === true || next.edited === true);
    if (next.x !== undefined) {
      changed ||= ['detail_tune_set', 'detail_tune_apply', 'detail_histogram_apply'].includes(step)
        || step === 'detail_toggle' && q.action === 'configure';
      opened ||= step === 'launch';
      await clickPoint(next);
    }
    return next;
  };
  const graph = async () => {
    if (!await inspect('stable_graph')) await control('breadcrumb', null, true);
    await wait('stable_graph', null, true);
    returned = true;
  };
  const result = (status, code = null, data = {}, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, output: data, cleanupComplete, effectPossible: changed,
    message: code ? code + ' (stage=' + stage + ')' : null,
  });
  const settled = predicate => poll(page, task.deadline - 8000, async () => {
    const state = await inspect('detail_snapshot', address);
    if (state?.refusal) throw Error(state.refusal);
    return state && predicate(state) ? state : null;
  }, { label: 'settled statistics' });
  let address, state, restoredHeight, histogramOpen = false, dialogOpen = false, transposed = false;
  try {
    let target = await inspect('target');
    if (target?.busy) {
      const deadline = Math.min(task.deadline - 8000, Date.now() + 2000);
      ({ target } = await poll(page, deadline, async () => {
        const next = await inspect('target');
        return next?.busy ? null : { target: next };
      }, { label: 'target' }));
    }
    if (!target || target.refusal) throw Error(target?.refusal ?? 'VISUALIZER_SCENARIO_REQUIRED');
    ({ port } = target);
    opened = target.gallery === true;
    if (target.switchView) {
      await graph();
      opened = returned = target.gallery = false;
    }
    const card = await open(target, q, { wait, click: control, select, selectNode: async () => {
      const { hover, point } = await wait('select_node');
      if (hover) await page.mouse.move(hover.x, hover.y);
      if (point) await clickPoint(point);
    } });
    if (card.refusal) throw Error(card.refusal);
    ({ view } = card);
    address = (await control('detail_target')).cell;
    await control('detail_enable');
    if ((await control('detail_mode')) !== true) await control('detail_mode_item');
    if (address) await control('detail_cell', address);
    state = await settled(() => true);
    if (q.splitter_height !== undefined) {
      await control('detail_height', q.splitter_height);
      state = await settled(s => s.splitter_height === q.splitter_height);
    }
    for (const name of ['stats_in_rows', 'extract_unique', 'order_statistics']) {
      if (q[name] === undefined || state[name] === q[name]) continue;
      await control('detail_toggle', { name, value: q[name] });
      state = await settled(s => s[name] === q[name]);
    }
    for (const name of ['fields', 'statistics']) {
      if (q[name] === undefined || (state[name].length === q[name].length
        && q[name].every(value => state[name].includes(value)))) continue;
      dialogOpen = true;
      await control('detail_tune_open', name);
      while (true) {
        const next = await control('detail_tune_set', { values: q[name] });
        if (next === true) break;
        await wait('detail_tune_confirm', next.change);
      }
      await control('detail_tune_apply');
      await wait('detail_tune_closed');
      dialogOpen = false;
      state = await settled(s => s[name].length === q[name].length && q[name].every(value => s[name].includes(value)));
    }
    let histogram;
    if (q.action === 'histogram') {
      if (!state.row_count || !state.fields.includes(q.field)) throw Error('CUBE_HISTOGRAM_UNAVAILABLE');
      if (state.stats_in_rows) {
        transposed = true;
        await control('detail_toggle', { name: 'stats_in_rows', value: false });
        await settled(s => !s.stats_in_rows);
      }
      histogramOpen = true;
      await control('detail_histogram_field', q.field);
      await control('detail_histogram_open', q.field);
      const { edited } = await control('detail_histogram_edit');
      await histogramButton('detail_histogram_apply', edited);
      await control('detail_histogram_layout');
      histogram = await control('detail_histogram_read');
      await closeHistogram();
      await restoreHeight();
      if (transposed) await restoreOrientation();
      state = await settled(s => restoredHeight == null || s.splitter_height === restoredHeight);
      restoredHeight = null;
    }
    const success = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, returned_to_scenario: q.return_to_scenario, ...state,
      ...(histogram ? { histogram } : {}),
    }), trim, budget);
    if (q.return_to_scenario) await graph();
    if (!await inspect('remember', { result: success })) throw Error(task.uncertain);
    return success;
  } catch (error) {
    const failed = stage;
    let clean = true;
    try {
      if (dialogOpen) {
        await control('detail_tune_cancel', null, true);
        await wait('detail_tune_closed', null, true);
      }
      try {
        if (histogramOpen) await closeHistogram(true);
      } finally {
        await restoreHeight();
      }
      if (transposed) await restoreOrientation(true);
      if (opened && !returned) await graph();
    } catch { clean = false; }
    stage = failed;
    const code = error instanceof Error && /^[A-Z][A-Z_]+$/.test(error.message) ? error.message : 'VISUALIZER_PREFLIGHT';
    return result(changed || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED', changed || !clean ? task.uncertain : code, {}, clean);
  }

  async function histogramButton(step, arg, cleanup = false) {
    let height = 0;
    while (true) {
      const { expand_height: next } = await control(step, arg, cleanup);
      if (next === undefined) return;
      restoredHeight ??= state.splitter_height;
      if (restoredHeight == null || next <= height) throw Error('CUBE_DETAIL_CONTROL_UNAVAILABLE');
      await control('detail_height', next, cleanup, false);
      height = next;
    }
  }

  async function closeHistogram(cancel = false) {
    if (cancel) await histogramButton('detail_histogram_cancel', null, true);
    await control('detail_histogram_close', null, true);
    await wait('detail_histogram_closed', null, true);
    histogramOpen = false;
  }

  async function restoreHeight() {
    if (restoredHeight == null) return;
    await control('detail_height', restoredHeight, true, false);
  }

  async function restoreOrientation(cleanup = false) {
    await control('detail_toggle', { name: 'stats_in_rows', value: true }, cleanup);
    await poll(page, task.deadline - (cleanup ? 0 : 8000), async () =>
      (await inspect('detail_snapshot', address))?.stats_in_rows === true, { label: 'restore orientation' });
    transposed = false;
  }
}

import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_COMMON_REFUSALS, CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt,
  createCubeSurface, openCubeCard, readCubeSummary, selectCubeCard,
} from './visualizer-cube-common.mjs';
import { applyCubeAxes, applyCubeHierarchy, cubeLayoutSurface } from './visualizer-cube-layout-browser.mjs';
import {
  cubeHierarchyState, normalizeCubeHeaderId, planCubeAxes, readCubeMatrix, revealCubeCell, trimCubeMatrix,
} from './visualizer-cube-layout-helpers.mjs';
import { previewWireSize, USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';

const bool = { type: 'boolean' };
const text = { type: 'string' };
const field = { ...text, minLength: 1 };
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const width = { type: 'number', description: 'Positive width in CSS pixels. Studio must accept the requested value.' };
const choice = (...values) => ({ enum: values });
const array = (items, limits = {}) => ({ type: 'array', items, ...limits });
const axes = choice('rows', 'columns');
const fieldList = { fields_search: text, fields_sort: choice('asc', 'desc') };
const byAction = {
  read: fieldList,
  configure: {
    rows: array(field), columns: array(field), filters: array(field),
    clear_all: { ...bool, default: false }, facts_axis: axes, transpose: { ...bool, default: false },
    confirm_dependants: { ...bool, default: false },
    ...fieldList,
  },
  hierarchy: {
    scope: choice('all', 'rows', 'columns', 'dimension', 'node'),
    state: choice('expand', 'collapse'), dimension: field, axis: axes, path: array(text, { minItems: 1 }),
  },
  sort: { dimension: field, order: choice('asc', 'desc', 'original') },
  options: {
    totals: choice('all', 'columns', 'rows', 'none'), repeat_headers: bool, hide_single_fact: bool,
    column_width_mode: choice('equal_facts', 'equal_columns'),
    column_widths: array(studioObjectSchema({ col_index: count, width })),
    rows_panel_width: width, fields_panel_open: bool, auto_calculate: bool,
  },
};

const refusals = [
  ...CUBE_COMMON_REFUSALS, 'CUBE_DUPLICATE_FIELD', 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED',
  'CUBE_NODE_NOT_FOUND', 'CUBE_WIDTH_INVALID',
].join(', ');
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...CUBE_IDENTITY_SCHEMA,
  action: choice(...Object.keys(byAction)),
  view_guid: CUBE_VIEW_GUID_SCHEMA, create_if_missing: {
    ...bool, description: 'Defaults to false for read and true for mutations. An explicit missing GUID refuses.',
  },
  return_to_scenario: { ...bool, default: true },
  row_offset: { ...count, default: 0 }, col_offset: { ...count, default: 0 },
  max_rows: { ...count, maximum: 50, default: 20 }, max_cols: { ...count, maximum: 20, default: 10 },
  ...Object.assign({}, ...Object.values(byAction)),
}, ['operation_id', ...Object.keys(CUBE_IDENTITY_SCHEMA), 'action']);
inputSchema.description = 'Action-specific Cube settings. Refusals: ' + refusals;

export const CUBE_LAYOUT_TOOL = {
  name: 'dock_visualizer_cube_layout',
  description: [
    'Cube on an active prepared tabular output. Select view_guid when multiple cards exist.',
    'read returns structure, fact filters and a matrix window (offsets default 0, max_rows=20/50, max_cols=10/20).',
    'configure changes ordered rows/columns/filters, facts_axis or transpose. Omitted axes persist.',
    'read and configure accept fields_search and fields_sort to filter and order the returned fields.',
    'hierarchy uses scope/state and dimension or axis/path. sort uses dimension/order. options changes display and recalculation.',
    'Create defaults on for edits, off for read. Return to scenario defaults on. No package Save.',
    'Refusals: ' + refusals,
  ].join(' '),
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

export function prepareCubeLayout(request, context) {
  const keys = new Set(Object.values(byAction).flatMap(Object.keys));
  const options = byAction[request.action] ?? {};
  for (const key of Object.keys(request)) {
    if (keys.has(key) && !Object.hasOwn(options, key)) throw Error(key + ' is unavailable for ' + request.action);
  }
  const requireFields = (...fields) => {
    for (const field of fields) {
      if (!Object.hasOwn(request, field)) throw Error(request.action + ' requires ' + field);
    }
  };
  if (request.action === 'sort') requireFields('dimension', 'order');
  if (request.action === 'hierarchy') {
    requireFields('scope', 'state');
    if (request.scope === 'dimension') requireFields('dimension');
    if (request.scope === 'node') requireFields('axis', 'path');
    if (request.scope !== 'dimension' && request.dimension !== undefined) throw Error('dimension requires scope=dimension');
    if (request.scope !== 'node' && (request.axis !== undefined || request.path !== undefined)) {
      throw Error('axis and path require scope=node');
    }
  }
  const defaults = request.action === 'configure'
    ? { clear_all: false, transpose: false, confirm_dependants: false } : {};
  return prepareStudioScenario({
    create_if_missing: request.action !== 'read', return_to_scenario: true,
    row_offset: 0, col_offset: 0, max_rows: 20, max_cols: 10, ...defaults, ...request,
  }, context, { extraTask: { key, uncertain } });
}

const key = 'visualizer.cube_layout';
const uncertain = 'CUBE_RESULT_UNCONFIRMED';
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const shape = studioObjectSchema;
const integer = { type: 'integer' };
const number = { type: 'number' };
const scalar = { oneOf: [text, number, bool, { const: null }] };
const parts = array(shape({
  caption: text, level: nullable(integer), index: nullable(integer), header_id: scalar, total: bool,
  expandable: bool, expanded: bool, sorted: scalar, sort_nested: scalar, sort_header_index: scalar,
  fact: nullable(shape({ name: text, aggregation: integer, type: integer })),
}));
const matrixSchema = shape({
  row_offset: count, col_offset: count, rows_total: count, cols_total: count,
  rows: array(shape({ row_index: count, parts, total: bool })),
  columns: array(shape({ col_index: count, parts, total: bool })),
  cells: array(array(shape({
    row_index: count, col_index: count, text, raw: scalar, numeric_value: nullable(number),
    value_kind: choice('number', 'text', 'empty_or_null', 'no_intersection', 'unavailable'), negative: bool,
  }))),
  rows_truncated: bool, cols_truncated: bool, cells_truncated: bool,
});
const outputIdentity = {
  ...CUBE_IDENTITY_SCHEMA, port_guid: CUBE_VIEW_GUID_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA,
  created: bool, returned_to_scenario: bool, package_saved: { const: false }, ready: bool,
  studio_status: nullable(integer), warnings: array(text),
};
const factName = { name: text, source_name: nullable(text), label: text };
const dimension = array(shape({ name: text, label: text,
  sort: nullable(choice('asc', 'desc', 'original', 'custom')), is_filtered: nullable(bool) }));
const outputSchema = shape({
  ...outputIdentity,
  axes: shape({ rows: dimension, columns: dimension, filters: dimension }), facts_axis: nullable(axes),
  fields: array(shape({ name: text, label: text, data_type: integer, is_free: bool })),
  fields_total: count, fields_truncated: bool,
  facts: array(shape({ ...factName, custom: bool, visible: bool })),
  case_filter: nullable(shape({
    enabled: bool, dimension: nullable(shape(factName)), fact: nullable(shape({ ...factName, custom: bool })),
    cube_function: nullable(shape({ function_type: integer, display_function_type: integer })),
    relation: scalar, top_bottom_n: scalar, part_of_total: scalar, value: scalar, min: scalar, max: scalar,
  })),
  hidden_fact_filter: nullable(bool), matrix: matrixSchema,
  totals: byAction.options.totals, repeat_headers: bool, hide_single_fact: bool,
  column_width_mode: byAction.options.column_width_mode, column_widths: array(number),
  column_widths_offset: { ...count, description: 'Absolute column index of the first visible width. Defaults to zero when omitted.' },
  rows_panel_width: nullable(number), fields_panel_open: bool, auto_calculate: bool,
  hierarchy: shape({ scope: byAction.hierarchy.scope, state: byAction.hierarchy.state, target_count: count }),
}, Object.keys(outputIdentity));
const surface = `(rt,state)=> {
  const normalizeCubeHeaderId = ${normalizeCubeHeaderId};
  return (${createCubeSurface})(rt,state,ctx=>
    (${cubeLayoutSurface})(ctx,${readCubeSummary},${readCubeMatrix},${planCubeAxes},${cubeHierarchyState},${revealCubeCell}));
}`;
const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt, trimCubeMatrix,
  USER_PREVIEW_WIRE_BUDGET, applyCubeAxes, applyCubeHierarchy];

export const visualizerCubeLayoutOp = {
  tool: CUBE_LAYOUT_TOOL,
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube operation before repeating any change.',
  prepare: prepareCubeLayout,
  browserCode: task => makeStudioBrowserCode(runCubeLayout, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runCubeLayout, task, ...args),
  validateReceipt({ parameters: q }, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const out = receipt.output;
    const settings = Object.keys(byAction.options).filter(key => key !== 'column_widths' && q[key] !== undefined);
    const m = out.matrix;
    if (receipt.phase !== 'verified' || out.package_saved !== false || !receipt.cleanup_complete
      || Object.keys(CUBE_IDENTITY_SCHEMA).some(key => q[key] !== out[key])
      || q.view_guid && (out.view_guid !== q.view_guid || out.created)
      || out.created && !q.create_if_missing || out.returned_to_scenario !== q.return_to_scenario
      || !out.ready && (q.action !== 'read' || m)
      || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > USER_PREVIEW_WIRE_BUDGET - 1000)
      throw Error(uncertain);
    if (!out.ready) return;
    // Missing headers can occupy their requested coordinates without being loaded.
    const validTruncation = (headers, total, truncated) => headers.length < total
      ? truncated : !truncated || headers.some(header => header.parts.length === 0);
    if (!m || out.studio_status !== 4 || m.row_offset !== q.row_offset || m.col_offset !== q.col_offset
      || m.rows.length > Math.min(q.max_rows, Math.max(0, m.rows_total - m.row_offset))
      || m.columns.length > Math.min(q.max_cols, Math.max(0, m.cols_total - m.col_offset))
      || !validTruncation(m.rows, m.rows_total, m.rows_truncated)
      || !validTruncation(m.columns, m.cols_total, m.cols_truncated)
      || m.rows.some((row, i) => row.row_index !== q.row_offset + i)
      || m.columns.some((col, i) => col.col_index !== q.col_offset + i)
      || m.cells.length !== m.rows.length || m.cells.some((row, i) => row.length !== m.columns.length
        || row.some((cell, j) => cell.row_index !== m.rows[i].row_index || cell.col_index !== m.columns[j].col_index))
      || out.fields_truncated !== (out.fields.length < out.fields_total)
      || q.action === 'options' && (settings.some(key => q[key] !== out[key])
        || q.column_widths?.some(({ col_index, width }) =>
          out.column_widths[col_index - (out.column_widths_offset ?? 0)] !== width))
      || q.action === 'configure' && q.facts_axis && out.facts_axis !== q.facts_axis
      || q.action === 'sort' && !Object.values(out.axes).flat().some(dim => dim.name === q.dimension && dim.sort === q.order)
      || q.action === 'hierarchy' && (out.hierarchy?.scope !== q.scope || out.hierarchy?.state !== q.state))
      throw Error(uncertain);
  },
};

async function runCubeLayout(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trim, budget, configure, changeHierarchy) {
  const q = task.parameters;
  let port, view, opened = false, changed = false, created = false, returned = false, stage = 'target';
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000),
    () => inspect(step, arg), { label: step });
  const mouse = point => page.mouse.click(point.x, point.y, point.clickCount ? { clickCount: point.clickCount } : undefined);
  const click = async (step, arg, mutates = false) => {
    const point = await wait(step, arg);
    changed ||= mutates;
    opened ||= step === 'launch';
    await mouse(point);
  };
  const graph = async () => {
    if (!await inspect('stable_graph')) {
      const point = await wait('breadcrumb', null, true);
      try { await mouse(point); }
      catch (error) { if (!await inspect('stable_graph')) throw error; }
    }
    await wait('stable_graph', null, true);
    returned = true;
  };
  const result = (status, code = null, output = {}, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, output, effectPossible: changed, cleanupComplete,
    message: code ? code + ' (stage=' + stage + ')' : null,
  });
  const refuse = async code => {
    if (opened && !returned) await graph();
    return result(changed ? 'AMBIGUOUS' : 'NOT_APPLIED', code);
  };
  const command = async cmd => {
    changed = true;
    const gesture = await wait('command', cmd);
    if (gesture.from) {
      await page.mouse.move(gesture.from.x, gesture.from.y);
      await page.mouse.down();
      try { await page.mouse.move(gesture.to.x, gesture.to.y, { steps: 12 }); }
      finally { await page.mouse.up(); }
    } else if (gesture !== true) await mouse(gesture);
    if (cmd.kind === 'menu') await click('menu_item', cmd);
  };
  const verified = (step, arg, matches, mayConfirm = false, deadline = task.deadline - 5000) => {
    let confirmed = false;
    return poll(page, deadline, async () => {
      if (mayConfirm && !confirmed) {
        const point = await inspect('confirmation');
        if (point) {
          confirmed = true;
          await mouse(point);
        }
      }
      const value = await inspect(step, arg);
      return value && matches(value) ? value : null;
    }, { label: step });
  };
  const readSnapshot = matches => {
    let cellsReadyBy;
    return verified('snapshot', null, state => {
      if (!matches(state)) return false;
      const { matrix } = state;
      const cellsPending = state.ready && state.auto_calculate
        && matrix?.rows.some(row => row.parts.length) && matrix.columns.some(col => col.parts.length)
        && matrix.cells.every(row => row.every(cell => cell.value_kind === 'unavailable'));
      if (!cellsPending) return true;
      const now = Date.now();
      cellsReadyBy ??= now + 3000;
      return now >= cellsReadyBy || now + 80 >= task.deadline - 5000;
    });
  };

  if (task.verifyOnly) return inspect('recover');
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
      if (point) await mouse(point);
    } });
    if (card.refusal) return await refuse(card.refusal);
    ({ view, created } = card);
    const readyBy = Date.now() + 1500;
    const before = await readSnapshot(state => state.ready || Date.now() >= readyBy);
    if (!before.ready && q.action !== 'read') return await refuse('VISUALIZER_PREFLIGHT');
    const plan = q.action === 'read' ? {} : await wait('admit');
    if (plan.refusal) return await refuse(plan.refusal);
    const controls = { command, wait, verified };
    let hierarchy, axesMatch;
    if (q.action === 'configure') axesMatch = await configure(q, plan, controls, task.uncertain);
    if (q.action === 'options') await options(before);
    if (q.action === 'sort') {
      const item = { asc: 'mniAscSort', desc: 'mniDescSort', original: 'mniUnsort' }[q.order];
      const selected = state => state.axes?.[plan.axis].find(dim => dim.name === q.dimension)?.sort === q.order;
      if (!selected(before)) {
        await command({ kind: 'menu', axis: plan.axis, dimension: q.dimension, control: 'btnArrow', item });
        await verified('snapshot', null, selected);
      }
    }
    if (q.action === 'hierarchy') hierarchy = await changeHierarchy(q, plan, controls);
    const snapshot = q.action === 'read' ? before : await readSnapshot(
      state => state.ready && (!axesMatch || axesMatch(state)));
    const success = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, created, returned_to_scenario: q.return_to_scenario,
      ...snapshot, ...(hierarchy ? { hierarchy } : {}),
    }), trim, budget);
    if (q.return_to_scenario) await graph();
    if (!await inspect('remember', { result: success })) throw Error(task.uncertain);
    return success;
  } catch {
    const failed = stage;
    let clean = !opened || returned;
    if (!clean) {
      try { await graph(); clean = true; }
      catch {}
    }
    stage = failed;
    return result(changed || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
      changed || !clean ? task.uncertain : 'VISUALIZER_PREFLIGHT', {}, clean);
  }

  async function options(before) {
    const setAutoCalculate = async value => {
      await command({ kind: 'click', control: 'btnSuspendAutoCalculate' });
      return verified('snapshot', null, state => state.auto_calculate === value);
    };
    const transitions = [
      ['totals', value => ({ kind: 'menu', control: 'btnShowTotal',
        item: 'mniShowTotal' + { all: 'All', columns: 'Cols', rows: 'Rows', none: 'None' }[value] })],
      ['repeat_headers', value => ({ kind: 'option', key: 'repeat_headers', value })],
      ['hide_single_fact', value => ({ kind: 'option', key: 'hide_single_fact', value })],
      ['column_width_mode', value => ({ kind: 'option', key: 'column_width_mode', value: value === 'equal_facts' ? 0 : 1 })],
      ['fields_panel_open', () => ({ kind: 'click', control: 'btnFields' })],
      ['rows_panel_width', width => ({ kind: 'resize_rows', width })],
    ];
    let current = before;
    if (q.auto_calculate === true && !current.auto_calculate) current = await setAutoCalculate(true);
    for (const [key, make] of transitions) {
      if (q[key] === undefined || q[key] === current[key]) continue;
      await command(make(q[key]));
      current = await verified('snapshot', null, state => state[key] === q[key]);
    }
    const matchesWidth = (state, { col_index, width }) =>
      state.column_widths?.[col_index - (state.column_widths_offset ?? 0)] === width;
    for (const column of q.column_widths ?? []) {
      if (matchesWidth(current, column)) continue;
      await command({ kind: 'resize_column', ...column });
      const deadline = Math.min(task.deadline - 5000, Date.now() + 2000);
      current = await verified('snapshot', null, state => matchesWidth(state, column), false, deadline);
    }
    if (q.column_widths?.some(column => !matchesWidth(current, column))) throw Error(task.uncertain);
    if (q.auto_calculate === false && current.auto_calculate) await setAutoCalculate(false);
  }

}

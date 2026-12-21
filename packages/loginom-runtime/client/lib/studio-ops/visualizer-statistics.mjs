import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, openCubeCard, selectCubeCard, boundCubeReceipt}
  from './visualizer-cube-common.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {statisticsSurface, statisticsViewContext} from './visualizer-statistics-browser.mjs';
import {STAT_INDICATORS, statisticsMatrix} from './visualizer-statistics-matrix.mjs';

import {statisticsSelector, changeStatisticsSelection} from './visualizer-statistics-selector.mjs';

import {statisticsHistogram, inspectStatisticsHistogram} from './visualizer-statistics-histogram.mjs';

const key = 'visualizer.statistics';
const uncertain = 'STATISTICS_RESULT_UNCONFIRMED';
const identity = CUBE_IDENTITY_SCHEMA;
const guid = CUBE_VIEW_GUID_SCHEMA;
const bool = {type: 'boolean'};
const integer = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER};
const shape = studioObjectSchema;
const object = {type: 'object', additionalProperties: true};
const selectorKey = {oneOf: [{type: 'string', minLength: 1}, {...integer, maximum: 16}]};
const keys = {type: 'array', items: selectorKey, maxItems: 250};
const orientation = {enum: ['columns', 'rows']};
const configKeys = ['selector', 'decision', 'search', 'select', 'deselect', 'select_all', 'selector_offset'];
const histogramKeys = ['show', 'field', 'histogram_offset', 'max_bins', 'settings', 'sort', 'percentage'];
const nullable = schema => ({oneOf: [schema, {const: null}]});
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, view_guid: guid,
  action: {enum: ['read', 'configure', 'orient', 'calculate', 'histogram']},
  field: {type: 'string', minLength: 1}, show: bool,
  histogram_offset: integer, max_bins: {...integer, minimum: 1, maximum: 50},
  percentage: bool, sort: shape({key: {enum: ['Index', 'Mark', 'CountOf', 'Percentage']},
    direction: {enum: ['asc', 'desc', 'clear']}}),
  settings: shape({
    include_null: bool, lower: nullable({type: 'number'}), upper: nullable({type: 'number'}),
    intervals: nullable({...integer, minimum: 1, maximum: 1000}),
  }, []),
  group: {enum: ['order', 'unique']}, cancel: bool,
  orientation, selector: {enum: ['fields', 'indicators']}, decision: {enum: ['inspect', 'apply', 'cancel']},
  search: {type: 'string', minLength: 1, maxLength: 250}, select: keys, deselect: keys,
  select_all: bool, selector_offset: integer,
  create_if_missing: bool, return_to_scenario: bool,
  field_offset: integer, max_fields: {...integer, minimum: 1, maximum: 25}, include_graphs: bool,
}, ['operation_id', ...Object.keys(identity), 'action']);
const outputSchema = shape({
  ...identity, port_guid: guid, view_guid: guid, created: bool, returned_to_scenario: bool,
  package_saved: {const: false}, matrix: object, calculation: object, selection: object, histogram: object,
}, [...Object.keys(identity), 'port_guid', 'view_guid', 'created', 'returned_to_scenario',
  'package_saved', 'matrix', 'calculation']);

function statisticsView(ctx, readMatrix, selector, histogram, indicators) {
  const {q, step, arg} = ctx;
  if (step.startsWith('selector_')) {
    if (!['selector_matches', 'selector_bulk_settled'].includes(step)) return selector(ctx);
    const state = q.search === undefined ? selector({...ctx, step: 'selector_state'})
      : selector({...ctx, step: 'selector_filtered', arg: q.search});
    if (!state) return null;
    const matches = pairs => pairs.every(([key, visible]) =>
      state.records.some(record => record.key === key && record.visible === visible));
    if (step === 'selector_matches') return matches(arg) ? state : null;
    if (state.visible_keys.length !== arg.keys.length || !arg.keys.every(key => state.visible_keys.includes(key))
      || !matches(arg.hidden)) return null;
    const checked = arg.target ?? state.records.find(record => record.key === arg.keys[0])?.visible;
    return matches(arg.keys.map(key => [key, checked])) ? {checked} : null;
  }
  if (step === 'cancel_calculation') {
    const overlay = ctx.overlays();
    if (overlay.dialogs.length || overlay.menus.length
      || overlay.blockingMasks.some(mask => mask !== ctx.form && !ctx.root.contains(mask))) return null;
    return ctx.control('btnCancelProcess');
  }
  if (!ctx.clear() && step !== 'histogram_clear_item') return null;
  if (step === 'control') return ctx.control(arg);
  if (step === 'calculation_idle') return !ctx.component('btnCancelProcess');
  if ((step === 'calculation_state' || step === 'calculation_complete') && ctx.component('btnCancelProcess')) return null;
  const state = readMatrix(ctx, indicators);
  if (!state || state.refusal) return state;
  const {matrix, calculation, source} = state;
  if (step.startsWith('histogram_')) return histogram(ctx, state);
  if (step === 'calculation_state' || step === 'calculation_complete') {
    const available = calculation[q.group + '_available'];
    const evidence = source.items.map(record => {
      const field = record.data;
      const data = field.Statistics?.data ?? field;
      const unique = data.UniqueCount ?? data.Strings?.[16];
      const ready = q.group === 'order' ? [data.HasOrderStatistics === true, data.HasMedianAbsDev === true]
        : [data.HasHistogram === true, data.Statuses?.[16] === 0 && unique != null && String(unique).trim() !== ''];
      const ordinals = q.group === 'order' ? [8, 11] : [0, 16];
      const hasConvertError = data.HasConvertError === true
        || typeof data.ConvertErrorMsg === 'string' && data.ConvertErrorMsg.trim() !== '';
      const settled = ready.every((value, i) => {
        const status = data.Statuses?.[ordinals[i]];
        return value || status === 3 || status === 4 || status === 2 && hasConvertError;
      });
      return {field: field.Name ?? field.fpName, ready, settled};
    });
    const settled = evidence.every(row => row.settled);
    if (step === 'calculation_state') {
      return available === false && !settled ? null : {available, evidence, matrix, calculation};
    }
    const before = arg;
    return available === false && settled && evidence.length === before.length
      && evidence.every((row, i) => row.field === before[i].field)
      && evidence.some((row, i) => row.ready.some((value, j) => value && !before[i].ready[j]))
      ? {matrix, calculation: {...calculation, group: q.group, outcome: 'completed'}} : null;
  }
  if (step === 'orientation') return matrix.orientation === q.orientation ? {matrix, calculation} : null;
  if (step === 'selection_applied') {
    const actual = q.selector === 'fields' ? matrix.shown_fields : matrix.visible_indicators;
    const expected = q.selector === 'indicators' && matrix.orientation === 'rows'
      ? arg.filter(key => key > 1) : arg;
    return expected.length === actual.length && expected.every(key => actual.includes(key))
      ? {matrix, calculation} : null;
  }
  return {matrix, calculation};
}

export const statisticsOperation = `ctx =>
  (${statisticsView})(ctx,${statisticsMatrix},${statisticsSelector},${statisticsHistogram},${JSON.stringify(STAT_INDICATORS)})`;
const surface = `(rt,payload) => (${statisticsSurface})(rt,payload,${statisticsOperation},${statisticsViewContext})`;

export function trimStatistics(result) {
  const matrix = result.matrix;
  const selection = result.selection;
  const histogram = result.histogram;
  if (histogram?.rows.length > matrix.fields.length && histogram.rows.length > 1) {
    histogram.rows.pop();
    histogram.next_offset = histogram.offset + histogram.rows.length;
    return true;
  }
  if (selection?.records.length > matrix.fields.length && selection.records.length > 1) {
    selection.records.pop();
    selection.next_offset = selection.offset + selection.records.length;
    return true;
  }
  if (matrix.fields.length <= 1) return false;
  matrix.fields.pop();
  matrix.next_offset = matrix.offset + matrix.fields.length;
  return true;
}

const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt,
  boundCubeReceipt, trimStatistics, USER_PREVIEW_WIRE_BUDGET, changeStatisticsSelection, inspectStatisticsHistogram];

export const visualizerStatisticsOp = {
  tool: {
    name: 'dock_visualizer_statistics',
    description: 'Read, configure or transpose an exact Statistics card on a prepared active tabular output in Studio 7.4.2. '
      + 'Use view_guid for an existing instance. Actions include independent calculations and detailed histogram pages. '
      + 'See references/studio/visualizer-statistics.md.',
    inputSchema,
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: outputSchema},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Statistics operation before repeating any change.',
  prepare(request, context) {
    const parameters = {field_offset: 0, max_fields: 10, create_if_missing: false,
      return_to_scenario: false, selector_offset: 0, histogram_offset: 0, max_bins: 25, ...request};
    let refusal = null;
    if (request.output_port.startsWith('Output_Var-')) refusal = 'VISUALIZER_VARIABLE_PORT';
    if (request.output_port.startsWith('Output_DataTree-')) refusal = 'VISUALIZER_TREE_PORT';
    if (request.view_guid && request.create_if_missing) refusal = 'STATISTICS_INVALID_REQUEST';
    const configuring = request.action === 'configure';
    const requested = [...(request.select ?? []), ...(request.deselect ?? [])];
    if (configuring && (!request.selector || !request.decision
      || requested.some(key => typeof key !== (request.selector === 'fields' ? 'string' : 'number'))
      || new Set(requested).size !== requested.length
      || request.decision === 'inspect' && (requested.length || request.select_all !== undefined)
      || request.select_all !== undefined && requested.length)
      || !configuring && configKeys.some(key => Object.hasOwn(request, key))
      || (request.action === 'orient') !== Boolean(request.orientation)
      || (request.action === 'calculate') !== Boolean(request.group)
      || request.action !== 'histogram' && histogramKeys.some(key => Object.hasOwn(request, key))
      || request.show === false && (request.field !== undefined || request.settings || request.sort || request.percentage !== undefined)
      || (request.sort || request.percentage !== undefined) && !request.field
      || request.settings && (!request.field || !Object.keys(request.settings).length
        || Object.hasOwn(request.settings, 'include_null') && Object.keys(request.settings).length > 1)
      || Object.hasOwn(request, 'cancel') && request.action !== 'calculate' && !request.settings) refusal = 'STATISTICS_INVALID_REQUEST';
    return prepareStudioScenario(parameters, context, {extraTask: {key, uncertain, refusal}});
  },
  validateReceipt({parameters: q}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {matrix, ...out} = result.output;
    if (result.phase !== 'verified' || !result.cleanup_complete || out.package_saved
      || Object.keys(identity).some(name => q[name] !== out[name])
      || q.view_guid && q.view_guid !== out.view_guid || out.created && !q.create_if_missing
      || q.return_to_scenario !== out.returned_to_scenario || matrix.offset !== q.field_offset
      || q.action === 'histogram' && (!out.histogram || out.histogram.offset !== q.histogram_offset
        || q.field && out.histogram.field !== q.field || q.show === false && out.histogram.status !== 'hidden'
        || out.histogram.rows.length > Math.min(q.max_bins, out.histogram.total - out.histogram.offset)
        || out.histogram.next_offset !== (out.histogram.offset + out.histogram.rows.length < out.histogram.total
          ? out.histogram.offset + out.histogram.rows.length : null))
      || q.group && (out.calculation?.group !== q.group
        || !['completed', 'completed_before_cancel', 'cancel_requested', 'already_unavailable'].includes(out.calculation.outcome))
      || q.orientation && q.orientation !== matrix.orientation || q.selector && (out.selection?.selector !== q.selector
        || out.selection.offset !== q.selector_offset)
      || matrix.fields.length > Math.min(q.max_fields, matrix.total - matrix.offset)
      || matrix.next_offset !== (matrix.offset + matrix.fields.length < matrix.total
        ? matrix.offset + matrix.fields.length : null)) throw Error(uncertain);
  },
  browserCode: task => makeStudioBrowserCode(runStatistics, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runStatistics, task, ...args),
};

async function runStatistics(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trim, budget, configure, histogram) {
  const q = task.parameters;
  let port, view, created, stage, changed = false, navigated = false, returned = false;
  let histogramDraftPending = false, selectorDraftPending = false;
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, {task, step, arg, port, view});
  };
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000),
    () => inspect(step, arg), {label: step});
  const mouse = point => page.mouse.click(point.x, point.y, point.clickCount ? {clickCount: point.clickCount} : undefined);
  const click = async (step, arg, mutates = false) => {
    const point = await wait(step, arg);
    changed ||= mutates;
    navigated ||= step === 'launch' || step === 'card';
    await mouse(point);
  };
  const result = (status, code, output, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, output,
    effectPossible: changed || histogramDraftPending || selectorDraftPending, cleanupComplete,
    message: code ? code + ' (stage=' + (stage ?? 'request') + ')' : null,
  });
  const graph = async () => {
    if (!await inspect('stable_graph')) await mouse(await wait('breadcrumb', null, true));
    await wait('stable_graph', null, true);
    returned = true;
  };
  if (task.verifyOnly) return inspect('recover');
  if (task.refusal) return result('NOT_APPLIED', task.refusal);
  try {
    const target = await wait('target');
    if (target.refusal) return result('NOT_APPLIED', target.refusal);
    port = target.port;
    const card = await open(target, q, {wait, click, select, selectNode: async () => {
      const {point} = await wait('select_node');
      if (point) await mouse(point);
    }});
    if (card.refusal) {
      if (q.return_to_scenario && navigated) await graph();
      return result('NOT_APPLIED', card.refusal);
    }
    ({view, created} = card);
    let previous;
    const stableSnapshot = () => poll(page, task.deadline - 5000, async () => {
      const current = await inspect('snapshot');
      if (!current || current.refusal) return current;
      const signature = JSON.stringify(current);
      const stable = signature === previous;
      previous = signature;
      return stable ? current : null;
    }, {label: 'stable Statistics matrix'});
    let snapshot = await stableSnapshot();
    let selection;
    if (!snapshot.refusal && q.action === 'orient' && snapshot.matrix.orientation !== q.orientation) {
      await click('control', 'btnStatisticsInRows', true);
      await wait('orientation');
      snapshot = await stableSnapshot();
    }
    if (!snapshot.refusal && q.action === 'configure') {
      const configured = await configure(q, wait, click, mouse, page, pending => { selectorDraftPending = pending; });
      if (configured.refusal) snapshot = configured;
      else {
        selection = configured.selection;
        if (configured.expected !== null) await wait('selection_applied', configured.expected);
        snapshot = await stableSnapshot();
      }
    }
    if (!snapshot.refusal && q.action === 'calculate') {
      const button = q.group === 'order' ? 'btnCalculateOrderStatistics' : 'btnExtractUniqueValues';
      const before = await wait('calculation_state');
      if (before.available === null) snapshot = {refusal: 'STATISTICS_CALCULATION_UNAVAILABLE'};
      else if (!before.available) {
        snapshot = {matrix: before.matrix,
          calculation: {...before.calculation, group: q.group, outcome: 'already_unavailable'}};
      } else {
        await click('control', button, true);
        if (!q.cancel) snapshot = await wait('calculation_complete', before.evidence);
        else {
          const outcome = await poll(page, task.deadline - 5000, async () => {
            const point = await inspect('cancel_calculation');
            if (point) return {point};
            const complete = await inspect('calculation_complete', before.evidence);
            return complete ? {complete} : null;
          }, {label: 'Statistics calculation cancellation'});
          if (outcome.point) {
            await mouse(outcome.point);
            await wait('calculation_idle');
            snapshot = await stableSnapshot();
            snapshot.calculation = {...snapshot.calculation, group: q.group, outcome: 'cancel_requested'};
          } else {
            snapshot = outcome.complete;
            snapshot.calculation.outcome = 'completed_before_cancel';
          }
        }
      }
    }
    if (!snapshot.refusal && q.action === 'histogram') {
      const details = await histogram(q, wait, click, mouse, page, () => { changed = true; },
        pending => { histogramDraftPending = pending; });
      snapshot = details.refusal ? details : {...await wait('snapshot'), ...details};
    }
    if (q.return_to_scenario) await graph();
    if (snapshot.refusal) return result(changed ? 'FAILED' : 'NOT_APPLIED', snapshot.refusal);
    const done = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, created, returned_to_scenario: returned, ...snapshot, ...(selection ? {selection} : {}),
    }), trim, budget);
    await wait('remember', done, true);
    return done;
  } catch {
    const failedStage = stage;
    if (q.return_to_scenario && navigated && !returned) {
      try { await graph(); } catch {}
    }
    stage = failedStage;
    const draftUnsettled = failedStage?.startsWith('selector_') || histogramDraftPending || selectorDraftPending;
    const unknown = changed || draftUnsettled || q.return_to_scenario && navigated && !returned;
    const code = failedStage === 'snapshot' ? 'STATISTICS_DATA_UNAVAILABLE'
      : failedStage?.startsWith('histogram_') ? 'STATISTICS_HISTOGRAM_UNAVAILABLE' : 'VISUALIZER_PREFLIGHT';
    return result(unknown ? 'AMBIGUOUS' : 'NOT_APPLIED', unknown ? task.uncertain : code, {}, !unknown);
  }
}

import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt} from './visualizer-cube-common.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {statisticsSurface, statisticsViewContext} from './visualizer-statistics-browser.mjs';
import {STAT_INDICATORS, statisticsMatrix} from './visualizer-statistics-matrix.mjs';
import {trimStatistics} from './visualizer-statistics.mjs';
import {statisticsSelectionSurface, selectStatistics} from './visualizer-statistics-selection-browser.mjs';

const key = 'visualizer.statistics_selection';
const uncertain = 'STATISTICS_SELECTION_UNCONFIRMED';
const identity = {...CUBE_IDENTITY_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA};
const selector = {enum: ['fields', 'indicators']};
const cancelWith = {enum: ['button', 'close']};
const ordinal = {type: 'integer', minimum: 0, maximum: 16};
const offset = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER};
const evidence = {type: 'object', additionalProperties: true};

const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...identity, selector,
  selection: {type: 'array', items: {oneOf: [{type: 'string', minLength: 1}, ordinal]}},
  cancel_with: cancelWith, catalog_offset: offset,
}, ['operation_id', ...Object.keys(identity), 'selector']);
const outputSchema = studioObjectSchema({
  ...identity, port_guid: CUBE_VIEW_GUID_SCHEMA, selector,
  action: {enum: ['read', 'apply', 'cancel']}, catalog: evidence, matrix: evidence,
  matrix_matches_selection: {type: 'boolean'}, package_saved: {const: false},
});

const surface = `(rt,payload) => (${statisticsSelectionSurface})(rt,payload,${statisticsSurface},
  ${statisticsViewContext},${selectStatistics},${statisticsMatrix},${JSON.stringify(STAT_INDICATORS)})`;
const args = [surface, makeStudioReceipt, boundCubeReceipt, trimSelection, trimStatistics, USER_PREVIEW_WIRE_BUDGET];

export const visualizerStatisticsSelectionOp = {
  tool: {
    name: 'dock_visualizer_statistics_selection',
    description: 'Read or replace the fields or indicators of an already open Statistics card in Studio 7.4.2. '
      + 'Use exact Name or EnumOrd keys. See references/studio/visualizer-statistics-selection.md.',
    inputSchema,
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 90_000, output_schema: outputSchema},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Statistics selector operation before repeating any change.',
  prepare(request, context) {
    const {selector, selection, cancel_with, output_port} = request;
    let refusal = null;
    if (!output_port.startsWith('Output_Data-')) refusal = 'STATISTICS_TABULAR_PORT_REQUIRED';
    if (cancel_with && !selection || selection && (new Set(selection).size !== selection.length
      || selection.some(value => typeof value !== (selector === 'fields' ? 'string' : 'number')))) {
      refusal = 'STATISTICS_SELECTION_INVALID_REQUEST';
    }
    return prepareStudioScenario({catalog_offset: 0, ...request}, context, {extraTask: {key, uncertain, refusal}});
  },
  validateReceipt({parameters: q}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const out = result.output;
    const {catalog} = out;
    const action = q.cancel_with ? 'cancel' : q.selection ? 'apply' : 'read';
    if (result.phase !== 'verified' || !result.cleanup_complete || out.package_saved !== false
      || Object.keys(identity).some(name => q[name] !== out[name]) || q.selector !== out.selector || action !== out.action
      || !out.port_guid || !['columns', 'rows'].includes(out.matrix?.orientation) || out.matrix.row_count == null
      || catalog?.offset !== q.catalog_offset || !Number.isSafeInteger(catalog.total)
      || !Array.isArray(catalog.items) || catalog.offset + catalog.items.length > catalog.total
      || catalog.offset < catalog.total && !catalog.items.length
      || catalog.next_offset !== (catalog.offset + catalog.items.length < catalog.total
        ? catalog.offset + catalog.items.length : null)) throw Error(uncertain);
  },
  browserCode: task => makeStudioBrowserCode(runSelection, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runSelection, task, ...args),
};

function trimSelection(out, trimMatrix) {
  if (trimMatrix(out)) return true;
  if (out.matrix.fields.length) {
    out.matrix.fields.pop();
    out.matrix.next_offset = out.matrix.offset;
    return true;
  }
  if (out.catalog.items.length <= 1) return false;
  out.catalog.items.pop();
  out.catalog.next_offset = out.catalog.offset + out.catalog.items.length;
  return true;
}

async function runSelection(page, task, runtime, poll, evaluate, surface, receipt, bound, trim, trimMatrix, budget) {
  const q = task.parameters;
  let stage, outstanding = false, closing = false, applied = false, cancelUnconfirmed = false;
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, {task, step, arg});
  };
  if (task.verifyOnly) return inspect('recover');
  const result = (status, code, output, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, output, cleanupComplete, effectPossible: applied || cancelUnconfirmed,
    message: code ? code + ' (stage=' + (stage ?? 'request') + ')' : null,
  });
  if (task.refusal) return result('NOT_APPLIED', task.refusal);
  const mouse = point => page.mouse.click(point.x, point.y);
  const refuse = code => { throw Object.assign(Error(code), {refusal: code}); };
  const wait = async (step, arg, cleanup = false) => {
    const observation = await poll(page, task.deadline - (cleanup ? 0 : 5000),
      () => inspect(step, arg), {label: step});
    if (observation.refusal) refuse(observation.refusal);
    return observation;
  };
  const open = async () => {
    const point = await wait('open');
    outstanding = true;
    closing = false;
    await mouse(point);
    return wait('catalog');
  };
  const closed = async cleanup => {
    await wait('closed', null, cleanup);
    outstanding = false;
  };
  const close = async (step, arg, cleanup = false) => {
    const target = await wait(step, arg, cleanup);
    closing = true;
    if (step === 'apply') applied = true;
    if (target.escape) await page.keyboard.press('Escape');
    else await mouse(target);
    await closed(cleanup);
  };
  const sameSet = (left, right) => {
    const keys = new Set(left);
    const other = new Set(right);
    return keys.size === left.length && other.size === right.length
      && keys.size === other.size && right.every(key => keys.has(key));
  };
  const selected = catalog => catalog.filter(row => row.selected).map(row => row.key);
  const action = q.cancel_with ? 'cancel' : q.selection ? 'apply' : 'read';

  try {
    const before = await wait('before');
    const original = await open();
    const keys = new Set(original.map(row => row.key));
    if (q.catalog_offset > original.length) refuse('STATISTICS_CATALOG_OFFSET_OUT_OF_RANGE');
    if (q.selection?.some(key => !keys.has(key))) refuse('STATISTICS_SELECTION_KEY_UNAVAILABLE');
    const wanted = new Set(q.selection);
    const changes = q.selection ? original.filter(row => row.selected !== wanted.has(row.key)) : [];
    for (const row of changes) {
      const change = {key: row.key, selected: wanted.has(row.key)};
      await mouse(await wait('toggle', change));
      await wait('confirmed', change);
    }
    if (action === 'apply' && changes.length) await close('apply', q.selection);
    else await close('cancel', q.cancel_with ?? 'button');

    let catalog = original;
    if (q.selection) {
      cancelUnconfirmed = action === 'cancel' && changes.length > 0;
      catalog = await open();
      const committed = action === 'apply' ? q.selection : selected(original);
      if (!sameSet(original.map(row => row.key), catalog.map(row => row.key))
        || !sameSet(selected(catalog), committed)) throw Error('Statistics selector selection changed');
      await close('cancel', 'verification');
    }
    let previous;
    const after = await poll(page, task.deadline - 5000, async () => {
      const current = await inspect('after');
      if (!current || current.matrix.orientation !== before.matrix.orientation
        || current.matrix.row_count !== before.matrix.row_count
        || (q.selector === 'fields'
          ? !sameSet(current.matrix.visible_indicators, before.matrix.visible_indicators)
          : !sameSet(current.matrix.shown_fields, before.matrix.shown_fields))
        || (q.cancel_with && !current.matrix_unchanged)) {
        previous = undefined;
        return null;
      }
      const signature = JSON.stringify(current);
      const stable = signature === previous;
      previous = signature;
      return stable ? current : null;
    }, {intervalMs: applied ? 1300 : 80, label: 'stable Statistics selection matrix'});

    cancelUnconfirmed = false;
    const {matrix} = after;
    const visible = q.selector === 'fields' ? matrix.shown_fields : matrix.visible_indicators;
    const visibleKeys = new Set(visible);
    // Studio omits both chart ordinals when indicators are arranged in rows.
    const expected = catalog.filter(row => row.selected
      && !(q.selector === 'indicators' && matrix.orientation === 'rows' && row.key < 2)).map(row => row.key);
    const items = catalog.slice(q.catalog_offset, q.catalog_offset + 25)
      .map(row => ({...row, visible_in_matrix: visibleKeys.has(row.key)}));
    const end = q.catalog_offset + items.length;
    const {shown_fields, ...preview} = matrix;
    const outcome = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      view_guid: q.view_guid, port_guid: after.port_guid, selector: q.selector, action,
      catalog: {offset: q.catalog_offset, total: catalog.length, items, next_offset: end < catalog.length ? end : null},
      matrix: {...preview, shown_field_count: shown_fields.length},
      matrix_matches_selection: sameSet(visible, expected),
    }), output => trim(output, trimMatrix), budget);
    await wait('remember', outcome, true);
    return outcome;
  } catch (error) {
    const failedStage = stage;
    if (outstanding) {
      try {
        if (closing) await closed(true);
        else await close('cancel', 'button', true);
      } catch {}
    }
    stage = failedStage;
    const unconfirmed = applied || outstanding || cancelUnconfirmed;
    return result(unconfirmed ? 'AMBIGUOUS' : 'NOT_APPLIED',
      unconfirmed ? task.uncertain : error.refusal ?? 'STATISTICS_SELECTOR_UNAVAILABLE', {}, !outstanding);
  }
}

import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, openCubeCard, selectCubeCard, boundCubeReceipt}
  from './visualizer-cube-common.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {statisticsSurface, statisticsViewContext} from './visualizer-statistics-browser.mjs';
import {STAT_INDICATORS, statisticsMatrix} from './visualizer-statistics-matrix.mjs';

const key = 'visualizer.statistics';
const uncertain = 'STATISTICS_RESULT_UNCONFIRMED';
const identity = CUBE_IDENTITY_SCHEMA;
const guid = CUBE_VIEW_GUID_SCHEMA;
const bool = {type: 'boolean'};
const integer = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER};
const orientation = {enum: ['columns', 'rows']};
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...identity, view_guid: guid,
  action: {enum: ['read', 'orient']}, orientation,
  create_if_missing: bool, return_to_scenario: bool,
  field_offset: integer, max_fields: {...integer, minimum: 1, maximum: 25}, include_graphs: bool,
}, ['operation_id', ...Object.keys(identity), 'action']);
const outputSchema = studioObjectSchema({
  ...identity, port_guid: guid, view_guid: guid, created: bool, returned_to_scenario: bool,
  package_saved: {const: false}, matrix: {type: 'object', additionalProperties: true},
});

function statisticsView(ctx, readMatrix, indicators) {
  if (!ctx.clear()) return null;
  if (ctx.step === 'control') return ctx.control('btnStatisticsInRows');
  return readMatrix(ctx, indicators);
}

const statisticsOperation = `ctx => (${statisticsView})(ctx,${statisticsMatrix},${JSON.stringify(STAT_INDICATORS)})`;
const surface = `(rt,payload) => (${statisticsSurface})(rt,payload,${statisticsOperation},${statisticsViewContext})`;

export function trimStatistics({matrix}) {
  if (matrix.fields.length <= 1) return false;
  matrix.fields.pop();
  matrix.next_offset = matrix.offset + matrix.fields.length;
  return true;
}

const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt,
  boundCubeReceipt, trimStatistics, USER_PREVIEW_WIRE_BUDGET];

export const visualizerStatisticsOp = {
  tool: {
    name: 'dock_visualizer_statistics',
    description: 'Read matrix pages or transpose the axes of a Statistics card on a prepared active tabular output in Studio 7.4.2. '
      + 'Use view_guid to target an existing instance. See references/studio/visualizer-statistics.md.',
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
      return_to_scenario: false, ...request};
    let refusal = null;
    if (request.output_port.startsWith('Output_Var-')) refusal = 'VISUALIZER_VARIABLE_PORT';
    if (request.output_port.startsWith('Output_DataTree-')) refusal = 'VISUALIZER_TREE_PORT';
    if (request.view_guid && request.create_if_missing
      || (request.action === 'orient') !== (request.orientation !== undefined)) refusal = 'STATISTICS_INVALID_REQUEST';
    return prepareStudioScenario(parameters, context, {extraTask: {key, uncertain, refusal}});
  },
  validateReceipt({parameters: q}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {matrix, ...out} = result.output;
    if (result.phase !== 'verified' || !result.cleanup_complete || out.package_saved !== false
      || Object.keys(identity).some(name => q[name] !== out[name])
      || q.view_guid && q.view_guid !== out.view_guid || out.created && !q.create_if_missing
      || q.return_to_scenario !== out.returned_to_scenario || matrix.offset !== q.field_offset
      || !orientation.enum.includes(matrix.orientation) || q.orientation && q.orientation !== matrix.orientation
      || !Number.isSafeInteger(matrix.total) || matrix.total < matrix.offset
      || !Array.isArray(matrix.fields) || matrix.fields.length > Math.min(q.max_fields, matrix.total - matrix.offset)
      || matrix.offset < matrix.total && matrix.fields.length === 0
      || matrix.next_offset !== (matrix.offset + matrix.fields.length < matrix.total
        ? matrix.offset + matrix.fields.length : null)) throw Error(uncertain);
  },
  browserCode: task => makeStudioBrowserCode(runStatistics, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runStatistics, task, ...args),
};

async function runStatistics(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trim, budget) {
  const q = task.parameters;
  let port, view, created, stage, changed = false, navigated = false, returned = false;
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
    status, actionKey: task.key, code, output, effectPossible: changed, cleanupComplete,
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
    const stableSnapshot = expected => {
      let previous;
      return poll(page, task.deadline - 5000, async () => {
        const current = await inspect('snapshot');
        if (current?.refusal) return current;
        if (!current || expected && (current.matrix.orientation !== q.orientation
          || current.matrix.row_count !== expected.row_count)) {
          previous = undefined;
          return null;
        }
        const signature = JSON.stringify(current);
        const stable = signature === previous;
        previous = signature;
        return stable ? current : null;
      }, {label: 'stable Statistics matrix'});
    };
    let snapshot = await stableSnapshot();
    if (!snapshot.refusal && q.action === 'orient' && snapshot.matrix.orientation !== q.orientation) {
      await click('control', null, true);
      snapshot = await stableSnapshot(snapshot.matrix);
    }
    if (q.return_to_scenario) await graph();
    if (snapshot.refusal) return result(changed ? 'FAILED' : 'NOT_APPLIED', snapshot.refusal);
    const done = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, created, returned_to_scenario: returned, ...snapshot,
    }), trim, budget);
    await wait('remember', done, true);
    return done;
  } catch {
    const failedStage = stage;
    if (q.return_to_scenario && navigated && !returned) {
      try { await graph(); } catch {}
    }
    stage = failedStage;
    const unknown = changed || q.return_to_scenario && navigated && !returned;
    const code = failedStage === 'snapshot' ? 'STATISTICS_DATA_UNAVAILABLE' : 'VISUALIZER_PREFLIGHT';
    return result(unknown ? 'AMBIGUOUS' : 'NOT_APPLIED', unknown ? task.uncertain : code, {}, !unknown);
  }
}

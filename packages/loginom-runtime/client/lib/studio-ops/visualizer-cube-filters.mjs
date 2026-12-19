import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_COMMON_REFUSALS, CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt,
  createCubeSurface, openCubeCard, readCubeSummary, selectCubeCard,
} from './visualizer-cube-common.mjs';
import { cubeFilterInventory, cubeFiltersSurface } from './visualizer-cube-filters-browser.mjs';
import { normalizeCubeHeaderId, readCubeMatrix, trimCubeMatrix } from './visualizer-cube-layout-helpers.mjs';
import { previewWireSize, USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';
import {
  FACT_RELATIONS, FILTER_INVALID, MASK_ACTIONS, MASK_CONDITIONS, cubeFactMatches, cubeMemberValue,
  cubeFilterScalar, cubeMemberWindow, cubeValueChecks, factFilterArguments, readCubeMembers, trimCubeFilterReceipt,
  writeCubeClipboard,
} from './visualizer-cube-filters-helpers.mjs';

const bool = { type: 'boolean' };
const text = { type: 'string' };
const field = { ...text, minLength: 1 };
const scalar = { oneOf: [text, { type: 'number' }, bool, { const: null }] };
const batch = { type: 'array', items: scalar, maxItems: 50_001 };
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const choice = (...values) => ({ enum: values });
const byAction = {
  read: {
    dimension: field, offset: { ...count, default: 0 }, limit: { ...count, maximum: 1000, default: 50 },
    search: text, search_step: choice('first', 'next', 'prev'), copy_selected: bool,
  },
  dimension_values: {
    dimension: field, mode: choice('multiple', 'single', 'combined'), policy: choice('include', 'exclude'),
    select_all: bool, clear_all: bool, invert: bool, include_values: batch, exclude_values: batch,
    set_values: batch, apply_values: batch, paste_values: bool, copy_selected: bool, loop: bool,
  },
  dimension_mask: {
    dimension: field, pattern: field, condition: choice(...MASK_CONDITIONS), mask_action: choice(...MASK_ACTIONS),
    case_sensitive: { ...bool, default: false }, apply: { ...bool, default: true },
  },
  dimension_step: {
    dimension: field, direction: choice('next', 'prev'),
    steps: { ...count, minimum: 1, default: 1 }, loop: bool,
  },
  fact_filter: {
    clear: bool, dimension: field, fact: field, agg: count, relation: choice(...FACT_RELATIONS),
    value: scalar, min: scalar, max: scalar,
    top_n: { type: 'integer', minimum: 0, maximum: 2 ** 31 - 1 },
    share_percent: { type: 'number', minimum: 0, maximum: 100 },
  },
};
const refusalCodes = [
  ...CUBE_COMMON_REFUSALS, FILTER_INVALID, 'CUBE_FILTER_DIMENSION_UNAVAILABLE',
  'CUBE_FILTER_VALUE_NOT_FOUND', 'CUBE_FILTER_FACT_UNAVAILABLE',
];
const refusals = refusalCodes.join(', ');
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...CUBE_IDENTITY_SCHEMA,
  action: choice(...Object.keys(byAction)), view_guid: CUBE_VIEW_GUID_SCHEMA,
  return_to_scenario: { ...bool, default: true },
  ...Object.assign({}, ...Object.values(byAction)),
}, ['operation_id', ...Object.keys(CUBE_IDENTITY_SCHEMA), 'action']);
inputSchema.description = 'Action-specific Cube filter settings. Refusals: ' + refusals;

export const CUBE_FILTERS_TOOL = {
  name: 'dock_visualizer_cube_filters',
  description: [
    'Inspect or change filters on an existing Cube from the active prepared tabular output.',
    'Supply operation_id, document_id, workflow_id, node_id and output_port. Use view_guid for multiple Cube cards.',
    'return_to_scenario defaults to true. package_saved is false.',
    'read summarizes dimension and fact filters. Set dimension for offset/limit, search/search_step (first/next/prev) or copy_selected.',
    'dimension_values requires dimension. Use mode (multiple/single/combined), policy (include/exclude), loop,',
    'select_all, clear_all, invert, include_values, exclude_values, set_values, apply_values, paste_values or copy_selected.',
    'dimension_mask uses dimension, pattern, condition (' + MASK_CONDITIONS.join('/') + '),',
    'mask_action (check/uncheck/add/remove), case_sensitive (default false) and apply (default true). Preview returns up to 100 typed checked_items.',
    'dimension_step uses dimension, direction (next/prev), steps (default 1) and optional loop.',
    'fact_filter accepts clear=true or dimension, fact, agg, relation (' + FACT_RELATIONS.join('/') + '),',
    'with the applicable value, min/max, top_n or share_percent (up to two decimal places, in 0.01% increments).',
    'Refusals: ' + refusals,
  ].join(' '),
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

export function prepareCubeFilters(request, context) {
  const { action } = request;
  const options = byAction[action];
  const known = new Set(Object.values(byAction).flatMap(Object.keys));
  const requireFields = (...fields) => fields.every(key => Object.hasOwn(request, key));
  const invalid = () => { throw Error(FILTER_INVALID); };
  if (!options || Object.keys(request).some(key => known.has(key) && !Object.hasOwn(options, key))) invalid();
  let defaults = {};
  if (action === 'read') {
    if (!request.dimension && Object.keys(options).some(key => key !== 'dimension' && Object.hasOwn(request, key))) invalid();
    if (request.search_step !== undefined && !request.search) invalid();
    defaults = { offset: 0, limit: 50 };
  }
  if (action === 'dimension_values') {
    const replacements = ['select_all', 'clear_all', 'invert', 'paste_values'].filter(key => request[key]);
    replacements.push(...['set_values', 'apply_values'].filter(key => Object.hasOwn(request, key)));
    if (!request.dimension || replacements.length > 1) invalid();
  }
  if (action === 'dimension_mask') {
    if (!requireFields('dimension', 'pattern', 'condition', 'mask_action')) invalid();
    defaults = { case_sensitive: false, apply: true };
  }
  if (action === 'dimension_step') {
    if (!requireFields('dimension', 'direction')) invalid();
    defaults = { steps: 1 };
  }
  const fact = action === 'fact_filter' ? factFilterArguments(request) : null;
  if (action === 'fact_filter' && fact === null) invalid();
  return prepareStudioScenario({
    return_to_scenario: true, create_if_missing: false, ...defaults, ...request,
  }, context, { extraTask: { key: 'visualizer.cube_filters', uncertain: 'CUBE_RESULT_UNCONFIRMED', fact } });
}

const nullable = schema => ({ oneOf: [schema, { const: null }] });
const array = items => ({ type: 'array', items });
const memberFields = { index: count, label: text, value: scalar };
const item = studioObjectSchema({ ...memberFields, checked: bool });
const maskPreviewLimit = 100;
const identity = { name: text, source_name: nullable(text), label: text };
const required = {
  ...CUBE_IDENTITY_SCHEMA, port_guid: CUBE_VIEW_GUID_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA,
  returned_to_scenario: bool, package_saved: { const: false }, auto_calculate: bool,
  dimensions: array(studioObjectSchema({
    axis: choice('rows', 'columns', 'filters'), name: text, label: text, enabled: bool, hidden: bool,
    mode: byAction.dimension_values.mode, policy: byAction.dimension_values.policy, loop: bool,
    total: count, checked_count: count, selected_index: { type: 'integer' },
  })),
  hidden_fact_filter: nullable(bool),
  fact_filter: nullable(studioObjectSchema({
    enabled: bool, dimension: nullable(studioObjectSchema(identity)),
    fact: nullable(studioObjectSchema({ ...identity, custom: bool })),
    cube_function: nullable(studioObjectSchema({ function_type: count, display_function_type: count })),
    relation: scalar, top_bottom_n: scalar, part_of_total: scalar, value: scalar, min: scalar, max: scalar,
  })),
  warnings: array(text), matrix: studioObjectSchema({
    row_offset: count, col_offset: count, rows_total: count, cols_total: count,
    rows: array({ type: 'object', additionalProperties: true }),
    columns: array({ type: 'object', additionalProperties: true }),
    cells: array(array({ type: 'object', additionalProperties: true })),
    rows_truncated: bool, cols_truncated: bool, cells_truncated: bool,
  }),
};
const outputSchema = studioObjectSchema({
  ...required,
  values: studioObjectSchema({
    total: count, offset: count, items: array(item), items_truncated: bool, match: nullable(item), search_matches: count,
  }),
  copied: bool,
  mask: studioObjectSchema({
    applied: bool, checked_count: count, total: count,
    checked_items: { ...array(studioObjectSchema({ ...memberFields, is_null: bool })), maxItems: maskPreviewLimit },
    checked_items_truncated: bool,
  }, ['applied', 'checked_count', 'total']),
  steps_moved: count,
}, Object.keys(required));

const settings = {
  modes: byAction.dimension_values.mode.enum,
  maskPreviewLimit,
  maskActions: ['add', 'remove', 'check', 'uncheck'],
  maskConditions: {
    contains: 0, not_contains: 1, equals: 2, not_equals: 3,
    starts_with: 4, not_starts_with: 5, ends_with: 6, not_ends_with: 7,
  },
};
const surface = `(rt,state)=> {
  const normalizeCubeHeaderId = ${normalizeCubeHeaderId};
  return (${createCubeSurface})(rt,state,ctx=>
    (${cubeFiltersSurface})(ctx,${cubeFilterInventory},${readCubeSummary},${readCubeMatrix},
      ${readCubeMembers},${cubeMemberValue},${cubeMemberWindow},${cubeValueChecks},
      ${writeCubeClipboard},${cubeFilterScalar},${JSON.stringify(settings)}));
}`;
const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt, trimCubeFilterReceipt, trimCubeMatrix,
  USER_PREVIEW_WIRE_BUDGET,
  refusalCodes, cubeFactMatches];
const uncertain = 'CUBE_RESULT_UNCONFIRMED';

export const visualizerCubeFiltersOp = {
  tool: CUBE_FILTERS_TOOL,
  action: { action_key: 'visualizer.cube_filters', revision: '1', capability: 'visualizer.cube_filters',
    timeout_ms: 120_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube filter operation before repeating any change.',
  prepare: prepareCubeFilters,
  browserCode: task => makeStudioBrowserCode(runCubeFilters, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runCubeFilters, task, ...args),
  validateReceipt({ parameters: q }, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const out = receipt.output;
    if (receipt.phase !== 'verified' || out.package_saved !== false || !receipt.cleanup_complete
      || Object.keys(CUBE_IDENTITY_SCHEMA).some(key => q[key] !== out[key])
      || q.view_guid && q.view_guid !== out.view_guid || out.returned_to_scenario !== q.return_to_scenario
      || q.action === 'fact_filter' && !cubeFactMatches(out, q, factFilterArguments(q))
      || q.action === 'read' && q.dimension && out.values?.offset !== q.offset
      || q.action === 'dimension_mask' && out.mask?.applied !== q.apply
      || q.action === 'dimension_step' && (!(out.steps_moved >= 0) || out.steps_moved > q.steps)
      || Boolean(out.copied) !== Boolean(q.copy_selected)
      || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > USER_PREVIEW_WIRE_BUDGET - 1000) {
      throw Error(uncertain);
    }
  },
};

async function runCubeFilters(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trimValues, trimMatrix,
  budget, refusals, factMatches) {
  const q = task.parameters;
  let port, view, opened = false, editor = false, changed = false, stage = 'target';
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  const wait = (step, arg, check = Boolean, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000), async () => {
    const value = await inspect(step, arg);
    if (value?.refusal) throw Error(value.refusal);
    return check(value) ? value : null;
  }, { label: step });
  const clickPoint = point => page.mouse.click(point.x, point.y, point.clickCount ? { clickCount: point.clickCount } : undefined);
  const click = async (step, arg) => {
    const point = await wait(step, arg);
    if (step === 'launch') opened = true;
    if (step === 'open_filter') editor = true;
    if (step === 'apply') changed = true;
    await clickPoint(point);
  };
  const graph = async () => {
    if (!await inspect('stable_graph')) await clickPoint(await wait('breadcrumb', null, Boolean, true));
    await wait('stable_graph', null, Boolean, true);
    opened = false;
  };
  const cancel = async () => {
    if (!editor) return;
    const point = await wait('cancel', null, Boolean, true);
    if (!point.closed) await clickPoint(point);
    await wait('closed', null, Boolean, true);
    editor = false;
  };
  const result = (status, code = null, output = {}, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, output, effectPossible: changed, cleanupComplete,
    message: code ? code + ' (stage=' + stage + ')' : null,
  });
  const once = async (step, arg) => {
    const outcome = await inspect(step, arg);
    if (!outcome || outcome.refusal) throw Error(outcome?.refusal ?? 'VISUALIZER_PREFLIGHT');
    return outcome;
  };
  if (task.verifyOnly) {
    if (!task.verifyCleanupOnly) return inspect('recover');
    if (!await inspect('stable_graph')) throw Error(task.uncertain);
    return result('NOT_APPLIED', 'VISUALIZER_PREFLIGHT');
  }
  try {
    let target = await inspect('target');
    if (target?.busy) {
      const deadline = Math.min(task.deadline - 5000, Date.now() + 2000);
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
      target.gallery = false;
    }
    const card = await open(target, q, { wait, click, select, selectNode: async () => {
      const { hover, point } = await wait('select_node');
      if (hover) await page.mouse.move(hover.x, hover.y);
      if (point) await clickPoint(point);
    } });
    if (card.refusal) throw Error(card.refusal);
    view = card.view;
    const before = await wait('snapshot');
    const factRequest = q.action === 'fact_filter';
    const dimensionRead = q.action === 'read';
    const stepRequest = q.action === 'dimension_step';
    const selected = before.dimensions.find(dim => dim.name === q.dimension && !dim.hidden);
    const already = factRequest && factMatches(before, q, task.fact);
    const preview = q.action === 'dimension_mask' && q.apply === false;
    if (!factRequest && q.dimension && !selected) throw Error('CUBE_FILTER_DIMENSION_UNAVAILABLE');
    if (!before.auto_calculate && stepRequest) throw Error('VISUALIZER_PREFLIGHT');
    if (stepRequest && selected.mode === 'multiple') throw Error('CUBE_FILTER_INVALID');
    if (q.copy_selected || q.paste_values) {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: task.origin });
    }

    const extra = {};
    const needsEditor = factRequest ? !already : stepRequest ? q.loop !== undefined && q.loop !== selected.loop : q.dimension;
    if (needsEditor) {
      await click('open_filter');
      await wait('editor');
      if (dimensionRead) extra.values = await once('members');
      else {
        const edit = await once(factRequest ? 'edit_fact' : 'edit_dimension');
        if (edit.preview) extra.mask = { applied: q.apply, ...edit.preview };
        if (edit.changed && !preview) {
          await click('apply');
          await wait('closed');
          editor = false;
          if (!factRequest) await wait('verify_dimension');
        }
      }
      if (q.copy_selected) {
        if (!editor) {
          await click('open_filter');
          await wait('editor');
        }
        let copy;
        try { copy = await inspect('copy'); }
        finally { if (!copy?.refusal) changed = true; }
        if (copy?.refusal) throw Error(copy.refusal);
        if (copy?.copied !== true) throw Error(task.uncertain);
        extra.copied = true;
      }
      await cancel();
    }
    if (stepRequest) {
      extra.steps_moved = 0;
      for (let i = 0; i < q.steps; i++) {
        const direction = await once('move_ready');
        if (!direction.canMove) break;
        changed = true;
        await once('move');
        extra.steps_moved++;
      }
    }
    const snapshot = await wait('snapshot', null, state => Boolean(state
      && (!factRequest || factMatches(state, q, task.fact))));
    const success = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, returned_to_scenario: q.return_to_scenario, ...snapshot, ...extra,
    }), output => {
      if (trimValues(output) || trimMatrix(output)) return true;
      if (!output.mask?.checked_items?.length) return false;
      output.mask.checked_items.pop();
      output.mask.checked_items_truncated = true;
      return true;
    }, budget);
    if (q.return_to_scenario) await graph();
    if (!await inspect('remember', { result: success })) throw Error(task.uncertain);
    return success;
  } catch (error) {
    const failed = stage;
    let clean = !opened && !editor;
    try {
      await cancel();
      if (opened) await graph();
      clean = true;
    } catch {}
    stage = failed;
    const code = refusals.includes(error.message) ? error.message : 'VISUALIZER_PREFLIGHT';
    return changed || !clean ? result('AMBIGUOUS', task.uncertain, {}, clean)
      : result('NOT_APPLIED', code);
  }
}

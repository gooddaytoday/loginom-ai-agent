import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_COMMON_REFUSALS, CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt,
  createCubeSurface, openCubeCard, readCubeSummary, selectCubeCard,
} from './visualizer-cube-common.mjs';
import { cubeMeasuresSurface } from './visualizer-cube-measures-browser.mjs';
import {
  applyCubeMeasureTree, changeCubeMeasures, planCubeMeasureConfiguration, readCalculatedFacts, sameCubeMeasures,
} from './visualizer-cube-measures-helpers.mjs';
import { previewWireSize, USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';

const key = 'visualizer.cube_measures';
const uncertain = 'CUBE_RESULT_UNCONFIRMED';
const bool = { type: 'boolean' };
const text = { type: 'string' };
const field = { ...text, minLength: 1 };
const choice = (...values) => ({ enum: values });
const list = (items, options = {}) => ({ type: 'array', items, ...options });
const namedOrder = list(field, { uniqueItems: true });

export const CUBE_AGGREGATIONS = [
  'sum', 'count', 'avg', 'min', 'max', 'stddev', 'sum_sq', 'unique_count', 'null_count', 'first', 'last',
];
export const CUBE_DISPLAYS = ['value', 'pct_row', 'pct_col', 'pct_parent_row', 'pct_parent_col', 'pct_total'];
export const CUBE_CALC_TYPES = ['none', 'boolean', 'datetime', 'float', 'integer', 'string', 'variant'];

const displays = list(choice(...CUBE_DISPLAYS), { uniqueItems: true });
const agg = choice(...CUBE_AGGREGATIONS);
const aggregation = studioObjectSchema({
  agg,
  displays: { ...displays, description: 'Exact enabled displays for this aggregation. Empty hides all its displays.' },
  display_order: { ...displays, description: 'Put these displays first, preserving the relative order of the rest.' },
}, ['agg', 'displays']);
const fact = studioObjectSchema({
  field: { ...field, description: 'Exact input field name or CountCase.' },
  aggregations: {
    ...list(aggregation),
    description: 'Set displays for these aggregations and place them first in the supplied order.',
  },
  check_all: bool,
  uncheck_all: bool,
}, ['field']);
const confirm_dependants = {
  ...bool, default: false,
  description: 'Confirm impact on dependent formulas when adding or renaming a calculated fact, or formulas and filters when deleting a fact.',
};
const calculated = {
  label: text,
  data_type: choice(...CUBE_CALC_TYPES),
  agg_icon: choice(...CUBE_AGGREGATIONS, 'custom_value'),
  expression: { ...field, description: 'Native Studio Cube formula, including fact references, named totals and $Cols references.' },
  displays,
  confirm_dependants,
};
const byAction = {
  read: {},
  configure: {
    facts: list(fact),
    fact_order: { ...namedOrder, description: 'Unambiguous exact fact names. Listed facts go first in this order.' },
    replace: { ...bool, default: false, description: 'Hide unlisted facts by clearing their display checks.' },
    uncheck_all: { ...bool, default: false, description: 'Clear all display checks before applying the supplied facts.' },
  },
  add_calculated: { name: field, ...calculated },
  edit_calculated: { name: field, new_name: field, ...calculated },
  delete_fact: {
    name: field,
    is_custom: { ...bool, description: 'Select the calculated (true) or ordinary (false) fact when names coincide.' },
    confirm_dependants,
  },
};
const required = {
  add_calculated: ['name', 'data_type', 'expression'],
  edit_calculated: ['name'],
  delete_fact: ['name'],
};
const refusals = [
  ...CUBE_COMMON_REFUSALS, 'CUBE_AGGREGATION_UNSUPPORTED', 'CUBE_FORMULA_INVALID',
  'CUBE_CASE_NAME_CONFLICT', 'CUBE_BUILTIN_FACT_PROTECTED', 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED',
].join(', ');

const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...CUBE_IDENTITY_SCHEMA, action: choice(...Object.keys(byAction)),
  view_guid: CUBE_VIEW_GUID_SCHEMA,
  create_if_missing: { ...bool, default: false, description: 'Allow a new Cube for configure or add_calculated.' },
  return_to_scenario: { ...bool, default: true },
  include_matrix: { ...bool, default: false, description: 'Include a bounded summary of the settled Cube matrix.' },
  ...Object.assign({}, ...Object.values(byAction)),
}, ['operation_id', ...Object.keys(CUBE_IDENTITY_SCHEMA), 'action']);
inputSchema.description = 'Action-specific Cube measures settings. Refusals: ' + refusals;

export const CUBE_MEASURES_TOOL = {
  name: 'dock_visualizer_cube_measures',
  description: [
    'Manage Cube facts on a prepared active tabular output in Studio 7.4.2. Select view_guid when multiple cards exist.',
    'read returns the ordered fact tree, formulas, case_filter and hidden_fact_filter. include_matrix adds a matrix summary.',
    'The response budget can shorten the matrix sample and omit disabled items or whole facts, flagged by matrix.rows_truncated and facts_truncated.',
    'configure accepts facts, fact_order, replace and uncheck_all. Use unambiguous names for fact_order. Hiding keeps the fact and its filter.',
    'Per fact, configure accepts check_all or uncheck_all followed by explicit aggregation displays and display_order.',
    'DateTime excludes sum and sum_sq. Boolean and String exclude sum, avg, stddev and sum_sq.',
    'Variant supports only count, unique_count, null_count, first and last.',
    'add_calculated needs name, data_type and expression. Optional label, agg_icon and displays default to the name, custom_value and [value].',
    'Calculated names matching CountCase or an existing fact, ignoring case, return CUBE_CASE_NAME_CONFLICT. An edit excludes the fact being edited.',
    'A calculated fact can take the name of a free source column. If you then add the ordinary fact, formulas distinguish the calculated Name from $Cols.Name.',
    'edit_calculated accepts name and new_name or changes to label, data_type, agg_icon, expression or displays. Omitted values persist.',
    'Renaming a referenced calculated fact or shadowing references to a free source column requires confirm_dependants: true. The receipt warns which calculated facts can become empty.',
    'delete_fact needs name. Supply is_custom for a shared name, and confirm_dependants to authorize changes to dependent formulas or filters. CountCase is protected.',
    'create_if_missing is available for configure and add_calculated. Return to scenario defaults on. No package Save.',
    'Refusals: ' + refusals,
  ].join(' '),
  inputSchema,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
};

export function prepareCubeMeasures(request, context) {
  const { action } = request;
  const options = byAction[action];
  if (!Object.hasOwn(byAction, action)) throw Error('Unknown Cube measures action');
  const optionKeys = Object.values(byAction).flatMap(Object.keys);
  for (const option of optionKeys) {
    if (Object.hasOwn(request, option) && !Object.hasOwn(options, option))
      throw Error(option + ' is unavailable for ' + action);
  }
  for (const option of required[action] ?? []) {
    if (!Object.hasOwn(request, option)) throw Error(action + ' requires ' + option);
  }
  if (request.create_if_missing && action !== 'configure' && action !== 'add_calculated')
    throw Error('create_if_missing is unavailable for ' + action);
  const distinct = (items = [], type) => {
    if (new Set(items).size !== items.length) throw Error('Duplicate ' + type);
  };
  const fields = request.facts ?? [];
  distinct(request.fact_order, 'fact order item');
  distinct(request.displays, 'display');
  distinct(fields.map(({ field }) => field), 'fact field');
  for (const { check_all, uncheck_all, aggregations = [] } of fields) {
    if (check_all && uncheck_all) throw Error('Choose check_all or uncheck_all for each fact');
    distinct(aggregations.map(({ agg }) => agg), 'aggregation');
    for (const { displays, display_order } of aggregations) {
      distinct(displays, 'display');
      distinct(display_order, 'display order item');
    }
  }

  const defaults = {
    configure: { replace: false, uncheck_all: false },
    add_calculated: { label: request.name, agg_icon: 'custom_value', displays: ['value'], confirm_dependants: false },
    edit_calculated: { confirm_dependants: false },
    delete_fact: { confirm_dependants: false },
  };
  return prepareStudioScenario({
    return_to_scenario: true, create_if_missing: false, include_matrix: false, ...defaults[action], ...request,
  }, context, { extraTask: { key, uncertain } });
}

const nullable = schema => ({ oneOf: [schema, { const: null }] });
const calcIcons = choice(...CUBE_AGGREGATIONS, 'custom_value');
const outputFact = studioObjectSchema({
  name: field, source_name: nullable(text), label: text, is_custom: bool, data_type: calculated.data_type,
  agg_icon: nullable(calcIcons), formula: nullable(text),
  aggregations: list(studioObjectSchema({ agg: calcIcons, enabled: bool, displays: list(studioObjectSchema({
    display: choice(...CUBE_DISPLAYS), enabled: bool,
  })) })),
});
const identity = { name: field, source_name: nullable(text), label: text };
const scalar = { oneOf: [text, { type: 'number' }, bool, { const: null }] };
const caseFilter = nullable(studioObjectSchema({
  enabled: bool, dimension: nullable(studioObjectSchema(identity)),
  fact: nullable(studioObjectSchema({ ...identity, custom: bool })),
  cube_function: nullable(studioObjectSchema({
    function_type: { type: 'integer' }, display_function_type: { type: 'integer' },
  })),
  relation: scalar, top_bottom_n: scalar, part_of_total: scalar, value: scalar, min: scalar, max: scalar,
}));
const count = { type: 'integer', minimum: 0 };
const outputRequired = {
  ...CUBE_IDENTITY_SCHEMA, port_guid: CUBE_VIEW_GUID_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA,
  created: bool, returned_to_scenario: bool, package_saved: { const: false },
  facts: list(outputFact), facts_truncated: bool, case_filter: caseFilter, hidden_fact_filter: nullable(bool),
  case_filter_reset: bool, hide_single_fact: bool, auto_calculate: bool, warnings: list(text),
};
const outputSchema = studioObjectSchema({
  ...outputRequired,
  matrix: studioObjectSchema({
    rows_total: count, cols_total: count, rows_truncated: bool,
    sample: list(studioObjectSchema({ row: count, column: count, fact: nullable(text), text }), { maxItems: 40 }),
  }),
}, Object.keys(outputRequired));

const surface = `(rt,state) => (${createCubeSurface})(rt,state,ctx => (${cubeMeasuresSurface})(ctx, {
  summary: ${readCubeSummary}, types: ${JSON.stringify(CUBE_CALC_TYPES)}, displays: ${JSON.stringify(CUBE_DISPLAYS)},
  aggregations: ${JSON.stringify([...CUBE_AGGREGATIONS, 'custom_value'])},
}))`;
const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt,
  USER_PREVIEW_WIRE_BUDGET, changeCubeMeasures, planCubeMeasureConfiguration,
  sameCubeMeasures, applyCubeMeasureTree, readCalculatedFacts];

export const visualizerCubeMeasuresOp = {
  tool: CUBE_MEASURES_TOOL,
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube measures operation and the Cube before repeating a change.',
  prepare: prepareCubeMeasures,
  browserCode: task => makeStudioBrowserCode(runCubeMeasures, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runCubeMeasures, task, ...args),
  validateReceipt({ parameters: q }, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const out = receipt.output;
    if (receipt.phase !== 'verified' || out.package_saved !== false || !receipt.cleanup_complete
      || out.returned_to_scenario !== q.return_to_scenario || Boolean(out.matrix) !== q.include_matrix
      || Object.keys(CUBE_IDENTITY_SCHEMA).some(key => q[key] !== out[key])
      || q.view_guid && (out.view_guid !== q.view_guid || out.created) || out.created && !q.create_if_missing
      || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > USER_PREVIEW_WIRE_BUDGET - 1000)
      throw Error(uncertain);
    // The browser verifies the full native tree before trimming the receipt.
    if (q.action === 'configure' && !out.facts_truncated) {
      const desired = planCubeMeasureConfiguration(out.facts, q);
      if (!desired.facts || !sameCubeMeasures(desired.facts, out.facts)) throw Error(uncertain);
    }
    if (q.action === 'delete_fact' && out.facts.some(fact => fact.name === q.name
      && (q.is_custom === undefined || q.is_custom === fact.is_custom))) throw Error(uncertain);
    if (q.action === 'add_calculated' || q.action === 'edit_calculated') {
      const result = out.facts.find(fact => fact.is_custom && fact.name === (q.new_name ?? q.name));
      if (!result && out.facts_truncated) return;
      const requested = { label: q.label, data_type: q.data_type, agg_icon: q.agg_icon, formula: q.expression };
      if (!result || Object.entries(requested).some(([key, value]) => value !== undefined && result[key] !== value)
        || q.displays && result.aggregations.some(agg => agg.displays.some(d => d.enabled !== q.displays.includes(d.display))))
        throw Error(uncertain);
    }
  },
};

async function runCubeMeasures(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, budget,
  change, plan, same, applyTree, readCalculated) {
  const q = task.parameters;
  let port, view, opened = false, returned = false, changed = false, tuning = false;
  let stage = 'target';
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  const wait = (step, arg, accept = Boolean) => poll(page, task.deadline - 3000, async () => {
    const value = await inspect(step, arg);
    return value && accept(value) ? value : null;
  }, { label: step });
  const mouse = point => page.mouse.click(point.x, point.y, point.clickCount ? { clickCount: point.clickCount } : undefined);
  const click = async (step, arg, mutates = false) => {
    const point = await wait(step, arg);
    changed ||= mutates;
    opened ||= step === 'launch';
    await mouse(point);
  };
  const need = condition => { if (!condition) throw Error(task.uncertain); };
  const write = async (step, arg) => {
    changed = true;
    need(await inspect(step, arg));
  };
  const graph = async () => {
    if (!await inspect('stable_graph')) await click('breadcrumb');
    await wait('stable_graph');
    returned = true;
  };
  const openTune = async () => {
    tuning = true;
    await click('open_tune');
    await wait('tune_ready');
  };
  const closeTune = async step => {
    await click(step, null, step === 'apply');
    await wait('settled');
    tuning = false;
  };
  const refusal = async (code, message = code) => {
    const failed = stage;
    if (tuning && !changed) await closeTune('cancel');
    if (!tuning && opened && !returned && q.return_to_scenario) await graph();
    return receipt(task, {
      status: changed ? 'AMBIGUOUS' : 'NOT_APPLIED', actionKey: task.key,
      code: changed ? task.uncertain : code,
      message: changed ? `${task.uncertain} (stage=${failed})` : message,
      effectPossible: changed, cleanupComplete: !tuning,
    });
  };
  const io = { wait, click, write, inspect, need, mouse, dirty: () => changed, reset: value => { changed = value; } };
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
    if (!target || target.refusal) return await refusal(target?.refusal ?? 'VISUALIZER_SCENARIO_REQUIRED');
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
    if (card.refusal) return await refusal(card.refusal);
    view = card.view;
    const prior = await wait('settled');
    if (q.action.endsWith('_calculated') && !prior.auto_calculate)
      return await refusal('VISUALIZER_PREFLIGHT', 'Enable Cube recalculation before editing a calculated fact.');
    await openTune();
    const before = await wait('inventory_facts');
    let expected = before, calculated = null, deleted = null, rename = null;
    let warnings = [];
    if (q.action !== 'read') {
      const result = await change(q, before, io, plan, same, readCalculated);
      if (result.refusal) return await refusal(result.refusal, result.message);
      expected = result.facts;
      calculated = result.calculated ?? null;
      deleted = result.deleted ?? null;
      rename = result.rename ?? null;
      warnings = result.warnings ?? [];
      await applyTree(expected, await wait('inventory_facts', rename), io);
    }
    need(same(await wait('inventory_facts', rename), expected));
    if (changed) {
      await closeTune('apply');
      await openTune();
    }
    const verified = await readCalculated(await wait('inventory_facts'), io);
    need(same(verified, expected));
    if (calculated) {
      const fact = verified.find(fact => fact.key === calculated.key);
      need(fact?.formula === calculated.formula && fact.agg_icon === calculated.agg_icon);
    }
    await closeTune('cancel');
    const hadFilter = deleted !== null && prior.case_filter?.enabled === true;
    const filteredFact = prior.case_filter?.fact;
    const removesFilteredFact = hadFilter && filteredFact?.name === deleted.name && filteredFact.custom === deleted.is_custom;
    const state = await wait('settled', { facts: verified, calculated }, state => !removesFilteredFact || !state.case_filter?.enabled);
    const case_filter_reset = hadFilter && state.case_filter?.enabled !== true;
    need(state.hide_single_fact === prior.hide_single_fact);
    if (q.action === 'configure') need(JSON.stringify(state.case_filter) === JSON.stringify(prior.case_filter));
    const original = new Map(before.map(fact => [fact.key, fact]));
    const preferred = new Set();
    const facts = verified.map(({ key, tree_key, ...fact }) => {
      const row = {
        ...fact, aggregations: fact.aggregations.map(agg => ({ ...agg, enabled: agg.displays.some(d => d.enabled) })),
      };
      if (key === calculated?.key || q.action === 'configure' && (q.fact_order?.includes(fact.name)
        || JSON.stringify(fact.aggregations) !== JSON.stringify(original.get(key)?.aggregations))) preferred.add(row);
      return row;
    });
    const result = bound(receipt(task, {
      status: 'SUCCEEDED', actionKey: task.key, effectPossible: changed,
      output: {
        document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
        port_guid: port, view_guid: view, created: card.created, returned_to_scenario: q.return_to_scenario,
        facts, facts_truncated: false, case_filter_reset, ...state, warnings: [...state.warnings, ...warnings],
      },
    }), output => {
      if (output.matrix?.sample.pop()) {
        output.matrix.rows_truncated = true;
        return true;
      }
      if (!output.facts_truncated) {
        output.facts_truncated = true;
        for (const fact of output.facts) {
          fact.aggregations = fact.aggregations.filter(agg => agg.enabled);
          for (const agg of fact.aggregations) agg.displays = agg.displays.filter(d => d.enabled);
        }
        return true;
      }
      const index = output.facts.findLastIndex(fact => !preferred.has(fact));
      return output.facts.splice(index, 1).length > 0;
    }, budget);
    if (q.return_to_scenario) await graph();
    need(await inspect('remember', { result }));
    return result;
  } catch {
    const failed = stage;
    try { return await refusal('VISUALIZER_PREFLIGHT', 'Cube measures unavailable at ' + failed); }
    catch {
      return receipt(task, {
        status: 'AMBIGUOUS', actionKey: task.key, code: task.uncertain,
        message: `${task.uncertain} (stage=${failed})`,
        effectPossible: changed, cleanupComplete: false,
      });
    }
  }
}

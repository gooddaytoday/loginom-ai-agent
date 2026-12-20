import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_COMMON_REFUSALS, CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt,
  createCubeSurface, openCubeCard, selectCubeCard,
} from './visualizer-cube-common.mjs';
import { cubeFormatSurface } from './visualizer-cube-format-browser.mjs';
import { USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';

const key = 'visualizer.cube_format';
const uncertain = 'CUBE_RESULT_UNCONFIRMED';
const invalid = 'CUBE_FORMAT_INVALID';
const bool = { type: 'boolean' };
const text = { type: 'string' };
const name = { ...text, minLength: 1 };
const integer = { type: 'integer', minimum: 0 };
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const array = items => ({ type: 'array', items });
const align = { enum: ['left', 'center', 'right'] };
const fields = {
  format_enabled: bool, align, negative_red: bool, decimals: integer, thousands_separator: bool,
  currency: text, exponential: bool, date_format: name, custom_format: nullable(text),
};
const factKey = { fact: name, agg: integer, display: integer };
const settings = { ...fields, reset_custom_format: { ...bool, description: 'Equivalent to custom_format: null.' } };
const targets = { type: 'array', minItems: 1, items: { oneOf: [
  studioObjectSchema({ target_type: { const: 'fact' }, ...factKey, ...settings },
    ['target_type', ...Object.keys(factKey)]),
  studioObjectSchema({ target_type: { const: 'dimension' }, dimension: name, ...settings },
    ['target_type', 'dimension']),
] } };
const identity = { ...CUBE_IDENTITY_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA, operation_id: STUDIO_ID_SCHEMA };
const navigation = { return_to_scenario: { ...bool, default: true } };
const refusals = [
  'CUBE_FORMAT_TARGET_NOT_FOUND', 'CUBE_FORMAT_DIMENSION_UNAVAILABLE', 'CUBE_FORMAT_UNSUPPORTED', invalid,
  ...CUBE_COMMON_REFUSALS,
];

const inputSchema = studioObjectSchema({
  ...identity, ...navigation, action: { enum: ['read', 'configure'] }, targets,
  apply: { ...bool, default: true, description: 'Configure only. False previews the draft and cancels.' },
  sample_value: { oneOf: [name, { type: 'number' }], description: 'Configure only. Studio sample input for each target.' },
}, [...Object.keys(CUBE_IDENTITY_SCHEMA), 'operation_id', 'action']);
inputSchema.description = 'Configure requires targets. Refusals: ' + refusals.join(', ');
const readFields = {
  name, label: text, data_type: integer,
  ...Object.fromEntries(Object.entries(fields).map(([field, schema]) =>
    [field, field === 'custom_format' ? schema : nullable(schema)])),
  use_custom_format: nullable(bool), sample_result: nullable(text),
};
const outputSchema = studioObjectSchema({
  ...CUBE_IDENTITY_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA, port_guid: CUBE_VIEW_GUID_SCHEMA,
  returned_to_scenario: bool, package_saved: { const: false }, applied: bool,
  facts: array(studioObjectSchema({ ...readFields, ...factKey })),
  dimensions: array(studioObjectSchema({ ...readFields, dimension: name })),
  rendered: array(studioObjectSchema({
    target_type: { enum: ['fact', 'dimension'] }, name, text, negative_red: nullable(bool),
    agg: integer, display: integer,
  }, ['target_type', 'name', 'text', 'negative_red'])),
}, ['document_id', 'workflow_id', 'node_id', 'output_port', 'view_guid', 'port_guid',
  'returned_to_scenario', 'package_saved', 'facts', 'dimensions', 'rendered']);
const surface = `(rt,state) => (${createCubeSurface})(rt,state,ctx => (${cubeFormatSurface})(ctx))`;
const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt,
  USER_PREVIEW_WIRE_BUDGET, formatTargetKey, expectedCubeFormat];

function formatTargetKey(target) {
  return JSON.stringify(target.fact === undefined ? [target.dimension] : [target.fact, target.agg, target.display]);
}

function expectedCubeFormat(patch, before) {
  const values = Object.fromEntries(Object.entries(patch).filter(([field]) =>
    !['target_type', 'fact', 'agg', 'display', 'dimension', 'custom_format', 'reset_custom_format'].includes(field)));
  if (patch.custom_format === null || patch.reset_custom_format) values.use_custom_format = false;
  if (typeof patch.custom_format === 'string') Object.assign(values, { custom_format: patch.custom_format, use_custom_format: true });
  const standardFields = ['decimals', 'thousands_separator', 'currency', 'exponential', 'date_format'];
  const activatingStandardFormat = before.use_custom_format === false && before.custom_format === null
    && before.decimals === null && before.date_format === null
    && (values.use_custom_format === false || standardFields.some(field => field in patch));
  const changingMode = values.use_custom_format !== undefined && values.use_custom_format !== before.use_custom_format
    || patch.format_enabled !== undefined && patch.format_enabled !== before.format_enabled
    || activatingStandardFormat;
  if (!changingMode) {
    for (const field of [...standardFields, 'custom_format', 'use_custom_format']) {
      if (!(field in values)) values[field] = before[field];
    }
  }
  for (const field of ['align', 'negative_red', 'format_enabled']) {
    if (!(field in values)) values[field] = before[field];
  }
  return values;
}

export const visualizerCubeFormatOp = {
  tool: {
    name: 'dock_visualizer_cube_format',
    description: [
      'Read Cube fact display and axis header formatting or configure one or more targets in one Apply.',
      'Give document_id, workflow_id, node_id, output_port, operation_id and view_guid if more than one Cube exists.',
      'action=read lists facts (fact, agg, display; use Studio enum IDs from read), axis dimensions, and sample_result.',
      'action=configure takes targets with target_type=fact and fact/agg/display, or target_type=dimension and dimension.',
      'Settings: ' + Object.keys(settings).join(', ') + '. custom_format: null or reset_custom_format: true restores the standard format.',
      'Configure accepts sample_value (nonempty string or number) for each target. apply defaults to true.',
      'With apply=false, facts and dimensions show the draft and sample_result, applied is false, and rendered is empty.',
      'Only numeric and date elements support formatting. Facts alone accept align and negative_red (numeric only).',
      'Studio 7.4.2 reports format_enabled: true for individual numeric and date targets. Requesting false returns CUBE_FORMAT_UNSUPPORTED.',
      'return_to_scenario defaults to true. package_saved is always false.',
      'Refusals: ' + refusals.join(', '),
    ].join(' '),
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube formatting operation before attempting another change.',
  prepare(request, context) {
    if ((request.action === 'configure') !== Boolean(request.targets)) {
      throw Error(invalid + ' (configure requires targets)');
    }
    if (request.action === 'read' && (request.apply !== undefined || request.sample_value !== undefined)) {
      throw Error(invalid + ' (apply and sample_value require configure)');
    }
    return prepareStudioScenario({ return_to_scenario: true, apply: true, ...request },
      context, { extraTask: { key, uncertain, invalid } });
  },
  browserCode: task => makeStudioBrowserCode(runCubeFormat, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runCubeFormat, task, ...args),
  validateReceipt({ parameters: q }, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const out = receipt.output;
    if (receipt.phase !== 'verified' || !receipt.cleanup_complete || out.package_saved !== false
      || Object.keys(CUBE_IDENTITY_SCHEMA).some(key => q[key] !== out[key])
      || q.view_guid && q.view_guid !== out.view_guid || out.returned_to_scenario !== q.return_to_scenario
      || q.targets && typeof out.applied !== 'boolean'
      || q.apply === false && (out.applied || out.rendered.length)
      || q.targets?.some(target => ![...out.facts, ...out.dimensions].some(row =>
        formatTargetKey(row) === formatTargetKey(target) && (q.sample_value === undefined || row.sample_result !== null))
        || q.apply !== false && !out.rendered.some(row => row.target_type === target.target_type && (row.target_type === 'fact'
          ? row.name === target.fact && row.agg === target.agg && row.display === target.display
          : row.name === target.dimension)))) throw Error(uncertain);
  },
};

async function runCubeFormat(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, budget, targetKey, expected) {
  const q = task.parameters;
  let port, view, opened = false, modal = false, changed = false, stage = 'target';
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000),
    () => inspect(step, arg), { label: step });
  const mouse = point => page.mouse.click(point.x, point.y, point.clickCount ? { clickCount: point.clickCount } : undefined);
  const click = async (step, arg) => {
    const point = await wait(step, arg);
    opened ||= step === 'launch';
    modal ||= step === 'format_open';
    changed ||= step === 'format_apply';
    await mouse(point);
  };
  const close = async () => {
    if (!await inspect('format_closed')) await mouse(await wait('format_cancel', null, true));
    await wait('format_closed', null, true);
    modal = false;
  };
  const graph = async () => {
    if (!await inspect('stable_graph')) await mouse(await wait('breadcrumb', null, true));
    await wait('stable_graph', null, true);
    opened = false;
  };
  const result = (status, code, output = {}, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, effectPossible: changed, cleanupComplete,
    output: { ...output, package_saved: false },
    message: code ? code + ' (stage=' + stage + ')' : null,
  });
  const refuse = async code => {
    const failed = stage;
    if (modal) await close();
    if (opened && q.return_to_scenario) await graph();
    stage = failed;
    return result(changed ? 'AMBIGUOUS' : 'NOT_APPLIED', changed ? task.uncertain : code);
  };
  const read = async (patches) => {
    const rows = [];
    for (const target_type of ['fact', 'dimension']) {
      const inventory = await wait('format_list', target_type);
      for (const row of inventory) {
        const sample_value = patches?.has(targetKey(row)) ? q.sample_value : undefined;
        rows.push(await wait('format_row', { ...row, sample_value }));
      }
    }
    return rows;
  };
  const output = (rows, rendered) => {
    const { document_id, workflow_id, node_id, output_port } = q;
    const formats = rows.map(({ index, ...row }) => row);
    return {
      document_id, workflow_id, node_id, output_port, port_guid: port, view_guid: view,
      returned_to_scenario: q.return_to_scenario, rendered,
      ...(q.action === 'configure' ? { applied: changed } : {}),
      facts: formats.filter(row => row.fact !== undefined),
      dimensions: formats.filter(row => row.dimension !== undefined),
    };
  };
  if (task.verifyOnly) return inspect('recover');
  if (q.targets?.some(patch => patch.format_enabled === false)) {
    stage = 'format_stage';
    return result('NOT_APPLIED', 'CUBE_FORMAT_UNSUPPORTED');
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
    if (!target || target.refusal) return await refuse(target?.refusal ?? 'VISUALIZER_SCENARIO_REQUIRED');
    ({ port } = target);
    opened = target.gallery === true;
    if (target.switchView) {
      await graph();
      target.gallery = false;
    }
    const card = await open(target, q, { wait, click, select, selectNode: async () => {
      const { hover, point } = await wait('select_node');
      if (hover) await page.mouse.move(hover.x, hover.y);
      if (point) await mouse(point);
    } });
    if (card.refusal) return await refuse(card.refusal);
    ({ view } = card);
    await click('format_open');
    const before = await read();
    let rows = before, rendered = [];
    if (q.action === 'configure') {
      const patches = new Map();
      for (const patch of q.targets) {
        const id = targetKey(patch);
        const row = before.find(row => targetKey(row) === id);
        if (!row) return await refuse(patch.target_type === 'fact'
          ? 'CUBE_FORMAT_TARGET_NOT_FOUND' : 'CUBE_FORMAT_DIMENSION_UNAVAILABLE');
        if (patches.has(id)) return await refuse(task.invalid);
        patches.set(id, patch);
        const staged = await wait('format_stage', { row, patch });
        if (staged.refusal) return await refuse(staged.refusal);
      }
      const matches = rows => rows.length === before.length && before.every(row => {
        const actual = rows.find(candidate => targetKey(candidate) === targetKey(row));
        if (!actual) return false;
        const patch = patches.get(targetKey(row));
        const values = patch ? expected(patch, row) : Object.fromEntries(
          Object.entries(row).filter(([field]) => field !== 'sample_result' && field !== 'index'));
        return Object.entries(values).every(([field, value]) => actual[field] === value);
      });
      const staged = await read(patches);
      if (staged.some(row => {
        const requested = patches.get(targetKey(row))?.format_enabled;
        return requested !== undefined && requested !== row.format_enabled;
      })) return await refuse('CUBE_FORMAT_UNSUPPORTED');
      if (!matches(staged) || q.sample_value !== undefined && staged.some(row =>
        patches.has(targetKey(row)) && row.sample_result === null)) return await refuse(task.invalid);
      bound(result('SUCCEEDED', null, output(staged, [])), null, budget);
      const unchanged = rows => rows.length === before.length && before.every(previous => {
        const row = rows.find(candidate => targetKey(previous) === targetKey(candidate));
        return row && Object.keys(previous).every(field =>
          field === 'sample_result' || field === 'index' || row[field] === previous[field]);
      });
      if (q.apply === false) {
        await close();
        await click('format_open');
        if (!unchanged(await read())) {
          changed = true;
          return await refuse(task.uncertain);
        }
        rows = staged;
      } else {
        const proof = await wait('format_render_baseline', q.targets);
        if (proof.refusal) return await refuse(proof.refusal);
        const same = unchanged(staged);
        if (same) await close();
        else {
          await click('format_apply', proof.versions);
          await wait('format_closed');
          modal = false;
        }
        rendered = await wait('format_render', { targets: q.targets, before: same ? null : proof, settings: staged });
        await click('format_open');
        rows = await read(patches);
        if (!matches(rows) || q.sample_value !== undefined && rows.some(row =>
          patches.has(targetKey(row)) && row.sample_result === null)) return await refuse(task.uncertain);
      }
    }
    await close();
    const success = bound(result('SUCCEEDED', null, output(rows, rendered)), null, budget);
    if (q.return_to_scenario) await graph();
    if (!await inspect('remember', { result: success })) throw Error(task.uncertain);
    return success;
  } catch {
    const failed = stage;
    if (failed === 'target') return result('NOT_APPLIED', 'VISUALIZER_PREFLIGHT');
    let clean = !modal && (!opened || !q.return_to_scenario);
    try {
      if (modal) await close();
      if (opened && q.return_to_scenario) await graph();
      clean = Boolean(await inspect(q.return_to_scenario || !view ? 'stable_graph' : 'format_closed'));
    } catch {}
    stage = failed;
    return result(changed || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
      changed || !clean ? task.uncertain : 'VISUALIZER_PREFLIGHT', {}, clean);
  }
}

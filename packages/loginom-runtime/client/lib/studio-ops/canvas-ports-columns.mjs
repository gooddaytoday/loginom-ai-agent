import { columnsSurface } from './canvas-ports-columns-browser.mjs';
import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

const actionKey = 'studio.canvas.ports.columns';
const id = STUDIO_ID_SCHEMA;
const identity = { document_id: id, workflow_id: id, node_id: id, port_id: id };
const modeFields = {
  inspect: [],
  check_views: [],
  set_label: ['field', 'label', 'disposition'],
  move_field: ['field', 'direction', 'disposition'],
  set_auto_sync: ['enabled', 'disposition'],
  clear_links: ['expected', 'disposition'],
  auto_link: ['disposition'],
};
const mode = { enum: Object.keys(modeFields) };
const label = { type: 'string', maxLength: 240 };
const name = { ...label, minLength: 1 };
const row = studioObjectSchema({
  name, label,
  field_id: { type: 'integer', minimum: 0 },
  type: { type: 'integer', minimum: 1, maximum: 6 },
  kind: { enum: [0, 1, 2, null] },
  usage: { oneOf: [{ type: 'integer', minimum: 0 }, { const: null }] },
  required: { type: 'boolean' },
  connected_to: { oneOf: [name, { const: null }] },
});
const fields = { type: 'array', maxItems: 200, items: row };
const columns = studioObjectSchema({
  source: fields, target: fields,
  auto_sync: { enum: [true, false, null] },
});

export const canvasPortsColumnsOp = {
  tool: {
    name: 'dock_canvas_ports_columns',
    description: 'Inspect the assignments on a connected table input by node and port ID, compare table and links views, or edit or move one field by its technical name. Set the input autosync flag or auto-link unused matching fields. To clear links supply the observed column snapshot. Choose disposition apply or cancel for edits. Verifies the reopened mapping and returns to the graph. See references/studio/canvas-ports.md.',
    inputSchema: studioObjectSchema({
      operation_id: id, ...identity, mode, field: name, label, direction: { enum: ['up', 'down'] }, expected: columns, enabled: { type: 'boolean' }, disposition: { enum: ['apply', 'cancel'] },
    }, ['operation_id', ...Object.keys(identity), 'mode']),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 35_000,
    output_schema: studioObjectSchema({
      ...identity, mode, columns, package_saved: { const: false },
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const required = Object.hasOwn(modeFields, request.mode) && modeFields[request.mode];
    const fields = Object.keys(request).filter(key => key !== 'operation_id' && key !== 'mode' && !Object.hasOwn(identity, key));
    if (!required || fields.length !== required.length || fields.some(key => !required.includes(key)))
      throw Error('Supply the inputs for the selected column operation');
    if (Object.hasOwn(request, 'label') && /[\x00-\x1f\x7f]/.test(request.label)) throw Error('Use a single-line column label');
    return prepareStudioScenario(request, context);
  },
  validateReceipt: validatePortWizardReceipt,
  browserCode: task => makeStudioBrowserCode(runColumns, task, columnsSurface, makeStudioReceipt, actionKey),
  uncertainCode: 'CANVAS_COLUMNS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id before touching the port again.',
};

const treeKey = 'studio.canvas.ports.tree';
const treeMode = { const: 'inspect_tree' };
const treeRows = {
  type: 'array', maxItems: 200, items: studioObjectSchema({
    name, label,
    parent: { oneOf: [{ type: 'integer', minimum: 0 }, { const: null }] },
    type: { enum: [1, 2, 3, 4, 5, 6, null] },
    array: { type: 'boolean' },
    container: { type: 'boolean' },
  }),
};

export const canvasPortsTreeOp = {
  tool: {
    name: 'dock_canvas_ports_tree',
    description: 'Read the root, loaded schema and autosync flag of a prepared scenario’s tree input. See references/studio/canvas-ports.md.',
    inputSchema: studioObjectSchema({ operation_id: id, ...identity, mode: treeMode }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: treeKey, revision: '1', capability: treeKey, timeout_ms: 20_000,
    output_schema: studioObjectSchema({
      ...identity, mode: treeMode, package_saved: { const: false },
      tree: studioObjectSchema({ source: treeRows, target: treeRows, auto_sync: { enum: [true, false, null] } }),
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare: prepareStudioScenario,
  browserCode: task => makeStudioBrowserCode(runColumns, task, columnsSurface, makeStudioReceipt, treeKey),
  validateReceipt: validatePortWizardReceipt,
  uncertainCode: 'CANVAS_TREE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id before touching the port again.',
};

function validatePortWizardReceipt({ parameters }, outcome) {
  if (outcome.status === 'SUCCEEDED' && [...Object.keys(identity), 'mode'].some(key => outcome.output[key] !== parameters[key]))
    throw Error('The confirmed port wizard has a different target');
}

async function runColumns(page, task, runtime, poll, evaluate, surface, receipt, actionKey) {
  const { parameters } = task;
  const tree = parameters.mode === 'inspect_tree';
  const observe = (step, detail) => evaluate(page, task, runtime, surface,
    { operationId: task.operationId, parameters, step, detail });
  const workDeadline = task.deadline - Math.min(4500, Math.floor((task.deadline - Date.now()) / 4));
  let deadline = workDeadline;
  const wait = (step, detail) => poll(page, Math.min(deadline, Date.now() + 4000),
    () => observe(step, detail), { label: 'owned port wizard' });
  const click = async (step, detail) => {
    const { x, y, clickCount = 1 } = await wait(step, detail);
    await page.mouse.click(x, y, { clickCount });
  };
  let open = false;
  let commitPending = false;
  let effectPossible = false;
  let editPending = false;
  let verified;
  let failure;
  const enter = async step => {
    const point = await wait(step);
    open = true;
    await page.mouse.click(point.x, point.y, { clickCount: 2 });
    return wait('read');
  };
  const leave = async () => {
    await click('close');
    if (await wait('closed') === 'confirm') {
      await click('confirm_close');
      await wait('graph');
    }
    open = false;
  };
  const canonical = value => JSON.stringify(value, (key, entry) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
      : entry);
  const same = (left, right) => canonical(left) === canonical(right);

  try {
    const before = await enter('open');
    verified = before;
    if (parameters.mode === 'check_views') {
      const first = await wait('current_view');
      const other = first === 'table' ? 'links' : 'table';
      await click('switch_view', other);
      await wait('view_is', other);
      if (!same(await wait('read'), before)) throw Error('The alternate view has different assignments');
      await click('switch_view', first);
      await wait('view_is', first);
      if (!same(await wait('read'), before)) throw Error('The original view has different assignments');
    }
    if (parameters.disposition) {
      let draft;
      if (parameters.mode === 'set_label') {
        const field = before.target.find(row => row.name === parameters.field);
        if (!field) throw Error('The technical field name is unavailable');
        draft = { ...before, target: before.target.map(row =>
          row === field ? { ...row, label: parameters.label } : row) };
        if (!same(before, draft)) {
          await click('select', before);
          const point = await wait('edit', before);
          editPending = true;
          await page.mouse.click(point.x, point.y);
          const selector = await wait('editor_input');
          await page.locator(selector).fill(parameters.label, { timeout: Math.max(1, workDeadline - Date.now()) });
          await click('edit_apply');
        }
      } else if (parameters.mode === 'move_field') {
        const index = before.target.findIndex(row => row.name === parameters.field);
        const destination = index + (parameters.direction === 'up' ? -1 : 1);
        if (index < 0 || !before.target[destination]) throw Error('There is no adjacent field in the requested direction');
        const target = before.target.slice();
        [target[index], target[destination]] = [target[destination], target[index]];
        draft = { ...before, target };
        await click('select', before);
        await click('move_field', before);
      } else if (parameters.mode === 'clear_links') {
        if (before.auto_sync !== false || !same(before, parameters.expected))
          throw Error('Clearing requires the current schemas, links and disabled autosync');
        const clear = rows => rows.map(row => ({ ...row, connected_to: null }));
        draft = { ...before, source: clear(before.source), target: clear(before.target) };
        if (!same(before, draft)) await click('clear_links', before);
      } else if (parameters.mode === 'auto_link') {
        const ready = (row, peer) => row.connected_to === null && peer?.connected_to === null && row.type === peer.type;
        const pair = (rows, peers) => {
          const byName = new Map(peers.map(row => [row.name, row]));
          return rows.map(row => ready(row, byName.get(row.name)) ? { ...row, connected_to: row.name } : row);
        };
        draft = { ...before, source: pair(before.source, before.target), target: pair(before.target, before.source) };
        if (!same(before, draft)) await click('auto_link', before);
      } else {
        if (typeof before.auto_sync !== 'boolean') throw Error('Autosync is unavailable on this input');
        draft = { ...before, auto_sync: parameters.enabled };
        if (!same(before, draft)) await click('toggle_sync', before);
      }
      if (!same(before, draft)) {
        await poll(page, Math.min(workDeadline, Date.now() + 4000), async () =>
          same(await observe('read'), draft), { label: 'exact draft column mapping' });
        editPending = false;
        if (parameters.disposition === 'apply') {
          const done = await wait('done', draft);
          effectPossible = true;
          commitPending = true;
          await page.mouse.click(done.x, done.y);
          await wait('graph');
          open = false;
          commitPending = false;
          verified = draft;
        } else {
          await leave();
        }
        const reopened = await enter('reopen');
        if (!same(reopened, verified)) throw Error('The reopened column mapping differs from the expected mapping');
      }
    }
  } catch (error) {
    failure = error;
  }
  deadline = task.deadline;
  if (open && !commitPending) {
    try {
      if (editPending && await observe('editor_cancel')) await click('editor_cancel');
      await leave();
    } catch (error) {
      failure ??= error;
    }
  }
  if (!open) await observe('release').catch(() => undefined);
  if (failure) return receipt(task, {
    actionKey, status: open || effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED', cleanupComplete: !open, effectPossible,
    code: (tree ? 'CANVAS_TREE_' : 'CANVAS_COLUMNS_')
      + (open || effectPossible ? 'UNCONFIRMED' : 'UNAVAILABLE'),
    message: 'Studio did not confirm the requested input wizard operation.',
  });
  const { field, label, direction, enabled, expected, disposition, ...output } = parameters;
  return receipt(task, {
    actionKey, status: 'SUCCEEDED', effectPossible, output: { ...output, [tree ? 'tree' : 'columns']: verified },
  });
}

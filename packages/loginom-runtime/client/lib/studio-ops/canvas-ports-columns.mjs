import { columnsSurface } from './canvas-ports-columns-browser.mjs';
import { runColumns, validatePortWizardReceipt, portWizardIdentity } from './canvas-ports-wizard.mjs';
export { canvasPortsTreeOp } from './canvas-ports-tree.mjs';
import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

const actionKey = 'studio.canvas.ports.columns';
const modeFields = {
  inspect: [],
  check_views: [],
  check_filter_selection: ['range_start', 'range_end', 'toggle_field', 'filter', 'expected_visible'],
  set_label: ['field', 'label', 'disposition'],
  move_field: ['field', 'direction', 'disposition'],
  add_field: ['new_field', 'disposition'],
  clone_field: ['field', 'new_field', 'disposition'],
  delete_field: ['field', 'expected', 'disposition'],
  create_output: ['field', 'disposition'],
  create_all_outputs: ['expected', 'disposition'],
  resort_links: ['disposition'],
  link_fields: ['source_field', 'field', 'disposition'],
  retarget_fields: ['source_field', 'previous_field', 'field', 'disposition'],
  set_auto_sync: ['enabled', 'disposition'],
  clear_links: ['expected', 'disposition'],
  auto_link: ['disposition'],
};
const mode = { enum: Object.keys(modeFields) };
const label = { type: 'string', maxLength: 240 };
const name = { ...label, minLength: 1 };
const names = { type: 'array', maxItems: 200, items: name };
const fieldDefinition = {
  name, label,
  type: { type: 'integer', minimum: 1, maximum: 6 },
  kind: { enum: [0, 1, 2, null] },
  usage: { oneOf: [{ type: 'integer', minimum: 0 }, { const: null }] },
  required: { type: 'boolean' },
};
const row = studioObjectSchema({
  ...fieldDefinition,
  field_id: { type: 'integer', minimum: 0 },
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
    description: 'Inspect the assignments on a connected table input by node and port ID, compare table and links views, or edit, move or delete a target, or create an output from a named source. Set autosync or auto-link unused matching fields. Clear links and deletion require the observed snapshot. Choose disposition apply or cancel for edits. Verifies the reopened mapping and returns to the graph. See references/studio/canvas-ports-actions.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...portWizardIdentity, mode, field: name, source_field: name, previous_field: name, new_field: studioObjectSchema(fieldDefinition), label, direction: { enum: ['up', 'down'] }, expected: columns, enabled: { type: 'boolean' }, disposition: { enum: ['apply', 'cancel'] },
      range_start: name, range_end: name, toggle_field: name, filter: name, expected_visible: names,
    }, ['operation_id', ...Object.keys(portWizardIdentity), 'mode']),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 35_000,
    output_schema: studioObjectSchema({
      ...portWizardIdentity, mode, columns, package_saved: { const: false },
      filtered_selection: studioObjectSchema({ visible: names, selected: names }),
    }, [...Object.keys(portWizardIdentity), 'mode', 'columns', 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const required = Object.hasOwn(modeFields, request.mode) && modeFields[request.mode];
    const fields = Object.keys(request).filter(key => key !== 'operation_id' && key !== 'mode' && !Object.hasOwn(portWizardIdentity, key));
    if (!required || fields.length !== required.length || fields.some(key => !required.includes(key)))
      throw Error('Supply the inputs for the selected column operation');
    if ([request.label, request.new_field?.name, request.new_field?.label]
      .some(value => value && /[\x00-\x1f\x7f]/.test(value))) throw Error('Use single-line column names and labels');
    return prepareStudioScenario(request, context);
  },
  validateReceipt: validatePortWizardReceipt,
  browserCode: task => makeStudioBrowserCode(runColumns, task, columnsSurface, makeStudioReceipt, actionKey, null, checkFilterSelection),
  uncertainCode: 'CANVAS_COLUMNS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id before touching the port again.',
};

async function checkFilterSelection(page, task, before, io) {
  const { range_start, range_end, toggle_field, filter, expected_visible } = task.parameters;
  const full = before.target.map(row => row.name);
  const a = full.indexOf(range_start), b = full.indexOf(range_end);
  if (a < 0 || b < 0 || a === b) throw Error('Two different endpoints of the visible range are required');
  const range = full.slice(Math.min(a, b), Math.max(a, b) + 1);
  if (!range.includes(toggle_field) || expected_visible.some(name => !full.includes(name)))
    throw Error('The toggle and expected filtered fields must be in the requested schema');
  const expectedSelected = range.filter(name => name !== toggle_field);
  if (await io.wait('current_view') !== 'table') {
    await io.click('switch_view', 'table');
    await io.wait('view_is', 'table');
  }
  const stateMatches = (visible, selected) => async () => {
    const state = await io.observe('filter_state');
    return state && io.same(state.visible, visible) && io.same(state.selected, selected) ? state : null;
  };
  const select = name => io.click('range_select', { snapshot: before, name });
  const heldSelect = async (key, name) => {
    try {
      await page.keyboard.down(key);
      await select(name);
    } finally {
      await page.keyboard.up(key);
    }
  };
  await select(range_start);
  await io.until(stateMatches(full, [range_start]));
  await heldSelect('Shift', range_end);
  await io.until(stateMatches(full, range));
  await heldSelect('Control', toggle_field);
  await io.until(stateMatches(full, expectedSelected));
  const selector = await io.wait('filter_input', before);
  try {
    await page.locator(selector).fill(filter, { timeout: Math.max(1, task.deadline - Date.now() - 1500) });
    return await io.until(async () => {
      const state = await stateMatches(expected_visible, expectedSelected)();
      return state?.value === filter ? { visible: state.visible, selected: state.selected } : null;
    });
  } finally {
    if (await io.observe('clear_filter')) await io.click('clear_filter');
    await io.until(stateMatches(full, expectedSelected));
  }
}

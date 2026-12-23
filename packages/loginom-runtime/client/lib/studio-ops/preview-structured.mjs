import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {previewSurface, changePreviewColumns} from './preview-table-browser.mjs';
import {structuredSurface, runPreviewStructured} from './preview-structured-browser.mjs';
import {copyPreviewSelection} from './preview-table-form-browser.mjs';

export const shape = studioObjectSchema;
export const str = {type: 'string'};
export const bool = {type: 'boolean'};
export const count = {type: 'integer', minimum: 0};
export const row = {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER};
export const name = {...str, minLength: 1, maxLength: 256};
export const nullable = schema => ({oneOf: [schema, {const: null}]});
const list = (items, maxItems = 50) => ({type: 'array', items, maxItems});
export const names = {...list(name), minItems: 1, uniqueItems: true};
export const columnChanges = {show_columns: names, hide_columns: names};
export const copyOutput = {display_text: str, copied_text: nullable(str), clipboard_changed: bool, value_truncated: bool};
const kind = {enum: ['variables', 'tree']};
const directions = {enum: ['asc', 'desc', 'clear']};
const address = {path_id: name, index_label: name};
const column = shape({name, label: str, visible: bool, sort: {enum: ['ASC', 'DESC', null]}});

export function previewOperation({type, actions, outputs, headless, handlers, validate}) {
  const ids = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA};
  const action = {enum: Object.keys(actions)};
  const key = 'preview.' + type;
  const budget = USER_PREVIEW_WIRE_BUDGET - 2000;
  const args = [...handlers, makeStudioReceipt, changePreviewColumns, copyPreviewSelection];
  const op = {
    mutates_package: false,
    tool: {
      name: 'dock_preview_' + type,
      description: 'Inspect or configure the active ' + type + ' view in an already open Studio 7.4.2 Quick Preview. '
        + 'See references/studio/preview-views.md. This operation never saves the package.',
      inputSchema: shape({operation_id: STUDIO_ID_SCHEMA, ...ids, action,
        ...Object.assign({}, ...Object.values(actions).map(x => x.properties))},
      ['operation_id', ...Object.keys(ids), 'action']),
      annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
    },
    action: {
      action_key: key, capability: key, revision: '1', timeout_ms: 60_000,
      output_schema: {oneOf: outputs.map(({properties, required}) => shape(
        {...ids, ...properties, package_saved: {const: false}},
        [...Object.keys(ids), ...required, 'package_saved']))},
    },
    enabled: ({userProfile}) => Boolean(userProfile),
    connectionGuard: 'in-receipt',
    uncertainCode: 'PREVIEW_UNCONFIRMED',
    inspectInstruction: 'Inspect the original Quick Preview operation before repeating any view change.',
    prepare(request, context) {
      const expected = actions[request.action];
      if (!expected || expected.required.some(k => request[k] === undefined)
        || Object.keys(request).some(k => !(k in expected.properties) && !(k in ids) && !['action','operation_id'].includes(k)))
        throw Error('PREVIEW_INVALID_ARGUMENTS');
      validate(request);
      return prepareStudioScenario(request, context, {writable: false, headlessOnly: headless(request),
        extraTask: {actionKey: key, budget}});
    },
    browserCode: task => makeStudioBrowserCode(runPreview, task, ...args),
    verifyCode: task => makeStudioVerifyCode(runPreview, task, ...args),
    validateReceipt({parameters: q}, receipt) {
      if (receipt.status !== 'SUCCEEDED') return;
      const r = receipt.output;
      if (receipt.phase !== 'verified' || !receipt.cleanup_complete || r.package_saved !== false
        || r.document_id !== q.document_id || r.workflow_id !== q.workflow_id
        || q.kind && q.kind !== r.kind || q.view_mode && q.view_mode !== r.view_mode
        || q.surface && q.surface !== r.view_mode
        || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > USER_PREVIEW_WIRE_BUDGET)
        throw Error('PREVIEW_UNCONFIRMED');
    },
  };
  return op;
}

async function runPreview(page, task, runtime, poll, evaluate, surface, run, form, receipt, configure, copy) {
  const q = task.parameters;
  let changed = false;
  let menu = false;
  const result = status => receipt(task, {actionKey: task.actionKey, ...status});
  const get = (step, arg) => evaluate(page, task, runtime, surface, {task, step, arg});
  const read = () => get('read');
  const need = (condition, code) => { if (!condition) throw Error(code); };
  const wait = async (step, arg) => {
    let last;
    try {
      return await poll(page, Math.min(task.deadline, Date.now() + 1800), async () => {
        try { return await get(step, arg); }
        catch (error) {
          if (!/PREVIEW_(COLUMN|SEARCH)_UNAVAILABLE/.test(error.message)) throw error;
          last = error;
          return null;
        }
      }, {label: step});
    } catch (error) { throw last ?? error; }
  };
  const confirm = fn => poll(page, Math.min(task.deadline, Date.now() + 3500), async () => {
    try { return await fn(); }
    catch (error) {
      if (!/PREVIEW_(TABLE_REQUIRED|TABLE_NOT_READY|MENU_OPEN|BLOCKED)/.test(error.message)) throw error;
      return false;
    }
  });
  const clickPoint = ({x, y}, options) => page.mouse.click(x, y, options);
  const hover = ({x,y}) => page.mouse.move(x, y);
  const dismiss = async () => {
    if (!menu) return;
    if (await get('menu', {open: true})) await page.keyboard.press('Escape');
    if (await get('menu', {open: true})) await page.keyboard.press('Escape');
    need(!await get('menu', {open: true}), 'PREVIEW_MENU_OPEN');
    menu = false;
  };
  const driver = {get, read, need, wait, confirm, hover, dismiss, page, origin: task.origin,
    async click(point, options) {
      changed = true;
      await clickPoint(point, options);
    },
    async openMenu(point, options) {
      menu = true;
      await clickPoint(point, options);
    },
    async header(name) {
      await hover(await get('header_hover', {name}));
      await driver.openMenu(await wait('header_trigger', {name}));
    },
    async drag({from, to}) {
      changed = true;
      await hover(from);
      await page.mouse.down();
      try { await page.mouse.move(to.x, to.y, {steps: 12}); }
      finally { await page.mouse.up(); }
    },
  };
  try {
    if (task.verifyCleanupOnly) {
      await read();
      return result({status: 'NOT_APPLIED'});
    }
    if (task.verifyOnly) {
      const {completed: recovered, clipboardText} = await get('recover');
      if (recovered.output.clipboard_changed) {
        need(await page.evaluate('navigator.clipboard.readText()') === clipboardText, 'PREVIEW_UNCONFIRMED');
      }
      return recovered;
    }
    const extra = await run(driver, q, form, configure, copy);
    await dismiss();
    const state = await read();
    const {mode_pressed, visible_row_numbers, selected_row_numbers, ...details} = state;
    const output = {document_id: q.document_id, workflow_id: q.workflow_id, ...details, ...extra};
    const success = () => result({status: 'SUCCEEDED', output});
    const bytes = () => {
      const serial = JSON.stringify(success());
      let length = 0;
      for (const char of JSON.stringify({result: serial}) + serial) {
        const code = char.codePointAt(0);
        length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      }
      return length;
    };
    for (const key of ['sample','fields','rows','visible_nodes']) {
      if (!output[key]?.length || bytes() <= task.budget) continue;
      output[key] = [...output[key]];
      output.response_truncated = true;
      while (output[key].length && bytes() > task.budget) output[key].pop();
      if (key === 'fields') output.fields_truncated = true;
    }
    if (typeof extra.display_text === 'string' && bytes() > task.budget) {
      output.response_truncated = output.value_truncated = true;
      const keys = ['display_text', 'copied_text'].filter(key => typeof extra[key] === 'string');
      const limitText = limit => {
        for (const key of keys) {
          output[key] = extra[key].length <= limit ? extra[key]
            : extra[key].slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
        }
      };
      let low = 0;
      let high = Math.max(...keys.map(key => extra[key].length));
      while (low < high) {
        const limit = Math.ceil((low + high) / 2);
        limitText(limit);
        if (bytes() <= task.budget) low = limit;
        else high = limit - 1;
      }
      limitText(low);
    }
    need(bytes() <= task.budget, 'PREVIEW_WIRE_BUDGET');
    const completed = success();
    await get('save', {state, completed, clipboardText: extra.copied_text});
    return completed;
  } catch (error) {
    let cleanupComplete = true;
    try { await dismiss(); } catch { cleanupComplete = false; }
    const raw = String(error.message ?? '');
    const code = raw.match(/\bPREVIEW_[A-Z_]+\b/)?.[0] ?? 'PREVIEW_UNCONFIRMED';
    const boundary = raw.match(/\bPREVIEW_SEARCH_UNAVAILABLE: ([^\r\n]+)/)?.[1];
    const message = code === 'PREVIEW_SEARCH_UNAVAILABLE' && (
      boundary === 'no active match yet; navigate next to activate match 1 before prev'
      || /^already at first match \(1\/\d+\); navigate next to a later match before prev$/.test(boundary)
      || /^already at last match \(\d+\/\d+\)$/.test(boundary)
    ) ? `${code}: ${boundary}` : undefined;
    const status = code === 'PREVIEW_DELETE_REQUIRES_MODAL' ? 'NOT_APPLIED'
      : code === 'PREVIEW_CLIPBOARD_DENIED' && cleanupComplete && changed ? 'FAILED'
      : changed || !cleanupComplete ? 'AMBIGUOUS' : 'NOT_APPLIED';
    const ambiguous = status === 'AMBIGUOUS';
    return result({status, effectPossible: ambiguous, cleanupComplete: !ambiguous, code, message});
  }
}

const surface = `(rt,p) => (${previewSurface})(rt,p,null,${structuredSurface})`;
export const previewStructuredOp = previewOperation({
  type: 'structured',
  actions: {
    read: shape({kind}, []),
    sort: shape({kind, column: name, direction: directions}, ['kind', 'direction']),
    configure_columns: shape({kind, ...columnChanges}, []),
    toggle_tree_node: shape({kind, ...address, expanded: bool}, ['expanded']),
    copy_cell: shape({kind, ...address, row, column: name}, []),
  },
  outputs: [
    shape({kind: {const: 'variables'}, columns: list(column, 32),
      rows: list(shape({index: row, name: str, label: str, data_type: nullable(str),
        display_value: str, description: str, is_null: bool, value_truncated: bool, contains_replacement: bool}), 100),
      row_count: count, total_count: count, ...copyOutput, response_truncated: bool},
    ['kind','columns','rows','row_count','total_count']),
    shape({kind: {const: 'tree'}, columns: list(column, 32),
      visible_nodes: list(shape({path_id: str, index_label: str, label: str, value: str, expanded: bool,
        expandable: bool, depth: count, value_truncated: bool, contains_replacement: bool}), 200), visible_nodes_count: count,
      ...copyOutput, response_truncated: bool}, ['kind','columns','visible_nodes','visible_nodes_count']),
  ],
  headless: q => q.action === 'copy_cell',
  handlers: [surface, runPreviewStructured, null],
  validate(q) {
    const addresses = [q.path_id, q.index_label, q.row].filter(x => x !== undefined).length;
    if ((q.action === 'toggle_tree_node' || q.action === 'copy_cell') && addresses !== 1
      || q.action === 'toggle_tree_node' && q.kind === 'variables'
      || q.kind === 'tree' && q.row !== undefined || q.kind === 'variables' && (q.path_id || q.index_label))
      throw Error('PREVIEW_INVALID_ARGUMENTS');
  },
});

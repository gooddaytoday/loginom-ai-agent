import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {previewSurface} from './preview-table-browser.mjs';

const actionKey = 'preview.form_selection';
const ids = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA};
const name = {type: 'string', minLength: 1, maxLength: 256};
const selectionSchema = studioObjectSchema({
  type: {enum: ['rows', 'cells']},
  rows: {type: 'array', items: name, maxItems: 1},
  cells: {type: 'array', items: studioObjectSchema({key_name: name, column: {const: 'value'}}), maxItems: 1},
});
const output = {...ids, selection: selectionSchema, package_saved: {const: false}};

export const previewFormSelectionOp = {
  mutates_package: false,
  tool: {
    name: 'dock_preview_form_selection',
    description: 'Select one key row or value cell in the open Studio 7.4.2 Quick Preview form by exact technical name, '
      + 'or separately check whether Ctrl+Down changes the key order for that focused selection. '
      + 'See references/studio/preview-form-selection.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...ids,
      action: {enum: ['select', 'probe_ctrl_down']}, key_name: name, target: {enum: ['row', 'cell']},
    }),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: actionKey, capability: actionKey, revision: '1', timeout_ms: 60_000,
    output_schema: {oneOf: [
      studioObjectSchema(output),
      studioObjectSchema({...output, key_order_unchanged: {type: 'boolean'}}),
    ]},
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: 'PREVIEW_FORM_SELECTION_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Quick Preview selection operation before repeating it.',
  prepare(request, context) {
    return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey}});
  },
  browserCode: task => makeStudioBrowserCode(run, task, surface, makeStudioReceipt),
  verifyCode: task => makeStudioVerifyCode(run, task, surface, makeStudioReceipt),
  validateReceipt({parameters: q}, receipt) {
    if (receipt.status !== 'SUCCEEDED') return;
    const r = receipt.output;
    if (receipt.phase !== 'verified' || !receipt.cleanup_complete || r.package_saved !== false
      || r.document_id !== q.document_id || r.workflow_id !== q.workflow_id
      || (typeof r.key_order_unchanged === 'boolean') !== (q.action === 'probe_ctrl_down')
      || (q.target === 'row'
        ? r.selection.type !== 'rows' || r.selection.rows.length !== 1 || r.selection.rows[0] !== q.key_name
          || r.selection.cells.length !== 0
        : r.selection.type !== 'cells' || r.selection.rows.length !== 0 || r.selection.cells.length !== 1
          || r.selection.cells[0].key_name !== q.key_name || r.selection.cells[0].column !== 'value')) {
      throw Error('PREVIEW_FORM_SELECTION_UNCONFIRMED');
    }
  },
};

async function run(page, task, runtime, poll, evaluate, surfaceCode, receipt) {
  const q = task.parameters;
  const get = (step, arg) => evaluate(page, task, runtime, surfaceCode, {task, step, arg});
  const result = details => receipt(task, {actionKey: task.actionKey, ...details});
  let dispatched = false;
  try {
    if (task.verifyCleanupOnly) {
      await get('read');
      return result({status: 'NOT_APPLIED'});
    }
    if (task.verifyOnly) return (await get('recover')).completed;
    await get('read');
    let state;
    if (q.action === 'select') {
      const point = await get('select_point');
      dispatched = true;
      await page.mouse.click(point.x, point.y);
      state = await poll(page, Math.min(task.deadline, Date.now() + 1500), () => get('selected'));
    } else {
      await get('probe_ready');
      dispatched = true;
      await page.keyboard.press('Control+ArrowDown');
      state = await get('probe_result');
    }
    const completed = result({status: 'SUCCEEDED', output: {
      document_id: q.document_id, workflow_id: q.workflow_id, ...state,
    }});
    await get('save', {state, completed});
    return completed;
  } catch (error) {
    const code = String(error.message).match(/\bPREVIEW_[A-Z_]+\b/)?.[0] ?? 'PREVIEW_FORM_SELECTION_UNCONFIRMED';
    const uncertain = dispatched || task.verifyOnly && !task.verifyCleanupOnly;
    return result({status: uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible: uncertain, cleanupComplete: !uncertain, code});
  }
}

function formSelection(rt, ui, {formEl, grid, store, anchor}, {task, step}) {
  const {key_name: key, target, action} = task.parameters;
  const viewEl = ui.local(formEl, 'tbl');
  const view = grid.getView?.();
  rt.need(anchor.tab && anchor.node && anchor.port && ui.onScreen(viewEl)
    && view?.el?.dom === viewEl && view.getStore?.() === store, 'PREVIEW_FORM_REQUIRED');
  if (anchor.selectionView) {
    rt.need(anchor.selectionView === view && anchor.selectionStore === store, 'PREVIEW_TARGET_CHANGED');
  } else {
    anchor.selectionView = view;
    anchor.selectionStore = store;
  }

  const {complete, items} = rt.readCompleteStoreRows(store, {maxItems: Number.MAX_SAFE_INTEGER});
  rt.need(complete, 'PREVIEW_FORM_KEYS_INCOMPLETE');
  const records = items.filter(record => record.data?.Name === key);
  rt.need(records.length === 1, records.length ? 'PREVIEW_FORM_KEY_AMBIGUOUS' : 'PREVIEW_FORM_KEY_UNAVAILABLE');
  const record = records[0];
  if (step === 'read') return true;

  const keyOrder = () => {
    const order = items.map(item => item.data?.Name);
    rt.need(order.every(name => typeof name === 'string' && name.length > 0)
      && new Set(order).size === order.length, 'PREVIEW_FORM_KEY_ORDER_UNAVAILABLE');
    return order;
  };
  const sameOrder = (left, right) => left?.length === right.length && right.every((name, i) => name === left[i]);
  if (step === 'probe_result' || step === 'recover' && action === 'probe_ctrl_down') {
    const order = keyOrder();
    if (step === 'probe_result') anchor.afterOrder = order;
    else rt.need(sameOrder(anchor.afterOrder, order), 'PREVIEW_FORM_SELECTION_UNCONFIRMED');
    return {selection: anchor.probeSelection, key_order_unchanged: sameOrder(anchor.beforeOrder, order)};
  }

  const byNumber = target === 'row';
  const columnId = byNumber ? 'Col0' : 'colFormValue';
  const column = rt.one(ui.resolveColumns(grid, {[columnId]: columnId}).filter(col => col.visible), columnId);
  rt.need(column, 'PREVIEW_FORM_CELL_UNAVAILABLE');
  if (step === 'select_point') {
    const row = ui.rowsFrom(grid, formEl, view).find(row => row.record === record);
    const cells = row?.elements.flatMap(el => rt.all('.x-grid-cell', el)).filter(cell =>
      ui.tid(cell)?.replace(/_\d+$/, '') === columnId
      || column.cmp.id && cell.classList.contains('x-grid-cell-' + column.cmp.id)) ?? [];
    const cell = rt.one(cells.filter(ui.onScreen), columnId + ' cell');
    return ui.point(cell, 'PREVIEW_FORM_CELL_UNAVAILABLE');
  }

  const selected = grid.getSelectionModel?.()?.getSelected?.();
  const type = byNumber ? 'rows' : 'cells';
  let count = 0;
  let matches = false;
  if (selected?.type === 'rows' && byNumber) {
    selected.eachRow?.(row => {
      matches = row === record;
      return ++count < 2;
    });
  } else if (selected?.type === 'cells' && !byNumber) {
    selected.eachCell?.(cell => {
      matches = cell.record === record && cell.column === column.cmp;
      return ++count < 2;
    });
  }
  if (step === 'probe_ready') rt.need(count === 1 && matches, 'PREVIEW_FORM_SELECTION_MISMATCH');
  if (count !== 1 || !matches) return null;
  const name = record.data.Name;
  const selection = {type, rows: byNumber ? [name] : [], cells: byNumber ? [] : [{key_name: name, column: 'value'}]};
  if (step === 'probe_ready') {
    const active = document.activeElement;
    rt.need(active && viewEl.contains(active) && ui.onScreen(active)
      && !active.isContentEditable && !active.closest('input,textarea,select'), 'PREVIEW_FORM_FOCUS_UNAVAILABLE');
    anchor.beforeOrder = keyOrder();
    anchor.probeSelection = selection;
  }
  return {selection};
}

const surface = `(rt,payload) => {
  const result = (${previewSurface})(rt,payload,${formSelection},null);
  rt.need(result?.view_mode !== 'grid', 'PREVIEW_FORM_REQUIRED');
  return result;
}`;

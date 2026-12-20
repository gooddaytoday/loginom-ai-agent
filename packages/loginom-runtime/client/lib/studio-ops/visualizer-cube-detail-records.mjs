import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, CUBE_COMMON_REFUSALS,
  boundCubeReceipt, createCubeSurface, openCubeCard, selectCubeCard,
} from './visualizer-cube-common.mjs';
import {
  beforeCubeExport, cleanupCubeExport, cubeExportFilePattern, cubeExportFormats, cubeExportMaxSize,
  downloadCubeExport, finalizeCubeExport, prepareCubeExport, validateCubeExport,
} from './visualizer-cube-export.mjs';
import { normalizeCubeHeaderId, revealCubeCell } from './visualizer-cube-layout-helpers.mjs';
import { tableFilter } from './visualizer-table-helpers.mjs';
import { editFormat, formatKeys } from './visualizer-table-layout-helpers.mjs';
import { detailRecordsSurface } from './visualizer-cube-detail-records-browser.mjs';
import { downloadDetailRecords } from './visualizer-cube-detail-records-export.mjs';
import { cubeSelectionAddress, resolveDetailCell, readDetailPage, editDetailSort, editDetailFormat } from './visualizer-cube-detail-records-helpers.mjs';
import { USER_PREVIEW_WIRE_BUDGET } from '../user-preview-budget.mjs';
const key = 'visualizer.cube.detail_records';
const uncertain = 'CUBE_DETAIL_RECORDS_UNCONFIRMED';
const actions = ['read', 'configure', 'sort', 'search', 'navigate', 'format', 'export'];
const refusals = [...CUBE_COMMON_REFUSALS, 'CUBE_CELL_NOT_FOUND', 'CUBE_CELL_AMBIGUOUS',
  'CUBE_DETAIL_DISABLED', 'CUBE_DETAIL_MODE_REQUIRED', 'CUBE_DETAIL_CELL_REQUIRED',
  'CUBE_DETAIL_CONTROL_UNAVAILABLE', 'CUBE_DETAIL_NUMBERING_REQUIRED', 'CUBE_DETAIL_RANGE',
  'CUBE_DETAIL_INVALID', 'CUBE_DETAIL_FORMAT_INVALID', 'VISUALIZER_FIELD_UNAVAILABLE',
  'CUBE_EXPORT_UNAVAILABLE', 'CUBE_EXPORT_FAILED', 'CUBE_EXPORT_INTERRUPTED',
  'CUBE_EXPORT_INVALID_SIGNATURE', 'CUBE_EXPORT_FILE_NAME_INVALID', 'CUBE_EXPORT_FORMAT_INVALID',
  'CUBE_EXPORT_DIRECTORY_INVALID', uncertain];
const choice = (...values) => ({ enum: values });
const bool = { type: 'boolean' };
const text = { type: 'string' };
const name = { ...text, minLength: 1, maxLength: 200 };
const count = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const positive = { ...count, minimum: 1 };
const list = (items, maxItems) => ({ type: 'array', items, maxItems, uniqueItems: true });
const sequence = items => ({ type: 'array', items });
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const mode = choice('table', 'form');
const displayMode = choice('label', 'name', 'both');
const identity = { ...CUBE_IDENTITY_SCHEMA, view_guid: CUBE_VIEW_GUID_SCHEMA };
const cell = studioObjectSchema({ row_index: count, col_index: count });
const flags = { show_row_number: bool, show_record_number: bool, show_type_icons: bool, show_nulls: bool, wrap_headers: bool };
const sortKey = studioObjectSchema({ column: name, direction: choice('asc', 'desc'), case_sensitive: bool }, ['column', 'direction']);
const searchOptions = {
  query: { ...name, maxLength: 500 }, match: choice('substring', 'starts_with', 'whole'),
  scope: choice('by_rows', 'by_columns', 'in_column'), column: name, case_sensitive: bool,
  from_start: bool, step: choice('first', 'next'),
};
const resets = { restore_order: bool, reset_all_widths: bool, reset_all_formats: bool };
const patch = studioObjectSchema({ column: name, visible: bool, width: { ...count, maximum: 1000 },
  reset_width: bool, custom_mask: { ...name, maxLength: 128 }, reset_format: bool }, ['column']);
const byAction = {
  read: { page: positive, row_offset: { ...count, maximum: 49_999 } },
  configure: { ...flags, display_mode: displayMode },
  sort: { keys: list(sortKey, 9), locale_aware: bool, clear: bool },
  search: searchOptions,
  navigate: { step: choice('first', 'prev', 'next', 'last', 'goto'), record_index: positive },
  format: { columns: list(patch, 100), order: list(name, 10000), ...resets },
  export: { format: choice(...cubeExportFormats), file_name: { ...text, pattern: cubeExportFilePattern } },
};
const common = {
  operation_id: STUDIO_ID_SCHEMA, ...identity, enabled: bool, mode, cell,
  cell_path: studioObjectSchema({ row_path: { ...list(name, 32), uniqueItems: false }, col_path: { ...list(name, 32), uniqueItems: false }, fact: name, agg: count, display: count },
    ['row_path', 'col_path']),
  max_rows: { ...positive, maximum: 200, default: 20 },
  max_cols: { ...positive, maximum: 100, default: 20 },
  return_to_scenario: { ...bool, default: true },
};
const description = [
  'Studio 7.4.2 embedded Cube detail records on a writable prepared output. Supply operation_id, document_id, workflow_id, node_id, output_port and view_guid if multiple Cubes.',
  'Use enabled and mode (table/form), and either zero-based cell indices or exact cell_path (caption/header ID paths, optional fact/agg/display) for a rendered cell, subtotal or total.',
  'read: table page (1-based, native 50k rows), row_offset within page (0-based), max_rows 1–200 and max_cols 1–100 (both default 20).',
  'configure: show_row_number/show_record_number (at least one), show_type_icons, show_nulls, wrap_headers (table), display_mode label/name/both (form).',
  'sort (table): keys [{column,direction asc/desc,case_sensitive}], up to 9, locale_aware, clear.',
  'search (table): query, match substring|starts_with|whole, scope by_rows|by_columns|in_column, column only for in_column, case_sensitive. step defaults to first. from_start true/false selects first/next. Both must agree.',
  'navigate (form): step first/prev/next/last/goto, 1-based record_index for goto.',
  'format: columns [{column,visible,width,reset_width,custom_mask,reset_format}], full order, restore_order, reset_all_widths, reset_all_formats. Width 0 restores auto.',
  'export: format xlsx/html, safe file_name, max 25 MiB, artifacts/cube-exports. No Save. return_to_scenario defaults to true.',
  'Refusals: ' + refusals.join(', ') + '.',
].join(' ');
const input = studioObjectSchema({ ...common, ...Object.assign({}, ...Object.values(byAction)),
  action: choice(...actions), step: choice('first', 'prev', 'next', 'last', 'goto') },
['operation_id', ...Object.keys(CUBE_IDENTITY_SCHEMA), 'action']);
const value = nullable(text);
const field = studioObjectSchema({ name, label: text, visible: bool, width: nullable(count), display_format: value, value },
  ['name', 'label', 'visible', 'width', 'display_format']);
const downloaded = { format: choice(...cubeExportFormats), file_name: text, repeat_headers: bool };
const output = studioObjectSchema({
  ...identity, action: choice(...actions), port_guid: CUBE_VIEW_GUID_SCHEMA, cell: nullable(cell), enabled: bool,
  mode: nullable(mode), returned_to_scenario: bool, package_saved: { const: false },
  flags: studioObjectSchema(flags, []), display_mode: displayMode, rows_total: count, rows_truncated: bool,
  page: positive, page_count: positive, page_size: positive, row_offset: count,
  columns: sequence(field), cols_total: count, cols_truncated: bool, rows: sequence(sequence(value)),
  record_index: nullable(positive), record_count: count, fields: sequence(field),
  sorting: studioObjectSchema({ keys: list(sortKey, 9), locale_aware: bool }),
  search: studioObjectSchema({ matched: bool, visible_match_count: count, row_index: nullable(count), column: value }),
  export: { oneOf: [studioObjectSchema(downloaded), studioObjectSchema({ ...downloaded, relative_path: text,
    size_bytes: { ...positive, maximum: cubeExportMaxSize },
    sha256: { ...text, pattern: '^[0-9a-f]{64}$' }, signature_verified: { const: true }, temp_cleaned: { const: true } })] },
}, [...Object.keys(identity), 'action', 'port_guid', 'cell', 'enabled', 'mode', 'returned_to_scenario', 'package_saved']);
const surface = `(rt,state) => (${createCubeSurface})(rt,state,ctx =>
  (${detailRecordsSurface})(ctx,${resolveDetailCell},${normalizeCubeHeaderId},${readDetailPage},
    ${editDetailSort},${editDetailFormat},(${tableFilter})().search,${editFormat},${JSON.stringify(formatKeys)},${revealCubeCell},${cubeSelectionAddress}))`;
const extras = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt, trimReceipt,
  downloadDetailRecords, downloadCubeExport, cubeExportMaxSize, USER_PREVIEW_WIRE_BUDGET, refusals];
function normalize(request) {
  const { action, cell, cell_path, mode, enabled, show_row_number, show_record_number, wrap_headers } = request;
  if (!byAction[action] || Object.keys(request).some(k => !(Object.hasOwn(common, k) || k === 'action' || Object.hasOwn(byAction[action], k)))
    || cell && cell_path || enabled === false && (cell || cell_path || mode || !['read', 'configure'].includes(action)
      || Object.keys(flags).some(name => name in request) || request.display_mode)
    || request.columns?.some(p => p.width > 0 && p.reset_width || p.custom_mask && p.reset_format)
    || request.order && request.restore_order
    || [request.columns, request.keys].some(items => items && new Set(items.map(item => item.column)).size !== items.length))
    throw Error('CUBE_DETAIL_INVALID');
  if (show_row_number === false && show_record_number === false) throw Error('CUBE_DETAIL_NUMBERING_REQUIRED');
  if (mode === 'form' && (['search', 'sort'].includes(action) || wrap_headers !== undefined || request.page || request.row_offset !== undefined)
    || mode === 'table' && action === 'navigate') throw Error('CUBE_DETAIL_MODE_REQUIRED');
  const q = { return_to_scenario: true, max_rows: 20, max_cols: 20, ...request };
  if (action === 'search') {
    const { query, match = 'substring', scope = 'by_rows', column, case_sensitive = false,
      step = q.from_start === false ? 'next' : 'first', from_start = step === 'first' } = q;
    if (!query || !['first', 'next'].includes(step) || from_start !== (step === 'first') || (scope === 'in_column') !== Boolean(column))
      throw Error('CUBE_DETAIL_INVALID');
    q.search = { query, match, scope, column, case_sensitive, step };
  }
  if (action === 'navigate' && (!q.step || (q.step === 'goto') !== (q.record_index !== undefined))
    || action === 'sort' && (q.clear && q.keys?.length || !q.clear && !q.keys && q.locale_aware === undefined))
    throw Error('CUBE_DETAIL_INVALID');
  return q;
}
function checkBinding({ parameters: q }, outcome) {
  const r = outcome.output;
  if (Object.keys(CUBE_IDENTITY_SCHEMA).some(key => r[key] !== q[key]) || q.view_guid && r.view_guid !== q.view_guid
    || r.action !== q.action || r.package_saved !== false || r.returned_to_scenario !== q.return_to_scenario
    || q.mode && r.mode !== q.mode || q.enabled !== undefined && r.enabled !== q.enabled
    || q.cell && (q.cell.row_index !== r.cell?.row_index || q.cell.col_index !== r.cell?.col_index)
    || !outcome.cleanup_complete) throw Error(uncertain);
}
export const visualizerCubeDetailRecordsOp = {
  tool: {
    name: 'dock_visualizer_cube_detail_records', description, inputSchema: { ...input, description },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 75_000, output_schema: output },
  enabled: ({ userProfile }) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Cube detail records operation before repeating any change.',
  prepare(request, context) {
    const q = normalize(request);
    let operation;
    try {
      operation = prepareStudioScenario(q, context, { extraTask: { key, uncertain } });
    } catch {
      throw Error('VISUALIZER_PREFLIGHT');
    }
    if (q.action === 'export') {
      operation.exportPaths = prepareCubeExport(q, context.studioWorkspace.metadata);
      const { tempDownloadPath, fileName } = operation.exportPaths;
      Object.assign(operation.browserTask, { tempDownloadPath, fileName });
    }
    return operation;
  },
  browserCode: task => makeStudioBrowserCode(runDetailRecords, task, ...extras),
  verifyCode: task => makeStudioVerifyCode(runDetailRecords, task, ...extras),
  beforeExecute: beforeCubeExport,
  async finalize(operation, outcome) {
    const { panelMutated, ...receipt } = outcome;
    const finalized = await finalizeCubeExport(operation, receipt);
    if (panelMutated === true && finalized.status === 'NOT_APPLIED') {
      return { ...finalized, status: 'AMBIGUOUS', effect_possible: true };
    }
    return finalized;
  },
  cleanup(operation) {
    // Keep the staged download until inspect can confirm the original browser receipt.
    if (!operation.transportUncertain) return cleanupCubeExport(operation);
  },
  validateDownload(operation, outcome) {
    checkBinding(operation, outcome);
    const file = outcome.output.export;
    if (outcome.phase !== 'downloaded' || outcome.operation_id !== operation.id || outcome.action_key !== key
      || outcome.action_revision !== '1' || !outcome.effect_possible || file?.format !== operation.parameters.format
      || file?.file_name !== operation.exportPaths.fileName || typeof file?.repeat_headers !== 'boolean'
      || Object.keys(file).length !== 3) throw Error(uncertain);
  },
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    if (outcome.phase === 'downloaded' && operation.exportPaths && operation.transportUncertain) {
      this.validateDownload(operation, outcome);
      return;
    }
    checkBinding(operation, outcome);
    if (outcome.phase !== 'verified') throw Error(uncertain);
    if (operation.exportPaths) validateCubeExport(operation, outcome.output.export);
  },
};
function trimReceipt(output) {
  if (output.rows?.length) {
    output.rows.pop();
    output.rows_truncated = true;
    return true;
  }
  const fields = output.columns ?? output.fields;
  if (!fields?.length) return false;
  fields.pop();
  output.cols_truncated = true;
  return true;
}
async function runDetailRecords(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trim,
  download, downloadCube, maxSize, budget, codes) {
  const q = task.parameters;
  let port, view, opened = false, alreadyOpen = false, returned = false, stage, editor, originalPanel;
  let originalSelection;
  let panelChanged = false, selectionChanged = false, actionChanged = false;
  const inspect = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, { task, step, arg, port, view });
  };
  const wait = async (step, arg, cleanup = false) => {
    const result = await poll(page, task.deadline - (cleanup ? 0 : 5000), () => inspect(step, arg), { label: step });
    if (result.refusal) throw Error(result.refusal);
    return result;
  };
  const mouse = ({ x, y, button, clickCount }) => page.mouse.click(x, y, { button, clickCount });
  const markEffect = () => { actionChanged = true; };
  const click = async (step, arg, effect = false, cleanup = false) => {
    const point = await wait(step, arg, cleanup);
    opened ||= step === 'launch';
    if (point === true) return;
    if (effect === 'panel') panelChanged = true;
    else if (effect === 'selection') selectionChanged = true;
    else if (effect) markEffect();
    await mouse(point);
    return point;
  };
  const setEnabled = async (enabled, cleanup = false) => {
    await click('enable', enabled, 'panel', cleanup);
    await wait('enabled', enabled, cleanup);
  };
  const setMode = async (wanted, cleanup = false) => {
    const mode = await wait('mode', wanted, cleanup);
    if (!mode.point) return;
    editor = 'mode';
    await mouse(mode.point);
    await click('mode_item', mode.want, 'panel', cleanup);
    await wait('mode_ready', mode.want, cleanup);
    editor = null;
  };
  const back = async () => {
    if (!await inspect('stable_graph')) await mouse(await wait('breadcrumb', null, true));
    await wait('stable_graph', null, true);
    returned = true;
  };
  const answer = (status, output = {}, code = null, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, output, effectPossible: panelChanged || selectionChanged || actionChanged, cleanupComplete, code,
    phase: status === 'SUCCEEDED' && q.action === 'export' ? 'downloaded' : null,
    message: code && code + ' (stage=' + stage + ')',
  });
  if (task.verifyOnly) return inspect('recover');
  try {
    let target = await inspect('target');
    if (target?.busy) ({ target } = await poll(page, Math.min(task.deadline - 5000, Date.now() + 2000),
      async () => { const next = await inspect('target'); return next?.busy ? null : { target: next }; }, { label: 'target' }));
    if (!target || target.refusal) throw Error(target?.refusal ?? 'VISUALIZER_SCENARIO_REQUIRED');
    ({ port } = target);
    alreadyOpen = Boolean(target.view);
    opened = target.gallery === true;
    if (target.switchView) {
      await back();
      opened = returned = target.gallery = false;
    }
    const card = await open(target, q, { wait, click, select, selectNode: async () => {
      const selection = await wait('select_node');
      if (selection.hover) await page.mouse.move(selection.hover.x, selection.hover.y);
      if (selection.point) await mouse(selection.point);
    } });
    if (card.refusal) throw Error(card.refusal);
    view = card.view;
    opened = true;
    let renderBy;
    const targetCell = await poll(page, task.deadline - 5000, async () => {
      const target = await inspect('resolve_cell');
      if (!target?.rendering) return target;
      renderBy ??= Date.now() + 800;
      return Date.now() >= renderBy ? { refusal: 'CUBE_CELL_NOT_FOUND' } : null;
    }, { label: 'resolve_cell' });
    if (targetCell.refusal) throw Error(targetCell.refusal);
    originalPanel = await wait('panel_state');
    if (!originalPanel.enabled && q.enabled !== true && !targetCell.cell
      && ['sort', 'format', 'search', 'navigate', 'export'].includes(q.action)) {
      throw Error('CUBE_DETAIL_DISABLED');
    }
    if (alreadyOpen) originalSelection = await wait('selection_state');
    await setEnabled(q.enabled !== false);
    if (q.enabled !== false) {
      await setMode(q.mode ?? (q.action === 'navigate' ? 'form' : ['sort', 'search'].includes(q.action) ? 'table' : null));
      if (targetCell.cell) await click('select_cell', targetCell.cell, alreadyOpen && 'selection');
    }
    const context = await wait('detail_ready', targetCell.cell);
    const payload = {};
    if (context.enabled && q.action === 'configure') {
      for (const value of [true, false]) {
        for (const flag of Object.keys(context.flags).filter(name => q[name] === value && context.flags[name] !== value)) {
          await click('flag', { flag, value }, true);
          await wait('flag_ready', { flag, value });
        }
      }
      if (q.display_mode) {
        markEffect();
        await wait('display_mode', q.display_mode);
        await wait('display_ready', q.display_mode);
      }
    }
    if (context.enabled && q.page && q.page !== context.page) {
      markEffect();
      await wait('change_page', q.page);
      await wait('page_ready', q.page);
    }
    if (q.action === 'sort' || q.action === 'format') {
      editor = q.action;
      const control = await click('open_editor', editor);
      if (control?.button === 'right') await click('format_menu_item');
      const draft = await wait('edit_' + editor);
      await click(draft.unchanged ? 'cancel_editor' : 'apply_editor', editor, !draft.unchanged);
      await wait('editor_closed', editor);
      editor = null;
      if (!draft.unchanged) await wait('verify_' + q.action, draft.expected);
    }
    if (q.action === 'search') {
      editor = 'search';
      await wait('search_open');
      let before, found;
      for (let attempt = 0; !found; attempt++) {
        const settings = await wait('search_settings', attempt > 0);
        const point = settings.started ? settings : await wait('search_submit', attempt > 0);
        if (!point.started) {
          before = settings;
          markEffect();
          await mouse(point);
        }
        let canRetry = attempt < 2 && !point.started;
        const retryAt = Date.now() + 3500;
        const result = await poll(page, task.deadline - 5000, async () => {
          const progress = await inspect('search_result', before);
          if (!progress?.idle) {
            canRetry = false;
            return progress;
          }
          return canRetry && Date.now() >= retryAt ? { retry: true } : null;
        }, { label: 'search_result' });
        if (result.refusal) throw Error(result.refusal);
        if (!result.retry) found = result;
      }
      if (found.dismiss) await mouse(found.dismiss);
      const selection = await wait('search_selection', found.matched === true);
      payload.search = { matched: found.matched === true, visible_match_count: found.visible_match_count, ...selection };
      const close = await wait('search_close');
      if (close.point) await mouse(close.point);
      await wait('search_closed');
      editor = null;
    }
    if (q.action === 'navigate') {
      const goal = await wait('navigation_goal');
      if (goal.move) {
        if (q.step === 'goto') {
          markEffect();
          await wait('goto_record', goal.index);
        } else {
          await click('navigate', q.step, true);
        }
        await wait('record_ready', goal.index);
      }
    }
    if (q.action === 'export') {
      editor = 'export';
      const result = await download(page, task, { click, wait, mouse, markEffect }, view, downloadCube, maxSize);
      if (result.oversized) actionChanged = false;
      if (result.refusal) throw Error(result.refusal);
      Object.assign(payload, result);
      await wait('editor_closed', editor);
      editor = null;
    }
    const snapshot = await wait(q.action === 'export' ? 'export_state' : 'snapshot', targetCell.cell);
    if (q.return_to_scenario) await back();
    const result = answer('SUCCEEDED', { ...snapshot, ...payload, action: q.action, port_guid: port, view_guid: view,
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      returned_to_scenario: returned });
    if (q.action === 'export') result.panelMutated = panelChanged || selectionChanged;
    bound(result, trim, budget);
    await inspect('remember', { result });
    return result;
  } catch (error) {
    const failedStage = stage;
    let clean = true;
    try {
      if (editor) {
        const close = await wait('cleanup_editor', editor, true);
        if (close.point) await mouse(close.point);
        await wait('editor_closed', editor, true);
      }
      if (!actionChanged && (panelChanged || selectionChanged)) {
        if (panelChanged) {
          const current = await wait('panel_state', null, true);
          if (current.mode !== originalPanel.mode) {
            if (!current.enabled) await setEnabled(true, true);
            await setMode(originalPanel.mode, true);
          }
          await setEnabled(originalPanel.enabled, true);
          await wait('panel_state', originalPanel, true);
        }
        if (originalSelection) {
          const { cell, record_index, page: originalPage } = originalSelection;
          if (cell) await click('restore_cell', cell, false, true);
          if (cell && originalPanel.enabled && originalPanel.mode !== 'statistics') {
            await wait('detail_ready', { ...cell, restoring: true }, true);
          }
          const restored = await wait('selection_state', { cell }, true);
          if (originalPage !== null && originalPage !== restored.page) {
            await wait('change_page', originalPage, true);
            await wait('page_ready', originalPage, true);
            const settled = await wait('selection_state', { cell }, true);
            if (settled.page !== originalPage) throw Error(task.uncertain);
          }
          if (record_index !== restored.record_index) {
            if (record_index === null) throw Error(task.uncertain);
            await wait('goto_record', record_index, true);
            await wait('record_ready', record_index, true);
          }
        }
        selectionChanged = panelChanged = false;
      }
      if (opened && !alreadyOpen && !returned) await back();
    } catch {
      clean = false;
    }
    stage = failedStage;
    return answer(panelChanged || selectionChanged || actionChanged || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
      {}, codes.includes(error.message) ? error.message : task.uncertain, clean);
  }
}

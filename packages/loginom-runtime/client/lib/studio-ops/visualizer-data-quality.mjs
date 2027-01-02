import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {
  CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt, openCubeCard, selectCubeCard,
} from './visualizer-cube-common.mjs';
import {qualityViewSurface} from './visualizer-data-quality-browser.mjs';
import {
  QUALITY, drawQualitySnapshot, planQualitySelection, projectQualityData, qualityCardSurface, trimQualityReceipt,
} from './visualizer-data-quality-helpers.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const key = 'visualizer.data_quality';
const uncertain = 'DQ_RESULT_UNCONFIRMED';
const identity = CUBE_IDENTITY_SCHEMA;
const guid = CUBE_VIEW_GUID_SCHEMA;
const bool = {type: 'boolean'};
const text = {type: 'string'};
const name = {...text, minLength: 1};
const number = {type: 'number'};
const integer = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER};
const pageNumber = {...integer, minimum: 1};
const list = items => ({type: 'array', items});
const choice = (...values) => ({enum: values});
const viewTab = choice(...Object.keys(QUALITY.tabs));
const units = choice('percent', 'absolute');
const names = list(name);
const cap = maximum => ({...integer, maximum});
const shape = studioObjectSchema;
const thresholds = Object.fromEntries(Object.keys(QUALITY.thresholds).map(key => [key, number]));
const settings = {
  indicators: {type: 'object', additionalProperties: true},
  outlier_method: choice('std', 'iqr'),
  ...thresholds,
};
const selection = {
  selected_fields: names, select_fields: names, deselect_fields: names, select_all: bool, deselect_all: bool,
};
const detailMode = choice(...Object.keys(QUALITY.detailModes));
const histogramMode = choice(...Object.keys(QUALITY.histogramModes));
const sort = {oneOf: [
  shape({clear: {const: true}}),
  shape({column: name, direction: choice('asc', 'desc')}),
]};
const byAction = {
  read: {tab: viewTab, include_settings: bool},
  configure: {...selection, ...settings, calculate: bool, discard_dialog: bool},
  calculate: {recalculate: bool},
  view: {tab: viewTab, units, dataset_panel_collapsed: bool, sort, columns: shape({show: names, hide: names}, [])},
  inspect: {
    tab: viewTab, field: name, metric: name, detail_open: bool, histogram_open: bool,
    detail_mode: detailMode, histogram_mode: histogramMode, show_row_number: bool, show_record_number: bool,
    detail_search: name, detail_page: pageNumber, detail_max_rows: cap(50), detail_max_columns: cap(30),
    histogram_max_rows: cap(100), histogram_offset: integer,
  },
};
const refuseCodes = [
  'VISUALIZER_SCENARIO_REQUIRED', 'VISUALIZER_VARIABLE_PORT', 'VISUALIZER_TREE_PORT', 'VISUALIZER_INACTIVE',
  'VISUALIZER_CARD_NOT_FOUND', 'VISUALIZER_CARD_REQUIRED', 'VISUALIZER_PREFLIGHT', 'DQ_FIELD_UNAVAILABLE',
  'DQ_INDICATOR_INVALID', 'DQ_SETTING_INVALID', 'DQ_NOT_CALCULATED', 'DQ_TAB_UNAVAILABLE',
  'VISUALIZER_PAGE_OUT_OF_RANGE', uncertain,
];
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity,
  action: choice(...Object.keys(byAction)), view_guid: guid, create_if_missing: bool, return_to_scenario: bool,
  row_offset: integer, max_rows: cap(50),
  ...Object.assign({}, ...Object.values(byAction)),
}, ['operation_id', ...Object.keys(identity), 'action']);

function prepare(request, context) {
  const keys = new Set(Object.values(byAction).flatMap(Object.keys));
  const q = {return_to_scenario: true, row_offset: 0, max_rows: 20, ...request};
  q.create_if_missing ??= ['configure', 'calculate'].includes(q.action);
  if (q.action === 'inspect') {
    if (q.detail_page !== undefined) q.detail_mode ??= 'table';
    q.detail_max_rows ??= 10;
    q.detail_max_columns ??= 10;
    q.histogram_max_rows ??= 20;
    q.histogram_offset ??= 0;
  }
  let refusal;
  if (q.output_port.startsWith('Output_Var-')) refusal = 'VISUALIZER_VARIABLE_PORT';
  else if (q.output_port.startsWith('Output_DataTree-')) refusal = 'VISUALIZER_TREE_PORT';
  else if (Object.keys(q).some(key => keys.has(key) && !Object.hasOwn(byAction[q.action] ?? {}, key))
    || q.metric && !q.field || q.field && !q.metric && q.tab === 'summary'
    || q.show_row_number === false && q.show_record_number === false
    || q.detail_page && (q.detail_open === false || q.detail_mode !== 'table')
    || q.selected_fields && [q.select_fields, q.deselect_fields, q.select_all, q.deselect_all].some(Boolean)
    || q.select_all && q.deselect_all
    || q.select_fields?.some(name => q.deselect_fields?.includes(name))
    || q.columns?.show?.some(name => q.columns.hide?.includes(name))
    || Object.keys(thresholds).some(key => q[key] !== undefined && !validThreshold(key, q[key]))) {
    refusal = 'DQ_SETTING_INVALID';
  } else if (q.metric && !QUALITY.indicators.includes(q.metric)
    || Object.entries(q.indicators ?? {}).some(([id, value]) => !QUALITY.indicators.includes(id) || typeof value !== 'boolean')) {
    refusal = 'DQ_INDICATOR_INVALID';
  }
  try {
    return prepareStudioScenario(q, context, {extraTask: {key, uncertain, refusal}});
  } catch {
    throw Error('VISUALIZER_SCENARIO_REQUIRED');
  }
}

function validThreshold(key, value) {
  return Number.isFinite(value) && (key === 'max_nulls_percent' ? value >= 0 && value <= 100 : value > 0);
}

const nullable = schema => ({oneOf: [schema, {const: null}]});
const row = {type: 'object', additionalProperties: true};
const window = shape({rows: list(row), row_count: integer, row_offset: integer, rows_truncated: bool});
const detail = {
  ...window.properties, mode: detailMode, field: nullable(text), metric: nullable(text),
  columns: list(text), columns_truncated: bool, show_row_number: nullable(bool), show_record_number: nullable(bool),
  search: nullable(text),
};
const summary = Object.fromEntries(QUALITY.dataset.map(key => [key, nullable(text)]));
const required = {
  ...identity, port_guid: guid, view_guid: guid, created: bool, returned_to_scenario: bool, package_saved: {const: false},
  ready: bool, calculating: bool, active_tab: viewTab, units, dataset_panel_collapsed: bool,
  detail_open: bool, histogram_open: bool, dataset: shape(summary), warnings: list(text),
  fields: list(row), fields_total: integer, fields_truncated: bool,
};
const outputSchema = shape({
  ...required, settings: shape({...settings, indicators: shape(
    Object.fromEntries(QUALITY.indicators.map(id => [id, bool])),
  )}), results: shape({...window.properties, tab: choice('discrete', 'continuous')}),
  detail: shape({...detail, page: pageNumber, page_count: pageNumber, page_size: integer}, Object.keys(detail)),
  histogram: shape({...window.properties, mode: nullable(histogramMode), field: nullable(text)}),
  view_layout: shape({sort: nullable(sort), columns: list(shape({id: text, visible: bool}))}),
}, Object.keys(required));

function validateReceipt({parameters: q}, receipt) {
  if (receipt.status !== 'SUCCEEDED') return;
  const out = receipt.output;
  const layout = out.view_layout;
  const same = (key, value, actual = out) => value === undefined || actual?.[key] === value;
  const validWindow = (w, offset, limit) => !w || w.row_offset === offset
    && w.rows.length <= Math.min(limit, Math.max(0, w.row_count - offset))
    && w.rows_truncated === (w.rows.length < w.row_count);
  const validDetail = w => {
    if (w?.mode !== 'table') return !q.detail_page && validWindow(w, 0, q.detail_max_rows);
    const {page, page_count, page_size, row_count} = w;
    return same('page', q.detail_page ?? (q.detail_search ? undefined : 1), w)
      && (page_size > 0 || page_size === 0 && row_count === 0)
      && page_count === (row_count ? Math.ceil(row_count / page_size) : 1) && page <= page_count
      && validWindow(w, (page - 1) * page_size, Math.min(q.detail_max_rows, page_size));
  };
  const matchingSettings = q.discard_dialog || Object.keys(thresholds).concat('outlier_method').every(
    key => same(key, q[key], out.settings),
  ) && Object.entries(q.indicators ?? {}).every(([id, value]) => same(id, value, out.settings?.indicators));
  const validLayout = !q.sort || (q.sort.clear ? layout?.sort === null
    : layout?.sort?.direction === q.sort.direction && layout.sort.column === q.sort.column);
  if (receipt.phase !== 'verified' || !receipt.cleanup_complete || out.package_saved !== false
    || Object.keys(identity).some(key => out[key] !== q[key])
    || q.view_guid && (out.view_guid !== q.view_guid || out.created)
    || out.created && !q.create_if_missing || out.returned_to_scenario !== q.return_to_scenario
    || out.fields.length > Math.min(out.fields_total, q.max_rows)
    || out.fields_truncated !== (out.fields.length < out.fields_total)
    || !validWindow(out.results, q.row_offset, q.max_rows)
    || out.results && (!out.ready || out.calculating)
    || q.include_settings && !out.settings
    || q.action === 'calculate' && (!out.ready || out.calculating)
    || q.action === 'configure' && (!matchingSettings || q.calculate !== false && !q.discard_dialog
      && (!out.ready || out.calculating))
    || q.action === 'view' && (!same('units', q.units) || !same('dataset_panel_collapsed', q.dataset_panel_collapsed)
      || out.ready && (!same('active_tab', q.tab) || !validLayout
        || q.columns?.show?.some(id => !layout?.columns.some(col => col.id === id && col.visible))
        || q.columns?.hide?.some(id => !layout?.columns.some(col => col.id === id && !col.visible))))
    || q.action === 'read' && out.ready && q.tab && q.tab !== 'summary' && out.results?.tab !== q.tab
    || q.action === 'inspect' && (!same('detail_open', q.detail_open) || !same('histogram_open', q.histogram_open)
      || out.detail_open !== Boolean(out.detail) || out.histogram_open !== Boolean(out.histogram)
      || !validDetail(out.detail)
      || !validWindow(out.histogram, q.histogram_offset, q.histogram_max_rows)
      || out.detail && (!same('field', q.field, out.detail) || !same('metric', q.metric, out.detail)
        || !same('mode', q.detail_mode, out.detail) || !same('search', q.detail_search, out.detail)
        || !same('show_row_number', q.show_row_number, out.detail)
        || !same('show_record_number', q.show_record_number, out.detail))
      || out.histogram && (!same('field', q.field, out.histogram) || !same('mode', q.histogram_mode, out.histogram)))
    || previewWireSize(receipt) + Buffer.byteLength(JSON.stringify(receipt)) > USER_PREVIEW_WIRE_BUDGET - 1000)
    throw Error(uncertain);
}

const surface = `(rt,state)=> (${qualityCardSurface})(rt,state,ctx=>
  (${qualityViewSurface})(ctx,${JSON.stringify(QUALITY)},${planQualitySelection},
    ${drawQualitySnapshot},${projectQualityData},${validThreshold}))`;
const args = [surface, openCubeCard, selectCubeCard, makeStudioReceipt, boundCubeReceipt, trimQualityReceipt,
  USER_PREVIEW_WIRE_BUDGET];

export const visualizerDataQualityOp = {
  tool: {
    name: 'dock_visualizer_data_quality',
    description: 'Read, configure, calculate, view or inspect Data Quality on a prepared Studio output. '
      + 'Use view_guid when multiple cards exist. Calculations and changes stay in Studio memory. '
      + 'Refusals: ' + refuseCodes.join(', '),
    inputSchema,
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: outputSchema},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Data Quality operation before repeating any change.',
  prepare, validateReceipt,
  browserCode: task => makeStudioBrowserCode(runQuality, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runQuality, task, ...args),
};

async function runQuality(page, task, runtime, poll, evaluate, surface, open, select, receipt, bound, trim, budget) {
  const q = task.parameters;
  let port, view, opened = false, changed = false, created = false, returned = false, stage = 'target';
  let calculationReceipt, returningCalculation = false;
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
    opened ||= step === 'launch' || step === 'card';
    await mouse(point);
  };
  const graph = async () => {
    opened = true;
    if (!await inspect('stable_graph')) {
      const point = await wait('breadcrumb', null, true);
      returningCalculation = Boolean(calculationReceipt);
      await mouse(point);
    }
    await wait('stable_graph', null, true);
    returned = true;
  };
  const result = (status, code, output = {}, cleanupComplete = true) => receipt(task, {
    status, actionKey: task.key, code, output, effectPossible: changed, cleanupComplete,
    message: code ? code + ' (stage=' + stage + ')' : null,
  });
  const refuse = async (code, settled = false) => {
    if ((opened || view && q.return_to_scenario) && !returned) await graph();
    return result(changed ? (settled ? 'FAILED' : 'AMBIGUOUS') : 'NOT_APPLIED', code);
  };

  if (task.verifyOnly) return inspect('recover');
  if (task.refusal) return result('NOT_APPLIED', task.refusal);
  try {
    const target = await wait('target');
    if (target.refusal) return await refuse(target.refusal);
    port = target.port;
    if (target.gallery && !target.view || target.returnToGraph) opened = true;
    if (target.returnToGraph) {
      await graph();
      Object.assign(target, await wait('target'));
      opened = returned = false;
      if (target.refusal) return await refuse(target.refusal);
      port = target.port;
    }
    const card = await open(target, q, {wait, click, select, selectNode: async () => {
      const selected = await wait('select_node');
      if (selected.hover) await page.mouse.move(selected.hover.x, selected.hover.y);
      const selection = selected.hover ? await wait('select_node') : selected;
      if (selection.point) await mouse(selection.point);
    }});
    if (card.refusal) return await refuse(card.refusal);
    ({view, created} = card);
    const plan = await wait('plan');
    if (plan.refusal) return await refuse(plan.refusal, created && plan.refusal === 'DQ_FIELD_UNAVAILABLE');

    let settings;
    if (plan.settings) {
      await click('control', 'btnIndicatorsSettings');
      const dialog = await wait('settings');
      if ((dialog.refusal || q.discard_dialog) && !dialog.restored) {
        await click('settings_button', 'btnCancel');
      } else {
        // Applying an unchanged dialog preserves pending indicators in Studio.
        await click('settings_button', 'btnApply', dialog.changed);
      }
      await wait('settings_closed');
      if (dialog.refusal) return await refuse(dialog.refusal);
      settings = q.discard_dialog ? dialog.before : dialog.after;
      if (q.discard_dialog || dialog.changed && q.action !== 'read') {
        await click('control', 'btnIndicatorsSettings');
        const readback = await wait('settings', {readOnly: true});
        await click('settings_button', 'btnApply');
        await wait('settings_closed');
        if (JSON.stringify(readback.before) !== JSON.stringify(settings)) throw Error(task.uncertain);
      }
    }
    if (plan.selected) {
      if (plan.selectionChanges) {
        if (!await inspect('tab', 'summary')) {
          await click('control', 'btnOverview');
          await wait('tab', 'summary');
        }
        changed = true;
        await wait('selection', plan.selected);
      }
    }
    if (plan.calculate) {
      if (plan.reset) {
        changed = true;
        await wait('reset');
      }
      if (!await inspect('ready')) {
        const calculate = 'btnCalculateQualityStatistics';
        await click('control', calculate, true);
        let started = false, retries = 0, waits = 0;
        await poll(page, task.deadline - 5000, async () => {
          const state = await inspect('ready', calculate);
          if (state?.ready) return true;
          started ||= state?.calculating === true;
          // Give Studio five 250 ms intervals to show that calculation started.
          if (started || retries === 2 || ++waits < 6 || !state?.point) return false;
          stage = 'control';
          await mouse(state.point);
          stage = 'ready';
          retries++;
          waits = 0;
          return false;
        }, {intervalMs: 250, label: 'ready'});
      }
    }
    let layout, detailPage;
    if (q.action === 'view' || q.action === 'inspect') {
      const transition = async (button, step, arg) => {
        if (!await inspect(step, arg)) {
          await click('control', button, true);
          await wait(step, arg);
        }
      };
      if (q.action === 'view') {
        if (q.units) await transition('btnPercentAbsolute', 'units', q.units);
        if (q.dataset_panel_collapsed !== undefined && !await inspect('collapsed', q.dataset_panel_collapsed)) {
          await transition('btnOverview', 'tab', 'summary');
          await click('splitter', null, true);
          await wait('collapsed', q.dataset_panel_collapsed);
        }
        await transition(plan.tabButton, 'tab', plan.tab);
        if (q.columns || q.sort) {
          changed = true;
          layout = await wait('layout', plan.tab);
        }
      } else {
        await transition(plan.tabButton, 'tab', plan.tab);
        if (q.field) {
          let clicked = false, waits = 0;
          await poll(page, task.deadline - 5000, async () => {
            if (clicked) {
              if (await inspect('metric_selected', plan)) return true;
              // Give Studio time to apply focus before repeating the click.
              if (++waits < 3) return false;
            }
            const point = await inspect('metric', plan);
            if (clicked) stage = 'metric_selected';
            if (!point || (clicked && point.empty)) return false;
            if (!point.empty) {
              changed = clicked = true;
              waits = 0;
              await mouse(point);
            }
            return Boolean(await inspect('metric_selected', plan));
          }, {label: 'Data Quality metric selection'});
        }
        if (plan.detailOpen !== undefined) await transition('btnShowPreview', 'panel', ['pnlPreview', plan.detailOpen]);
        if (plan.histogramOpen !== undefined) await transition('btnShowHistogram', 'panel', ['pnlHistogram', plan.histogramOpen]);
        for (const [mode, button] of [[q.detail_mode, 'btnPreviewType'], [q.histogram_mode, 'btnHistogramDisplayType']]) {
          if (mode && !await inspect('mode', [button, mode])) {
            if (button !== 'btnPreviewType' || mode !== 'table' || !await inspect('mode_button_hidden', button)) {
              changed = true;
              await wait('open_mode', button);
              await click('menu_mode', [button, mode], true);
            }
            await wait('mode', [button, mode]);
          }
        }
        const toggles = [[q.show_row_number, 'btnShowRowNo'], [q.show_record_number, 'btnShowRecNo']]
          .filter(([value]) => value !== undefined).sort(([a], [b]) => Number(b) - Number(a));
        if (toggles.length) {
          const numbers = await wait('detail_numbers_check');
          if (numbers.refusal) return await refuse(numbers.refusal, true);
        }
        for (const [value, button] of toggles) {
          if (await inspect('detail_toggle', [button, value])) continue;
          await click('detail_control', button, true);
          await wait('detail_toggle', [button, value]);
        }
        if (q.detail_search) {
          changed = true;
          await wait('set_search');
          await click('search_submit');
          const search = await wait('search_state');
          if (search.dismiss) await mouse(search.dismiss);
          const cancel = await wait('search_cancel');
          if (cancel.point) await mouse(cancel.point);
          await wait('search_closed');
        }
        const current = await wait('detail_paging');
        if (q.detail_page && !current.page) return await refuse('DQ_SETTING_INVALID', true);
        if (current.page) {
          detailPage = q.detail_page ?? (q.detail_search ? current.page : 1);
          if (detailPage > current.page_count) return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE', true);
          if (detailPage !== current.page) {
            changed = true;
            await wait('detail_change_page', detailPage);
          }
        }
      }
    }
    const snapshot = await wait('snapshot', {plan, layout, detailPage});
    if (q.action === 'configure' && plan.selectionChanges && !plan.calculate && q.return_to_scenario) {
      snapshot.warnings.push('field_selection_requires_calculate_before_leaving');
    }
    const success = bound(result('SUCCEEDED', null, {
      document_id: q.document_id, workflow_id: q.workflow_id, node_id: q.node_id, output_port: q.output_port,
      port_guid: port, view_guid: view, created, returned_to_scenario: q.return_to_scenario,
      ...snapshot, ...(settings ? {settings} : {}), ...(layout ? {view_layout: layout} : {}),
    }), trim, budget);
    if (q.action === 'calculate' && q.return_to_scenario) {
      // Capture the ready card before leaving it. Recovery must still prove
      // the original scenario is back and quiet before returning this result.
      await wait('remember_calculation', success, true);
      calculationReceipt = success;
      await graph();
    } else {
      if (q.return_to_scenario) await graph();
      await wait('remember', success, true);
    }
    return success;
  } catch {
    const failed = stage;
    if (calculationReceipt) {
      try {
        if (returningCalculation) await wait('stable_graph', null, true);
        else await graph();
        return calculationReceipt;
      } catch {
        stage = failed;
        return result('AMBIGUOUS', task.uncertain, {}, false);
      }
    }
    let clean = false;
    try {
      if (!returned && view) {
        const dismissed = new Set();
        await poll(page, task.deadline, async () => {
          const overlay = await inspect('cleanup_overlay', [...dismissed]);
          if (overlay === true) return true;
          if (overlay) {
            dismissed.add(overlay.kind);
            if (overlay.point) await mouse(overlay.point);
          }
          return false;
        }, {label: 'Data Quality overlay cleanup'});
      }
      if ((opened || view && q.return_to_scenario) && !returned) await graph();
      clean = true;
    } catch {}
    stage = failed;
    // A pre-existing card can remain masked without this operation having acted.
    const preflight = !changed && (clean || (failed === 'metric' && !opened));
    return result(preflight ? 'NOT_APPLIED' : 'AMBIGUOUS',
      preflight ? 'VISUALIZER_PREFLIGHT' : task.uncertain, {}, clean);
  }
}

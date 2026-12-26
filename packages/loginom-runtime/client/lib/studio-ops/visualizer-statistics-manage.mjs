import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {CUBE_IDENTITY_SCHEMA, CUBE_VIEW_GUID_SCHEMA, boundCubeReceipt} from './visualizer-cube-common.mjs';
import {chartManageSurface} from './visualizer-chart-manage-browser.mjs';
import {reportSurface, runChartReport} from './visualizer-chart-reports.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {statisticsManageSteps} from './visualizer-statistics-manage-browser.mjs';
import {statisticsOperation, trimStatistics} from './visualizer-statistics.mjs';
import {statisticsViewContext} from './visualizer-statistics-browser.mjs';
import {changeStatisticsSelection} from './visualizer-statistics-selector.mjs';
import {runStatisticsReportView, statisticsReportView} from './visualizer-statistics-report.mjs';

const key = 'visualizer.statistics.manage';
const uncertain = 'STATISTICS_MANAGE_UNCONFIRMED';
const identity = CUBE_IDENTITY_SCHEMA;
const guid = CUBE_VIEW_GUID_SCHEMA;
const bool = {type: 'boolean'};
const name = {type: 'string', minLength: 1, maxLength: 200};
const shape = studioObjectSchema;
const integer = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER};
const reportMatrixKeys = ['view_guid', 'group_path', 'field_offset', 'max_fields', 'include_graphs'];
const fieldNames = {type: 'array', items: {type: 'string', minLength: 1}, maxItems: 250};
const modes = {
  cards_list: ['offset'], card_add: [], card_rename: ['view_guid', 'name', 'decision'],
  card_clone: ['view_guid'], card_delete: ['view_guid', 'view_guids', 'decision', 'allow_linked_delete'],
  card_delete_all: ['decision', 'allow_linked_delete', 'scope'],
  card_copy: ['view_guid', 'view_guids'], card_cut: ['view_guid', 'view_guids'],
  card_paste: ['target_node_id', 'target_output_port'],
  report_add: ['view_guid', 'group_path', 'create_group', 'decision'], report_show: ['view_guid', 'group_path'],
  report_open: reportMatrixKeys,
  report_configure: [...reportMatrixKeys, 'decision', 'select', 'deselect'],
  report_delete: ['view_guid', 'group_path', 'decision'], report_reload: ['view_guid', 'group_path', 'accept_source_reload'],
};
const action = {enum: Object.keys(modes)};
const inputSchema = shape({
  operation_id: STUDIO_ID_SCHEMA, ...identity, action,
  view_guid: guid, view_guids: {type: 'array', items: guid, minItems: 1, maxItems: 25},
  name, decision: {enum: ['apply', 'cancel']}, allow_linked_delete: bool, scope: {enum: ['port', 'node']},
  target_node_id: identity.node_id, target_output_port: identity.output_port,
  group_path: {type: 'array', items: name, maxItems: 1}, create_group: bool, accept_source_reload: bool,
  return_to_scenario: bool, offset: integer, field_offset: integer, include_graphs: bool,
  max_fields: {...integer, minimum: 1, maximum: 25}, select: fieldNames, deselect: fieldNames,
}, ['operation_id', ...Object.keys(identity), 'action']);
const outputSchema = shape({
  ...identity, action, returned_to_scenario: bool, package_saved: {const: false},
  details: {type: 'object', additionalProperties: true},
});
const surface = `(rt,state) => (${chartManageSurface})(rt,state,(runtime,ctx) =>
  ctx.state.step.startsWith('report_stat_view_')
    ? (${statisticsReportView})(runtime,ctx,${statisticsOperation},${statisticsViewContext})
    : (${statisticsManageSteps})(runtime,ctx,${reportSurface}))`;

function trimListing(output, trimView) {
  if (output.details.matrix) return trimView(output.details);
  if (output.details.cards?.length <= 1 || !output.details.cards) return false;
  output.details.cards.pop();
  output.details.next_offset = output.details.offset + output.details.cards.length;
  return true;
}

export const visualizerStatisticsManageOp = {
  tool: {
    name: 'dock_visualizer_statistics_manage',
    description: 'Manage Statistics cards and their report placements in a prepared writable Studio scenario. '
      + 'Use exact GUIDs. Open a linked report with report_open or explicitly apply field changes with report_configure. '
      + 'Delete requires an explicit decision. Paste uses a clipboard owned by this command.',
    inputSchema,
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 120_000, output_schema: outputSchema},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  uncertainCode: uncertain,
  inspectInstruction: 'Inspect the original Statistics management operation before repeating any change.',
  prepare(request, context) {
    const allowed = modes[request.action];
    const controlled = new Set(Object.values(modes).flat());
    const fields = [...(request.select ?? []), ...(request.deselect ?? [])];
    if (Object.keys(request).some(field => controlled.has(field) && !allowed.includes(field))
      || request.view_guids && (request.view_guid || new Set(request.view_guids).size !== request.view_guids.length)
      || request.action === 'card_rename' && !request.name?.trim()
      || request.action.includes('delete') && !request.decision
      || request.action === 'report_add' && request.decision === 'cancel'
        && (!request.create_group || request.group_path?.length !== 1)
      || request.action === 'report_configure'
        && (request.decision !== 'apply' || !fields.length || new Set(fields).size !== fields.length)
      || request.action === 'report_reload' && request.accept_source_reload !== true
      || request.group_path?.some(part => !part.trim())
      || request.action.startsWith('report_') && !request.view_guid) throw Error('STATISTICS_INVALID_REQUEST');
    const q = {return_to_scenario: true, ...request};
    if (q.action === 'card_paste') {
      q.target_output_port ??= q.output_port;
      q.target_node_id ??= q.node_id;
    }
    if (['report_open', 'report_configure'].includes(q.action)) {
      q.field_offset ??= 0;
      q.max_fields ??= 10;
      q.selector = 'fields';
      q.selector_offset = 0;
    }
    if (q.action.startsWith('report_')) {
      q.group_path ??= [];
      q.create_groups = q.create_group === true;
    }
    const refusal = [q.output_port, q.target_output_port].some(port => port && !port.startsWith('Output_Data-'))
      ? 'VISUALIZER_INCOMPATIBLE_OUTPUT' : null;
    return prepareStudioScenario(q, context, {extraTask: {key, uncertain, refusal}});
  },
  validateReceipt({parameters: q}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const o = result.output;
    if (!result.cleanup_complete || result.phase !== 'verified' || o.package_saved
      || o.action !== q.action || o.returned_to_scenario !== q.return_to_scenario
      || Object.keys(identity).some(id => o[id] !== q[id])) throw Error(uncertain);
    if (q.action === 'report_open' || q.action === 'report_configure') {
      const {matrix, report_id, view_guid, group_path, source_fields_verified} = o.details;
      if (report_id == null || view_guid !== q.view_guid || JSON.stringify(group_path) !== JSON.stringify(q.group_path)
        || matrix?.offset !== q.field_offset || !Array.isArray(matrix.fields)
        || matrix.fields.length > Math.min(q.max_fields, matrix.total - matrix.offset)
        || matrix.next_offset !== (matrix.offset + matrix.fields.length < matrix.total
          ? matrix.offset + matrix.fields.length : null)
        || q.action === 'report_configure' && source_fields_verified !== true) throw Error(uncertain);
    }
  },
  browserCode: task => makeStudioBrowserCode(runStatisticsManage, task, surface, runChartReport,
    makeStudioReceipt, boundCubeReceipt, trimListing, USER_PREVIEW_WIRE_BUDGET, trimStatistics, changeStatisticsSelection, runStatisticsReportView),
};

async function runStatisticsManage(page, task, runtime, poll, evaluate, surface, report, receipt, bound, trim, budget, trimView, configure, runReportView) {
  const q = task.parameters;
  const {action, document_id, workflow_id, node_id, output_port} = q;
  let changed = false, navigated = false, returned = false, view, stage;
  let draftPending = false, checkingLinks = false;
  const read = (step, arg) => {
    stage = step;
    return evaluate(page, task, runtime, surface, {task, step, arg, view});
  };
  const wait = (step, arg, cleanup = false) => poll(page, task.deadline - (cleanup ? 0 : 5000),
    () => read(step, arg), {label: step});
  const mouse = (point, options) => page.mouse.click(point.x, point.y, {clickCount: point.clickCount ?? 1, ...options});
  const click = async (step, arg, options) => mouse(await wait(step, arg), options);
  const mutate = async (step, arg) => {
    const point = await wait(step, arg);
    changed = true;
    await mouse(point);
  };
  const local = (step, arg) => wait('report_statistics_' + step, arg);
  const localClick = (step, arg) => click('report_statistics_' + step, arg);
  const source = async () => {
    await click('report_name', view, {button: 'right'});
    await click('source', view);
    await wait('clean_views');
  };
  const graph = async () => {
    if (!await read('graph')) {
      const crumb = await read('scenario_crumb');
      if (crumb) await mouse(crumb);
      else if (!await read('scenario_tree_return')) await mouse(await wait('scenario_crumb', null, true));
    }
    await wait('graph', null, true);
    returned = true;
  };
  const openViews = async () => {
    const ready = await wait('bind_graph');
    if (ready.refusal) return ready;
    const {point} = await wait('select_node');
    if (point) await mouse(point);
    const launcher = await wait('launch');
    navigated = true;
    returned = false;
    await mouse(launcher);
    return local('inventory');
  };
  const liveLinks = async (before, ids) => {
    checkingLinks = true;
    stage = 'report_statistics_live_links';
    if (!before.links || before.links.includes(null)) throw Error('Report links unavailable');
    const candidates = [...new Set(before.links)].filter(id => !ids || ids.includes(id));
    const known = new Set(before.cards.map(card => card.guid));
    if (candidates.some(id => !known.has(id))) throw Error('Report link has no matching card');

    const linked = [];
    for (const id of candidates) {
      const point = await wait('report_card', id);
      let confirmed = false;
      stage = 'report_card';
      try {
        await mouse(point, {button: 'right'});
        const button = await wait('report_show_button');
        if (typeof button.disabled !== 'boolean') throw Error('Report link state unavailable');
        confirmed = true;
        if (!button.disabled) linked.push(id);
      } finally {
        const checkStage = stage;
        try { await read('report_hide_menus'); } catch {}
        try {
          for (let depth = 0; depth < 5 && Date.now() < task.deadline; depth++) {
            if (!await read('report_statistics_link_menu_open')) break;
            await page.keyboard.press('Escape');
          }
        } catch {}
        try {
          await wait('clean_views', null, true);
        } catch (error) {
          if (confirmed) throw error;
        } finally {
          if (!confirmed) stage = checkStage;
        }
      }
    }
    checkingLinks = false;
    return linked;
  };
  const select = async ids => {
    if (await read('report_statistics_selected', ids)) return;
    for (const [index, id] of ids.entries()) {
      if (index) await page.keyboard.down('Control');
      try { await localClick('select_point', id); }
      finally { if (index) await page.keyboard.up('Control'); }
    }
    await local('selected', ids);
  };
  const result = (status, code, output, clean = true) => receipt(task, {
    status, actionKey: task.key, code, output, effectPossible: changed || draftPending, cleanupComplete: clean,
    message: code ? code + ' (stage=' + (stage ?? 'request') + ')' : null,
  });
  const finish = async details => {
    if (q.return_to_scenario && navigated && !returned) await graph();
    if (details.refusal) {
      const pending = changed || draftPending;
      return result(pending ? 'AMBIGUOUS' : 'NOT_APPLIED', details.refusal, {}, !pending);
    }
    return bound(result('SUCCEEDED', null, {
      document_id, workflow_id, node_id, output_port, action, returned_to_scenario: returned, details,
    }), output => trim(output, trimView), budget);
  };
  if (task.refusal) return result('NOT_APPLIED', task.refusal);
  try {
    await poll(page, Math.min(task.deadline - 5000, Date.now() + 4000), () => read('graph'), {label: 'graph'});
    const before = await openViews();
    if (before.refusal) return await finish(before);
    const {matches} = before;
    if (action === 'cards_list') {
      const offset = q.offset ?? 0;
      if (offset > before.cards.length) return await finish({refusal: 'STATISTICS_OFFSET_OUT_OF_RANGE'});
      const cards = before.cards.slice(offset, offset + 40);
      const linked = await liveLinks(before);
      return await finish({cards, total: before.cards.length, offset,
        next_offset: offset + cards.length < before.cards.length ? offset + cards.length : null,
        commands: {copy: before.copy, cut: before.cut, paste: before.paste}, linked_view_guids: linked});
    }
    if (action === 'card_add') {
      await localClick('vendor');
      await mutate('report_statistics_add');
      const delta = await local('delta', {before, add: 1});
      return await finish({view_guid: delta.added[0]});
    }
    if (action === 'card_paste') {
      const clip = await local('paste_source');
      if (clip.refusal) return await finish(clip);
      const button = await wait('button_state', 'btnPaste');
      if (button.disabled) return await finish({refusal: 'STATISTICS_PASTE_UNAVAILABLE'});
      if (button.hasMenu) {
        await wait('paste_menu');
        await mutate('paste_port');
      } else {
        if (button.directPort !== q.target_output_port) return await finish({refusal: 'VISUALIZER_INCOMPATIBLE_OUTPUT'});
        await mutate('button_point', 'btnPaste');
      }
      const target = {target_node_id: q.target_node_id, target_output_port: q.target_output_port};
      if (clip.cut) {
        const outcome = await local('cut_outcome', {before, clip});
        if (outcome.refused) {
          await mouse(outcome.refused);
          await local('cut_refused', {before, requireLinks: true});
          return await finish({outcome: 'studio_refused', studio_message: 'Не найден исходный модуль', ...target});
        }
        return await finish({pasted_view_guids: outcome.pasted, ...target});
      }
      const delta = await local('delta', {before, add: clip.kinds.length, kinds: clip.kinds, mixed: true});
      return await finish({pasted_view_guids: delta.added, ...target});
    }

    const all = action === 'card_delete_all';
    const mixed = ['card_copy', 'card_cut'].includes(action) && Boolean(q.view_guids);
    const nodeWide = all && q.scope === 'node';
    const candidates = nodeWide ? before.cards.map(card => card.guid) : mixed ? before.cards.filter(card => card.port && ['StatViewVendor', 'BrowseViewVendor'].includes(card.kind))
      .map(card => card.guid) : matches;
    const ids = all ? candidates : q.view_guids ?? (q.view_guid ? [q.view_guid] : matches.slice(0, 1));
    if (!ids.length || ids.some(id => !candidates.includes(id))) return await finish({refusal: 'VISUALIZER_CARD_NOT_FOUND'});
    if (mixed && !ids.some(id => matches.includes(id))) return await finish({refusal: 'STATISTICS_SOURCE_REQUIRED'});
    if (!all && !q.view_guid && !q.view_guids && matches.length > 1) return await finish({refusal: 'VISUALIZER_CARD_REQUIRED'});
    view = ids[0];
    if (action.startsWith('report_')) {
      const cancelled = Symbol('cancelled report change');
      let beforeReport;
      let openDialogPoint;
      const mouseReport = async (point, options) => {
        if (openDialogPoint && point === openDialogPoint) {
          draftPending = true;
          openDialogPoint = null;
        }
        await mouse(point, options);
      };
      const clickReport = async (step, arg, options) => {
        const point = await wait(step, arg);
        if (action === 'report_delete' && step === 'report_command' && arg === 'btnDelete') {
          draftPending = true;
        }
        await mouse(point, options);
      };
      const waitReport = async (step, arg) => {
        if (action === 'report_add' && q.decision === 'cancel' && step === 'message_ok' && arg === 'group_created') {
          await localClick('group_cancel');
          await local('delta', {before, requireLinks: before.links !== null});
          draftPending = false;
          throw cancelled;
        }
        const value = await wait(step, arg);
        if (action === 'report_add' && step === 'report_add_item') {
          openDialogPoint = arg?.name === 'Создать группу...' ? value.point : null;
        }
        if (action === 'report_reload' && step === 'report_command' && arg === 'btnReloadViewData') {
          openDialogPoint = value.disabled ? null : value;
        }
        if (step === 'report_inventory' && !value.refusal && ['report_delete', 'report_reload'].includes(action)) {
          beforeReport = await local('report_state');
        }
        if (step === 'report_removed') {
          const after = await local('report_state');
          const neighbors = beforeReport.rows.filter(row => row.id !== beforeReport.target);
          if (after.rows.length !== neighbors.length || neighbors.some(prior =>
            !after.rows.some(row => row.id === prior.id && row.status === prior.status))) {
            throw Error('Report deletion changed neighbors');
          }
          draftPending = false;
        }
        if (step === 'report_reloaded' || step === 'report_add_result' && !value.conflict) draftPending = false;
        return value;
      };
      const mutateReport = async (step, arg) => {
        if (action === 'report_add' && q.decision === 'cancel' && step === 'report_add_item_point') {
          await read('report_hide_menus');
          await wait('clean_views');
          throw cancelled;
        }
        if (step === 'delete_yes' && q.decision === 'cancel') {
          await localClick('report_cancel');
          const after = await local('report_state');
          if (JSON.stringify(after) !== JSON.stringify(beforeReport)) throw Error('Report cancellation changed inventory');
          draftPending = false;
          throw cancelled;
        }
        await mutate(step, arg);
      };
      const boundListing = (key, rows) => ({[key]: rows});
      const markEffect = () => { changed = true; };
      const reopenReportSource = async () => {
        const original = await openViews();
        if (original.refusal) return original;
        return {cards: original.matches.map(view_guid => ({view_guid}))};
      };
      const ui = {read, wait: waitReport, mouse: mouseReport, click: clickReport, mutate: mutateReport, source, graph,
        openViews: action === 'report_delete' ? reopenReportSource : openViews, boundListing,
        markEffect, setDraftPending: pending => { draftPending = pending; }, effect: () => changed, clearEffect: () => {
          changed = false;
          draftPending = false;
        }};
      try {
        if (action === 'report_open' || action === 'report_configure') {
          return await finish(await runReportView(page, task, ui, view, report, configure, poll));
        }
        const details = await report(page, task, ui, view);
        if (!details.refusal && action === 'report_reload') {
          const after = await local('report_state');
          if (after.target !== beforeReport.target || after.rows.length !== beforeReport.rows.length
            || after.rows.some(row => !beforeReport.rows.some(prior => prior.id === row.id))) {
            throw Error('Report reload changed inventory');
          }
          details.neighbor_status_changes = after.rows.filter(row => row.id !== after.target
            && beforeReport.rows.find(prior => prior.id === row.id).status !== row.status);
        }
        return await finish(details);
      } catch (error) {
        if (error !== cancelled) throw error;
        return await finish({view_guid: view, group_path: q.group_path, outcome: 'cancelled'});
      }
    }
    const apply = q.decision === 'apply';
    if (apply && (all || action === 'card_delete')) {
      if (!before.links || before.links.includes(null)
        || !q.allow_linked_delete && (await liveLinks(before, ids)).length) {
        return await finish({refusal: 'STATISTICS_DELETE_LINKS_REQUIRE_CONFIRMATION'});
      }
    }
    const nativeAll = all && ids.length === before.cards.length;
    if (!nativeAll) await select(ids);
    if (action === 'card_rename') {
      const renamePoint = await wait('button_point', 'btnRename');
      draftPending = true;
      await mouse(renamePoint);
      await wait('rename_field');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.insertText(q.name);
      const apply = q.decision !== 'cancel';
      if (apply) changed = true;
      await page.keyboard.press(apply ? 'Enter' : 'Escape');
      const name = apply ? q.name : before.cards.find(card => card.guid === view).name;
      await local('delta', {before, rename: {id: view, name}, requireLinks: before.links !== null});
      draftPending = false;
      return await finish({view_guid: view, name, outcome: apply ? 'renamed' : 'cancelled'});
    }
    if (action === 'card_clone') {
      await mutate('button_point', 'btnClone');
      const {added} = await local('delta', {before, add: 1, clonedFrom: view});
      return await finish({view_guid: view, cloned_view_guid: added[0]});
    }
    if (action === 'card_copy' || action === 'card_cut') {
      const cut = action === 'card_cut';
      await mutate('button_point', cut ? 'btnCut' : 'btnCopy');
      const clipboard = await local('clipboard', {ids, cut});
      await local('delta', {before});
      return await finish({view_guids: ids, clipboard});
    }
    const deletePoint = await wait('button_point', nativeAll ? 'btnDeleteAll' : 'btnDelete');
    draftPending = true;
    await mouse(deletePoint);
    const decision = {apply, all: nativeAll};
    if (apply) await mutate('report_statistics_confirm', decision);
    else await localClick('confirm', decision);
    const delta = {before, remove: apply ? ids : [], requireLinks: before.links !== null};
    await local('delta', delta);
    draftPending = false;
    if (apply && before.links.some(id => ids.includes(id))) {
      await graph();
      const reopened = await openViews();
      if (reopened.refusal) throw Error(reopened.refusal);
      await local('delta', {...delta, linksAbsent: true});
    }
    return await finish({view_guids: ids, outcome: apply ? 'deleted' : 'cancelled'});
  } catch {
    const failedStage = stage;
    if (navigated && !returned && q.return_to_scenario) {
      try { await graph(); } catch {}
    }
    stage = failedStage;
    const uncertain = changed || draftPending || checkingLinks || navigated && !returned && q.return_to_scenario
      || failedStage === 'report_statistics_confirm'
      || failedStage?.startsWith('report_stat_view_selector_');
    const code = failedStage === 'graph' ? 'VISUALIZER_SCENARIO_REQUIRED' : 'VISUALIZER_PREFLIGHT';
    return result(uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED', uncertain ? task.uncertain : code, {}, !uncertain);
  }
}

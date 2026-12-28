import {canvasOperation} from './canvas-nodes-browser.mjs';
import {paletteRowRecord, readPaletteTree} from './nodes-palette.mjs';
import {graphInventory} from './nodes-palette-item.mjs';
import {studioObjectSchema} from './shared-browser.mjs';

const guid = {type: 'string', minLength: 1, maxLength: 128};
const guids = {type: 'array', maxItems: 500, items: guid};

export const canvasNodesQuickAccessOrderOp = canvasOperation({
  name: 'quick_access_order',
  actions: ['inspect', 'move_favorite', 'cancel_drag'],
  writable: false,
  description: 'Read favorite order and usage in the current Studio profile or drag a component before/after a favorite. With no anchor, drop on the Quick Access header. Cancel by releasing over the filter or a specified frequent entry.',
  inputs: {guid, before_guid: guid, after_guid: guid, frequent_guid: guid},
  prepare({action, guid, before_guid, after_guid, frequent_guid}) {
    const anchor = before_guid ?? after_guid;
    if (action === 'inspect' ? guid || anchor || frequent_guid :
      !guid || (action === 'move_favorite' ? frequent_guid || before_guid && after_guid || guid === anchor : anchor || guid === frequent_guid))
      throw Error('Supply the component GUID and at most one different allowed target');
  },
  output: {
    favorites: guids, frequent: guids, displayed: guids,
    usage: {type: 'array', maxItems: 500, items: studioObjectSchema({
      guid, count: {type: 'integer', minimum: 0}, last_used: {type: 'number'},
    })},
    frequent_visible: {type: 'boolean'}, collapsed: {type: 'boolean'},
  },
  runner: runQuickAccessOrder,
  extras: [quickAccessOrder, readPaletteTree, paletteRowRecord, graphInventory],
});

async function runQuickAccessOrder(page, task, runtime, poll, _evaluate, surface, receipt, access, readTree, rowRecord, inventory) {
  const {action, guid, before_guid, after_guid, document_id, workflow_id} = task.parameters;
  const read = payload => page.evaluate(
    `(${access})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, ...payload})},` +
    `${surface},${readTree},${rowRecord},${inventory})`,
  );
  let effect = false;
  try {
    let state = await poll(page, task.deadline, () => read({phase: 'inspect'}), {label: 'the current Quick Access profile'});
    if (action !== 'inspect') {
      const cancel = action === 'cancel_drag';
      const {source, target, abort, graph, profile} = state;
      const expected = cancel ? profile.favorites : profile.favorites.filter(item => item !== guid);
      const anchor = before_guid ?? after_guid;
      if (!cancel) {
        const index = anchor ? expected.indexOf(anchor) : expected.length;
        if (index < 0) throw Error('The favorite anchor is unavailable');
        expected.splice(index + Number(Boolean(after_guid)), 0, guid);
      }
      if (!source || !target || !abort) throw Error('The component or drop target is unavailable');
      if (cancel || JSON.stringify(expected) !== JSON.stringify(profile.favorites)) {
        await page.mouse.move(source.x, source.y);
        const current = await read({phase: 'inspect'});
        if (JSON.stringify(state) !== JSON.stringify(current)) throw Error('The Quick Access drag target changed');
        effect = true;
        await page.mouse.down();
        let confirmedTarget = false;
        try {
          await page.mouse.move(target.x, target.y, {steps: 16});
          confirmedTarget = await poll(page, task.deadline - 300, () => read({phase: 'drop', target}),
            {label: cancel ? 'the refused palette target' : 'the allowed Quick Access drop'});
        } finally {
          try {
            if (!confirmedTarget) await page.mouse.move(abort.x, abort.y);
          } finally {
            await page.mouse.up();
          }
        }
        let stamp;
        let stableSince;
        state = await poll(page, task.deadline, async () => {
          const next = await read({phase: 'inspect'});
          if (!next) return null;
          if (JSON.stringify(next.graph) !== JSON.stringify(graph)) throw Error('The graph changed during the profile drag');
          if (JSON.stringify(next.profile.usage) !== JSON.stringify(profile.usage)) throw Error('Usage changed during the profile drag');
          const expectedVisible = expected.filter(id => next.profile.displayed.includes(id));
          const visibleOrder = next.profile.displayed.filter(id => expected.includes(id));
          const valid = cancel ? JSON.stringify(next.profile) === JSON.stringify(profile) :
            JSON.stringify(expected) === JSON.stringify(next.profile.favorites) && expectedVisible.includes(guid) &&
              JSON.stringify(expectedVisible) === JSON.stringify(visibleOrder);
          const nextStamp = valid ? JSON.stringify(next.profile) : null;
          if (nextStamp !== stamp) stableSince = Date.now();
          stamp = nextStamp;
          return valid && Date.now() - stableSince >= 1_100 ? next : null;
        }, {label: 'the settled Quick Access profile and unchanged graph'});
      }
    }
    return receipt(task, {actionKey: task.key, status: 'SUCCEEDED', effectPossible: effect,
      output: {document_id, workflow_id, ...state.profile}});
  } catch (error) {
    return receipt(task, {actionKey: task.key, status: effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: effect,
      cleanupComplete: !effect, code: effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message: String(error.message).slice(0, 240)});
  }
}

function quickAccessOrder(rt, {task, phase, target}, surface, readTree, rowRecord, inventory) {
  const state = surface(rt, task);
  if (!state) return null;
  const section = state.control('pnlVendorsContainer');
  const tree = state.control('pnlVendors');
  if (!tree || !section?.contains(tree) || !state.control('pnlVendorsAccordeon')?.contains(section) ||
      rt.native(section)?.collapsed !== false) return null;
  const proxies = rt.all('.x-dd-drag-proxy.x-dd-drag-current');
  const qa = state.model.FVendorsQuickAccess;
  const {action, guid, before_guid, after_guid, frequent_guid} = task.parameters;
  const field = state.control('txtVendorFilterField');
  const view = rt.native(tree)?.getView?.() ?? rt.native(state.control('pnlVendors;tree'));
  if (phase === 'drop') {
    const hit = document.elementFromPoint(target.x, target.y);
    const cancel = action === 'cancel_drag';
    const proxy = rt.one(proxies, 'palette drag proxy');
    if (!hit || !proxy?.classList.contains(cancel ? 'x-dd-drop-nodrop' : 'x-dd-drop-ok')) return null;
    if (cancel && !frequent_guid) return field?.contains(hit) === true;
    const label = hit.closest('[data-tid]');
    if (!label || !tree.contains(label) || label.getAttribute('data-tid') !== target.tid) return null;
    const record = rowRecord(view, label);
    const anchor = frequent_guid ?? before_guid ?? after_guid;
    return anchor ? record?.data?.guid?.toString() === anchor && qa?.FQuickAccessGroup?.childNodes.includes(record) :
      record === qa?.FQuickAccessGroup;
  }
  if (proxies.length) return null;
  if (!Array.isArray(qa?.FQuickAccessGroup?.childNodes) || !Array.isArray(qa.FDisplayedFreqUsed)) return null;

  const stored = key => localStorage.getItem(task.account + ':' + key);
  const favorites = JSON.parse(stored('FavoriteVendors') ?? '[]');
  const stats = JSON.parse(stored('VendorUsageStats') ?? '[]');
  const ids = list => Array.isArray(list) && list.length <= 500 && new Set(list).size === list.length &&
    list.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128);
  rt.need(ids(favorites) && Array.isArray(stats) && ids(stats.map(entry => entry?.Guid)) &&
    stats.every(({UsageCount, LastUsedDate}) => Number.isSafeInteger(UsageCount) && UsageCount >= 0 && Number.isFinite(LastUsedDate)),
  'The active profile history is unavailable');
  const usage = stats.map(({Guid, UsageCount, LastUsedDate}) => ({guid: Guid, count: UsageCount, last_used: LastUsedDate}))
    .sort((a, b) => a.guid.localeCompare(b.guid));
  const frequent = qa.FDisplayedFreqUsed.map(String);
  const displayed = qa.FQuickAccessGroup.childNodes.map(record => String(record.data.guid ?? ''));
  rt.need(ids(frequent) && ids(displayed), 'The Quick Access rows have ambiguous identities');
  const profile = {favorites, usage, frequent, displayed,
    frequent_visible: stored('FrequencyUsedDisabled') === null, collapsed: stored('QuickAccessCollapsed') !== null};
  if (action === 'inspect') return {profile};
  if (frequent_guid && (!frequent.includes(frequent_guid) || favorites.includes(frequent_guid))) return null;
  const items = readTree(rt, tree, view, rowRecord);
  if (!items) return null;
  const visibleRows = rt.all('[data-tid]', tree).filter(element => element.getAttribute('data-tid').endsWith(';TreeText'));
  const row = record => rt.one(visibleRows.filter(element => rowRecord(view, element) === record), 'Quick Access drag row');
  const inQuickAccess = record => qa.FQuickAccessGroup.childNodes.includes(record);
  const sourceRows = items.filter(item => item.row.guid === guid && item.row.leaf &&
    (favorites.includes(guid) ? inQuickAccess(item.record) : !inQuickAccess(item.record)));
  const source = rt.one(sourceRows, 'Quick Access source GUID');
  const anchor = frequent_guid ?? before_guid ?? after_guid;
  const destination = anchor ? rt.one(items.filter(item => item.row.guid === anchor && inQuickAccess(item.record)),
    'Quick Access anchor GUID')?.record : qa.FQuickAccessGroup;
  const to = destination && row(destination);
  const box = to?.getBoundingClientRect();
  const point = box && {x: box.x + box.width / 2, y: box.y + box.height * (after_guid ? 0.75 : before_guid ? 0.25 : 0.5)};
  const hit = point && document.elementFromPoint(point.x, point.y);
  const targetPoint = to && to.contains(hit) ? {...point, tid: to.getAttribute('data-tid')} : null;
  const abort = rt.hitPoint(field);
  return {
    profile, graph: inventory(rt, state.model), source: source && rt.hitPoint(row(source.record)),
    target: action === 'cancel_drag' && !frequent_guid ? abort : targetPoint, abort,
  };
}

import {canvasCommandState, canvasOperation} from './canvas-nodes-browser.mjs';
import {studioObjectSchema} from './shared-browser.mjs';

const menuCommands = {
  add_node:'mniAddNewNode',
  add_favorite:'mniAddToFavorite',
  remove_favorite:'mniRemoveFromFavorite',
  remove_frequent:'mniRemoveFromFrequentlyUsed',
};
const editActions = ['add_favorite', 'remove_favorite', 'remove_frequent'];
const availability = {enum:['available', 'disabled', 'unavailable']};

export const canvasNodesQuickAccessOp = canvasOperation({
  name:'quick_access', actions:['inspect', 'expand', 'collapse', 'component_commands', ...editActions], writable:false,
  description:'Inspect or expand/collapse Quick Access. For an exact visible component path, inspect its commands or update its favorite/frequent entry. See references/studio/canvas-nodes-commands.md.',
  inputs:{component_path:{type:'string', maxLength:240, pattern:'^[^;\\x00-\\x1f\\x7f]+>[^;>\\x00-\\x1f\\x7f]+$'}},
  prepare({action, component_path}) {
    const componentAction = action === 'component_commands' || editActions.includes(action);
    if (componentAction !== Boolean(component_path)) throw Error('Supply an exact visible component path only for component commands');
  },
  output:{
    expanded:{type:'boolean'},
    components:{type:'array', maxItems:100, items:studioObjectSchema({path:{type:'string'}, label:{type:'string'}})},
    commands:studioObjectSchema(Object.fromEntries(Object.keys(menuCommands).map(key => [key, availability])), []),
  },
  runner:runQuickAccess, extras:[quickAccessSurface, menuCommands, canvasCommandState],
});

async function runQuickAccess(page, task, runtime, poll, _evaluate, surface, receipt, readAccess, menuCommands, commandState) {
  const {action, component_path, ...ids} = task.parameters;
  const read = (phase, vendorGuid) => page.evaluate(
    '(' + readAccess + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, phase, menuCommands, vendorGuid}) + ',' + surface + ',' + commandState + ')',
  );
  let clicked = false;
  try {
    let state = await poll(page, task.deadline, async () => {
      const next = await read('locate');
      if (!next) throw Error('Quick Access or the requested palette component is unavailable');
      return next.animating ? null : next;
    }, {label:'Quick Access to settle'});
    let commands = {};
    if (action === 'expand' || action === 'collapse') {
      const expected = action === 'expand';
      if (state.expanded !== expected) {
        if (expected && !state.canExpand)
          throw Error('Empty Quick Access cannot be expanded until it contains at least one component');
        if (!state.expander) throw Error('The Quick Access expander is unavailable');
        clicked = true;
        await page.mouse.click(state.expander.x, state.expander.y);
        state = await poll(page, task.deadline, async () => {
          const next = await read('quiet');
          return next && !next.animating && next.expanded === expected ? next : null;
        }, {label:'observed Quick Access expansion'});
      }
    } else if (component_path) {
      const {vendorGuid} = state;
      const editing = action !== 'component_commands';
      if (!state.component || !vendorGuid || state.selected === null)
        throw Error('The exact palette component and its selection are unavailable');
      if (editing && !state.access)
        throw Error('The native Quick Access state is unavailable');
      if (!state.selected) {
        clicked = true;
        await page.mouse.click(state.component.x, state.component.y);
        state = await poll(page, task.deadline, async () => {
          const next = await read('quiet', vendorGuid);
          return next?.selected && next.component ? next : null;
        }, {label:'the exact selected palette row'});
      }

      clicked = true;
      await page.mouse.click(state.component.x, state.component.y, {button:'right'});
      const menu = await poll(page, task.deadline, () => read('menu', vendorGuid), {label:'the component context menu'});
      commands = menu.commands;
      if (menu.selected && editing && commands[action] === 'available') {
        if (!menu.command) throw Error('The component command is not reachable');
        await page.mouse.click(menu.command.x, menu.command.y);
        state = await poll(page, task.deadline, async () => {
          const next = await read('quiet', vendorGuid);
          if (!next?.access || next.animating) return null;
          const {isFavorite, hasStat, isFrequentDisplayed, inQuickAccess, rowVisible} = next.access;
          const absent = !inQuickAccess && !rowVisible;
          const verified = action === 'add_favorite'
            ? isFavorite && inQuickAccess && (!next.expanded || rowVisible)
            : action === 'remove_favorite'
              ? !isFavorite && (isFrequentDisplayed || absent)
              : !hasStat && !isFrequentDisplayed && (isFavorite || absent);
          return verified ? next : null;
        }, {label:'the verified Quick Access update'});
      } else {
        await poll(page, task.deadline, () => read('close'), {label:'dismissible component context menu'});
        state = await poll(page, task.deadline, async () => {
          const next = await read('quiet');
          return next && !next.animating ? next : null;
        }, {label:'closed component context menu'});
        if (!menu.selected || editing) {
          return receipt(task, {actionKey:task.key, status:'NOT_APPLIED', code:'CANVAS_NODES_PREFLIGHT',
            message:menu.selected ? 'The requested component command is disabled or absent' :
              'The context menu does not match the requested palette selection'});
        }
      }
    }
    const {expanded, components} = state;
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:clicked,
      output:{...ids, expanded, components, commands}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function quickAccessSurface(rt, {task, phase, menuCommands, vendorGuid}, surface, commandState) {
  const state = surface(rt, task, {allowMenus:phase === 'menu' || phase === 'close'});
  if (!state || state.view !== 'graph') return null;
  const {control, form, model, overlays} = state;
  const {action, component_path} = task.parameters;
  const palette = 'colVendors_Компоненты>';
  const branch = palette + 'Быстрый_доступ';
  const expander = control(branch + ';TreeExpander');
  const header = control(branch + ';TreeText');
  const base = form.getAttribute('data-tid') + ';' + palette;
  const prefix = form.getAttribute('data-tid') + ';' + branch + '>';
  const paletteRecord = element => {
    const row = element?.closest('tr');
    const table = row?.closest('table[data-boundview]');
    const view = table && globalThis.Ext?.getCmp?.(table.getAttribute('data-boundview'));
    return {view, record:view?.getRecord?.(table) ?? view?.getRecord?.(row)};
  };
  const shortcuts = rt.all('[data-tid]', form).filter(el => {
    const tid = el.getAttribute('data-tid');
    return tid.startsWith(prefix) && tid.endsWith(';TreeText');
  });
  const components = shortcuts.map(el => ({
    path:el.getAttribute('data-tid').slice(base.length, -';TreeText'.length), label:rt.text(el),
  }));
  const component = component_path && control(palette + component_path + ';TreeText');
  const {record:targetRecord, view} = paletteRecord(component);
  const targetGuid = targetRecord?.data?.guid?.toString?.() ?? null;
  const pnlVendors = model.Items?.pnlVendors ?? view?.ownerGrid;
  const selected = typeof pnlVendors?.getSelection === 'function'
    ? Boolean(targetRecord && targetGuid === (vendorGuid ?? targetGuid) && pnlVendors.getSelection()?.[0] === targetRecord)
    : null;
  if (phase === 'menu' || phase === 'close') {
    if (!overlays.menus.length) return phase === 'close' ? true : null;
    const menu = rt.one(overlays.menus, 'component context menu');
    const menuTid = 'mnComponentsContextMenu';
    rt.need(menu.getAttribute('data-tid') === menuTid || rt.inside(menu, menuTid + ';mniAddNewNode'),
      'A different context menu is visible');
    if (phase === 'close') {
      const cmp = rt.native(menu);
      rt.need(typeof cmp?.hide === 'function', 'The component context menu cannot be dismissed');
      cmp.hide();
      return true;
    }
    const commands = Object.fromEntries(Object.entries(menuCommands).map(([name, item]) => {
      const el = rt.inside(menu, 'mnComponentsContextMenu;' + item);
      const cmp = rt.native(el);
      return [name, !cmp ? 'unavailable' : commandState(el, cmp)];
    }));
    const command = menuCommands[action] && rt.hitPoint(rt.inside(menu, 'mnComponentsContextMenu;' + menuCommands[action]));
    return {commands, command, selected};
  }

  if (!header || !expander || components.length > 100) return null;
  const row = expander.closest('tr');
  const {record} = paletteRecord(expander);
  if (record?.isExpandingOrCollapsing === true) return {animating:true};
  const canExpand = !(Array.isArray(record?.childNodes) && record.childNodes.length === 0 && record.isLoaded?.() === false);
  const aria = expander.closest('[aria-expanded]')?.getAttribute('aria-expanded');
  let expanded;
  if (typeof record?.isExpanded === 'function') expanded = record.isExpanded() === true;
  else if (aria === 'true' || aria === 'false') expanded = aria === 'true';
  else if (row?.matches('tr.x-grid-row')) expanded = row.classList.contains('x-grid-tree-node-expanded');
  else if (components.length > 0) expanded = true;
  else return null;
  let access = null;
  const guid = vendorGuid ?? targetGuid;
  const qa = model.FVendorsQuickAccess;
  const children = qa?.FQuickAccessGroup?.childNodes;
  if (guid && typeof qa?.FFavoriteVendors?.has === 'function' && typeof qa?.FVendorStatsByGuid?.has === 'function' &&
    Array.isArray(qa.FDisplayedFreqUsed) && Array.isArray(children)) {
    access = {
      isFavorite:qa.FFavoriteVendors.has(guid),
      hasStat:qa.FVendorStatsByGuid.has(guid),
      isFrequentDisplayed:qa.FDisplayedFreqUsed.includes(guid),
      inQuickAccess:children.some(child => child?.data?.guid?.toString?.() === guid),
      rowVisible:expanded && shortcuts.some(el => paletteRecord(el).record?.data?.guid?.toString?.() === guid),
    };
  }
  let point = rt.hitPoint(component);
  if (!point && phase === 'locate' && targetGuid && selected !== null && component.scrollIntoView) {
    component.scrollIntoView({block:'center', inline:'nearest', behavior:'instant'});
    if (control(palette + component_path + ';TreeText') === component && paletteRecord(component).record === targetRecord &&
      targetRecord.data?.guid?.toString?.() === targetGuid) point = rt.hitPoint(component);
  }
  return {expanded, canExpand, components, selected, access, vendorGuid:targetGuid,
    expander:rt.hitPoint(expander), component:point};
}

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
    if (editActions.includes(action) && component_path?.startsWith('Быстрый_доступ>'))
      throw Error('Use the component path in the standard catalog when editing Quick Access');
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
  const read = phase => page.evaluate(
    '(' + readAccess + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, phase, menuCommands}) + ',' + surface + ',' + commandState + ')',
  );
  let clicked = false;
  try {
    let state = await read('quiet');
    if (!state) throw Error('Quick Access or the requested palette component is unavailable');
    let commands = {};
    if (action === 'expand' || action === 'collapse') {
      const expected = action === 'expand';
      if (state.expanded !== expected) {
        if (!state.expander) throw Error('The Quick Access expander is unavailable');
        clicked = true;
        await page.mouse.click(state.expander.x, state.expander.y);
        state = await poll(page, task.deadline, async () => {
          const next = await read('quiet');
          return next?.expanded === expected ? next : null;
        }, {label:'observed Quick Access expansion'});
      }
    } else if (component_path) {
      const open = async state => {
        if (!state?.component) throw Error('The exact palette component is not reachable');
        clicked = true;
        await page.mouse.click(state.component.x, state.component.y, {button:'right'});
        return poll(page, task.deadline, () => read('menu'), {label:'the component context menu'});
      };
      const menu = await open(state);
      commands = menu.commands;
      if (action !== 'component_commands' && commands[action] === 'available') {
        if (!menu.command) throw Error('The component command is not reachable');
        await page.mouse.click(menu.command.x, menu.command.y);
        const quiet = await poll(page, task.deadline, () => read('quiet'), {label:'settled palette'});
        const after = await open(quiet);
        commands = after.commands;
        if (commands[action] !== 'disabled' && commands[action] !== 'unavailable')
          throw Error('The palette command effect could not be verified');
        if (action === 'add_favorite' && commands.remove_favorite !== 'available' ||
          action === 'remove_favorite' && commands.add_favorite !== 'available')
          throw Error('The favorite status could not be verified');
      } else if (action !== 'component_commands') {
        await page.keyboard.press('Escape');
        await poll(page, task.deadline, () => read('quiet'), {label:'closed component context menu'});
        return receipt(task, {actionKey:task.key, status:'NOT_APPLIED', code:'CANVAS_NODES_PREFLIGHT',
          message:'The requested component command is disabled or absent'});
      }
      await page.keyboard.press('Escape');
      state = await poll(page, task.deadline, () => read('quiet'), {label:'closed component context menu'});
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

function quickAccessSurface(rt, {task, phase, menuCommands}, surface, commandState) {
  const state = surface(rt, task, {allowMenus:phase === 'menu'});
  if (!state || state.view !== 'graph') return null;
  const {control, form, overlays} = state;
  const {action, component_path} = task.parameters;
  const palette = 'colVendors_Компоненты>';
  const branch = palette + 'Быстрый_доступ';
  const expander = control(branch + ';TreeExpander');
  const header = control(branch + ';TreeText');
  const base = form.getAttribute('data-tid') + ';' + palette;
  const prefix = form.getAttribute('data-tid') + ';' + branch + '>';
  const components = rt.all('[data-tid]', form).flatMap(el => {
    const tid = el.getAttribute('data-tid');
    return tid.startsWith(prefix) && tid.endsWith(';TreeText')
      ? [{path:tid.slice(base.length, -';TreeText'.length), label:rt.text(el)}] : [];
  });
  const component = component_path && control(palette + component_path + ';TreeText');
  if (phase === 'menu') {
    if (!overlays.menus.length) return null;
    const menu = rt.one(overlays.menus, 'component context menu');
    rt.need(component, 'The requested palette row changed');
    const commands = Object.fromEntries(Object.entries(menuCommands).map(([name, item]) => {
      const el = rt.inside(menu, 'mnComponentsContextMenu;' + item);
      const cmp = rt.native(el);
      return [name, !cmp ? 'unavailable' : commandState(el, cmp)];
    }));
    rt.need(commands.add_node !== 'unavailable', 'A different context menu is visible');
    const command = menuCommands[action] && rt.hitPoint(rt.inside(menu, 'mnComponentsContextMenu;' + menuCommands[action]));
    return {commands, command};
  }

  if (!header || !expander || components.length > 100) return null;
  const row = expander.closest('tr');
  const table = row?.closest('table[data-boundview]');
  const boundView = table && globalThis.Ext?.getCmp?.(table.getAttribute('data-boundview'));
  const record = boundView?.getRecord?.(table) ?? boundView?.getRecord?.(row);
  const aria = expander.closest('[aria-expanded]')?.getAttribute('aria-expanded');
  let expanded;
  if (typeof record?.isExpanded === 'function') expanded = record.isExpanded() === true;
  else if (aria === 'true' || aria === 'false') expanded = aria === 'true';
  else if (row?.matches('tr.x-grid-row')) expanded = row.classList.contains('x-grid-tree-node-expanded');
  else if (components.length > 0) expanded = true;
  else return null;
  return {expanded, components,
    expander:rt.hitPoint(expander), component:rt.hitPoint(component)};
}

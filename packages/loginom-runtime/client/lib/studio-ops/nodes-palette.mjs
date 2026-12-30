import {canvasOperation} from './canvas-nodes-browser.mjs';
import {paletteModeMenu, paletteSettings, paletteSplitter} from './nodes-palette-controls.mjs';
import {studioObjectSchema} from './shared-browser.mjs';

const sections = {standard: 'pnlVendors', derived: 'pnlDerivedVendors', connections: 'pnlConnections'};
const fields = {standard: 'txtVendorFilterField', derived: 'txtDerivedVendorFilterField', connections: 'txtConnectionFilterField'};
const fieldActions = ['filter', 'clear', 'set_text', 'focus', 'set_mode'];
const branchActions = ['expand_branch', 'collapse_branch'];
const settingActions = {
  settings: null, expand_groups: 'mniExpandAllGroups', collapse_groups: 'mniCollapseAllGroups',
  hide_frequent: 'mniFrequentlyUsedVisibility', show_frequent: 'mniFrequentlyUsedVisibility',
};
const pathSchema = {type: 'array', minItems: 1, maxItems: 32, items: {type: 'string', maxLength: 240}};
const sectionSchema = {
  enum: Object.keys(sections),
  description: 'Required for select_section, filter/clear/set_text/focus/set_mode, expand_branch/collapse_branch, and settings; omit for inspect/show/hide/resize.',
};

export const nodesPaletteOp = canvasOperation({
  name: 'palette_panel',
  actions: ['inspect', 'show', 'hide', 'resize', 'select_section', ...fieldActions, ...branchActions, ...Object.keys(settingActions)],
  inputs: {
    section: sectionSchema,
    path: pathSchema,
    width_delta: {type: 'integer', minimum: -2000, maximum: 2000},
    mode: {enum: ['filter', 'search']},
    query: {type: 'string', minLength: 1, maxLength: 100, pattern: '^[^\\x00-\\x1f\\x7f]*$'},
  },
  prepare({action, section, query, path, mode, width_delta}) {
    const needsSection = action === 'select_section' || fieldActions.includes(action) ||
      branchActions.includes(action) || Object.hasOwn(settingActions, action);
    if (needsSection && !section) throw Error('Supply section (standard, derived, or connections) for this action');
    if (!needsSection && section) throw Error('Omit section for inspect, show, hide, and resize');
    if (Object.hasOwn(settingActions, action) && section !== 'standard') throw Error('Select the standard palette settings');
    if (branchActions.includes(action) !== Boolean(path)) throw Error('Supply an exact branch path');
    if ((action === 'resize') !== Boolean(width_delta) || width_delta === 0)
      throw Error('Supply a nonzero width_delta only when resizing');
    if ((action === 'set_mode') !== Boolean(mode) || (mode && section !== 'standard'))
      throw Error('Supply filter or search mode for the standard palette');
    if (['filter', 'set_text'].includes(action) !== (query !== undefined))
      throw Error('Supply a literal query only when filtering');
  },
  writable: false,
  description: 'Inspect or resize the active palette, select and filter its three sections, expand branches, or change standard palette settings.',
  output: {
    visible: {type: 'boolean'},
    width: {type: 'integer', minimum: 0},
    section: {enum: [...Object.keys(sections), null]},
    view: {enum: ['graph', 'table']},
    query: {type: ['string', 'null']},
    placeholder: {type: ['string', 'null']},
    focused: {type: 'boolean'},
    frequent_visible: {type: ['boolean', 'null']},
    settings: {type: 'array', items: {type: 'string'}},
    mode: {enum: ['filter', 'search', null]},
    rows: {type: 'array', maxItems: 500, items: studioObjectSchema({
      path: {type: 'array', items: {type: 'string'}},
      guid: {type: ['string', 'null']},
      leaf: {type: 'boolean'},
      expanded: {type: 'boolean'},
      loaded: {type: 'boolean'},
      visible: {type: 'boolean'},
      rendered: {type: 'boolean'},
    })},
  },
  runner: runPalettePanel,
  extras: [palettePanel, sections, fields, fieldActions, branchActions, readPaletteTree, paletteRowRecord, settingActions, paletteSettings, paletteModeMenu, paletteSplitter, paletteResizePoint],
});

async function runPalettePanel(page, task, runtime, poll, _evaluate, surface, receipt, panel, sections, fields,
  fieldActions, branchActions, readTree, rowRecord, settingActions, settingsSurface, modeMenu, splitter, resizePoint) {
  const {action, section, query, path, mode, width_delta, ...ids} = task.parameters;
  const target = action === 'clear' ? '' : query;
  const read = (apply = false) => page.evaluate(
    `(${panel})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${surface},` +
    `${JSON.stringify({sections, fields, apply, target})},${readTree},${rowRecord})`,
  );
  const readSettings = phase => page.evaluate(
    `(${settingsSurface})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${surface},` +
    `${JSON.stringify({phase, settingActions})})`,
  );
  let effect = false;
  try {
    const before = await poll(page, task.deadline, read, {label: 'the active component palette'});
    const expected = action === 'show' || (action !== 'hide' && before.visible);
    let point;
    const branchExpanded = action === 'expand_branch';
    if (action === 'select_section') {
      if (!before.visible) throw Error('Show the palette before selecting a section');
      if (before.section !== section) point = before.header;
    } else if (branchActions.includes(action)) {
      if (before.section !== section || !before.branch)
        throw Error('The requested palette branch is absent or ambiguous');
      if (before.branch.expanded !== branchExpanded) point = before.expander;
    } else if (before.visible !== expected) {
      point = before.toggle;
    }
    if (action === 'resize') {
      const resize = await page.evaluate(
        `(${resizePoint})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${surface},${splitter})`,
      );
      if (!resize) throw Error('The active palette splitter is unavailable');
      const {x, y, end} = resize;
      await page.mouse.move(x, y);
      effect = true;
      await page.mouse.down();
      try {
        await page.mouse.move(end, y, {steps: 16});
      } finally {
        await page.mouse.up();
      }
    }
    if (point === null) throw Error('The active palette control is unavailable');
    if (point) {
      effect = true;
      await page.mouse.click(point.x, point.y);
    }
    if (fieldActions.includes(action) && before.section !== section)
      throw Error('Select the requested palette section first');
    if (action === 'set_mode' && before.mode !== mode) {
      if (!before.mode || !before.modeTrigger) throw Error('The active palette mode switch is unavailable');
      const readModeMenu = seen => page.evaluate(
        `(${modeMenu})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},${surface},${JSON.stringify(seen)})`,
      );
      const seen = await readModeMenu(null);
      if (!seen) throw Error('The active palette mode options are unavailable');
      effect = true;
      await page.mouse.click(before.modeTrigger.x, before.modeTrigger.y);
      const option = await poll(page, task.deadline, () => readModeMenu(seen), {label: 'the active standard field’s mode menu'});
      await page.mouse.click(option.x, option.y);
    } else if (action === 'focus' && !before.focused) {
      if (!before.input) throw Error('The active palette input is unavailable');
      effect = true;
      await page.mouse.click(before.input.x, before.input.y);
    } else if (['filter', 'clear', 'set_text'].includes(action)) {
      if (!before.canFilter || !before.mode || (action === 'filter' && before.mode !== 'filter'))
        throw Error('The requested palette filter is not active in filter mode');
      if (before.query !== target) {
        if (action === 'clear' && !before.clearTrigger) throw Error('The active clear trigger is unavailable');
        effect = true;
        if (action === 'clear') await page.mouse.click(before.clearTrigger.x, before.clearTrigger.y);
        else await read(true);
      }
    }
    let menuState = {frequent_visible: null, settings: []};
    const frequentExpected = action === 'show_frequent' ? true : action === 'hide_frequent' ? false : null;
    if (Object.hasOwn(settingActions, action)) {
      if (before.section !== 'standard') throw Error('Open the standard palette before changing its settings');
      const trigger = await readSettings('trigger');
      if (!trigger) throw Error('The active palette settings button is unavailable');
      effect = true;
      await page.mouse.click(trigger.x, trigger.y);
      menuState = await poll(page, task.deadline, () => readSettings('menu'), {label: 'the owned palette settings menu'});
      if (settingActions[action] && (frequentExpected === null || menuState.frequent_visible !== frequentExpected)) {
        if (!menuState.command) throw Error('The palette setting is unavailable');
        await page.mouse.click(menuState.command.x, menuState.command.y);
      }
      menuState = await poll(page, task.deadline, () => readSettings('finish'), {label: 'the applied palette settings'});
    }

    let previous = null;
    let stableSince;
    const output = await poll(page, task.deadline, async () => {
      const current = await read();
      if (!current) {
        previous = null;
        return null;
      }
      const filterReady = action !== 'filter' || (current.query === target && current.mode === 'filter' &&
        (!target || current.rows.every(row => !row.leaf || !row.visible ||
          row.path.at(-1).toLowerCase().includes(target.toLowerCase()))));
      const widthReady = action !== 'resize' || Math.sign(current.width - before.width) === Math.sign(width_delta);
      const fieldReady = action === 'set_mode' ? current?.mode === mode :
        action === 'focus' ? current?.focused :
          !['clear', 'set_text'].includes(action) || current?.query === target;
      const branchReady = !branchActions.includes(action) || (current?.branch?.expanded === branchExpanded &&
        (!branchExpanded || current.branch.loaded));
      const groups = current?.rows.filter(row => row.path.length === 1 && !row.leaf) ?? [];
      const groupsReady = action === 'expand_groups' ? groups.length > 0 && groups.every(row => row.expanded) :
        action !== 'collapse_groups' || (groups.length > 0 && groups.every(row => !row.expanded ||
          row.path[0] === 'Быстрый доступ' && !current.rows.some(child => child.path.length > 1 && child.path[0] === row.path[0])));
      if (!widthReady || !fieldReady || !groupsReady || !branchReady || current?.visible !== expected || (section && current.section !== section) || !filterReady) {
        previous = null;
        return null;
      }
      const {toggle, header, canFilter, expander, branch, modeTrigger, input, clearTrigger, ...result} = current;
      const stamp = JSON.stringify(result);
      if (stamp !== previous) stableSince = Date.now();
      previous = stamp;
      return Date.now() - stableSince >= (result.section ? 400 : 1) ? result : null;
    }, {label: 'the confirmed palette state'});
    return receipt(task, {actionKey: task.key, status: 'SUCCEEDED', effectPossible: effect, output: {...ids, ...output, frequent_visible: menuState.frequent_visible, settings: menuState.settings}});
  } catch (error) {
    return receipt(task, {
      actionKey: task.key, status: effect ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: effect,
      cleanupComplete: !effect, code: effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message: String(error.message).slice(0, 240),
    });
  }
}

function paletteResizePoint(rt, task, surface, splitter) {
  const state = surface(rt, task);
  if (!state) return null;
  const drag = splitter(rt, task, () => state);
  if (!drag || state.view !== 'graph' || task.parameters.width_delta < 0) return drag;
  // Keep the workflow button out of the toolbar overflow.
  const minWidth = Math.max(220, Number(rt.native(state.canvas)?.minWidth) || 0);
  const maxDelta = state.canvas.getBoundingClientRect().width - minWidth;
  const end = Math.min(drag.end, drag.x + maxDelta);
  return end - drag.x >= 4 ? {...drag, end} : null;
}

async function palettePanel(rt, task, surface, {sections, fields, apply, target: value}, readTree, rowRecord) {
  const state = surface(rt, task);
  if (!state) return null;
  const button = state.control('btnShowVendors');
  const ownedElement = (root, name) => {
    const tid = task.workflowRef.prefix + ';ModelForm;' + name;
    return rt.one([...root.querySelectorAll(`[data-tid=${JSON.stringify(tid)}]`)], tid);
  };
  const panel = ownedElement(state.form, 'pnlVendorsAccordeon');
  if (!rt.native(button) || !rt.native(panel)) return null;
  // Studio keeps the hidden accordion mounted with nonzero width.
  const visible = rt.visible(panel);
  const bounds = panel.getBoundingClientRect();
  if (visible && (bounds.width <= 0 || bounds.height <= 0)) return null;
  const width = visible ? Math.round(bounds.width) : 0;
  const panels = visible ? Object.entries(sections).map(([name, tree]) => {
    const container = ownedElement(panel, tree + 'Container');
    const section = rt.native(container);
    return {
      name, tree: state.control(tree), header: state.control(tree + 'Container;p.h'),
      body: section?.body?.dom, collapsed: section?.collapsed, container,
    };
  }) : [];
  const visibleBodies = panels.filter(({body}) => rt.visible(body) && body.getBoundingClientRect().height > 0);
  const visibleTrees = panels.filter(({tree}) => tree && panel.contains(tree));
  const current = visibleBodies[0];
  if (visible && (panels.some(({container, body}) => !body || !container.contains(body)) ||
      visibleBodies.length !== 1 || visibleTrees.length !== 1 || visibleTrees[0] !== current ||
      current.collapsed !== false || !current.body.contains(current.tree)))
    return null;
  const target = panels.find(({name}) => name === task.parameters.section);
  const fieldElement = current && state.control(fields[current.name]);
  const field = rt.native(fieldElement);
  const canFilter = Boolean(field && panel.contains(fieldElement) && !field.disabled && !field.readOnly &&
    typeof field.setValue === 'function');
  const mode = !field ? null : current.name !== 'standard' ? 'filter' :
    ['filter', 'search'].find(name => fieldElement.classList.contains('bg-filterfield-' + name + '-before') ||
      rt.all('.bg-filterfield-' + name + '-before', fieldElement).length) ?? null;
  const input = fieldElement && rt.one(rt.all('input', fieldElement), 'palette field input');
  const box = fieldElement?.getBoundingClientRect();
  const modeTrigger = current?.name === 'standard' && mode && box
    ? {x: box.x + 15, y: box.y + box.height / 2} : null;
  const modeHit = modeTrigger && document.elementFromPoint(modeTrigger.x, modeTrigger.y);
  if (apply) {
    rt.need(current?.name === task.parameters.section && canFilter &&
      (task.parameters.action !== 'filter' || mode === 'filter'), 'The palette filter changed');
    field.setValue(value);
    return null;
  }
  const query = field?.getValue?.() ?? null;
  const view = current && (rt.native(current.tree)?.getView?.() ?? rt.native(state.control(sections[current.name] + ';tree')));
  const items = current ? await readTree(rt, current.tree, view, rowRecord, current.name) : [];
  if (!items) return null;
  const path = task.parameters.path && JSON.stringify(task.parameters.path);
  const targetBranch = path && rt.one(items.filter(({row}) => !row.leaf && JSON.stringify(row.path) === path), 'palette branch');
  const expander = targetBranch && rt.one(rt.all('[data-tid]', current.tree)
    .filter(element => element.getAttribute('data-tid').endsWith(';TreeExpander') && rowRecord(view, element) === targetBranch.record), 'palette branch expander');
  return {
    visible, width, section: current?.name ?? null, view: state.view, query, mode, rows: items.map(({row}) => row), canFilter,
    focused: Boolean(input && document.activeElement === input), placeholder: input?.getAttribute('placeholder') ?? null,
    modeTrigger: modeHit && fieldElement.contains(modeHit) ? modeTrigger : null,
    input: canFilter ? rt.hitPoint(input) : null,
    clearTrigger: current && rt.hitPoint(state.control(fields[current.name] + ';trg_ClearFilterTrigger')),
    branch: targetBranch?.row ?? null, expander: rt.hitPoint(expander),
    toggle: rt.hitPoint(button),
    header: target?.header && panel.contains(target.header) ? rt.hitPoint(target.header) : null,
  };
}

export function paletteRowRecord(view, element) {
  const row = element.closest('tr');
  const table = row?.closest('table[data-boundview]');
  return (table && view?.getRecord?.(table)) ?? (row ? view?.getRecord?.(row) : null);
}

export function readPaletteTree(rt, tree, view, rowRecord, section) {
  const store = rt.native(tree)?.getStore?.();
  const root = store?.getRoot?.();
  if (!Array.isArray(root?.childNodes) || store.isLoading?.() || root.isLoading?.() || root.data?.loading)
    return null;
  const rendered = new Set(rt.all('[data-tid]', tree)
    .filter(element => element.getAttribute('data-tid').endsWith(';TreeText'))
    .map(element => rowRecord(view, element)));
  const items = [];
  const visit = (record, parents) => {
    const data = record.data;
    if (!data || record.isExpandingOrCollapsing || record.isLoading?.() || data.loading) return false;
    const path = [...parents, String(data.text ?? '')];
    rt.need(items.length < 500 && path.length <= 32, 'The palette tree exceeds the inspection limit');
    const leaf = (record.isLeaf?.() ?? data.leaf) === true;
    items.push({record, row: {
      path, guid: section ? null : (data.vendorGuid ?? data.guid)?.toString() ?? null, leaf,
      expanded: (record.isExpanded?.() ?? data.expanded) === true,
      loaded: leaf || (record.isLoaded?.() ?? data.loaded) === true,
      visible: data.visible !== false, rendered: rendered.has(record),
    }});
    return (record.childNodes ?? []).every(child => visit(child, path));
  };
  if (!root.childNodes.every(record => visit(record, []))) return null;
  if (!section) return items;
  return Promise.all(items.map(async ({record, row}) => {
    const data = record.data;
    let guid;
    if (section === 'connections') {
      const node = await (data.modelNode ?? data.node ?? data.Node ?? data.Data);
      guid = (await node?.Guid) ?? (await data.guid) ?? (await data.Guid) ?? (await data.connectionGuid);
    } else {
      guid = await data.vendorGuid;
      if (section === 'derived' && guid == null) {
        const definition = await data.Data;
        guid = (await definition?.VendorGuid) ?? (await definition?.Guid);
      }
      guid ??= await data.guid;
    }
    row.guid = guid?.toString() ?? null;
  })).then(() => rt.visible(tree) && store.getRoot() === root && !store.isLoading?.() ? items : null);
}

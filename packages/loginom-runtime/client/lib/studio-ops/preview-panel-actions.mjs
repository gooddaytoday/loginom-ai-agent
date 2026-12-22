export function previewPanelWireBytes(receipt) {
  const serialized = JSON.stringify(receipt);
  const wire = JSON.stringify({content: [{type: 'text', text: serialized}], structuredContent: receipt});
  let bytes = 1000;
  for (const char of wire) {
    const code = char.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export async function runPreviewPanel(page, task, runtime, poll, evaluate, surface, makeReceipt, wireBytes, budget) {
  const p = task.parameters;
  const targetIds = p.node_ids ?? (p.node_id ? [p.node_id] : []);
  const receipt = patch => makeReceipt(task, {actionKey: 'preview.panel', ...patch});
  const read = (command, arg) => evaluate(page, task, runtime, surface, {command, arg, p, operationId: task.operationId});
  const until = task.deadline - 2000;
  let changed = false, menuAttempted = false, openedMenuFor = null;
  const click = async (point, {button, double = false} = {}) => {
    if (!point) throw Error('PREVIEW_PANEL_CONTROL_UNAVAILABLE');
    if (double) await page.mouse.dblclick(point.x, point.y);
    else await page.mouse.click(point.x, point.y, button ? {button} : undefined);
  };
  const change = async point => {
    if (!point) throw Error('PREVIEW_PANEL_CONTROL_UNAVAILABLE');
    changed = true;
    await click(point);
  };
  const press = async key => {
    changed = true;
    await page.keyboard.press(key);
  };
  const observe = (accept = () => true) => {
    let previous;
    return poll(page, until, async () => {
      const current = await read('snapshot');
      if (!current || !accept(current)) {
        previous = null;
        return null;
      }
      const signature = JSON.stringify(current);
      if (previous === signature) return current.output;
      previous = signature;
      return null;
    }, {label: 'Quick Preview'});
  };
  const selectedIs = (actual, expected) => actual.length === expected.length && expected.every(id => actual.includes(id));
  const hasPortTarget = p.node_id && (p.port_kind || p.port_index !== undefined);
  const selectedPortIs = ({output, selected_port}, guid) =>
    selected_port === guid && selectedIs(output.selected_canvas_nodes, [p.node_id]);
  const activePortIs = (output, guid) => output.active_port_guid === guid && output.active_node_id === p.node_id;
  const port = async preview => {
    const target = {port: true, preview};
    const before = await read('target', target);
    await page.mouse.move(before.x, before.y);
    const after = await read('target', target);
    if (before.guid !== after.guid) throw Error('PREVIEW_PANEL_PORT_CHANGED');
    return after;
  };
  const openMenu = async target => {
    openedMenuFor = target.guid;
    menuAttempted = true;
    await click(target, {button: 'right'});
    return poll(page, until, () => read('read_menu', openedMenuFor), {label: 'Quick Preview port menu'});
  };
  const closeMenu = async () => {
    if (!menuAttempted) return;
    if (await read('dismiss_menu', openedMenuFor)) await page.keyboard.press('Escape');
    await poll(page, task.deadline, async () => !await read('menu_open'), {label: 'Quick Preview menu dismissal'});
    menuAttempted = false;
  };
  const select = async preview => {
    if (hasPortTarget) {
      const point = await port(preview);
      await change(point);
      await observe(s => selectedPortIs(s, point.guid) || activePortIs(s.output, point.guid));
      return point;
    }
    const targets = targetIds.length ? targetIds : [null];
    // Resolve all requested nodes before the first selection click.
    for (const node of targets) await read('target', {node, preview});
    const firstTarget = await read('target', {node: targets[0], preview});
    await change(firstTarget);
    for (const node of targets.slice(1)) {
      const point = await read('target', {node, preview});
      await page.keyboard.down('Control');
      try { await change(point); }
      finally { await page.keyboard.up('Control'); }
    }
    await observe(s => selectedIs(s.output.selected_canvas_nodes, targetIds));
    return firstTarget;
  };
  const key = async (name, focus) => {
    const target = await read('keyboard', {key: name, focus});
    if (target.point) {
      await change(target.point);
      await read('keyboard', {key: name, focus: 'selected_cell'});
    }
    await press(name);
    return target;
  };

  async function open(before) {
    if (p.trigger === 'splitter') {
      await read('check_open_target');
      if (before.placement === 'docked_bottom') return before;
      await change(await read('splitter'));
      return observe(s => s.output.placement === 'docked_bottom');
    }
    if (p.trigger === 'f3') {
      let checked = await read('check_open_target');
      const hasTarget = p.node_ids !== undefined || p.node_id || p.keep_selection === false;
      if (hasTarget && !p.keep_focus && (before.placement === 'window' || before.placement === 'maximized')) {
        before = await place(before, 'close');
        if (hasPortTarget) checked = await read('check_open_target');
      }
      const alreadySelected = !before.visible && hasPortTarget && checked.port_selected;
      const guid = alreadySelected ? checked.port_guid : hasTarget ? (await select(true)).guid : null;
      const expectedNodes = !guid && !p.keep_focus ? targetIds : [];
      await key('F3', p.keep_focus ? 'inside' : 'canvas');
      return observe(({output}) => {
        if (!output.visible || (guid && !activePortIs(output, guid))) return false;
        if (p.keep_focus) return output.placement === before.placement && output.active_port_guid === before.active_port_guid;
        if (expectedNodes.length === 0) return true;
        if (expectedNodes.length === 1) return output.active_node_id === expectedNodes[0];
        return output.selected_canvas_nodes.length === 1
          && expectedNodes.includes(output.active_node_id)
          && output.active_node_id === output.selected_canvas_nodes[0];
      });
    }
    const candidate = await read('target', {port: true, preview: true, probe: true});
    if (candidate.covered) {
      if (before.active_port_guid === candidate.guid) return before;
      await place(before, 'close');
    }
    const target = await port(true);
    if (target.guid !== candidate.guid) throw Error('PREVIEW_PANEL_PORT_CHANGED');
    if (p.trigger === 'port_menu') {
      const menu = await openMenu(target);
      if (!menu.items.some(item => item.tid === 'mn;mniShowDataPreview' && !item.disabled)) {
        throw Error('PREVIEW_PANEL_MENU_UNAVAILABLE');
      }
      changed = true;
      await read('invoke_menu', openedMenuFor);
      await poll(page, until, async () => !await read('menu_open'), {label: 'Invoked Quick Preview menu'});
      menuAttempted = false;
    } else {
      changed = true;
      await click(target, {double: true});
    }
    return observe(s => s.output.active_port_guid === target.guid && s.output.active_node_id === p.node_id);
  }

  async function place(before, command = p.placement) {
    const expected = {dock_bottom: 'docked_bottom', maximize: 'maximized', restore: 'window', close: 'closed',
      collapse_splitter: 'closed', backdrop_click: 'closed'};
    if (!before.visible) throw Error('PREVIEW_PANEL_NOT_OPEN');
    if (expected[command] === before.placement) return before;
    if (command === 'escape') {
      const focus = await key('Escape', p.focus_target);
      if (before.placement !== 'docked_bottom') return observe(s => !s.output.visible);
      if (focus.focusKind === 'cell' || p.focus_target === 'cell') {
        return observe(s => !s.output.visible && s.output.panel_collapsed);
      }
      if (['search', 'row_number'].includes(focus.focusKind)) {
        const after = await observe(s => s.output.placement === 'docked_bottom'
          && s.output.active_port_guid === before.active_port_guid);
        if (await read('input_value') !== focus.inputValue) throw Error('PREVIEW_PANEL_INPUT_CHANGED');
        return after;
      }
      return observe();
    }
    if (command === 'collapse_splitter' && before.placement !== 'docked_bottom') throw Error('PREVIEW_PANEL_NOT_DOCKED');
    await change(await read(command === 'collapse_splitter' ? 'splitter' : command));
    return observe(({output}) => output.placement === expected[command]
      && (command !== 'collapse_splitter' || output.panel_collapsed)
      && (command !== 'backdrop_click' || selectedIs(output.selected_canvas_nodes, before.selected_canvas_nodes))
      && (!output.visible || output.active_port_guid === before.active_port_guid));
  }

  try {
    if (task.verifyOnly) {
      const proof = await read('verify');
      if (!proof) throw Error('PREVIEW_PANEL_UNCONFIRMED');
      return receipt({status: 'SUCCEEDED', output: proof});
    }
    const before = await observe();
    let output = before;
    if (p.action === 'inspect_port_menu') {
      const menu = await openMenu(await port(false));
      await closeMenu();
      output = {...await observe(), menu};
    }
    if (p.action === 'open') output = await open(before);
    if (p.action === 'set_placement') {
      if (p.placement === 'dock_bottom') await read('check_active_target');
      output = await place(before);
    }
    if (p.action === 'select_tab') {
      await read('check_active_target');
      if (!before.visible) throw Error('PREVIEW_PANEL_NOT_OPEN');
      const tab = await read('tab');
      if (!tab.active) {
        await change(tab.point);
        output = await observe(s => s.output.tabs[tab.index]?.active
          && s.output.active_port_guid !== before.active_port_guid
          && s.output.active_node_id === before.active_node_id);
      }
    }
    if (p.action === 'select_canvas') {
      const target = p.node_ids !== undefined || p.node_id ? await select(false) : null;
      const guid = target?.guid;
      if (p.toggle_inspector) await change(await read('inspector'));
      output = await observe(({output, selected_port}) => {
        if (p.toggle_inspector && output.inspector_visible === before.inspector_visible) return false;
        if (p.node_ids !== undefined && !selectedIs(output.selected_canvas_nodes, targetIds)) return false;
        if (before.placement !== 'docked_bottom' || !target) {
          return !guid || selectedPortIs({output, selected_port}, guid) || activePortIs(output, guid);
        }
        if (guid) return activePortIs(output, guid);
        if (targetIds.length === 1 && target.hasOutputs) return output.active_node_id === targetIds[0];
        return output.state === 'no_selection';
      });
    }
    const result = receipt({status: 'SUCCEEDED', output});
    if (wireBytes(result) > budget) throw Error('PREVIEW_PANEL_BUDGET');
    await poll(page, task.deadline, () => read('record', {output}), {label: 'Quick Preview readback'});
    return result;
  } catch (error) {
    let cleanup = true;
    try { await closeMenu(); }
    catch { cleanup = false; }
    const uncertain = changed || !cleanup || task.verifyOnly;
    const message = String(error.message);
    const code = uncertain ? 'PREVIEW_PANEL_UNCONFIRMED'
      : message.match(/\b(?:PREVIEW_PANEL_[A-Z_]+|SCENARIO_EXPORT_PREVIEW_FORBIDDEN)\b/)?.[0]
        ?? 'PREVIEW_PANEL_UNAVAILABLE';
    return receipt({status: uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED', code, effectPossible: uncertain,
      cleanupComplete: !uncertain});
  }
}

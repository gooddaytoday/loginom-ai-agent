import { STUDIO_ID_SCHEMA } from './shared-browser.mjs';

export const portWizardIdentity = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, node_id: STUDIO_ID_SCHEMA, port_id: STUDIO_ID_SCHEMA,
};

export function validatePortWizardReceipt({ parameters }, outcome) {
  if (outcome.status !== 'SUCCEEDED') return;
  if ([...Object.keys(portWizardIdentity), 'mode'].some(key => outcome.output[key] !== parameters[key]))
    throw Error('The confirmed port wizard has a different target');
  if (parameters.mode === 'check_filter_selection'
    && JSON.stringify(outcome.output.filtered_selection?.visible) !== JSON.stringify(parameters.expected_visible))
    throw Error('The confirmed filter differs from the requested visible rows');
}

export async function runColumns(page, task, runtime, poll, evaluate, surface, receipt, actionKey, moveTree, filterSelection, treeAddition, treeSurface) {
  const { parameters } = task;
  // Reserve time to cancel the owned dialog and close the wizard after a work timeout.
  let deadline = task.deadline - 5000;
  const tree = typeof moveTree === 'function';
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw Error('The port wizard time budget expired');
    return ms;
  };
  const observe = async (step, detail) => {
    remaining();
    const payload = { operationId: task.operationId, parameters, step, detail };
    const result = await (tree
      ? page.evaluate(`(${surface})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(payload)},${treeSurface})`)
      : evaluate(page, task, runtime, surface, payload));
    remaining();
    return result;
  };
  const wait = (step, detail) => {
    const until = step === 'hover_link' ? Math.min(deadline, Date.now() + 4000) : deadline;
    return poll(page, until, () => observe(step, detail), { label: 'owned port wizard' });
  };
  const click = async (step, detail) => {
    const { x, y, clickCount = 1 } = await wait(step, detail);
    remaining();
    await page.mouse.click(x, y, { clickCount });
  };
  const ensureLinks = async () => {
    if (await wait('current_view') === 'links') return;
    await click('switch_view', 'links');
    await wait('view_is', 'links');
  };
  let open = false;
  let reopenRefused = false;
  let commitPending = false;
  let closePending = false;
  let effectPossible = false;
  let editPending = false;
  let createConfirmPending = false;
  let jsonPending = false;
  let verified;
  let filteredSelection;
  let failure;
  const enter = async step => {
    const point = await wait(step).catch(error => {
      // A graph or port verification failure leaves the result unconfirmed.
      reopenRefused = step === 'reopen' && Date.now() < deadline;
      throw error;
    });
    if (step === 'reopen') {
      const room = Math.max(0, task.deadline - Date.now());
      const reserve = Math.min(5000, Math.max(1000, Math.floor(room / 2)));
      deadline = task.deadline - reserve;
    }
    remaining();
    open = true;
    await page.mouse.click(point.x, point.y, { clickCount: 2 });
    return wait('read');
  };
  const leave = async () => {
    deadline = task.deadline;
    const point = await wait('close');
    if (point === 'graph') {
      open = false;
      return;
    }
    closePending = true;
    await page.mouse.click(point.x, point.y);
    if (await wait('closed') === 'confirm') {
      await click('confirm_close');
      await wait('graph');
    }
    open = false;
    closePending = false;
  };
  const canonical = value => JSON.stringify(value, (key, entry) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
      : entry);
  const same = (left, right) => canonical(left) === canonical(right);
  // Match readCompleteStoreRows and the columns receipt schema.
  const maxColumns = 200;

  try {
    const before = await enter('open');
    verified = before;
    if (parameters.mode === 'check_views') {
      const first = await wait('current_view');
      const other = first === 'table' ? 'links' : 'table';
      await click('switch_view', other);
      await wait('view_is', other);
      if (!same(await wait('read'), before)) throw Error('The alternate view has different assignments');
      await click('switch_view', first);
      await wait('view_is', first);
      if (!same(await wait('read'), before)) throw Error('The original view has different assignments');
    }
    if (parameters.mode === 'check_filter_selection') {
      const until = predicate => poll(page, Math.min(deadline, Date.now() + 4000), predicate,
        { label: 'visible columns and native selection' });
      filteredSelection = await filterSelection(page, task, before, { wait, observe, click, same, until });
      if (!same(await wait('read'), before)) throw Error('Filtering changed the mapping');
    }
    if (parameters.disposition) {
      let draft;
      if (parameters.mode === 'replace_tree_from_json') {
        const structure = rows => rows.map(({ name, label, parent, type, array, container }) =>
          ({ name, label, parent, type, array, container }));
        const unpaired = rows => rows.every(row => row.connected_to_index === undefined && !row.source_name);
        if (!same(before, parameters.expected) || before.auto_sync !== false
          || !unpaired(before.source) || !unpaired(before.target))
          throw Error('Replacing the tree requires the current unpaired schemas and disabled autosync');
        const menu = await wait('json_open', before);
        jsonPending = true;
        await page.mouse.click(menu.x, menu.y);
        await click('json_choose');
        await click('json_text_tab');
        const selector = await wait('json_input');
        await page.locator(selector).fill(parameters.json, { timeout: remaining() });
        await click('json_apply');
        draft = await wait('imported_tree', before);
        jsonPending = false;
        if (draft.auto_sync !== false || !same(draft.source, before.source)
          || !unpaired(draft.target) || !same(structure(draft.target), parameters.expected_target))
          throw Error('The imported JSON tree differs from the requested replacement');
      } else if (parameters.mode === 'add_tree_node') {
        const compare = treeAddition(before, parameters);
        await click('select_tree_node', before);
        const point = await wait('add_tree_node', before);
        editPending = true;
        await page.mouse.click(point.x, point.y);
        for (const flag of ['container', 'array']) {
          if (await wait('tree_editor_flag', flag) !== (parameters.new_node[flag] ? 'on' : 'off'))
            await click('tree_editor_toggle', flag);
        }
        for (const [step, value] of [['tree_editor_name', parameters.new_node.name], ['tree_editor_label', parameters.new_node.label]]) {
          const selector = await wait(step);
          await page.locator(selector).fill(value, { timeout: remaining() });
        }
        await click('tree_editor_apply');
        draft = await poll(page, deadline, async () => {
          const after = await observe('read');
          return same(compare(after), before) ? after : null;
        }, { label: 'exactly one new tree node' });
      } else if (parameters.mode === 'move_tree_node') {
        draft = moveTree(before, parameters.node_path, parameters.direction);
        await click('select_tree_node', before);
        await click('move_tree_node', before);
      } else if (parameters.mode === 'set_label') {
        const field = before.target.find(row => row.name === parameters.field);
        if (!field) throw Error('The technical field name is unavailable');
        draft = { ...before, target: before.target.map(row =>
          row === field ? { ...row, label: parameters.label } : row) };
        if (!same(before, draft)) {
          await click('select', before);
          const point = await wait('edit', before);
          editPending = true;
          await page.mouse.click(point.x, point.y);
          const selector = await wait('editor_input');
          await page.locator(selector).fill(parameters.label, { timeout: remaining() });
          await click('edit_apply');
        }
      } else if (parameters.mode === 'add_field' || parameters.mode === 'clone_field') {
        if (before.target.length + 1 > maxColumns) throw Error('The target would exceed 200 fields');
        const definition = parameters.new_field;
        if (before.target.some(row => row.name.toUpperCase() === definition.name.toUpperCase()))
          throw Error('The new target field name is already in use');
        if (parameters.mode === 'clone_field') await click('select', before);
        const point = await wait(parameters.mode, before);
        editPending = true;
        await page.mouse.click(point.x, point.y);
        for (const [step, value] of [['editor_name', definition.name], ['editor_input', definition.label]]) {
          const selector = await wait(step);
          await page.locator(selector).fill(value, { timeout: remaining() });
        }
        await click('edit_apply');
        draft = await poll(page, deadline, async () => {
          const after = await observe('read');
          const added = after?.target.find(row => row.name === definition.name);
          if (!added || added.connected_to !== null
            || Object.keys(definition).some(key => definition[key] !== added[key])) return null;
          return same({ ...after, target: after.target.filter(row => row !== added) }, before) ? after : null;
        }, { label: 'one new field and unchanged existing pairs' });
      } else if (parameters.mode === 'move_field') {
        const index = before.target.findIndex(row => row.name === parameters.field);
        const destination = index + (parameters.direction === 'up' ? -1 : 1);
        if (index < 0 || !before.target[destination]) throw Error('There is no adjacent field in the requested direction');
        const target = before.target.slice();
        [target[index], target[destination]] = [target[destination], target[index]];
        draft = { ...before, target };
        await click('select', before);
        await click('move_field', before);
      } else if (parameters.mode === 'delete_field') {
        const field = before.target.find(row => row.name === parameters.field);
        if (!same(before, parameters.expected) || !field || typeof before.auto_sync !== 'boolean')
          throw Error('Deletion requires the current mapping, autosync state and a named target field');
        draft = { ...before, target: before.target.filter(row => row !== field), auto_sync: false,
          source: before.source.map(row => row.connected_to === field.name ? { ...row, connected_to: null } : row) };
        await ensureLinks();
        await click('select', before);
        await wait('delete_field', before);
        await page.keyboard.press('Delete');
      } else if (parameters.mode === 'create_output' || parameters.mode === 'create_all_outputs') {
        const all = parameters.mode === 'create_all_outputs';
        if (all && !same(before, parameters.expected)) throw Error('Creation requires the current mapping snapshot');
        const inputs = before.source.filter(row => all ? row.connected_to === null : row.name === parameters.field);
        if (!inputs.length || inputs.some(input => input.connected_to !== null
          || before.target.some(row => row.name === input.name))) throw Error('Expected unpaired sources with unused names');
        if ((!all || parameters.disposition === 'apply') && before.target.length + inputs.length > maxColumns)
          throw Error('The target would exceed 200 fields');
        const names = new Set(inputs.map(input => input.name));
        await ensureLinks();
        if (all) {
          const point = await wait('create_all_outputs', before);
          createConfirmPending = true;
          await page.mouse.click(point.x, point.y);
          await click(parameters.disposition === 'apply' ? 'create_all_yes' : 'create_all_no');
          createConfirmPending = false;
        } else {
          await click('select_source', before);
          await click('create_output', before);
        }
        if (all && parameters.disposition === 'cancel') {
          draft = await wait('read');
          if (!same(draft, before)) throw Error('The declined creation changed the mapping');
        } else {
          draft = await poll(page, deadline, async () => {
            const after = await observe('read');
            if (after?.target.length !== before.target.length + inputs.length) return null;
            const additions = after.target.slice(before.target.length);
            if (inputs.some(input => !additions.some(row => row.name === input.name
              && row.type === input.type && row.connected_to === input.name))) return null;
            const source = before.source.map(row => names.has(row.name) ? { ...row, connected_to: row.name } : row);
            return same(after, { ...before, source, target: [...before.target, ...additions] }) ? after : null;
          }, { label: 'new outputs paired to the requested sources' });
        }
      } else if (parameters.mode === 'link_fields' || parameters.mode === 'retarget_fields') {
        const retarget = parameters.mode === 'retarget_fields';
        const previous = retarget ? parameters.previous_field : null;
        const input = before.source.find(row => row.name === parameters.source_field);
        const output = before.target.find(row => row.name === parameters.field);
        if (!input || input.connected_to !== previous || !output || output.connected_to !== null)
          throw Error('The original pair or free destination does not match the request');
        draft = { ...before,
          source: before.source.map(row => row === input ? { ...row, connected_to: output.name } : row),
          target: before.target.map(row => {
            if (row === output) return { ...row, connected_to: input.name };
            return row.name === previous ? { ...row, connected_to: null } : row;
          }) };
        await ensureLinks();
        const start = retarget ? 'drag_endpoint' : 'drag_fields';
        let points = retarget ? await observe(start, before) : null;
        if (!points) {
          if (retarget) await click('hover_link', before);
          points = await wait(start, before);
        }
        await page.mouse.move(points.from.x, points.from.y);
        if (!same(points, await wait(start, before))) throw Error('The mapping drag origin changed');
        let dropReady = false;
        try {
          await page.mouse.down();
          await page.mouse.move(points.to.x, points.to.y, { steps: 12 });
          dropReady = same(points.to, await wait('drop_fields', before));
          if (!dropReady) throw Error('The destination moved before release');
        } finally {
          if (!dropReady) await page.mouse.move(points.from.x, points.from.y);
          await page.mouse.up();
        }
      } else if (parameters.mode === 'resort_links') {
        const byName = new Map(before.target.map(row => [row.name, row]));
        const target = before.source.filter(row => row.connected_to !== null).map(row => byName.get(row.connected_to));
        if (target.length !== before.target.length) throw Error('Every target must be paired before resorting');
        draft = { ...before, target };
        if (!same(before, draft)) {
          await ensureLinks();
          await click('resort_links', before);
        }
      } else if (parameters.mode === 'clear_links') {
        if (before.auto_sync !== false || !same(before, parameters.expected))
          throw Error('Clearing requires the current schemas, links and disabled autosync');
        const clear = rows => rows.map(row => ({ ...row, connected_to: null }));
        draft = { ...before, source: clear(before.source), target: clear(before.target) };
        if (!same(before, draft)) await click('clear_links', before);
      } else if (parameters.mode === 'auto_link') {
        const float = 3, integer = 4, variant = 6;
        const sameText = (left, right) => left.toUpperCase() === right.toUpperCase()
          || left.toLowerCase() === right.toLowerCase();
        const compatible = (source, target) => source.type === target.type || target.type === variant
          || (source.type === integer && target.type === float);
        const pairError = 'Automatic linking may create a non-exact or ambiguous field pair';
        const freeSources = before.source.filter(row => row.connected_to === null);
        const freeTargets = before.target.filter(row => row.connected_to === null);
        const exactNames = new Set();
        for (const source of freeSources) {
          for (const target of freeTargets) {
            if (!compatible(source, target) || !sameText(source.name, target.name)) continue;
            if (source.name !== target.name || source.type !== target.type) throw Error(pairError);
            exactNames.add(source.name);
          }
        }
        const remainingSources = freeSources.filter(row => !exactNames.has(row.name));
        const remainingTargets = freeTargets.filter(row => !exactNames.has(row.name));
        if (remainingSources.some(source => remainingTargets.some(target =>
          compatible(source, target) && sameText(source.label, target.label)))) throw Error(pairError);
        const pair = rows => rows.map(row => exactNames.has(row.name) ? { ...row, connected_to: row.name } : row);
        draft = { ...before, source: pair(before.source), target: pair(before.target) };
        if (!same(before, draft)) await click('auto_link', before);
      } else {
        if (typeof before.auto_sync !== 'boolean') throw Error('Autosync is unavailable on this input');
        draft = { ...before, auto_sync: parameters.enabled };
        if (!same(before, draft)) await click('toggle_sync', before);
      }
      const changed = !same(before, draft);
      if (changed || parameters.mode === 'replace_tree_from_json') {
        await poll(page, deadline, async () =>
          same(await observe('read'), draft), { label: 'exact draft column mapping' });
        editPending = false;
        if (changed && parameters.disposition === 'apply') {
          const done = await wait('done', draft);
          effectPossible = true;
          commitPending = true;
          await page.mouse.click(done.x, done.y);
          deadline = task.deadline;
          await wait('graph');
          open = false;
          commitPending = false;
          verified = draft;
        } else {
          await leave();
        }
        // Both close paths switch to the full deadline before confirming the graph.
        const reopened = await enter('reopen');
        if (!same(reopened, verified)) {
          effectPossible = true;
          throw Error('The reopened column mapping differs from the expected mapping');
        }
      }
    }
  } catch (error) {
    failure = error;
  }
  deadline = task.deadline;
  if (open && !commitPending && !closePending) {
    try {
      if (jsonPending && await observe('json_cancel')) await click('json_cancel');
      if (jsonPending && await observe('json_menu_open')) await page.keyboard.press('Escape');
      if (createConfirmPending && await observe('create_all_no')) await click('create_all_no');
      const editorCancel = tree ? 'tree_editor_cancel' : 'editor_cancel';
      if (editPending && await observe(editorCancel)) await click(editorCancel);
      await leave();
    } catch (error) {
      failure ??= error;
    }
  }
  const cleanupComplete = !open;
  if (cleanupComplete) await observe('release').catch(() => undefined);
  const unconfirmed = !cleanupComplete || effectPossible || reopenRefused;
  if (failure) return receipt(task, {
    actionKey, status: unconfirmed ? 'AMBIGUOUS' : 'NOT_APPLIED', cleanupComplete, effectPossible,
    code: (tree ? 'CANVAS_TREE_' : 'CANVAS_COLUMNS_') + (unconfirmed ? 'UNCONFIRMED' : 'UNAVAILABLE'),
    message: 'Studio did not confirm the requested input wizard operation.',
  });
  const { field, source_field, previous_field, node_path, relation, new_node, new_field, label, direction, enabled, expected, json, expected_target,
    range_start, range_end, toggle_field, filter, expected_visible, disposition, ...output } = parameters;
  return receipt(task, {
    actionKey, status: 'SUCCEEDED', effectPossible, output: { ...output, [tree ? 'tree' : 'columns']: verified,
      ...(filteredSelection && { filtered_selection: filteredSelection }) },
  });
}

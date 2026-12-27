export async function editTriggerSchedule(steps, patch, original) {
  const {step, refuse, page} = steps;
  const hoverDate = async name => {
    const point = await step('schedule:date_hover', name);
    await page.mouse.move(point.x, point.y);
  };
  const {filters = {}, ...fields} = patch;
  if (fields.repeat === false && fields.end_time === undefined && original.end_time !== null)
    fields.end_time = null;
  const setDate = async name => {
    const desired = fields[name];
    if (desired !== null || original[name] !== null) {
      if (desired === null) await hoverDate(name);
      await step('schedule:set', {name, desired});
    }
    await step('schedule:confirm', {name, desired});
  };
  const setRepeat = async desired => {
    const input = {name: 'repeat', desired};
    await step('schedule:set', input);
    await step('schedule:confirm', input);
  };
  const revealEnd = fields.end_time === null && original.end_time !== null && original.repeat === false;
  const needsStart = revealEnd && original.start_time === null;
  if (needsStart && !fields.start_time)
    refuse('SCHEDULER_APPLY_REFUSED', 'Set a start time before clearing the hidden end time.');

  // Set cycle boundaries in an order that avoids rejecting a valid final pair.
  const backwards = !needsStart && fields.start_time && original.end_time &&
    Date.parse(fields.start_time) > Date.parse(original.end_time);
  const names = backwards ? ['end_time', 'start_time'] : ['start_time', 'end_time'];
  for (const name of names) {
    if (!Object.hasOwn(fields, name) || name === 'start_time' && fields.start_time === null) continue;
    if (name === 'end_time' && revealEnd) await setRepeat(true);
    await setDate(name);
  }
  const repeat = fields.repeat ?? (revealEnd ? false : undefined);
  if (repeat !== undefined && !(revealEnd && repeat))
    await setRepeat(repeat);
  if (fields.start_if_missed !== undefined)
    await step('schedule:set', {name: 'start_if_missed', desired: fields.start_if_missed});
  if (fields.period_type !== undefined) {
    await step('schedule:period_open');
    await step('schedule:period_pick', fields.period_type);
  }
  if (fields.period_count !== undefined)
    await step('schedule:set', {name: 'period_count', desired: fields.period_count});
  const expanded = Object.keys(filters).some(name => name !== 'collapsed');
  const collapse = async desired => {
    const reply = await step('schedule:collapse', desired);
    if (reply.unavailable) refuse('SCHEDULER_FILTER_UNAVAILABLE', 'Filters are hidden for this schedule.');
    await step('schedule:collapsed', desired);
  };
  if (expanded) {
    await collapse(false);
    const tab = async name => {
      const reply = await step('schedule:filter_tab', name);
      if (reply.unavailable) refuse('SCHEDULER_FILTER_UNAVAILABLE', 'Schedule filter is unavailable: ' + name);
    };
    if (filters.time) {
      await tab('time');
      const time = {...original.filters.time, ...filters.time};
      if ((time.start === null) !== (time.end === null))
        refuse('SCHEDULER_APPLY_REFUSED', 'Set or clear both time filter boundaries.');
      for (const [name, desired] of Object.entries(filters.time)) {
        if (desired === null && original.filters.time?.[name] === null) continue;
        if (desired === null) await hoverDate(name);
        await step('schedule:time_set', {name, desired});
      }
      const reply = await step('schedule:time_check', time);
      if (reply.invalid) refuse('SCHEDULER_APPLY_REFUSED', 'Studio rejected the time filter.');
    }
    for (const kind of ['days_of_week', 'days_of_month', 'months']) {
      const selection = filters[kind];
      const last_day_of_month = kind === 'days_of_month'
        ? filters.last_day_of_month ?? (typeof selection === 'string' ? original.filters.last_day_of_month : undefined)
        : undefined;
      if (selection === undefined && last_day_of_month === undefined) continue;
      await tab(kind);
      await step('schedule:toggle_set', {kind, selection, last_day_of_month});
    }
  }
  if (filters.collapsed !== undefined || expanded && original.filters.collapsed)
    await collapse(filters.collapsed ?? original.filters.collapsed);
  if (fields.start_time === null) await setDate('start_time');
}

export async function editTriggerGrid(steps, grid, operations) {
  const {step, page, refuse, same, normalizeGuid, addedDependency, openDependencyCell, finishDependencyCell} = steps;
  const dependencies = grid === 'dependencies';
  const read = async () => (await step('grid:read', {grid})).entries;
  const select = targets => step('grid:select', {grid, targets});
  const remove = async target => {
    const point = await step('grid:remove_hover', {grid, target});
    await page.mouse.move(point.x, point.y);
    await step('grid:remove_click', {grid, target});
  };
  const entries = current => current.map(item => dependencies
    ? [item.JobGuid, item.JobGuid2, item.Statuses, item.StatusesArray] :
    [item.Name, item.DestDisplayName, item.Value, item.DataType]);
  const check = (actual, expected) => {
    if (!same(actual, expected)) refuse('SCHEDULER_APPLY_REFUSED', 'Studio changed other scheduler grid rows.');
  };
  const dependency = async ({op, index, predecessor_guid, statuses}, before) => {
    if (op === 'add') {
      await step('grid:add', {grid});
      const after = await read();
      check(after.length, before.length + 1);
      const added = addedDependency(before, after);
      if (!added) refuse('SCHEDULER_APPLY_REFUSED', 'The new dependency row could not be identified.');
      index = added.Index;
    }
    if (predecessor_guid !== undefined) {
      await openDependencyCell(index, 'predecessor');
      await step('grid:combo_open', {grid, kind: 'predecessor'});
      await step('grid:combo_pick', {grid, kind: 'predecessor', value: normalizeGuid(predecessor_guid)});
      await finishDependencyCell('predecessor');
    }
    if (statuses !== undefined) {
      await openDependencyCell(index, 'statuses');
      await step('grid:combo_open', {grid, kind: 'statuses', desired: statuses});
      for (const value of statuses) await step('grid:combo_pick', {grid, kind: 'statuses', value});
      await finishDependencyCell('statuses');
    }
    const after = await read();
    const row = after.find(item => item.Index === index);
    if (!row || row.invalid || predecessor_guid && normalizeGuid(row.JobGuid) !== normalizeGuid(predecessor_guid) ||
        statuses && (!same([...row.StatusesArray ?? []].sort(), [...statuses].sort()) ||
        row.Statuses !== statuses.reduce((mask, code) => mask | 1 << code, 0)))
      refuse('SCHEDULER_APPLY_REFUSED', 'The predecessor or completion statuses did not survive leaving the cell.');
    check(entries(after.filter(item => item.Index !== index)), entries(before.filter(item => item.Index !== index)));
  };
  let filtered = false;
  const filterEvidence = [];
  for (const operation of operations) {
    const {op} = operation;
    if (op === 'filter') {
      const before = await step('grid:filter_check', {grid});
      await step('grid:filter', {grid, value: operation.value});
      const after = await step('grid:filter_check', {grid});
      filtered = Boolean(operation.value);
      filterEvidence.push({before, after});
      continue;
    }
    if (filtered) {
      const evidence = await step('grid:filter_check', {grid});
      const addresses = operation.targets ?? (operation.target !== undefined ? [operation.target] : []);
      if (addresses.some(target => typeof target !== 'string' || !evidence.visible.includes(target)))
        refuse('SCHEDULER_APPLY_REFUSED', 'Address filtered variables by exact visible name.');
      // Capture the complete inventory before any row operation, including hidden selections.
      await step('grid:filter', {grid, value: null});
      filtered = false;
    }
    const before = await read();
    const target = dependencies ? operation.index : operation.target;
    const at = before.findIndex(item => typeof target === 'number' ? item.Index === target : item.Name === target);
    if (op === 'remove' || op.startsWith('move_')) {
      if (at < 0) refuse('SCHEDULER_APPLY_REFUSED', 'The addressed row is absent.');
      const expected = entries(before);
      if (op === 'remove') {
        expected.splice(at, 1);
        await remove(target);
      } else {
        const to = at + (op === 'move_up' ? -1 : 1);
        if (to < 0 || to >= expected.length) refuse('SCHEDULER_APPLY_REFUSED', 'The row is already at the boundary.');
        [expected[at], expected[to]] = [expected[to], expected[at]];
        await select([target]);
        await step('grid:move', {grid, target, direction: op});
      }
      check(entries(await read()), expected);
      continue;
    }
    if (dependencies) {
      if (op === 'replace_all') {
        for (const row of [...before].reverse()) await remove(row.Index);
        check(await read(), []);
        for (const replacement of operation.entries) await dependency({op: 'add', ...replacement}, await read());
      } else {
        await dependency(operation, before);
      }
    } else {
      await editVariable(operation, before);
    }
  }
  if (filtered) await step('grid:filter', {grid, value: null});
  return filterEvidence;

  async function editVariable(operation, before) {
    const {op, name, data_type, is_null, value, name_source} = operation;
    const targets = operation.targets ?? (op === 'edit' ? [operation.target] : []);
    if (targets.length) await select(targets);
    const open = await step('variable:open', op);
    if (open.unavailable) refuse('SCHEDULER_DEST_VARIABLES_UNAVAILABLE', 'The package variable selector is unavailable.');
    await step('variable:ready');
    if (op === 'select_dest') {
      if (operation.refresh) {
        await step('variable:refresh');
        await step('variable:refreshed');
      }
      let {items} = await step('variable:candidates');
      if (operation.selection) {
        const expected = items.map(candidate => operation.selection === 'invert' ? !candidate.Selected
          : operation.selection === 'select_all');
        if (items.some((candidate, index) => candidate.Selected !== expected[index]))
          await step('variable:dest_bulk', operation.selection);
        ({items} = await step('variable:candidates'));
        check(items.map(candidate => candidate.Selected), expected);
      }
      if (operation.names) {
        if (operation.names.some(name => !items.some(candidate => candidate.Name === name)))
          refuse('SCHEDULER_APPLY_REFUSED', 'A requested package variable is absent.');
        for (const candidate of items) {
          const selection = {name: candidate.Name, selected: operation.names.includes(candidate.Name)};
          const {point} = await step('variable:dest_name', selection);
          if (point) {
            await page.mouse.click(point.x, point.y);
            await step('variable:dest_name_confirm', selection);
          }
        }
        ({items} = await step('variable:candidates'));
        check(items.filter(item => item.Selected).map(item => item.Name).sort(), [...operation.names].sort());
      }
      const selected = items.filter(candidate => candidate.Selected);
      if (operation.cancel) {
        await step('variable:cancel');
        await step('variable:closed');
        check(await read(), before);
        return;
      }
      const reply = await step('variable:dest_apply', selected.map(candidate => candidate.Name));
      if (reply.empty) refuse('SCHEDULER_APPLY_REFUSED', 'Apply is disabled for an empty selection.');
      await step('variable:closed');
      const after = await read();
      for (const candidate of selected) {
        const row = after.find(entry => entry.Name === candidate.Name);
        if (!row || row.DataType !== candidate.DataType || !same(row.Value, candidate.Value) ||
            row.DestDisplayName !== candidate.DisplayName || row.DestDataType !== candidate.DataType)
          refuse('SCHEDULER_APPLY_REFUSED', 'Selected package variable differs from the draft row.');
      }
      check(entries(after.filter(item => !selected.some(candidate => candidate.Name === item.Name))),
        entries(before.filter(item => !selected.some(candidate => candidate.Name === item.Name))));
      return;
    }
    const selected = before.filter(item => targets.some(target =>
      typeof target === 'number' ? target === item.Index : target === item.Name));
    const noopNull = (op === 'edit' || op === 'edit_multi') && selected.length > 0 &&
      name_source === undefined && (name === undefined || op === 'edit' && name === selected[0].Name) &&
      value === undefined && data_type === undefined && is_null === true &&
      selected.every(item => item.Value === null && item.DataType === 0);
    if (noopNull) {
      await step('variable:null', true);
      await step('variable:cancel');
      await step('variable:closed');
      check(await read(), before);
      return;
    }
    const inferredType = value !== undefined && selected.some(item => item.DataType === 0)
      ? selected.find(item => item.DataType !== 0)?.DataType ??
        (typeof value === 'boolean' ? 1 : typeof value === 'string' ? 5 : Number.isInteger(value) ? 4 : 3)
      : undefined;
    const valueType = data_type ?? inferredType;
    const destinationTypes = new Set(selected.map(item => {
      if (item.DestDataType != null || !item.DestDisplayName) return item.DestDataType;
      // Studio 7.4.2 clears DestDataType on reopen, so DataType 0 (NULL) leaves the destination type unknown.
      // Keep 0 in edit_multi to block Integer writes to Boolean destinations (SCHED-268). Use single edit to recover.
      if (op === 'edit_multi' || (data_type !== undefined && item.DataType !== 0)) return item.DataType;
      return null;
    }).filter(type => type != null));
    // A picked destination is validated by its value editor after name_pick.
    if (name_source !== 'destination' && (value !== undefined || valueType !== undefined) &&
        (destinationTypes.size > 1 || destinationTypes.size === 1 && valueType !== undefined && !destinationTypes.has(valueType)))
      refuse('SCHEDULER_APPLY_REFUSED', 'The requested variable edit is incompatible with the destination type.');
    const originalNames = selected.map(item => item.Name);
    if (name_source === 'destination') {
      await step('variable:name_open');
      const picked = await step('variable:name_pick', name);
      if (picked.loading) {
        await step('variable:name_open');
        await step('variable:name_pick', name);
      }
    } else if (name !== undefined) {
      const updated = await step('variable:set_name', {name, originalNames});
      if (updated.invalid) refuse('SCHEDULER_APPLY_REFUSED', updated.invalid);
    }
    if (is_null !== undefined || value !== undefined || data_type !== undefined)
      await step('variable:null', is_null === true);
    if (valueType !== undefined) {
      const locked = name_source === 'destination' ||
        (selected.length > 0 && selected.every(item => item.DestDataType != null && item.DestDataType === valueType));
      const {already, invalid, point: trigger} = await step('variable:type_open', {valueType, locked});
      if (invalid) refuse('SCHEDULER_APPLY_REFUSED', invalid);
      if (!already) {
        await page.mouse.click(trigger.x, trigger.y);
        const {point: option} = await step('variable:type_pick', valueType);
        await page.mouse.click(option.x, option.y);
      }
      await step('variable:type_ready', valueType);
    }
    if (value !== undefined) {
      const updated = await step('variable:value', value);
      if (updated.invalid) refuse('SCHEDULER_APPLY_REFUSED', updated.invalid);
    }
    const reply = await step('variable:apply', {originalNames});
    if (reply.invalid) refuse('SCHEDULER_APPLY_REFUSED', reply.invalid);
    await step('variable:closed');
    const after = await read();
    const changedNames = name ? [name] : selected.map(item => item.Name);
    const changed = after.filter(item => changedNames.includes(item.Name));
    check(changed.length, changedNames.length);
    for (const row of changed) {
      const original = op === 'edit' ? selected[0] : selected.find(item => item.Name === row.Name);
      if (original && data_type === undefined && is_null === undefined && !(original.DataType === 0 && value !== undefined) &&
          (row.DataType !== original.DataType || value === undefined && !same(row.Value, original.Value)))
        refuse('SCHEDULER_APPLY_REFUSED', 'Editing the variable changed its existing type or value.');
      const canonicalFloat = valueType === 3 && value !== undefined && row.DataType === 4;
      if (is_null === true && (row.Value !== null || row.DataType !== 0) ||
          is_null === false && (row.Value === null || row.DataType === 0) ||
          valueType !== undefined && row.DataType !== valueType && !canonicalFloat)
        refuse('SCHEDULER_APPLY_REFUSED', 'The saved draft value differs from the requested value or type.');
    }
    if (value !== undefined) {
      const {matches} = await step('variable:match', {rows: changed, requested: value, requestedType: valueType});
      if (!matches)
        refuse('SCHEDULER_APPLY_REFUSED', 'The saved draft value differs from the requested value or type.');
    }
    check(entries(after.filter(item => !changedNames.includes(item.Name))),
      entries(before.filter(item => !selected.some(entry => entry.Name === item.Name))));
  }
}

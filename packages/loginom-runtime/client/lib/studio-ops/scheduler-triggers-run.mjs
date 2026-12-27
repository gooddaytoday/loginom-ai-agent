export async function runSchedulerTriggers(page, task, runtime, poll, evaluate, browser, receipt, editSchedule, editGrid) {
  const request = task.parameters;
  const {command, schedule, dependencies, startup, variables, refresh, verify_period_round_trip} = request;
  const address = request.jobs?.[0];
  const surface = {toString: () => browser};
  const result = options => receipt(task, {actionKey: task.key, ...options});
  const read = (stage, input, job = address) => evaluate(page, task, runtime, surface,
    {stage, input, task: {...task, parameters: {...request, jobs: job ? [job] : undefined}}});
  const step = (stage, input, job) => {
    const refresh = stage === 'variable:refreshed';
    if (!refresh && stage !== 'schedule:confirm')
      return poll(page, task.deadline, () => read(stage, input, job), {label: stage});
    // Leave time to cancel the task editor and any open selector.
    const now = Date.now();
    const remaining = Math.max(0, task.deadline - now);
    const reserve = Math.max(1, Math.min(5_000, Math.floor(remaining / 2)));
    const deadline = Math.min(task.deadline - reserve, now + (refresh ? 10_000 : 8_000));
    return poll(page, deadline, () => read(stage, refresh ? {deadline} : input, job), {label: stage});
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const normalizeGuid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const refuse = (code, message) => { throw Object.assign(Error(message), {code}); };
  const helper = {step, refuse, same, page, normalizeGuid, addedDependency, openDependencyCell, finishDependencyCell};
  let opened = false;
  let applying = false;
  let returning = false;
  const editing = command === 'edit_triggers' || command === 'cancel_edit_triggers';
  const commit = command === 'edit_triggers';
  const output = data => ({document_id: task.documentId, command, ...(address ? {job: address} : {}), ...data});
  const succeed = (data, effectPossible = false) => result({status: 'SUCCEEDED', output: output(data), effectPossible});

  try {
    if (task.verifyOnly) {
      if (command === 'return') {
        await step('jobs:returned');
        return result({status: 'SUCCEEDED', output: output()});
      }
      if (task.verifyCleanupOnly) {
        await read('jobs:inventory');
        return result({status: 'NOT_APPLIED'});
      }
      const proof = await read('proof:read');
      if (!proof) refuse('SCHEDULER_TRIGGERS_UNCONFIRMED', 'No verified scheduler receipt is available.');
      const row = await open(address);
      const current = await snapshot(row);
      await close();
      if (!sameAfterReopen(proof.observed, current))
        refuse('SCHEDULER_TRIGGERS_UNCONFIRMED', 'The recorded scheduler result no longer matches.');
      return result({status: 'SUCCEEDED', output: proof.output, effectPossible: proof.effectPossible});
    }
    if (command === 'return') {
      const {point} = await read('jobs:return');
      if (point) {
        returning = true;
        await page.mouse.click(point.x, point.y);
      }
      await step('jobs:returned');
      return await succeed();
    }

    const entry = await read('jobs:entry');
    if (entry.unavailable) refuse('SCHEDULER_ENTRY_UNAVAILABLE', 'The scheduler entry point is unavailable.');
    if (entry.point) {
      await page.mouse.click(entry.point.x, entry.point.y);
      await step('jobs:opened');
    }
    const row = await open(address);
    const original = await snapshot(row);
    if (command === 'inspect_triggers') {
      await close();
      return await observed(succeed({triggers: original}), original);
    }
    if (command === 'list_predecessors') {
      await tab('tabTriggers');
      await tab('pnlTriggers;t.br;tb');
      await step('grid:add', {grid: 'dependencies'});
      const {entries} = await step('grid:read', {grid: 'dependencies'});
      const added = addedDependency(original.dependencies, entries);
      if (!added) refuse('SCHEDULER_STATE_UNVERIFIED', 'The temporary dependency row is unverified.');
      await openDependencyCell(added.Index, 'predecessor', 'The temporary row is obstructed.');
      await step('grid:combo_open', {grid: 'dependencies', kind: 'predecessor'});
      const predecessors = await step('grid:predecessors', {grid: 'dependencies'});
      await finishDependencyCell('predecessor');
      await close();
      return await observed(succeed({predecessors}), original);
    }
    if (command === 'list_dest_variables') {
      await tab('t.br;tb-1');
      const available = await step('variable:open', 'select_dest');
      if (available.unavailable) refuse('SCHEDULER_DEST_VARIABLES_UNAVAILABLE', 'No destination variables are available.');
      await step('variable:ready');
      if (refresh) {
        await step('variable:refresh');
        await step('variable:refreshed');
      }
      const destination_variables = await step('variable:candidates');
      await step('variable:cancel');
      await step('variable:closed');
      await close();
      return await observed(succeed({destination_variables}), original);
    }
    if (!editing) throw Error('Unknown scheduler trigger command.');

    let graph;
    if (commit && original.main.enabled && (original.dependencies.length || dependencies?.length)) {
      await close();
      graph = await readGraph(original.dependencies);
      if (!sameAfterReopen(original, await snapshot(await open(address))))
        refuse('SCHEDULER_STATE_UNVERIFIED', 'The target changed while checking predecessor definitions.');
    }
    if (schedule || verify_period_round_trip || dependencies || startup !== undefined) await tab('tabTriggers');
    if (schedule || verify_period_round_trip) await tab('tabSchedule');
    if (schedule) {
      const days = schedule.filters?.days_of_week;
      const patch = Array.isArray(days) ? {...schedule, filters: {...schedule.filters,
        days_of_week: days.map(day => day.startsWith('btn') ? day.slice(3, 6).toLowerCase() : day)}} : schedule;
      await editSchedule(helper, patch, original.schedule);
    }
    const period_round_trip = verify_period_round_trip ? await verifyPeriodRoundTrip() : undefined;
    if (dependencies) {
      await tab('pnlTriggers;t.br;tb');
      await editGrid(helper, 'dependencies', dependencies);
    }
    if (startup !== undefined) {
      await tab('tabStartOnServerStartup');
      await step('editor:set_startup', startup);
    }
    let filters;
    if (variables) {
      await tab('t.br;tb-1');
      filters = await editGrid(helper, 'variables', variables);
    }
    const draft = await snapshot(row);
    if (!same(draft.main, original.main) || !same(draft.execution, original.execution))
      refuse('SCHEDULER_STATE_UNVERIFIED', 'The editor changed the main or execution properties.');
    if (draft.schedule.period_type === 1 && draft.schedule.period_count < 10)
      refuse('SCHEDULER_APPLY_REFUSED', 'Millisecond intervals require a period count of at least 10.');
    const editReceipt = triggers => succeed({triggers, ...(commit ? {} : {cancelled: true}),
      ...(filters?.length ? {filters} : {}), ...(period_round_trip ? {period_round_trip} : {})}, commit);
    const changed = commit && !sameAfterReopen(draft, original);
    if (commit) {
      checkSafety(draft, original, graph);
      // Reserve room for the longest ISO timestamp that the scheduler tree can return after Apply.
      const next_start_time = draft.main.enabled ? '+275760-09-13T00:00:00.000Z' : null;
      checkBudget(editReceipt({...draft, schedule: {...draft.schedule, next_start_time}}));
    }
    if (changed) {
      await tab('tabTriggers');
      await tab('tabSchedule');
      if ((await step('apply:ready', draft)).disabled)
        refuse('SCHEDULER_APPLY_REFUSED', 'Apply is disabled for the changed scheduler draft.');
      applying = true;
      if ((await step('apply:start', draft)).disabled) {
        applying = false;
        refuse('SCHEDULER_APPLY_REFUSED', 'Apply is disabled for the changed scheduler draft.');
      }
      const applied = await step('apply:result');
      if (applied.refused) {
        applying = false;
        refuse('SCHEDULER_APPLY_REFUSED', applied.refused);
      }
      opened = false;
      await step('jobs:closed');
    } else {
      await close();
    }
    const persisted = await snapshot(await open(address));
    await close();
    const expected = changed ? draft : original;
    if (!sameAfterReopen(expected, persisted)) {
      const diffKeys = differentFields(reopenedDefinition(expected, true), reopenedDefinition(persisted))
        .slice(0, 6).join(', ') || 'definition';
      const message = changed ? 'The persisted trigger definition differs from the draft' : 'The task changed despite Cancel';
      throw Error(`${message} (${diffKeys}).`);
    }
    if (!persisted.main.enabled && persisted.schedule.next_start_time !== null)
      throw Error('A disabled task unexpectedly has a next start time.');
    const outcome = editReceipt(persisted);
    if (commit && oversized(outcome)) {
      // Reloaded store IDs and other UI metadata can grow independently of the verified definition.
      const compact = persistence(persisted, true);
      compact.schedule.next_start_time = persisted.schedule.next_start_time;
      return await observed(editReceipt(compact), persisted);
    }
    return await observed(outcome, persisted);
  } catch (error) {
    let cleanup = !opened;
    if (opened && !applying) {
      try { await close(); cleanup = true; } catch {}
    }
    const uncertain = applying || returning || !cleanup;
    return result({status: uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: uncertain,
      cleanupComplete: cleanup && !applying && !returning, code: error.code ?? 'SCHEDULER_STATE_UNVERIFIED',
      message: error.message});
  } finally {
    if (!opened) {
      try { await read('jobs:release'); } catch {}
    }
  }

  function oversized(data) {
    return encodeURIComponent(JSON.stringify(data)).replace(/%[0-9A-F]{2}/g, 'x').length > 12000;
  }

  function checkBudget(outcome) {
    if (oversized(outcome))
      refuse('SCHEDULER_STATE_UNVERIFIED', 'The complete scheduler result exceeds the reply limit.');
  }

  function addedDependency(before, after) {
    if (after.length !== before.length + 1) return null;
    const newIds = after.filter(row => row.$id != null && !before.some(old => old.$id === row.$id));
    if (newIds.length === 1 && before.every(old => old.$id == null || after.some(row => row.$id === old.$id)))
      return newIds[0];
    const newIndexes = after.filter(row => !before.some(old => old.Index === row.Index));
    return newIndexes.length === 1 ? newIndexes[0] : null;
  }

  async function openDependencyCell(target, kind, obstructed = 'The addressed scheduler cell is obstructed.') {
    const {point, alreadyOpen} = await step('grid:cell_edit', {grid: 'dependencies', target, kind});
    if (alreadyOpen) return;
    if (!point) refuse('SCHEDULER_STATE_UNVERIFIED', obstructed);
    await page.mouse.click(point.x, point.y, {clickCount: 2});
  }

  async function finishDependencyCell(kind) {
    const input = {grid: 'dependencies', kind};
    const {done, point} = await step('grid:cell_finish', input);
    if (done) return;
    await page.mouse.click(point.x, point.y);
    await step('grid:cell_closed', input);
  }

  async function observed(outcome, snapshot) {
    if (!commit) checkBudget(outcome);
    await read('proof:remember', {observed: snapshot, output: outcome.output, effectPossible: outcome.effect_possible});
    return outcome;
  }

  async function open(job) {
    let plan = await read('jobs:plan', undefined, job);
    if (plan.refused)
      refuse('SCHEDULER_ADDRESS_REFUSED', plan.refused);
    await read('jobs:select', undefined, job);
    plan = await read('jobs:selection', undefined, job);
    if (!plan.complete || plan.items.length !== 1) refuse('SCHEDULER_ADDRESS_REFUSED', 'Task address is unverified.');
    opened = true;
    await read('jobs:open_edit', undefined, job);
    await step('editor:ready', undefined, job);
    return plan.items[0];
  }

  async function close() {
    const cancellation = await step('editor:cancel');
    if (cancellation.nested) {
      await step('variable:closed');
      await step('editor:cancel');
    }
    await step('editor:closed');
    await step('jobs:closed');
    opened = false;
  }

  async function tab(id) {
    await step('editor:tab', id);
  }

  async function snapshot(row) {
    const defaults = await step('editor:defaults');
    await tab('t.br;tb');
    const main = await step('editor:main');
    if (main.caption !== row.caption || main.package_path !== row.package_path || main.node_key !== row.node_key ||
        main.enabled !== row.enabled || typeof main.enabled !== 'boolean')
      refuse('SCHEDULER_ADDRESS_REFUSED', 'The opened editor differs from the addressed task.');
    await tab('tabTriggers');
    await tab('tabSchedule');
    const schedule = await step('schedule:read');
    schedule.next_start_time = row.next_start_time;
    await tab('pnlTriggers;t.br;tb');
    const {entries: dependencies} = await step('grid:read', {grid: 'dependencies'});
    await tab('tabStartOnServerStartup');
    const {value: startup} = await step('editor:startup');
    await tab('t.br;tb-1');
    const {entries: variables, dest_variables_available, openid_variables_visible} = await step('grid:read', {grid: 'variables'});
    await tab('t.br;tb-2');
    const execution = await step('editor:execution');
    return {...defaults, main, schedule, dependencies, startup, variables, dest_variables_available,
      openid_variables_visible, execution};
  }

  async function verifyPeriodRoundTrip() {
    const state = () => step('schedule:period_state');
    const before = await state();
    if (before.period_type !== 4 || !before.filters_visible || before.time_disabled !== false ||
        before.time.start === null || before.time.end === null)
      refuse('SCHEDULER_APPLY_REFUSED', 'The period round trip requires an hourly repeat with both time boundaries.');
    const select = async type => {
      await step('schedule:period_open');
      await step('schedule:period_pick', type);
      return state();
    };
    const days = await select(5);
    if (days.period_type !== 5 || !days.filters_visible || days.time_disabled !== true)
      refuse('SCHEDULER_STATE_UNVERIFIED', 'The Time tab was not disabled for a daily repeat.');
    const weeks = await select(6);
    if (weeks.period_type !== 6 || weeks.filters_visible)
      refuse('SCHEDULER_STATE_UNVERIFIED', 'The filter panel was not hidden for a weekly repeat.');
    const hours = await select(4);
    if (hours.period_type !== 4 || !hours.filters_visible || hours.time_disabled !== false ||
        !same(before.time, hours.time))
      refuse('SCHEDULER_STATE_UNVERIFIED', 'The hourly time boundaries did not return after switching periods.');
    return {days_time_disabled: days.time_disabled, weeks_filters_hidden: !weeks.filters_visible, hours_time: hours.time};
  }

  async function readGraph(current) {
    const inventory = await read('jobs:inventory');
    const pending = new Set(current.map(row => normalizeGuid(row.JobGuid)));
    for (const change of dependencies ?? [])
      for (const item of change.entries ?? [change])
        if (item.predecessor_guid) pending.add(normalizeGuid(item.predecessor_guid));
    const graph = new Map();
    const self = normalizeGuid(address.guid);
    for (const id of pending) {
      if (!id || id === self) continue;
      const matching = inventory.filter(row => id === normalizeGuid(row.guid));
      if (matching.length !== 1 || matching[0].user_name !== task.account) continue;
      const job = {guid: matching[0].guid, user_name: matching[0].user_name};
      const plan = await read('jobs:plan', undefined, job);
      if (plan.refused) continue;
      await open(job);
      await tab('tabTriggers');
      await tab('pnlTriggers;t.br;tb');
      const {entries} = await step('grid:read', {grid: 'dependencies'}, job);
      await close();
      const links = entries.map(row => normalizeGuid(row.JobGuid));
      graph.set(id, links);
      for (const link of links) pending.add(link);
    }
    return graph;
  }

  function checkSafety(draft, original, graph) {
    if (!draft.main.enabled) return;
    const {period_count, period_type, repeat, start_time, end_time} = draft.schedule;
    const duration = Date.parse(end_time) - Date.parse(start_time);
    const bounded = Number.isFinite(duration) && duration >= 0 && duration <= 60000;
    if (start_time && repeat && (period_type === 1 || period_type === 2 && period_count < 10 && !bounded))
      refuse('SCHEDULER_TRIGGER_UNSAFE', 'The enabled task has a high-frequency schedule.');
    const path = new Set([normalizeGuid(address.guid)]);
    const verified = new Set();
    function visit(id) {
      if (path.has(id) || !graph?.has(id))
        refuse('SCHEDULER_TRIGGER_UNSAFE', 'An enabled dependency is cyclic or its predecessor chain cannot be verified.');
      if (verified.has(id)) return;
      path.add(id);
      for (const next of graph.get(id)) visit(next);
      path.delete(id);
      verified.add(id);
    }
    for (const row of draft.dependencies) {
      if (row.self_reference || row.invalid) refuse('SCHEDULER_TRIGGER_UNSAFE', 'The enabled task has an invalid predecessor.');
      visit(normalizeGuid(row.JobGuid));
    }
    if (draft.execution.chkSavePackage !== false && request.allow_save_package !== true) {
      const before = persistence(original);
      const after = persistence(draft);
      if (!same(before.schedule, after.schedule) ||
          !same(indexByPosition(before.dependencies), indexByPosition(after.dependencies)) || before.startup !== after.startup)
        refuse('SCHEDULER_SAVE_PACKAGE_REFUSED', 'The enabled task could save its package when triggered.');
    }
  }

  function indexByPosition(rows) {
    return rows.map((row, index) => ({...row, Index: index}));
  }

  function sameAfterReopen(expected, observed) {
    return same(reopenedDefinition(expected, true), reopenedDefinition(observed));
  }

  function reopenedDefinition(snapshot, expected = false) {
    const definition = persistence(snapshot);
    const schedule = expected && definition.schedule.repeat === false
      ? {...definition.schedule, period_count: 1, period_type: 5}
      : definition.schedule;
    // Studio can renumber both grids by store position when reopening the editor.
    const variables = indexByPosition(definition.variables)
      .map(item => expected && item.Value === null ? {...item, DataType: 0} : item);
    return {...definition, schedule, dependencies: indexByPosition(definition.dependencies), variables};
  }

  function differentFields(before, after, path = '') {
    if (same(before, after)) return [];
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object' ||
        Array.isArray(before) || Array.isArray(after)) return [path];

    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const fields = [...keys].flatMap(key => differentFields(before[key], after[key], path ? path + '.' + key : key));
    return fields.length || !path ? fields : [path];
  }

  function persistence(snapshot, keepDefaults = false) {
    const {default_editor_tab, default_trigger_tab, default_filter_tab, ...definition} = snapshot;
    const {next_start_time, filters, ...schedule} = snapshot.schedule;
    const {collapsed, visible, tabs, ...persistedFilters} = filters;
    return {...(keepDefaults ? {default_editor_tab, default_trigger_tab, default_filter_tab} : {}),
      ...definition, schedule: {...schedule, filters: persistedFilters},
      variables: snapshot.variables.map(({DestDataType, $id, validation, invalid, ...item}) => item),
      dependencies: snapshot.dependencies.map(({ $id, ...item }) => item)};
  }
}

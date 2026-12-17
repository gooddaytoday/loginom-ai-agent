// Functions passed here are serialized into the prepared Studio document.
export async function cubeLayoutSurface({ base, root, clear, rt, task, step, arg }, summary, matrix, planAxes, hierarchy) {
  const cache = base.FCachedCubeView;
  const grid = base.FPivotGrid;
  const q = task.parameters;
  const receivers = { rows: 'Row', columns: 'Col', filters: 'Filter' };
  const names = Object.keys(receivers);
  const tid = el => el.getAttribute('data-tid');
  const end = (root, suffix) => rt.one(rt.all('[data-tid]', root)
    .filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const panel = base.Items?.cntRowsDimsPanel;
  const chip = (axis, name) => end(root, 'tlb' + receivers[axis] + 'DimReciever;' + name);
  const control = command => command.dimension
    ? end(root, 'tlb' + receivers[command.axis] + 'DimReciever;' + command.dimension + ';' + command.control)
    : end(root, command.control);
  const commandMenu = command => {
    const cmp = rt.native(control(command));
    return cmp?.getMenu?.() ?? cmp?.menu;
  };

  if (step === 'confirmation') {
    const el = rt.one(rt.exact('msgbox'));
    if (!el || !el.matches('.x-message-box') || el.matches('.bg-notify-msg-color-error')) return null;
    const overlay = rt.classifyOverlays({ expectedModal: el });
    if (overlay.hasBlockingOverlay || overlay.errorDialogs.some(dialog => dialog !== el)) return null;
    const yes = rt.inside(el, 'msgbox;tlb;yes');
    const cancel = rt.inside(el, 'msgbox;tlb;no') ?? rt.inside(el, 'msgbox;tlb;cancel');
    if (!yes || !cancel) return null;
    return rt.hitPoint(q.confirm_dependants ? yes : cancel);
  }
  if (step === 'menu_item') {
    const overlay = rt.classifyOverlays();
    const menu = commandMenu(arg)?.el?.dom ?? rt.one(overlay.menus, 'Cube menu');
    if (overlay.foreignDialogs.length || overlay.blockingMasks.length || !rt.visible(menu)) return null;
    const item = arg.item ? end(menu, arg.item) : rt.one(rt.all('[data-tid]', menu).filter(el => {
      const component = rt.native(el);
      return component?.getText?.() === arg.label || component?.text === arg.label;
    }), arg.label);
    return rt.hitPoint(item);
  }

  if (!clear()) return null;
  if (base.FStatus !== 4 || !cache) {
    return step === 'snapshot' ? { ...await summary(base), warnings: ['cube_source_not_ready'] } : null;
  }

  async function collection(source) {
    const count = await source?.get_Count();
    rt.need(Number.isSafeInteger(count) && count >= 0, 'Cube inventory unavailable');
    return Promise.all(Array.from({ length: count }, (_, i) => source.getItem(i)));
  }

  const fieldsStore = base.FColumnsStore;
  const records = () => {
    const proof = rt.readCompleteStoreRows(fieldsStore, { maxItems: 10_000 });
    if (proof.complete) return proof.items;
    const store = fieldsStore;
    if (!store || store.isLoading?.() || store.isBufferedStore || store.getRemoteFilter?.()
      || store.getProxy?.()?.enablePaging) return null;
    const data = store.getData?.();
    const source = data?.getSource?.()?.items;
    if (Array.isArray(source)) return source;
    const rows = store.getRange?.();
    return Array.isArray(rows) && !store.isFiltered?.() && rows.length === store.getCount?.() ? rows : null;
  };

  async function inventory() {
    const [rows, columns, dimensions, free] = await Promise.all(
      [cache.RowsDimensions, cache.ColsDimensions, cache.Dimensions, cache.FreeDimensions].map(collection),
    );
    const nameOf = async dim => await dim.get_SourceName() || await dim.get_Name();
    const index = async dims => Promise.all(dims.map(async dim => [await nameOf(dim), dim]));
    const [rowList, colList, all, freeList] = await Promise.all([rows, columns, dimensions, free].map(index));
    const excluded = new Set([...rowList, ...colList, ...freeList].map(([name]) => name));
    const nativeTypes = bg.TBGCubeDimensionType ?? {};
    const filterType = Object.entries(nativeTypes).find(([name]) => /filter$/i.test(name))?.[1];
    const isFilter = filterType !== undefined
      ? await Promise.all(all.map(async ([, dim]) => await dim.get_DimensionType() === filterType)) : null;
    const filters = cache.FilterDimensions ? await index(await collection(cache.FilterDimensions))
      : all.filter(([name], i) => isFilter ? isFilter[i] : !excluded.has(name));
    return { rows: rowList, columns: colList, filters };
  }

  function sortOrder(value) {
    if (['asc', 'desc', 'original'].includes(value)) return value;
    const types = bg.TBGCubeDimensionSortType ?? bg.TBGCubeSortType ?? bg.TBGCubeSortOrder ?? {};
    const label = typeof value === 'string' ? value : Object.keys(types).find(key => types[key] === value);
    if (/ascending$/i.test(label)) return 'asc';
    if (/descending$/i.test(label)) return 'desc';
    return /(?:original|none|source|unsorted)$/i.test(label) ? 'original' : null;
  }

  const factsAxis = () => {
    const facts = end(root, 'pnlCaseItem');
    if (!facts) return null;
    return ['rows', 'columns'].find(axis => end(root, 'cnt' + receivers[axis] + 'CaseReciever')?.contains(facts)) ?? null;
  };
  const rowWidth = () => panel?.getWidth?.() ?? base.FRowsDimsPanelWidth ?? null;
  const widths = () => Array.isArray(grid?.FColumnWidths) ? grid.FColumnWidths : [];
  const fieldsOpen = () => base.Items?.pnlParams
    ? rt.visible(base.Items.pnlParams.el?.dom) : Boolean(end(root, 'pnlParams'));

  async function snapshot(entries) {
    const state = await summary(base);
    const fieldRows = records();
    if (!fieldRows || !grid) return null;
    const axisState = async axis => Promise.all(entries[axis].map(async ([name, dim]) => ({
      name, label: await dim.get_DisplayName(),
      sort: sortOrder(await (dim.get_SortOrder?.() ?? dim.get_SortType?.() ?? dim.get_SortDirection?.())),
      is_filtered: await (dim.get_IsFiltered?.() ?? dim.get_Filtered?.()) ?? null,
    })));
    const axes = Object.fromEntries(await Promise.all(names.map(async axis => [axis, await axisState(axis)])));
    for (const axis of names) {
      const marker = ';tlb' + receivers[axis] + 'DimReciever;';
      const chips = rt.all('[data-tid]', root).flatMap(el => {
        const parts = tid(el).split(marker)[1]?.split(';');
        return parts?.length === 2 && parts[1] === 'btnCaption' ? [parts[0]] : [];
      });
      if (JSON.stringify(chips) !== JSON.stringify(axes[axis].map(dim => dim.name))) {
        state.warnings.push('dim_chip_mismatch');
        break;
      }
    }
    const sourceFields = fieldRows.map(({ data }) => ({
      name: data.Name, label: data.DisplayName ?? data.Name, data_type: data.DataType, is_free: Boolean(data.IsFreeColumn),
    }));
    const search = q.fields_search?.toLocaleLowerCase();
    const fields = sourceFields.filter(field => !search
      || [field.name, field.label].some(value => value.toLocaleLowerCase().includes(search)));
    if (q.fields_sort) fields.sort((a, b) => a.label.localeCompare(b.label, 'ru') * (q.fields_sort === 'asc' ? 1 : -1));
    const visibleFacts = new Set([grid.FRowHeadersRaw, grid.FColHeadersRaw].flatMap(headers =>
      headers?.flatMap(parts => parts.flatMap(part => part.CaseNode?.CaseName ?? [])) ?? []));
    const facts = await Promise.all((await collection(cache.Cases)).map(async fact => {
      const name = await fact.get_Name();
      return {
        name, source_name: await fact.get_SourceName(), label: await fact.get_DisplayName(),
        custom: await fact.get_IsCustomCase(), visible: visibleFacts.has(name) || await fact.get_Usable(),
      };
    }));
    if (!clear()) return null;
    if (!state.auto_calculate) state.warnings.push('cube_calculation_suspended');
    if (Object.values(axes).flat().some(dim => dim.sort === null || dim.is_filtered === null))
      state.warnings.push('dimension_settings_unavailable');
    return { ...state, axes, fields, fields_total: fields.length, fields_truncated: false,
      facts, facts_axis: factsAxis(), fields_panel_open: fieldsOpen(),
      column_widths: [...widths()], rows_panel_width: rowWidth(), matrix: matrix(grid, q) };
  }

  function drag(from, to) {
    const start = rt.hitPoint(from);
    const finish = rt.hitPoint(to);
    return start && finish ? { from: start, to: finish } : null;
  }

  function resizeColumn(index, width) {
    const cell = grid.FCellEls?.find(row => rt.visible(row[index]))?.[index];
    const headers = grid.Elements?.ColHeaderTableEl ?? grid.Elements?.ColumnHeaderTableEl;
    if (!rt.visible(cell) || !rt.visible(headers)) return null;
    const right = cell.getBoundingClientRect().right;
    const rect = headers.getBoundingClientRect();
    const delta = width - widths()[index];
    for (const x of [right - 1, right, right - 3]) {
      for (const y of [rect.bottom - 8, rect.top + rect.height / 2, rect.top + 8]) {
        const hit = document.elementFromPoint(x, y);
        if (headers.contains(hit) && ['col-resize', 'ew-resize'].includes(getComputedStyle(hit).cursor)) {
          return { from: { x, y }, to: { x: x + delta, y } };
        }
      }
    }
    return null;
  }

  const entries = await inventory();
  const current = Object.fromEntries(names.map(axis => [axis, entries[axis].map(([name]) => name)]));
  if (step === 'snapshot') return snapshot(entries);
  if (step === 'layout_state') return { axes: current, facts_axis: factsAxis() };
  if (step === 'node_state') return hierarchy(grid, arg);
  if (step === 'admit') {
    if (q.action === 'configure') {
      const fieldRows = records();
      if (!fieldRows) return null;
      const plan = planAxes(current, fieldRows.map(({ data }) => data.Name), q);
      if (plan.refusal) return plan;
      const dependencies = [];
      for (const axis of names) {
        for (const [name, dim] of entries[axis]) {
          if (plan.axes[axis].includes(name)) continue;
          const mask = await cache.CubeView.CheckDimDependants(dim);
          rt.need(Number.isInteger(mask), 'Cube dependencies unavailable');
          if (mask !== 0) dependencies.push(name);
        }
      }
      if (dependencies.length && !q.confirm_dependants) return { refusal: 'CUBE_DEPENDANTS_CONFIRMATION_REQUIRED' };
      return { ...plan, dependencies };
    }
    if (q.action === 'sort' || q.action === 'hierarchy' && q.scope === 'dimension') {
      const axis = names.find(axis => current[axis].includes(q.dimension));
      if (!axis || q.action === 'hierarchy' && axis === 'filters') return { refusal: 'CUBE_FIELD_UNAVAILABLE' };
      return { axis, level: current[axis].indexOf(q.dimension) };
    }
    if (q.action === 'hierarchy' && q.scope === 'node') {
      const node = hierarchy(grid, q);
      return node?.expandable ? node : { refusal: 'CUBE_NODE_NOT_FOUND' };
    }
    if (q.action === 'options') {
      const valid = value => Number.isInteger(value) && value >= 24 && value <= 1000;
      const cols = q.column_widths ?? [];
      if ((q.rows_panel_width !== undefined && !valid(q.rows_panel_width))
        || cols.some(item => !valid(item.width) || item.col_index >= widths().length)
        || new Set(cols.map(item => item.col_index)).size !== cols.length) return { refusal: 'CUBE_WIDTH_INVALID' };
    }
    return {};
  }

  if (step !== 'command') return null;
  const command = arg;
  const model = rt.requireSession({ allowNested: true }).model;
  rt.need(clear() && model.FViewDescList?.[model.FActiveViewGuid]?.BaseView === base,
    'The bound Cube changed or is covered');
  if (command.kind === 'click') return rt.hitPoint(control(command));
  if (command.kind === 'menu') {
    const button = rt.native(control(command));
    if (button?.showMenu && !button.disabled && !button.isDisabled?.()) {
      button.showMenu();
      return true;
    }
    return rt.hitPoint(control(command));
  }
  if (command.kind === 'drag') {
    const element = command.dimension ? chip(command.axis, command.dimension) : end(root, 'pnlCaseItem');
    const target = 'cnt' + receivers[command.destination] + (command.dimension ? 'DropZone' : 'CaseReciever');
    return drag(element, end(root, target));
  }
  if (command.kind === 'add') {
    const record = records()?.find(({ data }) => data.Name === command.dimension && data.IsFreeColumn);
    const zone = base.Items?.['cnt' + receivers[command.destination] + 'DropZone'];
    if (!record || !root.contains(zone?.el?.dom)) return null;
    await base.FDDController.EmulateDropFromColumnGrid(record, zone);
    return true;
  }
  if (command.kind === 'transform') {
    const node = hierarchy(grid, command);
    if (!node?.expandable) return null;
    const method = command.axis === 'rows' ? 'TransformRowHeader' : 'TransformColHeader';
    await grid[method](node.index, node.level, command.expand);
    return true;
  }
  if (command.kind === 'resize_column') return resizeColumn(command.col_index, command.width);
  if (command.kind === 'resize_rows') {
    if (typeof panel?.setWidth !== 'function') return null;
    panel.setWidth(command.width);
    if (base.FRowsDimsPanelWidth !== command.width && panel.getWidth() === command.width) {
      await base.OnRowsDimsPanelResize?.(panel, command.width);
    }
    return true;
  }
  if (command.kind === 'option') {
    const method = {
      repeat_headers: 'SetRepeatHeaders', hide_single_fact: 'SetHideSingleCaseHeader',
      column_width_mode: 'SetColumnWidthMode',
    }[command.key];
    await cache[method](command.value);
    return true;
  }
  throw Error('Unsupported Cube command');
}

export async function applyCubeAxes(q, plan, { wait, verified, command }, uncertain) {
  let current = await wait('layout_state');
  const axes = Object.keys(plan.axes);
  const wanted = name => axes.find(axis => plan.axes[axis].includes(name));
  for (const axis of axes) {
    for (const name of current.axes[axis]) {
      const destination = wanted(name);
      if (destination === axis) continue;
      await command(destination ? { kind: 'drag', axis, dimension: name, destination }
        : { kind: 'menu', axis, dimension: name, control: 'btnArrow', label: 'Удалить' });
      current = await verified('layout_state', null, state => !state.axes[axis].includes(name)
        && (!destination || state.axes[destination].includes(name)), plan.dependencies.includes(name));
    }
  }
  for (const axis of axes) {
    const order = plan.axes[axis];
    for (const [i, name] of order.entries()) {
      if (!current.axes[axis].includes(name)) {
        await command({ kind: 'add', dimension: name, destination: axis });
        current = await verified('layout_state', null, state => state.axes[axis].includes(name));
      }
      for (let index = current.axes[axis].indexOf(name); index > i; index--) {
        await command({ kind: 'click', axis, dimension: name, control: 'btnBackward' });
        current = await verified('layout_state', null, state => state.axes[axis].indexOf(name) === index - 1);
      }
    }
  }
  const expected = q.transpose ? { rows: plan.axes.columns, columns: plan.axes.rows, filters: plan.axes.filters } : plan.axes;
  const equal = (state, target) => axes.every(axis => JSON.stringify(state.axes[axis]) === JSON.stringify(target[axis]));
  if (!equal(current, plan.axes)) throw Error(uncertain);
  if (q.transpose) {
    await command({ kind: 'click', control: 'btnTranspose' });
    current = await verified('layout_state', null, state => equal(state, expected)
      && (!equal(state, plan.axes) || current.facts_axis && state.facts_axis !== current.facts_axis));
  }
  if (q.facts_axis && current.facts_axis !== q.facts_axis) {
    await command({ kind: 'drag', destination: q.facts_axis });
    await verified('layout_state', null, state => state.facts_axis === q.facts_axis && equal(state, expected));
  }
  return state => axes.every(axis => JSON.stringify(state.axes[axis].map(dim => dim.name)) === JSON.stringify(expected[axis]));
}

export async function applyCubeHierarchy(q, plan, { wait, verified, command }) {
  const expand = q.state === 'expand';
  const verb = expand ? 'Expand' : 'Collapse';
  const spec = { scope: q.scope, axis: q.axis ?? plan.axis, path: q.path, level: plan.level, state: q.state };
  if (q.scope === 'node') {
    if (plan.expanded !== expand) {
      await command({ ...spec, kind: 'transform', expand });
      await verified('node_state', spec, node => node.expanded === expand);
    }
    return { scope: q.scope, state: q.state, target_count: 1 };
  }
  let status = await wait('node_state', spec);
  if (!status.matches || expand && q.scope === 'dimension' && !status.target_count) {
    const toggle = q.scope === 'dimension'
      ? { dimension: q.dimension, axis: plan.axis, control: 'btnArrow', label: expand ? 'Развернуть' : 'Свернуть' }
      : { control: 'btn' + verb, item: 'mni' + verb + 'All' + { all: '', rows: 'Rows', columns: 'Cols' }[q.scope] };
    await command({ kind: 'menu', ...toggle });
    status = await verified('node_state', spec, state => state.matches);
  }
  return { scope: q.scope, state: q.state, target_count: status.target_count };
}

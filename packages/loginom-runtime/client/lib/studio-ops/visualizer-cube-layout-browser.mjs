// Functions passed here are serialized into the prepared Studio document.
export async function cubeLayoutSurface({ base, root, clear, isPauseMask, rt, task, step, arg }, summary, matrix, planAxes, hierarchy, reveal) {
  const cache = base.FCachedCubeView;
  const grid = base.FPivotGrid;
  const q = task.parameters;
  const receivers = { rows: 'Row', columns: 'Col', filters: 'Filter' };
  const collections = { rows: cache?.RowsDimensions, columns: cache?.ColsDimensions, filters: cache?.FreeDimensions };
  const names = Object.keys(receivers);
  const tid = el => el.getAttribute('data-tid');
  const end = (root, suffix) => rt.one(rt.all('[data-tid]', root)
    .filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const panel = base.Items?.cntRowsDimsPanel;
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
    if (overlay.foreignDialogs.length || overlay.menus.length
      || overlay.blockingMasks.some(mask => !isPauseMask(mask))
      || overlay.errorDialogs.some(dialog => dialog !== el)) return null;
    const yes = rt.inside(el, 'msgbox;tlb;yes');
    const cancel = rt.inside(el, 'msgbox;tlb;no') ?? rt.inside(el, 'msgbox;tlb;cancel');
    if (!yes || !cancel) return null;
    return rt.hitPoint(q.confirm_dependants ? yes : cancel);
  }
  if (step === 'menu_item') {
    const overlay = rt.classifyOverlays();
    const menu = commandMenu(arg)?.el?.dom ?? rt.one(overlay.menus, 'Cube menu');
    if (overlay.foreignDialogs.length || overlay.blockingMasks.some(mask => !isPauseMask(mask))
      || !rt.visible(menu)) return null;
    return rt.hitPoint(end(menu, arg.item));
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
    const [rows, columns, free] = await Promise.all(
      names.map(axis => collection(collections[axis])),
    );
    const nameOf = async dim => await dim.get_SourceName() || await dim.get_Name();
    const index = async dims => Promise.all(dims.map(async dim => [await nameOf(dim), dim]));
    const [rowList, colList, freeList] = await Promise.all([
      index(rows),
      index(columns),
      Promise.all(free.map(async dim => {
        const usable = typeof dim.get_FilterUsable === 'function' ? await dim.get_FilterUsable() : true;
        return [await nameOf(dim), dim, usable];
      })),
    ]);
    return {
      entries: { rows: rowList, columns: colList, filters: freeList.filter(([, , usable]) => usable !== false) },
      freeList,
    };
  }

  function sortOrder(value) {
    const orders = ['asc', 'desc', 'original', 'custom'];
    const index = typeof value === 'number' ? value : ['cdsoAsc', 'cdsoDesc', 'cdsoSource', 'cdsoCustom'].indexOf(value);
    return orders[index] ?? null;
  }

  const getSummaries = () => base.FCubeView?.get_Summaries?.();
  const factsAxis = async () => {
    const position = await (await getSummaries())?.get_CasePosition?.();
    if (position === 0 || position === 1) return position === 1 ? 'rows' : 'columns';
    const facts = end(root, 'pnlCaseItem');
    if (!facts) return null;
    return ['rows', 'columns'].find(axis => end(root, 'cnt' + receivers[axis] + 'CaseReciever')?.contains(facts)) ?? null;
  };
  const rowWidth = () => panel?.getWidth?.() ?? base.FRowsDimsPanelWidth ?? null;
  const widths = () => Array.isArray(grid?.FColumnWidths) ? grid.FColumnWidths : [];
  const fromCol = Number.isInteger(grid?.FromCol) && grid.FromCol > 0 ? grid.FromCol : 0;
  const visibleColumn = index => index >= fromCol && index - fromCol < widths().length;
  const fieldsOpen = () => {
    const params = base.Items?.pnlParams;
    if (!params) {
      const pressed = base.Items?.btnFields?.pressed;
      return typeof pressed === 'boolean' ? pressed : Boolean(end(root, 'pnlParams'));
    }
    const el = params.el?.dom;
    if (params.collapsed || params.isHidden?.() || !rt.visible(el)) return false;
    const rect = el.getBoundingClientRect?.();
    return !rect || (rect.width > 0 && rect.height > 0);
  };
  const headerTotals = () => ({
    rows: base.FPivotDataSource?.RowHeaderStore?.ItemsCount,
    cols: base.FPivotDataSource?.ColHeaderStore?.ItemsCount,
  });

  async function snapshot(entries) {
    const state = await summary(base);
    const fieldRows = records();
    if (!fieldRows || !grid) return null;
    const axisState = async axis => Promise.all(entries[axis].map(async ([name, dim]) => ({
      name, label: await dim.get_DisplayName(),
      sort: sortOrder(await dim.get_SortOrder()),
      is_filtered: await dim.get_FilterEnabled() ?? null,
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
    const facts_axis = await factsAxis();
    if (!clear()) return null;
    if (!state.auto_calculate) state.warnings.push('cube_calculation_suspended');
    if (Object.values(axes).flat().some(dim => dim.sort === null || dim.is_filtered === null))
      state.warnings.push('dimension_settings_unavailable');
    const totals = headerTotals();
    let window = matrix(grid, q, totals, q.action === 'read');
    if (q.action === 'read' && window.cells.some(row => row.some(cell => cell.value_kind === 'unavailable'))) {
      const rowOrigin = grid.FromRow ?? 0, colOrigin = grid.FromCol ?? 0;
      const { FCellRawData: raw, FRowHeadersRaw: rows, FColHeadersRaw: cols } = grid;
      const rawFirst = raw?.[0], rowFirst = rows?.[0], colFirst = cols?.[0];
      const ready = () => {
        const rowMoved = (grid.FromRow ?? 0) !== rowOrigin;
        const colMoved = (grid.FromCol ?? 0) !== colOrigin;
        // A viewport origin may move before Studio publishes the corresponding arrays.
        if (rowMoved && rows?.length < totals.rows && grid.FRowHeadersRaw === rows && rows?.[0] === rowFirst
          || colMoved && cols?.length < totals.cols && grid.FColHeadersRaw === cols && cols?.[0] === colFirst
          || (rowMoved || colMoved) && (raw?.length < totals.rows || rawFirst?.length < totals.cols)
            && grid.FCellRawData === raw && raw?.[0] === rawFirst) return false;
        const next = matrix(grid, q, totals, true);
        if (!next.cells[0]?.[0] || next.cells[0][0].value_kind === 'unavailable') return false;
        window = next;
        return rowMoved || colMoved || next.cells.every(row => row.every(cell => cell.value_kind !== 'unavailable'));
      };
      await reveal(grid, root, { row_index: q.row_offset, col_index: q.col_offset }, totals, ready, clear,
        task.deadline - 5000);
      if (!clear()) return null;
    }
    const widthOffset = grid.FromCol ?? 0;
    return { ...state, axes, fields, fields_total: fields.length, fields_truncated: false,
      facts, facts_axis, fields_panel_open: fieldsOpen(),
      ...(widthOffset > 0 ? { column_widths_offset: widthOffset } : {}),
      column_widths: [...widths()], rows_panel_width: rowWidth(), matrix: window };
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

  const { entries, freeList } = await inventory();
  const current = Object.fromEntries(names.map(axis => [axis, entries[axis].map(([name]) => name)]));
  if (step === 'snapshot') return snapshot(entries);
  if (step === 'layout_state') return { axes: current, facts_axis: await factsAxis() };
  if (step === 'node_state') return hierarchy(grid, arg, headerTotals());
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
      const level = current[axis].indexOf(q.dimension);
      return q.action === 'hierarchy' && level >= current[axis].length - 1 ? { target_count: 0 } : { axis, level };
    }
    if (q.action === 'hierarchy' && q.scope === 'node') {
      const node = hierarchy(grid, q);
      return node?.expandable ? node : { refusal: 'CUBE_NODE_NOT_FOUND' };
    }
    if (q.action === 'options') {
      const valid = value => Number.isInteger(value) && value >= 24 && value <= 1000;
      const cols = q.column_widths ?? [];
      if ((q.rows_panel_width !== undefined && !valid(q.rows_panel_width))
        || cols.some(item => !valid(item.width) || !visibleColumn(item.col_index))
        || new Set(cols.map(item => item.col_index)).size !== cols.length) return { refusal: 'CUBE_WIDTH_INVALID' };
    }
    return {};
  }

  if (step !== 'command') return null;
  const command = arg;
  const model = rt.requireSession({ allowNested: true }).model;
  rt.need(clear() && model.FViewDescList?.[model.FActiveViewGuid]?.BaseView === base,
    'The bound Cube changed or is covered');
  const updateCube = async fn => {
    if (typeof base.UpdateCubeView === 'function') return base.UpdateCubeView(fn);
    await fn();
  };
  if (command.kind === 'click') return rt.hitPoint(control(command));
  if (command.kind === 'menu') {
    const button = rt.native(control(command));
    if (button?.showMenu && !button.disabled && !button.isDisabled?.()) {
      button.showMenu();
      return true;
    }
    return rt.hitPoint(control(command));
  }
  if (command.kind === 'facts_axis') {
    const summaries = await getSummaries();
    await summaries.set_CasePosition(command.value === 'rows' ? 1 : 0);
    await base.RefreshCaseItem?.();
    await base.UpdatePivotGrid?.(0, true);
    return true;
  }
  if (command.kind === 'insert_dimension') {
    const dim = entries[command.axis].find(([name]) => name === command.dimension)?.[1];
    if (!dim) return null;
    let index = command.index;
    if (command.destination === 'filters') {
      // InsertAt positions the dimension in the raw list after removing it from its source.
      const remaining = freeList.filter(([name]) => name !== command.dimension);
      const target = remaining.filter(([, , usable]) => usable !== false)[index];
      index = target ? remaining.indexOf(target) : remaining.length;
    }
    await updateCube(async () => {
      await collections[command.destination].InsertAt(dim, index);
    });
    await base.FDDController.RefreshDimensionItems?.();
    await base.UpdatePivotGrid?.(0, true);
    return true;
  }
  if (command.kind === 'add') {
    const record = records()?.find(({ data }) => data.Name === command.dimension && data.IsFreeColumn);
    const zone = base.Items?.['cnt' + receivers[command.destination] + 'DropZone'];
    if (!record || !root.contains(zone?.el?.dom)) return null;
    if (command.destination === 'filters') {
      // Studio retains removed dimensions in FreeDimensions, where a grid drop does nothing.
      const existing = freeList.find(([name, , usable]) => name === command.dimension && usable === false)?.[1];
      if (existing) {
        await updateCube(async () => {
          await existing.set_FilterUsable(true);
        });
        await base.FDDController.RefreshDimensionItems?.();
        await base.UpdatePivotGrid?.(0, true);
        return true;
      }
    }
    await base.FDDController.EmulateDropFromColumnGrid(record, zone);
    return true;
  }
  if (command.kind === 'transform') {
    const node = hierarchy(grid, command);
    if (!node?.expandable) return null;
    const rows = command.axis === 'rows';
    const headers = rows ? grid.FRowHeadersRaw : grid.FColHeadersRaw;
    const method = rows ? 'TransformRowHeader' : 'TransformColHeader';
    await grid[method](headers[node.index], node.level, command.expand ? 'e' : 'c');
    return true;
  }
  if (command.kind === 'resize_column') {
    const { col_index: index, width } = command;
    rt.need(visibleColumn(index), 'Cube column unavailable');
    const gesture = resizeColumn(index - fromCol, width);
    if (gesture) return gesture;
    const dataSource = base.FPivotDataSource;
    const summaries = await getSummaries();
    if (cache.FColumnWidthMode === 1) {
      await summaries.set_CommonCaseWidth(width);
    } else {
      // -3 is the subfunction level. CaseStore uses absolute column indices.
      const sub = dataSource?.CaseStore?.GetRightMostSubFunction(-3, index);
      rt.need(Number.isSafeInteger(sub) && sub >= 0, 'Cube column fact unavailable');
      await summaries.SetSubFunctionWidth(sub, width);
    }
    await dataSource?.Refresh?.();
    await grid.DoRefresh(0, -2, false);
    return true;
  }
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
      if (wanted(name)) continue;
      await command({ kind: 'menu', axis, dimension: name, control: 'btnArrow', item: 'DestroyMniItemId' });
      current = await verified('layout_state', null, state => !state.axes[axis].includes(name),
        plan.dependencies.includes(name));
    }
  }
  for (const axis of axes) {
    const order = plan.axes[axis];
    for (const [i, name] of order.entries()) {
      let source = axes.find(axis => current.axes[axis].includes(name));
      if (!source) {
        await command({ kind: 'add', dimension: name, destination: axis });
        current = await verified('layout_state', null, state => state.axes[axis].includes(name));
        source = axis;
      }
      if (source !== axis || current.axes[axis][i] !== name) {
        await command({ kind: 'insert_dimension', axis: source, dimension: name, destination: axis, index: i });
        current = await verified('layout_state', null, state => state.axes[axis][i] === name
          && (source === axis || !state.axes[source].includes(name)));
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
    await command({ kind: 'facts_axis', value: q.facts_axis });
    await verified('layout_state', null, state => state.facts_axis === q.facts_axis && equal(state, expected));
  }
  return state => axes.every(axis => JSON.stringify(state.axes[axis].map(dim => dim.name)) === JSON.stringify(expected[axis]));
}

export async function applyCubeHierarchy(q, plan, { wait, verified, command }) {
  if (plan.target_count === 0) return { scope: q.scope, state: q.state, target_count: 0 };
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
  const hiddenTarget = expand && q.scope === 'dimension' && !status.target_count;
  if (!status.matches || hiddenTarget || status.incomplete) {
    const toggle = q.scope === 'dimension'
      ? { dimension: q.dimension, axis: plan.axis, control: 'btnArrow', item: 'mni' + verb }
      : { control: 'btn' + verb, item: 'mni' + verb + 'All' + { all: '', rows: 'Rows', columns: 'Cols' }[q.scope] };
    await command({ kind: 'menu', ...toggle });
    status = await verified('node_state', spec, state => state.matches && (!hiddenTarget || state.target_count > 0));
  }
  return { scope: q.scope, state: q.state, target_count: status.target_count };
}

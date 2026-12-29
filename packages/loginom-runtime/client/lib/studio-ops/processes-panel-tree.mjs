export function readProcessesTree(ui, panel, base, clean) {
  const {all, exact, one, native, need, text} = ui;
  const grids = ['treepanel;tree', 'grd;tbl'].map(suffix => one(exact(base + 'trpProgress;' + suffix, panel)));
  if (grids.some(grid => !grid)) return null;
  const [left, right] = grids;
  const cellBases = [...new Set([base, 'ConsoleForm;ProgressForm;'])];
  const cellPrefix = (tid, column) => {
    const suffix = 'col' + column + '_';
    const prefix = cellBases.find(candidate => tid.startsWith(candidate + suffix));
    return prefix && prefix + suffix;
  };
  const views = grids.map(native);
  const store = views[0]?.getStore?.();
  const root = store?.getRoot?.() ?? store?.getRootNode?.();
  if (store?.$className !== 'Ext.data.TreeStore' || views[1]?.getStore?.() !== store) return null;
  if (store.isLoading?.() || !root?.isModel || !root.data?.loaded || root.data.loading) return null;

  const tableRows = grids.map(grid => {
    const rows = new Map();
    for (const element of all('table.x-grid-item', grid)) {
      const id = element.getAttribute('data-recordid');
      need(id && !rows.has(id) && element.getAttribute('data-boundview') === grid.id, 'Invalid process view binding');
      rows.set(id, element);
    }
    return rows;
  });
  const cleanText = (element, limit = 160) => element ? clean(text(element), limit) : null;
  const timestamp = value => {
    if (value == null || value === '') return null;
    const time = typeof value === 'object' && typeof value.getTime === 'function' ? value.getTime() : NaN;
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  };
  const numeric = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const boolean = value => typeof value === 'boolean' ? value : null;
  const states = {0: 'not_started', 1: 'running', 3: 'completed', 4: 'cancelled',
    5: 'failed', 6: 'parent_cancelled', 7: 'parent_failed'};
  const rows = new Map();
  const recordIds = new Set();
  const walk = (parent, parentId, run, depth) => {
    need(depth <= 64 && Array.isArray(parent.childNodes), 'Invalid process tree depth or children');
    for (const record of parent.childNodes) {
      const d = record.data;
      const id = String(d?.id ?? '');
      const record_id = String(record.internalId ?? '');
      need(record.isModel && rows.size < 2000 && record_id && !recordIds.has(record_id) && !rows.has(id)
        && /^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(id) && id.length <= 128
        && (parentId ? id.slice(0, id.lastIndexOf('.')) === parentId && String(d.parentId) === parentId : !id.includes('.')),
      'Invalid or ambiguous process identity');
      recordIds.add(record_id);
      const start_time = timestamp(d.StartTime);
      const group = run ?? {run_record_id: record_id, run_start_time: start_time};
      const pair = tableRows.map(view => view.get(record_id));
      const [locked, normal] = pair;
      const leftCells = locked ? all('td[data-tid]', locked) : [];
      const rightCells = normal ? all('td[data-tid]', normal) : [];
      const cell = (name, cells = rightCells) => one(cells
        .filter(el => cellPrefix(el.getAttribute('data-tid'), name)));
      const cellPath = (element, column) => {
        if (!element) return null;
        const tid = element.getAttribute('data-tid');
        const prefix = cellPrefix(tid, column);
        return prefix ? tid.slice(prefix.length) : null;
      };
      const number = cell('Id', leftCells);
      const caption = cell('Process', leftCells);
      const progress = cell('Progress');
      const finish = cell('ProgressFinish');
      const percent = cell('Percent');
      const start = cell('ProgressStart');
      const processTime = cell('ProcessTime');
      // The pinned view may keep left-side focus when its first right column is clicked.
      const safeRightCells = [progress, start, finish, processTime, percent].filter(Boolean);
      const stateClasses = String(d.ProgressBarCls ?? '').split(/\s+/).filter(cls => /^bg-progress-ptps\w+$/.test(cls));
      const status = Number.isInteger(d.Status) ? d.Status : null;
      const lost = stateClasses.includes('bg-progress-ptpsNotResponding')
        || progress?.classList.contains('bg-progress-ptpsNotResponding');
      const state = lost ? 'not_responding' : states[status] ?? 'unknown';
      const finishTime = timestamp(d.FinishTime);
      const finishText = cleanText(finish);
      const remainingCell = finish && one(all('.bg-progress-grid-cell-remaining-time', finish));
      const leftIndex = locked?.getAttribute('data-recordindex');
      const idx = Number(leftIndex);
      const nativeIndex = leftIndex != null && Number.isSafeInteger(idx) && idx >= 0
        && normal?.getAttribute('data-recordindex') === leftIndex && store.getAt?.(idx) === record;
      const path = cellPath(caption, 'Process');
      const withoutRootSuffix = value => value?.replace(/^(Root>[^>]+)-[0-9]+(?=>|$)/, '$1');
      // Both locking views can renumber a root path after history eviction.
      const rooted = Boolean(nativeIndex && number && caption && progress && path?.startsWith('Root>')
        && text(number) === id && cellPath(number, 'Id') === path
        && withoutRootSuffix(cellPath(progress, 'Progress')) === withoutRootSuffix(path));
      const marked = (row, cls) => Boolean(row?.classList.contains(cls));
      const selectedLeft = marked(locked, 'x-grid-item-selected');
      const selectedRight = marked(normal, 'x-grid-item-selected');
      const focused = el => Boolean(el && (marked(el, 'x-grid-item-focused')
        || all('td.x-grid-item-focused', el).length > 0 || el.contains(document.activeElement)));
      const focusedLeft = focused(locked);
      const focusedRight = focused(normal);
      const expander = caption && one(all('.x-tree-expander', caption));
      const nodeText = caption && one(exact(caption.getAttribute('data-tid') + ';TreeText', caption));
      const error = cell('ErrorDetails');
      const actionIcon = (name, icon) => {
        const action = cell(name);
        return action && one(all('.' + icon, action).filter(el => !el.classList.contains('bg-action-col-icon-no')
          && !el.closest('.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]')));
      };
      const stop = actionIcon('ActionStop', 'bg-icon-stop');
      const remove = actionIcon('ActionDelete', 'bg-icon-delete');
      const target = {process_id: id, record_id, start_time, ...group};
      const row = {
        target, parent_id: parentId, depth, caption: clean(String(d.text ?? ''), 240),
        path: rooted ? clean(path, 240) : null,
        rendered: rooted, rendered_left: Boolean(locked), rendered_right: Boolean(normal),
        selected: selectedLeft && selectedRight, selected_left: selectedLeft, selected_right: selectedRight,
        focused: focusedLeft || focusedRight, focused_left: focusedLeft, focused_right: focusedRight,
        expanded: boolean(d.expanded), loaded: boolean(d.loaded), loading: d.loading === true, leaf: d.leaf === true,
        visible_in_model: boolean(d.visible), deleted: d.Deleted === true, child_count: record.childNodes?.length ?? 0,
        status_code: status, state, progress_class: stateClasses[0] ?? null,
        progress_width: progress ? one(all('.x-progress-bar', progress))?.style.width || null : null,
        infinite: boolean(d.InfiniteProcess), percent: typeof d.Percent === 'string' || typeof d.Percent === 'number'
          ? clean(String(d.Percent), 24) : null,
        percent_completed: numeric(d.PercentCompleted), percent_text: cleanText(percent, 24),
        start_text: cleanText(start), finish_time: finishTime, finish_text: finishText,
        process_time: numeric(d.ProcessTime), process_time_text: cleanText(processTime),
        remaining_ms: numeric(d.RemainingMs),
        finish_display: remainingCell && finishText ? (/^осталось:/i.test(finishText) ? 'remaining' : /^вычисление/i.test(finishText) ? 'calculating' : 'text')
          : finishText ? (finishTime ? 'finished' : 'text') : finish ? 'blank' : null,
        can_cancel: boolean(d.CanCancelProcess), can_delete: boolean(d.CanDeleteProcess),
        stop_icon: Boolean(stop), delete_icon: Boolean(remove),
        has_model_node: Boolean(d.ModelNode), has_exception: Boolean(d.ExceptionInfo?.Message || d.ExceptionInfo?.ExceptionClass),
        error_details: typeof d.ErrorDetails === 'string' ? clean(d.ErrorDetails, 320) : null,
      };
      rows.set(id, {row, record, locked, normal, number, safeRightCells, caption, nodeText, expander, error,
        stop, remove});
      walk(record, id, group, depth + 1);
    }
  };
  walk(root, null, null, 0);
  if (tableRows.some(view => [...view.keys()].some(id => !recordIds.has(id)))) return null;
  const count = store.getCount?.();
  need(Number.isSafeInteger(count) && count >= 0, 'Invalid process store count');
  const names = [['Id', 'Process'], ['Percent', 'Progress', 'ActionStop', 'ActionDelete',
    'ErrorDetails', 'ProgressStart', 'ProgressFinish', 'ProcessTime']];
  const columns = ['lockedHeaderCt', 'normalHeaderCt'].flatMap((suffix, index) => {
    const header = one(exact(base + suffix, panel));
    if (!header) return [];
    return names[index].flatMap(name => {
      const col = one(exact(base + 'col' + name, header));
      if (!col) return [];
      const hint = col.getAttribute('data-qtip') ?? all('[data-qtip]', col)[0]?.getAttribute('data-qtip');
      const bounds = col.getBoundingClientRect();
      return [{name, side: index === 0 ? 'left' : 'right', label: clean(text(col) || hint || '', 100),
        x: bounds.x, width: bounds.width}];
    });
  });
  const scrollers = views.map(view => view.getScrollable?.());
  const scroll = {
    left_x: numeric(scrollers[0]?.getPosition?.()?.x), right_x: numeric(scrollers[1]?.getPosition?.()?.x),
    right_max_x: numeric(scrollers[1]?.getMaxPosition?.()?.x),
  };
  return {rows, grids, left, right, count, columns, scroll, scroller: scrollers[1], rootId: String(root.internalId ?? '')};
}

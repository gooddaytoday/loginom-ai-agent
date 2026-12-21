export function schedulerStore(ui, ctx) {
  const {stage, task, expected, state, activeTab, details, tid, matches, expectedRecords, inventory, norm} = ctx;
  const {need, native, inside} = ui;
  const kind = expected?.kind ?? activeTab;
  if (!kind || kind !== activeTab) return null;
  const log = kind === 'log';
  const name = log ? 'LogEntries' : 'ActiveSessions';
  const grid = native(inside(details, tid + ';' + name));
  const store = grid?.getStore?.();
  if (!store) return null;
  need(!log || store.isBufferedStore === true && (store.getRemoteSort?.() ?? store.remoteSort) === true &&
    (store.getPageSize?.() ?? store.pageSize) === 25, 'The scheduler history buffer is unavailable');
  const scope = expectedRecords();
  const inScope = () => matches(scope);
  const selectedGuids = scope[0].isRoot?.() === true ? null : new Set(scope.map(record => norm(record.data.Guid)));

  if (stage === 'store:watch') {
    state.watch?.dispose();
    need(typeof store.on === 'function' && typeof store.un === 'function', 'The scheduler store load cannot be attributed');
    const watch = {store, grid, scope, fresh: false, generation: 0};
    const listeners = [];
    let restore;
    const listen = (event, fn) => {
      store.on(event, fn);
      listeners.push([event, fn]);
    };
    const reset = () => {
      watch.fresh = false;
      watch.generation++;
      watch.pending = null;
      watch.request = null;
      watch.params = null;
      watch.grouped = null;
    };
    watch.reset = reset;
    const before = (_store, operation) => {
      reset();
      watch.request = inScope() ? operation : null;
    };
    const loaded = (_store, _records, success, operation) => {
      if (operation && operation === watch.request && inScope()) {
        watch.fresh = success === true;
        if (log && watch.fresh) {
          // A per-load Studio job filter must accompany subsequent prefetches.
          const params = operation.getParams?.();
          if (params) {
            watch.params = {...params};
            const proxy = store.getProxy?.();
            for (const paging of [proxy?.getPageParam?.(), proxy?.getStartParam?.(), proxy?.getLimitParam?.()]) {
              if (paging) delete watch.params[paging];
            }
          }
        }
      }
    };
    listen('clear', reset);
    if (!log && scope.length > 1) {
      const original = store.loadData;
      need(typeof original === 'function', 'The grouped active store is unavailable');
      const ownMethod = Object.hasOwn(store, 'loadData');
      store.loadData = function (...args) {
        reset();
        const grouped = {expectedCount: Array.isArray(args[0]) ? args[0].length : null, append: Boolean(args[1])};
        const result = original.apply(this, args);
        watch.grouped = grouped;
        watch.fresh = inScope();
        return result;
      };
      restore = () => {
        if (ownMethod) store.loadData = original;
        else delete store.loadData;
      };
    } else {
      listen('beforeload', before);
      listen('load', loaded);
      if (log) {
        const first = operation => (operation?.getStart?.() ?? operation?.start) === 0;
        listen('beforeprefetch', (_store, operation) => { if (first(operation)) before(_store, operation); });
        listen('prefetch', (_store, records, success, operation) => {
          if (first(operation)) loaded(_store, records, success, operation);
        });
      }
    }
    watch.dispose = () => {
      for (const [event, fn] of listeners) store.un(event, fn);
      restore?.();
    };
    state.watch = watch;
    return true;
  }

  const watch = state.watch;
  const fresh = watch?.store === store && watch.grid === grid && scope.length === watch.scope.length &&
    scope.every(record => watch.scope.includes(record)) && inScope() && watch.fresh;

  if (stage === 'store:sort') {
    ctx.exact();
    if (log && (!fresh || store.isLoading?.())) return null;
    const {property, direction} = task.parameters;
    const sorters = store.getSorters?.();
    need(sorters, 'The scheduler sort state is unavailable');
    if (property === null) {
      state.sortProperty = null;
      sorters.removeAll();
      return true;
    }
    const column = grid.getColumnManager?.()?.getColumns().find(col =>
      col.itemId === property || col.getItemId?.() === property || col.getReference?.() === property ||
      col.el?.dom?.getAttribute('data-tid')?.endsWith(';' + property));
    const field = column?.getSortParam?.() ?? column?.getDataIndex?.() ?? column?.dataIndex;
    need(Object.hasOwn(task.columns[kind], property) && column && column.sortable !== false &&
      typeof field === 'string' && field, 'The requested scheduler column cannot be sorted');
    state.sortProperty = field;
    if (log) {
      const current = sorters.first?.();
      if (sorters.getCount?.() === 1 && current?.getProperty?.() === field &&
          current.getDirection?.() === direction) return true;
      // Re-arm the existing observers before sorting without disturbing the server's selected scope.
      watch.reset();
      store.sort(field, direction, 'replace');
    } else if (typeof column.sort === 'function') column.sort(direction);
    else store.sort(field, direction, 'replace');
    return true;
  }

  if (!fresh) return null;

  if (stage === 'store:sorted') {
    const sorters = store.getSorters?.();
    if (log && (sorters?.getCount?.() !== 1 || store.isLoading?.())) return null;
    const sorter = sorters?.first?.();
    const property = sorter?.getProperty?.() ?? null;
    const direction = sorter?.getDirection?.() ?? null;
    const requested = task.parameters.property;
    return property === state.sortProperty &&
      (requested === null || direction === task.parameters.direction) ? {property: requested, direction} : null;
  }
  const guids = new Set(inventory.map(({item}) => norm(item.guid)));
  const view = grid.getView?.();
  const scalar = value => value?.toISOString && Number.isFinite(value.getTime()) ? value.toISOString() :
    ['number', 'string', 'boolean'].includes(typeof value) ? value : null;
  const keys = log ?
    ['Guid', 'UserName', 'JobGuid', 'JobCaption', 'SessionID', 'Status', 'StartTime', 'FinishTime', 'ProcessTime', 'ErrorMessage'] :
    ['Guid', 'ItemIndex', 'JobGuid', 'JobCaption', 'SessionID', 'StartTime', 'ProcessTime', 'PercentCompleted', 'PercentCompletedFloat'];
  const project = record => {
    const data = record?.data;
    if (!data || !norm(data.Guid) || !norm(data.JobGuid) || !Number.isSafeInteger(data.SessionID) ||
        data.SessionID <= 0 && !(log && data.SessionID === -1 && data.Status === 0) ||
        log && data.SessionID > 0 && ![3, 4, 5].includes(data.Status) ||
        selectedGuids && !selectedGuids.has(norm(data.JobGuid))) return null;
    const item = Object.fromEntries(keys.map(key => [key, scalar(data[key])]));
    if (log) {
      const row = view?.getNode?.(record);
      item.record_kind = data.SessionID === -1 ? 'skipped_overlap' : 'session';
      item.missing_job = !guids.has(norm(data.JobGuid)) ||
        Boolean(row && view.getRecord(row) === record && (row.matches('.bg-log-no-job') || row.querySelectorAll('.bg-log-no-job').length));
    }
    return item;
  };

  if (stage === 'store:active') {
    if (store.isLoading?.()) return null;
    const maxItems = 1000;
    if (scope.length <= 1 || !watch.grouped) {
      const rows = ui.readCompleteStoreRows(store, {maxItems});
      return {complete: rows.complete, items: rows.items.map(project)};
    }

    // Grouped ActiveSessions uses loadData, which leaves proxy load totals and flags stale.
    const {append, expectedCount} = watch.grouped;
    const incomplete = {complete: false, items: []};
    if (append !== false || !Number.isSafeInteger(expectedCount) || store.getRemoteFilter?.() === true ||
        store.isBufferedStore === true || store.getProxy?.()?.enablePaging === true) return incomplete;
    const collection = store.getData?.();
    const items = collection?.items;
    if (!Array.isArray(items) || items.length !== store.getCount?.() ||
        items.length !== expectedCount || items.length > maxItems) return incomplete;
    const source = collection?.getSource?.();
    if (Array.isArray(source?.items)) {
      if (source.items.length !== items.length) return incomplete;
      const remaining = new Set(source.items);
      if (!items.every(record => remaining.delete(record)) || remaining.size !== 0) return incomplete;
    } else if (store.isFiltered?.() === true) return incomplete;
    return {complete: true, items: items.map(project)};
  }
  if (stage === 'store:window') {
    const total = store.getTotalCount?.();
    const model = grid.getSelectionModel?.();
    const selection_mode = model?.getSelectionMode?.() ?? model?.mode;
    need(Number.isSafeInteger(total) && total >= 0 && selection_mode === 'SINGLE', 'The history total or selection mode is unverified');
    const {start, length} = expected;
    const end = Math.min(start + length, total) - 1;
    const head = {total, selection_mode, generation: watch.generation};
    if (end < start) return {...head, items: []};
    need(typeof store.getAt === 'function' && typeof store.prefetchPage === 'function', 'The history range cannot be verified');
    const records = [];
    for (let index = start; index <= end; index++) {
      const record = store.getAt(index);
      if (!record) {
        const page = Math.floor(index / 25) + 1;
        if (watch.pending !== page) {
          watch.pending = page;
          store.prefetchPage(page, watch.params ? {params: {...watch.params}} : undefined);
        }
        return null;
      }
      records.push(record);
    }
    return {...head, items: records.map(project)};
  }

  if (stage === 'store:row') {
    const {index, item, handle} = expected;
    const record = log ? store.getAt?.(index) : store.getData?.().items?.find(record =>
      norm(record.data.Guid) === norm(item.Guid));
    const row = record && view?.getNode?.(record);
    const destination = log ? index : record;
    let target = row;
    if (row && handle === 'error') {
      target = ui.one(ui.all('.x-grid-cell-colErrorMessage.bg-link', row), 'error link');
    } else if (row && handle === 'stop') {
      const cell = ui.one(ui.all('.x-grid-cell-colStopSession', row), 'stop cell');
      target = cell && ui.one(ui.all('.x-action-col-icon.bg-icon-stop', cell), 'stop icon');
    }
    let point = ui.hitPoint(target);
    if (!point && row && !handle && state.revealing === destination) {
      point = ui.hitPoint(ui.all('.x-grid-cell', row)[0]);
    }
    if (!ui.visible(row) || !point) {
      need(destination !== undefined && typeof grid.ensureVisible === 'function', 'The addressed session row cannot be revealed');
      if (state.revealing !== destination) {
        grid.ensureVisible(destination);
        state.revealing = destination;
      }
      return null;
    }
    const actual = project(record);
    need(actual && norm(actual.Guid) === norm(item.Guid) && norm(actual.JobGuid) === norm(item.JobGuid) &&
      actual.SessionID === item.SessionID && (!log || actual.Status === item.Status &&
        actual.ErrorMessage === item.ErrorMessage), 'The addressed session changed');
    need(view.getRecord(row) === record, 'The visible row no longer represents the addressed session');
    if (handle === 'error') {
      state.opening = 'error';
      return {point};
    }
    if (handle === 'stop') {
      const owner = inventory.filter(({item}) => norm(item.guid) === norm(actual.JobGuid));
      need(owner.length === 1 && owner[0].item.user_name === task.account, 'The session owner could not be verified');
      return ctx.click(target);
    }
    state.rowJob = actual.JobGuid;
    return {point};
  }
  throw Error('Unknown scheduler store step');
}

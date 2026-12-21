export function readStorageFavorites(ui, prefix, allowed, retained, surfaceOnly = false) {
  const {need, one, exact, inside, native, visible} = ui;
  const tid = retained?.tid ?? prefix + ';FavoritesForm';
  const root = retained?.root ?? one(exact(tid));
  if (!root) return null;
  const list = retained?.list ?? inside(root, tid + ';cntTile;ListView;tbl');
  const view = native(list);
  const store = view?.getStore?.();
  if (surfaceOnly) {
    const ready = view?.$className === 'Ext.view.Table' && store
      && typeof view.getNode === 'function' && typeof view.getRecord === 'function';
    return ready ? {root, list, view, store} : {root};
  }
  let mode = retained?.mode;
  if (retained) {
    need(list?.isConnected && root.contains(list) && view === retained.view && store === retained.store,
      'The observed Favorites store is no longer available');
  } else {
    const tile = native(inside(root, tid + ';btnTile'));
    const table = native(inside(root, tid + ';btnTable'));
    const tiles = root.classList.contains('bg-listview-tiles') || list?.classList.contains('bg-listview-tiles')
      || ui.all('.bg-listview-tiles', root).length > 0;
    need(tile?.pressed === tiles && table?.pressed === !tiles, 'The Favorites view mode is unverified');
    mode = tiles ? 'tile' : 'table';
  }
  function readCompleteFavoritesRows(store, maxItems) {
    if (!store || typeof store.getRange !== 'function' || typeof store.getCount !== 'function'
      || store.isLoading?.() === true || store.isBufferedStore || store.getRemoteFilter?.() === true
      || store.getProxy?.()?.enablePaging === true) return null;
    const count = store.getCount();
    if (!Number.isSafeInteger(count) || count < 0 || count > maxItems) return null;
    const items = store.getRange();
    if (!Array.isArray(items) || items.length !== count) return null;
    const total = store.getTotalCount?.();
    // The local Favorites store can contain rows without ever loading from a proxy.
    if (total != null && total !== count
      && !(total === 0 && store.isLoaded?.() === false && !store.loadCount)) return null;
    const collection = store.getData?.();
    const source = collection?.getSource?.();
    if ([collection, source].some(rows => rows && (!Array.isArray(rows.items) || rows.items.length !== count))
      || !source && store.isFiltered?.() === true) return null;
    if (source) {
      const remaining = new Set(source.items);
      if (!items.every(record => remaining.delete(record)) || remaining.size) return null;
    }
    return items;
  }
  const records = readCompleteFavoritesRows(store, 10000);
  need(records && typeof view.getNode === 'function' && typeof view.getRecord === 'function',
    'The complete bookmark store is unverified');

  const byPath = new Map();
  const ids = new Set();
  const foreign = [];
  const foreignIds = [];
  for (const record of records) {
    const {id, Title: name, Description: path, Data, IconCls, Deletable} = record.data ?? {};
    const qtip = Data?.data?.qtip;
    if (![path, qtip].some(value => typeof value === 'string' && allowed(value.replace(/\/$/, '')))) {
      const identity = [name, path, qtip, IconCls, Deletable];
      foreign.push(JSON.stringify(identity));
      foreignIds.push(JSON.stringify([id, ...identity]));
      continue;
    }
    need((typeof id === 'string' || Number.isSafeInteger(id)) && !ids.has(id)
      && typeof path === 'string' && path.length <= 1024 && path.startsWith('/') && path === qtip,
    'Bookmark identity or exact path is unverified');
    const folder = path.endsWith('/');
    const normalized = folder ? path.slice(0, -1) : path;
    need(name === normalized.split('/').at(-1) && !!name && !byPath.has(normalized)
      && typeof IconCls === 'string' && IconCls.split(/\s+/).includes('listviewform-image-folder-shortcut') === folder,
    'Bookmark name, type or unique path is unverified');
    const node = view.getNode(record);
    if (visible(node)) {
      need(list.contains(node) && view.getRecord(node) === record && record.internalId != null
        && node.getAttribute('data-recordid') === String(record.internalId),
      'A visible bookmark differs from its record');
    }
    ids.add(id);
    byPath.set(normalized, {id, record, node, normalized, entry: {name, path, kind: folder ? 'folder' : 'file'}});
  }

  return {root, tid, list, view, store, byPath, mode, foreign: JSON.stringify(foreignIds.sort()),
    foreignEntries: JSON.stringify(foreign.sort()),
    entries: [...byPath.values()].map(row => row.entry)};
}

export function storageFavoritesCommand(ui, before, request, task, readFavorites) {
  const {need, one, exact, control, native, text} = ui;
  const treeTid = (before.form ? before.filesTid : 'MF') + ';MapTreeForm';
  const branchTid = treeTid + ';colNavigation_Сервер>Файлы';
  const treeEntry = () => one(exact(branchTid + '>Избранное;TreeText'));
  const usable = element => element && !element.closest('.x-item-disabled,[aria-disabled="true"]');
  const collapsedExpander = () => {
    const expander = one(exact(branchTid + ';TreeExpander'));
    if (!expander) return null;
    const store = native(one(exact(treeTid + ';tree')))?.getStore?.();
    const root = store?.getRoot?.();
    need(store?.$className === 'bg.app.MapTreeStore' && typeof root?.cascadeBy === 'function',
      'The Files branch is unverified');
    const branches = [];
    root.cascadeBy(node => {
      if (node.get?.('text') === 'Файлы' && node.parentNode?.get?.('text') === 'Сервер') branches.push(node);
    });
    const branch = one(branches, 'Files branch');
    const expanded = branch?.isExpanded?.();
    need(typeof expanded === 'boolean' && usable(expander), 'The Files expander is unavailable');
    return expanded ? null : expander;
  };
  const preservesTabs = state => before.tabs.every(tab => tab.isConnected) && state.prepared.tab === before.prepared.tab;
  const preservesOtherTabs = state => state.prepared.tab === before.prepared.tab && before.tab !== before.prepared.tab
    && before.tabs.every(tab => tab === before.tab || tab.isConnected);

  const sameRoster = (current, baseline, except = null, sizeDelta = 0) => current && baseline
    && (current.store === baseline.store ? current.foreign === baseline.foreign
      : current.foreignEntries === baseline.foreignEntries)
    && current.byPath.size === baseline.byPath.size + sizeDelta
    && [...baseline.byPath].every(([path, row]) => {
      const retained = current.byPath.get(path);
      return path === except ? !retained : retained && (current.store !== baseline.store || retained.id === row.id)
        && retained.entry.path === row.entry.path && retained.entry.name === row.entry.name && retained.entry.kind === row.entry.kind;
    });
  const clickMenu = (target, validate, findItem, point = ui.hitPoint(target)) => {
    need(point && validate() && !ui.filesOverlays(before.formEl).hasBlockingOverlay, 'The context target changed');
    target.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2,
      clientX: point.x, clientY: point.y}));
    const menu = one(exact('mn'));
    const component = native(menu);
    const overlays = ui.filesOverlays(before.formEl);
    need(component?.$className === 'Ext.menu.Menu' && overlays.menus.length === 1 && overlays.menus[0] === menu
      && !overlays.dialogs.length && !overlays.blockingMasks.length, 'The context menu is unverified');
    try {
      const item = findItem(menu);
      need(item && control(menu, item.getAttribute('data-tid')) === item && !native(item).isDisabled?.() && validate(),
        'The selected context action is unavailable');
      item.click();
    } finally {
      if (ui.visible(menu) && native(menu) === component) component.hide();
    }
  };

  if (['favorite_remove', 'favorite_go', 'favorite_clear_cancel'].includes(request.command)) {
    const clear = request.command === 'favorite_clear_cancel';
    const go = request.command === 'favorite_go';
    const remove = go ? request.on_missing === 'remove' : !clear && request.confirm === true;
    const favorites = before.favorites;
    const target = clear ? null : favorites?.byPath.get(request.path.replace(/\/$/, ''));
    const element = clear ? favorites?.list : target?.node;
    const backgroundPoint = () => {
      const empty = ({x, y}) => {
        const hit = document.elementFromPoint(x, y);
        return hit && element.contains(hit) && !hit.closest('[data-recordid]');
      };
      const center = ui.hitPoint(element);
      if (center && empty(center)) return center;
      if (!ui.visible(element) || !usable(element)) return null;
      const rect = element.getBoundingClientRect();
      if (rect.height <= 12) return null;
      const bottom = {x: rect.x + rect.width / 2, y: rect.bottom - 12};
      return empty(bottom) ? bottom : null;
    };
    need((clear ? backgroundPoint() : ui.hitPoint(element)) && (clear || target?.entry.path === request.path
      && (go && !remove || target.record.data.Deletable === true)),
    'The exact removable bookmark is not mounted');
    const destination = go ? request.path.slice(0, request.path.lastIndexOf('/')) : null;
    need(!go || before.allowed(destination), 'The bookmark destination is outside the assigned directories');
    const isolatedTarget = () => {
      const current = readFavorites(ui, before.prefix, before.allowed);
      const selection = favorites.view.getSelectionModel?.()?.getSelection?.();
      return current?.view === favorites.view && sameRoster(current, favorites)
        && (clear || current.byPath.get(target.normalized)?.node === target.node && selection?.length === 1
          && selection[0] === target.record);
    };
    const matchesMenuLabel = (item, labelPattern, domPattern = labelPattern) => {
      if (!item || !domPattern.test(text(item))) return false;
      const label = native(item)?.text;
      return label == null || typeof label === 'string' && labelPattern.test(label.replace(/\s+/g, ' ').trim());
    };
    let answered = false;
    let msgPrefix;
    return {
      perform() {
        const point = clear ? backgroundPoint() : ui.hitPoint(element);
        need(point, 'The Favorites context target is not reachable');
        if (!clear) {
          for (const type of ['mousedown', 'mouseup', 'click']) {
            element.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, view: globalThis.window, button: 0,
              clientX: point.x, clientY: point.y}));
          }
          element.click();
        }
        clickMenu(element, () => isolatedTarget() && before.workspace.getActiveTab() === before.card
          && before.card.Controller === before.controller, menu => {
          if (go) return one(['mn;mn.i', 'mn;mn.i-1', 'mn;mn.i-2'].map(tid => ui.inside(menu, tid))
            .filter(item => matchesMenuLabel(item, /^Перейти$/, /^Перейти(?:\s*Enter)?$/)));
          if (clear) {
            const item = ui.inside(menu, 'mn;mn.i');
            return matchesMenuLabel(item, /^Очистить избранное(?:…|\.\.\.)?$/i) ? item : null;
          }
          const item = control(menu, 'mn;btnDelete');
          need(matchesMenuLabel(item, /^Убрать из избранного$/, /^Убрать из избранного(?:\s*Delete)?$/),
            'Owned Studio control unavailable: mn;btnDelete');
          return item;
        }, clear ? point : ui.hitPoint(element));
      },
      dialog() {
        if (answered) return null;
        const heading = one(ui.all('[data-tid]').filter(el => !el.closest('.x-hidden-offsets')
          && /^msgbox(?:-\d+)?;p\.h;p\.t$/.test(el.getAttribute('data-tid'))), 'MessageBox title');
        const box = heading?.closest('.x-window,.x-message-box,[role="dialog"],[role="alertdialog"]');
        const overlays = ui.filesOverlays(before.formEl);
        if (!box || overlays.dialogs.length !== 1 || overlays.dialogs[0] !== box
          || box.matches('.bg-notify-msg-color-error')) return null;
        const component = native(box);
        const title = text(heading);
        msgPrefix = heading.getAttribute('data-tid').split(';')[0];
        const toolbar = msgPrefix + ';tlb;';
        const messageEl = ui.inside(box, msgPrefix + ';cnt;cnt;cmp');
        const message = text(messageEl);
        let matchesQuestion = message === (clear ? 'Очистить список избранных файлов и папок?'
          : 'Вы действительно хотите убрать выбранные элементы из "Избранного"?');
        if (go) {
          const parts = target.entry.kind === 'folder'
            ? ['Не удалось найти папку "' + request.path + '".', 'Возможно, она была переименована, перемещена или удалена.',
              'Вы хотите удалить её из списка избранных?']
            : ['Не удалось найти файл "' + request.path + '".', 'Возможно, он был переименован, перемещен или удален.',
              'Вы хотите удалить его из списка избранных?'];
          // ExtJS renders the line breaks as <br>, which textContent omits.
          matchesQuestion = ['', ' '].some(separator => message === parts.join(separator).replace(/\s+/g, ' '));
        }
        if (component?.$className !== 'Ext.window.MessageBox' || title !== 'Loginom 7.4.2'
          || (component.getTitle?.() ?? title) !== title
          || !matchesQuestion
          || (go && !messageEl?.textContent.includes('"' + request.path + '"'))
          || ui.all('[data-tid]', box).some(element => {
            const tid = element.getAttribute('data-tid');
            return tid.startsWith(toolbar) && tid !== toolbar + 'yes' && tid !== toolbar + 'no';
          })) return null;
        const yes = control(box, toolbar + 'yes', clear ? 'Очистить' : go ? 'Удалить' : 'Убрать');
        const no = control(box, toolbar + 'no', go ? 'Оставить' : 'Нет');
        return native(yes).isDisabled?.() || native(no).isDisabled?.() ? null : box;
      },
      advance(state, dialog) {
        if (!dialog) return false;
        need(state.card === before.card && state.favorites?.root === favorites.root && isolatedTarget(),
          'The bookmark confirmation context changed');
        const button = control(dialog, msgPrefix + (remove ? ';tlb;yes' : ';tlb;no'));
        answered = true;
        button.click();
        return true;
      },
      verified: state => {
        if (answered) return state.card === before.card && state.favorites?.root === favorites.root
          && sameRoster(state.favorites, favorites, remove ? target.normalized : null, remove ? -1 : 0);
        return go && (state.tab === before.tab ? preservesTabs(state) : preservesOtherTabs(state))
          && state.directory === destination
          && (target.entry.kind === 'folder' || state.entries.some(entry => entry.kind === 'file' && entry.path === request.path && entry.selected && entry.focused));
      },
      result: () => ({bookmark_result: go
        ? (answered ? (remove ? 'missing_removed' : 'missing_kept') : 'navigated')
        : (remove ? 'removed' : 'cancelled')}),
    };
  }

  if (before.favorites) return {};
  need(before.preparedWorkflow || before.directory !== undefined, 'Files or the prepared scenario is required');
  const entry = treeEntry();
  const expander = entry ? null : collapsedExpander();
  const toolbar = 'MF;cntMain;tlbMainToolbar';
  const navigator = entry || expander || before.form || one(exact(treeTid + ';tree'))
    ? null : control(one(exact(toolbar)), toolbar + ';btnNavigator');
  need(entry ? usable(entry) && text(entry) === 'Избранное'
    : expander || navigator && !native(navigator).isDisabled?.(), 'The Favorites tree entry is unavailable');
  const add = request.command === 'favorite_add';
  const normalized = add ? request.path.replace(/\/$/, '') : null;
  const target = add ? before.rows?.find(({entry}) => entry.path === normalized && entry.kind !== 'parent'
    && request.path === entry.path + (entry.kind === 'folder' ? '/' : '')) : null;
  const previous = before.prep.storageBrowseFavorites;
  let baseline;
  let duplicate;
  if (add) {
    need(target?.cell && before.allowed(normalized) && ui.hitPoint(target.cell)
      && previous?.prepared === before.prepared, 'Observe the Favorites roster and the exact Files row first');
    const old = previous.view;
    if (old.list?.isConnected) baseline = readFavorites(ui, before.prefix, before.allowed, old);
    else if (!old.root?.isConnected && previous.card === before.card && previous.tab === before.tab) baseline = old;
    need(sameRoster(baseline, previous.view), 'The previously observed Favorites roster changed');
    duplicate = baseline.byPath.get(normalized);
    need(!duplicate || duplicate.entry.path === request.path, 'The bookmark path has an ambiguous type');
  }
  const reused = add ? baseline : previous?.prepared === before.prepared ? previous.view : null;
  const addBookmark = () => {
    const {record} = target;
    const fileScope = () => {
      const current = before.form.FFileSenderManager.CurrentDirectory;
      return before.workspace.getActiveTab() === before.card && before.card.Controller === before.controller
        && before.controller.FController === before.form
        && (current === '/' ? current : current?.replace(/\/$/, '')) === before.directory;
    };
    need(fileScope() && before.view.getStore() === before.store
      && before.view.getRecord(target.node) === record && record.data.FilePath === request.path,
    'The Files row changed before adding the bookmark');
    target.cell.click();
    const validSelection = () => {
      const selected = before.view.getSelectionModel?.()?.getSelection?.();
      const model = ui.readCompleteStoreRows(before.store, {maxItems: 10000});
      return fileScope() && before.view.getStore() === before.store && model.complete
        && selected?.length === 1 && selected[0] === record && before.view.getRecord(target.node) === record
        && selected[0].data.FilePath === request.path && model.items.includes(selected[0])
        && model.items.every(record => record === selected[0] || record.data.Checked === false)
        && (previous.view.list?.isConnected
          ? sameRoster(readFavorites(ui, before.prefix, before.allowed, previous.view), baseline)
          : !previous.view.root?.isConnected && previous.card === before.card && previous.tab === before.tab);
    };
    clickMenu(target.cell, validSelection, menu => control(menu, 'mn;btnAddToFavorites', 'Добавить в избранное'));
    const overlays = ui.filesOverlays(before.formEl);
    const isTransientRootMask = mask => mask.getAttribute('data-tid') === 'MF'
      && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg):not(.bg-mask-slow)');
    need(fileScope() && !overlays.foreignDialogs.length && !overlays.menus.length
      && overlays.blockingMasks.every(isTransientRootMask), 'The Files context changed after adding the bookmark');
    return overlays.blockingMasks.length > 0;
  };
  let bookmarked = !add || !!duplicate;
  let opened = false;
  let boundSurface;
  let expanded = false;
  const open = target => {
    const isFavorite = element => usable(element) && text(element) === 'Избранное';
    need(isFavorite(target), 'The Favorites tree entry is unavailable');
    if (!bookmarked) {
      const masked = addBookmark();
      bookmarked = true;
      if (masked) return;
      need(treeEntry() === target && isFavorite(target), 'The Favorites tree entry changed after adding the bookmark');
    }
    opened = true;
    target.click();
  };
  const expand = target => {
    expanded = true;
    target.click();
  };
  const visitTree = () => {
    const target = treeEntry();
    if (target) open(target);
    else if (!expanded) {
      const control = collapsedExpander();
      if (control) expand(control);
    }
  };
  const matchesGesture = state => {
    if (!opened || !state.tab.isConnected || state.prepared.tab !== before.prepared.tab) return false;
    const allTabsKept = before.tabs.every(tab => tab.isConnected);
    const added = state.tabs.filter(tab => !before.tabs.includes(tab));
    if (state.tab === before.tab) return allTabsKept && !!before.form && state.card === before.card && added.length === 0;
    if (added.length) return allTabsKept && added.length === 1 && added[0] === state.tab;
    if (!reused || state.tab !== previous.tab || state.card !== previous.card) return false;
    if (!(before.form ? preservesOtherTabs(state) : allTabsKept)) return false;
    const surface = state.favorites ?? state.favoritesSurface;
    return surface?.root === reused.root && surface.list === reused.list
      && surface.view === reused.view && surface.store === reused.store;
  };
  return {
    perform() {
      if (navigator) navigator.click();
      else visitTree();
    },
    dialog() {
      if (opened || !navigator) return null;
      const panel = one(exact('MF;MapTreeForm'));
      const component = native(panel);
      return component?.$className === 'bg.app.view.MapTreeForm' && component.modal === true ? panel : null;
    },
    advance(state) {
      if (opened) return;
      need(state.card === before.card && state.controller === before.controller && state.form === before.form
        && state.directory === before.directory && preservesTabs(state), 'The source tab changed while opening Favorites');
      visitTree();
    },
    recoveryTarget(state) {
      if (!matchesGesture(state)) return false;
      const surface = state.favorites ?? state.favoritesSurface;
      if (surface?.view?.$className !== 'Ext.view.Table') return false;
      boundSurface = surface;
      return true;
    },
    verified(state) {
      const current = state.favorites;
      if (!matchesGesture(state) || !current || !boundSurface
        || current.root !== boundSurface.root || current.list !== boundSurface.list
        || current.view !== boundSurface.view || current.store !== boundSurface.store) return false;
      return !add || sameRoster(current, baseline, null, duplicate ? 0 : 1)
        && current.byPath.get(normalized)?.entry.path === request.path;
    },
    ...(add ? {details: {bookmark_result: duplicate ? 'already_present' : 'added'}} : {}),
  };
}

export function storageBrowseCommand(ui, before, request, task) {
  const {need, control} = ui;
  const {store, formEl, filesTid} = before;
  const clickAtCenter = element => {
    const rect = element.getBoundingClientRect();
    const clientX = rect.x + rect.width / 2;
    const clientY = rect.y + rect.height / 2;
    for (const type of ['mousedown', 'mouseup', 'click']) {
      element.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, view: window, button: 0, clientX, clientY}));
    }
  };
  if (request.command === 'favorites_view') {
    const favorites = before.favorites;
    need(favorites && ['tile', 'table'].includes(request.view), 'An explicit Favorites view is required');
    if (favorites.mode === request.view) return {};
    const button = control(favorites.root, favorites.tid + (request.view === 'tile' ? ';btnTile' : ';btnTable'));
    return {
      perform: () => button.click(),
      verified: after => after.favorites?.root === favorites.root && after.favorites.mode === request.view
        && after.favorites.foreign === favorites.foreign && after.favorites.byPath.size === favorites.byPath.size
        && [...favorites.byPath].every(([path, row]) => {
          const retained = after.favorites.byPath.get(path);
          return retained?.id === row.id && retained.entry.path === row.entry.path;
        }),
    };
  }
  if (request.command === 'open') {
    need(before.preparedWorkflow || before.directory !== undefined || before.favorites, 'Files requires the prepared workflow or a verified Files tab');
    if (before.form && before.directory === '/') return {};
    const toolbarTid = 'MF;cntMain;tlbMainToolbar';
    const toolbar = ui.one(ui.exact(toolbarTid));
    const button = control(toolbar, toolbarTid + ';btnFilestorage');
    const sourceTab = before.tab;
    const workspaceTabs = () => [...document.querySelectorAll('[data-tid]')].filter(tab =>
      /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(tab.getAttribute('data-tid')));
    const tabElements = workspaceTabs();
    const tabTids = new Set(tabElements.map(tab => tab.getAttribute('data-tid')));
    const cards = before.workspace.items?.items;
    const rootOf = form => form?.FView?.el?.dom ?? form?.View?.el?.dom;
    const sourceController = before.controller;
    const sourceForm = sourceController?.FController;
    const preparedTab = before.prepared.tab;
    const fromWorkflow = before.preparedWorkflow && !before.favorites && before.directory === undefined;
    const fromFavorites = before.favorites && sourceTab !== preparedTab
      && sourceForm?.constructor?.name === 'FavoritesForm' && rootOf(sourceForm) === before.favorites.root;
    const roster = (fromWorkflow || fromFavorites) && Array.isArray(cards)
      ? cards.map(card => {
        const controller = card.Controller;
        const form = controller?.FController;
        return {card, tab: card.tab, element: card.tab?.el?.dom, controller, form, root: rootOf(form)};
      }) : [];
    const filesCards = roster.filter(({form}) => form?.constructor?.name === 'FileStorageForm');
    const isNonRoot = path => typeof path === 'string' && path.startsWith('/') && path !== '/';
    let existing = null;
    for (const snapshot of filesCards) {
      const {form, root} = snapshot;
      const sender = form.FFileSenderManager;
      const directory = sender?.CurrentDirectory;
      if (isNonRoot(directory)) continue;
      const liveRoot = directory === '/' && root?.isConnected;
      const dormant = !sender && !root;
      if (existing || (!liveRoot && !dormant)) {
        existing = null;
        break;
      }
      existing = snapshot;
    }
    const existingTid = existing?.element?.getAttribute('data-tid');
    const preparedCard = roster.find(({element}) => element === preparedTab);
    const preparedWorkflow = before.prepared.nodeTargetWorkflowNode ?? before.prepared.stepWorkflowNode;
    const workflow = sourceController?.Node?.data?.node;
    const owner = before.prepared.stepSession;
    const packageNode = before.prepared.packageNode;
    const reopenedFiles = after => {
      if (!existing || after.card !== existing.card || after.tab !== existing.element || after.tabTid !== existingTid
        || after.controller !== existing.controller || after.form !== existing.form
        || (after.directory !== undefined && after.directory !== '/')) return false;
      const root = rootOf(after.form);
      if (!root?.isConnected || (existing.root && root !== existing.root)) return false;
      const currentCards = after.workspace.items?.items;
      const currentTabs = workspaceTabs();
      const retained = roster.some(({card}) => card === before.card)
        && after.prepared.stepSession === owner && after.prepared.packageNode === packageNode
        && currentCards?.length === roster.length
        && roster.every((snapshot, index) => {
          const {card, tab, element, controller, form, root} = snapshot;
          return currentCards[index] === card && card.tab === tab && tab?.el?.dom === element
            && card.Controller === controller && controller?.FController === form
            && (snapshot === existing || rootOf(form) === root);
        })
        && tabElements.length === currentTabs.length && tabElements.every(tab => currentTabs.includes(tab));
      if (!retained || !filesCards.every(snapshot => {
        const directory = snapshot.form.FFileSenderManager?.CurrentDirectory;
        return snapshot === existing ? directory === '/' : isNonRoot(directory);
      })) return false;
      if (fromFavorites) return after.prepared.tab === preparedTab
        && preparedWorkflow && (after.prepared.nodeTargetWorkflowNode ?? after.prepared.stepWorkflowNode) === preparedWorkflow
        && preparedCard?.controller?.Node?.data?.node === preparedWorkflow && rootOf(sourceForm)?.isConnected;
      return workflow && after.prepared.tab === sourceTab
        && (after.prepared.nodeTargetWorkflowNode ?? after.prepared.stepWorkflowNode) === workflow
        && sourceController.Node?.data?.node === workflow;
    };
    const openedFiles = after => {
      if (!after.form || !after.tab.isConnected || !after.prepared.tab.isConnected
        || after.tab === sourceTab || !before.tabs.every(tab => tab.isConnected)) return false;
      if (tabElements.includes(after.tab)) return reopenedFiles(after);
      return !tabTids.has(after.tabTid) && after.tabs.filter(tab => !before.tabs.includes(tab)).length === 1;
    };
    return {
      perform: () => button.click(),
      recoveryTarget: openedFiles,
      verified: after => openedFiles(after) && after.directory === '/',
    };
  }
  if (request.command === 'return') {
    const target = before.prepared.tab;
    need((before.directory !== undefined || before.favorites) && before.tab !== target && ui.visible(target)
      && !target.closest('.x-item-disabled,[aria-disabled="true"]'), 'The prepared scenario tab is unavailable');
    const verified = after => after.tab === target && after.preparedWorkflow && before.tab.isConnected;
    return {
      perform: () => target.click(),
      recoveryTarget: verified,
      verified,
    };
  }
  if (request.command === 'refresh') {
    const button = control(formEl, filesTid + ';btnRefresh');
    const loadCount = store.loadCount;
    need(Number.isSafeInteger(loadCount), 'Missing Files load generation');
    return {
      perform: () => button.click(),
      verified: after => {
        if (after.store !== store || store.loadCount <= loadCount) return false;
        const prior = new Map(before.entries.map(entry => [entry.path, entry]));
        return after.entries.every(entry => {
          const previous = prior.get(entry.path);
          return entry.selected === (previous?.selected ?? false) && entry.checked === (previous?.checked ?? false);
        });
      },
    };
  }
  if (request.command === 'check_all') {
    need(before.directory !== '/' && typeof request.checked === 'boolean', 'Check all requires an assigned folder');
    const order = JSON.stringify(before.entries.map(entry => entry.path));
    const sorters = JSON.stringify(before.sorters);
    if (before.entries.every(entry => entry.checked === request.checked)) return {};
    need(request.checked === !before.entries.some(entry => entry.checked), 'Clear the partial checkbox group first');
    const header = control(formEl, filesTid + ';colCheck');
    const icon = ui.one(ui.all('.bg-gridheader-checker-icon', header));
    need(icon, 'The header checker is unavailable');
    return {
      perform: () => icon.click(),
      verified: after => after.entries.every(entry => entry.checked === request.checked)
        && JSON.stringify(after.entries.map(entry => entry.path)) === order
        && JSON.stringify(after.sorters) === sorters,
    };
  }
  if (request.command === 'sort') {
    const findHeader = state => state.headers.find(item => item.column === request.column);
    const header = findHeader(before);
    need(header?.first, 'The requested sort column is hidden or unavailable');
    const opposite = direction => direction === 'ASC' ? 'DESC' : 'ASC';
    const confirmed = (state, direction) => {
      const current = findHeader(state);
      return current?.direction === direction
        && !current.element.classList.contains('x-column-header-sort-' + opposite(direction))
        && state.sorters.some(sorter => sorter.property === header.property && sorter.direction === direction);
    };
    const loadCount = store.loadCount;
    const rows = new Map(before.rows.map(({record, entry}) => [record, entry]));
    const sameModel = after => after.grid === before.grid && after.view === before.view && after.store === store
      && after.directory === before.directory && store.loadCount === loadCount && after.rows.length === rows.size
      && after.rows.every(({record, entry}) => {
        const prior = rows.get(record);
        return prior?.path === entry.path && prior.kind === entry.kind
          && prior.selected === entry.selected && prior.checked === entry.checked;
      });
    if (request.direction && header.direction) {
      need(confirmed(before, header.direction), 'The current sort arrow differs from the Files sorters');
      if (request.direction === header.direction)
        return {verified: after => sameModel(after) && confirmed(after, request.direction)};
    }
    const sortLabel = (state, item) => {
      const element = control(state.formEl, item.element.getAttribute('data-tid'));
      const label = ui.one(ui.all('.x-column-header-text-inner', element));
      need(element === item.element && label && !label.closest('.bg-gridheader-checker-icon'),
        'The sort label is unavailable');
      return label;
    };
    const label = sortLabel(before, header);
    let expected = header.direction ? opposite(header.direction) : header.first;
    const target = request.direction ?? expected;
    return {
      perform: () => clickAtCenter(label),
      advance: expected === target ? undefined : after => {
        if (expected === target || !sameModel(after) || !confirmed(after, expected)) return false;
        const nextLabel = sortLabel(after, findHeader(after));
        expected = target;
        clickAtCenter(nextLabel);
        return true;
      },
      verified: after => expected === target && sameModel(after) && confirmed(after, target),
    };
  }
  const exactRow = before.rows?.find(row => row.entry.name === request.name && before.entries.includes(row.entry));
  if (request.command === 'open_package') {
    need(exactRow?.cell && exactRow.entry.kind === 'file' && exactRow.entry.path === task.packagePath
      && !exactRow.cell.closest('.x-item-disabled,[aria-disabled="true"]'),
    'The exact LGP file is not visibly bound to the assigned package path');
    const verified = after => after.activePackage && (!before.packageMatch || after.activePackage === before.packageMatch)
      && before.packages.every(pkg => after.packages.includes(pkg))
      && before.tabs.every(tab => tab.isConnected) && after.prepared.tab === before.prepared.tab;
    return {
      perform: () => exactRow.cell.dispatchEvent(new MouseEvent('dblclick', {bubbles: true})),
      recoveryTarget: verified,
      verified,
      result: after => ({package_ref: {
        path: task.packagePath, read_only: after.activePackage.ReadOnly, already_open: before.packageMatch !== null,
      }}),
    };
  }
  if (request.command === 'full_paths') {
    const targets = request.name !== undefined
      ? (exactRow ? [exactRow.entry] : [])
      : before.rows.filter(row => row.entry.selected).map(row => row.entry);
    need(targets.length > 0 && targets.every(entry => before.allowed(entry.path))
      && (request.name !== undefined || before.rows.every(row => !row.entry.checked || targets.includes(row.entry))),
    'The exact selected paths must be within assigned directories');
    return {details: {full_paths: targets.map(entry => entry.path + (entry.kind === 'file' ? '' : '/')).join('\n')}};
  }
  const select = (row, details, range = null, state = before) => {
    need(row?.cell && !row.cell.closest('.x-item-disabled,[aria-disabled="true"]'), 'The exact row is not rendered');
    const pickedBefore = state.rows.filter(({entry}) => entry.selected);
    const uncheckFirst = !range && pickedBefore.length === 1 && row.entry.selected && row.entry.checked;
    const icon = uncheckFirst ? ui.one(ui.all('.x-grid-checkcolumn', row.node)) : null;
    if (uncheckFirst) {
      need(icon && !icon.closest('.x-item-disabled,.x-grid-checkcolumn-disabled,[aria-disabled="true"]')
        && icon.classList.contains('x-grid-checkcolumn-checked'), 'The row checkbox differs from its record');
    }
    const {grid, view, store, directory} = state;
    const loadCount = store.loadCount;
    const sameModel = after => after.grid === grid && after.view === view && after.store === store
      && after.directory === directory && after.store.loadCount === loadCount;
    let reselected = false;
    return {
      details,
      perform() {
        if (uncheckFirst) clickAtCenter(icon);
        else if (range) row.cell.dispatchEvent(new MouseEvent('click', {bubbles: true, shiftKey: true}));
        else row.cell.click();
      },
      advance: uncheckFirst ? after => {
        need(sameModel(after), 'The Files model changed during selection');
        if (reselected) return false;
        const current = after.rows.find(({record, entry}) => record === row.record
          && entry.path === row.entry.path && entry.kind === row.entry.kind);
        need(current, 'The exact row changed during selection');
        if (current.entry.checked || current.entry.selected) return false;
        need(current.cell && !current.cell.closest('.x-item-disabled,[aria-disabled="true"]'), 'The exact row is not rendered');
        reselected = true;
        current.cell.click();
        return true;
      } : undefined,
      verified: after => {
        if (uncheckFirst && (!reselected || !sameModel(after))) return false;
        const picked = after.entries.filter(entry => entry.selected).map(entry => entry.path);
        const focused = after.entries.some(entry => entry.path === row.entry.path && entry.kind === row.entry.kind && entry.focused);
        return focused && (range ? picked.length === range.length && range.every(path => picked.includes(path))
          : picked.length === 1 && picked[0] === row.entry.path && !after.rows.some(({entry}) => entry.checked));
      },
    };
  };
  if (request.command === 'select') return select(exactRow);
  if (request.command === 'extend') {
    const anchor = before.rows.filter(({entry}) => entry.selected);
    need(exactRow?.cell && exactRow.entry.kind !== 'parent'
      && !exactRow.cell.closest('.x-item-disabled,[aria-disabled="true"]')
      && anchor.length === 1 && anchor[0] !== exactRow && anchor[0].entry.kind !== 'parent'
      && anchor[0].entry.focused && before.allowed(anchor[0].entry.path)
      && before.rows.every(({entry}) => !entry.checked), 'Extend requires a single focused and unmarked anchor');
    const paths = [anchor[0].entry.path, exactRow.entry.path];
    return {
      perform: () => exactRow.cell.dispatchEvent(new MouseEvent('click', {bubbles: true, ctrlKey: true})),
      verified: after => after.rows.every(({entry}) => entry.selected === paths.includes(entry.path)
        && entry.checked === paths.includes(entry.path) && entry.focused === (entry.path === exactRow.entry.path))
        && paths.every(path => after.rows.some(({entry}) => entry.path === path)),
    };
  }
  if (request.command === 'search') {
    need(typeof request.query === 'string' && !/[\x00-\x1f\x7f]/.test(request.query), 'An explicit search prefix is required');
    const query = request.query.toLocaleLowerCase('ru-RU');
    const rows = before.rows.filter(row => before.entries.includes(row.entry));
    const matches = query ? rows.filter(row => row.entry.kind !== 'parent'
      && row.entry.name.toLocaleLowerCase('ru-RU').startsWith(query)) : [];
    const details = {matches: matches.map(row => row.entry.path)};
    if (!matches.length) return {details};
    const focused = rows.findIndex(row => row.entry.focused);
    const target = matches.find(row => rows.indexOf(row) >= focused) ?? matches[0];
    if (target.entry.focused && target.entry.selected && before.rows.every(({entry}) => !entry.checked)) return {details};
    if (target.cell) return select(target, details);

    const {view, grid} = before;
    const panel = view.ownerGrid;
    need(panel?.getView?.() === view && panel.getStore?.() === store
      && typeof panel.ensureVisible === 'function', 'The native Files grid cannot reveal the search target');
    const index = before.rows.indexOf(target);
    const loadCount = store.loadCount;
    const sameModel = after => after.grid === grid && after.view === view && after.store === store
      && after.directory === before.directory && store.loadCount === loadCount
      && after.rows.length === before.rows.length
      && after.rows.every((row, i) => row.record === before.rows[i].record
        && row.entry.path === before.rows[i].entry.path && row.entry.kind === before.rows[i].entry.kind);
    let renderedNode;
    let selection;
    return {
      details,
      perform() {
        panel.ensureVisible(target.record, {animate: false, select: false, focus: false,
          callback(success, record, node) {
            if (success && record === target.record) renderedNode = node;
          }});
      },
      advance(after) {
        need(sameModel(after), 'The Files model changed during search');
        if (selection) return selection.advance?.(after) ?? false;
        if (!renderedNode) return false;
        const row = after.rows[index];
        need(row.node === renderedNode && grid.contains(row.node) && view.getRecord(row.node) === target.record,
          'The native search row changed');
        selection = select(row, {}, null, after);
        selection.perform();
        return true;
      },
      verified: after => !!selection && sameModel(after) && selection.verified(after),
    };
  }
  if (request.command === 'check') {
    need(exactRow?.node && typeof request.checked === 'boolean' && before.directory !== '/', 'An exact mounted row is required');
    if (exactRow.entry.checked === request.checked) return {};
    const icon = ui.one(ui.all('.x-grid-checkcolumn', exactRow.node));
    need(icon && !icon.closest('.x-item-disabled,.x-grid-checkcolumn-disabled,[aria-disabled="true"]')
      && icon.classList.contains('x-grid-checkcolumn-checked') === exactRow.entry.checked,
    'The row checkbox differs from its record');
    const expected = before.entries.filter(entry => entry === exactRow.entry ? request.checked : entry.checked)
      .map(entry => entry.path);
    return {
      perform: () => clickAtCenter(icon),
      verified: after => {
        const checked = after.entries.filter(entry => entry.checked).map(entry => entry.path);
        return checked.length === expected.length && expected.every(path => checked.includes(path));
      },
    };
  }
  if (request.command === 'range' || request.command === 'move') {
    need(before.directory !== '/', 'Selection movement requires an assigned folder');
    const rows = before.rows;
    const index = rows.findIndex(row => row.entry.focused);
    if (!rows.length) return {};
    if (request.command === 'range') {
      need(index >= 0 && exactRow && rows[index].entry.selected
        && rows.filter(row => row.entry.selected).length === 1,
      'The range requires one focused and selected anchor and an exact endpoint');
      const target = rows.indexOf(exactRow);
      const range = rows.slice(Math.min(index, target), Math.max(index, target) + 1).map(row => row.entry.path);
      return select(exactRow, {}, range);
    }
    const last = rows.length - 1;
    const target = {
      first: 0, last, previous: Math.max(index - 1, 0), next: Math.min(index + 1, last),
    }[request.movement];
    need(Number.isInteger(target), 'An explicit movement is required');
    return target === index && rows[target].entry.selected && rows.every(({entry}) => !entry.checked)
      ? {} : select(rows[target]);
  }
  if (request.command === 'navigate') {
    const {destination} = request;
    need(destination !== before.directory && (destination === '/' || before.allowed(destination)),
      'The destination is outside the assigned directories');
    const loadCount = store.loadCount;
    need(Number.isSafeInteger(loadCount), 'Missing Files load generation');
    const ancestor = destination === '/' || before.directory.startsWith(destination + '/');
    const button = ancestor ? before.crumbs[destination === '/' ? 0 : destination.slice(1).split('/').length] : null;
    const row = before.rows.find(row => row.entry.path === destination && row.entry.kind === 'folder');
    const direct = !ancestor && !row && task.roots.includes(destination);
    const switcher = direct ? ui.one(ui.all('.navigation-panel-btn-switch', before.bar)) : null;
    if (ancestor) {
      need(button && control(before.bar, button.getAttribute('data-tid')) === button,
        'The destination breadcrumb is unverified');
    } else if (direct) {
      need(switcher && !switcher.closest('.x-item-disabled,[aria-disabled="true"]'), 'The address editor is unavailable');
    } else {
      need(row?.cell && !row.cell.closest('.x-item-disabled,[aria-disabled="true"]'),
        'The assigned child directory is not rendered');
    }
    const enterAddress = () => {
      switcher.click();
      const editor = ui.one(ui.all('[data-tid]', before.bar).filter(element =>
        element.getAttribute('data-tid').endsWith(';inputItem')));
      const input = editor ? ui.one(ui.all('input', editor)) : null;
      const checkEditor = () => need(input && ui.visible(input) && !input.disabled && !input.readOnly
        && ui.native(editor)?.isXType?.('combobox') && before.workspace.getActiveTab() === before.card
        && before.card.Controller === before.controller && before.controller.FController === before.form
        && !ui.filesOverlays(formEl).hasBlockingOverlay, 'The Files address input is unverified');
      checkEditor();
      const separator = String.fromCharCode(92);
      input.value = separator + 'Файлы' + destination.replaceAll('/', separator);
      input.dispatchEvent(new Event('input', {bubbles: true}));
      checkEditor();
      input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 13,
        which: 13, bubbles: true, cancelable: true}));
    };
    return {
      destination,
      perform: () => {
        if (ancestor) button.click();
        else if (direct) enterAddress();
        else row.cell.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
      },
      verified: after => after.directory === destination && (after.store !== store || store.loadCount > loadCount),
    };
  }
  throw Error('Unsupported Files command');
}

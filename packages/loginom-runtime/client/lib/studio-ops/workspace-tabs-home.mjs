export async function* workspaceHomeAction({ui, input, before, state, wait, dispatch, sameSnapshot, sameWorkspace, sameEntry, sameList}) {
  const {need} = ui;
  const origin = before.active;
  const formTid = origin?.output.form_tid;
  const fromList = input.command === 'package_list_open_cancel';
  need(fromList ? before.grid?.kind === 'packages'
    : formTid?.endsWith(';HomePage') && origin.output.icon === 'maptree-icon-homepage' && !origin.pkg,
  'WORKSPACE_PACKAGE_ENTRY_NOT_ACTIVE');
  const form = ui.inside(origin.card.el.dom, formTid);
  const draft = input.command === 'home_create_draft';
  const opensFile = input.command === 'home_open_file';
  const opening = opensFile || fromList || input.dialog === 'open';
  const click = element => {
    if (!input.modifier || input.modifier === 'plain') element.click();
    else element.dispatchEvent(new MouseEvent('click', {ctrlKey: true, bubbles: true, cancelable: true}));
  };
  const path = input.package_path;
  const matching = before.packages.filter((_, index) => before.output.packages[index].path === path);
  const pkgBefore = path ? ui.one(matching, 'open package path') : null;
  const isScenario = entry => entry?.output.form_tid?.endsWith(';ModelForm')
    && entry.output.icon === 'maptree-icon-workflow';
  const existing = pkgBefore && ui.one(before.entries.filter(entry => entry.pkg === pkgBefore
    && isScenario(entry) && entry.chain.length <= 3), 'open package scenario');
  const openScope = 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED';
  const trackOpened = state.trackNewCard(openScope);
  const opened = (onDialog, leaving = null) => wait(next => {
    const {dialogs, menus, blockingMasks} = next.overlays;
    const refusalReady = onDialog?.(next);
    if (refusalReady !== undefined) return refusalReady;
    const added = next.packages.filter(pkg => !before.packages.includes(pkg));
    const samePackage = pkg => {
      const old = before.output.packages[before.packages.indexOf(pkg)];
      const current = next.output.packages[next.packages.indexOf(pkg)];
      return JSON.stringify(old) === JSON.stringify(current);
    };
    const others = before.entries.filter(entry => entry !== origin);
    const newTabs = next.entries.filter(entry => !before.entries.some(old => state.sameCard(old, entry)));
    const [created] = newTabs;
    const target = pkgBefore ?? added[0];
    const pkg = next.output.packages[next.packages.indexOf(target)];
    const keepHome = ['ctrl', 'middle'].includes(input.modifier);
    const homeTabs = next.entries.filter(entry => entry.output.form_tid?.endsWith(';HomePage'));
    const homeAsRequested = keepHome ? homeTabs.length === 1 && sameEntry(homeTabs[0], origin) : homeTabs.length === 0;
    need(next.root === before.root && before.packages.every(samePackage) && added.length <= (pkgBefore ? 0 : 1)
      && newTabs.length <= (existing ? 0 : 1)
      && (!created || (!created.pkg || created.pkg === target)
        && (!created.output.form_tid || created.output.form_tid === created.output.card_tid + ';ModelForm')
        && (!created.output.icon || created.output.icon === 'maptree-icon-workflow'))
      && sameList(others, next.entries.filter(entry => others.some(old => old.card === entry.card)),
        (a, b) => sameEntry(a, b) && a.form === b.form && state.sameCard(a, b))
      && next.entries.filter(entry => entry.card === origin.card).every(entry =>
        sameEntry(origin, entry) && state.sameCard(origin, entry) && origin.form === entry.form)
      && dialogs.every(dialog => dialog === leaving?.element) && menus.every(menu => menu === leaving?.element),
    openScope);
    trackOpened(created);
    const {active} = next;
    const masks = state.withoutRecentCleanMask(active, blockingMasks.filter(mask =>
      mask !== leaving?.backdrop || !state.isPlainBackdrop(mask)));
    // A recent Ctrl-open can mask Home before the refusal dialog exists.
    if (onDialog && (state.isTransitionMask(masks, origin.cardEl) || state.isTransitionMask(masks, form))) {
      need(sameSnapshot(before, next) && active.form === form && active.output.form_tid === formTid, openScope);
      return false;
    }
    const targetReady = homeAsRequested && isScenario(active)
      && active.pkg === target && (existing ? sameEntry(active, existing) : active === created)
      && (draft ? pkg?.path === null && pkg.read_only === false : pkg?.path === path);
    if (targetReady && !dialogs.length && !menus.length
      && active.output.form_tid === active.output.card_tid + ';ModelForm' && active.chain.length <= 3
      && state.isTransitionMask(masks, active.form)) {
      need(next.hash === before.hash, openScope);
      return false;
    }
    if (!state.readyAfterMask(masks, openScope) || ui.visible(leaving?.element) || ui.visible(leaving?.backdrop)) return false;
    return targetReady;
  }, 'WORKSPACE_HOME_OPEN_UNCONFIRMED');

  if (['recent_open', 'recent_remove'].includes(input.command)) {
    const surface = before.grid;
    const target = surface?.output.find(row => row.id === input.row_id && row.path === path);
    need(target, 'WORKSPACE_RECENT_ROW_UNAVAILABLE');
    const record = surface.records[surface.values.findIndex(row => row.id === input.row_id)];
    const view = surface.grid.getView?.();
    const row = view?.getNode?.(record);
    const cell = row && ui.one(ui.all('[data-tid]', row).filter(element =>
      element.getAttribute('data-tid').startsWith(formTid + ';colPackageName_')), 'recent package name cell');
    const point = () => {
      need(ui.visible(row) && surface.element.contains(row) && view.getRecord(row) === record
        && cell && row.contains(cell) && ui.text(cell) === target.name
        && (cell.getAttribute('data-qtip') ?? cell.getAttribute('title')) === path,
      'WORKSPACE_RECENT_ROW_UNVERIFIED');
      const hit = ui.hitPoint(cell);
      need(hit, 'WORKSPACE_RECENT_ROW_UNVERIFIED');
      return hit;
    };
    point();
    const storage = await state.conn.Session.get_FileStorage?.();
    state.read();
    const exists = await storage?.FileExists?.(path);
    const removing = input.command === 'recent_remove';
    need(exists === true || exists === false && !removing && existing, 'WORKSPACE_RECENT_FILE_UNAVAILABLE');
    const context = !removing && input.modifier === 'context';
    const middle = !removing && input.modifier === 'middle';
    if (!removing && !middle && !context) {
      point();
      dispatch(() => click(cell));
      if (input.modifier !== 'ctrl' || pkgBefore) return opened();

      const title = 'Не удалось найти файл';
      const message = `${title} "${path}". Возможно, он переименован, перемещён или удалён. Вы хотите удалить этот пакет из списка недавних пакетов?`;
      const ownedRefusal = next => {
        const {dialogs, menus, blockingMasks} = next.overlays;
        const masks = state.withoutRecentCleanMask(next.active, blockingMasks);
        const [dialog] = dialogs;
        const cmp = ui.native(dialog);
        const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
        const front = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
        const backdrop = manager?.mask?.dom;
        need(sameSnapshot(before, next) && next.grid.element === surface.element
          && next.active.form === form && next.active.output.form_tid === formTid && dialogs.length === 1 && !menus.length
          && dialog.matches('.x-message-box') && dialog.getAttribute('data-tid') === null
          && cmp?.$className === 'Ext.window.MessageBox' && cmp.modal === true && front === cmp
          && masks.includes(backdrop)
          && state.isPlainBackdrop(backdrop)
          && ui.text(ui.inside(dialog, 'msgbox-1;p.h;p.t')) === title
          && ui.inside(dialog, 'msgbox-1;cnt;cnt;cmp')?.textContent.trim() === message
          && ui.text(ui.inside(dialog, 'msgbox-1;tlb;yes')) === 'Удалить',
        'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        const no = ui.control(dialog, 'msgbox-1;tlb;no', 'Нет');
        return {dialog, backdrop, no, ready: state.readyAfterMask(masks.filter(mask => mask !== backdrop), openScope)};
      };
      let refusal;
      const probeRefusal = next => {
        if (!refusal && !next.overlays.dialogs.length) return undefined;
        const current = ownedRefusal(next);
        need(!refusal || current.dialog === refusal.dialog && current.backdrop === refusal.backdrop
          && current.no === refusal.no, openScope);
        refusal = current;
        return current.ready;
      };
      const reached = await opened(probeRefusal);
      if (!refusal) return reached;
      await wait(next => {
        if (!probeRefusal(next)) return false;
        refusal.no.click();
        return true;
      }, 'WORKSPACE_HOME_OPEN_UNCONFIRMED');

      const settled = next => {
        const {menus, dialogs, blockingMasks} = next.overlays;
        need(sameWorkspace(before, next) && next.active.form === form && next.active.output.form_tid === formTid
          && !menus.length && dialogs.every(dialog => dialog === refusal.dialog), openScope);
        const masks = state.withoutRecentCleanMask(next.active, blockingMasks.filter(mask =>
          mask !== refusal.backdrop || !state.isPlainBackdrop(mask)));
        if (!state.readyAfterMask(masks, openScope) || next.output.blocked || !next.grid) return false;
        need(sameSnapshot(before, next) && next.grid.element === surface.element, 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        const selected = surface.grid.getSelectionModel?.()?.getSelection?.();
        return !ui.visible(refusal.dialog) && selected?.length === 0 && row.contains(document.activeElement);
      };
      const refusalCode = 'WORKSPACE_RECENT_REFUSAL_UNCONFIRMED';
      await wait(settled, refusalCode);
      need(await storage.FileExists(path) === true, refusalCode);
      return {...await wait(settled, refusalCode), recentOpenRefused: true};
    }

    const readFile = async () => {
      const mode = globalThis.bg?.TBGFileOpenMode?.fomRead;
      const sharing = globalThis.bg?.TBGShareFileMode?.sfmShareDenyWrite;
      const release = globalThis.ReleaseObject;
      state.guard();
      need(Number.isInteger(mode) && Number.isInteger(sharing) && typeof release === 'function',
        'WORKSPACE_RECENT_FILE_UNVERIFIED');
      const stream = await storage.OpenFile(path, mode, sharing);
      need(stream, 'WORKSPACE_RECENT_FILE_UNVERIFIED');
      try {
        state.guard();
        const info = await storage.GetFileInfo(path);
        need(info, 'WORKSPACE_RECENT_FILE_UNVERIFIED');
        let size;
        let modified;
        try {
          size = await info.Size;
          modified = (await info.Time)?.getTime();
          need(Number.isSafeInteger(size) && size >= 0 && size <= 8 * 1024 * 1024 && Number.isFinite(modified),
            'WORKSPACE_RECENT_FILE_UNVERIFIED');
        } finally {
          await release(info, true);
        }
        const bytes = new Uint8Array(size);
        for (let offset = 0; offset < size; offset += 16384) {
          state.guard();
          await stream.ReadBuffer(bytes.subarray(offset, offset + 16384));
        }
        state.guard();
        return {size, modified, bytes};
      } finally {
        await release(stream, true);
      }
    };
    const file = removing ? await readFile() : null;
    const hit = dispatch(point);
    const clicked = yield {...hit, button: middle ? 'middle' : 'right'};
    need(clicked, 'WORKSPACE_RECENT_GESTURE_UNCONFIRMED');
    if (middle) return opened();
    let menu;
    const menuTid = 'mnRecentPackages';
    const menuCode = 'WORKSPACE_RECENT_CONTEXT_CHANGED';
    const ownedMenu = next => {
      need(sameSnapshot(before, next) && next.active.form === form && !next.overlays.dialogs.length, menuCode);
      const current = ui.one(ui.exact(menuTid), 'recent packages menu');
      need(!menu || menu === current, menuCode);
      menu ??= current;
      if (menu || next.overlays.menus.length) {
        const selected = surface.grid.getSelectionModel?.()?.getSelection?.();
        need(menu && next.overlays.menus.length === 1 && next.overlays.menus[0] === menu
          && selected?.length === 1 && selected[0] === record, menuCode);
      }
      return state.readyAfterMask(state.withoutRecentCleanMask(next.active, next.overlays.blockingMasks), menuCode) && !!menu;
    };
    await wait(next => {
      if (!ownedMenu(next)) return false;
      ui.control(menu, menuTid + (removing ? ';mniRemoveRecord' : ';mniOpen')).click();
      return true;
    }, 'WORKSPACE_RECENT_MENU_UNAVAILABLE');
    if (!removing) return opened(null, {element: menu});
    const expected = surface.values.filter(row => row.id !== input.row_id);
    const removed = await wait(next => {
      need(sameWorkspace(before, next) && next.grid?.grid === surface.grid && !next.overlays.dialogs.length,
        'WORKSPACE_RECENT_SCOPE_CHANGED');
      return !next.output.blocked && JSON.stringify(next.grid.values) === JSON.stringify(expected);
    }, 'WORKSPACE_RECENT_REMOVE_UNCONFIRMED');
    const after = await readFile();
    need(after.size === file.size && after.modified === file.modified && file.bytes.every((byte, i) => byte === after.bytes[i])
      && sameSnapshot(removed, state.read()), 'WORKSPACE_RECENT_FILE_CHANGED');
    return removed;
  }

  let storage;
  if (opensFile) {
    storage = await state.conn.Session.get_FileStorage?.();
    state.read();
    need(await storage?.FileExists?.(path) === true, 'WORKSPACE_HOME_FILE_UNAVAILABLE');
  }
  const suffix = fromList ? 'btnOpen' : draft ? 'btnCreateUnsavedPackage' : opening ? 'btnOpenPackage' : 'btnCreatePackage';
  const button = ui.control(form, formTid + ';' + suffix);
  dispatch(() => click(button));
  if (draft) return opened();

  let picker;
  let pickerTid;
  let pickerBackdrop;
  const pickerCode = 'WORKSPACE_HOME_PICKER_SCOPE_CHANGED';
  const pickerQuiet = (next, allowClosed = false) => {
    const current = ui.one(next.overlays.dialogs, 'Home file picker');
    need(sameSnapshot(before, next) && next.active.form === form && !next.overlays.menus.length
      && (!picker || current === picker || allowClosed && !current), pickerCode);
    if (!current) {
      const masks = next.overlays.blockingMasks.filter(mask => mask !== pickerBackdrop || !state.isPlainBackdrop(mask));
      return state.readyAfterMask(state.withoutRecentCleanMask(next.active, masks), pickerCode)
        && allowClosed && !ui.visible(pickerBackdrop);
    }
    const tid = current.getAttribute('data-tid');
    const cmp = ui.native(current);
    need(cmp?.$className === 'bg.filedialog.view.OpenDialogForm' && cmp.modal === true
      && (opening ? tid === 'OpenDialogForm' : ['OpenDialogForm', 'SaveDialogForm'].includes(tid))
      && (!picker || pickerTid === tid), 'WORKSPACE_HOME_PICKER_UNVERIFIED');
    picker = current;
    pickerTid = tid;
    const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: picker});
    const manager = cmp.zIndexManager ?? globalThis.Ext?.WindowManager;
    const front = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
    const backdrops = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
    need(!overlays.foreignDialogs.length && !overlays.menus.length && backdrops.every(mask =>
      front === cmp && mask === manager?.mask?.dom && state.isPlainBackdrop(mask)
      && (!pickerBackdrop || pickerBackdrop === mask)), pickerCode);
    pickerBackdrop ??= backdrops[0];
    if (!state.readyAfterMask(state.withoutRecentCleanMask(next.active, overlays.blockingMasks), pickerCode)) return false;
    // Both pickers use btnOpen. The caption distinguishes the create/save picker.
    if (!opening) {
      const save = ui.inside(picker, tid + ';btnOpen');
      need(ui.native(save) && ui.text(save) === 'Сохранить', 'WORKSPACE_HOME_PICKER_UNVERIFIED');
    }
    return true;
  };
  const whenPickerReady = action => wait(next => {
    if (!pickerQuiet(next)) return false;
    action();
    return true;
  }, 'WORKSPACE_HOME_PICKER_UNVERIFIED');
  if (opensFile) {
    let host, cmp, field;
    await whenPickerReady(() => {
      host = ui.inside(picker, pickerTid + ';edtFileName');
      cmp = ui.native(host);
      field = host && ui.one(ui.all('input', host), 'package path field');
      need(field && !field.disabled && !field.readOnly && typeof cmp?.setValue === 'function',
        'WORKSPACE_HOME_PICKER_UNVERIFIED');
      cmp.setValue(path);
    });
    need(await storage.FileExists(path) === true, 'WORKSPACE_HOME_FILE_UNAVAILABLE');
    await whenPickerReady(() => {
      need(ui.inside(picker, pickerTid + ';edtFileName') === host && ui.native(host) === cmp
        && host.contains(field) && !field.disabled && !field.readOnly
        && field.value === path && cmp.getValue?.() === path, 'WORKSPACE_HOME_FILE_PATH_CHANGED');
      ui.control(picker, pickerTid + ';btnOpen', 'Открыть').click();
    });
    return opened(null, {element: picker, backdrop: pickerBackdrop});
  }
  await whenPickerReady(() => ui.control(picker, pickerTid + ';btnCancel', 'Отмена').click());
  return wait(next => pickerQuiet(next, true) && !next.output.blocked && !ui.visible(picker),
    'WORKSPACE_HOME_CANCEL_UNCONFIRMED');
}

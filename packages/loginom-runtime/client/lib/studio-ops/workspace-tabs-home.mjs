export async function* workspaceHomeAction({
  ui, input, before, state, wait, dispatch, sameSnapshot, sameWorkspace, sameEntry, sameList, emptyRecentCleanupMask,
}) {
  const {need} = ui;
  const origin = before.active;
  const formTid = origin?.output.form_tid;
  const fromList = input.command === 'package_list_open_cancel';
  need(fromList ? before.grid?.kind === 'packages'
    : formTid?.endsWith(';HomePage') && origin.output.icon === 'maptree-icon-homepage' && !origin.pkg,
  'WORKSPACE_PACKAGE_ENTRY_NOT_ACTIVE');
  const form = ui.inside(origin.card.el.dom, formTid);
  need(form && form === origin.form, 'WORKSPACE_PACKAGE_ENTRY_NOT_ACTIVE');
  const originRoots = state.maskRoots(origin);
  const withoutBackdrop = (masks, backdrop) => masks.filter(mask => mask !== backdrop
    || !state.isMainBackdrop(mask, backdrop));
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
  let addedPackage;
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
    const original = next.entries.find(entry => state.sameCard(origin, entry));
    const atOrigin = !!original && next.active === original;
    const atTarget = !!next.active && (existing ? sameEntry(next.active, existing) : next.active === created);
    const homeAsRequested = keepHome ? homeTabs.length === 1 && sameEntry(homeTabs[0], origin) : homeTabs.length === 0;
    need(next.root === before.root && before.packages.every(samePackage) && added.length <= (pkgBefore ? 0 : 1)
      && (!addedPackage || added[0] === addedPackage) && newTabs.length <= (existing ? 0 : 1)
      && (!created || (!created.pkg || created.pkg === target)
        && (!created.output.form_tid || created.output.form_tid === created.output.card_tid + ';ModelForm')
        && (!created.output.icon || created.output.icon === 'maptree-icon-workflow'))
      && sameList(others, next.entries.filter(entry => others.some(old => old.card === entry.card)), sameEntry)
      && (!original || sameEntry(origin, original)) && (!keepHome || original)
      && (atOrigin || atTarget) && next.hash === before.hash && (draft || !pkg?.path || pkg.path === path)
      && dialogs.every(dialog => dialog === leaving?.element) && menus.every(menu => menu === leaving?.element),
    openScope);
    trackOpened(created);
    addedPackage ??= added[0];
    const {active} = next;
    const targetReady = homeAsRequested && atTarget && isScenario(active)
      && active.pkg === target && (draft ? pkg?.path === null && pkg.read_only === false : pkg?.path === path);
    const roots = atTarget ? state.maskRoots(origin, active) : originRoots;
    const masks = state.withoutRecentCleanMask(active, withoutBackdrop(blockingMasks, leaving?.backdrop));
    if (!state.readyAfterMask(masks, roots, openScope) || ui.visible(leaving?.element) || ui.visible(leaving?.backdrop)) return false;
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
        const prefix = ui.inside(dialog, 'msgbox;tlb;no') ? 'msgbox' : 'msgbox-1';
        need(sameSnapshot(before, next) && next.grid.element === surface.element
          && next.active.form === form && next.active.output.form_tid === formTid && dialogs.length === 1 && !menus.length
          && dialog.matches('.x-message-box') && dialog.getAttribute('data-tid') === null
          && cmp?.$className === 'Ext.window.MessageBox' && cmp.modal === true && front === cmp
          && masks.includes(backdrop)
          && state.isMainBackdrop(backdrop, backdrop)
          && ui.text(ui.inside(dialog, prefix + ';p.h;p.t')) === title
          && ui.inside(dialog, prefix + ';cnt;cnt;cmp')?.textContent.trim() === message
          && ui.text(ui.inside(dialog, prefix + ';tlb;yes')) === 'Удалить',
        'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        const ready = state.readyAfterMask(withoutBackdrop(masks, backdrop), originRoots, openScope);
        const no = ui.inside(dialog, prefix + ';tlb;no');
        need(ui.native(no) && ui.text(no) === 'Нет', openScope);
        if (ready) need(ui.control(dialog, prefix + ';tlb;no', 'Нет') === no, openScope);
        return {dialog, backdrop, no, ready};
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
        need(sameSnapshot(before, next) && next.grid.element === surface.element, openScope);
        const masks = state.withoutRecentCleanMask(next.active, withoutBackdrop(blockingMasks, refusal.backdrop));
        if (!state.readyAfterMask(masks, originRoots, openScope)
          || ui.visible(refusal.dialog) || ui.visible(refusal.backdrop)) return false;
        const selected = surface.grid.getSelectionModel?.()?.getSelection?.();
        return selected?.length === 0 && row.contains(document.activeElement);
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
    const beforeTotal = removing ? surface.grid.getStore()?.getSource?.()?.getTotalCount?.() : null;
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
      return state.readyAfterMask(state.withoutRecentCleanMask(next.active, next.overlays.blockingMasks), originRoots, menuCode) && !!menu;
    };
    await wait(next => {
      if (!ownedMenu(next)) return false;
      ui.control(menu, menuTid + (removing ? ';mniRemoveRecord' : ';mniOpen')).click();
      return true;
    }, 'WORKSPACE_RECENT_MENU_UNAVAILABLE');
    if (!removing) return opened(null, {element: menu});
    const expected = surface.values.filter(row => row.id !== input.row_id);
    const sameRecentAfterRemove = (values, expected) => Array.isArray(values) && values.length === expected.length
      && values.every((row, i) => {
        const exp = expected[i];
        // ExtJS LocalStorage sync can drop the milliseconds from the surviving timestamp.
        return row.id === exp.id && row.owner === exp.owner && row.favorite === exp.favorite
          && row.name === exp.name && row.path === exp.path
          && (row.opened_at === exp.opened_at
            || (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(exp.opened_at)
              && row.opened_at === exp.opened_at.slice(0, 19) + '.000Z'));
      });
    const removed = await wait(next => {
      const code = 'WORKSPACE_RECENT_SCOPE_CHANGED';
      const {dialogs, menus, blockingMasks} = next.overlays;
      const matches = sameRecentAfterRemove(next.grid?.values, expected);
      need(sameWorkspace(before, next) && next.grid?.grid === surface.grid && next.grid.element === surface.element
        && (matches || sameSnapshot(before, next)) && !dialogs.length && menus.every(el => el === menu), code);
      if (matches) {
        const curTotal = surface.grid.getStore()?.getSource?.()?.getTotalCount?.();
        need(Number.isSafeInteger(curTotal) && (curTotal === expected.length || curTotal === beforeTotal)
          && curTotal <= 10000, code);
      }
      const cleanup = matches && expected.length === 0 ? emptyRecentCleanupMask(next) : null;
      const masks = cleanup ? blockingMasks.filter(mask => mask !== cleanup) : blockingMasks;
      return state.readyAfterMask(masks, originRoots, code) && !menus.length && matches;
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
    const [current] = next.overlays.dialogs;
    need(next.overlays.dialogs.length <= 1 && sameSnapshot(before, next)
      && next.active.form === form && !next.overlays.menus.length
      && (!picker || current === picker || allowClosed && !current), pickerCode);
    if (!current) {
      const masks = withoutBackdrop(next.overlays.blockingMasks, pickerBackdrop);
      return state.readyAfterMask(state.withoutRecentCleanMask(next.active, masks), originRoots, pickerCode)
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
    const [backdrop] = backdrops;
    need(front === cmp && backdrops.length === 1 && !overlays.foreignDialogs.length && !overlays.menus.length
      && backdrop === manager?.mask?.dom && state.isMainBackdrop(backdrop, backdrop)
      && (!pickerBackdrop || pickerBackdrop === backdrop), pickerCode);
    pickerBackdrop ??= backdrop;
    const masks = state.withoutRecentCleanMask(next.active, overlays.blockingMasks).filter(mask => !(
      !fromList && mask === form && mask.isConnected && mask.ownerDocument === document
      && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') && mask.getAttribute('role') === null));
    if (!state.readyAfterMask(masks, originRoots, pickerCode)) return false;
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
  return wait(next => pickerQuiet(next, true) && !ui.visible(picker),
    'WORKSPACE_HOME_CANCEL_UNCONFIRMED');
}

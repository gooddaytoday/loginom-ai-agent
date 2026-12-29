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
  const opened = onDialog => wait(next => {
    if (onDialog && next.overlays.dialogs.length) return onDialog(next);
    const added = next.packages.filter(pkg => !before.packages.includes(pkg));
    const samePackage = pkg => {
      const old = before.output.packages[before.packages.indexOf(pkg)];
      const current = next.output.packages[next.packages.indexOf(pkg)];
      return JSON.stringify(old) === JSON.stringify(current);
    };
    const others = before.entries.filter(entry => entry !== origin);
    const newTabs = next.entries.filter(entry => !before.entries.some(old => sameEntry(old, entry)));
    need(before.packages.every(samePackage) && added.length <= (pkgBefore ? 0 : 1) && newTabs.length <= (existing ? 0 : 1)
      && sameList(others, next.entries.filter(entry => others.some(old => old.card === entry.card)), sameEntry)
      && !next.overlays.dialogs.length && !next.overlays.menus.length, 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
    const target = pkgBefore ?? added[0];
    const pkg = next.output.packages[next.packages.indexOf(target)];
    const homeTabs = next.entries.filter(entry => entry.output.form_tid?.endsWith(';HomePage'));
    const homeAsRequested = ['ctrl', 'middle'].includes(input.modifier)
      ? homeTabs.length === 1 && sameEntry(homeTabs[0], origin)
      : homeTabs.length === 0;
    return !next.output.blocked && homeAsRequested && isScenario(next.active)
      && next.active.pkg === target && (existing ? sameEntry(next.active, existing) : next.active === newTabs[0])
      && (draft ? pkg?.path === null && pkg.read_only === false : pkg?.path === path);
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
        const [backdrop] = masks;
        const [dialog] = dialogs;
        const cmp = ui.native(dialog);
        const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
        const front = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
        need(sameSnapshot(before, next) && next.grid.element === surface.element
          && next.active.form === form && next.active.output.form_tid === formTid && dialogs.length === 1 && !menus.length
          && dialog.matches('.x-message-box') && dialog.getAttribute('data-tid') === null
          && cmp?.$className === 'Ext.window.MessageBox' && cmp.modal === true && front === cmp
          && masks.length === 1 && backdrop === manager.mask?.dom
          && backdrop.matches('.x-mask:not(.bg-mask-message):not(.x-mask-msg)') && !ui.text(backdrop)
          && ui.text(ui.inside(dialog, 'msgbox-1;p.h;p.t')) === title
          && ui.inside(dialog, 'msgbox-1;cnt;cnt;cmp')?.textContent.trim() === message
          && ui.text(ui.inside(dialog, 'msgbox-1;tlb;yes')) === 'Удалить',
        'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        return {dialog, backdrop, no: ui.control(dialog, 'msgbox-1;tlb;no', 'Нет')};
      };
      let refusal;
      const reached = await opened(next => {
        refusal = ownedRefusal(next);
        return true;
      });
      if (!refusal) return reached;
      const fresh = ownedRefusal(state.read());
      need(fresh.dialog === refusal.dialog && fresh.backdrop === refusal.backdrop && fresh.no === refusal.no,
        'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
      refusal.no.click();

      const settled = next => {
        const {menus, dialogs, blockingMasks} = next.overlays;
        need(sameWorkspace(before, next) && next.active.form === form && next.active.output.form_tid === formTid
          && !menus.length && dialogs.every(dialog => dialog === refusal.dialog)
          && state.withoutRecentCleanMask(next.active, blockingMasks).every(mask => mask === refusal.backdrop),
        'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        if (next.output.blocked || !next.grid) return false;
        need(sameSnapshot(before, next) && next.grid.element === surface.element, 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        const selected = surface.grid.getSelectionModel?.()?.getSelection?.();
        return !ui.visible(refusal.dialog) && selected?.length === 0 && row.contains(document.activeElement);
      };
      const refused = await wait(settled, 'WORKSPACE_RECENT_REFUSAL_UNCONFIRMED');
      need(await storage.FileExists(path) === true && settled(state.read()), 'WORKSPACE_RECENT_REFUSAL_UNCONFIRMED');
      return {...refused, recentOpenRefused: true};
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
    const ownedMenu = next => {
      need(sameSnapshot(before, next) && next.active.form === form && !next.overlays.dialogs.length
        && !state.withoutRecentCleanMask(next.active, next.overlays.blockingMasks).length,
        'WORKSPACE_RECENT_CONTEXT_CHANGED');
      menu = ui.one(ui.exact(menuTid), 'recent packages menu');
      if (!menu && !next.overlays.menus.length) return false;
      const selected = surface.grid.getSelectionModel?.()?.getSelection?.();
      need(next.overlays.menus.length === 1 && next.overlays.menus[0] === menu
        && selected?.length === 1 && selected[0] === record, 'WORKSPACE_RECENT_CONTEXT_CHANGED');
      return true;
    };
    await wait(ownedMenu, 'WORKSPACE_RECENT_MENU_UNAVAILABLE');
    need(ownedMenu(state.read()), 'WORKSPACE_RECENT_CONTEXT_CHANGED');
    ui.control(menu, menuTid + (removing ? ';mniRemoveRecord' : ';mniOpen')).click();
    if (!removing) return opened();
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
  const pickerQuiet = next => {
    const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: picker});
    const cmp = ui.native(picker);
    const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
    const front = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
    const backdrop = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
    return !overlays.foreignDialogs.length && !overlays.menus.length
      && !state.withoutRecentCleanMask(next.active, overlays.blockingMasks).length
      && backdrop.every(mask => front === cmp && mask === manager?.mask?.dom && !mask.matches('.bg-mask-message'));
  };
  const shown = await wait(next => {
    need(sameSnapshot(before, next) && next.active.form === form, 'WORKSPACE_HOME_PICKER_SCOPE_CHANGED');
    const dialogs = next.overlays.dialogs;
    if (dialogs.length === 0) return false;
    picker = ui.one(dialogs, 'Home file picker');
    const tid = picker.getAttribute('data-tid');
    pickerTid = tid;
    const cmp = ui.native(picker);
    need(cmp?.$className === 'bg.filedialog.view.OpenDialogForm' && cmp.modal === true
      && (opening ? tid === 'OpenDialogForm' : ['OpenDialogForm', 'SaveDialogForm'].includes(tid)),
    'WORKSPACE_HOME_PICKER_UNVERIFIED');
    if (!pickerQuiet(next)) return false;
    // Both pickers use btnOpen. The caption distinguishes the create/save picker.
    if (!opening) {
      const save = ui.inside(picker, tid + ';btnOpen');
      need(ui.native(save) && ui.text(save) === 'Сохранить', 'WORKSPACE_HOME_PICKER_UNVERIFIED');
    }
    return true;
  }, 'WORKSPACE_HOME_PICKER_UNVERIFIED');
  const checkPicker = () => {
    const next = state.read();
    need(sameSnapshot(shown, next) && next.active.form === form
      && next.overlays.dialogs.length === 1 && next.overlays.dialogs[0] === picker && pickerQuiet(next),
    'WORKSPACE_HOME_PICKER_SCOPE_CHANGED');
  };
  checkPicker();
  if (opensFile) {
    const host = ui.inside(picker, pickerTid + ';edtFileName');
    const cmp = ui.native(host);
    const field = host && ui.one(ui.all('input', host), 'package path field');
    need(field && !field.disabled && !field.readOnly && typeof cmp?.setValue === 'function',
      'WORKSPACE_HOME_PICKER_UNVERIFIED');
    cmp.setValue(path);
    need(await storage.FileExists(path) === true, 'WORKSPACE_HOME_FILE_UNAVAILABLE');
    checkPicker();
    need(field.value === path && cmp.getValue?.() === path, 'WORKSPACE_HOME_FILE_PATH_CHANGED');
    ui.control(picker, pickerTid + ';btnOpen', 'Открыть').click();
    return opened();
  }
  ui.control(picker, pickerTid + ';btnCancel', 'Отмена').click();
  return wait(next => {
    need(sameSnapshot(before, next), 'WORKSPACE_HOME_PICKER_SCOPE_CHANGED');
    return !next.output.blocked && !ui.visible(picker);
  }, 'WORKSPACE_HOME_CANCEL_UNCONFIRMED');
}

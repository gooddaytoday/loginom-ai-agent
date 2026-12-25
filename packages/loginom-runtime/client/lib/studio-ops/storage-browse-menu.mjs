export function storageBrowseMenu(ui, before, request, task) {
  const {need, one, exact, inside, native, control, visible, filesOverlays, text} = ui;
  const row = before.rows.find(row => row.entry.name === request.name && before.entries.includes(row.entry));
  const selected = before.rows.filter(row => row.entry.selected);
  const target = request.name !== undefined ? row?.cell
    : request.group ? selected.find(row => row.cell)?.cell : before.grid;
  need(target && !target.closest('.x-item-disabled,[aria-disabled="true"]')
    && (!request.group || selected.length > 1 && selected.every(row => before.allowed(row.entry.path))),
  'The exact context row or selection is unavailable');
  const service = request.command === 'cancel_service';
  if (service) {
    need(task.packagePath && row?.entry.kind === 'file' && row.entry.path === task.packagePath
      && selected.length === 1 && selected[0] === row && !request.group
      && before.rows.every(entry => !entry.entry.checked || entry === row),
    'A single exact LGP must already be selected');
  }
  const sameFiles = () => before.workspace.getActiveTab() === before.card && before.card.Controller === before.controller
    && before.controller.FController === before.form && before.form.FFileSenderManager.CurrentDirectory.replace(/\/$/, '')
      === (before.directory === '/' ? '' : before.directory);
  const availableCommands = [
    'mn.i', 'btnUpload', 'btnCreateDirectory', 'btnCreatePackage', 'btnRefresh', 'btnDownload',
    'mniDownloadAsArchive', 'btnRename', 'btnDelete', 'btnExtract', 'btnCopyFullPath', 'btnAddToFavorites',
    'btnPublish', 'btnShowInPublished', 'btnAddSchedulerJob', 'btnPaste',
  ];
  const publish = request.service === 'publish';
  const formTid = publish ? before.prefix + ';PublishedPackagesAddForm' : 'MF;ModalWindow_JobEditor';
  const fieldTid = formTid + (publish ? ';cbxPackage' : ';JobEditor;cbxPackageFileName');
  const cancelTid = formTid + (publish ? ';btnClose' : ';btnCancel');
  const shown = element => visible(element) && !element.closest('.x-hidden-offsets');
  const deniedDialog = () => {
    if (request.service !== 'job') return null;
    const headings = ui.all('[data-tid]').filter(element => shown(element)
      && /^msgbox(?:-\d+)?;p\.h;p\.t$/.test(element.getAttribute('data-tid')));
    const dialogs = headings.flatMap(heading => {
      const box = heading.closest('.x-window,.x-message-box,[role="dialog"],[role="alertdialog"]');
      if (!shown(box) || box.matches('.bg-notify-msg-color-error')) return [];
      const prefix = heading.getAttribute('data-tid').split(';')[0];
      const component = native(box);
      const message = inside(box, prefix + ';cnt;cnt;MessagesView');
      const okTid = prefix + ';tlb;ok';
      const buttons = ui.all('[data-tid]', box).filter(element => shown(element)
        && element.getAttribute('data-tid').startsWith(prefix + ';tlb;'));
      const valid = component?.$className === 'Ext.window.MessageBox' && text(heading) === 'Loginom 7.4.2'
        && (component.getTitle?.() ?? text(heading)) === text(heading)
        && /^У текущего пользователя отсутствуют права на пакетное выполнение[.!]?$/i.test(text(message))
        && buttons.length === 1 && buttons[0].getAttribute('data-tid') === okTid
        && buttons[0] === control(box, okTid, 'OK') && !native(buttons[0]).isDisabled?.();
      return valid ? [{box, ok: buttons[0]}] : [];
    });
    return one(dialogs, 'Scheduler permission message');
  };
  let output;
  let cancelledDialog;
  let permissionDenied = false;
  const signature = entries => JSON.stringify(entries.map(entry => [entry.path, entry.kind, entry.checked, entry.selected]));
  const beforeSelection = signature(before.entries);
  const sameSelection = after => signature(after.entries) === beforeSelection;
  return {
    perform() {
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2,
        clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2}));
      const overlay = filesOverlays(before.formEl);
      const menu = one(exact('mn'));
      const component = native(menu);
      need(component?.$className === 'Ext.menu.Menu' && overlay.menus.length === 1 && overlay.menus[0] === menu
        && overlay.dialogs.length === 0 && overlay.blockingMasks.length === 0 && sameFiles(),
      'A unique Files context menu was not proven');
      try {
        if (!service) {
          output = {menu: availableCommands.flatMap(command => {
            const element = inside(menu, 'mn;' + command);
            const item = native(element);
            if (!item) return [];
            return [{command, label: text(element),
              enabled: !item.disabled && !item.isDisabled?.()
                && !element.closest('.x-menu-item-disabled,.x-item-disabled,[aria-disabled="true"]')}];
          })};
          return;
        }
        const tid = publish ? 'mn;btnPublish' : 'mn;btnAddSchedulerJob';
        const item = control(menu, tid);
        need(!native(item)?.isDisabled?.() && (!publish || !inside(menu, 'mn;btnShowInPublished')),
          'The requested service entry is unavailable');
        item.click();
      } finally {
        if (visible(menu) && native(menu) === component) component.hide();
      }
    },
    dialog() {
      if (!service) return null;
      if (shown(cancelledDialog)) return cancelledDialog;
      if (cancelledDialog) return null;
      const denied = deniedDialog();
      if (denied) return denied.box;
      const anchor = one(exact(formTid)) ?? one(exact(fieldTid)) ?? one(exact(cancelTid));
      const dialog = anchor?.closest('.x-window,.bg-dialog,[role="dialog"]');
      return dialog && !dialog.matches('.x-message-box,.bg-notify-msg-color-error,[role="alertdialog"]')
        ? dialog : null;
    },
    advance(after, dialog) {
      if (!service || output || permissionDenied) return false;
      const seen = filesOverlays(before.formEl, {expectedModal: dialog});
      const denied = dialog && deniedDialog();
      if (denied && denied.box === dialog) {
        need(sameFiles() && sameSelection(after) && seen.dialogs.length === 1 && seen.dialogs[0] === dialog
          && seen.menus.length === 0 && seen.blockingMasks.length === 0, 'The Scheduler permission message is unverified');
        cancelledDialog = dialog;
        permissionDenied = true;
        denied.ok.click();
        return true;
      }
      const field = one(exact(fieldTid));
      const cancel = one(exact(cancelTid));
      if (!field || !cancel) return false;
      const component = native(field);
      const value = component?.getRawValue?.();
      const path = typeof value === 'string'
        ? '/' + value.replaceAll(String.fromCharCode(92), '/').replace(/^\/+/, '') : null;
      need(sameFiles() && path === task.packagePath && (!publish || component.readOnly || component.disabled)
        && seen.menus.length === 0 && seen.blockingMasks.length === 0
        && (dialog ? seen.dialogs.length === 1 && seen.dialogs[0] === dialog
          && dialog.contains(field) && dialog.contains(cancel) : publish && seen.dialogs.length === 0)
        && control(dialog ?? document, cancelTid) === cancel && !native(cancel)?.isDisabled?.(),
      'The exact service form and its cancel control are unverified');
      cancelledDialog = dialog;
      cancel.click();
      output = {service_cancelled: request.service};
      return true;
    },
    permissionDenied: () => permissionDenied,
    verified: after => permissionDenied ? !shown(cancelledDialog) && sameFiles() && sameSelection(after)
      : output && (!service || !one(exact(formTid)) && !one(exact(fieldTid)) && !one(exact(cancelTid)))
      && JSON.stringify(after.entries.map(entry => [entry.path, entry.kind, entry.checked]))
      === JSON.stringify(before.entries.map(entry => [entry.path, entry.kind, entry.checked]))
      && (request.name !== undefined || JSON.stringify(after.entries.filter(entry => entry.selected).map(entry => entry.path))
        === JSON.stringify(before.entries.filter(entry => entry.selected).map(entry => entry.path))),
    result: () => output,
  };
}

export function storageBrowseColumn(ui, before, request) {
  const {need, native, inside, visible, filesOverlays} = ui;
  const slots = ['checked', 'name', 'type', 'size', 'modified', 'read_only', 'path', 'delete'];
  const slot = slots.indexOf(request.column);
  need(slot >= 0 && typeof request.visible === 'boolean', 'Choose one Files column and its visibility');
  const current = before.headers.some(item => item.column === request.column);
  if (current === request.visible) return {};
  need(request.visible || before.headers.length > 1, 'The last visible Files column must remain available');
  const anchor = before.headers.find(item => item.column === 'name' && item.column !== request.column)
    ?? before.headers.find(item => item.column !== request.column && item.column !== 'delete');
  const header = native(inside(before.formEl, before.filesTid + ';pnlFileStorage;headercontainer'));
  const column = native(anchor?.element);
  need(column && typeof header?.showMenuBy === 'function' && typeof header?.getMenu === 'function',
    'The Files column menu is unavailable');
  const expected = new Set(before.headers.map(item => item.column));
  if (request.visible) expected.add(request.column);
  else expected.delete(request.column);
  return {
    perform() {
      const menuTid = anchor.element.getAttribute('data-tid') + ';mn';
      header.showMenuBy(null, anchor.element, column);
      const menu = header.getMenu();
      const element = menu?.el?.dom;
      const submenuTid = menuTid + ';columnItem';
      let submenu;
      try {
        const overlays = filesOverlays(before.formEl);
        need(element?.getAttribute('data-tid') === menuTid && native(element) === menu
          && overlays.menus.length === 1 && overlays.menus[0] === element
          && overlays.dialogs.length === 0 && overlays.blockingMasks.length === 0,
        'The exact Files header menu could not be verified');
        const launcher = ui.control(element, submenuTid);
        submenu = native(launcher).menu;
        need(typeof submenu?.showBy === 'function', 'The Columns submenu is unverified');
        submenu.showBy(launcher);
        const subElement = submenu.el?.dom;
        const state = filesOverlays(before.formEl);
        need(subElement?.getAttribute('data-tid') === submenuTid + ';mn' && native(subElement) === submenu
          && visible(subElement) && state.menus.length === 2 && state.menus.includes(subElement)
          && state.menus.includes(element) && state.dialogs.length === 0 && state.blockingMasks.length === 0
          && before.workspace.getActiveTab() === before.card && before.card.Controller === before.controller
          && before.controller.FController === before.form,
        'The Columns submenu or its Files tab changed');
        const itemTid = submenuTid + ';mn;mn.ch' + (slot === 0 ? '' : '-' + slot);
        const itemEl = ui.control(subElement, itemTid);
        const check = native(itemEl);
        need(check.$className === 'Ext.menu.CheckItem' && check.checked === current
          && itemEl.classList.contains('x-menu-item-checked') === current && !check.isDisabled?.()
          && typeof check.setChecked === 'function', 'The column menu check differs from its visible header');
        check.setChecked(request.visible);
        need(check.checked === request.visible, 'The column check did not change');
      } finally {
        const subElement = submenu?.el?.dom;
        try {
          if (visible(subElement) && native(subElement) === submenu) submenu.hide();
        } finally {
          if (visible(element) && native(element) === menu) menu.hide();
        }
      }
    },
    verified: after => after.headers.length === expected.size && after.headers.every(item => expected.has(item.column))
      && JSON.stringify(after.entries.map(entry => entry.path)) === JSON.stringify(before.entries.map(entry => entry.path)),
  };
}

export function storageBrowseShare(ui, before, _request, task) {
  const {need, one, exact, native, control, visible, filesOverlays} = ui;
  const navigation = one(exact(before.prefix + ';NavigationBar'));
  const tid = before.prefix + ';share';
  const button = control(navigation, tid);
  const buttonCmp = native(button);
  const menuElement = () => one(exact(tid + ';mn').filter(el => !el.closest('.x-hidden-offsets')));
  const cleanup = () => {
    const menu = menuElement();
    if (!menu) return true;
    const menuCmp = native(menu);
    if (menuCmp?.$className !== 'Ext.menu.Menu') return false;
    try {
      buttonCmp.hideMenu?.();
    } finally {
      if (menuElement() === menu && native(menu) === menuCmp) menuCmp.hide();
    }
    return !menuElement();
  };
  const validateLink = (value, relative = false) => {
    need(typeof value === 'string' && value.length <= 2048 && value === value.trim() && /^https?:\/\//.test(value),
      'The Share link is unavailable');
    const url = new URL(value);
    const route = '#filestorage/';
    need(url.origin === task.origin && url.pathname === task.pathname && !url.search && !url.username && !url.password
      && (url.hash === '#filestorage' || url.hash.startsWith(route)), 'The Share link is outside the prepared Files page');
    const encodedPath = url.hash.slice(route.length).replace(/\/$/, '');
    const parts = encodedPath ? encodedPath.split('/').map(decodeURIComponent) : [];
    if (relative && parts[0] === '.') parts[0] = task.account;
    need(parts.every(part => part && part !== '.' && part !== '..' && !/[\\/?=&\x00-\x1f\x7f]/.test(part)),
      'The Share link contains an invalid Files path');
    const path = '/' + parts.join('/');
    need(path === before.directory && (path === '/' || before.allowed(path)),
      'The Share link does not match the current Files directory');
    return value;
  };
  let share;
  let openAttempted = false;
  const menuBuffered = () => {
    const menu = buttonCmp?.menu;
    if (menu?.lastHide == null) return false;
    const buffer = Number.isFinite(menu.menuClickBuffer) ? menu.menuClickBuffer : 250;
    if (buffer <= 0) return false;
    const elapsed = typeof globalThis.Ext?.Date?.getElapsed === 'function'
      ? globalThis.Ext.Date.getElapsed(menu.lastHide) : Date.now() - Number(menu.lastHide);
    return Number.isFinite(elapsed) && elapsed < buffer;
  };
  const openPopup = () => {
    const nav = one(exact(before.prefix + ';NavigationBar'));
    need(control(nav, tid) === button && native(button) === buttonCmp && !filesOverlays(before.formEl).hasBlockingOverlay,
      'The Files Share button changed');
    openAttempted = true;
    button.click();
    if (!menuElement()) buttonCmp.showMenu?.();
  };
  return {
    perform() {
      if (!menuBuffered()) openPopup();
    },
    menu() {
      const menu = menuElement();
      return native(menu)?.$className === 'Ext.menu.Menu' ? menu : null;
    },
    cleanup,
    advance() {
      if (!openAttempted && !share) {
        if (menuBuffered()) return false;
        openPopup();
        return true;
      }
      const menu = menuElement();
      if (!menu || share) return false;
      const menuCmp = native(menu);
      const overlay = filesOverlays(before.formEl);
      need(menuCmp?.$className === 'Ext.menu.Menu' && overlay.menus.length === 1 && overlay.menus[0] === menu
        && overlay.dialogs.length === 0 && overlay.blockingMasks.length === 0, 'The Files Share popup is unverified');
      const fields = [...menu.querySelectorAll('[data-tid]')];
      const field = suffix => one(fields.filter(el => el.getAttribute('data-tid').endsWith(';ShareForm;' + suffix)));
      const absoluteField = field('txtAbsoluteUrl');
      const relativeField = field('txtRelativeUrl');
      const absolute = native(absoluteField)?.getValue?.();
      const relative = native(relativeField)?.getValue?.();
      const atRoot = before.directory === '/';
      if (!absoluteField || absolute === '' || !atRoot && (!relativeField || relative === '')) return false;
      try {
        need(!atRoot || !relativeField || !visible(relativeField) && relative === '',
          'The root Share form exposes a relative link');
        share = {absolute: validateLink(absolute), relative: atRoot ? null : validateLink(relative, true)};
      } finally {
        cleanup();
      }
      return true;
    },
    verified: after => share && !menuElement() && after.form === before.form && after.directory === before.directory,
    result: () => ({share}),
  };
}

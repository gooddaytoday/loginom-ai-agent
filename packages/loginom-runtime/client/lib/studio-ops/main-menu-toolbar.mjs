export async function mainMenuToolbar(ctx) {
  const {
    ui, before, input, pick, panelIds, expanded, click, wait, clear, snapshot, sameView, unchanged,
  } = ctx;
  const {need, inside, text} = ui;
  const changePanel = (current, panel, open) => {
    const button = current.toolbarButton(panelIds[panel][0]);
    if ((current.panel === panel) !== open) click(button);
    return next => unchanged(next) && (open ? next.panel === panel : next.panel === null);
  };
  if (input.command === 'toolbar_width') {
    need(expanded(before) !== null, 'MAIN_MENU_TOOLBAR_UNVERIFIED');
    if (expanded(before) !== input.expanded) click(before.toolbarButton('btnExpandCollapse'));
    return current => unchanged(current) && expanded(current) === input.expanded && snapshot(current);
  }
  if (input.command === 'toolbar_resize') {
    need(before.consoleVerified && before.consoleMode !== 'docked', 'MAIN_MENU_CONSOLE_UNVERIFIED');
    const id = 'MF;cntMain;bordersplitter';
    const splitter = pick(id);
    return {
      beginDrag(current) {
        if (!current || !unchanged(current) || current.panelRoot !== before.panelRoot
          || !current.consoleVerified || current.consoleMode !== before.consoleMode
          || expanded(current) !== true || splitter !== pick(id)
          || !splitter?.classList.contains('x-splitter-vertical')
          || ui.native(splitter)?.getXType?.() !== 'bordersplitter') return null;
        const point = ui.hitPoint(splitter);
        const delta = input.width_px - Math.round(current.toolbar.getBoundingClientRect().width);
        const targetX = point && point.x + delta;
        return point && delta && targetX > 0 && targetX < globalThis.innerWidth ? {...point, targetX} : null;
      },
      read(current) {
        if (!unchanged(current) || current.panelRoot !== before.panelRoot || expanded(current) !== true
          || !current.consoleVerified || current.consoleMode) return false;
        const result = snapshot(current);
        return result.toolbar_width === input.width_px && result;
      },
    };
  }
  if (input.command === 'panel') {
    const desired = input.open ? input.panel : before.panel === input.panel ? null : before.panel;
    if (before.panel === input.panel || input.open) changePanel(before, input.panel, input.open);
    return current => unchanged(current) && current.panel === desired && snapshot(current);
  }
  if (input.command === 'processes') {
    const button = before.toolbarButton('btnProgress');
    need(before.consoleVerified, 'MAIN_MENU_CONSOLE_UNVERIFIED');
    if (Boolean(before.consoleMode) !== input.open) click(button);
    return current => unchanged(current) && current.consoleVerified
      && Boolean(current.consoleMode) === input.open && snapshot(current);
  }
  const about = current => pick(current.prefix + ';About');
  if (input.command === 'section') {
    const sections = {
      home: ['btnHomePage', 'Начало'], web_services: ['btnWebService', 'Веб-сервисы'],
      scheduler: ['btnScheduler', 'Планировщик'], files: ['btnFilestorage', 'Файлы'],
      admin: ['btnAdmin', 'Администрирование'], about: ['btnAbout', 'О программе'],
    };
    const [button, label] = sections[input.target];
    const appEntry = ['about', 'home'].includes(input.target);
    const inPanel = appEntry ? changePanel(before, 'app', true) : null;
    const current = appEntry ? await wait(next => inPanel(next) && next) : before;
    click(appEntry ? current.panelButton(button) : current.toolbarButton(button));
    return after => {
      if (!clear(after) || after.panel) return false;
      if (input.target !== 'about') return ctx.crumbText(after.crumbs.at(-1)) === label && snapshot(after);
      const form = about(after);
      if (!form) return false;
      const edition = text(inside(form, after.prefix + ';About;lblPlatformEditionValue'));
      const version = text(inside(form, after.prefix + ';About;lblVersionValue'));
      return edition && version && {...snapshot(after), edition, version};
    };
  }
  if (input.command === 'external') {
    need(before.panel === 'app', 'MAIN_MENU_APP_PANEL_REQUIRED');
    click(before.panelButton(input.external_page === 'help' ? 'btnHelp' : 'btnQA'));
    return next => unchanged(next) && snapshot(next);
  }
  if (input.command === 'lock') {
    need(input.confirm_lock === true, 'MAIN_MENU_LOCK_NOT_REQUESTED');
    const beforeSnapshot = snapshot(before);
    const inPanel = changePanel(before, 'app', true);
    const current = await wait(next => inPanel(next) && next);
    click(current.panelButton('btnLock'));
    // LockForm hides the tab strip while the native workspace keeps its active card.
    return card => {
      if (card !== before.card || card.Controller?.Node?.data?.node !== before.node) return false;
      const lock = pick('LockForm');
      return lock?.classList.contains('bg-login') && inside(lock, 'LockForm;pnlLoginFormFields')
        && ui.hitPoint(inside(lock, 'LockForm;pnlLoginBlank;cmp')) && {...beforeSnapshot, locked: true};
    };
  }
  if (input.command === 'close_about') {
    const form = about(before);
    need(form && text(inside(form, before.prefix + ';About;lblVersionValue')), 'MAIN_MENU_ABOUT_UNVERIFIED');
    click(ui.one(ui.all('.x-tab-close-btn', before.tab)), {nativeControl: false});
    return current => clear(current) && current.tab !== before.tab && !before.tab.isConnected && snapshot(current);
  }
  if (input.command === 'package_dialog_cancel') {
    const [button, dialogTid, applyLabel] = {
      create: ['btnCreatePackage', 'SaveDialogForm', 'Сохранить'],
      open: ['btnOpenPackage', 'OpenDialogForm', 'Открыть'],
      save_as: ['btnSaveAsPackage', 'SaveDialogForm', 'Сохранить'],
      address_save_as: ['NavigationBar;tlb;b', 'SaveDialogForm', 'Сохранить'],
    }[input.dialog];
    need(!pick(dialogTid), 'MAIN_MENU_DIALOG_ALREADY_OPEN');
    if (input.dialog === 'address_save_as') {
      const pkg = ctx.prepared.packageNode;
      let activePackage = before.node;
      for (let i = 0; activePackage && activePackage !== pkg && i < 32; i++) activePackage = activePackage.ParentNode;
      need(!before.panel && activePackage === pkg && pkg?.ReadOnly === true
        && before.tab === ctx.prepared.tab && !before.addressButton('cnrEditMode'), 'MAIN_MENU_PACKAGE_UNVERIFIED');
      click(before.addressButton(button));
    } else {
      const inPanel = changePanel(before, 'packages', true);
      const current = await wait(next => inPanel(next) && next);
      click(current.panelButton(button));
    }
    const modal = await wait(next => {
      const shown = pick(dialogTid);
      return sameView(next) && shown && clear(next, {modal: shown})
        && text(inside(shown, dialogTid + ';btnOpen')) === applyLabel && shown;
    });
    const cancel = inside(modal, dialogTid + ';btnCancel');
    need(text(cancel) === 'Отмена', 'MAIN_MENU_DIALOG_UNVERIFIED');
    click(cancel);
    return next => unchanged(next) && !pick(dialogTid) && {...snapshot(next), dialog_cancelled: input.dialog};
  }
  return null;
}

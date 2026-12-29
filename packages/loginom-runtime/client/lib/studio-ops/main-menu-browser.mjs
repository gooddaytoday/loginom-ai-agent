export async function runMainMenu(page, task, runtime, _poll, _evaluate, receipt, surface, ...drivers) {
  const input = JSON.stringify(task);
  const external = task.parameters.command === 'external' && !task.verifyOnly;
  const popup = external ? page.waitForEvent('popup', {timeout: 5000}).then(() => true, () => false) : null;
  let result = await page.evaluate(`(${surface})((${runtime})(${input}),${input},${drivers.map(driver => driver.toString()).join(',')})`);
  const step = (method, value) => page.evaluate(({operation, method, value}) =>
    globalThis.__loginomDockPreparationV1?.mainMenuReceipts?.get(operation)?.[method]?.(value),
  {operation: task.operationId, method, value});
  if (result.keyboard) {
    let sent = false;
    try {
      const key = await step('beginKey');
      if (key) {
        await page.keyboard.press(key);
        sent = true;
      }
    } catch {
      sent = false;
    }
    result = await step('finishKey', sent).catch(() => null) ?? {
      status: 'AMBIGUOUS', effectPossible: true, cleanupComplete: false, code: 'MAIN_MENU_KEY_UNCONFIRMED',
    };
  }
  if (result.resize) {
    const point = await step('beginDrag');
    if (!point) return receipt(task, {actionKey: task.actionKey, status: 'NOT_APPLIED', code: 'MAIN_MENU_SPLITTER_UNAVAILABLE'});
    const uncertain = {status: 'AMBIGUOUS', effectPossible: true, cleanupComplete: false, code: 'MAIN_MENU_RESIZE_UNCONFIRMED'};
    try {
      await page.mouse.move(point.x, point.y);
      try {
        await page.mouse.down();
        await page.mouse.move(point.targetX, point.y, {steps: 8});
      } finally {
        await page.mouse.up();
      }
      result = await step('finishDrag') ?? uncertain;
    } catch {
      result = uncertain;
    }
  }
  if (popup && result.status === 'SUCCEEDED') {
    const seen = await popup;
    const verified = seen && await page.evaluate(operation => {
      const prep = globalThis.__loginomDockPreparationV1;
      const record = prep?.mainMenuReceipts?.get(operation);
      if (prep?.document !== document || !record?.provePopup?.()) return false;
      record.popupSeen = true;
      return true;
    }, task.operationId);
    if (!verified) return receipt(task, {actionKey: task.actionKey, status: 'AMBIGUOUS',
      effectPossible: true, cleanupComplete: false, code: 'MAIN_MENU_POPUP_UNCONFIRMED'});
    result.output.popup_opened = true;
  }
  return receipt(task, {actionKey: task.actionKey, ...result});
}

export async function mainMenuSurface(ui, task, toolbarDriver, addressDriver, treeDriver, findDriver, packageDriver) {
  const {need, all, one, exact, inside, native, visible, text} = ui;
  const input = task.parameters;
  const pick = tid => one(exact(tid));
  // ExtJS can move a window offscreen without changing its CSS visibility.
  const active = el => visible(el) && !el.closest('.x-hidden-offsets');
  const activeDialog = id => one((id ? exact(id) : all('.x-window.x-message-box')).filter(active));
  const tid = el => el?.getAttribute('data-tid');
  const disabled = el => !el || el.disabled === true || native(el)?.isDisabled?.() === true
    || native(el)?.disabled === true
    || Boolean(el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const pressed = el => native(el)?.pressed === true || el?.classList.contains('x-btn-pressed') === true;
  const toolbarTid = 'MF;cntMain;tlbMainToolbar';
  const tabPattern = /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(-\d+)?$/;
  const panels = {
    app: ['btnAvatar', 'MF;AppMenuForm'],
    packages: ['btnPackagesMenu', 'MF;MainMenuForm'],
    navigator: ['btnNavigator', 'MF;MapTreeForm'],
  };
  const toolbarNames = [
    'btnAvatar', 'btnPackagesMenu', 'btnNavigator', 'btnWebService', 'btnScheduler',
    'btnFilestorage', 'btnAdmin', 'btnProgress', 'btnExpandCollapse',
  ];
  const menuNames = {
    app: ['btnHomePage', 'btnHelp', 'btnQA', 'btnAbout', 'btnChangePassword', 'btnLock', 'btnLogOut'],
    packages: ['btnCreatePackage', 'btnCreateUnsavedPackage', 'btnOpenPackage', 'btnSavePackage',
      'btnSaveAsPackage', 'btnSaveAllPackages', 'btnClosePackage', 'btnCloseAllPackages'],
    navigator: [],
  };
  const prep = globalThis.__loginomDockPreparationV1;
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const workspace = main?.Items?.Workspace;
  let records;
  let signature;
  let phaseStarted = false;
  let effectPossible = task.verifyOnly === true;
  let requestKeyboard;
  const keyboardRequest = new Promise(resolve => { requestKeyboard = resolve; });
  const guard = () => {
    need(Date.now() < task.deadline && prep?.document === document && prep.id === task.documentId
      && globalThis.__loginomDockPreparationV1 === prep && prep.receipts.get(task.sourceOperation) === prepared
      && location.origin === task.origin && location.pathname === task.pathname && app?.Version === task.build
      && prepared?.stepSession === owner && prepared?.phase === 'verified' && prepared.workflowId === task.workflowRef.workflow_id
      && JSON.parse(prepared.request ?? '{}').session === task.sessionId
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && globalThis.bg?.app === app && app.Application?.FInstance?.FMainForm === main
      && main?.Items?.Workspace === workspace && main?.FMapTree?.FServerConnection === conn && conn?.Connected === true && !main.FReconnecting
      && conn.UserName === task.account && owner?.account === task.account && owner.connection === conn
      && conn.Session && owner.nativeSession === conn.Session
      && owner.remote === conn.FRemoteSession && owner.local === conn.FSession,
    'MAIN_MENU_SESSION_CHANGED');
  };

  function activeCard() {
    guard();
    return workspace?.getActiveTab?.();
  }
  const receiptState = input.command === 'lock' ? activeCard : state;

  function state() {
    const card = activeCard();
    const tab = card?.tab?.el?.dom;
    const tabTid = tid(tab);
    const match = tabPattern.exec(tabTid ?? '');
    const active = all('.x-tab-active[data-tid]').filter(el => tabPattern.test(tid(el)));
    if (!match || active.length !== 1 || active[0] !== tab) return null;
    const prefix = 'MF;TF' + (match[1] ?? '');
    const toolbar = pick(toolbarTid);
    if (!toolbar) return null;
    const shown = Object.entries(panels).filter(([, [, id]]) => pick(id));
    if (shown.length > 1) return null;
    const panel = shown[0]?.[0] ?? null;
    const panelRoot = panel ? pick(panels[panel][1]) : null;
    const addressPart = (root, suffix) => {
      const matches = root ? exact(prefix + ';' + suffix, root).filter(element => !element.closest('.x-hidden-offsets')) : [];
      need(matches.length <= 1, 'MAIN_MENU_CONTROL_UNAVAILABLE');
      return matches[0] ?? null;
    };
    const bar = addressPart(card.el?.dom, 'NavigationBar');
    const nav = addressPart(bar, 'NavigationBar;NavigationPanel');
    const crumbPrefix = prefix + ';cnrNaviMode;b.s_';
    const crumbs = nav ? all('[data-tid]', nav).filter(el => tid(el).startsWith(crumbPrefix)) : [];
    const consoles = ['ConsoleForm', 'MF;ConsoleForm'].flatMap(id => exact(id))
      .filter(el => !el.closest('.x-hidden-offsets'));
    if (consoles.length > 1) return null;
    const consoleForm = consoles[0];
    const docked = tid(consoleForm) === 'MF;ConsoleForm';
    if (consoleForm && (native(consoleForm)?.$className !== 'bg.app.view.ConsoleForm'
      || consoleForm.classList.contains('x-docked-bottom') !== docked)) return null;
    const consoleMode = consoleForm ? docked ? 'docked' : 'floating' : null;
    const toolbarButton = name => inside(toolbar, toolbarTid + ';' + name);
    const progress = toolbarButton('btnProgress');
    return {
      card, tab, tabTid, prefix, toolbar, panel, panelRoot, crumbs, crumbPrefix, consoleMode, bar, nav,
      consoleVerified: Boolean(native(progress)) && pressed(progress) === Boolean(consoleMode),
      addressButton: suffix => inside(bar, prefix + ';' + suffix),
      node: card.Controller?.Node?.data?.node,
      toolbarButton,
      panelButton: name => panelRoot ? inside(panelRoot, panels[panel][1] + ';' + name) : null,
    };
  }

  function clear(current, {modal = null, menu = null} = {}) {
    const overlays = ui.classifyOverlays({prep, expectedModal: modal});
    const panelComponent = native(current.panelRoot);
    const manager = panelComponent?.zIndexManager;
    const panelMask = panelComponent && manager?.getActive?.() === panelComponent ? manager.mask?.dom : null;
    return !overlays.foreignDialogs.some(active)
      && !overlays.menus.some(el => active(el) && el !== current.panelRoot && el !== menu)
      && !overlays.blockingMasks.some(mask => {
        if (!active(mask) || current.panelRoot === mask || panelMask === mask) return false;
        const id = tid(mask);
        if (mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) {
          const publishBodyMask = mask === document.body && id === 'MF' && tid(modal) === 'MF;PublishedPackagesAddForm';
          const inactive = publishBodyMask
            ? !mask.classList.contains('x-masked') && main?.isMasked?.() !== true
              && native(modal)?.isMasked?.() === false && native(mask)?.isMasked?.() !== true
            : (id === current.prefix || id?.startsWith(current.prefix + ';')) && native(mask)?.isMasked?.() === false;
          if (inactive) return false;
        }
        if (!mask.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message)') || text(mask)) return true;
        const parent = mask.parentElement;
        if (parent?.matches('.x-column-header.x-item-disabled.x-masked')
          && current.card?.el?.dom?.contains(parent)) return false;
        if (current.panel === 'packages' && tid(parent) === 'MF;MainMenuForm;pnlSaveClosePackage'
          && current.panelRoot.contains(parent) && disabled(parent)) return false;
        return !(current.panel === 'navigator' && mask.matches('.x-mask.x-border-box')
          && parent === current.panelRoot.parentElement);

      });
  }
  const expanded = current => {
    const button = current.toolbarButton('btnExpandCollapse');
    if (!button) return null;
    const icon = side => button.classList.contains('bg-icon-main-toolbar-arrow-' + side)
      || all('.bg-icon-main-toolbar-arrow-' + side, button).length > 0;
    if (icon('left') === icon('right')) return null;
    return icon('left');
  };
  const control = (name, el) => {
    const cmp = native(el);
    const tooltip = cmp?.getTooltip?.();
    return {name, visible: Boolean(el), enabled: !disabled(el), pressed: pressed(el),
      label: text(el), tooltip: typeof tooltip === 'string' ? tooltip.replace(/<[^>]*>/g, '').slice(0, 256) : null};
  };
  const toolbarPreference = () => {
    const stored = globalThis.localStorage?.getItem(task.account + ':MainToolbarWidth');
    const width = /^-?[1-9]\d{0,3}$/.test(stored ?? '') ? Number(stored) : null;
    return {
      stored_toolbar_width: width,
      toolbar_preference: width === null ? stored == null ? 'unset' : 'invalid' : width < 0 ? 'compact' : 'expanded',
    };
  };
  const crumbText = element => element ? text(one(all('.x-btn-inner-default-toolbar-small', element)) ?? element) : '';
  function breadcrumbPath(current) {
    const rootId = current.crumbPrefix + 'Сервер';
    // A lone unlabelled crumb is also the observable outcome of empty Enter.
    const serverPath = tid(current.crumbs[0]) === rootId && tid(current.crumbs[1])?.startsWith(rootId + '>');
    return current.crumbs.map((el, index) => crumbText(el) || (index === 0 && serverPath ? 'Сервер' : ''));
  }
  function snapshot(current) {
    return {
      command: input.command, document_id: task.documentId, tab_tid: current.tabTid,
      toolbar_width: Math.round(current.toolbar.getBoundingClientRect().width),
      splitter_width: Math.round(pick('MF;cntMain;bordersplitter')?.getBoundingClientRect().width ?? 0),
      toolbar: toolbarNames.map(name => control(name, current.toolbarButton(name))),
      panel: current.panel, console_open: Boolean(current.consoleMode),
      menu: (menuNames[current.panel] ?? []).map(name => control(name, current.panelButton(name))),
      breadcrumbs: breadcrumbPath(current),
      history: ['up', 'back', 'forward'].map(name => control(name, current.addressButton(name))),
      save_control: control('save', current.addressButton('NavigationBar;tlb;b')),
      share_control: control('share', current.addressButton('share')),
    };
  }

  function markGesture() {
    need(Date.now() < task.deadline - 300, 'MAIN_MENU_UNCONFIRMED');
    if (!phaseStarted) {
      records.set(task.operationId, {prepared, signature, pending: true});
      phaseStarted = true;
    }
    effectPossible = true;
  }

  function click(el, {nativeControl = true, ctrlKey = false, stillOwned} = {}) {
    guard();
    const point = ui.hitPoint(el);
    need(!disabled(el) && (!nativeControl || native(el)) && point && (!stillOwned || stillOwned()),
      'MAIN_MENU_CONTROL_UNAVAILABLE');
    markGesture();
    if (ctrlKey) {
      el.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, ctrlKey: true,
        clientX: point.x, clientY: point.y}));
      return;
    }
    el.click();
  }

  async function pressKey(el, key, ownsFocus) {
    const ready = () => {
      const current = state();
      return current && ownsFocus(current) && document.activeElement === el && ui.hitPoint(el);
    };
    need(ready(), 'MAIN_MENU_KEY_UNCONFIRMED');
    markGesture();
    const confirmed = await new Promise(resolve => {
      const record = records.get(task.operationId);
      record.beginKey = () => Date.now() < task.deadline - 300 && ready() ? key : null;
      record.finishKey = sent => {
        delete record.beginKey;
        delete record.finishKey;
        resolve(sent);
        return work;
      };
      requestKeyboard({keyboard: true});
    });
    need(confirmed, 'MAIN_MENU_KEY_UNCONFIRMED');
  }

  async function backspaceAtEnd(el, ownsEditor) {
    const value = el.value;
    const last = [...new Intl.Segmenter().segment(value)].at(-1);
    need(last, 'MAIN_MENU_KEY_UNCONFIRMED');
    el.setSelectionRange(value.length, value.length);
    await pressKey(el, 'Backspace', current => ownsEditor(current) && el.value === value
      && el.selectionStart === value.length && el.selectionEnd === value.length);
    await wait(current => ownsEditor(current) && document.activeElement === el
      && el.value === value.slice(0, last.index));
  }

  async function waitFor(read, timeoutCode = 'MAIN_MENU_UNCONFIRMED') {
    while (Date.now() < task.deadline - 300) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(timeoutCode);
  }

  function wait(read, timeoutCode) {
    return waitFor(() => {
      const current = state();
      return current && read(current);
    }, timeoutCode);
  }

  const fail = error => {
    if (phaseStarted) records.set(task.operationId, {prepared, signature});
    const code = /^MAIN_MENU_[A-Z_]+$/.test(error?.message ?? '') ? error.message : 'MAIN_MENU_UNCONFIRMED';
    return {status: effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED', code, effectPossible, cleanupComplete: !effectPossible};
  };
  const complete = async read => {
    const output = await waitFor(() => {
      const current = receiptState();
      return current && read(current);
    });
    const provePopup = input.command === 'external' ? () => {
      const active = state();
      return active && JSON.stringify(read(active)) === JSON.stringify(output);
    } : null;
    records.set(task.operationId, {prepared, signature, output, effectPossible, read, provePopup});
    if (records.size > 32) records.delete(records.keys().next().value);
    return {status: 'SUCCEEDED', output, effectPossible};
  };

  const work = run();
  return Promise.race([work, keyboardRequest]);

  async function run() {
    try {
      const before = task.verifyOnly ? receiptState() : state();
      need(before, 'MAIN_MENU_ACTIVE_TAB_UNVERIFIED');
      records = (prep.mainMenuReceipts ??= new Map());
      signature = JSON.stringify(input);
      if (task.verifyOnly) {
        const record = records.get(task.operationId);
        need(record?.prepared === prepared && record.signature === signature && record.read,
          'MAIN_MENU_UNCONFIRMED');
        const output = record.read(before);
        need(output && JSON.stringify(output) === JSON.stringify(record.output), 'MAIN_MENU_UNCONFIRMED');
        if (input.command === 'external') {
          need(record.popupSeen === true, 'MAIN_MENU_POPUP_UNCONFIRMED');
          output.popup_opened = true;
        }
        return {status: 'SUCCEEDED', output, effectPossible: record.effectPossible};
      }
      need(before.tabTid === input.tab_tid && !records.has(task.operationId)
        && ![...records.values()].some(entry => entry.pending), 'MAIN_MENU_ACTIVE_TAB_UNVERIFIED');
      need(clear(before) && !pick('LockForm'), 'MAIN_MENU_BLOCKED');
      const sameView = current => current.card === before.card && current.node === before.node;
      const unchanged = current => sameView(current) && clear(current);
      const ctx = {ui, before, input, task, pick, tid, active, activeDialog, panelIds: panels, expanded, click, wait, clear,
        snapshot, crumbText, breadcrumbPath, prepared, app, main, conn, sameView, unchanged, state, disabled, guard, markGesture,
        pressKey, backspaceAtEnd, waitFor, findDriver, packageDriver};
      let read = current => unchanged(current) && current.consoleVerified && {...snapshot(current), ...toolbarPreference()};
      if (input.command !== 'inspect') {
        read = null;
        for (const driver of [toolbarDriver, addressDriver, treeDriver, packageDriver]) {
          read = await driver(ctx);
          if (read) break;
        }
        need(read, 'MAIN_MENU_UNKNOWN_COMMAND');
      }
      if (input.command === 'toolbar_resize') {
        const plan = read;
        records.set(task.operationId, {
          prepared, signature, pending: true,
          beginDrag() {
            try {
              const point = plan.beginDrag(state());
              if (!point) {
                records.delete(task.operationId);
                return null;
              }
              markGesture();
              records.get(task.operationId).finishDrag = () => complete(plan.read).catch(fail);
              return point;
            } catch {
              records.delete(task.operationId);
              return null;
            }
          },
        });
        return {resize: true};
      }
      return await complete(read);
    } catch (error) {
      return fail(error);
    }
  }
}

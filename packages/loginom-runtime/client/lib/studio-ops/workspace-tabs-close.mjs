export async function closeWorkspaceTab(ctx) {
  const {ui, input, before, state, target, wait, unchanged, dispatch, sameEntry, sameList} = ctx;
  const {need} = ui;
  const cascade = input.command === 'close_package';
  const mode = cascade ? 'close_clean_package' : input.close_mode ?? 'keep_package';
  const pkg = target.pkg;
  const removedEntries = cascade ? before.entries.filter(entry => entry.pkg === pkg) : [target];
  const neighbors = before.entries.filter(entry => !removedEntries.includes(entry));
  const last = !!pkg && !neighbors.some(entry => entry.pkg === pkg);
  const unload = mode === 'close_clean_package' || mode === 'discard_package';
  const cancel = mode === 'cancel_package_close' || mode === 'dismiss_save_prompt';
  const service = ['homepage', 'packages', 'filestorage', 'scheduler', 'webservices', 'about'];
  need((pkg || service.some(kind => target.output.icon === 'maptree-icon-' + kind))
    && !target.output.form_tid?.includes(';WizrdMCF'), 'WORKSPACE_CLOSE_OWNER_UNVERIFIED');
  const close = cascade ? null : ui.one(ui.all('.x-tab-close-btn', target.el));
  need(cascade || close, 'WORKSPACE_CLOSE_BUTTON_UNAVAILABLE');
  let modified;
  const nativePackage = pkg?.Package;
  const readModified = async () => {
    need(nativePackage && pkg.Package === nativePackage && pkg.HasRunningNodes?.() === false,
      'WORKSPACE_PACKAGE_CLOSE_SCOPE_UNVERIFIED');
    const changed = await state.conn.Session.IsPackageModified(nativePackage);
    need(typeof changed === 'boolean' && pkg.Package === nativePackage && pkg.HasRunningNodes?.() === false,
      'WORKSPACE_PACKAGE_MODIFIED_STATE_CHANGED');
    return changed;
  };
  if (mode !== 'keep_package') {
    need(last, 'WORKSPACE_PACKAGE_CLOSE_SCOPE_UNVERIFIED');
    need(mode !== 'close_clean_package' || target.output.package_path, 'WORKSPACE_DRAFT_CLOSE_UNVERIFIED');
    modified = await readModified();
    need((!cancel || modified) && (mode !== 'close_clean_package' || !modified), 'WORKSPACE_PACKAGE_MODIFIED_STATE_CHANGED');
    unchanged();
  }

  let closing = removedEntries;
  const scope = 'WORKSPACE_CLOSE_SCOPE_CHANGED';
  const trackHome = state.trackNewCard(scope);
  const inspectAfter = (next, unloaded = false, allowClosing = false) => {
    const packages = before.packages.filter(owner => !unloaded || owner !== pkg);
    const packageDetails = before.output.packages.filter((_, index) => !unloaded || before.packages[index] !== pkg);
    const present = closing.filter(old => next.entries.some(entry => sameEntry(old, entry)));
    const expected = before.entries.filter(entry => neighbors.includes(entry) || present.includes(entry));
    const survivors = next.entries.filter(entry => expected.some(old => old.card === entry.card));
    const extras = next.entries.filter(entry => !survivors.includes(entry));
    const [home] = extras;
    const icon = home?.output.icon;
    const formTid = home?.output.form_tid;
    need(next.root === before.root && (allowClosing && !unloaded || !present.length)
      && sameList(expected, survivors, sameEntry)
      && sameList(packages, next.packages, (a, b) => a === b)
      && JSON.stringify(packageDetails) === JSON.stringify(next.output.packages)
      && (extras.length === 0 || (unloaded && !next.packages.length && extras.length === 1 && !home.pkg
        && (icon === null || icon === 'maptree-icon-homepage')
        && (formTid === null || formTid === home.output.card_tid + ';HomePage')
        && (!!icon || !!formTid || home.el.querySelectorAll('.x-tab-icon-el.icon-tab').length === 1)
        && !before.entries.some(old => old.card === home.card || old.output.tab_tid === home.output.tab_tid)))
      && (removedEntries.includes(before.active) || sameEntry(before.active, next.active))
      && (next.hash === before.hash || !next.hash && !sameEntry(before.active, next.active)), scope);
    closing = present;
    trackHome(home);
    return {closed: present.length === 0, home};
  };
  const roots = state.maskRoots(target);
  const homeReady = home => !home || home.output.icon === 'maptree-icon-homepage'
    && home.output.form_tid === home.output.card_tid + ';HomePage';
  const message = dialog => ui.text(ui.inside(dialog, 'msgbox;cnt;cnt;cmp') ?? ui.inside(dialog, 'msgbox;cnt;cnt'));
  const dialogCode = 'WORKSPACE_CLOSE_DIALOG_UNVERIFIED';
  const quiet = (next, prompt, previous, allowedRoots = roots) => {
    const {dialogs, errorDialogs, menus, blockingMasks} = next.overlays;
    const [dialog] = dialogs;
    need(dialogs.length <= 1 && !errorDialogs.length && !menus.length, dialogCode);
    if (!dialog) {
      need(!prompt?.dialog, dialogCode);
      const masks = blockingMasks.filter(mask => mask !== previous?.backdrop || !state.isMainBackdrop(mask, previous.backdrop));
      return state.readyAfterMask(state.withoutRecentCleanMask(next.active, masks), allowedRoots, dialogCode)
        && !ui.visible(previous?.backdrop);
    }
    const current = previous?.dialog === dialog && previous.pattern.test(message(dialog)) ? previous : prompt;
    need(current && (!current.dialog || current.dialog === dialog) && dialog.matches('.x-window.x-message-box')
      && current.pattern.test(message(dialog)), dialogCode);
    const cmp = ui.native(dialog);
    const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
    const front = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
    need(cmp?.$className === 'Ext.window.MessageBox' && cmp.modal === true, dialogCode);
    const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: dialog});
    const backdrops = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
    const [backdrop] = backdrops;
    need(front === cmp && backdrops.length === 1 && !overlays.foreignDialogs.length && !overlays.menus.length
      && backdrop === manager?.mask?.dom && state.isMainBackdrop(backdrop, backdrop)
      && (!current.backdrop || current.backdrop === backdrop), dialogCode);
    current.dialog = dialog;
    current.backdrop ??= backdrop;
    const main = ui.one(ui.exact('MF'));
    const masks = state.withoutRecentCleanMask(next.active, overlays.blockingMasks).filter(mask => !(
      mask === main && mask.isConnected && mask.ownerDocument === document
      && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') && mask.getAttribute('role') === null));
    const ready = state.readyAfterMask(masks, allowedRoots, dialogCode);
    return ready && current === prompt;
  };
  const question = prefix => {
    const name = pkg?.PackageName?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('^' + prefix + (name ? '(?:\\s+[«"]' + name + '[»"])?' : '') + '\\?$', 'i');
  };
  const firstQuestion = question('Закрыть также пакет');
  const saveQuestion = question('Сохранить изменения в пакете');

  if (cascade) {
    need(target === before.active && typeof state.map.ClosePackage === 'function', 'WORKSPACE_PACKAGE_CLOSE_SCOPE_UNVERIFIED');
    const closed = await dispatch(() => state.map.ClosePackage(pkg, false, true));
    need(closed === true, 'WORKSPACE_PACKAGE_CLOSE_UNCONFIRMED');
    const after = await wait(next => {
      const unloaded = !next.packages.includes(pkg);
      const {home} = inspectAfter(next, unloaded, true);
      const transitionRoots = unloaded && !next.packages.length && home && home === next.active
        ? state.maskRoots(home) : roots;
      return state.quiet(next, transitionRoots, scope) && unloaded && homeReady(home);
    }, 'WORKSPACE_PACKAGE_CLOSE_UNCONFIRMED');
    return {after, closeResult: 'package_unloaded'};
  }

  dispatch(() => close.click());
  const first = last ? {pattern: firstQuestion} : null;
  const removed = await wait(next => {
    const {closed} = inspectAfter(next, false, true);
    const transitionRoots = !last && closed && next.active ? state.maskRoots(target, next.active) : roots;
    return quiet(next, first, null, transitionRoots) && closed && (!last || !!first.dialog);
  }, 'WORKSPACE_TAB_CLOSE_UNCONFIRMED');
  if (!last) return {after: removed, closeResult: 'tab_closed'};

  const answer = async (prompt, button, label, timeout, previous) => {
    await wait(next => {
      inspectAfter(next);
      if (!quiet(next, prompt, previous) || !prompt.dialog) return false;
      ui.control(prompt.dialog, 'msgbox;' + button, label).click();
      return true;
    }, timeout);
  };
  if (mode !== 'keep_package') {
    need(await readModified() === modified, 'WORKSPACE_PACKAGE_MODIFIED_STATE_CHANGED');
  }
  await answer(first, mode === 'keep_package' ? 'tlb;no' : 'tlb;yes',
    mode === 'keep_package' ? 'Нет' : 'Да', 'WORKSPACE_TAB_CLOSE_UNCONFIRMED');
  let answered = first;
  if (cancel || (mode === 'discard_package' && modified)) {
    // Saving from this prompt can irreversibly drop a draft if the filename picker is cancelled.
    const [button, label] = mode === 'discard_package' ? ['tlb;no', 'Не сохранять']
      : mode === 'dismiss_save_prompt' ? ['p.h;close', null] : ['tlb;cancel', 'Отмена'];
    answered = {pattern: saveQuestion};
    await answer(answered, button, label, 'WORKSPACE_SAVE_QUESTION_UNCONFIRMED', first);
  }
  const after = await wait(next => {
    const unloaded = unload && !next.packages.includes(pkg);
    const {home} = inspectAfter(next, unloaded);
    const transitionRoots = unloaded && !next.packages.length && home && home === next.active
      ? state.maskRoots(home) : roots;
    return quiet(next, null, answered, transitionRoots) && (!unload || unloaded) && homeReady(home);
  }, 'WORKSPACE_PACKAGE_CLOSE_UNCONFIRMED');
  return {after, closeResult: unload ? 'package_unloaded' : 'package_retained'};
}

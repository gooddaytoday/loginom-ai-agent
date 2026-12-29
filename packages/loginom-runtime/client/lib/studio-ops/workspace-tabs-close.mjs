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

  const inspectAfter = (next, allowUnload = false) => {
    const packages = allowUnload ? before.packages.filter(owner => owner !== pkg) : before.packages;
    const packageDetails = before.output.packages.filter((_, index) => !allowUnload || before.packages[index] !== pkg);
    const extras = next.entries.filter(entry => !neighbors.some(old => old.tab === entry.tab));
    const survivors = next.entries.filter(entry => !extras.includes(entry));
    need(!next.entries.some(entry => removedEntries.some(old => entry.card === old.card || entry.output.tab_tid === old.output.tab_tid))
      && sameList(neighbors, survivors, (a, b) => sameEntry(a, b) && a.form === b.form)
      && sameList(packages, next.packages, (a, b) => a === b)
      && JSON.stringify(packageDetails) === JSON.stringify(next.output.packages)
      && (extras.length === 0 || (allowUnload && extras.length === 1 && extras[0].output.form_tid?.endsWith(';HomePage')))
      && (removedEntries.includes(before.active) || sameEntry(before.active, next.active)), 'WORKSPACE_CLOSE_SCOPE_CHANGED');
  };
  const message = dialog => ui.text(ui.inside(dialog, 'msgbox;cnt;cnt;cmp') ?? ui.inside(dialog, 'msgbox;cnt;cnt'));
  const dialogCode = 'WORKSPACE_CLOSE_DIALOG_UNVERIFIED';
  const quiet = (next, prompt, previous) => {
    const {dialogs, errorDialogs, menus, blockingMasks} = next.overlays;
    const [dialog] = dialogs;
    need(dialogs.length <= 1 && !errorDialogs.length && !menus.length, dialogCode);
    if (!dialog) {
      need(!prompt?.dialog, dialogCode);
      const masks = blockingMasks.filter(mask => mask !== previous?.backdrop || !state.isPlainBackdrop(mask));
      return state.readyAfterMask(state.withoutRecentCleanMask(next.active, masks), dialogCode);
    }
    const current = previous?.dialog === dialog && previous.pattern.test(message(dialog)) ? previous : prompt;
    need(current && (!current.dialog || current.dialog === dialog) && dialog.matches('.x-window.x-message-box')
      && current.pattern.test(message(dialog)), dialogCode);
    const cmp = ui.native(dialog);
    const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
    const front = typeof manager?.getActive === 'function' ? manager.getActive() : manager?.front;
    need(cmp?.$className === 'Ext.window.MessageBox' && cmp.modal === true && front === cmp, dialogCode);
    const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: dialog});
    const backdrops = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
    need(!overlays.foreignDialogs.length && !overlays.menus.length && backdrops.every(mask =>
      mask === manager?.mask?.dom && state.isPlainBackdrop(mask)
      && (!current.backdrop || current.backdrop === mask)), dialogCode);
    current.dialog = dialog;
    current.backdrop ??= backdrops[0];
    const ready = state.readyAfterMask(state.withoutRecentCleanMask(next.active, overlays.blockingMasks), dialogCode);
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
      if (next.output.blocked || next.packages.includes(pkg)) return false;
      inspectAfter(next, true);
      return true;
    }, 'WORKSPACE_PACKAGE_CLOSE_UNCONFIRMED');
    return {after, closeResult: 'package_unloaded'};
  }

  dispatch(() => close.click());
  const first = last ? {pattern: firstQuestion} : null;
  const removed = await wait(next => {
    if (next.entries.some(entry => entry.tab === target.tab)) {
      quiet(next, first);
      return false;
    }
    inspectAfter(next);
    return quiet(next, first) && (!last || !!first.dialog);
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
    inspectAfter(next, unloaded);
    return quiet(next, null, answered) && !next.output.blocked && (!unload || unloaded);
  }, 'WORKSPACE_PACKAGE_CLOSE_UNCONFIRMED');
  return {after, closeResult: unload ? 'package_unloaded' : 'package_retained'};
}

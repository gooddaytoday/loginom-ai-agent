export async function collaborationAutosaveInStudio(ctx) {
  const {ui, input, pkg, path, session, stat, guard, refuse, onNode, find, disabled,
    wait, click, close, clear, cleanups} = ctx;
  if (input.command === 'recovery_files') {
    if (!path) refuse('AUTOSAVE_UNSAVED_DRAFT');
    ui.need(/\.lgp$/i.test(path), 'AUTOSAVE_PACKAGE_PATH_UNVERIFIED');
    const storage = await session.get_FileStorage();
    const base = path.slice(0, -4);
    const files = [];
    for (const [kind, file] of [['package', path], ['autosave', path + '.autosave'],
      ['backup', base + '.~lgp'], ['autosave_backup', base + '.~autosave']]) {
      const info = await stat(storage, file);
      if (info) files.push({kind, path: file, ...info});
    }
    guard();
    return {package_path: path, files};
  }
  return onNode(pkg.ParentNode, 'PackagesListForm', async root => {
    const button = find('btnAutoSave', root);
    if (disabled(button)) {
      if (input.command === 'configure') refuse('AUTOSAVE_UNAVAILABLE');
      return {button_available: false, enabled: null, period_minutes: null,
        period_disabled: null, button_pressed: null, valid: null};
    }
    const exact = name => find(name, document, {exact: true});
    const buttonMenu = () => exact(button.getAttribute('data-tid') + ';mn') ?? exact('btnAutoSave;mn');
    const panelName = 'PackagesAutoSavePanel';
    const panel = () => find(panelName, buttonMenu() ?? root)
      ?? exact(root.getAttribute('data-tid') + ';' + panelName) ?? exact(panelName);
    const menu = view => view?.closest('.x-menu,[role="menu"]') ?? buttonMenu();
    const closed = () => !panel() && !buttonMenu() && clear();
    const cancel = async view => {
      await close(view, menu(view));
      await wait(closed, 'AUTOSAVE_PANEL_CLOSE_UNCONFIRMED');
    };
    ui.need(!panel(), 'AUTOSAVE_PANEL_ALREADY_OPEN');
    cleanups.push(() => cancel(panel()));
    const ready = () => {
      const view = panel();
      return view && clear(view, menu(view)) && view;
    };
    const open = async () => {
      click(button);
      try {
        return await wait(ready, 'AUTOSAVE_PANEL_HIDDEN', 250);
      } catch (error) {
        if (error.message !== 'AUTOSAVE_PANEL_HIDDEN' || panel()) throw error;
        click(button, {menu: menu()});
        return wait(ready, 'AUTOSAVE_PANEL_HIDDEN');
      }
    };
    const checkbox = view => ui.native(find('chbEnableAutoSave', view));
    const numberField = view => find('edtAutoSavePeriod', view);
    const pressed = () => button.classList.contains('x-btn-pressed');
    const read = view => {
      const field = ui.native(numberField(view));
      const enabled = checkbox(view)?.getValue?.();
      const period_minutes = field?.getValue?.();
      const valid = field?.isValid?.();
      ui.need(typeof enabled === 'boolean' && typeof valid === 'boolean'
        && (period_minutes === null || Number.isFinite(period_minutes)), 'AUTOSAVE_STATE_UNVERIFIED');
      return {button_available: true, enabled, period_minutes, valid,
        period_disabled: disabled(numberField(view)), button_pressed: pressed()};
    };

    const view = await open();
    const before = read(view);
    if (input.command === 'read') {
      await cancel(view);
      return before;
    }
    const {enabled, period_minutes: period, apply = true} = input;
    const toggle = () => {
      const check = checkbox(view);
      const inputEl = find('chbEnableAutoSave;DisplayEl', view) ?? find('chbEnableAutoSave;InputEl', view);
      ui.need(check && !disabled(check.el.dom) && inputEl && check.el.dom.contains(inputEl),
        'AUTOSAVE_CHECKBOX_UNAVAILABLE');
      click(inputEl, {menu: menu(view), modal: view});
      ui.need(checkbox(view)?.getValue?.() === enabled, 'AUTOSAVE_CHECKBOX_UNVERIFIED');
    };
    // A disabled timer must be turned on before the number field accepts a value.
    if (!before.enabled && enabled) toggle();
    if (period !== undefined && !disabled(numberField(view))) {
      guard();
      ui.need(clear(view, menu(view)), 'AUTOSAVE_PANEL_BLOCKED');
      const field = ui.native(numberField(view));
      field.setValue(period);
      ui.need(field.getValue() === period, 'AUTOSAVE_PERIOD_UNVERIFIED');
    }
    if (before.enabled && !enabled) toggle();
    const draft = read(view);
    ui.need(draft.enabled === enabled && (!enabled || (draft.valid && Number.isInteger(draft.period_minutes)
      && draft.period_minutes >= 1 && draft.period_minutes <= 35000
      && (period === undefined || draft.period_minutes === period))), 'AUTOSAVE_INVALID_PERIOD');

    if (!apply) await cancel(view);
    else {
      click(find('btnApply', view), {modal: view, menu: menu(view), effect: true});
      await wait(() => closed() && pressed() === enabled, 'AUTOSAVE_APPLY_UNCONFIRMED');
    }
    const readback = await open();
    const after = read(readback);
    await cancel(readback);
    ui.need(apply
      ? after.enabled === enabled && after.button_pressed === enabled && after.period_disabled === !enabled
        && (!enabled || (after.valid && after.period_minutes === draft.period_minutes))
      : JSON.stringify(before) === JSON.stringify(after), 'AUTOSAVE_READBACK_MISMATCH');
    return {...after, applied: apply};
  });
}

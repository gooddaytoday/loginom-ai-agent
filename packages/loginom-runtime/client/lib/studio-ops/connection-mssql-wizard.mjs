export function bindMsSqlWizard(ui, task, spec, W, F, exact, control, safeText, safeAddress) {
  const buttons = { test: F + ';btnTestConnection', done: W + ';btnDone', connect: W + ';btnExecute',
    close: W + ';btnClose', resize: W + ';btnResize' };
  const tidy = (name, value, address) => {
    if (name === 'connection_string') return safeAddress(value) && value.length <= 5000 ? value : '[redacted]';
    return typeof value === 'string' &&
      (!safeText(value) || value.length > 5000 || address && !safeAddress(address) && value.includes(address))
      ? '[redacted]' : value;
  };
  const remembered = new Map();
  const driverMissing = new RegExp(spec.errors.find(([name]) => name === 'driver_missing')[1], 'i');
  const tooltip = el => {
    const attr = el?.getAttribute('data-qtip');
    const native = ui.native(el)?.getTooltip?.();
    return attr || (typeof native === 'string' ? native : native?.text) || '';
  };
  return (command, value, { root, pane, quiet, submission, errorBox, prep, backdrop } = {}) => {
    if (command === 'appliedRow' && !root) {
      const expected = remembered.get('apply');
      return Boolean(expected && value.ConnectionPath === expected.connection_string &&
        value.Title === expected.title && value.GeneratedTitle === (expected.label_mode === 'auto'));
    }
    if (command === 'modalControl' || command === 'testResult') {
      const dialog = ui.one(ui.classifyOverlays({ prep }).dialogs, 'MS SQL dialog');
      if (!dialog || !submission) return null;
      const overlays = ui.classifyOverlays({ prep, ownedWizard: root || backdrop, expectedModal: dialog });
      if (overlays.hasBlockingOverlay) return null;
      const box = ui.native(dialog), tid = dialog.getAttribute('data-tid');
      const normal = box && box === globalThis.Ext?.Msg && box.cfg !== submission.normal;
      const error = box && box === errorBox && box.cfg !== submission.error;
      const message = ui.text(box?.msg?.el?.dom ?? dialog);
      const button = (suffix, label) => {
        const el = /^msgbox(?:-\d+)?$/.test(tid) && exact(tid + ';tlb;' + suffix, dialog);
        return !label || ui.text(el) === label ? control(el) : null;
      };
      if (root && normal && submission.type === 'close' && command === 'modalControl' &&
        (value === 'closeYes' || value === 'closeNo')) {
        if ((box.cfg?.title ?? box.title) !== 'Подтвердить') return null;
        const yes = ui.one(ui.all('[data-tid]', dialog).filter(el =>
          /^msgbox(?:-\d+)?;tlb;yes$/.test(el.getAttribute('data-tid'))), 'MS SQL close confirmation');
        if (!yes || ui.text(yes) !== 'Да') return null;
        const prefix = yes.getAttribute('data-tid').split(';')[0];
        const question = exact(prefix + ';cnt;cnt;cmp', dialog) ?? exact(prefix + ';cnt;cnt', dialog);
        if (ui.text(question) !== 'Вы действительно хотите закрыть мастер настройки?') return null;
        const yesControl = control(yes);
        if (!yesControl) return null;
        if (value === 'closeYes') return yesControl;
        const no = exact(prefix + ';tlb;no', dialog);
        return ui.text(no) === 'Нет' ? control(no) : null;
      }
      if (!root && normal && submission.type === 'config' && message.startsWith('Настройка узла приведет к его деактивации.')) {
        if (value === 'deactivateNo') return button('cancel', 'Нет');
        if (value === 'deactivateYes' && task.parameters.allow_deactivate) return button('yes', 'Да');
      }
      if (!['test', 'connect'].includes(submission.type)) return null;
      const prompt = 'DBLoginPromptForm';
      if (tid === prompt && box?.$className === 'bg.app.view.DBLoginPromptForm') {
        const field = name => ui.native(exact(prompt + ';' + name, dialog));
        const address = field('edtDatabasePath'), tag = field('edtDatabaseTag');
        if (address?.readOnly !== true || tag?.readOnly !== true ||
          address.getValue?.() !== task.parameters.expected_address) return null;
        if (command === 'testResult') return 'prompt';
        if (value === 'promptCancel') return control(exact(prompt + ';btnCancel', dialog));
        if (task.parameters.prompt !== 'submit_empty') return null;
        if (value === 'promptSubmit') return control(exact(prompt + ';btnApply', dialog));
        const password = field('edtPassword'), input = password?.inputEl?.dom;
        return value === 'promptInput' && input?.type === 'password' && dialog.contains(input) ? control(input, password) : null;
      }
      const suffix = name => ui.one(ui.all('[data-tid]', dialog)
        .filter(el => el.getAttribute('data-tid').endsWith(';' + name)));
      const details = suffix('cmpDetailText');
      const diagnostics = [message, ui.text(suffix('MessagesView')), ui.text(details)].join(' ');
      const category = spec.errors.find(([, pattern]) => new RegExp(pattern, 'i').test(diagnostics))[0];
      const passed = normal && /тестирование соединения прошло успешно/iu.test(message);
      const failed = error || normal && category !== 'other';
      if (!passed && !failed) return null;
      if (command === 'testResult') return passed ? { test_passed: true } :
        { test_passed: false, test_error_category: category };
      if (value === 'resultOK') return button('ok');
      if (value === 'details' && failed && category === 'other' && !details)
        return control(suffix('btnDetais'));
      return null;
    }
    if (!root) return null;
    const pathTid = F + ';pedDatabasePath;DatabasePathForm';
    if (command.startsWith('path') && command !== 'pathMatches') {
      const dialog = exact(pathTid), cmp = ui.native(dialog);
      const overlay = ui.classifyOverlays({ ownedWizard: root, expectedModal: dialog });
      if (submission?.type !== 'path' || cmp?.$className !== 'bg.wizards.connection.view.DatabasePathForm' ||
        overlay.hasBlockingOverlay || !overlay.dialogs.includes(dialog)) return null;
      const inputs = { server: 'cbxPathServer', database: 'txtPathTable' };
      const pathField = name => ui.native(exact(pathTid + ';' + inputs[name], dialog));
      const pair = () => Object.fromEntries(Object.keys(inputs).map(name => [name, pathField(name)?.getValue?.() ?? '']));
      if (command === 'pathState') {
        return value ? Object.fromEntries(Object.entries(pair()).map(([name, text]) =>
          [name, safeAddress(text) && text.length <= 5000 ? text : '[redacted]'])) : { server: '', database: '' };
      }
      if (command === 'pathServerPicker') {
        return control(exact(pathTid + ';cbxPathServer;trg_picker', dialog), pathField('server'));
      }
      if (command === 'pathServerOptions') {
        const combo = pathField('server');
        const picker = combo?.isExpanded && combo.getPicker?.();
        if (!ui.visible(picker?.el?.dom) || picker.el.dom.getAttribute('data-tid') !== pathTid + ';cbxPathServer;boundlist')
          return null;
        const rows = ui.readCompleteStoreRows(picker.getStore?.());
        return rows.complete ? { count: rows.items.length } : null;
      }
      if (command === 'pathInput') {
        const field = pathField(value);
        const input = field?.inputEl?.dom;
        return input?.type !== 'password' && dialog.contains(input) ? control(input, field) : null;
      }
      if (command === 'pathPairMatches') {
        const { server, database } = pair();
        return server === value[0] && database === value[1];
      }
      if (command === 'pathApply') {
        const { server, database } = pair();
        return server === value[0] && database === value[1] && control(exact(pathTid + ';btnApply', dialog));
      }
      if (command === 'pathCancel') return control(exact(pathTid + ';btnCancel', dialog));
      return null;
    }
    const field = name => spec.fields[name] && exact(F + ';' + spec.fields[name], pane);
    const state = name => {
      const el = field(name), cmp = ui.native(el);
      if (typeof cmp?.getValue !== 'function') return null;
      const raw = cmp.getValue();
      const choices = spec.choices[name];
      let value = choices ? Object.keys(choices).find(key => String(choices[key]) === String(raw)) : raw;
      if (name === 'lock_timeout' && value === undefined) {
        value = raw === '' || raw == null ? null : /^\d+$/.test(String(raw)) ? Number(raw) : undefined;
      }
      if (spec.strings.includes(name)) {
        if (value == null && ['comment', 'login', 'language'].includes(name)) value = '';
        if (typeof value !== 'string') return null;
      } else if (spec.flags.includes(name)) {
        if (typeof value !== 'boolean') return null;
      } else if (['busy_timeout', 'connection_timeout'].includes(name)) {
        if (!Number.isInteger(value)) return null;
      } else if (value === undefined) return null;
      return { value, cmp, el, editable: Boolean(control(el, cmp) && !cmp.inputEl?.dom?.readOnly) };
    };
    if (command === 'option') {
      const [name, caption] = value, cmp = ui.native(field(name));
      const picker = cmp?.isExpanded && cmp.getPicker?.()?.el?.dom;
      const overlays = ui.classifyOverlays({ ownedWizard: root, expectedModal: root });
      if (!ui.visible(picker) || overlays.blockingMasks.length || overlays.foreignDialogs.length ||
        overlays.menus.some(menu => menu !== picker && !picker.contains(menu))) return null;
      return control(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === caption)), cmp);
    }
    if (!quiet) return null;
    const done = exact(buttons.done, root), error = exact(W + ';btnError', root);
    const warning = submission?.type === 'done' &&
      (ui.text(done) === 'Всё равно продолжить' || tooltip(done) === 'Всё равно продолжить') &&
      driverMissing.test(tooltip(error));
    if (command === 'applyWarning') return Boolean(warning);
    if (command === 'wizardControl') {
      if (value === 'pathOpen') return control(exact(F + ';pedDatabasePath;ValueControl;trg_picker', pane));
      if (value === 'acceptWarning') return warning && task.parameters.allow_odbc_warning && control(done);
      if (value === 'resetTitle') return control(exact(F + ';fldLabel;trg_trgReturnDefaultConnectionTitle', pane));
      const node = exact(buttons[value], root);
      if (['test', 'connect'].includes(value) && state('connection_string')?.value !== task.parameters.expected_address) return null;
      if (value === 'done' && ui.text(node) !== 'Готово') return null;
      return control(node);
    }
    if (command === 'buttons') return Object.fromEntries(Object.entries(buttons).map(([name, tid]) =>
      [name, Boolean(control(exact(tid, root)))]));
    if (command === 'editControl') {
      const [kind, name] = value, current = state(name);
      if (!current?.editable) return null;
      const { el, cmp } = current;
      if (kind === 'input') {
        const input = cmp.inputEl?.dom;
        return input?.type !== 'password' && el.contains(input) ? control(input, cmp) : null;
      }
      return control(exact(el.getAttribute('data-tid') + (kind === 'picker' ? ';trg_picker' : ';DisplayEl'), el), cmp);
    }
    if (command === 'pathMatches') {
      const address = state('connection_string'), label = state('title'), mode = state('label_mode');
      return address?.value === value && address.cmp.inputEl?.dom?.value === value &&
        (mode?.value === 'custom' || mode?.value === 'auto' && label?.value === (value || 'MS SQL'));
    }
    if (command === 'fieldMatches') {
      const [name, expected] = value, current = state(name);
      if (!current || current.value !== expected) return false;
      if (['busy_timeout', 'connection_timeout', 'lock_timeout'].includes(name) &&
        current.cmp.isValid?.() === false) return false;
      const input = current.cmp.inputEl?.dom;
      return !['connection_string', 'comment', 'title', 'login'].includes(name) || input?.value === expected;
    }
    if (command === 'fieldEditable') return state(value)?.editable ? 'editable' : 'locked';
    if (!['snapshot', 'remember', 'matchesRemembered'].includes(command)) return null;

    const heading = exact(W + ';cardWizardPanel;p.h;p.t', root);
    if (ui.text(heading) !== 'MS SQL (параметры подключения)') return null;
    const editable = {}, settings = {}, values = {};
    for (const name of Object.keys(spec.fields)) {
      const current = state(name);
      if (!current) return null;
      values[name] = current.value;
      editable[name] = current.editable;
      if (name === 'title') settings.title_valid = current.cmp.isValid?.() === true;
      if (name === 'login') settings.login_set = current.value.length > 0;
    }
    const password = ui.native(exact(F + ';pedPassword;ValueControl', pane));
    if (password?.inputEl?.dom?.type !== 'password') return null;
    settings.password_editable = Boolean(control(password.inputEl.dom, password));
    if (command === 'remember') {
      remembered.set(value, values);
      return true;
    }
    if (command === 'matchesRemembered') {
      if (!remembered.has(value)) return false;
      const expected = { ...remembered.get(value) };
      if (value === 'apply') {
        if (expected.language === '') expected.language = 'Russian';
        const baseline = remembered.get('baseline');
        if (expected.single_session && !baseline?.single_session && !baseline?.clear_pool_on_deactivate &&
          task.parameters.settings?.clear_pool_on_deactivate === true) expected.clear_pool_on_deactivate = false;
      }
      return JSON.stringify(expected) === JSON.stringify(values);
    }
    for (const [name, raw] of Object.entries(values)) {
      if (name !== 'login') settings[name] = tidy(name, raw, values.connection_string);
    }
    return { ...settings, editable };
  };
}

export function bindOdbcWizard(task, ui, W, select) {
  const editors = {
    label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
    ...Object.fromEntries(Object.entries({
      connection_string: 'DatabasePath', login: 'Login', login_prompt: 'LoginPrompt',
      system_tables: 'SystemTables', quote_names: 'QuotedObjectNames', without_client: 'WithoutClient',
      clear_pool: 'ClearPoolOnDeactivate', single_session: 'SingleConnectionMode',
      busy_timeout: 'BusyTimeout', connection_timeout: 'ConnectionTimeout', password: 'Password',
    }).map(([name, ped]) => [name, 'ped' + ped + ';ValueControl'])),
  };
  const button = (root, id) => select(ui.inside(root, W + ';' + id));
  const editor = (root, name) => ui.inside(root, W + ';DBConnectionWizard;' + editors[name]);
  const cmp = (root, name) => ui.native(editor(root, name));
  const editable = (root, name) => {
    const field = cmp(root, name);
    return Boolean(field && !field.disabled && !field.readOnly &&
      !editor(root, name).closest('.x-item-disabled,[aria-disabled="true"]'));
  };
  const flags = ['login_prompt', 'system_tables', 'quote_names', 'without_client', 'clear_pool', 'single_session'];
  const numbers = ['busy_timeout', 'connection_timeout'];
  const strings = ['title', 'comment', 'connection_string', 'login'];

  const snapshot = root => {
    const busy = cmp(root, 'busy_timeout'), raw = busy?.getRawValue?.();
    if (raw === undefined || raw === null || raw === '') return null;
    const get = name => cmp(root, name)?.getValue?.();
    const mode = get('label_mode');
    if (typeof mode !== 'boolean') return null;
    const values = { label_mode: mode ? 'auto' : 'custom' };
    for (const name of flags) {
      const value = get(name);
      if (typeof value !== 'boolean') return null;
      values[name] = value;
    }
    for (const name of strings) {
      const value = get(name);
      if (value !== null && typeof value !== 'string') return null;
      values[name] = value ?? '';
    }
    for (const name of numbers) {
      const value = get(name);
      if (!Number.isInteger(value) || value < 0 || value > 2073600) return null;
      values[name] = value;
    }
    return values;
  };

  const patch = task.parameters.settings ?? {};
  const desired = name => patch[name];
  let armed, baseline, accepted, dsnAddress;
  const control = (root, name) => {
    const host = editor(root, name);
    const field = ui.native(host);
    if (typeof field?.getValue !== 'function') return null;
    const value = field.getValue();
    const actual = name === 'label_mode' ? value === true ? 'auto' : 'custom' : value ?? '';
    if (actual === desired(name)) return { current: true };
    if (!editable(root, name)) return { blocked: true };
    const mode = name === 'label_mode' ? 'pick' : flags.includes(name) ? 'check' : 'fill';
    const element = mode === 'pick' ? host : mode === 'check' ? field.displayEl?.dom : field.inputEl?.dom;
    if (mode === 'check' && (!element || element === host || !host.contains(element))) return null;
    const selector = select(element);
    return selector ? { mode, selector, current: false } : null;
  };
  const full = root => {
    const values = snapshot(root);
    if (!values) return null;
    delete values.title;
    if (patch.title !== undefined || values.label_mode === 'custom') values.title = cmp(root, 'title').getValue() ?? '';
    return values;
  };
  return (command, value, root) => {
    if (command === 'arm') {
      armed = value;
      if (value === 'dsn' && root) dsnAddress = cmp(root, 'connection_string')?.getValue?.();
      return true;
    }
    if (!root) return null;
    if (command === 'control' && value === 'closeYes' && armed === 'close') {
      return select(ui.findCloseConfirmDialog({ ownedWizard: root })?.yesButton);
    }
    if (command === 'control' && (value === 'labelPicker' || value === 'labelChoice')) {
      const field = editor(root, 'label_mode');
      const pickerTid = W + ';DBConnectionWizard;' + editors.label_mode;
      const picker = cmp(root, 'label_mode')?.getPicker?.();
      if (!field || !editable(root, 'label_mode') || ui.classifyOverlays().hasBlockingOverlay) return null;
      if (value === 'labelPicker') return select(ui.inside(field, pickerTid + ';trg_picker'));
      const list = ui.inside(document, pickerTid + ';boundlist');
      if (picker?.el?.dom !== list || !list) return null;
      const caption = patch.label_mode === 'auto' ? 'Автоматическая метка' : 'Пользовательская метка';
      return select(ui.one(ui.all('.x-boundlist-item', list).filter(el => ui.text(el) === caption)));
    }
    if (ui.classifyOverlays().hasBlockingOverlay) return null;
    if (task.parameters.include_dsn_count && (command === 'dsnCount' || command === 'dsnClosed' ||
        command === 'control' && ['dsnPicker', 'dsnInput'].includes(value))) {
      const field = cmp(root, 'connection_string');
      const tid = W + ';DBConnectionWizard;' + editors.connection_string;
      const picker = field?.getPicker?.();
      const list = ui.inside(document, tid + ';boundlist');
      if (command === 'control' && value === 'dsnPicker') {
        return !list && editable(root, 'connection_string') && select(ui.inside(editor(root, 'connection_string'), tid + ';trg_picker'));
      }
      if (armed !== 'dsn') return null;
      if (command === 'dsnClosed') return !list && !field?.isExpanded && field?.getValue?.() === dsnAddress;
      if (picker?.el?.dom !== list || !list || field.getValue?.() !== dsnAddress) return null;
      if (command === 'control') return select(field.inputEl?.dom);
      const store = picker.getStore?.();
      const count = store?.getCount?.();
      if (!Number.isInteger(count) || count < 0 || store.isLoading?.() || store.isBufferedStore ||
          store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging || store.getTotalCount?.() > count) return null;
      return { count };
    }
    if (command === 'control') {
      if (value === 'wizardTest') return button(root, 'DBConnectionWizard;btnTestConnection');
      if (value === 'close') return button(root, 'btnClose');
      if (value === 'done' || value === 'emptyDone') {
        const done = ui.inside(root, W + ';btnDone');
        if (value === 'done') return accepted && ui.text(done) === 'Готово' && select(done);
        const error = ui.inside(root, W + ';btnError');
        const field = ui.native(error);
        const tip = field?.getTooltip?.() ?? field?.tooltip ?? error?.getAttribute('data-qtip');
        const message = typeof tip === 'string' ? tip : tip?.text;
        return task.parameters.allow_empty_path === true && armed === 'done' &&
          accepted?.connection_string === '' && cmp(root, 'connection_string')?.getValue?.() === '' &&
          /^Вс[её] равно продолжить$/iu.test(ui.text(done)) && typeof message === 'string' &&
          message.includes('Не указана строка подключения') && select(done);
      }
      return Object.hasOwn(patch, value) && control(root, value)?.selector;
    }
    if (command === 'address') return cmp(root, 'connection_string')?.getValue?.() ?? '';
    if (command === 'editControl') return control(root, value);
    if (command === 'baseline') {
      baseline = full(root);
      return Boolean(baseline);
    }
    if (command === 'draft') {
      const current = full(root);
      if (!current) return null;
      if (task.parameters.action !== 'cancel' && !current.connection_string.trim() && task.parameters.allow_empty_path !== true) {
        return { code: 'ODBC_EMPTY_ADDRESS' };
      }
      const expected = { ...baseline, ...patch };
      if (expected.label_mode === 'auto') delete expected.title;
      // Switching out of auto mode lets Studio initialize the newly editable label.
      if (patch.label_mode === 'custom' && baseline.label_mode === 'auto' && patch.title === undefined) {
        expected.title = current.title;
      }
      const matches = Object.keys(expected).every(name => expected[name] === current[name]);
      if (!matches) return { code: 'ODBC_DRAFT_UNVERIFIED' };
      accepted = current;
      return {};
    }
    if (command === 'readback' || command === 'cancelled') {
      const current = full(root);
      const expected = command === 'cancelled' ? baseline : accepted;
      return Boolean(current && expected && Object.keys(expected).every(name => expected[name] === current[name]));
    }
    if (command !== 'snapshot') return null;
    const values = snapshot(root);
    if (!values) return null;
    const { title, comment, connection_string, login, ...safe } = values;
    return {
      ...safe, connection_string_set: Boolean(connection_string), login_set: Boolean(login),
      comment_set: Boolean(comment), login_prompt_editable: editable(root, 'login_prompt'),
      password_editable: editable(root, 'password'),
    };
  };
}

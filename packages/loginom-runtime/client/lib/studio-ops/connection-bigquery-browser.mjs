export async function runBigQuery(page, task, runtime, poll, _evaluate, bind, receipt, bindDialog, bindList, guid, spec) {
  const { action, document_id, workflow_id, connection_id, settings = {}, keep_then_discard, file_picker } = task.parameters;
  let handle, output, status, failure, submitted = false, clean = true, restoring = false;
  const read = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const deadline = () => restoring ? task.deadline : task.deadline - 15000;
  const wait = (step, label) => poll(page, deadline(), step, { label });
  const until = (command, value) => wait(() => read(command, value), command);
  const fail = code => { throw Error(code); };
  const act = async (command, target, { method = 'click', value, before } = {}) => {
    const selector = await until(command, target);
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, deadline() - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await read(command, target) !== selector) fail('BIGQUERY_CONTROL_CHANGED');
    before?.();
    if (method === 'fill') {
      await locator.fill(value == null ? '' : String(value), options);
      await locator.press('Tab', options);
    } else if (method === 'press') await locator.press(value, options);
    else await locator[method](options);
  };
  const module = async () => {
    if (await read('crumb')) await act('crumb');
    else {
      if (await read('navigator')) await act('navigator');
      await act('navigatorRow');
    }
    await until('at', 'module');
  };
  const open = async () => {
    await until('listQuiet');
    const card = await until('targetCard');
    if (card.provider !== 'BigQuery') fail('BIGQUERY_WRONG_PROVIDER');
    if (card.active) fail('BIGQUERY_ACTIVE_CONNECTION');
    await until('bindTarget', connection_id);
    await act('cardRow');
    await until('selectedCard');
    if (await until('targetStatus') === 'on') fail('BIGQUERY_ACTIVE_CONNECTION');
    await act('configureInactive');
    return until('snapshot');
  };
  const discard = async (keep = false) => {
    const close = async () => {
      await until('arm', 'close');
      await act('wizardButton', 'btnClose', { method: 'press', value: 'Enter' });
    };
    await close();
    if (keep) {
      await act('closeAnswer', 'no');
      await until('matches', 'draft');
      await close();
    }
    await act('closeAnswer', 'yes');
    await until('listQuiet');
  };
  const pickFile = async (field, path) => {
    await until('remember', 'beforePicker');
    await until('arm', 'file');
    await act('fileTrigger', field);
    if (/\.p12$/i.test(path)) {
      await act('fileFilter');
      await act('fileFilterP12');
    }
    await act('fileRow', path);
    await until('fileSelected', path);
    if (task.parameters.cancel_file_picker) {
      await act('fileCancel');
      await until('matches', 'beforePicker');
    } else {
      await act('fileOpen', path);
      await until('fieldMatches', [field, path]);
    }
  };
  const set = async (field, value) => {
    if (value === undefined) return;
    if (field === file_picker) return pickFile(field, value);
    if (await read('fieldMatches', [field, value])) return;
    if (field === 'label_mode') {
      await act('modePicker');
      await act('modeChoice', value);
    } else if (typeof value === 'boolean') await act('toggle', field);
    else await act('input', field, { method: 'fill', value });
    await until('fieldMatches', [field, value]);
  };
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${bindDialog},${bindList},${guid},${JSON.stringify(spec)})`);
    await until('quiet');
    await module();
    await act('tile', 'Подключения', { method: 'dblclick' });
    await until('listQuiet');
    await until('saveSelection');
    const initial = await open();
    await until('remember', 'original');
    if (Object.hasOwn(settings, 'ca_path') && (initial.system_trust !== false || settings.system_trust === true))
      fail('BIGQUERY_CA_SYSTEM_TRUST');
    if (initial.bound_fields.some(field => Object.hasOwn(settings, field))) fail('BIGQUERY_FIELD_USES_VARIABLE');
    const finalSingleSession = settings.single_session ?? initial.single_session;
    if (Object.hasOwn(settings, 'busy_timeout') && finalSingleSession !== true) fail('BIGQUERY_TIMEOUT_REQUIRES_SINGLE_SESSION');
    if (Object.hasOwn(settings, 'clear_pool') && initial.single_session !== false && finalSingleSession !== false)
      fail('BIGQUERY_CLEAR_POOL_REQUIRES_POOL');

    // Pool cleanup must be set while pooling is enabled; timeout is set while single-session mode is enabled.
    if (settings.single_session === false) await set('single_session', false);
    await set('clear_pool', settings.clear_pool);
    if (settings.single_session === true) await set('single_session', true);
    for (const field of ['project', 'email', 'key_path', 'ca_path', 'system_trust', 'google_drive',
      'quote_names', 'busy_timeout', 'comment', 'label_mode']) await set(field, settings[field]);
    if (settings.label !== undefined && await read('fieldMatches', ['label', settings.label])) {
      await set('label_mode', 'manual');
    }
    await set('label', settings.label);
    if (settings.reset_label) {
      await act('resetLabel');
      await until('fieldMatches', ['label', 'BigQuery']);
    }
    if (settings.label !== undefined || settings.label_mode !== undefined || settings.project !== undefined) {
      await until('labelSettled', settings.label !== undefined ? 'manual' : settings.label_mode);
    }
    if (!Object.hasOwn(settings, 'ca_path')) await until('caPreserved');
    await until('remember', 'draft');
    const draft = await until('snapshot');
    if (action === 'update') {
      await until('arm', 'validate');
      await act('wizardButton', 'btnDone', { before: () => { submitted = true; } });
      const next = await wait(async () => await read('listQuiet') ? 'list'
        : await read('validationDialog') ? 'dialog'
          : await read('wizardButton', 'btnError') ? 'details' : null, 'Done or validation details');
      if (next !== 'list') {
        if (next === 'details') await act('wizardButton', 'btnError');
        const validation = await until('validationDialog');
        await act('validationOK');
        await discard();
        await open();
        await until('matches', 'original');
        submitted = false;
        fail(validation);
      }
    } else await discard(keep_then_discard);
    if (action !== 'read') {
      await open();
      await until('matches', action === 'update' ? 'applied' : 'original');
      output = await until('snapshot');
      await discard();
    } else output = draft;
    status = await until('targetStatus');
    if (status === 'on') fail('BIGQUERY_ACTIVE_CONNECTION');
  } catch (error) {
    failure = /^BIGQUERY_[A-Z_]+$/.test(error.message) ? error.message : 'BIGQUERY_UNCONFIRMED';
  } finally {
    restoring = true;
    if (handle) {
      try {
        if (await read('fileCancel')) await act('fileCancel');
        if (await read('validationOK')) await act('validationOK');
        if (await read('closeAnswer', 'yes')) await act('closeAnswer', 'yes');
        else if (await read('ownedWizard')) await discard();
        if (await read('at', 'list')) {
          await until('restoreSelection');
          await module();
        }
        if (await read('at', 'module')) {
          await act('tile', task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий', { method: 'dblclick' });
        }
        await until('at', 'scenario');
        await until('restoreFocus');
        await until('quiet');
      } catch {
        clean = false;
        failure ??= 'BIGQUERY_CLEANUP_UNCONFIRMED';
      }
      await handle.dispose().catch(() => {});
    }
  }
  return receipt(task, {
    actionKey: task.key,
    status: !failure ? 'SUCCEEDED' : submitted || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
    code: failure, cleanupComplete: clean, effectPossible: submitted || !clean,
    output: failure ? {} : { document_id, workflow_id, connection_id, action, status, settings: output,
      ...(keep_then_discard ? { kept_open: true } : {}) },
  });
}

export function bindBigQuery(task, runtime, bindDialog, bindList, guid, spec) {
  const ui = runtime(task);
  const { prefix } = ui.requireSession();
  const sensitive = new RegExp(spec.sensitive, 'iu');
  const common = bindDialog(task, runtime, bindList, task, guid, value => sensitive.test(value), [], () => false);
  const F = prefix + ';WizardModelConnectionForm', W = F + ';BigQueryODBCUniDACDBConnectionWizard';
  const exact = (tid, root = document) => ui.inside(root, tid);
  const tid = el => el?.getAttribute('data-tid');
  const shown = el => ui.visible(el) && !el.closest('.x-hidden-offsets');
  const selector = el => shown(el) && !el.disabled && !ui.native(el)?.disabled && !ui.native(el)?.readOnly
    && !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]') && !el.readOnly && (el.id ? '#' + CSS.escape(el.id) + ':visible'
      : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null);
  const saved = new Map();
  const inputNames = new Set(spec.text);
  const messageParts = (root, suffix) => ui.all('[data-tid]', root)
    .filter(el => /^msgbox(?:-\d+)?;/.test(tid(el) ?? '') && tid(el).endsWith(';' + suffix));
  const button = (root, name) => ui.one(messageParts(root, 'tlb;' + name));
  const message = root => ['cnt;cnt', 'cmp', 'MessagesView'].flatMap(suffix => messageParts(root, suffix))
    .map(ui.text).filter(Boolean).join(' ');
  let armed;
  return async (command, arg) => {
    if (command === 'ownedWizard') return common(command);
    if (!await common('ownedWizard')) {
      if (command === 'configureInactive') {
        const status = await common('targetStatus');
        return status && status !== 'on' && common('button', 'btnConfigConnection');
      }
      return common(command, arg);
    }
    const shell = exact(F), pane = shell && exact(W, shell);
    if (!shell || globalThis.Ext?.Ajax?.isLoading?.() !== false) return null;
    const field = name => {
      const el = pane && exact(W + ';' + spec.ids[name], pane);
      return shown(el) ? el : null;
    };
    const component = name => ui.native(field(name));
    const modalState = ui.classifyOverlays({ ownedWizard: shell, expectedModal: shell });
    const isolated = (modal, menu) => {
      const state = modal ? ui.classifyOverlays({ ownedWizard: shell, expectedModal: modal }) : modalState;
      const emptyMessageBox = el => /^msgbox(?:-\d+)?$/.test(tid(el) ?? '') && !message(el) && !button(el, 'ok');
      return state.foreignDialogs.every(el => modal && emptyMessageBox(el))
        && state.menus.every(el => menu && (el === menu || menu.contains(el)))
        && state.blockingMasks.every(el => el === shell && el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'));
    };
    if (command === 'closeAnswer' && armed === 'close') {
      const close = ui.findCloseConfirmDialog({ ownedWizard: shell });
      const candidates = modalState.dialogs.filter(dialog =>
        message(dialog).includes('Вы действительно хотите закрыть мастер настройки?') && button(dialog, 'yes'));
      const dialog = close?.dialog ?? ui.one(candidates, 'BigQuery close confirmation');
      const answer = dialog && button(dialog, arg);
      return dialog && isolated(dialog) && ui.text(answer) === (arg === 'yes' ? 'Да' : 'Нет') && selector(answer);
    }
    if (['validationDialog', 'validationOK'].includes(command) && armed === 'validate') {
      const dialog = ui.one(modalState.dialogs.filter(el => message(el)
        && messageParts(el, 'p.h;p.t').some(part => ui.text(part) === 'Loginom ' + task.build)
        && button(el, 'ok')), 'BigQuery validation window');
      if (!dialog || !isolated(dialog)) return null;
      const ok = button(dialog, 'ok');
      if (ui.text(ok) !== 'OK') return null;
      if (command === 'validationOK') return selector(ok);
      const diagnostics = message(dialog);
      const types = [
        ['CA_FILE_MISSING', /Файл сертификата .+не найден/i],
        ['KEY_FILE_MISSING', /файл (?:секретного )?ключа.+не найден/i],
        ['EMAIL_REQUIRED', /Не указан Email сервисного аккаунта/i],
        ['PROJECT_AND_KEY_REQUIRED', /Не указана строка подключения.*не указан путь к (?:файлу )?секретно(?:му ключу|го ключа)/i],
        ['PROJECT_REQUIRED', /Не указана строка подключения/i],
        ['KEY_REQUIRED', /Не указан путь к (?:файлу )?секретно(?:му ключу|го ключа)/i],
        ['PROJECT_INVALID', /Название проекта указано неверно/i],
        ['CONNECTION_STRING_INVALID', /Неверный формат строки подключения/i],
        ['DATASET_INVALID', /Имя набора данных указано неверно/i],
        ['TIMEOUT_INVALID', /Значение не может быть отрицательным|не может быть больше 2073600/i],
      ];
      return 'BIGQUERY_STUDIO_' + (types.find(([, pattern]) => pattern.test(diagnostics))?.[0] ?? 'VALIDATION');
    }
    if (armed === 'file' && command.startsWith('file') && command !== 'fileTrigger') {
      const file = ui.one(modalState.dialogs.filter(el => ui.text(exact('OpenDialogForm;p.h;p.t', el)) === 'Открыть файл'),
        'BigQuery file picker');
      if (!file) return null;
      const inFile = name => exact('OpenDialogForm;' + name, file);
      const filter = ui.native(inFile('cbxFileType'));
      if (command === 'fileFilterP12') {
        const picker = filter?.isExpanded && filter.getPicker?.()?.el?.dom;
        return ui.visible(picker) && isolated(file, picker) && selector(ui.one(ui.all('.x-boundlist-item', picker)
          .filter(el => ui.text(el).includes('PKCS #12') && ui.text(el).includes('*.p12'))));
      }
      if (!isolated(file)) return null;
      if (command === 'fileCancel') return selector(inFile('btnCancel'));
      if (command === 'fileFilter') return selector(inFile('cbxFileType;trg_picker'));
      if (!arg) return null;
      const name = arg?.split('/').at(-1);
      if (command === 'fileRow') {
        if (/\.p12$/i.test(name) && !String(filter?.getRawValue?.()).includes('*.p12')) return null;
        return selector(ui.one(ui.all('[data-tid]', file).filter(el =>
          tid(el).startsWith('OpenDialogForm;colName_') && ui.text(el) === name), 'BigQuery fixture file'));
      }
      const chosenName = ui.native(inFile('edtFileName'))?.getValue?.();
      const chosenPath = ui.native(inFile('edtAdjustedFileName'))?.getValue?.();
      const selected = chosenName === name && chosenPath === arg;
      return command === 'fileOpen' ? selected && selector(inFile('btnOpen')) : selected;
    }
    if (command === 'modeChoice') {
      const combo = component('label_mode'), picker = combo?.isExpanded && combo.getPicker?.()?.el?.dom;
      if (!ui.visible(picker) || !isolated(null, picker)) return null;
      const name = arg === 'auto' ? 'Автоматическая_метка' : 'Пользовательская_метка';
      return selector(exact(W + ';cbxConnectionTitleMode;boundlist;' + name, picker));
    }
    if (!isolated()) return null;
    if (command === 'arm') { armed = arg; return true; }
    if (command === 'wizardButton' && (arg === 'btnClose' || pane)) {
      const el = exact(F + ';' + arg, shell);
      if (arg === 'btnDone' && ui.text(el) !== 'Готово') return null;
      return selector(el);
    }
    if (!pane || ui.text(exact(F + ';cardWizardPanel;p.h;p.t', shell)) !== 'BigQuery (параметры подключения)') return null;
    const state = name => {
      const el = field(name), cmp = ui.native(el);
      const variableTid = W + ';' + spec.ids[name]?.replace(/;ValueControl$/, ';VariableControl');
      const variable = spec.ids[name]?.endsWith(';ValueControl') && exact(variableTid, pane);
      if (shown(variable) && !el) {
        const raw = ui.native(variable)?.getRawValue?.();
        return typeof raw === 'string' ? { variable: raw } : null;
      }
      if (!cmp || typeof cmp.getValue !== 'function') return null;
      const value = cmp.getValue();
      if (name === 'busy_timeout') return value === null || Number.isFinite(value) ? { value } : null;
      if (inputNames.has(name)) return typeof value === 'string' ? { value } : null;
      return typeof value === 'boolean' ? { value: name === 'label_mode' ? (value ? 'auto' : 'manual') : value } : null;
    };
    const collect = () => {
      const entries = Object.keys(spec.ids).map(name => [name, state(name)]);
      return entries.every(([, item]) => item) ? Object.fromEntries(entries) : null;
    };
    if (command === 'snapshot') {
      const fields = collect();
      if (!fields) return null;
      const output = { bound_fields: [], ca_editable: Boolean(selector(field('ca_path'))),
        busy_timeout_editable: Boolean(selector(field('busy_timeout'))) };
      const confidential = ['key_path', 'ca_path', 'email'].map(name => fields[name].value).filter(Boolean);
      for (const [name, item] of Object.entries(fields)) {
        if (Object.hasOwn(item, 'variable')) output.bound_fields.push(name);
        else if (['key_path', 'ca_path', 'email'].includes(name)) output[name + '_configured'] = item.value !== '';
        else if (!inputNames.has(name)) output[name] = item.value;
        else if (!sensitive.test(item.value) && !confidential.some(value => item.value.includes(value))) {
          output[name] = item.value;
        }
      }
      return output;
    }
    if (command === 'caPreserved') {
      const before = saved.get('original')?.ca_path, current = state('ca_path');
      return before && current && JSON.stringify(before) === JSON.stringify(current);
    }
    if (command === 'remember') {
      const fields = collect();
      if (!fields) return null;
      saved.set(arg, fields);
      return true;
    }
    if (command === 'matches') {
      const current = collect(), expected = saved.get(arg === 'applied' ? 'draft' : arg);
      if (!current || !expected) return null;
      const normalized = arg === 'applied' && expected.busy_timeout.value === null
        ? { ...expected, busy_timeout: { value: 0 } } : expected;
      return JSON.stringify(current) === JSON.stringify(normalized);
    }
    if (command === 'labelSettled') {
      const mode = state('label_mode')?.value, label = state('label')?.value, project = state('project');
      return (arg === undefined || mode === arg) && typeof label === 'string'
        && (mode === 'manual' || Boolean(project && ('variable' in project || label === (project.value || 'BigQuery'))));
    }
    if (command === 'fieldMatches') {
      const [name, expected] = arg;
      return state(name)?.value === (name === 'busy_timeout' && expected !== null ? Math.round(expected) : expected);
    }
    const enabled = name => selector(field(name)) && ui.native(field(name))?.readOnly !== true;
    if (command === 'input' && enabled(arg)) {
      const el = field(arg), input = component(arg)?.inputEl?.dom ?? ui.one(ui.all('input,textarea', el));
      return el.contains(input) && input?.type !== 'password' ? selector(input) : null;
    }
    if (command === 'fileTrigger' && armed === 'file' && enabled(arg))
      return selector(exact(tid(field(arg)) + ';trg_picker', field(arg)));
    if (command === 'toggle' && enabled(arg)) return selector(exact(tid(field(arg)) + ';DisplayEl', field(arg)));
    if (command === 'modePicker') return selector(exact(W + ';cbxConnectionTitleMode;trg_picker', pane));
    if (command === 'resetLabel') return selector(exact(W + ';fldLabel;trg_trgReturnDefaultConnectionTitle', pane));
    return null;
  };
}

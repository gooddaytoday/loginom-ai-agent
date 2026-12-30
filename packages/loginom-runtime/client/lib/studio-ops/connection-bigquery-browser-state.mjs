export function bindBigQuery(task, runtime, bindDialog, bindList, guid, spec, bindNode, canvasSurface, variableControl, consumerControl, bindingId) {
  const ui = runtime(task);
  const { prefix, controller } = ui.requireSession();
  const sensitive = new RegExp(spec.sensitive, 'iu');
  const F = prefix + (task.parameters.node_id ? ';WizrdMCF' : ';WizardModelConnectionForm');
  const W = F + ';BigQueryODBCUniDACDBConnectionWizard';
  const C = prefix + ';ConnectionsViewWizard';
  const exact = (tid, root = document) => ui.inside(root, tid);
  const tid = el => el?.getAttribute('data-tid');
  const shown = el => ui.visible(el) && !el.closest('.x-hidden-offsets');
  const selector = el => shown(el) && !el.disabled && !ui.native(el)?.disabled && !ui.native(el)?.readOnly
    && !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]') && !el.readOnly && (el.id ? '#' + CSS.escape(el.id) + ':visible'
      : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null);
  const node = task.parameters.node_id && bindNode(task, ui, canvasSurface, guid, selector, bindingId);
  const fromOrigin = task.parameters.action === 'open_origin';
  let list, paletteRow;
  const captureList = (...args) => { list = bindList(...args); return list; };
  const common = node && !fromOrigin ? node
    : bindDialog(task, runtime, captureList, task, guid, value => sensitive.test(value), [], () => false);
  const saved = new Map();
  const inputNames = new Set(spec.text);
  const messageParts = (root, suffix) => ui.all('[data-tid]', root)
    .filter(el => /^msgbox(?:-\d+)?;/.test(tid(el) ?? '') && tid(el).endsWith(';' + suffix));
  const button = (root, name) => ui.one(messageParts(root, 'tlb;' + name));
  const message = root => ['cnt;cnt', 'cmp', 'MessagesView'].flatMap(suffix => messageParts(root, suffix))
    .map(ui.text).filter(Boolean).join(' ');
  let armed, listBefore;
  const validationTypes = [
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
  const listState = async () => {
    if (!await common('listQuiet') || globalThis.Ext?.Ajax?.isLoading?.() !== false) return null;
    const store = controller.FController?.Store;
    const source = store && globalThis.bg.ext.GetStoreSource(store);
    const rows = source?.getRange?.();
    if (!Array.isArray(rows) || store.isLoading?.() || source.isLoading?.() || rows.length !== source.getCount?.()) return null;
    const entries = await Promise.all(rows.map(async ({ data }) =>
      [guid(await data?.Data?.Guid), { status: data?.ConnectionStatus, icon: data?.IconCls, project: data?.ConnectionPath }]));
    if (store !== controller.FController?.Store || source !== globalThis.bg.ext.GetStoreSource(store) ||
        rows.length !== source.getCount() || !source.getRange().every((row, i) => row === rows[i]) ||
        entries.some(([id, state]) => !id || ![0, 1, 2, 3].includes(state.status))) return null;
    const byId = new Map(entries);
    return byId.size === rows.length && byId;
  };
  return async (command, arg) => {
    if (fromOrigin && command === 'openOrigin') return node(command);
    if (fromOrigin && command === 'originStable') return node('quiet');
    if (task.parameters.open_via === 'palette') {
      if (['openPalette', 'paletteTarget', 'restorePalette', 'transient'].includes(command))
        return list(command, arg);
      if (command === 'paletteRow') {
        paletteRow = await list(command, arg);
        return paletteRow;
      }
      if (command === 'armPalette') return list('arm', { menuItem: 'mniSetupConnection' });
      if (command === 'paletteSetup') {
        const { model } = ui.requireSession();
        const tree = model.Items?.pnlConnections;
        const selected = tree?.getSelectionModel?.().getSelection?.();
        if (selected?.length !== 1 || !paletteRow) return null;
        const row = tree.getView?.().getNode?.(selected[0]);
        const label = row && ui.one(ui.all('[data-tid]', row).filter(el => tid(el).endsWith(';TreeText')));
        if (selector(label ?? row) !== paletteRow) return null;
        const data = selected[0].data;
        const source = await (data?.modelNode ?? data?.node ?? data?.Node ?? data?.Data);
        const id = guid(await source?.Guid) ?? guid(await source?.FConnectionNode?.Guid) ??
          guid(await (data?.guid ?? data?.Guid ?? data?.connectionGuid));
        const current = tree.getSelectionModel().getSelection();
        if (id !== task.parameters.connection_id || current.length !== 1 || current[0] !== selected[0]) return null;
        return list('menuItem', 'mniSetupConnection');
      }
    }
    if (command === 'ownedWizard') return common(command);
    const owned = await common('ownedWizard');
    if (['networkResult', 'networkOK'].includes(command)) {
      if (armed !== 'network' || (!owned && !await common('at', 'list')) ||
          globalThis.Ext?.Ajax?.isLoading?.() !== false) return null;
      const shell = owned && exact(F);
      const { dialogs } = ui.classifyOverlays({ ownedWizard: shell });
      const dialog = ui.one(dialogs.filter(el => message(el) && ui.text(button(el, 'ok')) === 'OK'));
      if (!dialog) return null;
      const overlays = ui.classifyOverlays({ ownedWizard: shell, expectedModal: dialog });
      if (overlays.foreignDialogs.some(el => !/^msgbox(?:-\d+)?$/.test(tid(el) ?? '') || message(el) || button(el, 'ok'))
          || overlays.blockingMasks.length || overlays.menus.length) return null;
      const diagnostics = message(dialog);
      const missing = /Simba ODBC Driver for Google BigQuery 64-bit["»]?\s*(?:для подключения к BigQuery\s*)?не установлен/iu.test(diagnostics);
      const validation = validationTypes.some(([, pattern]) => pattern.test(diagnostics));
      const studioError = diagnostics.startsWith('Ошибка проверки подключения');
      if (!missing && !studioError && !(validation &&
          messageParts(dialog, 'p.h;p.t').some(el => ui.text(el) === 'Loginom ' + task.build))) return null;
      if (command === 'networkOK') return selector(button(dialog, 'ok'));
      if (missing) return 'simba_driver_missing';
      return validation ? 'validation' : 'studio_error';
    }
    if (!owned) {
      if (['rememberList', 'listNetwork', 'verifyList'].includes(command)) {
        const rows = await listState();
        const current = rows && rows.get(task.parameters.connection_id);
        if (current?.icon !== 'bg-vendor-icon-bigqueryodbcunidacdbconnection') return null;
        if (command === 'verifyList') {
          if (rows.size !== listBefore?.size || [...listBefore].some(([id, before]) =>
            !rows.has(id) || rows.get(id).icon !== before.icon ||
            (id !== task.parameters.connection_id && rows.get(id).status !== before.status))) return null;
          return ['untested', 'on', 'off', 'error'][current.status];
        }
        if (current.status === 1 || typeof current.project !== 'string' || sensitive.test(current.project)
            || !await common('selectedCard')) return null;
        if (command === 'rememberList') { listBefore = rows; return true; }
        const before = listBefore?.get(task.parameters.connection_id);
        if (!before || current.status !== before.status || current.project !== before.project) return null;
        const name = task.parameters.action === 'test' ? 'btnTestConnection' : 'btnConnect';
        const control = await common('button', name);
        if (!control || !selector(exact(C + ';tbrActions;' + name))) return null;
        armed = 'network';
        return control;
      }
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
      return 'BIGQUERY_STUDIO_' + (validationTypes.find(([, pattern]) => pattern.test(diagnostics))?.[0] ?? 'VALIDATION');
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
    if (pane && command.startsWith('variable') && task.parameters.node_id) {
      return variableControl(ui, selector, isolated, pane, W + ';pedDatabasePath', command, arg);
    }
    if (task.parameters.consumer && !['arm', 'wizardButton'].includes(command)) {
      if (command === 'exportMappingOK' && armed !== 'export-mapping' ||
          command === 'exportErrorOK' && armed !== 'export-next') return null;
      if (['apply_import', 'apply_export'].includes(task.parameters.action) &&
          command !== 'exportMappingOK' && !await common('consumerGraphStable'))
        throw Error('BIGQUERY_CONSUMER_SOURCE_MISMATCH');
      if (armed === 'export-mapping') {
        const mapping = exact(F + ';DBExportMappingWizard', shell);
        if (command === 'exportMappingError') {
          return mapping && isolated() && !shell.matches('.bg-mask-message') &&
            selector(exact(F + ';btnError', shell));
        }
        if (command === 'exportMappingOK') {
          const dialog = ui.one(modalState.dialogs.filter(el =>
            messageParts(el, 'p.h;p.t').some(part => ui.text(part) === 'Loginom ' + task.build) &&
            message(el).includes('Не указано ни одного соответствия с источником данных')));
          const ok = dialog && button(dialog, 'ok');
          return mapping && ok && ui.text(ok) === 'OK' && isolated(dialog) && selector(ok);
        }
      }
      if (armed === 'export-next' && command === 'exportErrorDetails' && isolated())
        return selector(exact(F + ';btnError', shell));
      if (armed === 'export-next' && command === 'exportErrorOK') {
        const dialog = ui.one(modalState.dialogs.filter(el => message(el)
          .includes('Операция обновления записей по ключу не поддерживается текущей базой данных')));
        const ok = dialog && button(dialog, 'ok');
        return ok && ui.text(ok) === 'OK' && isolated(dialog) && selector(ok);
      }
      const result = consumerControl(task, ui, selector, isolated, shell, F, command, arg, variableControl);
      if (command === 'exportValidate' && result) armed = 'export-next';
      if (command === 'consumerAdvance' && arg === 'export_mapping' && result) armed = 'export-mapping';
      return result;
    }
    if (!isolated()) return null;
    if (command === 'arm') { armed = arg; return true; }
    if (command === 'wizardButton' && (arg === 'btnClose' || pane)) {
      const el = exact(F + ';' + arg, shell);
      if (arg === 'btnDone' && ui.text(el) !== 'Готово') return null;
      return selector(el);
    }
    if (!pane || (!task.parameters.node_id &&
        ui.text(exact(F + ';cardWizardPanel;p.h;p.t', shell)) !== 'BigQuery (параметры подключения)')) return null;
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
    if (command === 'wizardNetwork') {
      const current = collect();
      if (!current || Object.values(current).some(field => 'variable' in field) || sensitive.test(current.project.value))
        throw Error('BIGQUERY_NETWORK_TARGET_UNCONFIRMED');
      const control = selector(arg === 'test' ? exact(W + ';btnTestConnection', pane) : exact(F + ';btnExecute', shell));
      if (control) armed = 'network';
      return control;
    }
    if (command === 'snapshot') {
      const fields = collect();
      if (!fields) return null;
      const output = { bound_fields: [], ca_editable: Boolean(selector(field('ca_path'))),
        busy_timeout_editable: Boolean(selector(field('busy_timeout'))) };
      if (task.parameters.node_id && task.parameters.action === 'read') {
        const availability = name => {
          const base = W + ';' + name;
          const sw = exact(base + ';SwitchButton', pane);
          if (!shown(sw)) return 'hidden';
          // The inactive editor stays mounted off-screen while the literal value is selected.
          const variable = ui.one([...pane.querySelectorAll('[data-tid=' + JSON.stringify(base + ';VariableControl') + ']')]);
          const cmp = ui.native(variable);
          return selector(sw) && cmp && !cmp.disabled && !cmp.readOnly &&
            !variable.closest('.x-item-disabled,[aria-disabled="true"]') ? 'available' : 'disabled';
        };
        output.variable_controls = Object.fromEntries([
          ...Object.entries(spec.variableEditors).map(([field, name]) => [field, availability(name)]),
          ...Object.entries(spec.literalEditors).map(([field, name]) =>
            [field, shown(exact(W + ';' + name, pane)) ? 'no_switch' : 'hidden']),
        ]);
      }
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

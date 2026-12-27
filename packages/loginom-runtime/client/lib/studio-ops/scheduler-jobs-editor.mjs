export function schedulerEditor(ui, {stage, modal, task, expected, selector, state}) {
  const {need, all, one, native, control, hitPoint} = ui;
  const windowTid = 'MF;ModalWindow_JobEditor';
  const prefix = windowTid + ';JobEditor';
  const cmpClass = (el, name) => [native(el), native(el)?.Controller].some(cmp => cmp?.$className === name);
  need(cmpClass(modal, 'bg.ext.view.ModalWindow'), 'The scheduler editor window cannot be verified');
  const body = ui.inside(modal, prefix);
  if (!body && stage === 'wait') return null;
  need(body && cmpClass(body, 'bg.app.scheduler.view.JobEditor'), 'The scheduler editor cannot be verified');
  if (stage === 'wait') {
    const main = ui.inside(body, prefix + ';t.br;tb');
    const cmp = native(main);
    const tab = cmp?.tab?.el?.dom ?? cmp?.el?.dom ?? main;
    const cancel = ui.inside(modal, windowTid + ';btnCancel');
    return hitPoint(tab) && hitPoint(cancel) ? true : null;
  }

  const click = el => {
    need(hitPoint(el), 'The scheduler editor control is blocked');
    el.click();
  };
  if (stage.startsWith('file:')) {
    const pickerTid = 'OpenDialogForm';
    const packageField = ui.inside(body, prefix + ';cbxPackageFileName');
    const packageValue = () => native(packageField).getValue() ?? '';
    if (stage === 'file:open') {
      need(!selector && !state.fileOpening, 'A package picker was already opened');
      const trigger = ui.inside(modal, prefix + ';cbxPackageFileName;trg_trgSelectPackage');
      state.fileValue = packageValue();
      click(trigger);
      state.fileOpening = true;
      return true;
    }
    if (!selector) {
      if (stage !== 'file:closed') return null;
      if (!hitPoint(ui.inside(modal, windowTid + ';btnCancel'))) return null;
      need(packageValue() === (state.fileConfirmed ? task.packagePath : state.fileValue),
        'The package picker did not retain the expected path');
      return true;
    }
    need(state.fileOpening && cmpClass(selector, 'bg.filedialog.view.OpenDialogForm') &&
      (!state.filePicker || state.filePicker === selector), 'The scheduler package picker was replaced');
    state.filePicker = selector;
    if (stage === 'file:closed') return null;
    if (stage === 'file:cancel') {
      click(control(selector, pickerTid + ';btnCancel'));
      return true;
    }
    const panel = ui.inside(selector, pickerTid + ';pnlFileStorage');
    if (!panel) return null;
    const grid = native(ui.inside(panel, pickerTid + ';pnlFileStorage;tbl')) ?? native(panel);
    const store = grid?.getStore?.();
    if (!store || store.isLoading?.() === true || store.isLoaded?.() === false) return null;
    const {complete, items} = ui.readCompleteStoreRows(store, {maxItems: 10000});
    need(complete, 'The package picker list is incomplete');
    let record = one(items.filter(({data}) => data?.FilePath === task.packagePath), 'prepared package row');
    let type = 0;
    if (!record && stage === 'file:select') {
      type = 1;
      record = one(items.filter(({data}) => data?.Type === 1 && data.FilePath?.endsWith('/') &&
        task.packagePath.startsWith(data.FilePath)), 'prepared package folder');
      if (!record) {
        const entry = items.find(({data}) => [0, 1].includes(data?.Type) && typeof data.FilePath === 'string');
        const entryPath = entry?.data.FilePath.replace(/\/$/, '');
        const directory = entryPath?.slice(0, entryPath.lastIndexOf('/') + 1);
        if (!directory || !task.packagePath.startsWith(directory)) {
          type = 2;
          record = one(items.filter(({data}) => data?.Type === 2 && data.FileName === '..' &&
            data.FilePath?.endsWith('/')), 'package picker parent folder');
        }
      }
    }
    const path = record?.data.FilePath?.replace(/\/$/, '');
    const name = type === 2 ? '..' : path?.slice(path.lastIndexOf('/') + 1);
    need(record && name && record.data.Type === type && record.data.FileName === name,
      'The prepared package file is absent from the picker');
    const folderStep = type ? type + ':' + record.data.FilePath : null;
    if (folderStep && state.fileFolderSteps?.has(folderStep)) return null;
    const view = grid.getView?.() ?? grid;
    const row = view.getNode?.(record);
    if (!ui.visible(row)) {
      grid.ensureVisible?.(record, {select: false, focus: false});
      return null;
    }
    need(panel.contains(row) && view.getRecord(row) === record, 'The package row does not match the file record');
    if (stage === 'file:select') {
      const suffix = ';colName_' + name.replace(/\s/g, '_').replaceAll(',', '');
      const cell = one(all('[data-tid]', row).filter(el => el.getAttribute('data-tid').endsWith(suffix)),
        'prepared package filename');
      const point = hitPoint(cell);
      if (!point) {
        cell?.scrollIntoView({block: 'nearest', inline: 'nearest'});
        return null;
      }
      if (folderStep) {
        (state.fileFolderSteps ??= new Set()).add(folderStep);
        cell.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
        return null;
      }
      return {point};
    }
    need(stage === 'file:confirm', 'Unknown scheduler package picker step');
    const selected = (grid.getSelectionModel?.() ?? view.getSelectionModel?.())?.getSelection?.();
    const fileName = native(ui.inside(selector, pickerTid + ';edtFileName'))?.getValue?.();
    if (selected?.length !== 1 || selected[0] !== record || (fileName !== name && fileName !== task.packagePath))
      return null;
    const open = ui.inside(selector, pickerTid + ';btnOpen');
    if (!open || native(open)?.isDisabled?.() === true || native(open)?.disabled === true || !hitPoint(open)) return null;
    click(control(selector, pickerTid + ';btnOpen'));
    state.fileConfirmed = true;
    return true;
  }
  const find = (id, hidden = false) => {
    const selector = `[data-tid=${JSON.stringify(prefix + ';' + id)}]`;
    const el = one(hidden ? [...body.querySelectorAll(selector)] : all(selector, body), id);
    return native(el);
  };
  const lookup = (id, hidden = false) => {
    const cmp = find(id, hidden) ?? (hidden && /^\w+$/.test(id) ? native(body).down?.('#' + id) : null);
    need(cmp, 'Scheduler editor field is unavailable: ' + id);
    return cmp;
  };
  const value = (name, hidden) => {
    const field = lookup(name, hidden);
    need(typeof field.getValue === 'function', 'Scheduler field cannot be read: ' + name);
    const val = field.getValue();
    if (val && typeof val.toISOString === 'function') {
      need(Number.isFinite(val.getTime()), 'Invalid scheduler date: ' + name);
      return val.toISOString();
    }
    need(val == null || ['string', 'number', 'boolean'].includes(typeof val), 'Unsupported scheduler field value: ' + name);
    return val ?? null;
  };
  function values(names, hidden) {
    return Object.fromEntries(names.map(name => [name, value(name, hidden)]));
  }
  function records(name, hidden) {
    const {complete, items} = ui.readCompleteStoreRows(lookup(name, hidden).getStore?.(), {maxItems: 50});
    need(complete, 'The scheduler editor list is incomplete: ' + name);
    return items.map(item => item.data);
  }
  function rows(name, keys, hidden) {
    return records(name, hidden).map(data => Object.fromEntries(keys.map(key => {
      const field = data?.[key];
      const scalar = entry => entry == null || ['string', 'boolean', 'number'].includes(typeof entry);
      need(scalar(field) || Array.isArray(field) && field.every(scalar), 'Unsupported scheduler row field: ' + key);
      return [key, field ?? null];
    })));
  }

  const readers = {
    main: hidden => ({
      package_path: value('cbxPackageFileName', hidden) ?? '',
      node_key: value('edtNodeKey', hidden) ?? '',
      caption: value('edtCaption', hidden) ?? '',
      description: value('edtDescription', hidden) ?? '',
      enabled: value('chkEnabled', hidden),
    }),
    schedule: hidden => {
      const repeat = value('chkRepeat', hidden);
      const repeatFieldsHidden = hidden || repeat === false;
      return {
        edtStartTime: value('edtStartTime', hidden),
        edtEndTime: value('edtEndTime', repeatFieldsHidden),
        chkRepeat: repeat,
        chkStartIfMissedSchedule: value('chkStartIfMissedSchedule', hidden),
        ...values(['edtPeriodCount', 'cbbPeriodType'], repeatFieldsHidden),
      };
    },
    dependencies: hidden => rows('grdStartAfterJobs', ['JobGuid', 'JobGuid2', 'StatusesArray'], hidden),
    startup: hidden => value('chkStartOnServerStartup', hidden),
    variables: hidden => rows('grdVariables', ['Name', 'DestDisplayName', 'DestDataType', 'DataType'], hidden),
    execution: hidden => values(['chkSkipOverlappedExecution', 'chkTeach', 'chkSavePackage', 'chkStopTimeout',
      'edtStopTimeoutCount', 'cbbStopTimeoutUnit', 'edtHistoryCount', 'cbxDeactivateUpstreamOnCompletion'], hidden),
  };
  const tabs = {
    main: 't.br;tb', triggers: 'tabTriggers', schedule: 'tabSchedule',
    dependencies: 'pnlTriggers;t.br;tb', startup: 'tabStartOnServerStartup',
    variables: 't.br;tb-1', execution: 't.br;tb-2',
  };

  // The public properties omit variable values and schedule filters.
  const retained = () => {
    const buttons = [
      ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(day => 'btn' + day),
      ...Array.from({length: 31}, (_, i) => 'btnDay' + (i + 1)), 'btnLastDayOfMonth',
      ...['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
        'September', 'October', 'November', 'December'].map(month => 'btn' + month),
    ];
    const filterPanel = find('pnlScheduleFilters', true) ?? native(body).down?.('#pnlScheduleFilters');
    need(filterPanel || value('edtStartTime', true) === null && value('edtEndTime', true) === null,
      'The scheduled task filters are unavailable');
    const filters = filterPanel ? {
      time: values(['edtTimeFilterStart', 'edtTimeFilterEnd'], true),
      pressed: buttons.map(id => {
        const button = lookup(id, true);
        const pressed = button.getPressed?.() ?? button.pressed;
        need(typeof pressed === 'boolean', 'Scheduler filter state is unavailable: ' + id);
        return pressed;
      }),
    } : null;
    return JSON.stringify({
      target: values(['cbxPackageFileName', 'edtNodeKey', 'chkEnabled'], true),
      filters,
      dependencies: records('grdStartAfterJobs', true).map(({Statuses, Index}) => ({Statuses, Index})),
      variables: records('grdVariables', true).map(({Value, Index}) => ({Value, Index})),
    });
  };

  if (stage.startsWith('tab:')) {
    const tid = tabs[stage.slice(4)];
    const candidate = lookup(tid, true);
    const tab = candidate.tab?.el?.dom ?? candidate.el.dom;
    need(body.contains(tab), 'Scheduler editor tab is unavailable: ' + tid);
    need(native(tab)?.isDisabled?.() !== true, 'The scheduler editor control is blocked');
    if (hitPoint(tab)) {
      tab.click();
      return true;
    }
    if (!ui.visible(tab)) return null;
    const {x, y, width, height} = tab.getBoundingClientRect();
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    if (hit && !tab.contains(hit)) {
      const mask = hit.closest?.('.x-mask:not(.x-mask-msg)');
      if (mask && !ui.text(mask)) return null;
      const toast = hit.closest?.('.x-window,.bg-dialog');
      if (toast && ui.isInfoToast?.(toast)) return null;
    }
    throw Error('The scheduler editor control is blocked');
  }
  if (stage === 'read:retained') return {value: retained()};
  if (stage.startsWith('read:')) return {value: readers[stage.slice(5)](false)};
  if (stage === 'set') {
    const {command, package_path, caption, description, whole_package, entry_source = 'scheduler'} = task.parameters;
    const patch = {
      cbxPackageFileName: ['create', 'cancel_add'].includes(command) && entry_source === 'scheduler' &&
        task.parameters.package_picker !== 'dialog' ? package_path : undefined,
      edtNodeKey: whole_package ? '' : undefined,
      edtCaption: caption,
      edtDescription: description,
    };
    for (const [id, intended] of Object.entries(patch)) {
      if (intended === undefined) continue;
      const field = lookup(id);
      need(field.isDisabled?.() !== true && field.disabled !== true && field.readOnly !== true &&
        typeof field.setValue === 'function', 'Scheduler editor field cannot be changed: ' + id);
      field.setValue(intended);
      field.inputEl?.dom?.blur();
      need(field.getValue() === intended && field.isValid?.() === true, 'Scheduler editor rejected: ' + id);
    }
    return true;
  }
  if (stage === 'cancel') {
    click(control(modal, windowTid + ';btnCancel'));
    return true;
  }
  need(stage === 'apply' || stage === 'check', 'Unknown scheduler editor step');
  const snapshot = Object.fromEntries(Object.entries(readers).map(([name, read]) => [name, read(true)]));
  const {retained_settings, ...desired} = expected;
  const metadataOnly = task.parameters.command === 'edit' && !task.parameters.whole_package &&
    task.parameters.node_guid === undefined && task.parameters.node_name === undefined &&
    task.parameters.enabled === undefined &&
    (task.parameters.package_path === undefined || task.parameters.package_path === snapshot.main.package_path);
  need(JSON.stringify(snapshot) === JSON.stringify(desired) &&
    (metadataOnly && typeof retained_settings === 'string' ? retained() === retained_settings :
      snapshot.schedule.edtStartTime === null && snapshot.schedule.edtEndTime === null &&
      snapshot.dependencies.length === 0 && snapshot.startup === false && snapshot.execution.chkSavePackage === false),
    'The editor changed or the task may run automatically or save its package');
  const apply = control(modal, windowTid + ';btnApply');
  need(hitPoint(apply), 'Apply is blocked');
  if (stage === 'apply') apply.click();
  return true;
}

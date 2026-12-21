export function schedulerEditor(ui, {stage, modal, task, expected}) {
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
  const lookup = (id, hidden = false) => {
    const selector = `[data-tid=${JSON.stringify(prefix + ';' + id)}]`;
    const el = one(hidden ? [...body.querySelectorAll(selector)] : all(selector, body), id);
    const cmp = native(el);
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
  function rows(name, keys, hidden) {
    const {complete, items} = ui.readCompleteStoreRows(lookup(name, hidden).getStore?.(), {maxItems: 50});
    need(complete, 'The scheduler editor list is incomplete: ' + name);
    return items.map(({data}) => Object.fromEntries(keys.map(key => {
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
    schedule: hidden => values(['edtStartTime', 'edtEndTime', 'chkRepeat', 'chkStartIfMissedSchedule',
      'edtPeriodCount', 'cbbPeriodType'], hidden),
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
  if (stage.startsWith('read:')) return {value: readers[stage.slice(5)](false)};
  if (stage === 'set') {
    const {command, package_path, caption, description, whole_package, entry_source = 'scheduler'} = task.parameters;
    const patch = {
      cbxPackageFileName: command === 'create' && entry_source === 'scheduler' ? package_path : undefined,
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
  need(JSON.stringify(snapshot) === JSON.stringify(expected) &&
    snapshot.schedule.edtStartTime === null && snapshot.schedule.edtEndTime === null &&
    snapshot.dependencies.length === 0 && snapshot.startup === false && snapshot.execution.chkSavePackage === false,
  'The editor changed or the task may run automatically or save its package');
  const apply = control(modal, windowTid + ';btnApply');
  need(hitPoint(apply), 'Apply is blocked');
  if (stage === 'apply') apply.click();
  return true;
}

export function schedulerExecution(ui, {step, modal, task, expected, state, target, click}) {
  const {need, native, inside, hitPoint, one} = ui;
  const windowTid = 'MF;ModalWindow_JobEditor';
  const base = windowTid + ';JobEditor;';
  const fields = task.fields;
  const {field, value} = expected ?? {};
  const fieldOf = id => native(inside(modal, base + id));

  if (step === 'remember_run' || step === 'apply') {
    const current = Object.fromEntries(Object.values(fields).map(id => {
      const component = fieldOf(id);
      need(typeof component?.getValue === 'function', 'The execution field is unreadable: ' + id);
      return [id, component.getValue() ?? null];
    }));
    need(JSON.stringify(current) === JSON.stringify(expected.execution), 'The execution settings changed');
    if (step === 'remember_run') {
      const savePackage = current.chkSavePackage;
      need(typeof savePackage === 'boolean', 'The run could save an unverified package');
      const id = JSON.stringify([target.item.user_name, target.item.guid.replace(/[{}]/g, '').toLowerCase()]);
      state.inspected.set(id, {record: target.record, snapshot: JSON.stringify(target.item), savePackage});
      return true;
    }
    const apply = inside(modal, windowTid + ';btnApply');
    if (!hitPoint(apply)) return null;
    state.opening = 'apply';
    return click(apply);
  }

  const id = fields[field];
  const component = fieldOf(id);
  need(id && component && component.isDisabled?.() !== true && component.disabled !== true &&
    component.readOnly !== true && typeof component.getValue === 'function', 'Execution field is unavailable: ' + field);
  if (!['stop_timeout_unit', 'deactivate_upstream_on_completion'].includes(field)) {
    if (component.getValue() !== value) {
      need(typeof component.setValue === 'function', 'Execution field is not editable: ' + field);
      component.setValue(value);
      component.inputEl?.dom?.blur();
    }
    need(component.getValue() === value && component.isValid?.() !== false, 'Execution field rejected: ' + field);
    return true;
  }
  const texts = field === 'stop_timeout_unit'
    ? {2: 'секунд', 3: 'минут', 4: 'часов', 5: 'дней'} : null;
  const verify = expected.verify === true;
  const picker = component.getPicker?.();
  const store = picker?.getStore?.() ?? component.getStore?.();
  const record = one((store?.getRange?.() ?? []).filter(record => record.data?.Value === value), 'execution picker value');
  if (verify) {
    const display = texts?.[value] ?? record?.data?.[component.displayField];
    return typeof display === 'string' && component.getValue() === value &&
      component.getRawValue?.() === display && !component.isExpanded ? true : null;
  }
  if (!component.isExpanded) {
    const trigger = inside(modal, base + id + ';trg_picker');
    if (!hitPoint(trigger)) return null;
    trigger.click();
    return {opened: true};
  }
  const pickerEl = one(ui.exact(base + id + ';boundlist'), 'execution picker');
  if (!pickerEl || !record) return null;
  const option = picker.getNode?.(record);
  need(pickerEl.contains(option) && picker.getRecord?.(option) === record, 'Execution picker option changed');
  return click(option) ? {selected: true} : null;
}

export async function editSchedulerExecution({task, read, wait, properties, refuse, succeed, effect, forRun}) {
  const params = task.parameters;
  const command = task.command;
  const selected = await wait('owned', 'the owned task', params);
  const target = selected[0];
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  async function open() {
    await wait('select', 'selected job', params);
    await wait('editor:open', 'job editor button', params);
    await wait('editor:wait', 'job editor readiness', params);
    const snapshot = await properties(read, wait, params);
    const {main} = snapshot;
    if (main.caption !== target.caption || main.package_path !== target.package_path ||
        main.node_key !== target.node_key || main.enabled !== target.enabled)
      throw Error('The task editor differs from the addressed definition.');
    return snapshot;
  }
  async function close() {
    await wait('editor:cancel', 'cancel job editor', params);
    await wait('editor:closed', 'closed job editor', params);
  }
  const unpack = snapshot => Object.fromEntries(Object.entries(task.fields).map(([field, id]) => [field, snapshot.execution[id]]));
  const baseline = await open();
  if (forRun) {
    await wait('editor:tab:execution', 'run parameters', params);
    await wait('editor:remember_run', 'verified save-package flag', params, baseline);
    await close();
    return baseline.execution;
  }
  if (command === 'inspect_execution') {
    await close();
    return succeed({job: target, execution: unpack(baseline)});
  }

  const change = Object.keys(task.fields).filter(field => params[field] !== undefined);
  // Disabling the timeout hides its dependent fields. Read and set them before disabling it.
  if (params.stop_timeout_enabled === false) change.push(...change.splice(change.indexOf('stop_timeout_enabled'), 1));
  const intended = {...baseline.execution};
  for (const field of change) intended[task.fields[field]] = params[field];
  const changed = !same(baseline.execution, intended);
  const cancel = command === 'cancel_edit_execution';
  const apply = !cancel && changed;
  const fieldsToPatch = cancel || changed ? change : [];
  const openExecution = () => wait('editor:tab:execution', 'execution settings tab', params);
  if (fieldsToPatch.length) await openExecution();
  for (const field of fieldsToPatch) {
    const value = params[field];
    const request = {field, value};
    if (['stop_timeout_unit', 'deactivate_upstream_on_completion'].includes(field)) {
      const menu = await wait('editor:patch', 'execution picker trigger', params, request);
      if (!menu.selected) await wait('editor:patch', 'execution picker option', params, request);
      await wait('editor:patch', 'execution picker readback', params, {...request, verify: true});
    } else await wait('editor:patch', 'execution field ' + field, params, request);
  }
  const draft = await properties(read, wait, params);
  if (!same({...baseline, execution: intended}, draft)) throw Error('The execution draft changed other settings.');
  if (!apply) await close();
  else {
    await openExecution();
    effect();
    await wait('editor:apply', 'apply execution settings', params, draft);
    const applied = await wait('editor:applied', 'applied execution settings or validation refusal', params);
    if (applied.refused) {
      await wait('box:closed', 'validation acknowledgement', params);
      await close();
      return refuse('SCHEDULER_APPLY_REFUSED', applied.refused);
    }
    await wait('editor:closed', 'closed job editor', params);
  }
  const persisted = await open();
  await close();
  if (!draft.execution.chkStopTimeout && apply) {
    intended.edtStopTimeoutCount = 1;
    intended.cbbStopTimeoutUnit = 4;
  }
  if (!same(apply ? {...baseline, execution: intended} : baseline, persisted))
    throw Error('The reopened editor differs from the expected settings.');
  return succeed({job: target, execution: unpack(persisted), draft: unpack(draft), cancelled: cancel,
    ...(cancel ? {} : {changed})});
}

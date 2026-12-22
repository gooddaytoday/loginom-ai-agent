export function schedulerSessionActions(ui, ctx) {
  const {stage, task, expected, state, box, modal, overlays, own, exact, button, click,
    inventory, selected, targets, norm, keyOf} = ctx;
  const {need, hitPoint, all, one, native, text, inside} = ui;
  const command = task.command;
  const deleting = command === 'delete_running';

  if (stage === 'run') {
    const available = targets?.length && targets.every(target => {
      if (!target) return false;
      const {item, record} = target;
      const probe = state.inspected.get(keyOf(item.user_name, item.guid));
      return probe?.record === record && item.enabled && JSON.stringify(item) === probe.snapshot &&
        (probe.savePackage === false || task.parameters.allow_save_package === true);
    });
    const runBtn = button('Run');
    const runComponent = native(runBtn);
    if (!available || !runBtn || runBtn.disabled || runComponent?.isDisabled?.() === true ||
        runComponent?.disabled === true ||
        runBtn.closest('.x-btn-disabled,.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]'))
      return {refused: true};
    own();
    exact();
    if (!hitPoint(runBtn)) return null;
    const started = Date.now();
    runBtn.click();
    return {started, before: targets.map(({item}) => item)};
  }
  if (stage === 'confirm:open') {
    own();
    exact();
    const control = button(deleting ? 'Delete' : 'Stop');
    if (!hitPoint(control)) return null;
    state.opening = 'confirm';
    return click(control);
  }
  if (stage === 'row:menu_closed') return overlays.menus.length ? null : true;
  if (stage === 'row:menu') {
    const menu = one(overlays.menus, 'scheduler session menu');
    if (!menu) return null;
    const entry = one(all('[data-tid]', menu).filter(el => /^mn;mn\.i(?:-\d+)?$/.test(el.getAttribute('data-tid')) &&
      text(el) === 'Перейти к задаче'), 'Go to job');
    need(entry, 'The scheduler session menu has no Go to job entry');
    if (expected.missing_job || native(entry)?.isDisabled?.() ||
        entry.closest('.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return {deleted: true};
    return click(entry);
  }
  if (stage === 'row:arrived') {
    if (selected().length !== 1 || norm(selected()[0].data?.Guid) !== norm(state.rowJob)) return null;
    const matches = inventory.filter(({record}) => record === selected()[0]);
    return matches.length === 1 ? matches[0].item : null;
  }

  if (stage === 'box:closed') {
    if (box) return null;
    state.box = null;
    state.opening = null;
    return true;
  }
  if (stage === 'editor:applied' && !box) return modal ? null : {applied: true};
  if (!box) return null;
  need(!state.box || state.box === box, 'The scheduler message box changed');
  const cmp = native(box);
  need(cmp?.xtype === 'messagebox' || cmp?.getXType?.() === 'messagebox', 'An unexpected dialog is open');
  const marker = /^msgbox(?:-\d+)?$/;
  const prefixes = new Set(all('[data-tid]', box).map(el => el.getAttribute('data-tid'))
    .filter(id => /^msgbox(?:-\d+)?;(?:p\.h;p\.t|tlb;(?:yes|no|cancel|ok)|cnt;cnt;MessagesView)$/.test(id))
    .map(id => id.split(';', 1)[0]));
  const rootId = box.getAttribute('data-tid');
  const prefix = rootId ?? (prefixes.size === 1 ? [...prefixes][0] : null);
  need(marker.test(prefix) && [...prefixes].every(id => id === prefix), 'Cannot identify the scheduler message box');
  const find = suffix => inside(box, prefix + ';' + suffix);
  const title = text(find('p.h;p.t'));
  const messages = find('cnt;cnt;MessagesView');
  const message = text(messages ?? find('cnt;cnt;cmp') ?? find('cnt;cmp'));
  state.box = box;

  if (stage === 'box:confirm') {
    own();
    exact();
    const single = targets.length === 1;
    const labels = deleting ? {yes: 'Удалить и остановить', no: 'Только удалить', cancel: 'Отмена'} :
      {yes: 'Остановить', no: 'Нет'};
    const wantedTitle = deleting ? single ? 'Удаление задачи' : 'Удаление выбранных задач' : 'Остановка сессий';
    if (!title || !message) return null;
    need(title === wantedTitle, 'The confirmation title differs from the requested action');
    if (deleting) need(message === (single ? 'Удалить задачу и остановить активные сессии?' :
      'Удалить выбранные задачи и остановить активные сессии?'), 'The deletion message differs from the verified selection');
    else need(/^Остановить\s/u.test(message) && /сесси/u.test(message), 'The stop message is unexpected');
    for (const [suffix, label] of Object.entries(labels)) {
      const control = find('tlb;' + suffix);
      if (!control) return null;
      need(text(control) === label, 'The confirmation button differs from the requested mode');
    }
    const choice = deleting ? {delete_and_stop: 'yes', delete_only: 'no', cancel: 'cancel'}[task.parameters.mode] :
      command === 'stop_jobs' ? 'yes' : 'no';
    return click(find('tlb;' + choice));
  }
  if (stage === 'editor:applied') {
    need(modal && state.opening === 'apply' && title === 'Loginom 7.4.2' &&
      /^(Значение тайм-аута остановки должно быть положительным|Запускаемый пакет не указан|Не удалось найти запускаемый пакет)/i.test(message),
    'Unexpected dialog after applying execution settings');
    if (!click(find('tlb;ok'))) return null;
    return {refused: message};
  }
  need(state.opening === 'error' && title === 'Loginom 7.4.2', 'Unexpected scheduler error dialog');
  if (stage === 'box:expand_error') {
    if (!messages || !message) return null;
    const expand = one(all('[data-tid]', box).filter(el => el.getAttribute('data-tid').endsWith('DetailPanel;btnDetais')),
      'scheduler error details button');
    if (!click(expand)) return null;
    state.summary = message;
    return true;
  }
  if (stage === 'box:read_error') {
    const detail = one(all('[data-tid]', box).filter(el => el.getAttribute('data-tid').endsWith('DetailPanel;cmpDetailText')),
      'scheduler error detail text');
    const details = text(detail ?? one(all('.bg-errdetail-text', box), 'scheduler error text'));
    if (!details) return null;
    if (!click(find('tlb;ok') ?? find('p.h;close'))) return null;
    return {summary: state.summary, details};
  }
  throw Error('Unknown scheduler message step: ' + stage);
}

export async function schedulerRowAction({task, page, wait, waitUntil, active, log, succeed, refuse, effect}) {
  const {command, parameters} = task;
  const {job_guid, entry_guid, session_id, source} = parameters;
  const usingLog = command === 'inspect_error' || command === 'go_to_job' && source !== 'active';
  const norm = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const address = parameters.jobs?.[0];
  const jobGuid = job_guid ?? address?.guid;
  const matchesSession = row => norm(row.JobGuid) === norm(jobGuid) && row.SessionID === session_id;
  let scope = {...parameters, jobs: undefined, root: true};
  if (command === 'stop_session') {
    const inventory = await wait('inventory', 'the owning scheduler job');
    const owners = inventory.filter(entry => norm(entry.guid) === norm(jobGuid));
    if (owners.length !== 1 || owners[0].user_name !== task.account || address && address.user_name !== task.account)
      return refuse('SCHEDULER_ADDRESS_REFUSED', 'The session does not belong to an exact owned job.');
    scope = {...parameters, jobs: [{user_name: owners[0].user_name, guid: owners[0].guid}]};
  }
  const snapshot = usingLog ? await log(scope) : await active(scope);
  const matches = snapshot.items.filter(entry_guid ? row => norm(row.Guid) === norm(entry_guid) : matchesSession);
  if (matches.length !== 1 || (!snapshot.complete && (session_id === -1 || command === 'stop_session')))
    return refuse('SCHEDULER_SESSION_UNAVAILABLE', 'A unique session at the requested address could not be verified.');
  const [item] = matches;
  const index = snapshot.items.indexOf(item);
  const target = {index, item, kind: usingLog ? 'log' : 'active'};
  if (command === 'inspect_error') {
    if (!item.ErrorMessage?.trim()) return refuse('SCHEDULER_ERROR_DETAILS_UNAVAILABLE', 'The addressed entry has no error text.');
    const {point} = await wait('store:row', 'the addressed error link', scope, {...target, handle: 'error'});
    await page.mouse.click(point.x, point.y);
    await wait('box:expand_error', 'scheduler error details');
    const details = await wait('box:read_error', 'the expanded error');
    await wait('box:closed', 'closed error details');
    return succeed({...details, entry_guid: item.Guid, job_guid: item.JobGuid, session_id: item.SessionID, status: item.Status});
  }
  if (command === 'go_to_job') {
    const {point} = await wait('store:row', 'the addressed session row', scope, target);
    await page.mouse.click(point.x, point.y, {button: 'right'});
    const went = await wait('row:menu', 'the scheduler session menu', scope, item);
    if (went.deleted) {
      await page.keyboard.press('Escape');
      await wait('row:menu_closed', 'closed session menu');
      return refuse('SCHEDULER_JOB_DELETED', 'The session refers to a deleted or unavailable job.');
    }
    await wait('row:menu_closed', 'closed session menu');
    return succeed({job: await wait('row:arrived', 'the exact job selection')});
  }
  effect();
  await wait('store:row', 'the addressed stop icon', scope, {...target, handle: 'stop'});
  await active(scope, items => !items.some(matchesSession));
  const final_status = await waitUntil('the terminal status of the addressed session', async () => {
    const entry = await log(scope, {find: matchesSession});
    return entry?.Status;
  });
  const canceled = final_status === 4;
  return succeed({job_guid: item.JobGuid, session_id: item.SessionID, canceled, final_status,
    ...(canceled ? {stopped: true} : {})});
}

export function schedulerDeleteSurface(ui, ctx) {
  const {stage, task, prep, panel, tid, expected, inventory, targets, selectionModel, exactSelection, confirmation, messageBoxTid, click, button} = ctx;
  const {need, native, inside, text} = ui;
  const state = prep.schedulerJobs;
  const sameOperation = state?.operationId === task.operationId && state.panel === panel;
  const details = inside(panel, tid + ';pnlDetails');
  const activeTid = tid + ';pnlDetails;p.h;t.br;tb';
  const activeTab = inside(details, activeTid);
  const grid = native(inside(details, tid + ';ActiveSessions'));
  const store = grid?.getStore?.();
  const active = Boolean(activeTab?.classList.contains('x-tab-active') && store);

  if (stage === 'details') {
    if (!details) click(button('Details'));
    return true;
  }
  if (stage === 'active_tab') {
    if (!activeTab) return null;
    if (!activeTab.classList.contains('x-tab-active')) click(ui.control(details, activeTid));
    return true;
  }
  if (stage === 'watch_active') {
    if (!active) return null;
    need(typeof store.on === 'function' && typeof store.un === 'function', 'The active-session load cannot be attributed');
    const watch = {operationId: task.operationId, panel, grid, store, loaded: false};
    const scope = targets.map(({record}) => record);
    if (targets.length > 1) {
      need(typeof store.loadData === 'function', 'The active-session load cannot be attributed');
      const hasOwnLoadData = Object.prototype.hasOwnProperty.call(store, 'loadData');
      const originalLoadData = store.loadData;
      const matchesScope = () => {
        const current = selectionModel.getSelection();
        return current.length === scope.length && scope.every(record => current.includes(record));
      };
      const onClear = () => { watch.loaded = false; };
      store.on('clear', onClear);
      store.loadData = function (...args) {
        watch.loaded = false;
        const result = originalLoadData.apply(this, args);
        watch.loaded = matchesScope();
        return result;
      };
      let disposed = false;
      watch.dispose = () => {
        if (disposed) return;
        store.un('clear', onClear);
        if (hasOwnLoadData) store.loadData = originalLoadData;
        else delete store.loadData;
        disposed = true;
      };
    } else {
      const onBeforeLoad = (_store, operation) => {
        const current = selectionModel.getSelection();
        watch.request = operation && current.length === scope.length && scope.every(record => current.includes(record))
          ? operation : null;
        watch.loaded = false;
      };
      const onLoad = (_store, _records, success, operation) => {
        watch.loaded = success === true && Boolean(operation) && operation === watch.request;
      };
      store.on('beforeload', onBeforeLoad);
      store.on('load', onLoad);
      watch.dispose = () => {
        store.un('beforeload', onBeforeLoad);
        store.un('load', onLoad);
      };
    }
    prep.schedulerJobs = watch;
    return true;
  }
  exactSelection();
  need(JSON.stringify(inventory) === JSON.stringify(expected) &&
    targets.every(({item}) => item.user_name === task.account), 'The selected definitions changed before deletion');

  function idle() {
    if (!active || !sameOperation || state.grid !== grid || state.store !== store || !state.loaded) return null;
    const {complete, items} = ui.readCompleteStoreRows(store, {maxItems: 1000});
    if (!complete) return null;
    const guid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
    const addresses = new Set(targets.map(({item}) => guid(item.guid)));
    if (items.some(({data}) => !data?.JobGuid || !Number.isSafeInteger(Number(data.SessionID)) || Number(data.SessionID) <= 0))
      return {refused: 'The active-session records are incomplete.'};
    if (items.some(({data}) => addresses.has(guid(data.JobGuid)))) return {refused: 'A selected task has an active session.'};
    return true;
  }
  if (stage === 'idle') return idle();
  if (stage === 'open_delete') {
    if (task.parameters.command === 'delete') {
      need(prep.receipts.get(task.sourceOperation).packageNode?.ReadOnly === false, 'The prepared package became read-only');
      const proof = idle();
      if (proof !== true) return proof ?? {refused: 'The current idle state could not be verified.'};
    }
    const trigger = button('Delete');
    if (sameOperation) state.opening = true;
    else prep.schedulerJobs = {operationId: task.operationId, panel, opening: true};
    click(trigger);
    return true;
  }
  const dialogTid = messageBoxTid(confirmation);
  need(sameOperation && state.opening && dialogTid, 'The deletion dialogue does not belong to this operation');
  const single = targets.length === 1;
  const title = text(inside(confirmation, dialogTid + ';p.h;p.t'));
  const message = text(inside(confirmation, dialogTid + ';cnt;cnt;cmp'));
  need(title === (single ? 'Удаление задачи' : 'Удаление выбранных задач') &&
    message === (single ? 'Удалить задачу и остановить активные сессии?' :
      'Удалить выбранные задачи и остановить активные сессии?'),
  'The deletion confirmation text does not match the exact selection');
  for (const [suffix, label] of [['yes', 'Удалить и остановить'], ['no', 'Только удалить'], ['cancel', 'Отмена']]) {
    need(text(inside(confirmation, dialogTid + ';tlb;' + suffix)) === label, 'The deletion confirmation buttons changed');
  }
  state.confirmation ??= confirmation;
  need(state.confirmation === confirmation, 'The deletion confirmation was replaced');
  if (stage === 'confirm_delete') {
    need(prep.receipts.get(task.sourceOperation).packageNode?.ReadOnly === false, 'The prepared package became read-only');
    const proof = idle();
    if (proof !== true) return proof ?? {refused: 'The current idle state could not be verified.'};
  }
  const cancel = stage === 'cancel_delete';
  click(ui.control(confirmation, dialogTid + (cancel ? ';tlb;cancel' : ';tlb;no'), cancel ? 'Отмена' : 'Только удалить'));
  state.opening = false;
  return true;
}

export async function deleteSchedulerJobs({task, read, wait, succeed, result, output}) {
  const {command} = task.parameters;
  const confirm = command === 'delete';
  const before = await read('inventory');
  const refuse = message => result({status: 'NOT_APPLIED', code: 'SCHEDULER_DELETE_REFUSED', message});
  if (confirm) {
    try {
      await wait('details', 'scheduler details panel');
      await wait('active_tab', 'active sessions tab');
      await wait('watch_active', 'active-session store');
      await wait('select', 'selected definitions for deletion');
      await wait('selection', 'verified selection for deletion');
      const proof = await wait('idle', 'fresh complete active sessions for the exact selection', task.parameters, before);
      if (proof.refused) return refuse(proof.refused);
    } catch (error) {
      return refuse('A fresh complete active-session read for the exact selection could not be verified. ' + error.message);
    }
  }
  const opening = await read('open_delete', before);
  if (opening.refused) return refuse(opening.refused);
  const decision = await wait(confirm ? 'confirm_delete' : 'cancel_delete',
    'verified scheduler deletion dialog', task.parameters, before);
  if (decision.refused) {
    await wait('cancel_delete', 'verified scheduler deletion cancellation', task.parameters, before);
    await wait('delete_closed', 'closed deletion dialog');
    if (JSON.stringify(await read('inventory')) !== JSON.stringify(before))
      throw Error('The task definitions changed during deletion cancellation');
    return refuse(decision.refused);
  }
  const current = await wait('delete_closed', 'closed deletion dialog');
  if (!confirm) {
    if (JSON.stringify(await read('inventory')) !== JSON.stringify(before))
      throw Error('The task definitions changed during deletion cancellation');
    return succeed({...current, deletion_cancelled: true});
  }
  await read('refresh');
  const refreshed = await wait('refreshed', 'fresh tree after deletion');
  const address = item => JSON.stringify([item.user_name, item.guid.replace(/[{}]/g, '').toLowerCase()]);
  const removed = new Set(output.items.map(address));
  const remaining = before.map(address).filter(id => !removed.has(id)).sort();
  if (JSON.stringify((await read('inventory')).map(address).sort()) !== JSON.stringify(remaining))
    throw Error('The refreshed tree does not contain exactly the expected surviving definitions');
  return succeed({...refreshed, affected: output.items}, true);
}

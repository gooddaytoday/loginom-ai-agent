export async function runSchedulerSessions(page, task, runtime, poll, evaluate, surface, receipt, properties, edit, rowAction) {
  const {command, parameters} = task;
  const read = (stage, expected, params = parameters) => evaluate(page, task, runtime, surface,
    {...task, parameters: params, stage, expected});
  const waitUntil = (label, check) => poll(page, task.deadline, check, {label});
  const wait = (stage, label, params, expected) => waitUntil(label, () => read(stage, expected, params));
  let effectPossible = false;
  const effect = (value = true) => { effectPossible = value; };
  const result = options => receipt(task, {actionKey: task.key, ...options});
  const refuse = (code, message) => result({status: 'NOT_APPLIED', code, message});
  const succeed = async data => {
    const output = {...data, document_id: task.documentId, command};
    const verified = result({status: 'SUCCEEDED', output, effectPossible});
    if (command === 'run') delete verified.output.package_saved;
    await wait('remember', 'the scheduler receipt', parameters, verified);
    return verified;
  };
  const snapshot = (kind, rows, complete, meta = {}) => ({items: rows, total_observed: complete || rows.length ? rows.length : null,
    complete, truncated: !complete, source_panel: 'SchedulerForm;' + (kind === 'log' ? 'LogEntries' : 'ActiveSessions'), ...meta});
  const norm = guid => guid.replace(/[{}]/g, '').toLowerCase();
  const identity = item => JSON.stringify([item.user_name, norm(item.guid)]);
  const sort = command.startsWith('sort_');

  try {
    if (task.verifyOnly) return await wait('verify', 'the verified scheduler receipt');
    if (command === 'return') {
      const {point} = await wait('return', 'the prepared scenario tab');
      if (point) await page.mouse.click(point.x, point.y);
      await wait('returned', 'the original scenario');
      return await succeed({});
    }
    const {point} = await wait('entry', 'the scheduler entry');
    if (point) await page.mouse.click(point.x, point.y);
    await wait('opened', 'the scheduler workspace');

    if (command === 'panel_state') return await succeed(await wait('panel:state', 'the scheduler panel state'));
    if (['show_details', 'hide_details'].includes(command)) {
      const show = command === 'show_details';
      await wait(show ? 'panel:show' : 'panel:hide', 'the details control');
      return await succeed(await wait(show ? 'panel:shown' : 'panel:hidden', 'the expected panel visibility'));
    }
    if (['list_active', 'sort_active', 'list_log', 'sort_log'].includes(command)) {
      if (parameters.jobs && (await wait('targets', 'the exact filter')).missing)
        return refuse('SCHEDULER_ADDRESS_REFUSED', 'An addressed scheduler job is unavailable.');
      if (command.endsWith('_active')) return await succeed(await active(parameters));
      return await succeed(await log(parameters));
    }
    if (['inspect_error', 'go_to_job', 'stop_session'].includes(command))
      return await rowAction({task, page, wait, waitUntil, active, log, succeed, refuse, effect});
    if (command.endsWith('_execution')) {
      const target = await wait('targets', 'the exact job');
      if (target.missing || target.items[0].user_name !== task.account)
        return refuse('SCHEDULER_ADDRESS_REFUSED', 'The addressed scheduler job is unavailable to the signed-in owner.');
      return await edit({task, read, wait, properties, refuse, succeed, effect});
    }
    if (command === 'run') return await run();
    return await confirm();
  } catch (error) {
    return result({status: effectPossible || task.verifyOnly ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible: effectPossible || task.verifyOnly,
      cleanupComplete: false, code: 'SCHEDULER_SESSIONS_UNCONFIRMED', message: error.message});
  } finally {
    if (!task.verifyOnly) {
      try { await read('release'); } catch {}
    }
  }

  async function ready(kind, params) {
    await wait('panel:show', 'the details panel');
    await wait('panel:tab', kind + ' sessions tab', params, kind);
    await wait('store:watch', kind + ' store', params, {kind});
    await wait('select', 'fresh exact scheduler scope', params, {force: true});
  }
  async function tryRead(stage, params, request, timeout = 2500) {
    const label = 'fresh scheduler ' + stage;
    try {
      return await poll(page, Math.min(task.deadline, Date.now() + timeout), () => read(stage, request, params), {label});
    } catch (error) {
      if (error.message !== 'Timed out waiting for ' + label) throw error;
      return null;
    }
  }
  function collect(items, ids, sessions, rows) {
    for (const row of items) {
      if (!row) return false;
      const id = norm(row.Guid);
      const session = JSON.stringify([norm(row.JobGuid), row.SessionID]);
      if (ids.has(id) || row.SessionID !== -1 && sessions.has(session)) return false;
      ids.add(id);
      sessions.add(session);
      rows.push(row);
    }
    return true;
  }
  async function active(params, until = null) {
    if (until) return await waitUntil('confirmed disappearance of the addressed sessions', async () => {
      const current = await active(params);
      return current.complete && until(current.items) ? current : null;
    });
    await ready('active', params);
    let order;
    if (sort) {
      await wait('store:sort', 'sort active sessions', params);
      if (params.property === null) await ready('active', params);
      order = await wait('store:sorted', 'active sort state', params);
    }
    const pack = answer => {
      const items = [];
      const valid = collect(answer?.items ?? [], new Set(), new Set(), items);
      return snapshot('active', items, Boolean(answer?.complete && valid), order ?? {});
    };
    return pack(await tryRead('store:active', params, {kind: 'active'}));
  }
  async function log(params, {perJobPages = Infinity, find} = {}) {
    // The server exposes a single job scope per buffered history. Read each addressed job separately.
    const scopes = params.jobs?.map(job => ({...params, jobs: [job]})) ?? [params];
    const ids = new Set();
    const sessions = new Set();
    const rows = [];
    let complete = true;
    let total = 0;
    let knownTotal = true;
    let order;
    const listing = command === 'list_log' || command === 'sort_log';
    const defaultLimit = listing && params.max_pages === undefined ? 25 : 200;
    // Exact session confirmation searches beyond the listing limits within the same deadline.
    let pages = find ? Infinity : (params.max_pages ?? 8);
    const limit = find ? Infinity : (params.limit ?? defaultLimit);
    for (const scope of scopes) {
      if (pages <= 0 || rows.length >= limit) {
        complete = false;
        knownTotal = false;
        break;
      }
      await ready('log', scope);
      if (sort) {
        await wait('store:sort', 'server history sort', scope, {kind: 'log'});
        order = await tryRead('store:sorted', scope, {kind: 'log'});
        if (!order) throw Error('The server history sort could not be verified.');
      }
      let generation;
      let scopedTotal;
      let start = 0;
      let scopePages = 0;
      do {
        const length = Math.min(25, limit - rows.length);
        const window = await tryRead('store:window', scope, {kind: 'log', start, length});
        pages--;
        scopePages++;
        if (!window) break;
        if (generation !== undefined && (window.generation !== generation || scopedTotal !== window.total)) {
          scopedTotal = undefined;
          break;
        }
        generation = window.generation;
        scopedTotal = window.total;
        if (window.items.length !== Math.max(0, Math.min(length, scopedTotal - start)) ||
            !collect(window.items, ids, sessions, rows)) break;
        if (find) {
          const entry = window.items.find(find);
          if (entry) return entry;
        }
        start += window.items.length;
      } while (start < scopedTotal && pages > 0 && scopePages < perJobPages && rows.length < limit);
      knownTotal &&= scopedTotal !== undefined;
      total += scopedTotal ?? 0;
      complete &&= scopedTotal !== undefined && start === scopedTotal;
    }
    if (find) return null;
    return snapshot('log', rows, complete, {store_total: knownTotal ? total : null, selection_mode: 'SINGLE', ...order});
  }

  async function confirm() {
    const before = await wait('inventory', 'the complete scheduler tree');
    const targets = await wait('targets', 'exact owned scheduler definitions');
    if (targets.missing || targets.items.some(item => item.user_name !== task.account))
      return refuse('SCHEDULER_ADDRESS_REFUSED', 'The exact scheduler selection must belong to the signed-in user.');
    const jobs = targets.items;
    const deleting = command === 'delete_running';
    const cancel = command === 'cancel_stop_jobs' || parameters.mode === 'cancel';
    if (deleting) {
      const current = await active(parameters);
      if (!current.complete || !current.items.length)
        return refuse('SCHEDULER_DELETE_REFUSED', 'No active session was verified for the requested selection.');
    } else await wait('select', 'the exact stop selection');
    await wait('confirm:open', 'scheduler confirmation button');
    if (!cancel) effect();
    await wait('box:confirm', 'the exact scheduler confirmation');
    await wait('box:closed', 'closed scheduler confirmation');
    if (!cancel) await wait('refresh', 'scheduler refresh button');
    const after = await wait(cancel ? 'inventory' : 'refreshed', 'the scheduler tree after the decision');
    const affected = new Set(jobs.map(identity));
    const remaining = before.filter(row => cancel || !deleting || !affected.has(identity(row))).map(identity).sort();
    if (JSON.stringify(remaining) !== JSON.stringify(after.map(identity).sort()))
      throw Error('The scheduler tree does not match the confirmed decision.');
    const removed = deleting && !cancel;
    const guids = new Set(jobs.map(row => norm(row.guid)));
    const targeted = row => guids.has(norm(row.JobGuid));
    const stopping = command === 'stop_jobs' || removed && parameters.mode === 'delete_and_stop';
    const sessions = await active(removed ? {...parameters, jobs: undefined} : parameters,
      stopping ? items => !items.some(targeted) : null);
    const active_sessions = removed ? snapshot('active', sessions.items.filter(targeted), sessions.complete) : sessions;
    return succeed({jobs, active_sessions, cancelled: cancel, ...(deleting ? {mode: parameters.mode} : {})});
  }
  async function run() {
    const targets = await wait('targets', 'the exact launch targets');
    if (targets.missing || targets.items.some(item => item.user_name !== task.account || item.enabled !== true))
      return refuse('SCHEDULER_RUN_REFUSED', 'Every requested job must exist, be enabled, and belong to the signed-in user.');
    const initialActive = await active(parameters);
    const initialLog = await log(parameters, {perJobPages: 1});
    for (const job of parameters.jobs) {
      const execution = await edit({task: {...task, parameters: {...parameters, jobs: [job]}}, read, wait, properties, forRun: true});
      if (execution.chkSavePackage !== false && parameters.allow_save_package !== true)
        return refuse('SCHEDULER_SAVE_PACKAGE_REFUSED', 'A requested job can save its package. Explicit allow_save_package=true is required.');
    }
    await wait('select', 'the final launch selection');
    const launched = await waitUntil('the launch control', async () => {
      effect();
      const attempt = await read('run');
      if (!attempt || attempt.refused) effect(false);
      return attempt;
    });
    if (launched.refused) return refuse('SCHEDULER_RUN_REFUSED', 'The launch control or verified targets changed.');
    await wait('refresh', 'the scheduler refresh after launch');
    const refreshed = await wait('refreshed', 'the refreshed scheduler definitions');
    const jobs = launched.before.map(row => {
      const after = refreshed.find(item => identity(item) === identity(row));
      if (!after) throw Error('A launched definition is absent from the refreshed tree.');
      return {user_name: row.user_name, guid: row.guid, before_last_start: row.last_start_time, after_last_start: after.last_start_time};
    });
    const observeUntil = Math.min(task.deadline - 5500, Date.now() + (parameters.wait_for_session_ms ?? 0));
    const previous = new Set([...initialActive.items, ...initialLog.items].map(row => norm(row.Guid)));
    const sameSession = row => initialActive.items.some(prior =>
      prior.SessionID === row.SessionID && norm(prior.JobGuid) === norm(row.JobGuid));
    const fresh = (row, priorComplete) => !previous.has(norm(row.Guid)) && !sameSession(row) &&
      (priorComplete || Date.parse(row.StartTime ?? row.FinishTime) >= Math.floor(launched.started / 1000) * 1000);
    let activeSessions;
    let logEntries;
    do {
      activeSessions = await active(parameters);
      logEntries = await log(parameters);
      if (!observeUntil || Date.now() >= observeUntil ||
          jobs.every(job => logEntries.items.some(row => norm(row.JobGuid) === norm(job.guid) && fresh(row, initialLog.complete)))) break;
      await page.waitForTimeout(100);
    } while (Date.now() < observeUntil);
    return succeed({
      jobs, active_sessions: snapshot('active', activeSessions.items.filter(row => fresh(row, initialActive.complete)), activeSessions.complete && initialActive.complete),
      log_entries: snapshot('log', logEntries.items.filter(row => fresh(row, initialLog.complete)), logEntries.complete && initialLog.complete,
        {store_total: logEntries.store_total, selection_mode: logEntries.selection_mode}),
      execution_proven_by_outputs: false,
    });
  }
}

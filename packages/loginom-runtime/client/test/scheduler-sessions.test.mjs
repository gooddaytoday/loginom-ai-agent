import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('registers sessions and manual launch without marking a clean package dirty', () => {
  assert.equal(findStudioOp('dock_scheduler_sessions')?.mutates_package, false);
  assert.equal(findStudioOp('dock_scheduler_run')?.mutates_package, false);
});

test('both tool descriptions direct callers to open the scheduler before listing exact job addresses', () => {
  for (const name of ['dock_scheduler_sessions', 'dock_scheduler_run']) {
    assert.match(findStudioOp(name).tool.description,
      /\{user_name, guid\}.*dock_scheduler_jobs.*command="open".*then.*command="list"/);
    assert.match(findStudioOp(name).tool.description, /omit entry_source on open\/list/i);
  }
});

test('session input schema explains execution enum values and command-specific addressing', () => {
  const {properties} = findStudioOp('dock_scheduler_sessions').tool.inputSchema;
  assert.equal(properties.deactivate_upstream_on_completion.description,
    '0=package default, 1=enabled (force deactivate), 2=disabled.');
  assert.equal(properties.stop_timeout_unit.description, '2=seconds, 3=minutes, 4=hours, 5=days.');
  assert.equal(properties.root.description,
    'Only for list_active, sort_active, list_log, or sort_log; cannot be combined with jobs; omit on return, panel_state, show_details, hide_details, and all other commands.');
  assert.equal(properties.jobs.description,
    'Provide exactly 1 address for inspect_execution, edit_execution, cancel_edit_execution, stop_session (matching job_guid if supplied), or sort_log — call separately per job; 1–8 for list_active, list_log, sort_active, stop_jobs, cancel_stop_jobs, delete_running.');
});

const prefix = 'MF;TF-2;SchedulerForm';
const windowTid = 'MF;ModalWindow_JobEditor';
const editorTid = windowTid + ';JobEditor';
const guid = n => '11111111-2222-4333-8444-' + String(n).padStart(12, '0');
const addr = (n, user_name = 'analyst') => ({guid: guid(n), user_name});
const session = (n, job = 1, data = {}) => ({data: {
  Guid: guid(n + 100), JobGuid: guid(job), SessionID: n, JobCaption: 'Job ' + job, ItemIndex: n,
  StartTime: new Date(), ProcessTime: 500, PercentCompleted: 50, PercentCompletedFloat: 50,
  ...data,
}});
const entry = (n, job, data = {}) => session(n, job, {
  UserName: 'analyst', Status: 3, FinishTime: new Date(), ErrorMessage: '', ...data,
});
const columns = {
  active: {colActiveJobCaption: 'JobCaption', colActiveSessionID: 'SessionID', colPercentCompleted: 'PercentCompleted',
    colActiveStartTime: 'StartTime', colActiveProcessTime: 'ProcessTime'},
  log: {colLogJobCaption: 'JobCaption', colLogSessionID: 'SessionID', colStatus: 'Status', colErrorMessage: 'ErrorMessage',
    colLogStartTime: 'StartTime', colLogFinishTime: 'FinishTime', colLogProcessTime: 'ProcessTime'},
};

function observable() {
  const events = new Map();
  return {
    on(event, fn) {
      if (!events.has(event)) events.set(event, new Set());
      events.get(event).add(fn);
    },
    un: (event, fn) => events.get(event).delete(fn),
    emit(event, ...args) {
      for (const fn of events.get(event) ?? []) fn(this, ...args);
    },
    listenerCount: () => [...events.values()].reduce((count, fns) => count + fns.size, 0),
  };
}

function fixture({active = [], history = [], incomplete = false, foreignLoad = false, disabled = false,
  save = false, blankTimeout = false, foreignOwner = false, groupClear = false, grouped = {}, bufferedRow, jobIds = [1, 2],
  editorMasks = [], stopDelay = 0, finalStatus = 4, logDelay = 0, beforePairedRun, asyncHistory = false} = {}) {
  const fx = createStudioFixture({packagePath: '/analyst/example.lgp'});
  const {document, main, tab, card, addElement, makeStore, page} = fx;
  const panel = addElement(document.body, 'div', {tid: prefix, ext: {$className: 'bg.app.scheduler.view.SchedulerForm'}});
  const shelf = addElement(document.body, 'button', {className: 'x-tab-active', tid: 'MF;Workspace;t.br;tb-2'});
  shelf.rect.x = 1100;
  tab.rect.y = 700;
  const scheduler = {el: {dom: panel}, tab: {el: {dom: shelf}}};
  function activateScheduler() {
    tab.classList.remove('x-tab-active');
    shelf.classList.add('x-tab-active');
    main.Items.Workspace.getActiveTab = () => scheduler;
  }
  tab.click = () => {
    shelf.classList.remove('x-tab-active');
    tab.classList.add('x-tab-active');
    main.Items.Workspace.getActiveTab = () => card;
  };
  activateScheduler();
  const stats = {run: 0, apply: 0, cancel: 0, singleLoads: 0, groupLoads: 0, fetched: [], stopped: [], decisions: [],
    logSorts: 0, logPrefetches: 0, revealed: [], mouseClicks: 0, browserCalls: 0};
  let x = 150;
  let y = 60;
  const place = el => {
    el.rect = {x, y, width: 110, height: 24};
    y += 30;
    if (y > 615) {
      y = 60;
      x += 125;
    }
    return el;
  };
  const button = (parent, tid, action, text) => {
    const el = place(addElement(parent, 'button', {tid, text, ext: {}}));
    el.click = action;
    return el;
  };
  const jobs = jobIds.map(n => ({data: {Guid: guid(n), UserName: n === 2 && foreignOwner ? 'other' : 'analyst',
    Caption: 'Job ' + n, PackageFileName: '/analyst/example.lgp', NodeKey: '',
    Enabled: n === 2 ? !disabled : true, LastStartTime: new Date(0), leaf: true}}));
  const root = {isRoot: () => true, childNodes: jobs.slice(), data: {loaded: true}};
  const tree = {...makeStore([]), ...observable(), getRoot: () => root};
  let selection = [];
  let activeKind = 'active';
  let logPrefetchPending = false;
  const select = next => {
    if (logPrefetchPending) throw Error("Cannot read properties of null (reading 'GetRange')");
    selection = [...next];
    refreshStores();
    if (selection.length === 2 && stats.cancel === 2 && stats.run === 0)
      beforePairedRun?.({jobs, root, panel, execute, document, afterPolls});
  };
  addElement(panel, 'div', {tid: prefix + ';trpJobs', ext: {
    getStore: () => tree, getSelectionModel: () => ({select, getSelection: () => selection, deselectAll: () => select([])}),
  }});
  let holding = [...active];
  let finished = [...history];
  let elapsed = 0;
  let polls = 0;
  const delayed = new Map();
  fx.globals.Date = class extends Date {
    static now() { return Date.now() + elapsed; }
  };
  page.waitForTimeout = async ms => {
    elapsed += ms;
    polls++;
    for (const action of delayed.get(polls) ?? []) action();
    delayed.delete(polls);
  };
  function afterPolls(count, action) {
    if (count === 0) return action();
    if (count === Infinity) return;
    const at = polls + count;
    delayed.set(at, [...(delayed.get(at) ?? []), action]);
  }
  function stop(records) {
    afterPolls(stopDelay, () => {
      holding = holding.filter(record => !records.includes(record));
      afterPolls(logDelay, () => {
        if (finalStatus === null) return;
        for (const {data: {SessionID, JobGuid}} of records)
          finished.push(entry(SessionID, 1, {JobGuid, Status: finalStatus}));
      });
    });
  }
  const detailsTid = prefix + ';pnlDetails';
  const details = addElement(panel, 'div', {tid: detailsTid, ext: {getHeight: () => 180, getMinHeight: () => 80}});
  const tabs = {};
  for (const kind of ['active', 'log']) {
    tabs[kind] = button(details, detailsTid + ';p.h;t.br;tb' + (kind === 'log' ? '-1' : ''), () => {
      tabs[activeKind].classList.remove('x-tab-active');
      activeKind = kind;
      tabs[kind].classList.add('x-tab-active');
    });
  }
  tabs.active.classList.add('x-tab-active');
  button(panel, prefix + ';btnDetails', () => { details.style.display = ''; });
  button(details, detailsTid + ';p.h;btnCloseDetails', () => { details.style.display = 'none'; });
  const activeStore = {...makeStore([]), ...observable()};
  const logStore = {...observable(), isBufferedStore: true, remoteSort: true, pageSize: 25};
  const sourceRows = {active: [], log: []};
  const cachedPages = new Set([0]);
  const rows = new Map();
  const errorLinks = new Map();
  for (const [kind, store] of [['active', activeStore], ['log', logStore]]) {
    let sorter;
    const columnList = Object.entries(columns[kind]).map(([itemId, dataIndex]) => ({itemId, dataIndex, sortable: true}));
    Object.assign(store, {
      sort(property, direction) {
        if (kind === 'log') {
          if (logPrefetchPending) throw Error("Cannot read properties of null (reading 'GetRange')");
          stats.logSorts++;
        }
        sorter = {getProperty: () => property, getDirection: () => direction};
        refreshStores();
      },
      getSorters: () => ({first: () => sorter, getCount: () => sorter ? 1 : 0,
        removeAll: () => { sorter = undefined; refreshStores(); }}),
    });
    const grid = addElement(details, 'div', {tid: prefix + ';' + (kind === 'active' ? 'ActiveSessions' : 'LogEntries'), ext: {
      getStore: () => store, getColumnManager: () => ({getColumns: () => columnList}),
      getSelectionModel: () => ({getSelectionMode: () => 'SINGLE'}),
      getView: () => ({
        getNode: record => rows.get(record),
        getRecord: row => [...rows].find(([, candidate]) => candidate === row)?.[0],
      }),
      ensureVisible(destination) {
        stats.revealed.push(destination);
        render(typeof destination === 'number' ? sourceRows[kind][destination] : destination, grid, kind);
      },
    }});
    for (const record of kind === 'active' ? active : history.slice(0, 3)) render(record, grid, kind);
    if (kind === 'log' && bufferedRow) {
      render(history[33], grid, kind);
      const row = rows.get(history[33]);
      if (bufferedRow === 'wide') {
        const cell = addElement(row, 'td', {className: 'x-grid-cell'});
        cell.rect = {...row.rect};
        row.rect.width = 2000;
      }
      const hitTest = document.elementFromPoint.bind(document);
      document.elementFromPoint = (x, y) => {
        const hit = hitTest(x, y);
        const clipped = !stats.revealed.includes(33) || bufferedRow === 'covered' ||
          bufferedRow === 'wide' && hit === row;
        return clipped && row.contains(hit) ? document.body : hit;
      };
    }
  }
  logStore.getTotalCount = () => sourceRows.log.length;
  logStore.getAt = index => cachedPages.has(Math.floor(index / 25)) ? sourceRows.log[index] : undefined;
  logStore.prefetchPage = (page, options) => {
    assert.equal(options?.params?.job, selection[0] === root ? 'all' : selection[0]?.data.Guid);
    stats.fetched.push((page - 1) * 25);
    if (!incomplete) cachedPages.add(page - 1);
  };
  activeStore.loadData = records => {
    const snapshot = makeStore(grouped.discard ? [] : records, grouped.options);
    if (grouped.noSource) {
      const {items} = snapshot.getData();
      snapshot.getData = () => ({items});
    }
    Object.assign(activeStore, snapshot);
  };
  function refreshStores() {
    const filter = source => source.filter(record => selection.includes(root) ||
      selection.some(job => job.data.Guid === record.data.JobGuid));
    for (const [kind, source, store] of [['active', holding, activeStore], ['log', finished, logStore]]) {
      const records = filter(source);
      const sorter = store.getSorters().first();
      if (sorter) {
        const key = record => {
          const value = record.data[sorter.getProperty()];
          return value instanceof Date ? value.toISOString() : String(value);
        };
        records.sort((a, b) => key(a).localeCompare(key(b), 'en', {numeric: true}) *
          (sorter.getDirection() === 'DESC' ? -1 : 1));
      }
      if (asyncHistory && kind === 'log' && selection.length) {
        const job = selection[0] === root ? 'all' : selection[0].data.Guid;
        const operation = {getStart: () => 0, getParams: () => ({job})};
        logPrefetchPending = true;
        store.emit('beforeprefetch', operation);
        afterPolls(2, () => {
          logPrefetchPending = false;
          sourceRows.log = records.map(record => ({data: {...record.data}}));
          cachedPages.clear();
          cachedPages.add(0);
          stats.logPrefetches++;
          store.emit('prefetch', records, true, operation);
        });
        continue;
      }
      sourceRows[kind] = records;
      if (kind === 'log') {
        cachedPages.clear();
        cachedPages.add(0);
      }
      if (kind === 'active' && selection.length > 1) {
        stats.groupLoads++;
        Object.assign(store, makeStore([]));
        store.emit('clear');
        if (!groupClear) store.loadData(grouped.payload ?? records, grouped.append);
      } else {
        const scope = selection[0] === root ? 'all' : selection[0]?.data.Guid;
        const operation = {getStart: () => 0, getParams: () => ({job: scope})};
        store.emit('beforeload', operation);
        if (kind === 'active') {
          stats.singleLoads++;
          Object.assign(store, makeStore(records));
        }
        store.emit('load', records, true, foreignLoad ? {} : operation);
      }
    }
  }
  function dialog(title, body, labels, choose, error = false) {
    const id = 'msgbox-2';
    const box = addElement(document.body, 'div', {className: 'x-window x-message-box', ext: {xtype: 'messagebox'}});
    addElement(box, 'div', {tid: id + ';p.h;p.t', text: title});
    addElement(box, 'div', {tid: id + (error ? ';cnt;cnt;MessagesView' : ';cnt;cnt;cmp'), text: body,
      className: error ? 'bg-error-messages' : ''});
    for (const [suffix, label] of Object.entries(labels)) {
      button(box, id + ';tlb;' + suffix, () => { choose(suffix); box.remove(); }, label);
    }
    return box;
  }
  let menu;
  page.mouse = {async click(x, y, {button: which} = {}) {
    stats.mouseClicks++;
    const row = document.elementFromPoint(x, y);
    if (which !== 'right') {
      const openError = errorLinks.get(row);
      return openError ? openError() : row?.click();
    }
    const [record] = [...rows].find(([, candidate]) => candidate.contains(row));
    const job = root.childNodes.find(job => job.data.Guid === record.data.JobGuid);
    menu = addElement(document.body, 'div', {className: 'x-menu'});
    const go = button(menu, 'mn;mn.i', () => { select([job]); menu.remove(); }, 'Перейти к задаче');
    if (!job) go.classList.add('x-menu-item-disabled');
  }};
  page.keyboard = {async press(key) { if (key === 'Escape') menu?.remove(); }};
  function render(record, grid, kind) {
    if (rows.has(record)) return;
    const row = place(addElement(grid, 'div', {className: root.childNodes.some(job => job.data.Guid === record.data.JobGuid)
      ? 'x-grid-row' : 'x-grid-row bg-log-no-job'}));
    rows.set(record, row);
    if (kind === 'active') {
      const cell = addElement(row, 'div', {className: 'x-grid-cell-colStopSession'});
      cell.rect = row.rect;
      const icon = addElement(cell, 'button', {className: 'x-action-col-icon bg-icon-stop'});
      icon.rect = row.rect;
      icon.click = () => {
        stats.stopped.push(record.data.SessionID);
        stop([record]);
      };
    } else if (record.data.ErrorMessage) {
      const link = addElement(row, 'td', {className: 'x-grid-cell-colErrorMessage bg-link'});
      link.rect = row.rect;
      link.click = () => {};
      errorLinks.set(link, () => {
        const box = dialog('Loginom 7.4.2', record.data.ErrorMessage, {ok: 'OK'}, () => {}, true);
        button(box, 'DetailPanel;btnDetais', () => {
          addElement(box, 'div', {tid: 'DetailPanel;cmpDetailText', className: 'bg-errdetail-text', text: 'Nested failure'});
        });
      });
    }
  }
  button(panel, prefix + ';btnRefresh', () => { tree.loadCount++; tree.emit('load', jobs, true); });
  button(panel, prefix + ';btnStop', () => dialog('Остановка сессий',
    selection.length === 1 ? 'Остановить активные сессии задачи?' : 'Остановить активные сессии выбранных задач?',
    {yes: 'Остановить', no: 'Нет'}, decision => {
      stats.decisions.push(decision);
      if (decision === 'yes') stop(holding.filter(record => selection.some(job => record.data.JobGuid === job.data.Guid)));
    }));
  button(panel, prefix + ';btnDelete', () => {
    const single = selection.length === 1;
    dialog(single ? 'Удаление задачи' : 'Удаление выбранных задач',
      single ? 'Удалить задачу и остановить активные сессии?' : 'Удалить выбранные задачи и остановить активные сессии?',
      {yes: 'Удалить и остановить', no: 'Только удалить', cancel: 'Отмена'}, decision => {
        stats.decisions.push(decision);
        if (decision === 'cancel') return;
        root.childNodes = root.childNodes.filter(record => !selection.includes(record));
        if (decision === 'yes') stop(holding.filter(record => selection.some(job => record.data.JobGuid === job.data.Guid)));
      });
  });
  const execute = button(panel, prefix + ';btnRun', () => {
    stats.run++;
    for (const job of selection) {
      const n = jobs.indexOf(job) + 1;
      job.data.LastStartTime = new Date();
      holding.push(session(n + 50, n));
      finished.push(entry(n + 70, n));
    }
  });
  const saved = new Map(jobs.map((job, i) => [job, {
    chkSkipOverlappedExecution: false, chkTeach: true, chkSavePackage: i === 0 && save,
    chkStopTimeout: true, edtStopTimeoutCount: blankTimeout ? null : 5, cbbStopTimeoutUnit: 3,
    edtHistoryCount: 30, cbxDeactivateUpstreamOnCompletion: 0,
  }]));
  button(panel, prefix + ';btnEdit', () => {
    const [job] = selection;
    const modal = addElement(document.body, 'div', {tid: windowTid, className: 'x-window',
      ext: {$className: 'bg.ext.view.ModalWindow'}});
    const editor = addElement(modal, 'div', {tid: editorTid, ext: {$className: 'bg.app.scheduler.view.JobEditor'}});
    for (const suffix of ['t.br;tb', 'tabTriggers', 'tabSchedule', 'pnlTriggers;t.br;tb',
      'tabStartOnServerStartup', 't.br;tb-1', 't.br;tb-2']) button(editor, editorTid + ';' + suffix, () => {});
    for (const {panel, disabled, className = 'x-mask x-border-box', text} of editorMasks) {
      const area = panel ? place(addElement(editor, 'div', {tid: editorTid + ';' + panel, ext: disabled})) : document.body;
      const mask = place(addElement(area, 'div', {className, text}));
      if (!panel) mask.rect = {x: 0, y: 0, width: 10, height: 10};
    }
    const execution = {...saved.get(job)};
    const values = {cbxPackageFileName: job.data.PackageFileName, edtNodeKey: job.data.NodeKey, edtCaption: job.data.Caption,
      edtDescription: 'Sample description', chkEnabled: job.data.Enabled, edtStartTime: null, edtEndTime: null,
      chkRepeat: true, chkStartIfMissedSchedule: false, edtPeriodCount: 1, cbbPeriodType: 5, chkStartOnServerStartup: false};
    for (const [name, value] of Object.entries(values))
      addElement(editor, 'input', {tid: editorTid + ';' + name, ext: {getValue: () => value}});
    for (const name of Object.keys(execution)) {
      const id = editorTid + ';' + name;
      const input = addElement(editor, 'input', {tid: id, ext: {
        getValue: () => execution[name], setValue: value => { execution[name] = value; }, isValid: () => true,
      }});
      const component = fx.components.get(input.id);
      if (['cbbStopTimeoutUnit', 'cbxDeactivateUpstreamOnCompletion'].includes(name)) {
        const labels = name === 'cbbStopTimeoutUnit' ? {2: 'секунд', 3: 'минут', 4: 'часов', 5: 'дней'} :
          {0: 'По пакету', 1: 'Да', 2: 'Нет'};
        const options = Object.entries(labels).map(([code, text]) => ({data: {Value: Number(code), text}}));
        let picker;
        const nodes = new Map();
        Object.assign(component, {displayField: 'text', getRawValue: () => labels[execution[name]],
          getPicker: () => ({getStore: () => ({getRange: () => options}), getNode: record => nodes.get(record),
            getRecord: node => [...nodes].find(([, el]) => el === node)?.[0]})});
        button(editor, id + ';trg_picker', () => {
          component.isExpanded = true;
          picker = addElement(document.body, 'div', {tid: id + ';boundlist'});
          for (const record of options) nodes.set(record, button(picker, undefined, () => {
            execution[name] = record.data.Value;
            component.isExpanded = false;
            picker.remove();
          }, record.data.text));
        });
      }
    }
    for (const suffix of ['grdStartAfterJobs', 'grdVariables'])
      addElement(editor, 'div', {tid: editorTid + ';' + suffix, ext: {getStore: () => makeStore([])}});
    button(modal, windowTid + ';btnCancel', () => {
      stats.cancel++;
      modal.remove();
    });
    const apply = button(modal, windowTid + ';btnApply', () => {
      stats.apply++;
      if (execution.chkStopTimeout && execution.edtStopTimeoutCount === null) {
        dialog('Loginom 7.4.2', 'Значение тайм-аута остановки должно быть положительным', {ok: 'OK'}, () => {});
        return;
      }
      if (!execution.chkStopTimeout) Object.assign(execution, {edtStopTimeoutCount: 1, cbbStopTimeoutUnit: 4});
      saved.set(job, execution);
      modal.remove();
    });
    Object.defineProperty(apply, 'disabled', {
      get: () => Object.keys(execution).every(field => execution[field] === saved.get(job)[field]),
    });
  });
  refreshStores();
  const runOperation = createActionRuntime({...fx.workspaceContext, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => {
      stats.browserCalls++;
      return runInNewContext(code, fx.globals)(fx.page);
    }});
  let requestNo = 0;
  async function run(command, params = {}, operationId = 'sessions-' + ++requestNo) {
    const op = findStudioOp(command === 'run' ? 'dock_scheduler_run' : 'dock_scheduler_sessions');
    try {
      return await runOperation.runStudioOp(op, {operation_id: operationId,
        document_id: 'doc-1', workflow_id: 'wf-1', ...(command === 'run' ? {} : {command}), ...params});
    } catch (error) {
      return runOperation.requestFailure(error);
    }
  }
  return {run, fx, stats, details, jobs, saved, root, activeStore, logStore, execute, tab, panel};
}

function ok(result) {
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  return result.output;
}

test('reads details geometry, hides and restores it, and returns to a nested prepared scenario', async () => {
  const f = fixture();
  const panel = ok(await f.run('panel_state'));
  assert.equal(panel.active_tab, 'active');
  assert.equal(panel.min_height, 80);
  assert.equal(ok(await f.run('hide_details')).height, 0);
  assert.equal(ok(await f.run('show_details')).height, 180);
  f.fx.controller.Node.data.node = {ParentNode: f.fx.workflow};
  assert.equal(ok(await f.run('return')).command, 'return');
  assert.equal(f.fx.main.Items.Workspace.getActiveTab(), f.fx.card);
});

test('return rejects root before browser execution and names the unexpected parameter', async () => {
  const f = fixture();
  for (const [parameters, unexpected] of [
    [{root: true}, 'root'],
    [{root: true, jobs: [addr(1)]}, 'root, jobs'],
  ]) {
    const result = await f.run('return', parameters);
    assert.equal(result.error?.code, 'REQUEST_REJECTED');
    assert.equal(result.error.message, `Unexpected parameter(s) for command "return": ${unexpected}.`);
  }
  assert.equal(f.stats.browserCalls, 0);
});

for (const command of ['inspect_execution', 'edit_execution']) {
  for (const [label, parameters] of [
    ['two job addresses', {jobs: [addr(1), addr(2)]}],
    ['no job address', {}],
  ]) {
    test(command + ' rejects ' + label + ' before browser execution and explains how to retry', async () => {
      const f = fixture();
      const result = await f.run(command, parameters);
      assert.equal(result.error?.code, 'REQUEST_REJECTED');
      assert.equal(result.error.message,
        'Execution settings commands accept exactly one job address in jobs; call separately for each job.');
      assert.equal(f.stats.browserCalls, 0);
    });
  }
}

test('active sessions load the exact single and grouped selection and release store observers', async () => {
  const f = fixture({active: [session(1), session(2, 2)]});
  const first = ok(await f.run('list_active', {jobs: [addr(1)]}));
  assert.deepEqual(first.items.map(row => row.SessionID), [1]);
  assert.equal(first.complete, true);
  assert.equal(first.source_panel, 'SchedulerForm;ActiveSessions');
  const pair = ok(await f.run('list_active', {jobs: [addr(1), addr(2)]}));
  assert.deepEqual(pair.items.map(row => row.SessionID), [1, 2]);
  assert.ok(f.stats.singleLoads > 0 && f.stats.groupLoads > 0);
  assert.equal(f.activeStore.listenerCount(), 0);
});

test('a load from another scope cannot become a zero count', async () => {
  const f = fixture({foreignLoad: true});
  const output = ok(await f.run('list_active', {jobs: [addr(1)]}));
  assert.equal(output.complete, false);
  assert.equal(output.total_observed, null);
  assert.equal(f.activeStore.listenerCount(), 0);
});

for (const kind of ['active', 'log']) {
  test('sorts all ' + kind + ' headers in both directions', async () => {
    const f = fixture({active: [session(1), session(2, 2)], history: [entry(1, 1), entry(2, 2)]});
    for (const property of Object.keys(columns[kind])) {
      for (const direction of ['ASC', 'DESC']) {
        const output = ok(await f.run('sort_' + kind, {property, direction}));
        assert.equal(output.property, property);
        assert.equal(output.direction, direction);
        if (property.endsWith('SessionID')) assert.deepEqual(output.items.map(row => row.SessionID),
          direction === 'ASC' ? [1, 2] : [2, 1]);
      }
    }
    if (kind === 'active') {
      assert.equal(ok(await f.run('sort_active', {property: null})).property, null);
      for (const property of ['colProgress', 'colStopSession'])
        assert.equal((await f.run('sort_active', {property, direction: 'ASC'})).error.code, 'REQUEST_REJECTED');
    }
  });
}

test('sort_active rejects non-string and invalid property values and output_schema validates property strictly', async () => {
  const f = fixture({active: [session(1)], history: []});
  for (const property of [123, ['colActiveSessionID'], 'null']) {
    const failed = await f.run('sort_active', {property, direction: 'ASC'});
    assert.equal(failed.error?.code, 'REQUEST_REJECTED', JSON.stringify({property, failed}));
    assert.equal(failed.effect_possible, false);
  }
  const propertyOutput = findStudioOp('dock_scheduler_sessions').action.output_schema.properties.property;
  assert.equal(validateActionParameters(propertyOutput, 'colActiveSessionID'), 'colActiveSessionID');
  assert.equal(validateActionParameters(propertyOutput, null), null);
  for (const invalid of ['bogus', 123]) {
    assert.throws(() => validateActionParameters(propertyOutput, invalid));
  }
});

test('sort_log waits for both scope and sort prefetch before reading the sorted history', async () => {
  const f = fixture({asyncHistory: true, history: [entry(1, 1), entry(2, 1), entry(3, 2)]});
  f.logStore.sort('StartTime', 'ASC', 'replace');
  const output = ok(await f.run('sort_log', {jobs: [addr(1)], property: 'colLogSessionID', direction: 'DESC'}));
  assert.equal(output.property, 'colLogSessionID');
  assert.equal(output.direction, 'DESC');
  assert.equal(output.complete, true);
  assert.deepEqual(output.items.map(row => row.SessionID), [2, 1]);
  assert.equal(f.stats.logSorts, 2);
  assert.equal(f.stats.logPrefetches, 2);
});

test('sort_log with an existing order refreshes the same scope without sorting again', async () => {
  const history = [entry(1, 1), entry(2, 1)];
  const f = fixture({asyncHistory: true, history});
  f.logStore.sort('SessionID', 'DESC', 'replace');
  const request = {jobs: [addr(1)], property: 'colLogSessionID', direction: 'DESC'};
  assert.deepEqual(ok(await f.run('list_log', {jobs: request.jobs})).items.map(row => row.SessionID), [2, 1]);
  history[1].data.Status = 5;
  const output = ok(await f.run('sort_log', request));
  assert.equal(output.property, request.property);
  assert.equal(output.direction, request.direction);
  assert.equal(output.complete, true);
  assert.deepEqual(output.items.map(row => row.SessionID), [2, 1]);
  assert.equal(output.items[0].Status, 5);
  assert.equal(f.stats.logSorts, 1);
  assert.equal(f.stats.logPrefetches, 2);
});

for (const [command, options, expectedIds] of [
  ['list_log', {}, [1, 25]],
  ['sort_log', {property: 'colLogSessionID', direction: 'DESC'}, [52, 28]],
]) {
  test(command + ' returns one history page by default', async () => {
    const history = Array.from({length: 52}, (_, i) => entry(i + 1, 1));
    const f = fixture({history});
    const output = ok(await f.run(command, {root: true, ...options}));
    assert.equal(output.items.length, 25);
    assert.equal(output.complete, false);
    assert.equal(output.truncated, true);
    assert.equal(output.store_total, 52);
    assert.deepEqual([output.items[0].SessionID, output.items.at(-1).SessionID], expectedIds);
  });
}

test('walks multiple history pages, correctly classifies rows, and bounds partial reads', async () => {
  const history = Array.from({length: 52}, (_, i) => entry(i + 1, i % 2 + 1));
  history[2] = entry(3, 1, {SessionID: -1, Status: 0});
  history[51] = entry(52, 3, {Status: 5, ErrorMessage: 'Missing job test'});
  const f = fixture({history});
  const listed = ok(await f.run('list_log', {root: true, limit: 200}));
  assert.equal(listed.complete, true);
  assert.equal(listed.truncated, false);
  assert.equal(listed.items.length, 52);
  assert.equal(listed.store_total, 52);
  assert.equal(listed.total_observed, 52);
  assert.equal(listed.selection_mode, 'SINGLE');
  assert.equal(listed.items[2].record_kind, 'skipped_overlap');
  assert.equal(listed.items[51].missing_job, true);
  assert.deepEqual(f.stats.fetched, [25, 50]);
  const limited = ok(await f.run('list_log', {max_pages: 1}));
  assert.equal(limited.truncated, true);
  assert.equal(limited.items.length, 25);
  assert.equal(limited.store_total, 52);
  const paged = ok(await f.run('list_log', {root: true, max_pages: 3}));
  assert.equal(paged.items.length, 52);
  assert.equal(paged.complete, true);
  const scopes = ok(await f.run('list_log', {jobs: [addr(1), addr(2)], limit: 200}));
  assert.equal(scopes.items.length, 51);
  assert.equal(scopes.complete, true);
  assert.equal(f.logStore.listenerCount(), 0);
});

test('reports incomplete windows and rejects duplicate history identities', async () => {
  const history = Array.from({length: 28}, (_, i) => entry(i + 1, 1));
  const f = fixture({history, incomplete: true});
  const partial = ok(await f.run('list_log', {max_pages: 2}));
  assert.equal(partial.items.length, 25);
  assert.equal(partial.complete, false);
  const duplicate = fixture({history: [history[0], history[0]]});
  assert.equal(ok(await duplicate.run('list_log')).complete, false);
});

for (const [description, job, address] of [
  ['live', 1, {job_guid: guid(1), session_id: 1}],
  ['deleted', 3, {entry_guid: guid(101)}],
]) {
  test('reads and closes full error details for a ' + description + ' job via mouse click', async () => {
    const f = fixture({history: [entry(1, job, {Status: 5, ErrorMessage: 'Scheduler failure'})]});
    const expanded = ok(await f.run('inspect_error', address));
    assert.equal(expanded.job_guid, guid(job));
    assert.equal(expanded.summary, 'Scheduler failure');
    assert.equal(expanded.details, 'Nested failure');
    assert.deepEqual(f.fx.document.querySelectorAll('.x-message-box'), []);
  });
}

test('refuses to open error details for an empty message', async () => {
  const f = fixture({history: [entry(3, 1)]});
  assert.equal((await f.run('inspect_error', {job_guid: guid(1), session_id: 3})).error.code, 'SCHEDULER_ERROR_DETAILS_UNAVAILABLE');
  assert.deepEqual(f.fx.document.querySelectorAll('.x-message-box'), []);
});

test('navigates to the exact live job and closes the disabled deleted-job menu', async () => {
  const f = fixture({history: [entry(1, 2), entry(2, 3)]});
  assert.equal(ok(await f.run('go_to_job', {job_guid: guid(2), session_id: 1})).job.guid, guid(2));
  assert.equal((await f.run('go_to_job', {job_guid: guid(3), session_id: 2})).error.code, 'SCHEDULER_JOB_DELETED');
  assert.deepEqual(f.fx.document.querySelectorAll('.x-menu'), []);
});

for (const [command, job, params, bufferedRow] of [
  ['inspect_error', 1, {job_guid: guid(1), session_id: 136}, 'clipped'],
  ['inspect_error', 3, {entry_guid: guid(236)}, 'clipped'],
  ['go_to_job', 1, {job_guid: guid(1), session_id: 136}, 'clipped'],
  ['go_to_job', 1, {job_guid: guid(1), session_id: 136}, 'wide'],
]) {
  test(command + ' reveals a mounted ' + bufferedRow + ' history row for job ' + job, async () => {
    const history = Array.from({length: 33}, (_, i) => entry(i + 1, 2));
    history.push(entry(136, job, command === 'inspect_error' ? {Status: 5, ErrorMessage: 'Scheduler failure'} : {}));
    const f = fixture({history, bufferedRow});
    const output = ok(await f.run(command, params));
    if (command === 'inspect_error') {
      assert.equal(output.entry_guid, guid(236));
      assert.equal(output.details, 'Nested failure');
    } else assert.equal(output.job.guid, guid(job));
    assert.deepEqual(f.stats.revealed, [33]);
    assert.equal(f.stats.mouseClicks, 1);
  });
}

test('inspect_error reveals a covered history row once and refuses to click it', async () => {
  const history = Array.from({length: 33}, (_, i) => entry(i + 1, 2));
  history.push(entry(136, 1, {Status: 5, ErrorMessage: 'Scheduler failure'}));
  const f = fixture({history, bufferedRow: 'covered'});
  const result = await f.run('inspect_error', {job_guid: guid(1), session_id: 136});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SCHEDULER_SESSIONS_UNCONFIRMED');
  assert.match(result.error.message, /Timed out waiting for the addressed error link/);
  assert.deepEqual(f.stats.revealed, [33]);
  assert.equal(f.stats.mouseClicks, 0);
});

test('stops only the exact active session without prompting and rejects a foreign owner', async () => {
  const f = fixture({active: [session(1), session(2), session(3, 2)], foreignOwner: true});
  assert.equal((await f.run('stop_session', {job_guid: guid(2), session_id: 3})).error.code, 'SCHEDULER_ADDRESS_REFUSED');
  assert.equal(ok(await f.run('stop_session', {job_guid: guid(1), session_id: 1})).stopped, true);
  assert.deepEqual(f.stats.stopped, [1]);
  assert.deepEqual(f.stats.decisions, []);
  assert.deepEqual(ok(await f.run('list_active')).items.map(row => row.SessionID), [2, 3]);
});

for (const [finalStatus, canceled] of [[4, true], [3, false], [5, false]]) {
  test('stop_session reports the exact terminal log status ' + finalStatus, async () => {
    const f = fixture({active: [session(1)], history: [entry(1, 2, {Status: 4})],
      stopDelay: 2, finalStatus, logDelay: 2});
    const result = ok(await f.run('stop_session', {job_guid: guid(1), session_id: 1}));
    assert.equal(result.canceled, canceled);
    assert.equal(result.final_status, finalStatus);
    assert.equal(result.stopped, canceled ? true : undefined);
    assert.deepEqual(f.stats.stopped, [1]);
  });
}

for (const property of ['colLogSessionID', 'colLogStartTime']) {
  test('stop_session finds session 201 beyond the list limit with ' + property + ' ASC', async () => {
    const history = Array.from({length: 200}, (_, i) => entry(i + 1, 1, {StartTime: new Date(i * 1000)}));
    const f = fixture({active: [session(201)], history});
    ok(await f.run('sort_log', {jobs: [addr(1)], property, direction: 'ASC'}));
    const stopped = ok(await f.run('stop_session', {job_guid: guid(1), session_id: 201}));
    assert.equal(stopped.session_id, 201);
    assert.equal(stopped.canceled, true);
    assert.equal(stopped.final_status, 4);
    assert.deepEqual(f.stats.stopped, [201]);
    const listed = ok(await f.run('list_log', {jobs: [addr(1)], limit: 200}));
    assert.equal(listed.store_total, 201);
    assert.equal(listed.items.length, 200);
    assert.equal(listed.items.at(-1).SessionID, 200);
    assert.equal(listed.complete, false);
    assert.equal(listed.truncated, true);
  });
}

function unconfirmed(result) {
  assert.equal(result.status, 'AMBIGUOUS', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_SESSIONS_UNCONFIRMED');
}

for (const [description, options] of [
  ['the session remains active', {stopDelay: Infinity}],
  ['the terminal log entry is missing', {finalStatus: null}],
]) {
  test('stop_session is ambiguous if ' + description, async () => {
    const f = fixture({active: [session(1)], ...options});
    unconfirmed(await f.run('stop_session', {job_guid: guid(1), session_id: 1}));
    assert.deepEqual(f.stats.stopped, [1]);
  });
}

test('stop_session accepts an exact owned job address without job_guid', async () => {
  const f = fixture({active: [session(1)]});
  const result = ok(await f.run('stop_session', {jobs: [addr(1)], session_id: 1}));
  assert.equal(result.job_guid, guid(1));
  assert.equal(result.canceled, true);
});

test('stop_session compares both GUID spellings and refuses a conflicting or foreign address', async () => {
  const f = fixture({active: [session(1), session(2, 2)], foreignOwner: true});
  assert.equal((await f.run('stop_session', {jobs: [addr(1)], job_guid: guid(2), session_id: 1}))
    .error.code, 'REQUEST_REJECTED');
  assert.equal((await f.run('stop_session', {jobs: [addr(2, 'other')], session_id: 2}))
    .error.code, 'SCHEDULER_ADDRESS_REFUSED');
  assert.equal((await f.run('stop_session', {jobs: [addr(1), addr(2)], session_id: 1}))
    .error.code, 'REQUEST_REJECTED');
  assert.deepEqual(f.stats.stopped, []);
  assert.equal(ok(await f.run('stop_session', {jobs: [addr(1)], job_guid: '{' + guid(1) + '}', session_id: 1})).canceled, true);
});

for (const command of ['stop_jobs', 'delete_running']) {
  const parameters = {jobs: [addr(1)], ...(command === 'delete_running' ? {mode: 'delete_and_stop'} : {})};

  test(command + ' waits until all target sessions disappear from a fresh active snapshot', async () => {
    const f = fixture({active: [session(1), session(2), session(3, 2)], stopDelay: 2});
    const output = ok(await f.run(command, parameters));
    assert.equal(output.active_sessions.complete, true);
    assert.deepEqual(output.active_sessions.items, []);
    assert.deepEqual(ok(await f.run('list_active')).items.map(row => row.SessionID), [3]);
    assert.deepEqual(f.stats.decisions, ['yes']);
  });

  test(command + ' is ambiguous while target sessions stay active', async () => {
    const f = fixture({active: [session(1), session(2, 2)], stopDelay: Infinity});
    unconfirmed(await f.run(command, parameters));
    assert.deepEqual(f.stats.decisions, ['yes']);
  });
}

test('confirms and cancels stop for the exact selection', async () => {
  const f = fixture({active: [session(1), session(2, 2)]});
  const cancel = ok(await f.run('cancel_stop_jobs', {jobs: [addr(1), addr(2)]}));
  assert.equal(cancel.active_sessions.items.length, 2);
  const stop = ok(await f.run('stop_jobs', {jobs: [addr(1)]}));
  assert.equal(stop.active_sessions.complete, true);
  assert.deepEqual(ok(await f.run('list_active')).items.map(row => row.SessionID), [2]);
  assert.deepEqual(f.stats.decisions, ['no', 'yes']);
});

test('grouped stop_jobs confirms an empty replacement with stale proxy metadata', async () => {
  const f = fixture({jobIds: [1, 2, 3], active: [session(1), session(2, 2), session(3, 3)],
    grouped: {options: {totalCount: 2, loaded: false}}});
  const stopped = ok(await f.run('stop_jobs', {jobs: [addr(1), addr(2)]}));
  assert.equal(stopped.active_sessions.complete, true);
  assert.deepEqual(stopped.active_sessions.items, []);
  assert.deepEqual(ok(await f.run('list_active')).items.map(row => row.SessionID), [3]);
  assert.deepEqual(f.stats.decisions, ['yes']);
});

for (const [reason, grouped] of [
  ['filtered without a source collection', {noSource: true, options: {filtered: true}}],
  ['filtered against a longer source collection', {payload: [session(1)], options: {visibleRows: []}}],
  ['appended', {append: true}],
  ['shorter than its loadData payload', {payload: [session(1)], discard: true}],
  ['over the limit', {payload: Array.from({length: 1001}, (_, i) => session(i + 1))}],
  ['paged', {options: {enablePaging: true}}],
]) {
  test('grouped stop_jobs stays unconfirmed if the replacement is ' + reason, async () => {
    const f = fixture({active: [session(1), session(2, 2)], grouped});
    const params = {jobs: [addr(1), addr(2)]};
    const snapshot = ok(await f.run('list_active', params));
    unconfirmed(await f.run('stop_jobs', params));
    assert.deepEqual(f.stats.decisions, ['yes']);
    assert.equal(snapshot.complete, false);
    assert.deepEqual(snapshot.items, []);
  });
}

for (const [mode, button, remaining, sessions] of [
  ['delete_and_stop', 'yes', 1, 0], ['delete_only', 'no', 1, 1], ['cancel', 'cancel', 2, 1],
]) {
  test('running deletion honors ' + mode, async () => {
    const f = fixture({active: [session(1), session(2, 2)]});
    const output = ok(await f.run('delete_running', {jobs: [addr(1)], mode}));
    assert.equal(f.root.childNodes.length, remaining);
    assert.deepEqual(f.stats.decisions, [button]);
    assert.equal(output.active_sessions.items.length, sessions);
    assert.equal(output.cancelled, mode === 'cancel');
  });
}

for (const [command, options] of [
  ['inspect_execution', {}],
  ['edit_execution', {history_count: 21}],
  ['cancel_edit_execution', {history_count: 21}],
  ['run', {}],
]) {
  test(command + ' ignores permanent masks on disabled JobEditor panels', async () => {
    const f = fixture({editorMasks: [
      {panel: 'pnlScheduleFilters', disabled: {isDisabled: () => false}},
      {panel: 'pnlStopTimeout', disabled: {isDisabled: () => true}},
    ]});
    ok(await f.run(command, {jobs: [addr(1)], ...options}));
    assert.equal(f.stats.apply, command === 'edit_execution' ? 1 : 0);
    assert.equal(f.stats.run, command === 'run' ? 1 : 0);
  });
}

for (const [description, mask] of [
  ['a loading message', {panel: 'pnlScheduleFilters', className: 'x-mask-msg'}],
  ['a mask with text', {panel: 'pnlScheduleFilters', text: 'Загрузка'}],
  ['an empty mask on an enabled panel', {panel: 'pnlStopTimeout', disabled: {disabled: false}}],
  ['a mask outside the editor', {}],
]) {
  test('JobEditor remains blocked by ' + description, async () => {
    const f = fixture({editorMasks: [mask]});
    const result = await f.run('inspect_execution', {jobs: [addr(1)]});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'SCHEDULER_SESSIONS_UNCONFIRMED');
    assert.match(result.error.message, /Timed out waiting for job editor readiness/);
  });
}

test('edits and restores all execution settings, validates picker codes and preserves save independently', async () => {
  const f = fixture();
  const jobs = [addr(1)];
  assert.equal(ok(await f.run('inspect_execution', {jobs})).execution.teach, true);
  assert.equal((await f.run('edit_execution', {jobs, save_package: true})).error.code, 'REQUEST_REJECTED');
  const edited = ok(await f.run('edit_execution', {jobs, allow_save_package: true, stop_timeout_enabled: true,
    skip_overlapped_execution: true, teach: false, save_package: true, stop_timeout_count: 21, stop_timeout_unit: 2,
    history_count: 0, deactivate_upstream_on_completion: 1}));
  assert.equal(edited.changed, true);
  assert.deepEqual(edited.execution, {skip_overlapped_execution: true, teach: false, save_package: true,
    stop_timeout_enabled: true, stop_timeout_count: 21, stop_timeout_unit: 2, history_count: 0,
    deactivate_upstream_on_completion: 1});
  for (const [stop_timeout_unit, deactivate_upstream_on_completion] of [[3, 2], [4, 0], [5, 1]]) {
    const updated = ok(await f.run('edit_execution', {jobs, stop_timeout_unit, deactivate_upstream_on_completion}));
    assert.equal(updated.execution.stop_timeout_unit, stop_timeout_unit);
    assert.equal(updated.execution.deactivate_upstream_on_completion, deactivate_upstream_on_completion);
    assert.equal(updated.execution.save_package, true);
  }
  const canceled = ok(await f.run('cancel_edit_execution', {jobs, stop_timeout_enabled: false}));
  assert.equal(canceled.draft.stop_timeout_enabled, false);
  assert.equal(canceled.execution.stop_timeout_enabled, true);
  assert.equal(canceled.execution.stop_timeout_unit, 5);
  const disabled = ok(await f.run('edit_execution', {jobs, stop_timeout_enabled: false}));
  assert.equal(disabled.execution.stop_timeout_count, 1);
  assert.equal(disabled.execution.stop_timeout_unit, 4);
  assert.equal(f.stats.apply, 5);
});

test('edit_execution cancels an unchanged draft without applying', async () => {
  const f = fixture();
  const jobs = [addr(1)];
  f.saved.get(f.jobs[0]).chkTeach = false;
  const outcome = await f.run('edit_execution', {jobs, teach: false});
  const output = ok(outcome);
  assert.equal(output.changed, false);
  assert.equal(output.execution.teach, false);
  assert.equal(outcome.effect_possible, false);
  assert.equal(f.stats.apply, 0);
  assert.ok(f.stats.cancel > 0);
  assert.deepEqual(f.fx.document.querySelectorAll('.x-window'), []);
});

test('acknowledges blank-timeout validation once and cancels the draft without persisting', async () => {
  const f = fixture({blankTimeout: true});
  const refusal = await f.run('edit_execution', {jobs: [addr(1)], history_count: 99});
  assert.equal(refusal.status, 'NOT_APPLIED', refusal.error?.message);
  assert.equal(refusal.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.equal(f.stats.apply, 1);
  assert.equal(ok(await f.run('inspect_execution', {jobs: [addr(1)]})).execution.history_count, 30);
});

test('records fresh sessions and last starts for single and paired launch without claiming outputs', async () => {
  for (const jobs of [[addr(1)], [addr(1), addr(2)]]) {
    const f = fixture({active: [session(1)], history: [entry(2, 1)]});
    const outcome = await f.run('run', {jobs});
    const output = ok(outcome);
    assert.equal(outcome.effect_possible, true);
    assert.equal(f.stats.run, 1);
    assert.equal(output.execution_proven_by_outputs, false);
    assert.equal(output.jobs.length, jobs.length);
    assert.ok(output.jobs.every(row => row.before_last_start === null && row.after_last_start));
    assert.deepEqual(output.active_sessions.items.map(row => row.SessionID), jobs.map((_, i) => i + 51));
    assert.deepEqual(output.log_entries.items.map(row => row.SessionID), jobs.map((_, i) => i + 71));
  }
});

test('launches both jobs once the transient SchedulerForm mask clears', async () => {
  const f = fixture({beforePairedRun({panel, execute, document, afterPolls}) {
    panel.classList.add('bg-mask-message');
    const hit = document.elementFromPoint;
    document.elementFromPoint = (x, y) => {
      const target = hit.call(document, x, y);
      return target === execute ? panel : target;
    };
    afterPolls(1, () => {
      document.elementFromPoint = hit;
      panel.classList.remove('bg-mask-message');
    });
  }});
  const output = ok(await f.run('run', {jobs: [addr(1), addr(2)]}));
  assert.deepEqual(output.active_sessions.items.map(row => row.SessionID), [51, 52]);
  assert.equal(f.stats.run, 1);
});

test('refuses launch if a verified target changed before the final selection', async () => {
  for (const beforePairedRun of [
    ({jobs}) => { jobs[1].data.Caption = 'Changed job'; },
    ({root}) => { root.childNodes[1] = {data: {...root.childNodes[1].data}}; },
  ]) {
    const f = fixture({beforePairedRun});
    const outcome = await f.run('run', {jobs: [addr(1), addr(2)]});
    assert.equal(outcome.status, 'NOT_APPLIED');
    assert.equal(outcome.error.code, 'SCHEDULER_RUN_REFUSED');
    assert.equal(f.stats.run, 0);
  }
});

test('refuses disabled and foreign jobs, unavailable Run, and a save-enabled task without consent', async () => {
  for (const options of [{disabled: true}, {foreignOwner: true}]) {
    const f = fixture(options);
    const second = addr(2, options.foreignOwner ? 'other' : 'analyst');
    assert.equal((await f.run('run', {jobs: [addr(1), second]})).error.code, 'SCHEDULER_RUN_REFUSED');
    assert.equal(f.stats.run, 0);
  }
  for (const disableRun of [
    ({execute}) => execute.classList.add('x-btn-disabled'),
    ({execute, fx}) => { fx.components.get(execute.id).isDisabled = () => true; },
  ]) {
    const unavailable = fixture();
    disableRun(unavailable);
    const result = await unavailable.run('run', {jobs: [addr(1)]});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'SCHEDULER_RUN_REFUSED');
    assert.equal(unavailable.stats.run, 0);
  }
  const f = fixture({save: true});
  assert.equal((await f.run('run', {jobs: [addr(1)]})).error.code, 'SCHEDULER_SAVE_PACKAGE_REFUSED');
  assert.equal(f.stats.run, 0);
  assert.equal(ok(await f.run('run', {jobs: [addr(1)], allow_save_package: true})).package_saved, undefined);
  assert.equal(f.stats.run, 1);
});

test('a transient group clear prevents deletion without a fresh active snapshot', async () => {
  const f = fixture({active: [session(1), session(2, 2)], groupClear: true});
  const result = await f.run('delete_running', {jobs: [addr(1), addr(2)], mode: 'delete_and_stop'});
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.equal(f.root.childNodes.length, 2);
  assert.deepEqual(f.stats.decisions, []);
  assert.equal(f.activeStore.listenerCount(), 0);
});

test('replays a completed launch receipt without running the scheduler job again', async () => {
  const f = fixture();
  const request = {jobs: [addr(1)]};
  const first = await f.run('run', request, 'run-receipt');
  assert.deepEqual(ok(await f.run('run', request, 'run-receipt')), ok(first));
  assert.equal(f.stats.run, 1);
});

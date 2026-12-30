import assert from 'node:assert/strict';
import test from 'node:test';
import {createContext, runInContext, runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture(options) {
  const f = createStudioFixture({readOnly: true, ...options});
  let elapsed = 0;
  let id = 0;
  const clock = class extends Date { static now() { return Date.now() + elapsed; } };
  f.globals.Date = clock;
  f.globals.innerWidth = 1280;
  f.globals.innerHeight = 800;
  let pendingMutations = [];
  const identity = {document: f.document, epoch: 'document-epoch', revision: 0,
    observer: {takeRecords: () => { const records = pendingMutations; pendingMutations = []; return records; }},
    captureMutations: records => { identity.revision += records.length; }};
  const browser = createContext(f.globals);
  const setIdentity = runInContext("value => { globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')] = value; }", browser);
  setIdentity(identity);
  let onControl;
  let handles = 0;
  const observe = value => {
    const proof = value?.proof ?? value;
    if (proof?.point) onControl?.(proof);
    return value;
  };
  const invoke = (fn, ...args) => runInContext('(' + fn.toString() + ')', browser)(...args);
  const handle = value => {
    handles++;
    return {
      async evaluate(fn, arg) { return structuredClone(observe(await invoke(fn, value, arg))); },
      async evaluateHandle(fn, arg) { return handle(await invoke(fn, value, arg)); },
      async dispose() { handles--; },
    };
  };
  f.page.evaluate = async (expression, arg) => structuredClone(observe(await (typeof expression === 'string'
    ? runInContext(expression, browser) : invoke(expression, arg))));
  f.page.evaluateHandle = async expression => handle(await runInContext(expression, browser));
  f.page.waitForTimeout = async ms => { elapsed += ms; };
  const runtime = createActionRuntime({pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace: f.workspaceContext.studioWorkspace,
    execute: code => runInNewContext(`(${code})(page)`, {page: f.page, Date: clock})});
  const run = (action, params = {}) => {
    const op = findStudioOp('dock_processes_panel');
    assert.ok(op, 'Processes Panel must be registered as a Dock operation');
    return runtime.runStudioOp(op, {operation_id: 'processes-' + ++id,
      document_id: 'doc-1', workflow_id: 'wf-1', action, ...params});
  };
  return {...f, run, onControl: callback => { onControl = callback; }, handles: () => handles,
    setIdentity,
    mutateDocument: () => pendingMutations.push({type: 'childList'})};
}

test('inspects a hidden Processes panel on a secondary page without an open package', async () => {
  const f = fixture();
  f.prepReceipt.packageNode = null;
  f.tab.remove();
  const result = await f.run('inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.panel.visible, false);
  assert.equal(result.output.tree, null);
  assert.equal(result.output.package_saved, false);
});

test('asks to show the closed Processes panel before setting history or scrolling', async () => {
  const f = fixture();
  for (const [action, params] of [['set_history', {show_completed: true}], ['scroll', {scroll_x: 12}]]) {
    const result = await f.run(action, params);
    assert.equal(result.status, 'NOT_APPLIED', action);
    assert.equal(result.error.code, 'PROCESSES_PANEL_PRECONDITION', action);
    assert.equal(result.effect_possible, false, action);
    assert.match(result.error.message, /action "show" first/, action);
  }
});

function mounted(f, tid = 'ConsoleForm') {
  const panel = f.addElement(f.document.body, 'div', {tid, ext: {$className: 'bg.app.view.ConsoleForm'}});
  const base = tid + ';ProgressForm';
  const form = f.addElement(panel, 'div', {tid: base});
  const root = {isModel: true, internalId: 'root', childNodes: [], data: {loaded: true}};
  const flattened = [];
  const store = {$className: 'Ext.data.TreeStore', getRoot: () => root, getCount: () => flattened.length,
    getAt: index => flattened[index]};
  const left = f.addElement(form, 'div', {tid: base + ';trpProgress;treepanel;tree', ext: {getStore: () => store}});
  const right = f.addElement(form, 'div', {tid: base + ';trpProgress;grd;tbl', ext: {getStore: () => store}});
  for (const [grid, y] of [[left, 100], [right, 500]]) grid.rect = {x: 0, y, width: 1100, height: 330};
  const addRecord = (number, data, {parent = root, render = true} = {}) => {
    const record = {isModel: true, internalId: 'rec-' + number, parentNode: parent, childNodes: [],
      data: {id: number, parentId: parent.data.id ?? 'root', text: 'Process ' + number, loaded: true,
        StartTime: new Date('2026-01-01T10:00:00Z'), Status: 1, ProgressBarCls: 'bg-progress-ptpsProcessing', ...data}};
    parent.childNodes.push(record);
    if (!render) return {record};
    flattened.push(record);
    const path = '_Root>Активация_узлов>' + number;
    const table = (grid, y) => {
      const item = f.addElement(grid, 'table', {className: 'x-grid-item',
        attrs: {'data-recordid': record.internalId, 'data-boundview': grid.id, 'data-recordindex': flattened.length - 1}});
      const body = f.addElement(item, 'tbody');
      const row = f.addElement(body, 'tr', {className: 'x-grid-row'});
      item.rect = body.rect = row.rect = {x: 10, y: y + 32 * flattened.length, width: 950, height: 28};
      return {item, row};
    };
    const {item: locked, row: lockedRow} = table(left, 100);
    const {item: normal, row: normalRow} = table(right, 500);
    if (record.data.expanded) lockedRow.classList.add('x-grid-tree-node-expanded');
    const cell = (item, name, x, {className = '', ...options} = {}) => {
      const row = item === locked ? lockedRow : normalRow;
      const el = f.addElement(row, 'td', {tid: base + ';col' + name + path, className: 'x-grid-cell ' + className, ...options});
      el.rect = {x, y: row.rect.y, width: 80, height: 20};
      const inner = f.addElement(el, 'div', {className: 'x-grid-cell-inner', text: options.text});
      inner.rect = {x: x + 8, y: row.rect.y, width: 64, height: 20};
      return el;
    };
    const numberCell = cell(locked, 'Id', 20, {text: number});
    const caption = cell(locked, 'Process', 130, {text: record.data.text});
    cell(normal, 'Progress', 20, {className: record.data.ProgressBarCls});
    return {record, locked, normal, lockedRow, normalRow, numberCell, caption, cell, path};
  };
  return {panel, form, left, right, root, store, addRecord, flattened};
}

function showProcessErrorToast(f, {tid = 'toast', contentTid = tid, label = 'Process 1', message = 'Ошибка JavaScript',
  extraClass = '', attrs} = {}) {
  const toast = f.addElement(f.document.body, 'div', {tid,
    className: 'x-window bg-notify-msg-color-error ' + extraClass, attrs, ext: {$className: 'Ext.window.Toast'}});
  toast.rect = {x: 700, y: 30, width: 250, height: 90};
  f.addElement(toast, 'div', {tid: contentTid + ';p.h;p.t', text: 'Ошибка'});
  const body = f.addElement(toast, 'div', {tid: contentTid + ';cnt;cnt', className: 'bg-notify-msg-body'});
  f.addElement(body, 'div', {className: 'bg-notify-msg-text', text: label});
  f.addElement(body, 'div', {tid: contentTid + ';cnt;cnt;MessagesView', text: message});
  return toast;
}

test('reads both locked views and keeps collapsed child data with blank progress distinct from zero', async () => {
  const f = fixture();
  const tree = mounted(f);
  const {record} = tree.addRecord('1', {expanded: false, Percent: '0', PercentCompleted: 0, RemainingMs: 0});
  tree.addRecord('1.1', {Percent: '', PercentCompleted: 1, InfiniteProcess: true}, {parent: record, render: false});
  const result = await f.run('inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  const [group, child] = result.output.tree.rows;
  assert.equal(group.percent, '0');
  assert.equal(group.selected, false);
  assert.equal(group.rendered, true);
  assert.equal(child.percent, '');
  assert.equal(child.infinite, true);
  assert.equal(child.parent_id, group.target.process_id);
  assert.equal(child.rendered, false);
});

test('allows show and blocks hide, close, pin and unpin while a Studio error toast remains visible', async () => {
  const f = fixture();
  const toolbar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnProgress'});
  const toast = showProcessErrorToast(f);
  const component = f.components.get(toast.id);
  let current;
  const setPanel = tid => {
    current?.panel.remove();
    current = tid ? mounted(f, tid) : null;
    if (!current) return;
    f.addElement(current.panel, 'button', {tid: tid + (tid === 'ConsoleForm' ? ';btnUnpin' : ';btnPin')})
      .rect = {x: 150, y: 30, width: 40, height: 28};
    f.addElement(current.panel, 'button', {tid: tid + ';btnClose'})
      .rect = {x: 200, y: 30, width: 40, height: 28};
  };
  toolbar.rect = {x: 300, y: 30, width: 40, height: 28};
  let clicks = 0;
  f.page.mouse = {click(x, y) {
    clicks++;
    const tid = f.document.elementFromPoint(x, y).getAttribute('data-tid');
    if (tid === toolbar.getAttribute('data-tid')) setPanel(current ? null : 'ConsoleForm');
    if (tid === 'ConsoleForm;btnUnpin') setPanel('MF;ConsoleForm');
    if (tid === 'MF;ConsoleForm;btnPin') setPanel(null);
    if (tid.endsWith(';btnClose')) setPanel(null);
  }};
  for (const modal of [true, 'yes']) {
    component.modal = modal;
    assert.equal((await f.run('show')).status, 'NOT_APPLIED', String(modal));
    assert.equal(clicks, 0);
  }
  delete component.modal;
  for (const [action, tid] of [['show', 'ConsoleForm'], ['pin', 'MF;ConsoleForm'], ['unpin', null]]) {
    const result = await f.run(action);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.panel.tid, tid);
    if (action === 'unpin') continue;
    const currentToast = action === 'show' ? toast : showProcessErrorToast(f);
    const before = clicks;
    for (const blocked of action === 'show' ? ['hide', 'close', 'pin'] : ['unpin']) {
      assert.equal((await f.run(blocked)).status, 'NOT_APPLIED', blocked);
      assert.equal(clicks, before, blocked);
    }
    assert.equal(currentToast.isConnected, true);
    currentToast.remove();
  }
});

test('expands one identified group in both halves while a Studio error toast without modal stays visible', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {expanded: false, leaf: false});
  const expand = f.addElement(group.caption.children[0], 'div', {className: 'x-tree-expander',
    tid: group.caption.getAttribute('data-tid') + ';TreeExpander'});
  expand.rect = group.caption.rect;
  const toast = showProcessErrorToast(f);
  f.page.mouse = {click(x, y) {
    assert.equal(f.document.elementFromPoint(x, y), expand);
    group.record.data.expanded = true;
    group.lockedRow.classList.add('x-grid-tree-node-expanded');
    tree.addRecord('1.1', {leaf: true}, {parent: group.record});
  }};
  const before = await f.run('inspect');
  const result = await f.run('expand', {target: before.output.tree.rows[0].target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.tree.rows[0].expanded, true);
  assert.equal(result.output.tree.rows[1].rendered, true);
  assert.equal(toast.isConnected, true);
});

test('expand is a no-op on an expanded group and collapse confirms the inner row state', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {expanded: true, leaf: false});
  const child = tree.addRecord('1.1', {leaf: true}, {parent: group.record});
  const expander = f.addElement(group.caption.children[0], 'div', {className: 'x-tree-expander'});
  expander.rect = group.caption.rect;
  let clicks = 0;
  f.page.mouse = {click(x, y) {
    assert.equal(f.document.elementFromPoint(x, y), expander);
    clicks++;
    group.record.data.expanded = false;
    group.lockedRow.classList.remove('x-grid-tree-node-expanded');
    child.locked.remove();
    child.normal.remove();
  }};
  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  const expand = await f.run('expand', {target});
  assert.equal(expand.status, 'SUCCEEDED', JSON.stringify(expand.error));
  assert.equal(expand.output.tree.rows[0].expanded, true);
  assert.equal(clicks, 0);
  const collapse = await f.run('collapse', {target});
  assert.equal(collapse.status, 'SUCCEEDED', JSON.stringify(collapse.error));
  assert.equal(collapse.output.tree.rows[0].expanded, false);
  assert.equal(collapse.output.tree.rows[1].rendered, false);
  assert.equal(clicks, 1);
});

test('confirms cancellation of a hidden group only after its whole branch settles', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {CanCancelProcess: true});
  const child = tree.addRecord('1.1', {leaf: true, CanCancelProcess: true}, {parent: group.record});
  const neighbor = tree.addRecord('2', {leaf: true, CanCancelProcess: true});
  const stopCell = group.cell(group.normal, 'ActionStop', 220);
  const stop = f.addElement(stopCell, 'div', {className: 'bg-icon-stop'});
  stop.rect = stopCell.rect;
  let clicks = 0;
  let waits = 0;
  const settle = ({record}) => Object.assign(record.data, {Status: 4, CanCancelProcess: false,
    ProgressBarCls: 'bg-progress-ptpsExplicitCanceled'});
  const pending = tree.addRecord('1.2', {leaf: true, StartTime: null, Status: 0,
    CanCancelProcess: false, CanDeleteProcess: false}, {parent: group.record, render: false});
  f.page.mouse = {click(x, y) {
    assert.equal(f.document.elementFromPoint(x, y), stop);
    clicks++;
    settle(group);
    group.record.data.visible = false;
    group.locked.remove();
    group.normal.remove();
    tree.flattened.shift();
    child.locked.setAttribute('data-recordindex', '0');
    child.normal.setAttribute('data-recordindex', '0');
    neighbor.locked.setAttribute('data-recordindex', '1');
    neighbor.normal.setAttribute('data-recordindex', '1');
  }};
  const wait = f.page.waitForTimeout;
  f.page.waitForTimeout = async ms => {
    waits++;
    settle(child);
    if (waits === 2) pending.record.data.Status = 6;
    await wait(ms);
  };
  const snapshot = await f.run('inspect');
  assert.equal(snapshot.status, 'SUCCEEDED', JSON.stringify(snapshot.error));
  const target = snapshot.output.tree.rows[0].target;
  const staleDate = group.record.data.StartTime;
  group.record.data.StartTime = new Date('2026-01-02T10:00:00Z');
  const stale = await f.run('cancel', {target});
  assert.equal(stale.status, 'NOT_APPLIED');
  assert.equal(clicks, 0);
  group.record.data.StartTime = staleDate;
  const outcome = await f.run('cancel', {target});
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome.error));
  assert.equal(clicks, 1);
  assert.equal(waits, 2);
  assert.deepEqual(outcome.output.tree.rows[0].target, target);
  assert.equal(outcome.output.tree.rows[0].rendered_left, false);
  assert.equal(outcome.output.tree.rows[0].rendered_right, false);
  assert.equal(outcome.output.tree.rows[1].state, 'cancelled');
  assert.equal(outcome.output.tree.rows[2].state, 'parent_cancelled');
  assert.equal(neighbor.record.data.Status, 1);
});

test('refuses a hidden target before cancellation and cannot verify its removal or replacement afterward', async () => {
  for (const change of ['remove', 'replace']) {
    const f = fixture();
    const tree = mounted(f);
    const group = tree.addRecord('1', {leaf: true, CanCancelProcess: true});
    tree.addRecord('2', {leaf: true, CanCancelProcess: true}, {render: false});
    const stopCell = group.cell(group.normal, 'ActionStop', 220);
    const stop = f.addElement(stopCell, 'div', {className: 'bg-icon-stop'});
    stop.rect = stopCell.rect;
    let clicks = 0;
    f.page.mouse = {click(x, y) {
      assert.equal(f.document.elementFromPoint(x, y), stop);
      clicks++;
      group.locked.remove();
      group.normal.remove();
      tree.flattened.shift();
      tree.root.childNodes.shift();
      if (change === 'replace') {
        const replacement = tree.addRecord('1', {leaf: true, Status: 4}, {render: false});
        replacement.record.internalId = 'replacement';
      }
    }};
    const before = await f.run('inspect');
    const [visibleRow, hiddenRow] = before.output.tree.rows;
    assert.equal((await f.run('cancel', {target: hiddenRow.target})).status, 'NOT_APPLIED');
    assert.equal(clicks, 0);
    assert.equal((await f.run('cancel', {target: visibleRow.target})).status, 'AMBIGUOUS', change);
    assert.equal(clicks, 1);
  }
});

function showProcessQuestion(f, message, prefix) {
  const {dialog, mask, yesButton} = f.showCloseConfirm(null, {message});
  dialog.children[0].setAttribute('data-tid', prefix + ';cnt;cnt');
  yesButton.setAttribute('data-tid', prefix + ';tlb;yes');
  const title = f.addElement(dialog, 'div', {tid: prefix + ';p.h;p.t', text: 'Loginom 7.4.2'});
  const no = f.addElement(dialog, 'button', {tid: prefix + ';tlb;no', text: 'Нет'});
  title.rect = {x: 50, y: 300, width: 100, height: 25};
  no.rect = {x: 150, y: 370, width: 60, height: 24};
  return {dialog, mask, yesButton, no};
}

function massFixture(onQuestion = () => {}, prefix = 'msgbox') {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {CanCancelProcess: true});
  const header = f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;colActionStop'});
  const icon = f.addElement(header, 'div', {className: 'bg-icon-stop_all-before'});
  header.rect = icon.rect = {x: 400, y: 440, width: 40, height: 28};
  const clicks = [];
  let opens = 0;
  let dialog;
  let menu, bulkStop, rowStop;
  const stopCell = group.cell(group.normal, 'ActionStop', 220);
  const stop = f.addElement(stopCell, 'div', {className: 'bg-icon-stop'});
  stop.rect = stopCell.rect;
  const settle = () => Object.assign(tree.root.childNodes[0].data, {Status: 4, CanCancelProcess: false,
    ProgressBarCls: 'bg-progress-ptpsExplicitCanceled'});
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    menu.remove();
  }};
  f.page.mouse = {click(x, y, options) {
    const hit = f.document.elementFromPoint(x, y);
    if (options?.button === 'right') {
      opens++;
      f.mutateDocument();
      group.locked.classList.add('x-grid-item-selected');
      group.normal.classList.add('x-grid-item-selected');
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu', ext: {}});
      f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowCompletedProcesses', className: 'x-menu-item-checked'});
      f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowNodeToProcess'});
      rowStop = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniCancel', ext: {}});
      bulkStop = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniCancelAllProcesses', ext: {}});
      rowStop.rect = {x: 150, y: 210, width: 60, height: 24};
      bulkStop.rect = {x: 150, y: 245, width: 60, height: 24};
      return;
    }
    clicks.push(hit.getAttribute('data-tid') ?? hit.className);
    const tid = hit.getAttribute('data-tid');
    if (hit === stop || tid === rowStop?.getAttribute('data-tid')) {
      if (hit !== stop) menu.remove();
      settle();
    }
    if (hit === icon || tid === bulkStop?.getAttribute('data-tid')) {
      if (hit !== icon) menu.remove();
      dialog = showProcessQuestion(f, 'Отменить выполнение всех процессов?', prefix);
      f.mutateDocument();
      onQuestion(tree);
    }
    if (hit === dialog?.no || hit === dialog?.yesButton) {
      if (hit === dialog.yesButton) settle();
      dialog.dialog.remove();
      dialog.mask.remove();
    }
  }};
  return {...f, tree, group, clicks, opens: () => opens,
    control: via => ({row: stop, header: icon, menu: bulkStop, cancel: rowStop, yes: dialog?.yesButton, no: dialog?.no})[via]};
}

function changeControl(f, match, change) {
  f.onControl(proof => {
    if (!match(proof)) return;
    f.onControl(null);
    change();
  });
}

function replaceControl(f, element) {
  const component = f.globals.Ext.getCmp(element.id);
  const replacement = f.addElement(element.parentElement, 'div', {
    className: element.className, tid: element.getAttribute('data-tid'), text: element.textContent,
    ext: component && {...component, id: element.id},
  });
  replacement.id = element.id;
  replacement.rect = element.rect;
  element.remove();
}

function replaceRecord(f, parent = f.tree.root) {
  const record = parent.childNodes[0];
  const replacement = {...record, data: {...record.data}};
  f.tree.flattened[f.tree.flattened.indexOf(record)] = replacement;
  parent.childNodes[0] = replacement;
}

function tickProcess(f) {
  f.group.record.data.ProcessTime = (f.group.record.data.ProcessTime ?? 0) + 1;
  f.addElement(f.document.body, 'div', {text: 'Execution in progress'}).rect = {x: 900, y: 30, width: 90, height: 20};
  f.mutateDocument();
}

function moveControl(element) {
  element.rect = {...element.rect, x: element.rect.x + 8};
}

function replaceOwner(f) {
  f.prepReceipt.stepSession = {...f.prepReceipt.stepSession};
}

for (const via of ['row', 'menu']) {
  test('cancel via ' + via + ' tolerates progress ticks but refuses changed controls, geometry or ownership', async () => {
    for (const change of ['tick', 'control', 'record', 'geometry', 'owner']) {
      const f = massFixture();
      const {output} = await f.run('inspect');
      const control = () => f.control(via === 'menu' ? 'cancel' : 'row');
      const clicked = via === 'menu' ? 'mnContextMenu;mniCancel' : 'bg-icon-stop';
      changeControl(f, proof => via === 'menu' ? proof.eligible : proof.target, {
        tick: () => tickProcess(f), control: () => replaceControl(f, control()), record: () => replaceRecord(f),
        geometry: () => moveControl(control()), owner: () => replaceOwner(f),
      }[change]);
      const result = await f.run('cancel', {via, target: output.tree.rows[0].target});
      assert.equal(result.status, change === 'tick' ? 'SUCCEEDED' : 'NOT_APPLIED', change);
      assert.deepEqual(f.clicks, change === 'tick' ? [clicked] : [], change);
      assert.equal(f.opens(), via === 'menu' ? 1 : 0, change);
      assert.equal(f.handles(), 0, change);
    }
  });
}

test('cancellation needs no prior workspace observation or new document observer', async () => {
  const f = massFixture();
  f.setIdentity(undefined);
  f.document.documentElement = f.document.body;
  let observations = 0;
  f.globals.MutationObserver = class {
    observe() { observations++; }
    takeRecords() { return []; }
  };
  const {output} = await f.run('inspect');
  const result = await f.run('cancel', {target: output.tree.rows[0].target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(observations, 0);
  assert.deepEqual(f.clicks, ['bg-icon-stop']);
  assert.equal(f.handles(), 0);
});

test('mass cancel from the header and menu refuses a stale Stop control before opening a question', async () => {
  for (const via of ['header', 'menu']) {
    for (const change of ['control', 'record', 'geometry', 'owner']) {
      const f = massFixture();
      changeControl(f, proof => proof.eligible, {
        control: () => replaceControl(f, f.control(via)), record: () => replaceRecord(f),
        geometry: () => moveControl(f.control(via)), owner: () => replaceOwner(f),
      }[change]);
      const result = await f.run('cancel_all', {via, answer: 'yes'});
      assert.equal(result.status, 'NOT_APPLIED', via + ' ' + change);
      assert.deepEqual(f.clicks, [], via + ' ' + change);
      assert.equal(f.opens(), via === 'menu' ? 1 : 0);
      assert.equal(f.handles(), 0);
    }
  }
});

test('mass cancel refuses replacement of the confirmed control, owner, record or descendant', async () => {
  for (const via of ['header', 'menu']) {
    const stop = via === 'header' ? 'bg-icon-stop_all-before' : 'mnContextMenu;mniCancelAllProcesses';
    for (const change of ['control', 'record', 'child', 'opening', 'geometry', 'owner']) {
      const f = massFixture(tree => {
        if (change === 'opening') replaceRecord({tree});
      });
      if (change === 'child') f.tree.addRecord('1.1', {leaf: true}, {parent: f.group.record});
      let samples = 0;
      f.onControl(proof => {
        if (!proof.question || change === 'opening' || ++samples !== (change === 'geometry' ? 2 : 1)) return;
        const changes = {
          control: () => replaceControl(f, f.control('yes')), record: () => replaceRecord(f),
          child: () => replaceRecord(f, f.group.record), geometry: () => moveControl(f.control('yes')),
          owner: () => replaceOwner(f),
        };
        changes[change]();
      });
      const result = await f.run('cancel_all', {via, answer: 'yes'});
      assert.equal(result.status, 'AMBIGUOUS', via + ' ' + change);
      assert.equal(result.effect_possible, true, change);
      assert.deepEqual(f.clicks, [stop], via + ' ' + change);
      assert.equal(f.opens(), via === 'menu' ? 1 : 0);
      assert.equal(f.tree.root.childNodes[0].data.Status, 1);
      assert.equal(f.handles(), 0);
    }
  }
});

test('mass cancel stabilizes Yes and No on the same MessageBox while process rows update', async () => {
  for (const via of ['header', 'menu']) {
    for (const answer of ['yes', 'no']) {
      const f = massFixture();
      const stop = via === 'header' ? 'bg-icon-stop_all-before' : 'mnContextMenu;mniCancelAllProcesses';
      let samples = 0;
      f.onControl(proof => {
        if (proof.eligible || proof.question) tickProcess(f);
        if (!proof.question || ++samples !== 1) return;
        moveControl(f.control(answer));
        const normal = f.group.normal;
        const replacement = f.addElement(f.tree.right, 'table', {attrs: normal.attrs});
        replacement.rect = normal.rect;
        replacement.appendChild(normal.children[0]);
        normal.remove();
      });
      const result = await f.run('cancel_all', {via, answer});
      assert.equal(result.status, 'SUCCEEDED', via + ' ' + answer + ' ' + JSON.stringify(result.error));
      assert.ok(samples >= 3, 'a moving button must be sampled again before the click');
      assert.deepEqual(f.clicks, [stop, 'msgbox;tlb;' + answer]);
      assert.equal(f.opens(), via === 'menu' ? 1 : 0);
      assert.equal(f.group.record.data.Status, answer === 'yes' ? 4 : 1);
      assert.equal(result.output.command.answer, answer);
      assert.equal(f.handles(), 0);
    }
  }
});

test('mass cancel leaves a moving confirmation unanswered when its deadline expires', async () => {
  const f = massFixture();
  const wait = f.page.waitForTimeout;
  f.page.waitForTimeout = () => wait(20_000);
  f.onControl(proof => {
    if (proof.question) moveControl(f.control('no'));
  });
  const result = await f.run('cancel_all', {via: 'header', answer: 'no'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.clicks, ['bg-icon-stop_all-before']);
  assert.equal(f.control('no').isConnected, true);
  assert.equal(f.handles(), 0);
});

test('declines the bulk question when a new root starts before the Yes click', async () => {
  const f = massFixture(tree => tree.addRecord('2', {CanCancelProcess: true}));
  const result = await f.run('cancel_all', {via: 'header', answer: 'yes'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.clicks, ['bg-icon-stop_all-before', 'msgbox;tlb;no']);
  assert.equal(f.group.record.data.Status, 1);
});

test('declines a numbered cancel_all question on a MessageBox with no root data-tid', async () => {
  const f = massFixture(undefined, 'msgbox-1');
  const result = await f.run('cancel_all', {via: 'header', answer: 'no'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(f.control('yes').parentElement.getAttribute('data-tid'), null);
  assert.deepEqual(f.clicks, ['bg-icon-stop_all-before', 'msgbox-1;tlb;no']);
  assert.equal(f.group.record.data.Status, 1);
});

test('declines a numbered clear question on a MessageBox with no root data-tid', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {Status: 5, CanDeleteProcess: true});
  const header = f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;colActionDelete',
    className: 'bg-icon-delete_all-before'});
  header.rect = {x: 400, y: 440, width: 40, height: 28};
  let question;
  const clicks = [];
  f.page.mouse = {click(x, y) {
    const hit = f.document.elementFromPoint(x, y);
    clicks.push(hit);
    if (hit === header) {
      question = showProcessQuestion(f, 'Очистить описания завершенных процессов?', 'msgbox-1');
      assert.equal(question.dialog.getAttribute('data-tid'), null);
      f.mutateDocument();
    } else {
      assert.equal(hit, question.no);
      question.dialog.remove();
      question.mask.remove();
    }
  }};
  const result = await f.run('clear', {via: 'header', answer: 'no'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(clicks, [header, question.no]);
  assert.equal(result.output.command.answer, 'no');
  assert.equal(tree.root.childNodes[0], group.record);
});

function openProcessError(f, message, {numbered = false} = {}) {
  const box = f.showErrorDialog(message);
  const prefix = numbered ? 'msgbox-1' : 'msgbox';
  const detailPrefix = numbered ? 'DetailPanel-1' : 'DetailPanel';
  if (numbered) {
    box.setAttribute('data-tid', prefix);
    box.children[0].setAttribute('data-tid', prefix + ';cnt;cnt;MessagesView');
  }
  f.addElement(box, 'div', {tid: prefix + ';p.h;p.t', text: 'Ошибка'});
  const details = f.addElement(box, 'button', {tid: detailPrefix + ';btnDetais'});
  const ok = f.addElement(box, 'button', {tid: prefix + ';tlb;ok', text: 'OK'});
  details.rect = {x: 100, y: 200, width: 100, height: 25};
  ok.rect = {x: 240, y: 200, width: 80, height: 25};
  const expand = text => {
    details.classList.add('x-btn-pressed');
    f.addElement(box, 'div', {tid: detailPrefix + ';cmpDetailText', className: 'bg-errdetail-text', text});
  };
  return {box, details, ok, expand};
}

function mountProcessError(message, rawDetails, options) {
  const f = fixture();
  const tree = mounted(f, 'MF;ConsoleForm');
  const group = tree.addRecord('1', {Status: 5, ErrorDetails: message,
    ProgressBarCls: 'bg-progress-ptpsError', ExceptionInfo: {Message: message, ExceptionClass: 'TestError'}});
  const errorCell = group.cell(group.normal, 'ErrorDetails', 260,
    {text: message, className: 'bg-progress-grid-cell-errordetail'});
  showProcessErrorToast(f, {message});
  let dialog;
  f.page.mouse = {click(x, y) {
    const hit = f.document.elementFromPoint(x, y);
    if (errorCell.contains(hit)) {
      dialog = openProcessError(f, message, options);
    } else if (hit === dialog?.details) {
      dialog.expand(rawDetails);
    } else if (hit === dialog?.ok) {
      dialog.box.remove();
    }
  }};
  return {f, dialog: () => dialog?.box};
}

test('reads details from a numbered error box while the previous MessageBox is still mounted but hidden', async () => {
  const message = 'Ошибка JavaScript';
  const {f, dialog} = mountProcessError(message, 'TestError', {numbered: true});
  const hidden = f.showErrorDialog('Предыдущая ошибка');
  hidden.classList.add('x-hidden-offsets');
  hidden.style.visibility = 'hidden';
  assert.equal(hidden.checkVisibility({checkVisibilityCSS: true}), false);
  const before = await f.run('inspect');
  const result = await f.run('error', {target: before.output.tree.rows[0].target, details: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.command.message, message);
  assert.equal(result.output.command.copy_text, 'TestError');
  assert.equal(result.output.command.dialog_closed, true);
  assert.equal(dialog().isConnected, false);
  assert.equal(hidden.isConnected, true);
});

test('copies exactly the cleaned technical details only on explicit request', async () => {
  const parts = ["Demo (Owners') Files", 'sample-input.dat'];
  const drivePath = ['T:', ...parts].join('\\');
  const forwardPath = ['T:', ...parts].join('/');
  const posixPath = ['', 'fixture', ...parts].join('/');
  const uncPath = ['', '', 'fixture-host', 'share', ...parts].join('\\');
  const fileUri = 'file://' + ['','T:', ...parts].join('/');
  const posixWithColon = ['', 'fixture', 'Team Archive: April statement.xlsx'].join('/');
  const message = `Failed to open path=${drivePath}: access denied. Fallback: ${posixWithColon}`;
  const cleanedMessage = 'Failed to open path=[redacted-path]: access denied. Fallback: [redacted-path]';
  const timestamp = '01.01.2026, 10:00:00,000';
  const rawDetails = [timestamp, message,
    `Skipped ${forwardPath}: file unavailable`,
    `Tried "${posixPath}" and "${uncPath}"`,
    `Read "${posixWithColon}": access denied`,
    `Read '${fileUri}': access denied`,
    'password: artificial-value', 'TestError'].join('\n');
  const cleanedDetails = [timestamp, cleanedMessage,
    'Skipped [redacted-path]: file unavailable',
    'Tried "[redacted-path]" and "[redacted-path]"',
    'Read "[redacted-path]": access denied',
    "Read '[redacted-path]': access denied",
    'password: [redacted]', 'TestError'].join('\n');
  const {f, dialog} = mountProcessError(message, rawDetails);
  const before = await f.run('inspect');
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
  assert.equal(before.output.tree.rows[0].error_details, cleanedMessage);
  assert.equal(before.output.diagnostics.toasts[0].message, cleanedMessage);
  const target = before.output.tree.rows[0].target;
  const events = [];
  let clipboard = 'existing text';
  let writeDenied = false;
  let readPermission = 'granted';
  let readbackChanged = false;
  f.globals.navigator = {
    permissions: {async query({name}) {
      assert.equal(name, 'clipboard-read');
      return {state: readPermission};
    }},
    clipboard: {
      async writeText(value) {
        events.push('write');
        if (writeDenied) throw Error('Clipboard write denied');
        clipboard = value;
      },
      async readText() {
        events.push('read');
        return readbackChanged ? 'changed clipboard text' : clipboard;
      },
    },
  };
  const defaultRead = await f.run('error', {target});
  assert.equal(defaultRead.output.command.message, cleanedMessage);
  assert.equal(defaultRead.output.command.expanded, false);
  assert.equal(defaultRead.output.command.clipboard_written, false);
  const result = await f.run('error', {target, details: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.command.clipboard_written, false);
  assert.equal(result.output.command.copy_text, cleanedDetails);
  assert.equal(dialog().isConnected, false);
  assert.deepEqual(events, []);
  const copied = await f.run('error', {target, copy_details: true});
  assert.equal(copied.status, 'SUCCEEDED', JSON.stringify(copied.error));
  assert.equal(copied.output.command.clipboard_written, true);
  assert.equal(copied.output.command.clipboard_status, 'verified');
  assert.equal(copied.output.command.copy_text, cleanedDetails);
  assert.equal(clipboard, cleanedDetails);
  assert.deepEqual(events, ['write', 'read']);
  assert.equal(dialog().isConnected, false);

  for (const {deny, permission, changed, status, expected} of [
    {deny: true, permission: 'granted', status: 'unavailable', expected: ['write']},
    {permission: 'prompt', status: 'unverified', expected: ['write']},
    {permission: 'granted', changed: true, status: 'unverified', expected: ['write', 'read']},
  ]) {
    events.length = 0;
    writeDenied = deny;
    readPermission = permission;
    readbackChanged = changed;
    const result = await f.run('error', {target, copy_details: true});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.command.clipboard_written, false);
    assert.equal(result.output.command.clipboard_status, status);
    assert.doesNotMatch(JSON.stringify(result), /changed clipboard text/);
    assert.deepEqual(events, expected);
    assert.equal(dialog().isConnected, false);
  }
});

async function assertProcessErrorRedacted(message, cleaned) {
  const {f} = mountProcessError(message, message + '\nTestError');
  const inspected = await f.run('inspect');
  assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected.error));
  const [row] = inspected.output.tree.rows;
  let clipboard = 'existing text';
  f.globals.navigator = {
    permissions: {async query() { return {state: 'granted'}; }},
    clipboard: {
      async writeText(value) { clipboard = value; },
      async readText() { return clipboard; },
    },
  };
  const details = await f.run('error', {target: row.target, details: true});
  assert.equal(details.status, 'SUCCEEDED', JSON.stringify(details.error));
  assert.equal(clipboard, 'existing text');
  const copied = await f.run('error', {target: row.target, copy_details: true});
  assert.equal(copied.status, 'SUCCEEDED', JSON.stringify(copied.error));
  assert.equal(copied.output.command.clipboard_status, 'verified');
  assert.deepEqual({
    row: row.error_details,
    toast: inspected.output.diagnostics.toasts[0].message,
    diagnostic: details.output.command.message,
    copyText: details.output.command.copy_text,
    copiedText: copied.output.command.copy_text,
    clipboard,
  }, {
    row: cleaned, toast: cleaned, diagnostic: cleaned,
    copyText: cleaned + '\nTestError', copiedText: cleaned + '\nTestError', clipboard: cleaned + '\nTestError',
  });
}

async function assertQuotedPathRedacted(path, reason, prefix = 'Read ') {
  await assertProcessErrorRedacted(`${prefix}'${path}'${reason}`, `${prefix}'[redacted-path]'${reason}`);
}

test('redacts the full quoted path with an apostrophe and colon in its name', async () => {
  await assertQuotedPathRedacted(['', 'fixture', "Owner's log: April.xlsx"].join('/'), ': access denied');
});

test('preserves the full reason with an apostrophe after a quoted path', async () => {
  const path = ['', 'fixture', 'April.xlsx'].join('/');
  await assertQuotedPathRedacted(path, ": can't open the workbook.");
  await assertQuotedPathRedacted(['', 'fixture', "O'Brien", 'April.xlsx'].join('/'), ": can't open.");
  await assertQuotedPathRedacted(path, ": users' table locked.");
});

test('redacts through the last reliable quoted path boundary', async () => {
  await assertQuotedPathRedacted(['', 'fixture', "April.xlsx': 'other"].join('/'), ': detail');
});

test('redacts a quoted path with an apostrophe before whitespace through its verified end', async () => {
  const path = ['', 'fixture', "a' b.xlsx"].join('/');
  await assertProcessErrorRedacted(`Read '${path}`, "Read '[redacted-path]");
  await assertQuotedPathRedacted(path, ' (disk I/O)');
  await assertQuotedPathRedacted(path, '');
});

test('redacts both single-quoted paths in one message', async () => {
  const first = ['', 'fixture', 'April.xlsx'].join('/');
  const second = ['', 'fixture', "a' b.xlsx"].join('/');
  await assertProcessErrorRedacted(`Tried '${first}' and '${second}'`, "Tried '[redacted-path]' and '[redacted-path]'");
});

test('preserves the diagnostic suffix containing a slash after a quoted path', async () => {
  await assertQuotedPathRedacted(['', 'fixture', 'April.xlsx'].join('/'), ' (disk I/O): access denied');
});

test('redacts parenthesized paths and preserves the punctuation and reason', async () => {
  for (const filename of ["Owners' Reports.xlsx", 'April.xlsx']) {
    await assertQuotedPathRedacted(['', 'fixture', filename].join('/'), '): access denied', 'Read (');
  }
});

test('redacts paths containing an apostrophe before whitespace and followed by sentence punctuation', async () => {
  const filename = "Owners' log.xlsx";
  const posix = ['', 'fixture', filename].join('/');
  for (const path of [posix, ['T:', filename].join('\\'), ['', '', 'fixture', 'share', filename].join('\\'), 'file://' + posix]) {
    for (const suffix of ['.', ', access denied']) await assertQuotedPathRedacted(path, suffix);
  }
});

test('ShowNode compares the selected native cell with the process ModelNode', async () => {
  const f = fixture();
  const tree = mounted(f);
  const modelNode = {};
  const desired = {data: modelNode, FGuid: 'node-wanted', FCell: {}};
  const neighbor = {data: {}, FGuid: 'node-neighbor', FCell: {}};
  let selected = neighbor.FCell;
  f.controller.FController.FDiagram = {FNodes: {FCollection: [desired, neighbor]},
    FmxGraph: {getSelectionCells: () => [selected]}};
  const group = tree.addRecord('1', {});
  const child = tree.addRecord('1.1', {ModelNode: modelNode}, {parent: group.record});
  child.caption.classList.add('bg-progress-grid-cell-process');
  const label = f.addElement(child.caption.children[0], 'div', {tid: child.caption.getAttribute('data-tid') + ';TreeText'});
  label.rect = child.caption.rect;
  f.page.mouse = {click(x, y) {
    assert.equal(f.document.elementFromPoint(x, y), label);
    selected = desired.FCell;
  }};
  const before = await f.run('inspect');
  const result = await f.run('show_node', {target: before.output.tree.rows[1].target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.command.node_id, desired.FGuid);
  assert.equal(result.output.command.tab_tid, f.tab.getAttribute('data-tid'));
});

test('ShowNode on Start ignores only the non-interactive external column header mask', async t => {
  const f = fixture();
  const tree = mounted(f, 'MF;ConsoleForm');
  const group = tree.addRecord('1', {});
  const child = tree.addRecord('1.1', {ModelNode: {}}, {parent: group.record});
  child.caption.classList.add('bg-progress-grid-cell-process');
  const label = f.addElement(child.caption.children[0], 'div', {tid: child.caption.getAttribute('data-tid') + ';TreeText'});
  label.rect = child.caption.rect;
  f.tab.remove();
  f.prepReceipt.packageNode = null;
  const home = f.addElement(f.document.body, 'div', {tid: 'MF;TF;HomePage', className: 'x-tab-active'});
  const header = f.addElement(home, 'div', {tid: 'MF;TF;HomePage;colActionClean', className: 'x-column-header'});
  const panelHeader = f.addElement(tree.form, 'div', {className: 'x-column-header'});
  const getStyle = f.globals.getComputedStyle;
  f.globals.getComputedStyle = el => ({...getStyle(el), pointerEvents: el.style.pointerEvents ?? 'auto'});
  const homeCard = {tab: {el: {dom: home}}};
  f.main.Items.Workspace.getActiveTab = () => homeCard;
  f.components.get(tree.right.id).getScrollable = () => ({getPosition: () => ({x: 0}),
    getMaxPosition: () => ({x: 80}), scrollTo() { assert.fail('scroll must be blocked'); }});
  f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});
  f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnProgress'})
    .rect = {x: 500, y: 30, width: 40, height: 28};

  const {output} = await f.run('inspect');
  const target = output.tree.rows[1].target;
  let menu, item, toast;
  const clicks = [];
  f.page.mouse = {click(x, y, options) {
    const hit = f.document.elementFromPoint(x, y);
    clicks.push(hit);
    if (options?.button === 'right') {
      assert.equal(hit.closest('td'), child.numberCell);
      child.locked.classList.add('x-grid-item-selected');
      child.normal.classList.add('x-grid-item-selected');
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
      item = f.addElement(menu, 'div', {tid: 'mnContextMenu;mniShowNodeToProcess'});
      return;
    }
    assert.ok(hit === label || hit === item);
    menu?.remove();
    toast = f.showInfoToast('Указанный узел не найден. Переход невозможен.');
  }};

  for (const via of [undefined, 'menu']) {
    await t.test(via === 'menu' ? 'via context menu' : 'via process name', async () => {
      const mask = f.addElement(header, 'div', {className: 'x-mask x-border-box'});
      mask.style.pointerEvents = 'none';
      clicks.length = 0;
      try {
        const result = await f.run('show_node', {target, ...(via && {via})});
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.command.outcome, 'node_unavailable');
        assert.equal(result.output.panel.active_tab_tid, 'MF;TF;HomePage');
        assert.equal(clicks.at(-1), via === 'menu' ? item : label);
        assert.equal(mask.isConnected, true);
      } finally {
        mask.remove();
        toast?.remove();
      }
    });
  }
  await t.test('real masks block navigation and other panel commands before clicking', async () => {
    clicks.length = 0;
    for (const [parent, className, pointerEvents, text] of [
      [header, 'x-mask-msg', 'none'],
      [header, 'x-mask bg-mask-message', 'none'],
      [header, 'x-mask', 'none', 'Подождите'],
      [panelHeader, 'x-mask', 'none'],
      [f.document.body, 'x-mask', 'none'],
      [header, 'x-mask', 'auto'],
    ]) {
      const mask = f.addElement(parent, 'div', {className, text});
      mask.style.pointerEvents = pointerEvents;
      for (const [action, params] of [
        ['show_node', {target}],
        ['show_node', {target, via: 'menu'}],
        ['menu', {target}],
        ['select', {target}],
        ['scroll', {scroll_x: 12}],
        ['hide', {}],
      ]) {
        const result = await f.run(action, params);
        assert.equal(result.status, 'NOT_APPLIED', action + ' with ' + className);
        assert.equal(result.error.code, 'PROCESSES_PANEL_PRECONDITION');
        assert.equal(result.effect_possible, false);
        assert.deepEqual(clicks, []);
      }
      assert.equal(mask.isConnected, true);
      mask.remove();
    }
  });
});

test('scrolls only the normal half and reports the positions of both header groups', async () => {
  const f = fixture();
  const tree = mounted(f);
  let rightX = 0;
  let leftX = 0;
  const leftHeader = f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;lockedHeaderCt'});
  const rightHeader = f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;normalHeaderCt'});
  f.addElement(leftHeader, 'div', {tid: 'ConsoleForm;ProgressForm;colId', text: '№'});
  f.addElement(rightHeader, 'div', {tid: 'ConsoleForm;ProgressForm;colProgressStart', text: 'Начало'});
  const scroller = (get, set) => ({getPosition: () => ({x: get(), y: 0}), getMaxPosition: () => ({x: 400}),
    scrollTo: x => set(x)});
  f.components.get(tree.right.id).getScrollable = () => scroller(() => rightX, x => { rightX = x; });
  f.components.get(tree.left.id).getScrollable = () => scroller(() => leftX, x => { leftX = x; });
  const result = await f.run('scroll', {scroll_x: 120});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.tree.scroll, {left_x: 0, right_x: 120, right_max_x: 400});
  assert.deepEqual(result.output.tree.columns.map(column => [column.side, column.label]), [['left', '№'], ['right', 'Начало']]);
  assert.equal(leftX, 0);
});

test('history restores the same failed group while a numbered error toast remains visible', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {Status: 5, CanDeleteProcess: true, ProgressBarCls: 'bg-progress-ptpsError',
    ErrorDetails: 'Ошибка JavaScript'});
  let show = true;
  let menu, item;
  const closeMenu = () => { menu.remove(); menu = null; };
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    closeMenu();
  }};
  f.page.mouse = {click(x, y, options) {
    const hit = f.document.elementFromPoint(x, y);
    if (options?.button === 'right') {
      if (group.locked.isConnected) {
        group.locked.classList.add('x-grid-item-selected');
        group.normal.classList.add('x-grid-item-selected');
      }
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
      item = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowCompletedProcesses',
        className: show ? 'x-menu-item-checked' : 'x-menu-item-unchecked', text: 'Отображать завершенные процессы'});
      item.rect = {x: 150, y: 30, width: 200, height: 28};
      return;
    }
    assert.equal(hit, item);
    show = !show;
    group.record.data.visible = show;
    if (show) {
      tree.left.appendChild(group.locked);
      tree.right.appendChild(group.normal);
      tree.flattened.push(group.record);
    } else {
      group.locked.remove();
      group.normal.remove();
      tree.flattened.pop();
    }
    closeMenu();
  }};
  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  const hidden = await f.run('set_history', {show_completed: false});
  assert.equal(hidden.status, 'SUCCEEDED', JSON.stringify(hidden.error));
  assert.equal(hidden.output.command.show_completed, false);
  assert.equal(hidden.output.tree.rows[0].rendered, false);
  assert.equal(hidden.output.tree.rows[0].deleted, false);
  const toast = showProcessErrorToast(f, {tid: 'toast-1'});
  const restored = await f.run('set_history', {show_completed: true});
  assert.equal(restored.status, 'SUCCEEDED', JSON.stringify(restored.error));
  assert.equal(restored.output.command.show_completed, true);
  assert.equal(restored.output.tree.rows[0].rendered, true);
  assert.deepEqual(restored.output.tree.rows[0].target, target);
  assert.equal(toast.isConnected, true);
});

function historyToggle(f, tree, {show = false, onToggle, onOpen = () => {}}) {
  let menu, item;
  const clicks = [];
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    menu.remove();
  }};
  f.page.mouse = {click(x, y, options) {
    if (options?.button !== 'right') {
      assert.equal(f.document.elementFromPoint(x, y), item);
      clicks.push('toggle');
      show = !show;
      menu.remove();
      onToggle();
      return;
    }
    clicks.push('open');
    onOpen(show);
    const row = tree.left.querySelectorAll('table')[0];
    if (row) {
      row.classList.add('x-grid-item-selected');
      tree.right.querySelectorAll('table')[0].classList.add('x-grid-item-selected');
    }
    menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
    item = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowCompletedProcesses',
      className: show ? 'x-menu-item-checked' : 'x-menu-item-unchecked'});
    item.rect = {x: 150, y: 30, width: 200, height: 28};
  }};
  return clicks;
}

test('asks to enable completed history before clearing processes', async () => {
  const f = fixture();
  const tree = mounted(f);
  tree.addRecord('1', {Status: 3, CanDeleteProcess: true});
  const clicks = historyToggle(f, tree, {show: false});
  const result = await f.run('clear', {via: 'header', answer: 'yes'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'PROCESSES_PANEL_PRECONDITION');
  assert.equal(result.effect_possible, false);
  assert.match(result.error.message, /"set_history" with show_completed: true/);
  assert.deepEqual(clicks, ['open']);
});

test('history waits for a changing tree before reopening its menu', async () => {
  const f = fixture();
  const tree = mounted(f);
  let reloading = false;
  const counts = [];
  const addCompleted = number => tree.addRecord(String(number), {Status: 3, leaf: true});
  f.onControl(proof => {
    if (!reloading || !Object.hasOwn(proof, 'selected')) return;
    counts.push(tree.flattened.length);
    if (tree.flattened.length === 0) {
      for (let number = 1; number <= 4; number++) addCompleted(number);
    } else if (tree.flattened.length === 4) {
      addCompleted(5);
      reloading = false;
    }
  });
  const clicks = historyToggle(f, tree, {onToggle: () => { reloading = true; },
    onOpen: show => assert.equal(tree.flattened.length, show ? 5 : 0)});
  const result = await f.run('set_history', {show_completed: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(counts, [0, 4]);
  assert.equal(result.output.tree.store_count, 5);
  assert.deepEqual(clicks, ['open', 'toggle', 'open']);
  assert.equal(f.handles(), 0);
});

test('history accepts a masked reload followed by an empty tree when hiding five rows', async () => {
  const f = fixture();
  const tree = mounted(f);
  const completed = Array.from({length: 5}, (_, i) => tree.addRecord(String(i + 1), {Status: 3, leaf: true}));
  let toggled = false;
  let mask;
  let waits = 0;
  tree.store.isLoading = () => Boolean(mask?.isConnected);
  f.onControl(proof => {
    if (toggled && !mask && Object.hasOwn(proof, 'selected')) {
      mask = f.addElement(tree.panel, 'div', {className: 'x-mask'});
    }
  });
  const wait = f.page.waitForTimeout;
  f.page.waitForTimeout = ms => {
    if (mask?.isConnected) waits++;
    mask?.remove();
    return wait(ms);
  };
  const clicks = historyToggle(f, tree, {show: true, onToggle() {
    toggled = true;
    tree.flattened.length = 0;
    for (const {record, locked, normal} of completed) {
      record.data.visible = false;
      locked.remove();
      normal.remove();
    }
  }});
  const result = await f.run('set_history', {show_completed: false});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.tree.store_count, 0);
  assert.equal(result.output.command.show_completed, false);
  assert.deepEqual(clicks, ['open', 'toggle', 'open']);
  assert.equal(waits, 1);
  assert.equal(f.handles(), 0);
});

test('history preserves the toggle effect and refuses verification clicks after ownership loss, foreign dialogs or timeout', async () => {
  for (const change of ['session', 'owner', 'panel', 'dialog', 'deadline']) {
    const f = fixture();
    const tree = mounted(f);
    const clicks = historyToggle(f, tree, {onToggle() {
      if (change === 'deadline') {
        tree.store.isLoading = () => true;
        const wait = f.page.waitForTimeout;
        f.page.waitForTimeout = () => wait(20_000);
        return;
      }
      changeControl(f, proof => Object.hasOwn(proof, 'selected'), () => {
        if (change === 'session') {
          const owner = f.prepReceipt.stepSession;
          owner.nativeSession = owner.connection.Session = {...owner.nativeSession};
        }
        if (change === 'owner') f.prepReceipt.stepSession = {...f.prepReceipt.stepSession};
        if (change === 'panel') {
          tree.panel.remove();
          mounted(f);
        }
        if (change === 'dialog') f.showErrorDialog('Another request');
      });
    }});
    const result = await f.run('set_history', {show_completed: true});
    assert.equal(result.status, 'AMBIGUOUS', change);
    assert.equal(result.effect_possible, true, change);
    assert.deepEqual(clicks, ['open', 'toggle'], change);
    assert.equal(f.handles(), 0, change);
  }
});

test('reads and closes the selected error from its menu alongside two separate error toasts', async () => {
  const f = fixture();
  const tree = mounted(f);
  const message = 'Ошибка JavaScript';
  const group = tree.addRecord('1', {Status: 5, ErrorDetails: message});
  const toast = showProcessErrorToast(f, {tid: 'toast-1', contentTid: 'toast', message});
  const otherToast = showProcessErrorToast(f, {label: 'Process 2', message: 'Другая ошибка'});
  f.components.get(otherToast.id).modal = false;
  otherToast.rect = {x: 700, y: 130, width: 250, height: 90};
  f.addElement(otherToast, 'button', {tid: 'toast;cnt;cnt;cnt;b'});
  let menu, item, box, details, ok;
  f.page.mouse = {click(x, y, options) {
    const hit = f.document.elementFromPoint(x, y);
    if (options?.button === 'right') {
      assert.equal(hit.closest('table'), group.locked);
      group.locked.classList.add('x-grid-item-selected');
      group.normal.classList.add('x-grid-item-selected');
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
      item = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowErrorDetails'});
      item.rect = {x: 150, y: 30, width: 200, height: 28};
    } else if (hit === item) {
      menu.remove();
      box = f.showErrorDialog(message);
      f.addElement(box, 'div', {tid: 'msgbox;p.h;p.t', text: 'Ошибка'});
      details = f.addElement(box, 'button', {tid: 'DetailPanel;btnDetais'});
      ok = f.addElement(box, 'button', {tid: 'msgbox;tlb;ok', text: 'OK'});
      details.rect = {x: 100, y: 200, width: 100, height: 25};
      ok.rect = {x: 240, y: 200, width: 80, height: 25};
    } else if (hit === details) {
      details.classList.add('x-btn-pressed');
      f.addElement(box, 'div', {tid: 'DetailPanel;cmpDetailText', className: 'bg-errdetail-text',
        text: '01.01.2026, 10:00:00,000\nTestError'});
    } else {
      assert.equal(hit, ok);
      box.remove();
    }
  }};
  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  const result = await f.run('error', {target, via: 'menu', details: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(before.output.diagnostics.toasts, [
    {title: 'Ошибка', label: 'Process 1', message, can_navigate: false},
    {title: 'Ошибка', label: 'Process 2', message: 'Другая ошибка', can_navigate: true},
  ]);
  assert.deepEqual(result.output.command.target, target);
  assert.equal(result.output.command.message, message);
  assert.match(result.output.command.copy_text, /TestError/);
  assert.equal(result.output.command.dialog_closed, true);
  assert.equal(box.isConnected, false);
  assert.equal(toast.isConnected, true);
  assert.equal(otherToast.isConnected, true);
});

test('navigates from showing Processes to selecting its scenario node with an error toast visible', async () => {
  const f = fixture();
  const toast = showProcessErrorToast(f, {tid: 'toast-1'});
  const toolbar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnProgress'});
  toolbar.rect = {x: 300, y: 30, width: 40, height: 28};
  const tree = mounted(f);
  tree.panel.remove();
  const node = {data: {}, FGuid: 'node-wanted', FCell: {}};
  let selected = [];
  f.controller.FController.FDiagram = {FNodes: {FCollection: [node]}, FmxGraph: {getSelectionCells: () => selected}};
  const group = tree.addRecord('1', {Status: 5, expanded: false, leaf: false, ModelNode: node.data});
  const expander = f.addElement(group.caption.children[0], 'div', {className: 'x-tree-expander'});
  expander.rect = group.caption.rect;
  const message = 'Ошибка JavaScript';
  let child, errorCell, error;
  let showCompleted = false;
  let rightX = 0;
  f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});
  f.components.get(tree.right.id).getScrollable = () => ({
    getPosition: () => ({x: rightX}), getMaxPosition: () => ({x: 400}), scrollTo: x => { rightX = x; },
  });
  let menu, history, showNode;
  const closeMenu = () => { menu.remove(); };
  const selectRow = () => {
    group.locked.classList.add('x-grid-item-selected');
    group.normal.classList.add('x-grid-item-selected');
  };
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    closeMenu();
  }};
  f.page.mouse = {click(x, y, options) {
    const hit = f.document.elementFromPoint(x, y);
    if (options?.button === 'right') {
      assert.equal(hit.closest('td'), group.numberCell);
      selectRow();
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
      menu.rect = {x: 400, y: 200, width: 180, height: 80};
      history = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowCompletedProcesses',
        className: showCompleted ? 'x-menu-item-checked' : 'x-menu-item-unchecked'});
      history.rect = {x: 400, y: 200, width: 180, height: 28};
      showNode = f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowNodeToProcess'});
      showNode.rect = {x: 400, y: 240, width: 180, height: 28};
    } else if (hit === toolbar) {
      f.document.body.appendChild(tree.panel);
    } else if (hit === history) {
      showCompleted = true;
      closeMenu();
    } else if (hit === expander) {
      group.record.data.expanded = !group.record.data.expanded;
      if (group.record.data.expanded) {
        group.lockedRow.classList.add('x-grid-tree-node-expanded');
        child = tree.addRecord('1.1', {Status: 5, ErrorDetails: message, leaf: true}, {parent: group.record});
        errorCell = child.cell(child.normal, 'ErrorDetails', 260, {className: 'bg-progress-grid-cell-errordetail'});
        group.locked.classList.remove('x-grid-item-selected');
        group.normal.classList.remove('x-grid-item-selected');
      } else {
        group.lockedRow.classList.remove('x-grid-tree-node-expanded');
        child.locked.remove();
        child.normal.remove();
      }
    } else if (errorCell?.contains(hit)) {
      assert.equal(x, errorCell.rect.x + errorCell.rect.width / 2);
      assert.equal(y, errorCell.rect.y + errorCell.rect.height / 2);
      error = openProcessError(f, message);
    } else if (hit === error?.ok) {
      error.box.remove();
    } else if (hit.closest('td') === group.numberCell) {
      selectRow();
      group.numberCell.classList.add('x-grid-item-focused');
    } else {
      assert.equal(hit, showNode);
      selected = [node.FCell];
      closeMenu();
    }
  }};

  const statuses = {};
  const run = async (action, params) => {
    const result = await f.run(action, params);
    statuses[action] = result.status;
    assert.equal(toast.isConnected, true, action);
    return result.output;
  };
  const shown = await run('show');
  const historyOn = await run('set_history', {show_completed: true});
  const target = shown.tree.rows[0].target;
  const expanded = await run('expand', {target});
  const diagnostic = await run('error', {target: expanded.tree.rows[1].target});
  const collapsed = await run('collapse', {target});
  const selection = await run('select', {target});
  const scrolled = await run('scroll', {scroll_x: 120});
  const inspectedMenu = await run('menu', {target});
  const navigation = await run('show_node', {target, via: 'menu'});
  const actions = ['show', 'set_history', 'expand', 'error', 'collapse', 'select', 'scroll', 'menu', 'show_node'];
  assert.deepEqual(statuses, Object.fromEntries(actions.map(action => [action, 'SUCCEEDED'])));
  assert.equal(historyOn.command.show_completed, true);
  assert.equal(expanded.tree.rows[1].rendered, true);
  assert.equal(diagnostic.command.message, message);
  assert.equal(diagnostic.command.dialog_closed, true);
  assert.equal(collapsed.tree.rows[1].rendered, false);
  assert.equal(selection.tree.rows[0].focused, true);
  assert.deepEqual(scrolled.tree.scroll, {left_x: 0, right_x: 120, right_max_x: 400});
  assert.equal(inspectedMenu.command.show_completed, true);
  assert.equal(navigation.command.node_id, node.FGuid);
  assert.equal(navigation.panel.menu_open, false);
});

test('navigation blocks foreign overlays and covered controls, and process mutations block any error toast', async () => {
  const f = fixture();
  const tree = mounted(f);
  const failed = tree.addRecord('1', {Status: 5, ErrorDetails: 'Ошибка JavaScript', CanDeleteProcess: true,
    expanded: false, leaf: false, ModelNode: {}});
  const running = tree.addRecord('2', {CanCancelProcess: true});
  const expand = f.addElement(failed.caption.children[0], 'div', {className: 'x-tree-expander',
    tid: failed.caption.getAttribute('data-tid') + ';TreeExpander'});
  expand.rect = failed.caption.rect;
  const stopCell = running.cell(running.normal, 'ActionStop', 220);
  const stop = f.addElement(stopCell.children[0], 'div', {className: 'bg-icon-stop'});
  stop.rect = stopCell.rect;
  const deleteCell = failed.cell(failed.normal, 'ActionDelete', 230);
  const remove = f.addElement(deleteCell.children[0], 'div', {className: 'bg-icon-delete'});
  remove.rect = deleteCell.rect;
  for (const [column, css, x] of [['Stop', 'bg-icon-stop_all-before', 400], ['Delete', 'bg-icon-delete_all-before', 450]]) {
    f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;colAction' + column, className: css})
      .rect = {x, y: 440, width: 40, height: 28};
  }
  const snapshot = await f.run('inspect');
  const [failedTarget, runningTarget] = snapshot.output.tree.rows.map(row => row.target);
  const toast = showProcessErrorToast(f, {tid: 'toast-1'});
  let gestures = 0;
  f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});
  f.components.get(tree.right.id).getScrollable = () => ({
    getPosition: () => ({x: 0}), getMaxPosition: () => ({x: 400}), scrollTo() { gestures++; },
  });
  f.page.mouse = {click() { gestures++; }};
  f.page.keyboard = {press() { gestures++; }};
  const expectBlocked = async (action, params) => {
    const result = await f.run(action, params);
    assert.equal(result.status, 'NOT_APPLIED', action + ': ' + JSON.stringify(result.error));
    assert.equal(result.effect_possible, false, action);
    assert.equal(gestures, 0, action);
  };
  const expectNavigationBlocked = async ({covered = false} = {}) => {
    await expectBlocked('set_history', {show_completed: true});
    await expectBlocked('expand', {target: failedTarget});
    failed.record.data.expanded = true;
    failed.lockedRow.classList.add('x-grid-tree-node-expanded');
    await expectBlocked('collapse', {target: failedTarget});
    failed.record.data.expanded = false;
    failed.lockedRow.classList.remove('x-grid-tree-node-expanded');
    await expectBlocked('select', {target: failedTarget});
    if (!covered) await expectBlocked('scroll', {scroll_x: 120});
    await expectBlocked('menu', {target: failedTarget});
    await expectBlocked('error', {target: failedTarget, via: 'menu'});
    await expectBlocked('show_node', {target: failedTarget, via: 'menu'});
  };
  for (const showOverlay of [
    () => f.showErrorDialog('Посторонняя ошибка'),
    () => f.addElement(f.document.body, 'div', {className: 'x-window', attrs: {role: 'dialog'}}),
    () => showProcessErrorToast(f, {extraClass: 'x-message-box'}),
    () => showProcessErrorToast(f, {extraClass: 'bg-dialog'}),
    () => showProcessErrorToast(f, {attrs: {'aria-modal': 'true'}}),
    () => showProcessErrorToast(f, {attrs: {role: 'alertdialog'}}),
    () => f.addElement(f.document.body, 'div', {className: 'x-mask-msg', text: 'Подождите'}),
    () => f.addElement(f.document.body, 'div', {className: 'x-menu'}),
  ]) {
    const overlay = showOverlay();
    await expectNavigationBlocked();
    assert.equal(overlay.isConnected, true);
    overlay.remove();
  }
  const component = f.components.get(toast.id);
  for (const modal of [true, 'yes', null]) {
    component.modal = modal;
    await expectNavigationBlocked();
  }
  delete component.modal;
  const originalRect = toast.rect;
  toast.rect = failed.locked.rect;
  await expectNavigationBlocked({covered: true});
  toast.rect = originalRect;

  assert.equal(f.document.elementFromPoint(stop.rect.x + 5, stop.rect.y + 5), stop);
  assert.equal(f.document.elementFromPoint(remove.rect.x + 5, remove.rect.y + 5), remove);
  await expectBlocked('cancel', {target: runningTarget});
  await expectBlocked('cancel', {target: runningTarget, via: 'menu'});
  await expectBlocked('delete', {target: failedTarget});
  await expectBlocked('delete', {target: failedTarget, via: 'menu'});
  for (const via of ['header', 'menu']) {
    await expectBlocked('cancel_all', {via, answer: 'no'});
    await expectBlocked('clear', {via, answer: 'no'});
  }
  assert.equal(toast.isConnected, true);
});

test('binds independently renumbered view paths to the same native record index', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {});
  group.locked.setAttribute('data-recordindex', '0');
  group.normal.setAttribute('data-recordindex', '0');
  tree.store.getAt = index => tree.flattened[index];
  const [progress] = group.normalRow.children;
  progress.setAttribute('data-tid', progress.getAttribute('data-tid').replace('Активация_узлов>', 'Активация_узлов-2>'));
  const snapshot = await f.run('inspect');
  assert.equal(snapshot.status, 'SUCCEEDED', JSON.stringify(snapshot.error));
  assert.equal(snapshot.output.tree.rows[0].rendered, true);
  group.normal.setAttribute('data-recordindex', '1');
  const stale = await f.run('inspect');
  assert.equal(stale.output.tree.rows[0].rendered, false);
});

test('deletes the addressed group only after its waiting descendants are terminal and loaded', async () => {
  const f = fixture();
  const tree = mounted(f);
  const targetGroup = tree.addRecord('1', {Status: 5, CanDeleteProcess: true, ProgressBarCls: 'bg-progress-ptpsError'});
  const child = tree.addRecord('1.1', {Status: 0, StartTime: null, CanCancelProcess: false,
    CanDeleteProcess: false}, {parent: targetGroup.record, render: false});
  const neighbor = tree.addRecord('2', {leaf: true});
  const deleteCell = targetGroup.cell(targetGroup.normal, 'ActionDelete', 230);
  const deleteIcon = f.addElement(deleteCell, 'div', {className: 'bg-icon-delete'});
  deleteIcon.rect = deleteCell.rect;
  let menu, opened = 0, deletes = 0;
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    menu.remove();
  }};
  f.page.mouse = {click(x, y, options) {
    const hit = f.document.elementFromPoint(x, y);
    if (options?.button === 'right') {
      const row = hit.closest('table');
      for (const candidate of [targetGroup, neighbor]) {
        for (const half of [candidate.locked, candidate.normal]) {
          half.classList.remove('x-grid-item-selected');
          if (candidate.locked === row || candidate.normal === row) half.classList.add('x-grid-item-selected');
        }
      }
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
      f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowCompletedProcesses', className: 'x-menu-item-checked'});
      opened++;
      return;
    }
    assert.equal(hit, deleteIcon);
    deletes++;
    tree.root.childNodes.shift();
    tree.flattened.shift();
    targetGroup.locked.remove();
    targetGroup.normal.remove();
    neighbor.locked.setAttribute('data-recordindex', '0');
    neighbor.normal.setAttribute('data-recordindex', '0');
  }};
  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  assert.equal((await f.run('delete', {target})).status, 'NOT_APPLIED');
  Object.assign(child.record.data, {Status: 7, loaded: false});
  assert.equal((await f.run('delete', {target})).status, 'NOT_APPLIED');
  assert.equal(deletes, 0);
  child.record.data.loaded = true;
  const result = await f.run('delete', {target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(opened, 4);
  assert.equal(deletes, 1);
  assert.deepEqual(result.output.tree.rows.map(row => row.target.process_id), ['2']);
  assert.equal(result.output.command.outcomes[0].state, 'removed');
});

test('clear and delete verify an empty tree after history reopens and the result reloads', async () => {
  for (const action of ['clear', 'delete']) {
    const f = fixture();
    const tree = mounted(f);
    const completed = {Status: 3, CanDeleteProcess: true};
    const group = tree.addRecord('1', completed);
    const rows = [group];
    for (let i = 1; i < 5; i++) {
      rows.push(action === 'clear' ? tree.addRecord(String(i + 1), completed)
        : tree.addRecord('1.' + i, {...completed, leaf: true}, {parent: group.record}));
    }
    const header = f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;colActionDelete',
      className: 'bg-icon-delete_all-before'});
    header.rect = {x: 400, y: 440, width: 40, height: 28};
    const deleteCell = group.cell(group.normal, 'ActionDelete', 230);
    const remove = f.addElement(deleteCell, 'div', {className: 'bg-icon-delete'});
    remove.rect = deleteCell.rect;

    let menu, dialog;
    let loading = false;
    let resultWaits = 0;
    let opened = 0;
    const clicks = [];
    tree.store.isLoading = () => loading;
    const wait = f.page.waitForTimeout;
    f.page.waitForTimeout = ms => {
      if (loading) resultWaits++;
      loading = false;
      return wait(ms);
    };
    f.page.keyboard = {press(key) {
      assert.equal(key, 'Escape');
      menu.remove();
      if (opened === 2) loading = true;
    }};
    f.page.mouse = {click(x, y, options) {
      const hit = f.document.elementFromPoint(x, y);
      if (options?.button === 'right') {
        opened++;
        assert.equal(tree.flattened.length, opened === 1 ? 5 : 0);
        if (opened === 1) {
          group.locked.classList.add('x-grid-item-selected');
          group.normal.classList.add('x-grid-item-selected');
        }
        menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
        f.addElement(menu, 'button', {tid: 'mnContextMenu;mniShowCompletedProcesses', className: 'x-menu-item-checked'});
        clicks.push('open');
        return;
      }
      if (hit === header) {
        assert.equal(action, 'clear');
        dialog = showProcessQuestion(f, 'Очистить описания завершенных процессов?', 'msgbox');
        clicks.push('clear');
        return;
      }
      if (action === 'clear') {
        assert.equal(hit, dialog.yesButton);
        dialog.dialog.remove();
        dialog.mask.remove();
        clicks.push('yes');
      } else {
        assert.equal(hit, remove);
        clicks.push('delete');
      }
      for (const {locked, normal} of rows) {
        locked.remove();
        normal.remove();
      }
      tree.root.childNodes.length = 0;
      tree.flattened.length = 0;
    }};
    const before = await f.run('inspect');
    assert.equal(before.output.tree.store_count, 5);
    const result = await f.run(action, action === 'clear' ? {via: 'header', answer: 'yes'}
      : {target: before.output.tree.rows[0].target});
    assert.equal(result.status, 'SUCCEEDED', action + ' ' + JSON.stringify(result.error));
    assert.equal(result.output.tree.store_count, 0, action);
    assert.deepEqual(result.output.command.outcomes.map(outcome => outcome.state),
      Array(action === 'clear' ? 5 : 1).fill('removed'), action);
    assert.deepEqual(clicks, action === 'clear' ? ['open', 'clear', 'yes', 'open'] : ['open', 'delete', 'open']);
    assert.equal(resultWaits, 1, action);
    assert.equal(f.handles(), 0, action);
  }
});

test('selects and expands an existing row after pin changes the grid tids', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {expanded: false, leaf: false});
  const pin = f.addElement(tree.panel, 'button', {tid: 'ConsoleForm;btnUnpin'});
  const expand = f.addElement(group.caption.children[0], 'div', {className: 'x-tree-expander'});
  expand.rect = group.caption.rect;
  pin.rect = {x: 150, y: 30, width: 40, height: 28};
  const clicks = [];
  f.page.mouse = {click(x, y) {
    const hit = f.document.elementFromPoint(x, y);
    if (hit === pin) {
      clicks.push('pin');
      for (const element of [tree.panel, tree.form, tree.left, tree.right]) {
        element.setAttribute('data-tid', 'MF;' + element.getAttribute('data-tid'));
      }
    } else if (group.numberCell.contains(hit)) {
      clicks.push('select');
      group.locked.classList.add('x-grid-item-selected');
      group.normal.classList.add('x-grid-item-selected');
      f.document.activeElement = group.numberCell;
    } else {
      assert.equal(hit, expand);
      clicks.push('expand');
      group.record.data.expanded = true;
      group.lockedRow.classList.add('x-grid-tree-node-expanded');
      tree.addRecord('1.1', {leaf: true}, {parent: group.record});
    }
  }};
  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  assert.equal((await f.run('pin')).status, 'SUCCEEDED');
  const selected = await f.run('select', {target});
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
  assert.equal(selected.output.tree.rows[0].path, before.output.tree.rows[0].path);
  const expanded = await f.run('expand', {target});
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded.error));
  assert.equal(expanded.output.tree.rows[1].rendered, true);
  assert.deepEqual(clicks, ['pin', 'select', 'expand']);
});

test('pinned selection moves focus between sides using the progress cell on the right', async () => {
  const f = fixture();
  const tree = mounted(f, 'MF;ConsoleForm');
  const group = tree.addRecord('1', {});
  const progress = group.normal.querySelectorAll('td')[0];
  const percent = group.cell(group.normal, 'Percent', 120, {text: '50'});
  group.locked.classList.add('x-grid-item-selected');
  group.normal.classList.add('x-grid-item-selected');
  percent.classList.add('x-grid-item-focused');
  const clicks = [];
  f.page.mouse = {click(x, y) {
    const cell = f.document.elementFromPoint(x, y).closest('td');
    clicks.push(cell);
    // The pinned view ignores the first right column while the left column owns focus.
    if (cell === percent && group.numberCell.classList.contains('x-grid-item-focused')) return;
    for (const element of [group.numberCell, percent, progress]) element.classList.remove('x-grid-item-focused');
    cell.classList.add('x-grid-item-focused');
  }};
  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  for (const [side, effect] of [['left', true], ['left', false], ['right', true], ['right', false]]) {
    const result = await f.run('select', {target, side});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.effect_possible, effect, side);
    const [row] = result.output.tree.rows;
    assert.equal(row.focused_left, side === 'left');
    assert.equal(row.focused_right, side === 'right');
    assert.equal(row.focused, true);
  }
  assert.deepEqual(clicks, [group.numberCell, progress]);
});

test('horizontal scroll waits for right cells before select and menu use the first hittable passive cell', async () => {
  const f = fixture();
  const tree = mounted(f, 'MF;ConsoleForm');
  const group = tree.addRecord('1', {});
  const percent = group.cell(group.normal, 'Percent', 120);
  const progress = group.normal.querySelectorAll('td')[0];
  const start = group.cell(group.normal, 'ProgressStart', 210);
  for (const [i, name] of ['ActionStop', 'ActionDelete', 'ErrorDetails'].entries()) {
    group.cell(group.normal, name, 310 + i * 90);
  }
  const container = f.addElement(tree.right, 'div', {className: 'x-grid-item-container'});
  container.rect = tree.right.rect;
  container.appendChild(group.normal);
  let scrollWaits = 0;
  let computedOnly = false;
  const disableRows = () => {
    scrollWaits = 3;
    if (!computedOnly) container.style.pointerEvents = 'none';
  };
  const getStyle = f.globals.getComputedStyle;
  f.globals.getComputedStyle = el => ({...getStyle(el),
    pointerEvents: el === container && computedOnly && scrollWaits ? 'none' : 'auto'});
  const wait = f.page.waitForTimeout;
  f.page.waitForTimeout = ms => {
    if (scrollWaits && --scrollWaits === 0) delete container.style.pointerEvents;
    return wait(ms);
  };
  const elementFromPoint = f.document.elementFromPoint.bind(f.document);
  let scrollX = 0;
  f.components.get(tree.right.id).getScrollable = () => ({getPosition: () => ({x: scrollX}),
    getMaxPosition: () => ({x: 80}), scrollTo: x => { scrollX = x; disableRows(); }});
  f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});
  f.document.elementFromPoint = (x, y) => {
    const hit = elementFromPoint(x, y);
    return (scrollWaits && container.contains(hit) || scrollX && percent.contains(hit)
      || scrollX === 12 && progress.contains(hit)) ? tree.right : hit;
  };
  const clicks = [];
  let menu;
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    menu.remove();
  }};
  f.page.mouse = {click(x, y, options) {
    const cell = f.document.elementFromPoint(x, y).closest('td');
    clicks.push([options?.button ?? 'left', cell]);
    assert.equal(cell, scrollX === 12 ? start : progress);
    group.locked.classList.add('x-grid-item-selected');
    group.normal.classList.add('x-grid-item-selected');
    f.document.activeElement = cell;
    if (options?.button === 'right') {
      menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
    }
  }};
  const before = await f.run('inspect');
  const params = {target: before.output.tree.rows[0].target, side: 'right'};
  for (const scroll_x of [1, 12, 12]) {
    computedOnly = scroll_x === 12;
    const alreadyThere = scroll_x === scrollX;
    if (alreadyThere) disableRows();
    const scrolled = await f.run('scroll', {scroll_x});
    assert.equal(scrolled.status, 'SUCCEEDED', JSON.stringify(scrolled.error));
    assert.equal(scrolled.effect_possible, !alreadyThere);
    assert.equal(scrollWaits, 0, 'right rows must be interactive at return');
    f.document.activeElement = f.document.body;
    const selected = await f.run('select', params);
    assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
    assert.equal(selected.output.tree.rows[0].focused_right, true);
    assert.equal((await f.run('menu', params)).status, 'SUCCEEDED');
  }
  assert.deepEqual(clicks, [['left', progress], ['right', progress], ['left', start], ['right', start],
    ['left', start], ['right', start]]);
});

test('horizontal scroll waits for a delayed ExtJS scroll event and keeps the right menu usable', async () => {
  const f = fixture();
  const tree = mounted(f, 'MF;ConsoleForm');
  const group = tree.addRecord('1', {});
  const container = f.addElement(tree.right, 'div', {className: 'x-grid-item-container'});
  container.rect = tree.right.rect;
  container.appendChild(group.normal);
  let rightX = 0;
  const scroller = {getPosition: () => ({x: rightX}), getMaxPosition: () => ({x: 80}),
    isScrolling: false, scrollTo: x => { rightX = x; }};
  f.components.get(tree.right.id).getScrollable = () => scroller;
  f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});

  let elapsed = 0;
  const wait = f.page.waitForTimeout;
  f.page.waitForTimeout = ms => {
    elapsed += ms;
    // The browser delivers scroll at 20 ms, then ExtJS delivers scrollend at 105 ms.
    scroller.isScrolling = elapsed >= 20 && elapsed < 105;
    container.style.pointerEvents = scroller.isScrolling ? 'none' : '';
    return wait(ms);
  };
  const elementFromPoint = f.document.elementFromPoint.bind(f.document);
  f.document.elementFromPoint = (x, y) => {
    const hit = elementFromPoint(x, y);
    return scroller.isScrolling && container.contains(hit) ? tree.right : hit;
  };
  let menu;
  f.page.mouse = {click(x, y, {button}) {
    assert.equal(button, 'right');
    assert.ok(group.normal.contains(f.document.elementFromPoint(x, y)));
    group.locked.classList.add('x-grid-item-selected');
    group.normal.classList.add('x-grid-item-selected');
    menu = f.addElement(f.document.body, 'div', {tid: 'mnContextMenu', className: 'x-menu'});
  }};
  f.page.keyboard = {press(key) {
    assert.equal(key, 'Escape');
    menu.remove();
  }};

  const before = await f.run('inspect');
  const target = before.output.tree.rows[0].target;
  const scrolled = await f.run('scroll', {scroll_x: 1});
  assert.equal(scrolled.status, 'SUCCEEDED', JSON.stringify(scrolled.error));
  assert.ok(elapsed >= 105, 'scroll must wait for ExtJS scrollend');
  assert.ok(elapsed >= 105 + 80, 'the quiet window must restart after the scroll event');
  const opened = await f.run('menu', {target, side: 'right'});
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
});

test('scroll waits for isScrolling at the requested position even when pointer events are enabled', async () => {
  for (const scrollEnds of [true, false]) {
    const f = fixture();
    const tree = mounted(f);
    f.addElement(tree.right, 'div', {className: 'x-grid-item-container'});
    const scroller = {getPosition: () => ({x: 12}), getMaxPosition: () => ({x: 80}),
      isScrolling: true, scrollTo() { assert.fail('already at the requested position'); }};
    f.components.get(tree.right.id).getScrollable = () => scroller;
    f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});
    let waits = 0;
    const wait = f.page.waitForTimeout;
    f.page.waitForTimeout = ms => {
      waits++;
      if (scrollEnds) scroller.isScrolling = false;
      return wait(ms);
    };

    const result = await f.run('scroll', {scroll_x: 12});
    assert.equal(result.status, scrollEnds ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result.error));
    assert.equal(result.effect_possible, false);
    if (scrollEnds) {
      assert.equal(waits, 1, 'one idle reading is sufficient when no scroll was requested');
    } else {
      assert.equal(result.error.code, 'PROCESSES_PANEL_UNCONFIRMED');
    }
  }
});

test('scroll is ambiguous when the right row container remains non-interactive until the deadline', async () => {
  for (const initialX of [0, 12]) {
    const f = fixture();
    const tree = mounted(f);
    const container = f.addElement(tree.right, 'div', {className: 'x-grid-item-container'});
    container.style.pointerEvents = 'none';
    let rightX = initialX;
    f.components.get(tree.left.id).getScrollable = () => ({getPosition: () => ({x: 0})});
    f.components.get(tree.right.id).getScrollable = () => ({getPosition: () => ({x: rightX}),
      getMaxPosition: () => ({x: 80}), scrollTo: x => { rightX = x; }});
    const result = await f.run('scroll', {scroll_x: 12});
    assert.equal(result.status, 'AMBIGUOUS', 'initial position: ' + initialX);
    assert.equal(result.error.code, 'PROCESSES_PANEL_UNCONFIRMED');
    assert.equal(result.effect_possible, initialX !== 12);
  }
});

for (const side of ['left', 'right']) {
  test('select reports a focused cell in the ' + side + ' view without DOM focus on the row', async () => {
    const f = fixture();
    const tree = mounted(f);
    const group = tree.addRecord('1', {});
    const percent = group.cell(group.normal, 'Percent', 120, {text: '50'});
    if (side === 'right') {
      // Percent remains a fallback when the only other passive cell is covered.
      f.addElement(f.document.body, 'div').rect = group.normal.querySelectorAll('td')[0].rect;
    }
    const cell = side === 'left' ? group.numberCell : percent;
    f.document.activeElement = f.document.body;
    let clicks = 0;
    f.page.mouse = {click(x, y) {
      assert.equal(f.document.elementFromPoint(x, y).closest('td'), cell);
      clicks++;
      group.locked.classList.add('x-grid-item-selected');
      group.normal.classList.add('x-grid-item-selected');
      cell.classList.add('x-grid-item-focused');
    }};
    const before = await f.run('inspect');
    assert.equal(before.output.tree.rows[0].focused, false);
    const result = await f.run('select', {target: before.output.tree.rows[0].target, side});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    const [row] = result.output.tree.rows;
    assert.equal(row.selected_left, true);
    assert.equal(row.selected_right, true);
    assert.equal(row.focused, true, side);
    assert.equal(f.document.activeElement, f.document.body);
    assert.equal(clicks, 1);
  });
}

test('right-side selection refuses a row with no safe selection cell', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {CanCancelProcess: true});
  // Keep the Progress cell for native row binding but cover its hit point.
  const cover = f.addElement(f.document.body, 'div');
  cover.rect = {x: 20, y: group.normalRow.rect.y, width: 80, height: 20};
  const stop = group.cell(group.normal, 'ActionStop', 450, {className: 'bg-icon-stop'});
  let clicks = 0;
  f.page.mouse = {click(x, y) {
    if (f.document.elementFromPoint(x, y) === stop) group.record.data.Status = 4;
    clicks++;
  }};
  const before = await f.run('inspect');
  for (const action of ['select', 'menu']) {
    const result = await f.run(action, {target: before.output.tree.rows[0].target, side: 'right'});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(clicks, 0);
    assert.equal(group.record.data.Status, 1);
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture(options) {
  const f = createStudioFixture({readOnly: true, ...options});
  let elapsed = 0;
  let id = 0;
  const clock = class extends Date { static now() { return Date.now() + elapsed; } };
  f.globals.Date = clock;
  f.page.evaluate = async expression => structuredClone(await runInNewContext(expression, f.globals));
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
  return {...f, run};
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
      const row = f.addElement(grid, 'table', {className: 'x-grid-item',
        attrs: {'data-recordid': record.internalId, 'data-boundview': grid.id, 'data-recordindex': flattened.length - 1}});
      row.rect = {x: 10, y: y + 32 * flattened.length, width: 950, height: 28};
      return row;
    };
    const locked = table(left, 100);
    const normal = table(right, 500);
    const cell = (row, name, x, options = {}) => {
      const el = f.addElement(row, 'td', {tid: base + ';col' + name + path, ...options});
      el.rect = {x, y: row.rect.y, width: 80, height: 20};
      return el;
    };
    cell(locked, 'Id', 20, {text: number});
    const caption = cell(locked, 'Process', 130, {text: record.data.text});
    cell(normal, 'Progress', 20, {className: record.data.ProgressBarCls});
    return {record, locked, normal, caption, cell, path};
  };
  return {panel, form, left, right, root, store, addRecord, flattened};
}

function showProcessErrorToast(f, {tid = 'toast', contentTid = tid, label = 'Process 1', message = 'Ошибка JavaScript'} = {}) {
  const toast = f.addElement(f.document.body, 'div', {tid,
    className: 'x-window bg-notify-msg-color-error', ext: {$className: 'Ext.window.Toast', modal: false}});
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

test('shows the panel with a numbered error toast visible, then verifies pin and unpin', async () => {
  const f = fixture();
  const toolbar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnProgress'});
  const toast = showProcessErrorToast(f, {tid: 'toast-1'});
  let current;
  const setPanel = tid => {
    current?.panel.remove();
    current = tid ? mounted(f, tid) : null;
    if (!current) return;
    f.addElement(current.panel, 'button', {tid: tid + (tid === 'ConsoleForm' ? ';btnUnpin' : ';btnPin')})
      .rect = {x: 150, y: 30, width: 40, height: 28};
  };
  toolbar.rect = {x: 300, y: 30, width: 40, height: 28};
  f.page.mouse = {click(x, y) {
    const tid = f.document.elementFromPoint(x, y).getAttribute('data-tid');
    if (tid === toolbar.getAttribute('data-tid')) setPanel(current ? null : 'ConsoleForm');
    if (tid === 'ConsoleForm;btnUnpin') setPanel('MF;ConsoleForm');
    if (tid === 'MF;ConsoleForm;btnPin') setPanel(null);
  }};
  for (const [action, tid] of [['show', 'ConsoleForm'], ['pin', 'MF;ConsoleForm'], ['unpin', null]]) {
    const result = await f.run(action);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.panel.tid, tid);
    if (action === 'show') {
      assert.equal(toast.isConnected, true);
      toast.remove();
    }
  }
});

test('expands one identified group and verifies a rendered child in both halves', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {expanded: false, leaf: false});
  const expand = f.addElement(group.caption, 'div', {className: 'x-tree-expander',
    tid: group.caption.getAttribute('data-tid') + ';TreeExpander'});
  expand.rect = group.caption.rect;
  f.page.mouse = {click(x, y) {
    assert.equal(f.document.elementFromPoint(x, y), expand);
    group.record.data.expanded = true;
    group.locked.classList.add('x-grid-tree-node-expanded');
    tree.addRecord('1.1', {leaf: true}, {parent: group.record});
  }};
  const before = await f.run('inspect');
  const result = await f.run('expand', {target: before.output.tree.rows[0].target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.tree.rows[0].expanded, true);
  assert.equal(result.output.tree.rows[1].rendered, true);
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

function massFixture(onQuestion = () => {}) {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {CanCancelProcess: true});
  const header = f.addElement(tree.form, 'div', {tid: 'ConsoleForm;ProgressForm;colActionStop'});
  const icon = f.addElement(header, 'div', {className: 'bg-icon-stop_all-before'});
  header.rect = icon.rect = {x: 400, y: 440, width: 40, height: 28};
  const clicks = [];
  let dialog;
  let no;
  f.page.mouse = {click(x, y) {
    const hit = f.document.elementFromPoint(x, y);
    clicks.push(hit.getAttribute('data-tid') ?? hit.className);
    if (hit === icon) {
      dialog = f.showCloseConfirm(null, {message: 'Отменить выполнение всех процессов?'});
      const title = f.addElement(dialog.dialog, 'div', {tid: 'msgbox;p.h;p.t', text: 'Loginom 7.4.2'});
      no = f.addElement(dialog.dialog, 'button', {tid: 'msgbox;tlb;no', text: 'Нет'});
      title.rect = {x: 50, y: 300, width: 100, height: 25};
      no.rect = {x: 150, y: 370, width: 60, height: 24};
      onQuestion(tree);
    }
    if (hit === no) {
      dialog.dialog.remove();
      dialog.mask.remove();
    }
  }};
  return {...f, group, clicks};
}

test('mass cancel verifies the visible question before answering No and leaves the active run alone', async () => {
  const f = massFixture();
  const result = await f.run('cancel_all', {via: 'header', answer: 'no'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(f.clicks, ['bg-icon-stop_all-before', 'msgbox;tlb;no']);
  assert.equal(f.group.record.data.Status, 1);
  assert.equal(result.output.command.answer, 'no');
});

test('declines the bulk question when a new root starts before the Yes click', async () => {
  const f = massFixture(tree => tree.addRecord('2', {CanCancelProcess: true}));
  const result = await f.run('cancel_all', {via: 'header', answer: 'yes'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.clicks, ['bg-icon-stop_all-before', 'msgbox;tlb;no']);
  assert.equal(f.group.record.data.Status, 1);
});

function mountProcessError(message, rawDetails) {
  const f = fixture();
  const tree = mounted(f, 'MF;ConsoleForm');
  const group = tree.addRecord('1', {Status: 5, ErrorDetails: message,
    ProgressBarCls: 'bg-progress-ptpsError', ExceptionInfo: {Message: message, ExceptionClass: 'TestError'}});
  const errorCell = group.cell(group.normal, 'ErrorDetails', 260,
    {text: message, className: 'bg-progress-grid-cell-errordetail'});
  showProcessErrorToast(f, {message});
  let box, details, ok;
  f.page.mouse = {click(x, y) {
    const hit = f.document.elementFromPoint(x, y);
    if (hit === errorCell) {
      box = f.showErrorDialog(message);
      f.addElement(box, 'div', {tid: 'msgbox;p.h;p.t', text: 'Ошибка'});
      details = f.addElement(box, 'button', {tid: 'DetailPanel;btnDetais'});
      ok = f.addElement(box, 'button', {tid: 'msgbox;tlb;ok', text: 'OK'});
      details.rect = {x: 100, y: 200, width: 100, height: 25};
      ok.rect = {x: 240, y: 200, width: 80, height: 25};
    } else if (hit === details) {
      details.classList.add('x-btn-pressed');
      f.addElement(box, 'div', {tid: 'DetailPanel;cmpDetailText', className: 'bg-errdetail-text',
        text: rawDetails});
    } else if (hit === ok) {
      box.remove();
    }
  }};
  return {f, dialog: () => box};
}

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

async function assertQuotedPathRedacted(filename, reason) {
  const path = ['', 'fixture', filename].join('/');
  const message = `Read '${path}'${reason}`;
  const cleaned = `Read '[redacted-path]'${reason}`;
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

test('redacts the full quoted path with an apostrophe and colon in its name', async () => {
  await assertQuotedPathRedacted("Owner's log: April.xlsx", ': access denied');
});

test('preserves the diagnostic suffix containing a slash after a quoted path', async () => {
  await assertQuotedPathRedacted('April.xlsx', ' (disk I/O): access denied');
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
  const label = f.addElement(child.caption, 'div', {tid: child.caption.getAttribute('data-tid') + ';TreeText'});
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

test('reads and closes the selected error from its menu alongside two separate error toasts', async () => {
  const f = fixture();
  const tree = mounted(f);
  const message = 'Ошибка JavaScript';
  const group = tree.addRecord('1', {Status: 5, ErrorDetails: message});
  const toast = showProcessErrorToast(f, {tid: 'toast-1', contentTid: 'toast', message});
  const otherToast = showProcessErrorToast(f, {label: 'Process 2', message: 'Другая ошибка'});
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

test('history and diagnostics keep blocking other overlays and targets covered by the error toast', async () => {
  const f = fixture();
  const tree = mounted(f);
  const failed = tree.addRecord('1', {Status: 5, ErrorDetails: 'Ошибка JavaScript', CanDeleteProcess: true});
  const running = tree.addRecord('2', {CanCancelProcess: true});
  const stop = running.cell(running.normal, 'ActionStop', 220, {className: 'bg-icon-stop'});
  const remove = failed.cell(failed.normal, 'ActionDelete', 230, {className: 'bg-icon-delete'});
  const snapshot = await f.run('inspect');
  const [failedTarget, runningTarget] = snapshot.output.tree.rows.map(row => row.target);
  const toast = showProcessErrorToast(f, {tid: 'toast-1'});
  let gestures = 0;
  f.page.mouse = {click() { gestures++; }};
  f.page.keyboard = {press() { gestures++; }};
  const expectBlocked = async (action, params) => {
    const result = await f.run(action, params);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(gestures, 0);
  };
  const expectMenuBlocked = async () => {
    await expectBlocked('set_history', {show_completed: true});
    await expectBlocked('error', {target: failedTarget, via: 'menu'});
  };
  for (const showOverlay of [
    () => f.showErrorDialog('Посторонняя ошибка'),
    () => f.addElement(f.document.body, 'div', {className: 'x-window', attrs: {role: 'dialog'}}),
    () => f.addElement(f.document.body, 'div', {className: 'x-mask-msg', text: 'Подождите'}),
  ]) {
    const overlay = showOverlay();
    await expectMenuBlocked();
    assert.equal(overlay.isConnected, true);
    overlay.remove();
  }
  const component = f.components.get(toast.id);
  component.modal = true;
  await expectMenuBlocked();
  component.modal = false;
  const originalRect = toast.rect;
  toast.rect = failed.locked.rect;
  await expectMenuBlocked();
  toast.rect = originalRect;

  assert.equal(f.document.elementFromPoint(stop.rect.x + 5, stop.rect.y + 5), stop);
  assert.equal(f.document.elementFromPoint(remove.rect.x + 5, remove.rect.y + 5), remove);
  await expectBlocked('cancel', {target: runningTarget});
  await expectBlocked('cancel', {target: runningTarget, via: 'menu'});
  await expectBlocked('delete', {target: failedTarget});
  assert.equal(toast.isConnected, true);
});

test('binds independently renumbered view paths to the same native record index', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {});
  group.locked.setAttribute('data-recordindex', '0');
  group.normal.setAttribute('data-recordindex', '0');
  tree.store.getAt = index => tree.flattened[index];
  const [progress] = group.normal.children;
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

test('right-side selection refuses a row with no safe selection cell', async () => {
  const f = fixture();
  const tree = mounted(f);
  const group = tree.addRecord('1', {CanCancelProcess: true});
  const stop = group.cell(group.normal, 'ActionStop', 450, {className: 'bg-icon-stop'});
  let clicks = 0;
  f.page.mouse = {click(x, y) {
    if (f.document.elementFromPoint(x, y) === stop) group.record.data.Status = 4;
    clicks++;
  }};
  const before = await f.run('inspect');
  const result = await f.run('select', {target: before.output.tree.rows[0].target, side: 'right'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(clicks, 0);
  assert.equal(group.record.data.Status, 1);
});

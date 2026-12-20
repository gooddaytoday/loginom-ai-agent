import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const prefix = 'MF;TF-2;SchedulerForm';
const ownGuid = '{6F6F1F1E-AA11-4033-9856-000000000001}';
const otherGuid = '{6F6F1F1E-AA11-4033-9856-000000000002}';

function job(Guid, UserName = 'analyst') {
  return {data: {Guid, UserName, Caption: 'Same label', leaf: true, Enabled: false,
    PackageFileName: '/analyst/example.lgp', NodeKey: '', NodeGuid: '', NodeName: '',
    LastStartTime: new Date(0), NextStartTime: new Date(NaN), Missing: false}};
}

function scheduler(records, {loaded = true, packagePath = null} = {}) {
  const fixture = createStudioFixture({packagePath});
  const {addElement, document, main, card, makeStore, tab} = fixture;
  const panel = addElement(document.body, 'div', {tid: prefix,
    ext: {$className: 'bg.app.scheduler.view.SchedulerForm'}});
  const schedulerCard = {el: {dom: panel}};
  const root = {isRoot: () => true, childNodes: records, data: {loaded, expanded: false}};
  const selected = [];
  const store = {...makeStore([]), getRoot: () => root};
  const tree = addElement(panel, 'div', {tid: prefix + ';trpJobs', ext: {
    $className: 'Ext.tree.Panel', getStore: () => store,
    getSelectionModel: () => ({getSelection: () => selected}),
  }});
  const tabButton = addElement(document.body, 'button', {tid: 'MF;Workspace;t.br;tb-2'});
  Object.assign(schedulerCard, {tab: {el: {dom: tabButton}}});
  function activateScheduler() {
    tab.classList.remove('x-tab-active');
    tabButton.classList.add('x-tab-active');
    main.Items.Workspace.getActiveTab = () => schedulerCard;
  }
  activateScheduler();
  tab.click = () => {
    tabButton.classList.remove('x-tab-active');
    tab.classList.add('x-tab-active');
    main.Items.Workspace.getActiveTab = () => card;
  };
  return {...fixture, panel, root, selected, store, tree, activateScheduler};
}

async function run(fixture, command = 'list', params = {}) {
  const op = findStudioOp('dock_scheduler_jobs');
  assert.ok(op?.enabled({userProfile: true}));
  assert.equal(op.mutates_package, false);
  const {browserTask} = op.prepare({
    operation_id: 'jobs-1', document_id: 'doc-1', workflow_id: 'wf-1', command, ...params,
  }, fixture.workspaceContext);
  const code = op.browserCode({...browserTask, operationId: 'jobs-1', deadline: Date.now() + 1200});
  const receipt = await Function('page', 'return ' + code)(fixture.page);
  op.validateReceipt({parameters: browserTask.parameters, checkpoint: browserTask}, receipt);
  return receipt;
}

test('reads distinct task addresses in a collapsed, loaded tree', async () => {
  const {output, status} = await run(scheduler([job(ownGuid), job(otherGuid, 'other')]));
  assert.equal(status, 'SUCCEEDED');
  assert.equal(output.complete, true);
  assert.equal(output.expanded, false);
  assert.deepEqual(output.items.map(({guid, user_name}) => [guid, user_name]),
    [[ownGuid, 'analyst'], [otherGuid, 'other']]);
  assert.equal(output.items[0].last_start_time, null);
  assert.equal(output.items[0].next_start_time, null);
});

test('opens the scheduler through the toolbar and reports an unavailable entry separately', async () => {
  const fixture = scheduler([job(ownGuid)]);
  fixture.tab.click();
  const unavailable = await run(fixture, 'open');
  assert.equal(unavailable.status, 'NOT_APPLIED');
  assert.equal(unavailable.error.code, 'SCHEDULER_ENTRY_UNAVAILABLE');
  const button = fixture.addElement(fixture.document.body, 'button', {
    tid: 'MF;cntMain;tlbMainToolbar;btnScheduler', ext: {}, text: 'Планировщик',
  });
  button.rect = {x: 400, y: 30, width: 120, height: 28};
  fixture.page.mouse = {click: async () => fixture.activateScheduler()};
  const opened = await run(fixture, 'open');
  assert.equal(opened.status, 'SUCCEEDED');
  assert.equal(opened.output.items[0].guid, ownGuid);
});

test('refuses to infer absence from an unloaded group', async () => {
  const outcome = await run(scheduler([], {loaded: false}));
  assert.equal(outcome.status, 'NOT_APPLIED');
  assert.equal(outcome.effect_possible, false);
  assert.match(outcome.error.message, /unloaded scheduler branch/);
});

function bindRows(fixture) {
  const rows = new Map();
  const component = fixture.components.get(fixture.tree.id);
  component.getView = () => ({
    getNode: record => rows.get(record),
    getRecord: row => [...rows].find(([, el]) => el === row)?.[0],
  });
  component.getSelectionModel = () => ({
    select(records) {
      fixture.selected.splice(0, fixture.selected.length, ...records);
      for (const [record, row] of rows) {
        row.className = records.includes(record) ? 'x-grid-item-selected' : '';
      }
    },
    getSelection: () => fixture.selected,
  });
  return record => {
    const row = fixture.addElement(fixture.tree, 'div');
    row.rect = {x: 150, y: 30 + 35 * rows.size, width: 120, height: 28};
    rows.set(record, row);
  };
}

test('selects by owner and GUID and refuses foreign changes before selecting', async () => {
  const own = job(ownGuid);
  const other = job(otherGuid, 'other');
  const fixture = scheduler([own, other]);
  [own, other].forEach(bindRows(fixture));
  const result = await run(fixture, 'select', {jobs: [{user_name: 'analyst', guid: ownGuid}]});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.selection, [{user_name: 'analyst', guid: ownGuid}]);
  const refusal = await run(fixture, 'disable', {jobs: [{user_name: 'other', guid: otherGuid}]});
  assert.equal(refusal.status, 'NOT_APPLIED');
  assert.equal(refusal.error.code, 'SCHEDULER_ADDRESS_REFUSED');
  assert.deepEqual(fixture.selected, [own]);
});

function mockEditor(fixture, onApply, overrides = {}, buttonName = 'Add') {
  const {addElement, document, panel} = fixture;
  const clickAt = (button, action) => {
    button.rect = {x: 700, y: 30, width: 120, height: 28};
    button.click = action;
  };
  const button = addElement(panel, 'button', {tid: prefix + ';btn' + buttonName, ext: {}});
  const opened = [];
  let applied = 0;
  clickAt(button, () => {
    const win = 'MF;ModalWindow_JobEditor';
    const j = win + ';JobEditor';
    const modal = addElement(document.body, 'div', {tid: win, className: 'x-window', ext: {
      $className: 'bg.ext.view.ModalWindow', modal: true,
    }});
    const editor = addElement(modal, 'div', {tid: j, ext: {$className: 'bg.app.scheduler.view.JobEditor'}});
    const tabs = [
      ['t.br;tb', {cbxPackageFileName: '', edtNodeKey: '', edtCaption: '', edtDescription: '', chkEnabled: true}],
      ['tabTriggers', {edtStartTime: null, edtEndTime: null, chkRepeat: true, chkStartIfMissedSchedule: false,
        edtPeriodCount: 1, cbbPeriodType: 5, chkStartOnServerStartup: false}],
      ['t.br;tb-1', {}],
      ['t.br;tb-2', {chkSkipOverlappedExecution: false, chkTeach: false, chkSavePackage: false, chkStopTimeout: false,
        edtStopTimeoutCount: 1, cbbStopTimeoutUnit: 4, edtHistoryCount: 1000, cbxDeactivateUpstreamOnCompletion: 0}],
      ['tabSchedule', {}], ['pnlTriggers;t.br;tb', {}], ['tabStartOnServerStartup', {}],
    ];
    for (const [tab, fields] of tabs) {
      const control = addElement(editor, 'button', {tid: j + ';' + tab, ext: {}});
      clickAt(control, () => opened.push(tab));
      // Distinct positions keep hit testing independent of markup order.
      control.rect.y += (opened.length + tabs.findIndex(([id]) => id === tab) + 1) * 35;
      for (const [name, value] of Object.entries(fields)) {
        const cmp = {value: overrides[name] ?? value, getValue() { return this.value; }, setValue(value) { this.value = value; }, isValid: () => true};
        addElement(editor, 'input', {tid: j + ';' + name, ext: cmp});
      }
    }
    for (const grid of ['grdVariables', 'grdStartAfterJobs']) {
      addElement(editor, 'div', {tid: j + ';' + grid, ext: {getStore: () => fixture.makeStore([])}});
    }
    clickAt(addElement(modal, 'button', {tid: win + ';btnApply', ext: {}}), () => { applied++; onApply?.(modal); });
    const cancel = addElement(modal, 'button', {tid: win + ';btnCancel', ext: {}});
    clickAt(cancel, () => modal.remove());
    cancel.rect.y += 400;
  });
  return {opened, applied: () => applied};
}

test('can cancel a new task after reading all four editor tabs without applying it', async () => {
  const fixture = scheduler([job(ownGuid)]);
  const editor = mockEditor(fixture);
  const result = await run(fixture, 'cancel_add');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.properties.execution.edtHistoryCount, 1000);
  assert.ok(editor.opened.includes('t.br;tb-1'));
  assert.equal(editor.applied(), 0);
  assert.equal(fixture.root.childNodes.length, 1);
});

test('refuses to create a task if startup can trigger it', async () => {
  const fixture = scheduler([job(ownGuid)], {packagePath: '/analyst/example.lgp'});
  const editor = mockEditor(fixture, undefined, {chkStartOnServerStartup: true});
  const result = await run(fixture, 'create', {package_path: '/analyst/example.lgp'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
  assert.equal(result.effect_possible, false);
  assert.equal(editor.applied(), 0);
});

test('refresh waits for a new load before using a replacement record', async () => {
  const fixture = scheduler([job(ownGuid)]);
  fixture.store.loadCount = 1;
  const refresh = fixture.addElement(fixture.panel, 'button', {tid: prefix + ';btnRefresh', ext: {}});
  refresh.rect = {x: 400, y: 30, width: 120, height: 28};
  refresh.click = () => {
    fixture.root.childNodes = [job(otherGuid)];
    fixture.store.loadCount++;
  };
  const result = await run(fixture, 'refresh');
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.items.map(row => row.guid), [otherGuid]);
});

test('actionRuntime validates and replays the same scheduler editor receipt', async () => {
  const fixture = scheduler([job(ownGuid)]);
  const editor = mockEditor(fixture);
  const runtime = createActionRuntime({
    ...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, fixture.globals)(fixture.page),
  });
  const op = findStudioOp('dock_scheduler_jobs');
  const request = {operation_id: 'jobs-editor', document_id: 'doc-1', workflow_id: 'wf-1', command: 'cancel_add'};
  const result = await runtime.runStudioOp(op, request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(await runtime.runStudioOp(op, request), result);
  assert.equal(editor.opened.filter(tab => tab === 't.br;tb-2').length, 1);
});

test('creates one trigger-free definition and reopens its exact GUID', async () => {
  const packagePath = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath});
  const bind = bindRows(fixture);
  const editor = mockEditor(fixture, modal => {
    const row = job(ownGuid);
    row.data.Caption = 'Added';
    row.data.Enabled = true;
    fixture.root.childNodes.push(row);
    bind(row);
    modal.remove();
  });
  const edit = mockEditor(fixture, undefined, {cbxPackageFileName: packagePath, edtCaption: 'Added',
    edtDescription: 'Two\nlines'}, 'Edit');
  // Give Add and Edit separate hit regions.
  fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnAdd"]')[0].rect.x = 550;
  const result = await run(fixture, 'create', {package_path: packagePath, caption: 'Added', description: 'Two\nlines'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.affected[0].guid, ownGuid);
  assert.equal(result.output.properties.main.description, 'Two\nlines');
  assert.equal(editor.applied(), 1);
  assert.equal(edit.applied(), 0);
});

test('refuses a node target when the editor cannot verify its picker', async () => {
  const packagePath = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath});
  const editor = mockEditor(fixture);
  const result = await run(fixture, 'create', {package_path: packagePath, node_guid: otherGuid, node_name: ''});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
  assert.equal(editor.applied(), 0);
});

test('disables both addressed tasks from the exact selected menu', async () => {
  const own = job(ownGuid);
  const other = job(otherGuid);
  const foreign = job(otherGuid, 'other');
  [own, other, foreign].forEach(record => { record.data.Enabled = true; });
  const fixture = scheduler([own, other, foreign]);
  [own, other, foreign].forEach(bindRows(fixture));
  fixture.page.mouse = {click: async (_x, _y, options) => {
    assert.equal(options.button, 'right');
    const menu = fixture.addElement(fixture.document.body, 'div', {className: 'x-menu'});
    const disable = fixture.addElement(menu, 'button', {tid: 'SchedulerForm;mniDisable', text: 'Запретить', ext: {}});
    disable.rect = {x: 450, y: 30, width: 120, height: 28};
    disable.click = () => {
      for (const row of fixture.selected) row.data.Enabled = false;
      menu.remove();
    };
  }};
  const result = await run(fixture, 'disable', {jobs: [ownGuid, otherGuid].map(guid => ({user_name: 'analyst', guid}))});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.deepEqual(result.output.items.map(row => row.enabled), [false, false]);
  assert.equal(foreign.data.Enabled, true);
});

function mockDelete(fixture, records, sessions = [], {foreignLoad = false, onDialog} = {}) {
  const {addElement, document, panel} = fixture;
  const details = addElement(panel, 'div', {tid: prefix + ';pnlDetails'});
  addElement(details, 'button', {tid: prefix + ';pnlDetails;p.h;t.br;tb', className: 'x-tab-active', ext: {}});
  const listeners = {load: new Set(), beforeload: new Set()};
  const activeStore = {
    ...fixture.makeStore(sessions),
    loadCount: 1,
    on(event, fn) { listeners[event].add(fn); },
    un(event, fn) { listeners[event].delete(fn); },
  };
  addElement(details, 'div', {tid: prefix + ';ActiveSessions', ext: {getStore: () => activeStore}});
  const model = fixture.components.get(fixture.tree.id);
  const old = model.getSelectionModel;
  model.getSelectionModel = () => ({
    ...old(),
    select(rows) {
      old().select(rows);
      activeStore.loadCount++;
      const operation = {};
      for (const listener of listeners.beforeload) listener(activeStore, operation);
      for (const listener of listeners.load) listener(activeStore, sessions, true, foreignLoad ? {} : operation);
    },
  });
  const refresh = addElement(panel, 'button', {tid: prefix + ';btnRefresh', ext: {}});
  refresh.rect.x = 700;
  fixture.store.loadCount = 1;
  refresh.click = () => fixture.store.loadCount++;

  const clicked = [];
  const trigger = addElement(panel, 'button', {tid: prefix + ';btnDelete', ext: {}});
  trigger.rect.x = 400;
  trigger.click = () => {
    clicked.push('open');
    onDialog?.(activeStore);
    const box = addElement(document.body, 'div', {tid: 'msgbox-1', className: 'x-message-box x-window',
      ext: {$className: 'Ext.window.MessageBox', xtype: 'messagebox', modal: true}});
    const one = fixture.selected.length === 1;
    addElement(box, 'div', {tid: 'msgbox-1;p.h;p.t', text: one ? 'Удаление задачи' : 'Удаление выбранных задач'});
    addElement(box, 'div', {tid: 'msgbox-1;cnt;cnt;cmp',
      text: one ? 'Удалить задачу и остановить активные сессии?' : 'Удалить выбранные задачи и остановить активные сессии?'});
    for (const [suffix, text, x] of [
      ['yes', 'Удалить и остановить', 400], ['no', 'Только удалить', 540], ['cancel', 'Отмена', 680],
    ]) {
      const button = addElement(box, 'button', {tid: 'msgbox-1;tlb;' + suffix, text, ext: {}});
      button.rect.x = x;
      button.click = () => {
        clicked.push(suffix);
        if (suffix === 'no') fixture.root.childNodes = records.filter(record => !fixture.selected.includes(record));
        box.remove();
      };
    }
  };
  return clicked;
}

const addresses = records => records.map(({data}) => ({user_name: data.UserName, guid: data.Guid}));

test('cancels the owned delete confirmation without removing any definition', async () => {
  const records = [job(ownGuid), job(otherGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, records);
  const result = await run(fixture, 'cancel_delete', {jobs: addresses(records)});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.deletion_cancelled, true);
  assert.deepEqual(fixture.root.childNodes, records);
  assert.deepEqual(clicked, ['open', 'cancel']);
});

test('deletes only the addressed idle pair and refreshes the surviving definition', async () => {
  const records = [job(ownGuid), job(otherGuid), job('{6F6F1F1E-AA11-4033-9856-000000000003}')];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, records);
  const result = await run(fixture, 'delete', {jobs: addresses(records.slice(0, 2))});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.deepEqual(result.output.affected.map(item => item.guid), [ownGuid, otherGuid]);
  assert.deepEqual(fixture.root.childNodes, [records[2]]);
  assert.deepEqual(clicked, ['open', 'no']);
  assert.equal(fixture.store.loadCount, 2);
});

test('refuses deletion when a selected job has an active session', async () => {
  const records = [job(ownGuid), job(otherGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, records, [{data: {JobGuid: ownGuid, SessionID: 32}}]);
  const result = await run(fixture, 'delete', {jobs: addresses(records)});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.deepEqual(clicked, []);
});

test('never confirms deletion when the active store reports a load for another scope', async () => {
  const records = [job(ownGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, records, [], {foreignLoad: true});
  const result = await run(fixture, 'delete', {jobs: addresses(records)});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.match(result.error.message, /fresh complete active-session read/);
  assert.deepEqual(clicked, []);
});

test('cancels the owned dialog when a selected task becomes active before confirmation', async () => {
  const records = [job(ownGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const sessions = [];
  const clicked = mockDelete(fixture, records, sessions, {onDialog(store) {
    Object.assign(store, fixture.makeStore([{data: {JobGuid: ownGuid, SessionID: 8}}]));
  }});
  const result = await run(fixture, 'delete', {jobs: addresses(records)});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.deepEqual(clicked, ['open', 'cancel']);
  assert.deepEqual(fixture.root.childNodes, records);
});

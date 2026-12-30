import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStorageBinding} from '../lib/storage-policy.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {modulePage} from './support/module-scenario-page.mjs';

const directory = '/test-user/inputs';
const workspaceTabs = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb';
const tabTid = workspaceTabs + '-2';
const prefix = 'MF;TF-2';
const filesTid = prefix + ';FileStorageForm';
const name = 'Данные (2).csv';

function storageFixture(assignedDirectories = {inputs: directory, packages: '/test-user/packages', exports: '/test-user/exports'},
  filesTabIndex = 2) {
  const tabTid = workspaceTabs + '-' + filesTabIndex;
  const prefix = 'MF;TF-' + filesTabIndex;
  const filesTid = prefix + ';FileStorageForm';
  const f = createStudioFixture({tabTid: workspaceTabs + '-1'});
  const {metadata, loginomUrl} = f.workspaceContext.studioWorkspace;
  const binding = createStorageBinding({
    sessionId: metadata.sessionId, origin: new URL(loginomUrl).origin, build: '7.4.2',
    documentId: metadata.workspacePreparation.state.document_id, account: 'analyst',
    directories: assignedDirectories,
  });
  const put = (tid, options = {}, parent = f.document.body) => f.addElement(parent, 'div', {tid, ...options});
  f.tab.classList.remove('x-tab-active');
  const tab = put(tabTid, {className: 'x-tab-active'});
  const formEl = put(filesTid);
  class FileStorageForm {}
  class FileSenderManager {}
  const sender = Object.assign(new FileSenderManager(), {CurrentDirectory: directory + '/'});
  const form = Object.assign(new FileStorageForm(), {FView: {el: {dom: formEl}}, FFileSenderManager: sender});
  const card = {tab: {el: {dom: tab}}, Controller: {FController: form}};
  f.main.Items.Workspace.getActiveTab = () => card;
  const bar = put(prefix + ';NavigationBar;NavigationPanel');
  const crumb = (path, text) => {
    const button = put(prefix + ';cnrNaviMode;b.s_' + path, {ext: {}}, bar);
    put(null, {text, className: 'x-btn-inner-default-toolbar-small'}, button);
  };
  crumb('Сервер>Файлы', 'Файлы');
  crumb('Сервер>Файлы>test-user', 'test-user');
  crumb('Сервер>Файлы>test-user>inputs', 'inputs');

  const record = (FileName, FilePath, Type, data = {}) => ({isModel: true, data: {
    FileName, FilePath, Type, Checked: false, ReadOnly: false, ...data,
  }});
  const parent = record('..', '/test-user/', 2);
  const item = record(name, directory + '/' + name, 0, {
    FileType: 'CSV', Size: 27, Time: '2026-01-01T10:00:00Z', ReadOnly: true,
  });
  const folder = record('Sub', directory + '/Sub/', 1);
  const records = [parent, folder, item];
  const store = Object.assign(f.makeStore(records), {
    $className: 'bg.filedialog.FileStore',
    getRange: () => store.getData().items,
    getSorters: () => ({getRange: () => []}),
  });
  const selection = [];
  const position = {};
  const mounted = new Map();
  const grid = put(filesTid + ';pnlFileStorage;tbl', {ext: {
    getStore: () => store,
    getSelectionModel: () => ({getSelection: () => selection}),
    getNavigationModel: () => ({getPosition: () => position}),
    getNodes: () => [...mounted.keys()],
    getRecord: row => mounted.get(row),
  }}, formEl);
  const render = r => {
    const row = put(null, {className: 'x-grid-item'}, grid);
    mounted.set(row, r);
    return put(filesTid + ';colName_' + r.data.FileName.replace(/\s/g, '_'), {
      text: r.data.FileName, className: 'x-grid-cell-colName',
    }, row);
  };
  render(item);
  let calls = 0;
  let loseReply = false;
  const runtime = createActionRuntime({
    ...f.workspaceContext, getStorageBinding: () => binding,
    now: () => Date.now(),
    pinned: {actions: new Map(), selectors: new Map()},
    execute: async code => {
      if (code.includes('function workspaceUi')) {
        const activeTid = f.main.Items.Workspace.getActiveTab().tab.el.dom.getAttribute('data-tid');
        return {
          status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1',
          operation_id: 'observe-files', phase: 'observed', effect_possible: false, error: null, trace: [],
          output: {origin: new URL(loginomUrl).origin, loginom_build: '7.4.2', authenticated: true,
            workflow_ref: {tab_tid: activeTid, prefix: 'MF;TF' + activeTid.match(/;tb(-\d+)?$/)[1]},
            ui: {elements: []}},
        };
      }
      const outcome = await Function('page', 'return (' + code + ')(page)')(f.page);
      if (loseReply && !code.includes('"receipt_read":true')) {
        loseReply = false;
        throw Error('Fixture reply lost');
      }
      return outcome;
    },
  });
  const run = (command, args = {}) => {
    const op = findStudioOp('dock_storage_browse');
    assert.ok(op, 'Storage browse is registered in actionRuntime');
    const request = {operation_id: 'browse-' + (++calls), command, tab_tid: tabTid, directory, ...args};
    if (request.directory === undefined) delete request.directory;
    return runtime.runStudioOp(op, request);
  };
  return {...f, binding, formEl, bar, sender, store, grid, item, folder, parent, render, selection, position, run, runtime,
    loseReply: () => { loseReply = true; }};
}

test('tool metadata describes navigating Files one level at a time from the root', () => {
  const {tool} = findStudioOp('dock_storage_browse');
  const {directory, destination} = tool.inputSchema.properties;
  assert.ok(tool.description.includes(
    'Use open with directory: "/", then navigate one level at a time '
    + '(enter a visible child folder or configured assigned root first, then its subfolder; do not skip levels from /).',
  ), tool.description);
  assert.match(directory.description, /current Files directory.*open.*"\/"/);
  assert.equal(destination.description, 'Exact target folder for navigate: a visible child folder, '
    + 'a visible ancestor breadcrumb, or a configured assigned root (do not skip levels from / to a nested subfolder).');
});

for (const [command, args, message] of [
  ['navigate', {}, 'Navigate requires both the current Files directory and a target destination'],
  ['inspect', {directory: undefined}, 'Supply the exact current Files directory'],
  ['open', {directory: undefined}, 'Open Files expects the root destination /'],
]) test(command + ' explains which required Files argument is missing', async () => {
  const f = storageFixture();
  await assert.rejects(() => f.run(command, args), {message});
});

test('rejects explicitly forbidden Files directories and destinations', async () => {
  const f = storageFixture();
  for (const forbidden of ['/common', '/temp', '/other-user']) {
    await assert.rejects(() => f.run('open', {directory: forbidden}), /outside the assigned directories/);
    await assert.rejects(() => f.run('navigate', {destination: forbidden}), /outside the assigned directories/);
  }
});

test('ignores inactive and Files header masks while preserving real blockers', async () => {
  const f = storageFixture();
  const header = f.addElement(f.formEl, 'div', {className: 'x-column-header'});
  f.addElement(header, 'div', {className: 'x-mask x-border-box'});
  const hidden = f.addElement(f.document.body, 'div', {className: 'x-hidden-offsets'});
  f.addElement(hidden, 'div', {className: 'bg-mask-slow'});
  f.addElement(hidden, 'div', {className: 'x-mask-msg'});
  const ready = await f.run('inspect');
  assert.equal(ready.status, 'SUCCEEDED', JSON.stringify(ready));

  for (const [parent, className, text] of [
    [header, 'x-mask-msg', ''],
    [header, 'x-mask bg-mask-message', ''],
    [header, 'x-mask bg-mask-slow', ''],
    [header, 'x-mask', 'Loading'],
    [f.formEl, 'x-mask', ''],
    [f.document.body, 'bg-mask-slow', ''],
  ]) {
    const blocker = f.addElement(parent, 'div', {className, text});
    const result = await f.run('inspect');
    assert.equal(result.status, 'NOT_APPLIED', className);
    blocker.remove();
  }
});

test('reads full FileStore metadata when only one row is rendered', async () => {
  const f = storageFixture();
  const result = await f.run('inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.complete, true);
  assert.equal(result.output.entry_count, 3);
  assert.deepEqual(result.output.entries.map(e => [e.name, e.kind, e.rendered]), [
    ['..', 'parent', false], ['Sub', 'folder', false], [name, 'file', true],
  ]);
  assert.equal(result.output.entries[2].path, directory + '/' + name);
  assert.equal(result.output.entries[2].size_bytes, 27);
  assert.equal(result.output.entries[2].modified_at, '2026-01-01T10:00:00.000Z');
  assert.equal(result.output.entries[2].read_only, true);
});

test('refresh proves a new load and removes a stale selection without deleting anything', async () => {
  const f = storageFixture();
  f.selection.push(f.item);
  f.position.record = f.item;
  const refresh = f.addElement(f.formEl, 'button', {tid: filesTid + ';btnRefresh', ext: {}});
  let clicks = 0;
  refresh.click = () => {
    clicks++;
    f.store.loadCount++;
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.pop();
    f.store.getCount = () => 2;
    f.store.getTotalCount = () => 2;
    f.grid.children[0].style.display = 'none';
    f.selection.length = 0;
    delete f.position.record;
  };
  f.loseReply();
  const result = await f.run('refresh');
  assert.equal(result.status, 'AMBIGUOUS');
  const inspected = await f.runtime.inspect({operationId: 'browse-1'});
  const outcome = inspected.output.outcome;
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(inspected));
  assert.equal(outcome.effect_possible, true);
  assert.equal(outcome.cleanup_complete, true);
  assert.equal(outcome.output.entries.some(entry => entry.name === name), false);
  assert.equal(clicks, 1);
});

test('selects by exact row identity and reports selection, checks and focus separately', async () => {
  const f = storageFixture();
  const cell = f.grid.children[0].children[0];
  let clicks = 0;
  cell.click = () => {
    clicks++;
    f.selection.splice(0, f.selection.length, f.item);
    f.position.record = f.item;
  };
  const denied = await f.run('select', {name: 'Данные_(2).csv'});
  assert.equal(denied.status, 'NOT_APPLIED');
  assert.equal(denied.effect_possible, false);
  const selected = await f.run('select', {name});
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected));
  const entry = selected.output.entries.find(row => row.name === name);
  assert.deepEqual([entry.selected, entry.checked, entry.focused], [true, false, true]);
  assert.equal(clicks, 1);
});

test('selects a native name cell whose label is supplied by the bound FileStore record', async () => {
  const f = storageFixture();
  const cell = f.grid.children[0].children[0];
  cell.tagName = 'TD';
  cell.textContent = '';
  cell.click = () => {
    f.selection.push(f.item);
    f.position.record = f.item;
  };
  const result = await f.run('select', {name});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.entries.find(entry => entry.focused).path, f.item.data.FilePath);
});

test('extends one selection with Ctrl-click, marks both rows and moves focus', async () => {
  const f = storageFixture();
  const child = f.render(f.folder);
  f.selection.push(f.item);
  f.position.record = f.item;
  f.globals.MouseEvent = class { constructor(type, options) { Object.assign(this, {type}, options); } };
  child.dispatchEvent = event => {
    assert.equal(event.type, 'click');
    assert.equal(event.ctrlKey, true);
    f.selection.push(f.folder);
    f.item.data.Checked = true;
    f.folder.data.Checked = true;
    f.position.record = f.folder;
  };
  const result = await f.run('extend', {name: 'Sub'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.entries.filter(entry => entry.selected).map(entry => [entry.name, entry.checked, entry.focused]),
    [['Sub', true, true], [name, true, false]]);
});

for (const [folderName, oneFile] of [['Sub', false], ['Отчёты #2', true]]) test(
  'keeps native sorting across navigation to the exact child folder: ' + folderName, async () => {
  const f = sortFixture('size', 'colSize', 'Size', 'DESC');
  const target = directory + '/' + folderName;
  Object.assign(f.folder.data, {FileName: folderName, FilePath: target + '/'});
  const child = f.render(f.folder);
  let opens = 0;
  child.dispatchEvent = event => {
    assert.equal(event.type, 'dblclick');
    opens++;
    f.sender.CurrentDirectory = target + '/';
    const button = f.addElement(f.bar, 'button', {tid: prefix + ';cnrNaviMode;b.s_Сервер>Файлы>test-user>inputs>' + folderName});
    f.addElement(button, 'span', {text: folderName, className: 'x-btn-inner-default-toolbar-small'});
    f.store.loadCount++;
    f.parent.data.FilePath = directory + '/';
    f.item.data.FilePath = target + '/' + name;
    const records = oneFile ? [f.parent, f.item] : [f.parent];
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) {
      collection.items.splice(0, collection.items.length, ...records);
    }
    f.store.getCount = f.store.getTotalCount = () => records.length;
    for (const row of f.grid.children) row.style.display = 'none';
  };
  const denied = await f.run('navigate', {destination: f.item.data.FilePath});
  assert.equal(denied.status, 'NOT_APPLIED');
  await assert.rejects(() => f.run('navigate', {destination: '/common/' + folderName}), /outside the assigned/);
  assert.equal((await f.run('sort', {column: 'size', direction: 'DESC'})).status, 'SUCCEEDED');
  const result = await f.run('navigate', {destination: target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.directory, target);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(opens, 1);
  assert.deepEqual(result.output.columns, [{column: 'size', direction: 'DESC'}]);
  const repeat = await f.run('sort', {directory: target, column: 'size', direction: 'DESC'});
  assert.equal(repeat.status, 'SUCCEEDED');
  assert.equal(repeat.effect_possible, false);
  const sorted = await f.run('sort', {directory: target, column: 'size', direction: 'ASC'});
  assert.equal(sorted.status, 'SUCCEEDED', JSON.stringify(sorted));
  assert.deepEqual(sorted.output.sorters.at(-1), {property: 'Size', direction: 'ASC'});
  assert.deepEqual(sorted.output.entries.map(entry => entry.name), oneFile ? ['..', name] : ['..']);
  assert.equal(f.gestures(), 2);
});

function setupFilesOpen(f, {reuse = false} = {}) {
  const filesCard = f.main.Items.Workspace.getActiveTab();
  const filesTab = filesCard.tab.el.dom;
  filesTab.classList.remove('x-tab-active');
  if (!reuse) filesTab.remove();
  f.formEl.style.display = 'none';
  f.tab.classList.add('x-tab-active');
  const workspace = f.main.Items.Workspace;
  workspace.getActiveTab = () => f.card;
  workspace.items = {items: reuse ? [f.card, filesCard] : [f.card]};
  const toolbar = f.addElement(f.document.body, 'div', {tid: 'MF;cntMain;tlbMainToolbar'});
  const button = f.addElement(toolbar, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnFilestorage', ext: {}});
  let clicks = 0;
  const showRoot = () => {
    f.sender.CurrentDirectory = '/';
    for (const crumb of f.bar.children.slice(1)) crumb.remove();
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.length = 0;
    f.store.getCount = () => 0;
    f.store.getTotalCount = () => 0;
    f.grid.children[0].style.display = 'none';
  };
  if (reuse) showRoot();
  button.click = () => {
    clicks++;
    f.tab.classList.remove('x-tab-active');
    filesTab.classList.add('x-tab-active');
    if (!reuse) {
      f.document.body.appendChild(filesTab);
      workspace.items.items.push(filesCard);
    }
    f.formEl.style.display = '';
    workspace.getActiveTab = () => filesCard;
    showRoot();
  };
  return {filesCard, filesTab, button, clicks: () => clicks,
    open: () => f.run('open', {directory: '/', tab_tid: f.tab.getAttribute('data-tid')})};
}

function suspendFilesForm(form) {
  const {FView, FFileSenderManager} = form;
  const root = FView.el.dom;
  const parent = root.parentElement;
  root.remove();
  delete form.FView;
  form.FFileSenderManager = null;
  return () => {
    parent.appendChild(root);
    Object.assign(form, {FView, FFileSenderManager});
  };
}

function setupFilesOpenWithNeighbor(f, {dormant = false} = {}) {
  const setup = setupFilesOpen(f, {reuse: true});
  const form = setup.filesCard.Controller.FController;
  const neighbor = addBrowseTab(f, '-3');
  const neighborRoot = mountBrowseFiles(f, neighbor, directory, form);
  neighborRoot.style.display = 'none';
  if (dormant) {
    const wake = suspendFilesForm(form);
    const activate = setup.button.click;
    setup.button.click = () => {
      wake();
      activate();
    };
  }
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  return {...setup, form, neighbor, neighborRoot};
}

async function observeRecovery(f, result, destinationTid) {
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  const inspected = await f.runtime.inspect({operationId: result.operation_id});
  assert.equal(inspected.output.operation_id, result.operation_id);
  assert.deepEqual(inspected.output.recovery_options, ['accept_observed_state']);
  assert.deepEqual(inspected.output.outcome.output?.recovery_tab, result.output?.recovery_tab);
  const observation = await f.runtime.observe({scope: 'roots'});
  assert.equal(observation.output.workflow_ref.tab_tid, destinationTid);
  return (recoveryOperationId, observed = observation) => f.runtime.recover(result.operation_id, {
    strategy: 'accept_observed_state', observationId: observed.output.observation_id, recoveryOperationId,
  });
}

function holdTransition(f) {
  const mask = f.addElement(f.document.body, 'div', {className: 'bg-mask-slow'});
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  return mask;
}

test('opens a new Files tab without closing or rebinding the prepared scenario', async () => {
  const f = sortFixture('name', 'colName', null, 'ASC');
  const {open} = setupFilesOpen(f);
  const scenarioRef = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  const result = await open();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(f.tab.isConnected, true);
  assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef, scenarioRef);
  const inspected = await f.run('inspect', {directory: '/'});
  assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected));
  assert.deepEqual(inspected.output.sorters, [{property: 'Type', direction: 'DESC'}, {property: null, direction: 'ASC'}]);
  assert.deepEqual(inspected.output.columns, [{column: 'name', direction: null}]);
  assert.equal(f.gestures(), 0);
});

test('reactivates the existing root Files tab from the prepared scenario', async () => {
  const f = storageFixture();
  const {open, clicks, filesCard, filesTab} = setupFilesOpen(f, {reuse: true});
  const workspace = f.main.Items.Workspace;
  const exportTab = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-3'});
  const exportCard = {tab: {el: {dom: exportTab}}};
  workspace.items.items.push(exportCard);
  const scenarioRef = f.workspaceContext.studioWorkspace.metadata.workflowRef;

  const result = await open();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(result.output.directory, '/');
  assert.equal(result.output.package_saved, false);
  assert.equal(clicks(), 1);
  assert.deepEqual(workspace.items.items, [f.card, filesCard, exportCard]);
  assert.ok([f.tab, filesTab, exportTab].every(tab => tab.isConnected));
  assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef, scenarioRef);
});

test('LAB-9950: reactivates dormant tb-2 from tb-1 while retaining the Files subfolder in tb-3', async () => {
  const f = storageFixture();
  const {open, clicks, filesCard, form, neighbor, neighborRoot} = setupFilesOpenWithNeighbor(f, {dormant: true});
  const workspace = f.main.Items.Workspace;
  const roster = workspace.items.items.map(card => ({
    card, tab: card.tab, element: card.tab.el.dom, controller: card.Controller, form: card.Controller.FController,
  }));
  const scenarioRef = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  const scenarioRoot = f.card.Controller.FController.FView.el.dom;
  assert.equal(workspace.getActiveTab(), f.card);
  assert.equal(form.FFileSenderManager, null);
  assert.equal(form.FView, undefined);
  assert.equal(f.formEl.isConnected, false);

  const result = await open();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(result.output.directory, '/');
  assert.equal(result.output.package_saved, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(clicks(), 1);
  assert.equal(workspace.getActiveTab(), filesCard);
  assert.equal(workspace.items.items.length, roster.length);
  for (const [index, {card, tab, element, controller, form}] of roster.entries()) {
    assert.equal(workspace.items.items[index], card);
    assert.equal(card.tab, tab);
    assert.equal(tab.el.dom, element);
    assert.equal(element.isConnected, true);
    assert.equal(card.Controller, controller);
    assert.equal(controller.FController, form);
  }
  assert.equal(form.FFileSenderManager.CurrentDirectory, '/');
  assert.equal(form.FView.el.dom, f.formEl);
  assert.equal(f.formEl.isConnected, true);
  assert.equal(f.card.Controller.FController.FView.el.dom, scenarioRoot);
  assert.equal(neighbor.Controller.FController.FView.el.dom, neighborRoot);
  assert.equal(neighborRoot.isConnected, true);
  assert.equal(neighbor.Controller.FController.FFileSenderManager.CurrentDirectory, directory);
  assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef, scenarioRef);
});

for (const [mode, dormant] of [
  ['a live root and a dormant form', false],
  ['two dormant forms', true],
  ['no manager on a mounted form', false],
  ['a disconnected root', false],
  ['a replaced neighboring root', true],
  ['a replaced neighboring form', true],
]) test('refuses Files reactivation with ' + mode, async () => {
  const f = storageFixture();
  const {open, button, clicks, form, neighbor, neighborRoot} = setupFilesOpenWithNeighbor(f, {dormant});
  const neighborForm = neighbor.Controller.FController;
  const wakeNeighbor = mode === 'a live root and a dormant form' || mode === 'two dormant forms'
    ? suspendFilesForm(neighborForm) : null;
  if (mode === 'no manager on a mounted form') form.FFileSenderManager = null;
  if (mode === 'a disconnected root') f.formEl.remove();

  const activate = button.click;
  button.click = () => {
    if (mode === 'no manager on a mounted form') form.FFileSenderManager = f.sender;
    if (mode === 'a disconnected root') f.document.body.appendChild(f.formEl);
    activate();
    wakeNeighbor?.();
    if (mode === 'a replaced neighboring root') {
      neighborRoot.remove();
      const replacement = f.addElement(f.document.body, 'div', {tid: neighborRoot.getAttribute('data-tid')});
      replacement.style.display = 'none';
      neighborForm.FView.el.dom = replacement;
    }
    if (mode === 'a replaced neighboring form') {
      neighbor.Controller.FController = Object.assign(new neighborForm.constructor(), neighborForm);
    }
  };

  const result = await open();
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
  assert.equal(result.output.recovery_tab, undefined);
  assert.equal(result.cleanup_complete, false);
  assert.equal(clicks(), 1);
});

test('recovers the same dormant Files form after it wakes and finishes loading late', async t => {
  const f = storageFixture();
  const {open, clicks, filesCard, form, neighbor} = setupFilesOpenWithNeighbor(f, {dormant: true});
  t.mock.timers.enable({apis: ['Date'], now: 5000});
  f.globals.Date = Date;
  f.store.isLoading = () => true;
  f.page.waitForTimeout = () => t.mock.timers.tick(10000);

  const pending = await open();
  assert.equal(Date.now(), 15000);
  assert.equal(pending.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
  assert.deepEqual(pending.output.recovery_tab, {tab_tid: tabTid, prefix});
  const recover = await observeRecovery(f, pending, tabTid);
  f.store.isLoading = () => false;

  filesCard.Controller.FController = Object.assign(new form.constructor(), form);
  await assert.rejects(() => recover('replaced-woken-form'), /does not prove/);
  filesCard.Controller.FController = form;
  const neighborSender = neighbor.Controller.FController.FFileSenderManager;
  neighborSender.CurrentDirectory = '/';
  await assert.rejects(() => recover('second-root-after-wakeup'), /does not prove/);
  neighborSender.CurrentDirectory = directory;

  const result = await recover('recover-dormant-files');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.operation_id, pending.operation_id);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(result.output.directory, '/');
  assert.equal(result.output.package_saved, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.runtime.hasUnsettledWork(), false);
  assert.equal(clicks(), 1);
});

for (const reuse of [true, false]) test(
  'open from the prepared scenario ' + (reuse ? 'reactivates the unique Files root alongside a subfolder'
    : 'creates a new Files root when only a subfolder is open'), async () => {
    const f = storageFixture(undefined, 3);
    const {open, clicks, filesCard} = setupFilesOpen(f, {reuse});
    const nested = addBrowseTab(f, '-2');
    const form = filesCard.Controller.FController;
    const nestedRoot = mountBrowseFiles(f, nested, directory, form);
    nestedRoot.style.display = 'none';
    const nestedForm = nested.Controller.FController;
    const workspace = f.main.Items.Workspace;
    const before = [...workspace.items.items];
    const scenarioRef = f.workspaceContext.studioWorkspace.metadata.workflowRef;
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

    const result = await open();
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.tab_tid, workspaceTabs + '-3');
    assert.equal(result.output.directory, '/');
    assert.equal(result.output.package_saved, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(clicks(), 1);
    assert.deepEqual(workspace.items.items, reuse ? before : [...before, filesCard]);
    assert.ok(before.every(card => card.tab.el.dom.isConnected));
    assert.equal(workspace.getActiveTab(), filesCard);
    assert.equal(filesCard.Controller.FController, form);
    assert.equal(nested.Controller.FController, nestedForm);
    assert.equal(nestedForm.FFileSenderManager.CurrentDirectory, directory);
    assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef, scenarioRef);
  });

test('opening the active Files root returns the same complete view without a gesture', async () => {
  const f = storageFixture();
  const {open, clicks} = setupFilesOpen(f, {reuse: true});
  const preparedOpen = await open();
  assert.equal(preparedOpen.status, 'SUCCEEDED', JSON.stringify(preparedOpen));
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

  const result = await f.run('open', {directory: '/'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, preparedOpen.output);
  assert.equal(clicks(), 1);
});

test('same-tab open receipts require a complete, unsaved root with no possible effect', () => {
  const {validateReceipt} = findStudioOp('dock_storage_browse');
  const operation = {parameters: {command: 'open', directory: '/', tab_tid: tabTid},
    checkpoint: {documentId: 'prepared-document'}};
  const output = {tab_tid: tabTid, directory: '/', document_id: 'prepared-document', complete: true,
    entries: [], entry_count: 0, package_saved: false};
  const outcome = {status: 'SUCCEEDED', effect_possible: false, output};
  assert.doesNotThrow(() => validateReceipt(operation, outcome));
  assert.throws(() => validateReceipt(operation, {...outcome, effect_possible: true}), /admitted view/);
  for (const change of [{directory}, {document_id: 'other-document'}, {complete: false},
    {entry_count: 1}, {package_saved: true}]) {
    assert.throws(() => validateReceipt(operation, {...outcome, output: {...output, ...change}}), /admitted view/);
  }
  assert.throws(() => validateReceipt({...operation, parameters: {command: 'return', tab_tid: tabTid}},
    {...outcome, output: {...output, directory: null}}), /admitted view/);
});

for (const timing of ['within the deadline', 'after the deadline']) test(
  'confirms the reactivated Files model ' + timing, async t => {
    const f = storageFixture();
    const {open, clicks, filesCard} = setupFilesOpen(f, {reuse: true});
    t.mock.timers.enable({apis: ['Date'], now: 5000});
    f.globals.Date = Date;
    f.store.isLoading = () => true;
    const late = timing === 'after the deadline';
    f.page.waitForTimeout = ms => {
      assert.ok(ms > 0 && ms <= 80);
      t.mock.timers.tick(late ? 10000 : ms);
      if (!late) f.store.isLoading = () => false;
    };

    let result = await open();
    if (late) {
      assert.equal(Date.now(), 15000);
      assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
      assert.deepEqual(result.output.recovery_tab, {tab_tid: tabTid, prefix});
      const recover = await observeRecovery(f, result, tabTid);
      await assert.rejects(() => f.run('refresh', {directory: '/'}), /pending Dock operation/);
      f.store.isLoading = () => false;
      const workspace = f.main.Items.Workspace;
      workspace.getActiveTab = () => ({...filesCard});
      await assert.rejects(() => recover('replaced-card'), /does not prove/);
      workspace.getActiveTab = () => filesCard;

      const controller = filesCard.Controller;
      filesCard.Controller = {...controller};
      await assert.rejects(() => recover('replaced-controller'), /does not prove/);
      filesCard.Controller = controller;

      const connection = f.main.FMapTree.FServerConnection;
      const session = connection.Session;
      connection.Session = {};
      await assert.rejects(() => recover('changed-session'), /does not prove/);
      connection.Session = session;

      const documentId = f.prep.id;
      f.prep.id = 'foreign-document';
      await assert.rejects(() => recover('changed-document'), /does not prove/);
      f.prep.id = documentId;
      result = await recover('recover-root-files');
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.tab_tid, tabTid);
    assert.equal(result.output.directory, '/');
    assert.equal(result.output.package_saved, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(f.runtime.hasUnsettledWork(), false);
    assert.equal(clicks(), 1);
  });

test('refuses late activation when no Files target was proved before the deadline', async t => {
  const f = storageFixture();
  const {open, button} = setupFilesOpen(f, {reuse: true});
  const activate = button.click;
  t.mock.timers.enable({apis: ['Date'], now: 5000});
  f.globals.Date = Date;
  let clicks = 0;
  button.click = () => { clicks++; };
  f.page.waitForTimeout = () => { t.mock.timers.tick(10000); };

  const result = await open();
  assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
  assert.equal(result.output.recovery_tab, undefined);
  activate();
  const recover = await observeRecovery(f, result, tabTid);
  await assert.rejects(() => recover('unbound-root-files'), /Observe the original module tab/);
  assert.equal(clicks, 1);
  assert.equal(f.runtime.hasUnsettledWork(), true);
});

for (const mode of ['two existing Files roots', 'second Files root after the click', 'replaced neighboring Files form',
  'hidden original tab', 'changed prepared scenario', 'closed export tab', 'non-root Files']) test(
  'refuses a reactivated Files target with ' + mode, async () => {
    const f = storageFixture();
    const {open, button, clicks, filesCard, filesTab} = setupFilesOpen(f, {reuse: true});
    const workspace = f.main.Items.Workspace;
    const extraTab = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-3'});
    const extraCard = {tab: {el: {dom: extraTab}}};
    if (['two existing Files roots', 'second Files root after the click', 'replaced neighboring Files form'].includes(mode)) {
      extraCard.Controller = {};
      const path = mode === 'two existing Files roots' ? '/' : directory;
      mountBrowseFiles(f, extraCard, path, filesCard.Controller.FController).style.display = 'none';
    }
    if (mode === 'hidden original tab') filesTab.style.display = 'none';
    workspace.items.items.push(extraCard);
    const activate = button.click;
    button.click = () => {
      activate();
      if (mode === 'replaced neighboring Files form') {
        const form = extraCard.Controller.FController;
        extraCard.Controller.FController = Object.assign(new form.constructor(), form);
      }
      if (mode === 'second Files root after the click') extraCard.Controller.FController.FFileSenderManager.CurrentDirectory = '/';
      if (mode === 'hidden original tab') {
        const replacement = f.addElement(f.document.body, 'div', {tid: tabTid, className: 'x-tab-active'});
        workspace.getActiveTab = () => ({...filesCard, tab: {el: {dom: replacement}}});
      }
      if (mode === 'changed prepared scenario') f.card.Controller.Node = {data: {node: {}}};
      if (mode === 'closed export tab') {
        extraTab.remove();
        workspace.items.items.pop();
      }
      if (mode === 'non-root Files') {
        f.sender.CurrentDirectory = '/test-user/inputs/';
        for (const [path, text] of [['test-user', 'test-user'], ['test-user>inputs', 'inputs']]) {
          const crumb = f.addElement(f.bar, 'div', {tid: prefix + ';cnrNaviMode;b.s_Сервер>Файлы>' + path});
          f.addElement(crumb, 'div', {className: 'x-btn-inner-default-toolbar-small', text});
        }
      }
    };
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

    const result = await open();
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.output.recovery_tab, undefined);
    assert.equal(result.cleanup_complete, false);
    assert.equal(clicks(), 1);
  });

test('recovers a late Files open from its destination observation without clicking twice', async () => {
  const f = storageFixture();
  const {open, clicks, filesCard, filesTab} = setupFilesOpen(f);
  f.store.isLoading = () => true;
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  const result = await open();
  const recover = await observeRecovery(f, result, tabTid);
  f.store.isLoading = () => false;

  const foreignTab = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-3', className: 'x-tab-active'});
  filesTab.classList.remove('x-tab-active');
  f.main.Items.Workspace.getActiveTab = () => ({...filesCard, tab: {el: {dom: foreignTab}}});
  const foreignObservation = await f.runtime.observe({scope: 'roots'});
  await assert.rejects(() => recover('foreign-observation', foreignObservation), /Observe the original module tab/);
  await assert.rejects(() => recover('switch-after-observation'), /does not prove/);

  filesTab.remove();
  const replacement = f.addElement(f.document.body, 'div', {tid: tabTid, className: 'x-tab-active'});
  foreignTab.remove();
  const originalNativeTab = filesCard.tab;
  filesCard.tab = {el: {dom: replacement}};
  f.main.Items.Workspace.getActiveTab = () => filesCard;
  await assert.rejects(() => recover('same-tid-replacement'), /does not prove/);
  replacement.remove();
  filesCard.tab = originalNativeTab;
  f.document.body.appendChild(filesTab);
  filesTab.classList.add('x-tab-active');

  const originalSession = f.main.FMapTree.FServerConnection.Session;
  f.main.FMapTree.FServerConnection.Session = {};
  await assert.rejects(() => recover('changed-session'), /does not prove/);
  f.main.FMapTree.FServerConnection.Session = originalSession;
  const documentId = f.prep.id;
  f.prep.id = 'foreign-document';
  await assert.rejects(() => recover('changed-document'), /does not prove/);
  f.prep.id = documentId;
  await assert.rejects(() => f.run('refresh', {directory: '/'}), /pending Dock operation/);

  const recovered = await recover('recover-open');
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(recovered.operation_id, result.operation_id);
  assert.equal(recovered.output.tab_tid, tabTid);
  assert.equal(recovered.effect_possible, true);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(clicks(), 1);
  assert.equal(f.runtime.hasUnsettledWork(), false);
});

test('recovers the Files tab mounted after the open gesture returned', async () => {
  const f = storageFixture();
  const {open, button} = setupFilesOpen(f);
  const showFiles = button.click;
  let clicks = 0;
  f.store.isLoading = () => true;
  button.click = () => {
    clicks++;
    f.page.waitForTimeout = () => {
      showFiles();
      f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
    };
  };
  const result = await open();
  const recover = await observeRecovery(f, result, tabTid);
  f.store.isLoading = () => false;
  const recovered = await recover('recover-delayed-open');
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(recovered.operation_id, result.operation_id);
  assert.equal(recovered.output.tab_tid, tabTid);
  assert.equal(f.runtime.hasUnsettledWork(), false);
  assert.equal(clicks, 1);
});

test('does not bind an open gesture to one of multiple new tabs', async () => {
  const f = storageFixture();
  const {open, button, clicks} = setupFilesOpen(f);
  const showFiles = button.click;
  button.click = () => {
    showFiles();
    f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-3'});
  };
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  const result = await open();
  assert.equal(result.output.recovery_tab, undefined);
  const recover = await observeRecovery(f, result, tabTid);
  await assert.rejects(() => recover('ambiguous-tab'), /Observe the original module tab/);
  assert.equal(clicks(), 1);
});

test('a Studio operation without a recovery predicate still requires the source tab and prefix', async () => {
  const ui = modulePage({lostClick: true});
  const source = ui.metadata.workflowRef;
  let observed = source;
  const op = findStudioOp('dock_module_scenario_open');
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace: {metadata: ui.metadata, loginomUrl: ui.origin + '/app/', save: async () => {}, remember() {}},
    execute: async code => code.includes('function workspaceUiCapability(') ? {
      status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1',
      operation_id: 'observe-module', phase: 'observed', effect_possible: false, error: null, trace: [],
      output: {origin: ui.origin, loginom_build: '7.4.2', authenticated: true, workflow_ref: observed, ui: {elements: []}},
    } : structuredClone(await runInNewContext(code)(ui.page)),
  });
  const id = 'switch';
  assert.equal((await runtime.runStudioOp(op, {operation_id: id, module_label: 'Контроль'})).status, 'AMBIGUOUS');
  const recover = async recoveryOperationId => {
    const observation = await runtime.observe({scope: 'roots'});
    return runtime.recover(id, {
      strategy: 'accept_observed_state', observationId: observation.output.observation_id, recoveryOperationId,
    });
  };
  observed = {...source, tab_tid: workspaceTabs + '-3'};
  await assert.rejects(() => recover('wrong-tab'), /Observe the original module tab/);
  observed = {...source, prefix: 'MF;TF-3'};
  await assert.rejects(() => recover('wrong-prefix'), /Observe the original module tab/);
  assert.equal(runtime.hasUnsettledWork(), true);
  observed = source;
  assert.equal((await recover('correct-source')).status, 'SUCCEEDED');
  assert.deepEqual(ui.gestures, ui.expectedGestures);
});

test('the header checker includes the parent, clears a partial group and leaves sorting alone', async () => {
  const f = storageFixture();
  const header = f.addElement(f.formEl, 'div', {tid: filesTid + ';colCheck', ext: {}});
  const icon = f.addElement(header, 'span', {className: 'bg-gridheader-checker-icon'});
  const records = f.store.getRange();
  let clicks = 0;
  records[1].data.Checked = true;
  icon.click = () => {
    clicks++;
    const value = !records.some(row => row.data.Checked);
    for (const row of records) row.data.Checked = value;
  };
  const clear = await f.run('check_all', {checked: false});
  assert.equal(clear.status, 'SUCCEEDED', JSON.stringify(clear));
  assert.equal(clear.output.entries.some(entry => entry.checked), false);
  const mark = await f.run('check_all', {checked: true});
  assert.equal(mark.status, 'SUCCEEDED', JSON.stringify(mark));
  assert.equal(mark.output.entries.find(entry => entry.kind === 'parent').checked, true);
  assert.deepEqual(mark.output.entries.map(entry => entry.name), clear.output.entries.map(entry => entry.name));
  assert.equal(clicks, 2);
});

test('prefix searches case-insensitively and reset preserves the current focus', async () => {
  const f = storageFixture();
  let clicks = 0;
  f.grid.children[0].children[0].click = () => {
    clicks++;
    f.selection.push(f.item);
    f.position.record = f.item;
  };
  const found = await f.run('search', {query: 'данные ('});
  assert.equal(found.status, 'SUCCEEDED', JSON.stringify(found));
  assert.deepEqual(found.output.matches, [f.item.data.FilePath]);
  const missing = await f.run('search', {query: 'не совпадает'});
  assert.equal(missing.status, 'SUCCEEDED', JSON.stringify(missing));
  assert.deepEqual(missing.output.matches, []);
  const reset = await f.run('search', {query: ''});
  assert.equal(reset.status, 'SUCCEEDED');
  assert.equal(reset.output.entries.find(entry => entry.focused).name, name);
  assert.equal(reset.effect_possible, false);
  assert.equal(clicks, 1);
});

test('searching the focused row clears other Checked marks through native selection', async () => {
  const f = storageFixture();
  f.selection.push(f.item);
  f.position.record = f.item;
  f.folder.data.Checked = true;
  let clicks = 0;
  f.grid.children[0].children[0].click = () => {
    clicks++;
    f.folder.data.Checked = false;
  };
  const result = await f.run('search', {query: 'данные'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.matches, [f.item.data.FilePath]);
  assert.equal(result.output.entries.some(entry => entry.checked), false);
  assert.equal(clicks, 1);
});

for (const [scenario, command, args] of [
  ['A32 → A33 search', 'search', {query: 'данные'}],
  ['virtualized search', 'search', {query: 'данные'}],
  ['select', 'select', {name}],
  ['move to the current endpoint', 'move', {movement: 'last'}],
  ['disabled checkbox', 'select', {name}],
  ['unchecked checkbox', 'select', {name}],
  ['load generation changes after uncheck', 'select', {name}],
]) test('sole checked and selected Files row: ' + scenario, async () => {
  const f = storageFixture();
  const row = f.grid.children[0];
  const cell = row.children[0];
  const mark = f.addElement(row, 'span', {className: 'x-grid-checkcolumn'});
  const gestures = [];
  f.globals.window = {};
  f.globals.MouseEvent = class { constructor(type, data) { Object.assign(this, {type}, data); } };
  mark.rect = {x: 400, y: 80, width: 20, height: 24};
  mark.dispatchEvent = event => {
    gestures.push(event.type);
    if (gestures.slice(-3).join(',') !== 'mousedown,mouseup,click'
      || event.clientX !== 410 || event.clientY !== 92) return;
    const checked = !f.item.data.Checked;
    f.item.data.Checked = checked;
    mark.classList[checked ? 'add' : 'remove']('x-grid-checkcolumn-checked');
    f.selection.splice(0, f.selection.length, ...(checked ? [f.item] : []));
    f.position.record = checked ? f.item : null;
    if (!checked && scenario === 'load generation changes after uncheck') f.store.loadCount++;
  };
  cell.click = () => {
    gestures.push('cell.click');
    if (f.selection.length === 1 && f.selection[0] === f.item) return;
    f.selection.splice(0, f.selection.length, f.item);
    f.position.record = f.item;
    f.item.data.Checked = false;
  };
  let waits = 0;
  f.page.waitForTimeout = () => {
    if (++waits > 3) throw Error('Fixture polling window ended');
  };

  const marked = await f.run('check', {name, checked: true});
  assert.equal(marked.status, 'SUCCEEDED', JSON.stringify(marked));
  const flags = ({output}) => {
    const entry = output.entries.find(entry => entry.name === name);
    return [entry.selected, entry.focused, entry.checked];
  };
  assert.deepEqual(flags(marked), [true, true, true]);
  assert.deepEqual(gestures.splice(0), ['mousedown', 'mouseup', 'click']);

  if (scenario === 'virtualized search') {
    row.style.display = 'none';
    const view = f.globals.Ext.getCmp(f.grid.id);
    view.ownerGrid = {
      getView: () => view,
      getStore: () => f.store,
      ensureVisible(record, options) {
        row.style.display = '';
        options.callback(true, record, row);
      },
    };
  }
  if (scenario === 'disabled checkbox') mark.classList.add('x-grid-checkcolumn-disabled');
  if (scenario === 'unchecked checkbox') mark.classList.remove('x-grid-checkcolumn-checked');

  const result = await f.run(command, args);
  if (scenario === 'disabled checkbox' || scenario === 'unchecked checkbox') {
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.deepEqual(gestures, []);
    return;
  }
  if (scenario === 'load generation changes after uncheck') {
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
    assert.deepEqual(gestures, ['mousedown', 'mouseup', 'click']);
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(gestures, ['mousedown', 'mouseup', 'click', 'cell.click']);
  assert.deepEqual(flags(result), [true, true, false]);
  if (command === 'search') assert.deepEqual(result.output.matches, [f.item.data.FilePath]);
});

for (const mode of ['offscreen target', 'recycled row', 'replaced model']) test(
  'search in the virtualized Files table: ' + mode, async () => {
  const f = storageFixture();
  const view = f.globals.Ext.getCmp(f.grid.id);
  const target = f.folder;
  f.item.data.Checked = true;
  f.selection.push(f.item);
  f.position.record = f.item;
  let scrolls = 0;
  let clicks = 0;
  view.ownerGrid = {
    getView: () => view,
    getStore: () => f.store,
    ensureVisible(record, options) {
      scrolls++;
      assert.equal(record, target);
      assert.equal(options.select, false);
      assert.equal(options.focus, false);
      f.page.waitForTimeout = () => {
        if (scrolls !== 1 || clicks) throw Error('Unexpected search polling');
        const replacement = {...target, data: {...target.data}};
        if (mode === 'replaced model') {
          for (const model of [f.store.getData(), f.store.getData().getSource()]) model.items[1] = replacement;
        }
        const rendered = mode === 'replaced model' ? replacement : target;
        const cell = f.render(rendered);
        if (mode === 'recycled row') {
          const getRecord = view.getRecord;
          view.getRecord = row => row === cell.parentElement ? f.item : getRecord(row);
          f.grid.children[0].style.display = 'none';
        }
        cell.click = () => {
          clicks++;
          f.selection.splice(0, f.selection.length, rendered);
          f.position.record = rendered;
          f.item.data.Checked = false;
        };
        options.callback(true, target, cell.parentElement);
        f.page.waitForTimeout = () => {
          if (!clicks) throw Error('Fixture polling window ended');
          f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
        };
      };
    },
  };
  const result = await f.run('search', {query: target.data.FileName});
  assert.equal(scrolls, 1, JSON.stringify(result));
  if (mode !== 'offscreen target') {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(clicks, 0);
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.matches, [target.data.FilePath.slice(0, -1)]);
  assert.deepEqual(result.output.entries.filter(entry => entry.focused).map(entry => entry.name), ['Sub']);
  assert.deepEqual(result.output.entries.filter(entry => entry.selected).map(entry => entry.name), ['Sub']);
  assert.ok(result.output.entries.every(entry => !entry.checked));
  assert.equal(clicks, 1);
});

function sortFixture(column, tid, property, first) {
  const f = storageFixture();
  const smaller = {isModel: true, data: {...f.item.data, FileName: 'small.csv', FilePath: directory + '/small.csv', Size: 0}};
  f.item.data.Checked = column === 'checked';
  const checkedPaths = f.item.data.Checked ? [f.item.data.FilePath] : [];
  const smallerFirstDirection = column === 'name' ? 'DESC' : 'ASC';
  for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.push(smaller);
  f.store.getCount = () => 4;
  f.store.getTotalCount = () => 4;
  const header = f.addElement(f.formEl, 'div', {tid: filesTid + ';' + tid, ext: {}});
  const label = f.addElement(header, 'span', {className: 'x-column-header-text-inner'});
  label.rect = {x: 400, y: 120, width: 80, height: 24};
  f.globals.window = f.globals;
  f.globals.MouseEvent = class { constructor(type, options) { Object.assign(this, {type}, options); } };
  let direction;
  const events = [];
  let gestures = 0;
  let bareClicks = 0;
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  f.store.getSorters = () => ({getRange: () => direction ? [
    {getProperty: () => 'Type', getDirection: () => 'DESC'},
    {getProperty: () => property, getId: () => property ?? 'FileName', getDirection: () => direction},
  ] : [
    {getProperty: () => 'Type', getDirection: () => 'DESC'},
    {getProperty: () => null, getDirection: () => 'ASC'},
  ]});
  label.click = () => { bareClicks++; };
  label.dispatchEvent = event => {
    assert.equal(event.bubbles && event.cancelable && !!event.view, true);
    assert.deepEqual([event.button, event.clientX, event.clientY], [0, 440, 132]);
    events.push(event.type);
    if (event.type !== 'click') return;
    assert.deepEqual(events.splice(0), ['mousedown', 'mouseup', 'click']);
    gestures++;
    header.classList.remove('x-column-header-sort-' + direction);
    direction = direction ? (direction === 'DESC' ? 'ASC' : 'DESC') : first;
    header.classList.add('x-column-header-sort-' + direction);
    const records = f.store.getRange();
    if (records.includes(smaller)) {
      const smallerFirst = direction === smallerFirstDirection;
      records.splice(2, 2, ...(smallerFirst ? [smaller, f.item] : [f.item, smaller]));
    }
  };
  return {...f, checkedPaths, smallerFirstDirection, header, label, gestures: () => gestures, bareClicks: () => bareClicks};
}

for (const [column, tid, property, first] of [
  ['size', 'colSize', 'Size', 'DESC'], ['name', 'colName', null, 'ASC'],
  ['checked', 'colCheck', 'Checked', 'DESC'], ['type', 'colFileType', 'FileType', 'ASC'],
  ['path', 'colFilePath', 'FilePath', 'ASC'], ['modified', 'colLastChangeDate', 'Time', 'DESC'],
  ['read_only', 'colReadOnly', 'ReadOnly', 'DESC'],
]) test('sorts ' + column + ' through the ExtJS header gesture', async () => {
  const f = sortFixture(column, tid, property, first);
  for (const direction of [first, first === 'ASC' ? 'DESC' : 'ASC', first]) {
    const result = await f.run('sort', {column});
    assert.equal(f.bareClicks(), 0);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.columns.find(header => header.column === column), {column, direction});
    assert.deepEqual(result.output.sorters.at(-1), {property, direction});
    assert.deepEqual(result.output.entries.filter(entry => entry.checked).map(entry => entry.path), f.checkedPaths);
    const smallerFirst = direction === f.smallerFirstDirection;
    assert.deepEqual(result.output.entries.filter(entry => entry.kind === 'file').map(entry => entry.size_bytes),
      smallerFirst ? [0, 27] : [27, 0]);
  }
  assert.equal(f.gestures(), 3);
});

test('makes the default name order explicit once and repeats without a gesture', async () => {
  const f = sortFixture('name', 'colName', null, 'ASC');
  for (const effect of [true, false]) {
    const result = await f.run('sort', {column: 'name', direction: 'ASC'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.effect_possible, effect);
    assert.deepEqual(result.output.columns, [{column: 'name', direction: 'ASC'}]);
    assert.deepEqual(result.output.sorters, [{property: 'Type', direction: 'DESC'}, {property: null, direction: 'ASC'}]);
    assert.equal(f.gestures(), 1);
  }
});

test('waits for the first native size sort before advancing to the requested direction', async () => {
  const f = sortFixture('size', 'colSize', 'Size', 'DESC');
  f.selection.push(f.item);
  f.position.record = f.item;
  f.folder.data.Checked = true;
  const getSorters = f.store.getSorters;
  const baseline = getSorters().getRange();
  let waited = false;
  f.store.getSorters = () => f.gestures() === 1 && !waited ? {getRange: () => baseline} : getSorters();
  f.page.waitForTimeout = () => {
    if (f.gestures() === 2 && waited) return;
    assert.equal(f.gestures(), 1);
    assert.equal(waited, false);
    waited = true;
  };
  const result = await f.run('sort', {column: 'size', direction: 'ASC'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(f.gestures(), 2);
  assert.equal(waited, true);
  assert.deepEqual(result.output.columns, [{column: 'size', direction: 'ASC'}]);
  assert.deepEqual(result.output.sorters.at(-1), {property: 'Size', direction: 'ASC'});
  assert.deepEqual(result.output.entries.map(entry => entry.name), ['..', 'Sub', 'small.csv', name]);
  assert.deepEqual(result.output.entries.filter(entry => entry.selected).map(entry => entry.name), [name]);
  assert.deepEqual(result.output.entries.filter(entry => entry.focused).map(entry => entry.name), [name]);
  assert.deepEqual(result.output.entries.filter(entry => entry.checked).map(entry => entry.name), ['Sub']);
});

test('rejects invalid directions, mismatched arrows and hidden sort columns before a gesture', async () => {
  const f = sortFixture('size', 'colSize', 'Size', 'DESC');
  for (const direction of ['ascending', 'asc', null]) {
    await assert.rejects(() => f.run('sort', {column: 'size', direction}), /Invalid parameters.*direction/);
  }
  await assert.rejects(() => f.run('inspect', {direction: 'ASC'}), /Direction is only supported by sort/);
  f.header.classList.add('x-column-header-sort-DESC');
  assert.equal((await f.run('sort', {column: 'size', direction: 'DESC'})).status, 'NOT_APPLIED');
  f.header.style.display = 'none';
  assert.equal((await f.run('sort', {column: 'size', direction: 'ASC'})).status, 'NOT_APPLIED');
  assert.equal(f.gestures(), 0);
});

for (const [change, mutate] of [
  ['a replacement store', f => { f.components.get(f.grid.id).getStore = () => ({...f.store}); }],
  ['a new load', f => { f.store.loadCount++; }],
  ['an incomplete model', f => { f.store.getTotalCount = () => 5; }],
  ['a missing file', f => {
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) {
      collection.items.splice(collection.items.findIndex(record => record.data.FileName === 'small.csv'), 1);
    }
    f.store.getCount = f.store.getTotalCount = () => 3;
  }],
  ['changed selection', f => { f.selection.push(f.item); }],
  ['changed marks', f => { f.item.data.Checked = true; }],
  ['a hidden header', f => { f.header.style.display = 'none'; }],
]) test('does not advance an exact sort after ' + change, async () => {
  const f = sortFixture('size', 'colSize', 'Size', 'DESC');
  const dispatch = f.label.dispatchEvent;
  f.label.dispatchEvent = event => {
    dispatch(event);
    if (event.type === 'click') mutate(f);
  };
  const result = await f.run('sort', {column: 'size', direction: 'ASC'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
  assert.equal(f.gestures(), 1);
});

test('recovery cannot advance an exact sort after the first direction was unconfirmed', async () => {
  const f = sortFixture('size', 'colSize', 'Size', 'DESC');
  const getSorters = f.store.getSorters;
  const baseline = getSorters().getRange();
  f.store.getSorters = () => ({getRange: () => baseline});
  const result = await f.run('sort', {column: 'size', direction: 'ASC'});
  const recover = await observeRecovery(f, result, tabTid);
  f.store.getSorters = getSorters;
  await assert.rejects(() => recover('recover-intermediate-sort'), /does not prove/);
  await assert.rejects(() => f.run('sort', {column: 'size', direction: 'ASC'}), /pending Dock operation/);
  assert.equal(f.gestures(), 1);
});

test('recovery reads late confirmation of a single sort gesture', async () => {
  const f = sortFixture('size', 'colSize', 'Size', 'DESC');
  const getSorters = f.store.getSorters;
  f.store.getSorters = () => ({getRange: () => [{getProperty: () => 'Size', getDirection: () => 'ASC'}]});
  const result = await f.run('sort', {column: 'size', direction: 'DESC'});
  const recover = await observeRecovery(f, result, tabTid);
  f.store.getSorters = getSorters;
  const recovered = await recover('recover-final-sort');
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(recovered.operation_id, result.operation_id);
  assert.deepEqual(recovered.output.sorters.at(-1), {property: 'Size', direction: 'DESC'});
  assert.equal(f.runtime.hasUnsettledWork(), false);
  assert.equal(f.gestures(), 1);
});

for (const [label, args, late] of [
  ['returns from Files to the prepared scenario without closing either tab', {}, false],
  ['returns from Files to the prepared scenario without a directory', {directory: undefined}, false],
  ['recovers a late return to the prepared scenario without repeating it', {}, true],
]) test(label, async () => {
  const f = storageFixture();
  const filesTab = f.main.Items.Workspace.getActiveTab().tab.el.dom;
  let clicks = 0;
  let mask;
  f.tab.click = () => {
    clicks++;
    filesTab.classList.remove('x-tab-active');
    f.tab.classList.add('x-tab-active');
    f.main.Items.Workspace.getActiveTab = () => f.card;
    if (late) mask = holdTransition(f);
  };
  let result = await f.run('return', args);
  if (late) {
    const recover = await observeRecovery(f, result, workspaceTabs + '-1');
    mask.remove();
    result = await recover('recover-return');
    assert.equal(result.cleanup_complete, true);
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, f.tab.getAttribute('data-tid'));
  assert.equal(result.output.directory, null);
  assert.equal(result.effect_possible, true);
  const alreadyThere = await f.run('return', {directory: undefined, tab_tid: result.output.tab_tid});
  assert.equal(alreadyThere.status, 'NOT_APPLIED');
  assert.equal(alreadyThere.error.code, 'STORAGE_BROWSE_PRECONDITION');
  assert.equal(alreadyThere.effect_possible, false);
  assert.equal(f.tab.isConnected, true);
  assert.equal(filesTab.isConnected, true);
  assert.equal(clicks, 1);
});

test('refuses to return from Files when the supplied directory differs', async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  f.tab.click = () => assert.fail('The scenario tab must not be activated');
  const result = await f.run('return', {directory: '/'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'STORAGE_BROWSE_PRECONDITION');
  assert.equal(result.effect_possible, false);
  assert.equal(f.main.Items.Workspace.getActiveTab(), active);
});

function mountFavorites(f, paths, storeOptions, active = f.main.Items.Workspace.getActiveTab()) {
  const suffix = active.tab.el.dom.getAttribute('data-tid').slice(workspaceTabs.length);
  const tid = 'MF;TF' + suffix + ';FavoritesForm';
  const root = f.addElement(active.el?.dom ?? f.document.body, 'div', {tid});
  const records = paths.map((path, index) => {
    const folder = path.endsWith('/');
    const Title = path.replace(/\/$/, '').split('/').at(-1);
    return {internalId: 'fav-record-' + index, data: {
      id: index + 1, Title, Description: path, Data: {data: {qtip: path}}, Deletable: true,
      IconCls: folder ? 'listviewform-image-folder-shortcut' : 'bg-icon-file-txt',
    }};
  });
  const store = f.makeStore(records, storeOptions);
  store.getRange = () => store.getData().items;
  const nodes = new Map();
  const selection = [];
  const list = f.addElement(root, 'div', {tid: tid + ';cntTile;ListView;tbl', ext: {
    $className: 'Ext.view.Table',
    getStore: () => store, getNode: record => nodes.get(record),
    getRecord: node => [...nodes].find(([, el]) => el === node)?.[0],
    getSelectionModel: () => ({getSelection: () => selection}),
  }});
  for (const record of records) {
    const node = f.addElement(list, 'div', {text: record.data.Title});
    node.setAttribute('data-recordid', record.internalId);
    node.rect = {x: 300, y: 30 + 40 * nodes.size, width: 120, height: 28};
    node.click = () => selection.splice(0, selection.length, record);
    nodes.set(record, node);
  }
  const table = f.addElement(root, 'button', {tid: tid + ';btnTable', ext: {pressed: true}});
  const tiles = f.addElement(root, 'button', {tid: tid + ';btnTile', ext: {pressed: false}});
  const activate = () => {
    active.Controller.FController = {};
    f.formEl.style.display = 'none';
    root.style.display = '';
  };
  activate();
  return {root, store, records, nodes, selection, list, table, tiles, activate};
}

function addBrowseTab(f, suffix, active = false) {
  const tab = f.addElement(f.document.body, 'div', {tid: workspaceTabs + suffix,
    className: active ? 'x-tab-active' : ''});
  const card = {tab: {el: {dom: tab}}, Controller: {}};
  f.main.Items.Workspace.items.items.push(card);
  return card;
}

function mountBrowseFiles(f, card, path, nativeForm) {
  const suffix = card.tab.el.dom.getAttribute('data-tid').slice(workspaceTabs.length);
  const prefix = 'MF;TF' + suffix;
  const tid = prefix + ';FileStorageForm';
  const root = f.addElement(f.document.body, 'div', {tid});
  const bar = f.addElement(root, 'div', {tid: prefix + ';NavigationBar;NavigationPanel'});
  let breadcrumb = 'Сервер';
  for (const label of ['Файлы', ...path.split('/').filter(Boolean)]) {
    breadcrumb += '>' + label;
    const crumb = f.addElement(bar, 'div', {tid: prefix + ';cnrNaviMode;b.s_' + breadcrumb});
    f.addElement(crumb, 'div', {text: label, className: 'x-btn-inner-default-toolbar-small'});
  }
  const store = Object.assign(f.makeStore([]), {
    $className: 'bg.filedialog.FileStore', getSorters: () => ({getRange: () => []}),
  });
  f.addElement(root, 'div', {tid: tid + ';pnlFileStorage;tbl', ext: {
    getStore: () => store, getSelectionModel: () => ({getSelection: () => []}), getNodes: () => [],
  }});
  card.Controller.FController = Object.assign(new nativeForm.constructor(), {
    FView: {el: {dom: root}},
    FFileSenderManager: Object.assign(new f.sender.constructor(), {CurrentDirectory: path}),
  });
  return root;
}

function setupOpenFromFavorites(f, {reuse = true, otherDirectory = directory} = {}) {
  const setup = setupFilesOpen(f, {reuse});
  const workspace = f.main.Items.Workspace;
  const nested = addBrowseTab(f, '-2');
  mountBrowseFiles(f, nested, otherDirectory, setup.filesCard.Controller.FController).style.display = 'none';
  const sourceCard = addBrowseTab(f, '-4', true);
  const {root} = mountFavorites(f, [], {}, sourceCard);
  class FavoritesForm {}
  sourceCard.Controller.FController = Object.assign(new FavoritesForm(), {FView: {el: {dom: root}}});
  f.tab.classList.remove('x-tab-active');
  workspace.getActiveTab = () => sourceCard;
  const activate = setup.button.click;
  setup.button.click = () => {
    sourceCard.tab.el.dom.classList.remove('x-tab-active');
    root.style.display = 'none';
    activate();
  };
  return {...setup, workspace, sourceCard, nested,
    open: () => f.run('open', {directory: '/', tab_tid: workspaceTabs + '-4'})};
}

for (const reuse of [false, true]) test(
  'open from a Files subfolder ' + (reuse ? 'refuses a previously existing root tab' : 'confirms a new root tab'), async () => {
    const f = storageFixture(undefined, 3);
    const {button, clicks, filesCard} = setupFilesOpen(f, {reuse});
    const workspace = f.main.Items.Workspace;
    const sourceCard = addBrowseTab(f, '-2', true);
    mountBrowseFiles(f, sourceCard, directory, filesCard.Controller.FController);
    f.tab.classList.remove('x-tab-active');
    workspace.getActiveTab = () => sourceCard;
    const activate = button.click;
    button.click = () => {
      sourceCard.tab.el.dom.classList.remove('x-tab-active');
      activate();
    };
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

    const result = await f.run('open', {directory: '/', tab_tid: tabTid});
    assert.equal(clicks(), 1);
    assert.ok(sourceCard.tab.el.dom.isConnected);
    assert.equal(sourceCard.Controller.FController.FFileSenderManager.CurrentDirectory, directory);
    assert.equal(result.status, reuse ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result));
    if (reuse) assert.equal(result.output.recovery_tab, undefined);
    else assert.equal(result.output.tab_tid, workspaceTabs + '-3');
  });

for (const reuse of [false, true]) test(
  'open from Favorites confirms ' + (reuse ? 'the unique existing Files root alongside a subfolder' : 'a new Files root'), async () => {
    const f = storageFixture(undefined, 3);
    const {open, workspace, filesCard, clicks} = setupOpenFromFavorites(f, {reuse});
    const before = [...workspace.items.items];
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

    const result = await open();
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    assert.equal(result.output.tab_tid, workspaceTabs + '-3');
    assert.equal(result.output.directory, '/');
    assert.equal(result.output.package_saved, false);
    assert.equal(clicks(), 1);
    assert.deepEqual(workspace.items.items, reuse ? before : [...before, filesCard]);
    assert.ok(before.every(card => card.tab.el.dom.isConnected));
  });

for (const mode of ['two existing roots', 'no existing root', 'replaced Files form', 'replaced Favorites controller',
  'replaced prepared workflow', 'replaced session', 'Favorites DOM without a native form']) test(
  'open from Favorites refuses reuse with ' + mode, async () => {
    const f = storageFixture(undefined, 3);
    const {open, button, clicks, filesCard, sourceCard} = setupOpenFromFavorites(f, {
      otherDirectory: mode === 'two existing roots' ? '/' : directory,
    });
    const form = filesCard.Controller.FController;
    if (mode === 'no existing root') f.sender.CurrentDirectory = directory;
    if (mode === 'Favorites DOM without a native form') sourceCard.Controller.FController = {};
    const activate = button.click;
    button.click = () => {
      activate();
      if (mode === 'replaced Files form')
        filesCard.Controller.FController = Object.assign(new form.constructor(), form);
      if (mode === 'replaced Favorites controller') sourceCard.Controller = {...sourceCard.Controller};
      if (mode === 'replaced prepared workflow') f.card.Controller.Node.data.node = {};
      if (mode === 'replaced session') f.main.FMapTree.FServerConnection.Session = {};
    };
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

    const result = await open();
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.output.recovery_tab, undefined);
    assert.equal(clicks(), 1);
  });

test('recovers the bound Favorites-to-root transition when the Files model becomes ready late', async t => {
  const f = storageFixture(undefined, 3);
  const {open, clicks, nested} = setupOpenFromFavorites(f);
  const targetTid = workspaceTabs + '-3';
  t.mock.timers.enable({apis: ['Date'], now: 5000});
  f.globals.Date = Date;
  f.store.isLoading = () => true;
  f.page.waitForTimeout = () => t.mock.timers.tick(10000);

  const pending = await open();
  assert.equal(Date.now(), 15000);
  assert.deepEqual(pending.output.recovery_tab, {tab_tid: targetTid, prefix: 'MF;TF-3'});
  const recover = await observeRecovery(f, pending, targetTid);
  f.store.isLoading = () => false;
  const otherSender = nested.Controller.FController.FFileSenderManager;
  otherSender.CurrentDirectory = '/';
  await assert.rejects(() => recover('ambiguous-root'), /does not prove/);
  otherSender.CurrentDirectory = directory;

  const result = await recover('recover-favorites-root');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, targetTid);
  assert.equal(result.output.directory, '/');
  assert.equal(result.output.package_saved, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.runtime.hasUnsettledWork(), false);
  assert.equal(clicks(), 1);
});

test('Favorites on the prepared tab still requires a new Files tab', async () => {
  const f = storageFixture();
  const {open, clicks} = setupFilesOpen(f, {reuse: true});
  mountFavorites(f, []);
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };

  const result = await open();
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.output.recovery_tab, undefined);
  assert.equal(clicks(), 1);
});

test('reads exact scoped bookmark paths and distinguishes equal titles', async () => {
  const f = storageFixture();
  const paths = [directory + '/Same.txt', directory + '/Sub/Same.txt', directory + '/Sub/', '/common/Same.txt'];
  const favorites = mountFavorites(f, paths);
  Object.assign(favorites.records.at(-1).data, {Description: 'System bookmark', Title: 'System'});
  const result = await f.run('favorites', {directory: undefined});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.favorites, {
    view: 'table', count: 3, entries: [
      {name: 'Same.txt', path: paths[0], kind: 'file'},
      {name: 'Same.txt', path: paths[1], kind: 'file'},
      {name: 'Sub', path: paths[2], kind: 'folder'},
    ],
  });
  favorites.records[0].data.Data.data.qtip = paths[1];
  const mismatch = await f.run('favorites', {directory: undefined});
  assert.equal(mismatch.status, 'NOT_APPLIED');
});

for (const [label, options, tamper] of [
  ['buffered', {buffered: true}],
  ['remote-filtered', {remoteFilter: true}],
  ['paged', {enablePaging: true}],
  ['filtered without a source', {filtered: true}, store => { store.getData().getSource = () => null; }],
  ['range/count mismatch', {}, store => { store.getRange = () => []; }],
]) test('rejects an incomplete Favorites store: ' + label, async () => {
  const f = storageFixture();
  const {store} = mountFavorites(f, [directory + '/Same.txt'], options);
  tamper?.(store);
  const result = await f.run('favorites', {directory: undefined});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.favorites, undefined);
});

test('opens FavoritesForm from Files without a directory', async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const path = directory + '/Same.txt';
  const favorites = mountFavorites(f, [path]);
  active.Controller.FController = form;
  f.formEl.style.display = '';
  favorites.root.style.display = 'none';
  const local = f.addElement(f.document.body, 'span', {
    tid: filesTid + ';MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText', text: 'Избранное',
  });
  local.click = favorites.activate;

  const mismatch = await f.run('favorites_open', {directory: '/'});
  assert.equal(mismatch.status, 'NOT_APPLIED');
  assert.equal(mismatch.error.code, 'STORAGE_BROWSE_PRECONDITION');
  assert.equal(favorites.root.style.display, 'none');

  const result = await f.run('favorites_open', {directory: undefined});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(favorites.root.style.display, '');
  assert.equal(result.output.favorites.entries[0].path, path);
});

test('opens Favorites through the exact Files tree entry when the shell entry is also visible', async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const favorites = mountFavorites(f, [directory + '/Same.txt'], {loaded: false, totalCount: 0});
  favorites.store.getData().getSource = () => null;
  favorites.root.style.display = 'none';
  active.Controller.FController = form;
  f.formEl.style.display = '';
  const key = ';MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText';
  const global = f.addElement(f.document.body, 'span', {tid: 'MF' + key, text: 'Избранное'});
  const local = f.addElement(f.document.body, 'span', {tid: prefix + ';FileStorageForm' + key, text: 'Избранное'});
  global.click = () => assert.fail('The shell entry must not shadow the Files tree');
  let clicks = 0;
  let mask;
  local.click = () => {
    clicks++;
    f.page.waitForTimeout = () => {
      favorites.activate();
      favorites.list.remove();
      f.page.waitForTimeout = () => {
        favorites.root.appendChild(favorites.list);
        mask = holdTransition(f);
      };
    };
  };
  const lost = await f.run('favorites_open');
  const recover = await observeRecovery(f, lost, tabTid);
  mask.remove();
  const result = await recover('recover-same-tab-favorites');
  assert.equal(result.operation_id, lost.operation_id);
  assert.equal(clicks, 1);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.directory, null);
  assert.equal(result.output.favorites.entries[0].path, directory + '/Same.txt');
});

for (const mode of ['ready', 'bound but masked', 'unbound before expiry']) test(
  'opens Favorites from the prepared scenario: ' + mode, async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  const activeTab = active.tab.el.dom;
  const favorites = mountFavorites(f, [directory + '/Same.txt']);
  const scenarioTid = f.tab.getAttribute('data-tid');
  const activate = (card, tab) => {
    f.main.Items.Workspace.getActiveTab = () => card;
    activeTab.classList.remove('x-tab-active');
    f.tab.classList.remove('x-tab-active');
    tab.classList.add('x-tab-active');
    favorites.root.style.display = tab === f.tab ? 'none' : '';
  };
  activate(f.card, f.tab);
  activeTab.remove();
  const showFavorites = () => {
    f.document.body.appendChild(activeTab);
    activate(active, activeTab);
  };
  f.tab.click = () => activate(f.card, f.tab);
  const toolbar = f.addElement(f.document.body, 'div', {tid: 'MF;cntMain;tlbMainToolbar'});
  const navigator = f.addElement(toolbar, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnNavigator', ext: {}});
  let expansions = 0;
  let favoritesClicks = 0;
  let mask;
  navigator.click = () => {
    const treeTid = 'MF;MapTreeForm';
    const branch = treeTid + ';colNavigation_Сервер>Файлы';
    const server = {get: () => 'Сервер'};
    const files = {parentNode: server, get: () => 'Файлы', isExpanded: () => expansions > 0};
    const store = {$className: 'bg.app.MapTreeStore', getRoot: () => ({cascadeBy: visit => visit(files)})};
    f.addElement(f.document.body, 'div', {tid: treeTid + ';tree', ext: {getStore: () => store}});
    const expander = f.addElement(f.document.body, 'span', {tid: branch + ';TreeExpander'});
    expander.click = () => {
      expansions++;
      const favorite = f.addElement(f.document.body, 'span', {
        tid: branch + '>Избранное;TreeText', text: 'Избранное',
      });
      favorite.click = () => {
        favoritesClicks++;
        if (mode === 'ready') {
          f.page.waitForTimeout = () => showFavorites();
        } else {
          if (mode === 'bound but masked') showFavorites();
          mask = holdTransition(f);
          const expire = f.page.waitForTimeout;
          f.page.waitForTimeout = () => { f.page.waitForTimeout = expire; };
        }
      };
    };
  };
  let opened = await f.run('favorites_open', {directory: undefined, tab_tid: scenarioTid});
  if (mode === 'unbound before expiry') {
    showFavorites();
    mask.remove();
    const recover = await observeRecovery(f, opened, tabTid);
    await assert.rejects(() => recover('unbound-favorites'), /Observe the original module tab/);
    assert.equal(favoritesClicks, 1);
    assert.equal(f.runtime.hasUnsettledWork(), true);
    return;
  }
  if (mode === 'bound but masked') {
    const recover = await observeRecovery(f, opened, tabTid);
    const originalId = opened.operation_id;
    mask.remove();

    const foreign = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-3'});
    activate({...active, tab: {el: {dom: foreign}}}, foreign);
    const foreignObservation = await f.runtime.observe({scope: 'roots'});
    await assert.rejects(() => recover('foreign-favorites-observation', foreignObservation), /Observe the original module tab/);
    foreign.remove();
    const tab = active.tab;
    activeTab.remove();
    const replacement = f.addElement(f.document.body, 'div', {tid: tabTid});
    active.tab = {el: {dom: replacement}};
    activate(active, replacement);
    await assert.rejects(() => recover('same-tid-favorites-replacement'), /does not prove/);
    replacement.remove();
    active.tab = tab;
    f.document.body.appendChild(activeTab);
    activate(active, activeTab);

    const previousDocument = f.prep.id;
    f.prep.id = 'foreign-document';
    await assert.rejects(() => recover('foreign-favorites-document'), /does not prove/);
    f.prep.id = previousDocument;
    const connection = f.main.FMapTree.FServerConnection;
    const previousSession = connection.Session;
    connection.Session = {};
    await assert.rejects(() => recover('foreign-favorites-session'), /does not prove/);
    connection.Session = previousSession;

    const receipts = f.prep.receipts;
    const [prepareId, prepared] = [...receipts].find(([, receipt]) => receipt.phase === 'verified');
    receipts.set(prepareId, {...prepared});
    await assert.rejects(() => recover('foreign-favorites-preparation'), /does not prove/);
    receipts.set(prepareId, prepared);

    const view = f.globals.Ext.getCmp(favorites.list.id);
    const getStore = view.getStore;
    const otherStore = f.makeStore(favorites.records);
    view.getStore = () => otherStore;
    await assert.rejects(() => recover('foreign-favorites-store'), /does not prove/);
    view.getStore = getStore;
    assert.equal(f.runtime.hasUnsettledWork(), true);
    opened = await recover('recover-favorites');
    assert.equal(opened.operation_id, originalId);
    assert.equal(opened.cleanup_complete, true);
    assert.deepEqual(opened.output.favorites?.entries.map(entry => entry.path), [directory + '/Same.txt']);
    assert.equal(f.runtime.hasUnsettledWork(), false);
  }
  assert.equal(favoritesClicks, 1);
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened));
  assert.equal(opened.output.tab_tid, tabTid);
  assert.equal(expansions, 1);
  const returned = await f.run('return', {directory: undefined});
  assert.equal(returned.status, 'SUCCEEDED', JSON.stringify(returned));
  assert.equal(returned.output.tab_tid, scenarioTid);
  assert.equal(activeTab.isConnected, true);
});

test('changing the Favorites view cannot recover from another Favorites tab', async () => {
  const f = storageFixture();
  const sourceCard = f.main.Items.Workspace.getActiveTab();
  const sourceTab = sourceCard.tab.el.dom;
  const path = directory + '/Same.txt';
  const original = mountFavorites(f, [path]);
  const otherTid = workspaceTabs + '-3';
  const otherTab = f.addElement(f.document.body, 'div', {tid: otherTid, className: 'x-tab'});
  const otherCard = {Controller: {FController: {}}, tab: {el: {dom: otherTab}}};
  let clicks = 0;
  let mask;
  original.tiles.click = () => {
    clicks++;
    sourceTab.classList.remove('x-tab-active');
    otherTab.classList.add('x-tab-active');
    f.main.Items.Workspace.getActiveTab = () => otherCard;
    original.root.style.display = 'none';
    const other = mountFavorites(f, [path]);
    for (const element of [other.root, other.list, other.table, other.tiles]) {
      element.setAttribute('data-tid', element.getAttribute('data-tid').replace(prefix, 'MF;TF-3'));
    }
    mask = holdTransition(f);
  };
  const result = await f.run('favorites_view', {directory: undefined, view: 'tile'});
  const recover = await observeRecovery(f, result, otherTid);
  mask.remove();
  await assert.rejects(() => recover('no-cross-tab-view-change'), /Observe the original module tab/);
  assert.equal(f.runtime.hasUnsettledWork(), true);
  assert.equal(clicks, 1);
});

function favoriteMenu(f, target, suffix, label, action, nativeLabel) {
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  const menu = f.addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu',
    ext: {$className: 'Ext.menu.Menu', hide: () => { menu.style.display = 'none'; }}});
  menu.style.display = 'none';
  const item = f.addElement(menu, 'button', {tid: 'mn;' + suffix, text: label, ext: {text: nativeLabel}});
  target.dispatchEvent = event => {
    if (event.type === 'contextmenu') menu.style.display = '';
  };
  item.click = () => {
    menu.style.display = 'none';
    action();
  };
}

function favoritePrompt(f, message, yes, no, approve, reject = () => {}, prefix = 'msgbox') {
  const box = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box',
    attrs: {role: 'alertdialog', 'aria-modal': 'true'},
    ext: {$className: 'Ext.window.MessageBox', getTitle: () => 'Loginom 7.4.2'}});
  f.addElement(box, 'span', {tid: prefix + ';p.h;p.t', text: 'Loginom 7.4.2'});
  f.addElement(box, 'div', {tid: prefix + ';cnt;cnt;cmp', text: message});
  for (const [key, label, callback] of [['yes', yes, approve], ['no', no, reject]]) {
    const button = f.addElement(box, 'button', {tid: prefix + ';tlb;' + key, text: label, ext: {}});
    button.click = () => { box.remove(); callback(); };
  }
  return box;
}

for (const mode of ['new', 'reuse', 'foreign dialog', 'foreign menu', 'non-modal',
  'extra mask', 'mask text', 'drop another tab']) test('C11 navigator from the prepared scenario: ' + mode, async () => {
  const f = storageFixture();
  const workspace = f.main.Items.Workspace;
  const destination = workspace.getActiveTab();
  const destinationTab = destination.tab.el.dom;
  const favorites = mountFavorites(f, [directory + '/Same.txt']);
  const preparedTid = f.tab.getAttribute('data-tid');
  const sibling = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-4'});
  const reuse = mode === 'reuse' || mode === 'drop another tab';
  if (reuse) assert.equal((await f.run('favorites', {directory: undefined})).status, 'SUCCEEDED');
  else destinationTab.remove();
  destinationTab.classList.remove('x-tab-active');
  favorites.root.style.display = 'none';
  f.tab.classList.add('x-tab-active');
  workspace.getActiveTab = () => f.card;
  const toolbar = f.addElement(f.document.body, 'div', {tid: 'MF;cntMain;tlbMainToolbar'});
  const navigator = f.addElement(toolbar, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnNavigator', ext: {}});
  let opens = 0;
  let pollsAfterOpen = 0;
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  navigator.click = () => {
    const panel = f.addElement(f.document.body, 'div', {tid: 'MF;MapTreeForm',
      ext: {$className: 'bg.app.view.MapTreeForm', modal: mode !== 'non-modal', floating: true}});
    const mask = f.addElement(f.document.body, 'div', {className: 'x-mask x-border-box',
      text: mode === 'mask text' ? 'Загрузка' : ''});
    if (mode === 'extra mask') f.addElement(toolbar, 'div', {className: 'x-mask'});
    if (mode === 'foreign dialog') f.showErrorDialog();
    if (mode === 'foreign menu') f.addElement(f.document.body, 'div', {className: 'x-menu'});
    const entry = f.addElement(panel, 'span', {
      tid: 'MF;MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText', text: 'Избранное',
    });
    entry.click = () => {
      opens++;
      if (!reuse) f.document.body.appendChild(destinationTab);
      if (mode === 'drop another tab') sibling.remove();
      f.tab.classList.remove('x-tab-active');
      destinationTab.classList.add('x-tab-active');
      workspace.getActiveTab = () => destination;
      favorites.activate();
      f.page.waitForTimeout = () => {
        if (++pollsAfterOpen === 2) {
          mask.remove();
          panel.remove();
        }
        if (pollsAfterOpen > 3) throw Error('Fixture polling window ended');
      };
    };
  };
  const result = await f.run('favorites_open', {directory: undefined, tab_tid: preparedTid});
  if (mode === 'new' || mode === 'reuse') {
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.tab_tid, tabTid);
    assert.deepEqual(result.output.favorites.entries.map(entry => entry.path), [directory + '/Same.txt']);
    assert.equal(opens, 1);
    assert.equal(pollsAfterOpen, 2);
    assert.ok(f.tab.isConnected && sibling.isConnected);
  } else {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(opens, mode === 'drop another tab' ? 1 : 0);
  }
});

for (const [command, close] of [
  ['favorites_open', 'source'], ['favorite_add', 'source'], ['favorite_go', 'source'],
  ['favorites_open', 'prepared'], ['favorites_open', 'sibling'],
  ['favorite_go', 'prepared'], ['favorite_go', 'sibling'],
]) test('C11 existing destination for ' + command + ' when Studio closes ' + close, async () => {
  const f = storageFixture(undefined, 3);
  const workspace = f.main.Items.Workspace;
  const filesCard = workspace.getActiveTab();
  const filesTab = filesCard.tab.el.dom;
  const favoritesTab = f.addElement(f.document.body, 'div', {tid: tabTid});
  const favoritesCard = {Controller: {FController: {}}, tab: {el: {dom: favoritesTab}}};
  const sibling = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-4'});
  const path = f.item.data.FilePath;
  const favorites = mountFavorites(f, command === 'favorite_go' ? [path] : [], undefined, favoritesCard);
  const show = card => {
    const files = card === filesCard;
    filesTab.classList[files ? 'add' : 'remove']('x-tab-active');
    favoritesTab.classList[files ? 'remove' : 'add']('x-tab-active');
    f.formEl.style.display = files ? '' : 'none';
    favorites.root.style.display = files ? 'none' : '';
    workspace.getActiveTab = () => card;
  };
  show(favoritesCard);
  assert.equal((await f.run('favorites', {directory: undefined, tab_tid: tabTid})).status, 'SUCCEEDED');
  const go = command === 'favorite_go';
  const source = go ? favoritesTab : filesTab;
  let transitions = 0;
  const switchTab = () => {
    show(go ? filesCard : favoritesCard);
    if (go) {
      f.selection.push(f.item);
      f.position.record = f.item;
    }
    source.remove();
    if (close === 'prepared') f.tab.remove();
    if (close === 'sibling') sibling.remove();
    transitions++;
  };
  if (go) {
    favoriteMenu(f, favorites.nodes.get(favorites.records[0]), 'mn.i-1', 'Перейти', switchTab);
  } else {
    show(filesCard);
    const tree = f.addElement(f.formEl, 'span', {
      tid: 'MF;TF-3;FileStorageForm;MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText', text: 'Избранное',
    });
    tree.click = switchTab;
    if (command === 'favorite_add') {
      const cell = f.grid.children[0].children[0];
      cell.rect = {x: 400, y: 80, width: 120, height: 28};
      cell.click = () => f.selection.splice(0, f.selection.length, f.item);
      favoriteMenu(f, cell, 'btnAddToFavorites', 'Добавить в избранное', () => {
        const record = {data: {id: 1, Title: name, Description: path,
          Data: {data: {qtip: path}}, IconCls: 'bg-icon-file-txt'}};
        for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.push(record);
        favorites.store.getCount = () => 1;
        favorites.store.getTotalCount = () => 1;
      });
    }
  }
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  const result = await f.run(command, go ? {directory: undefined, path, tab_tid: tabTid}
    : command === 'favorite_add' ? {path} : {});
  assert.equal(transitions, 1);
  if (close !== 'source') {
    assert.equal(result.status, 'AMBIGUOUS');
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, (go ? filesTab : favoritesTab).getAttribute('data-tid'));
  assert.ok(!source.isConnected && f.tab.isConnected && sibling.isConnected);
  if (go) {
    assert.equal(result.output.bookmark_result, 'navigated');
    assert.equal(result.output.directory, directory);
  }
  if (command === 'favorite_add') {
    assert.equal(result.output.bookmark_result, 'added');
    assert.deepEqual(result.output.favorites.entries.map(entry => entry.path), [path]);
  }
});

for (const [mode, kind, confirm] of [
  ['remove', 'file', false], ['remove', 'file', true],
  ['missing', 'file', false], ['missing', 'file', true],
  ['missing', 'folder', false], ['missing', 'folder', true],
  ['no modal on FavoritesForm', 'file', true], ['no modal on TabForm', 'file', true],
  ['mask on MF', 'file', true], ['mask on another form', 'file', true],
  ['slow mask', 'file', true], ['mask text', 'file', true], ['combined mask', 'file', true],
  ['wrong question', 'file', true], ['extra button', 'folder', true],
]) test('C11 bookmark overlay: ' + mode + ', ' + kind + ', confirm=' + confirm, async () => {
  const f = storageFixture();
  const body = f.document.body;
  const query = f.document.querySelectorAll.bind(f.document);
  f.document.querySelectorAll = selector => body.matches(selector) ? [body, ...query(selector)] : query(selector);
  const active = f.main.Items.Workspace.getActiveTab();
  const tabForm = f.addElement(body, 'div', {tid: prefix});
  active.el = {dom: tabForm};
  const path = directory + '/Missing #2' + (kind === 'folder' ? '/' : '.txt');
  const favorites = mountFavorites(f, [path]);
  active.Controller.FController.View = {el: {dom: favorites.root}};
  const target = favorites.records[0];
  const removing = mode === 'remove';
  const maskClass = 'bg-mask-message';
  const orphanMaskHost = mode === 'no modal on TabForm' ? tabForm : favorites.root;
  if (mode.startsWith('no modal')) {
    orphanMaskHost.classList.add(maskClass);
    const observed = await f.run('favorites', {directory: undefined});
    assert.equal(observed.status, 'NOT_APPLIED');
    orphanMaskHost.classList.remove(maskClass);
  }
  let responses = 0;
  let polls = 0;
  const respond = approve => {
    responses++;
    if (approve) {
      for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.length = 0;
      favorites.store.getCount = () => 0;
      favorites.store.getTotalCount = () => 0;
      favorites.nodes.get(target).remove();
      favorites.selection.length = 0;
    }
  };
  favoriteMenu(f, favorites.nodes.get(target), removing ? 'btnDelete' : 'mn.i-1',
    removing ? 'Убрать из избранного' : 'Перейти', () => {
      if (mode.startsWith('no modal')) {
        orphanMaskHost.classList.add(maskClass);
        return;
      }
      const message = removing ? 'Вы действительно хотите убрать выбранные элементы из "Избранного"?'
        : kind === 'folder'
          ? 'Не удалось найти папку "' + path + '".Возможно, она была переименована, перемещена или удалена.Вы хотите удалить её из списка избранных?'
          : 'Не удалось найти файл "' + path + '".Возможно, он был переименован, перемещен или удален.Вы хотите удалить его из списка избранных?';
      const box = favoritePrompt(f, mode === 'wrong question' ? message.replace('перемещен', 'скрыт') : message,
        removing ? 'Убрать' : 'Удалить', removing ? 'Нет' : 'Оставить',
        () => respond(true), () => respond(false), 'msgbox-1');
      if (mode === 'extra button') f.addElement(box, 'button', {tid: 'msgbox-1;tlb;cancel', text: 'Отмена'});
      favorites.root.classList.add(maskClass);
      if (!removing) tabForm.classList.add(maskClass);
      if (mode === 'mask on MF') body.classList.add(maskClass);
      if (mode === 'mask on another form') f.addElement(body, 'div', {className: maskClass});
      if (mode === 'slow mask') favorites.root.classList.add('bg-mask-slow');
      if (mode === 'mask text') favorites.root.classList.add('x-mask-msg');
      if (mode === 'combined mask') favorites.root.classList.add('x-mask');
    });
  f.page.waitForTimeout = () => {
    polls++;
    if (!responses || polls > 3) throw Error('Fixture polling window ended');
    favorites.root.classList.remove(maskClass);
    tabForm.classList.remove(maskClass);
  };
  const result = await f.run(removing ? 'favorite_remove' : 'favorite_go',
    {directory: undefined, path, ...(removing ? {confirm} : {on_missing: confirm ? 'remove' : 'keep'})});
  if (mode === 'remove' || mode === 'missing') {
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.bookmark_result, removing ? (confirm ? 'removed' : 'cancelled')
      : (confirm ? 'missing_removed' : 'missing_kept'));
    assert.equal(result.output.favorites.count, confirm ? 0 : 1);
    assert.equal(responses, 1);
    assert.ok(polls > 0);
  } else {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(responses, 0);
    if (mode.startsWith('no modal')) assert.equal(polls, 1);
  }
});

for (const filename of ['Same.txt', 'Same #1.txt', 'Отчёты #2/']) test(
  'removes just the exact bookmark after explicit confirmation: ' + filename, async () => {
  const f = storageFixture();
  const path = directory + '/Sub/' + filename;
  const namesake = directory + '/' + filename;
  const favorites = mountFavorites(f, [namesake, path, '/common/Same.txt']);
  const target = favorites.records[1];
  if (filename.includes('#')) {
    for (const invalid of [directory + '#/Sub/' + filename, '/outside/' + filename, directory + '/../' + filename,
      directory + '/%2e%2e/' + filename, 'https://example.test' + path, path.replace(/\/$/, '') + '//',
      '/' + filename, '//' + filename, directory + '/%23' + filename, directory + '/\x01' + filename,
      directory + '/' + 'x'.repeat(1024) + filename]) {
      await assert.rejects(() => f.run('favorite_remove', {directory: undefined, path: invalid, confirm: true}));
    }
    assert.deepEqual(favorites.selection, []);
    for (const mismatch of [path.toLowerCase(), path.endsWith('/') ? path.slice(0, -1) : path + '/']) {
      const refused = await f.run('favorite_remove', {directory: undefined, path: mismatch, confirm: true});
      assert.equal(refused.status, 'NOT_APPLIED');
      assert.equal(refused.effect_possible, false);
      assert.deepEqual(favorites.selection, []);
    }
  }
  let removed = 0;
  favoritePrompt(f, 'Предыдущий диалог', 'Да', 'Нет', () => {}).classList.add('x-hidden-offsets');
  const node = favorites.nodes.get(target);
  favoriteMenu(f, node, 'btnDelete', 'Убрать из избранногоDelete', () => {
    favoritePrompt(f, 'Вы действительно хотите убрать выбранные элементы из "Избранного"?', 'Убрать', 'Нет', () => {
      assert.deepEqual(favorites.selection, [target]);
      for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.splice(1, 1);
      favorites.store.getCount = () => 2;
      favorites.store.getTotalCount = () => 2;
      favorites.nodes.get(target).remove();
      favorites.selection.length = 0;
      removed++;
    }, undefined, 'msgbox-1');
  }, 'Убрать из избранного');
  const context = node.dispatchEvent;
  const click = node.click;
  const sequence = [];
  node.click = () => {
    assert.deepEqual(sequence.splice(0), ['mousedown', 'mouseup', 'click']);
    click();
  };
  node.dispatchEvent = event => {
    if (event.type === 'contextmenu') context(event);
    else sequence.push(event.type);
  };
  let ticks = 0;
  f.page.waitForTimeout = () => { if (++ticks > 6) throw Error('Fixture polling window ended'); };
  const cancelled = await f.run('favorite_remove', {directory: undefined, path, confirm: false});
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.equal(cancelled.output.bookmark_result, 'cancelled');
  assert.equal(cancelled.output.favorites.count, 2);
  assert.equal(removed, 0);
  f.loseReply();
  const result = await f.run('favorite_remove', {directory: undefined, path, confirm: true});
  assert.equal(result.status, 'AMBIGUOUS');
  const inspected = await f.runtime.inspect({operationId: result.operation_id});
  const outcome = inspected.output.outcome;
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(inspected));
  assert.equal(outcome.cleanup_complete, true);
  assert.deepEqual(outcome.output.favorites.entries.map(entry => entry.path), [namesake]);
  assert.equal(removed, 1);
});

for (const filename of [name, 'Данные #2.csv']) test(
  'going to an exact file bookmark verifies its parent and reports the actual focus: ' + filename, async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const path = directory + '/' + filename;
  const cell = f.grid.children[0].children[0];
  Object.assign(f.item.data, {FileName: filename, FilePath: path});
  cell.setAttribute('data-tid', filesTid + ';colName_' + filename.replace(/\s/g, '_'));
  cell.textContent = filename;
  const favorites = mountFavorites(f, [directory + '/Sub/' + filename, path]);
  let moves = 0;
  favoriteMenu(f, favorites.nodes.get(favorites.records[1]), 'mn.i-1', 'ПерейтиEnter', () => {
    moves++;
    assert.deepEqual(favorites.selection, [favorites.records[1]]);
    favorites.root.style.display = 'none';
    f.formEl.style.display = '';
    f.selection.push(f.item);
    f.position.record = f.item;
    f.store.loadCount++;
    active.Controller.FController = form;
  }, 'Перейти');
  const result = await f.run('favorite_go', {directory: undefined, path});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.directory, directory);
  assert.equal(result.output.bookmark_result, 'navigated');
  const entry = result.output.entries.find(entry => entry.path === path && entry.kind === 'file');
  assert.equal(entry?.selected, true);
  assert.equal(entry?.focused, true);
  assert.equal(moves, 1);
});

for (const [scenario, selected, focused, completes = false] of [
  ['waits for FileStorageSelect after the directory loads', null, null, true],
  ['times out when the target is selected without focus', 'item', null],
  ['times out when the target is focused without selection', null, 'item'],
  ['times out when the target stays unselected and unfocused', null, null],
  ['times out when another file owns the selection and focus', 'folder', 'folder'],
]) test('A86 favorite_go ' + scenario, async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const f = storageFixture();
  f.globals.Date = Date;
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const path = f.item.data.FilePath;
  const favorites = mountFavorites(f, [path]);
  // Reuse the second row to represent another ordinary file in the same directory.
  Object.assign(f.folder.data, {FileName: 'Other.txt', FilePath: directory + '/Other.txt', Type: 0});
  favoriteMenu(f, favorites.nodes.get(favorites.records[0]), 'mn.i-1', 'Перейти', () => {
    favorites.root.style.display = 'none';
    f.formEl.style.display = '';
    active.Controller.FController = form;
    f.store.loadCount++;
    if (selected) f.selection.push(f[selected]);
    if (focused) f.position.record = f[focused];
  });
  let waits = 0;
  f.page.waitForTimeout = () => {
    waits++;
    if (completes && waits === 1) {
      f.selection.push(f.item);
      f.position.record = f.item;
    } else {
      t.mock.timers.tick(10001);
    }
  };
  const result = await f.run('favorite_go', {directory: undefined, path});
  assert.equal(result.status, completes ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result));
  if (completes) {
    assert.equal(result.output.bookmark_result, 'navigated');
    assert.equal(result.output.directory, directory);
    const entry = result.output.entries.find(entry => entry.path === path && entry.kind === 'file');
    assert.deepEqual([entry?.selected, entry?.focused], [true, true]);
  } else {
    assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
  }
  assert.equal(waits, 1);
});

for (const [command, tid, label, hotkey] of [
  ['favorite_go', 'mn.i-1', 'Перейти', 'Enter'],
  ['favorite_remove', 'btnDelete', 'Убрать из избранного', 'Delete'],
]) {
  for (const [description, dom, cmp] of [
    ['mismatched native label', label, 'Другой пункт'],
    ['unexpected shortcut', label + 'Escape', label],
  ]) test('refuses a Favorites menu item with ' + description + ': ' + hotkey, async () => {
    const f = storageFixture();
    const path = directory + '/Same.txt';
    const favorites = mountFavorites(f, [path]);
    let clicks = 0;
    favoriteMenu(f, favorites.nodes.get(favorites.records[0]), tid, dom, () => { clicks++; }, cmp);
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
    const result = await f.run(command, {directory: undefined, path,
      ...(command === 'favorite_remove' ? {confirm: true} : {})});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(clicks, 0);
  });
}

test('continues in the exact Files directory returned by a folder bookmark with #', async () => {
  const f = storageFixture();
  const folderName = 'Отчёты #2';
  const destination = directory + '/' + folderName;
  const path = destination + '/';
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const favorites = mountFavorites(f, [directory + '/Sub/' + folderName + '/', path]);
  const target = favorites.records[1];
  const parentCrumb = f.bar.children.at(-1);
  const fileCell = f.grid.children[0].children[0];
  const subPath = destination + '/' + name;
  let crumb;
  let moves = 0;
  favoriteMenu(f, favorites.nodes.get(target), 'mn.i-1', 'Перейти', () => {
    moves++;
    assert.deepEqual(favorites.selection, [target]);
    favorites.root.style.display = 'none';
    f.formEl.style.display = '';
    active.Controller.FController = form;
    f.sender.CurrentDirectory = path;
    crumb = f.addElement(f.bar, 'button', {tid: prefix + ';cnrNaviMode;b.s_Сервер>Файлы>test-user>inputs>' + folderName});
    f.addElement(crumb, 'span', {text: folderName, className: 'x-btn-inner-default-toolbar-small'});
    f.parent.data.FilePath = directory + '/';
    f.item.data.FilePath = subPath;
    for (const model of [f.store.getData(), f.store.getData().getSource()]) model.items.splice(1, 1);
    f.store.getCount = () => 2;
    f.store.getTotalCount = () => 2;
    f.store.loadCount++;
  });
  for (const invalid of [destination + '/Other #3/', directory + '/../' + folderName + '/']) {
    await assert.rejects(() => f.run('favorite_go', {directory: undefined, path: invalid}),
      /outside the assigned directories/);
  }
  for (const mismatch of [destination, path.toLowerCase()]) {
    const refused = await f.run('favorite_go', {directory: undefined, path: mismatch});
    assert.equal(refused.status, 'NOT_APPLIED');
    assert.equal(refused.effect_possible, false);
  }
  assert.deepEqual(favorites.selection, []);
  assert.equal(moves, 0);

  const result = await f.run('favorite_go', {directory: undefined, path});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.bookmark_result, 'navigated');
  assert.equal(result.output.directory, destination);
  assert.deepEqual(result.output.entries.map(entry => [entry.path, entry.kind]), [
    [directory, 'parent'], [subPath, 'file'],
  ]);
  const current = ({output}) => ({directory: output.directory, tab_tid: output.tab_tid});
  const inspected = await f.run('inspect', current(result));
  assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected));
  assert.equal(inspected.output.directory, destination);
  assert.equal(inspected.output.complete, true);

  const refresh = f.addElement(f.formEl, 'button', {tid: filesTid + ';btnRefresh', ext: {}});
  let refreshes = 0;
  refresh.click = () => { refreshes++; f.store.loadCount++; };
  for (const invalid of ['/outside/' + folderName, directory + '/../' + folderName, destination + '/Child',
    directory + '/%2e%2e/' + folderName, destination + '/']) {
    await assert.rejects(() => f.run('refresh', {...current(inspected), directory: invalid}),
      /outside the assigned directories/);
  }
  const wrongAddress = await f.run('refresh', {...current(inspected), directory: destination + '0'});
  assert.equal(wrongAddress.status, 'NOT_APPLIED');
  assert.equal(wrongAddress.effect_possible, false);
  assert.equal(refreshes, 0);

  f.loseReply();
  const lost = await f.run('refresh', current(inspected));
  assert.equal(lost.status, 'AMBIGUOUS');
  const receipt = await f.runtime.inspect({operationId: lost.operation_id});
  const refreshed = receipt.output.outcome;
  assert.equal(refreshed.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.deepEqual(current(refreshed), current(inspected));
  assert.equal(refreshed.output.complete, true);
  assert.equal(refreshes, 1);

  let selections = 0;
  fileCell.click = () => {
    selections++;
    f.selection.push(f.item);
    f.position.record = f.item;
  };
  const selectionArgs = {...current(refreshed), name};
  for (const [field, value] of [['FilePath', directory + '/Sub/' + name], ['FileName', 'Replacement.csv'], ['Type', 2]]) {
    const prior = f.item.data[field];
    f.item.data[field] = value;
    const refused = await f.run('select', selectionArgs);
    assert.equal(refused.status, 'NOT_APPLIED');
    assert.equal(refused.effect_possible, false);
    f.item.data[field] = prior;
  }
  const count = f.store.getTotalCount;
  f.store.getTotalCount = () => 3;
  assert.equal((await f.run('select', selectionArgs)).status, 'NOT_APPLIED');
  f.store.getTotalCount = count;
  assert.equal(selections, 0);
  const selected = await f.run('select', selectionArgs);
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected));
  assert.deepEqual(selected.output.entries.filter(entry => entry.selected && entry.focused)
    .map(entry => [entry.path, entry.kind]), [[subPath, 'file']]);
  assert.equal(selections, 1);

  let ascents = 0;
  parentCrumb.click = () => {
    ascents++;
    crumb.remove();
    f.sender.CurrentDirectory = directory + '/';
    f.parent.data.FilePath = '/test-user/';
    f.item.data.FilePath = directory + '/' + name;
    f.store.loadCount++;
    f.selection.length = 0;
    delete f.position.record;
  };
  const parent = await f.run('navigate', {...current(selected), destination: directory});
  assert.equal(parent.status, 'SUCCEEDED', JSON.stringify(parent));
  assert.equal(parent.output.directory, directory);
  assert.equal(ascents, 1);

  let returns = 0;
  f.tab.click = () => {
    returns++;
    active.tab.el.dom.classList.remove('x-tab-active');
    f.tab.classList.add('x-tab-active');
    f.formEl.style.display = 'none';
    f.main.Items.Workspace.getActiveTab = () => f.card;
  };
  const returned = await f.run('return', current(parent));
  assert.equal(returned.status, 'SUCCEEDED', JSON.stringify(returned));
  assert.equal(returned.output.tab_tid, f.tab.getAttribute('data-tid'));
  assert.equal(returned.output.package_saved, false);
  assert.equal(returns, 1);
  assert.equal(moves, 1);
});

for (const filename of ['Missing #2.txt', 'Отчёты #2/']) test(
  'missing Favorites target is kept by default and can be removed explicitly: ' + filename, async () => {
  const f = storageFixture();
  const path = directory + '/' + filename;
  const favorites = mountFavorites(f, [path]);
  const target = favorites.records[0];
  const folder = filename.endsWith('/');
  const message = folder
    ? 'Не удалось найти папку "' + path + '".\nВозможно, она была переименована, перемещена или удалена.\n\nВы хотите удалить её из списка избранных?'
    : 'Не удалось найти файл "' + path + '".\nВозможно, он был переименован, перемещен или удален.\n\nВы хотите удалить его из списка избранных?';
  favoriteMenu(f, favorites.nodes.get(target), 'mn.i-1', 'Перейти', () => {
    favoritePrompt(f, message, 'Удалить', 'Оставить', () => {
      for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.length = 0;
      favorites.store.getCount = () => 0;
      favorites.store.getTotalCount = () => 0;
      favorites.nodes.get(target).remove();
      favorites.selection.length = 0;
    }, undefined, 'msgbox-1');
  });
  const kept = await f.run('favorite_go', {directory: undefined, path});
  assert.equal(kept.status, 'SUCCEEDED', JSON.stringify(kept));
  assert.equal(kept.output.bookmark_result, 'missing_kept');
  assert.deepEqual(kept.output.favorites.entries.map(entry => entry.path), [path]);
  const removed = await f.run('favorite_go', {directory: undefined, path, on_missing: 'remove'});
  assert.equal(removed.status, 'SUCCEEDED', JSON.stringify(removed));
  assert.equal(removed.output.bookmark_result, 'missing_removed');
  assert.equal(removed.output.favorites.count, 0);
});

for (const [kind, question] of [
  ['folder', 'Не удалось найти файл "{path}". Возможно, он был переименован, перемещен или удален. Вы хотите удалить его из списка избранных?'],
  ['file', 'Не удалось найти папку "{path}". Возможно, она была переименована, перемещена или удалена. Вы хотите удалить её из списка избранных?'],
  ['folder', 'Папка "{path}" недоступна. Удалить её из списка избранных?'],
]) test('rejects a mismatched missing bookmark question for a ' + kind + ': ' + question.split('"')[0], async () => {
  const f = storageFixture();
  const path = directory + '/Missing' + (kind === 'folder' ? '/' : '.txt');
  const favorites = mountFavorites(f, [path]);
  let responses = 0;
  favoriteMenu(f, favorites.nodes.get(favorites.records[0]), 'mn.i-1', 'Перейти', () => {
    favoritePrompt(f, question.replace('{path}', path), 'Удалить', 'Оставить',
      () => responses++, () => responses++, 'msgbox-1');
  });
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  const result = await f.run('favorite_go', {directory: undefined, path, on_missing: 'remove'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(responses, 0);
});

for (const mode of ['file', 'file with #', 'folder with #', 'root folder', 'changed root folder', 'recreated', 'recreated changed foreign']) test(
  'adds only the exact Files entry and verifies the Favorites roster: ' + mode, async () => {
  const root = mode.endsWith('folder');
  const folder = root || mode === 'folder with #';
  const f = storageFixture(root ? {inputs: '/analyst', packages: '/analyst', exports: '/analyst'} : undefined);
  const targetDirectory = root ? '/' : directory;
  let cell = f.grid.children[0].children[0];
  if (root) {
    const {open} = setupFilesOpen(f);
    assert.equal((await open()).status, 'SUCCEEDED');
    Object.assign(f.item.data, {FileName: 'analyst', FilePath: '/analyst/', Type: 1});
    for (const model of [f.store.getData(), f.store.getData().getSource()]) model.items.push(f.item);
    f.store.getCount = () => 1;
    f.store.getTotalCount = () => 1;
    cell = f.render(f.item);
  }
  if (mode.endsWith('#')) {
    const filename = folder ? 'Отчёты #2' : 'Данные #2.csv';
    Object.assign(f.item.data, {FileName: filename, FilePath: directory + '/' + filename + (folder ? '/' : ''), Type: folder ? 1 : 0});
    cell.setAttribute('data-tid', filesTid + ';colName_' + filename.replace(/\s/g, '_'));
    cell.textContent = filename;
    await assert.rejects(() => f.run('favorite_add', {path: directory + '/../' + filename}));
    assert.deepEqual(f.selection, []);
  }
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const path = f.item.data.FilePath;
  const parent = root ? '/analyst' : directory;
  const namesake = root ? name : f.item.data.FileName + (folder ? '/' : '');
  const prior = [parent + '/Sub/' + namesake, ...Array.from({length: 19}, (_, i) => parent + '/item-' + i + '.txt')];
  const recreated = mode.startsWith('recreated');
  const foreign = '/common/Other.txt';
  const roster = recreated ? [...prior, foreign] : prior;
  let paths = [...roster];
  let mounts = 0;
  let favorites;
  const mount = () => {
    favorites = mountFavorites(f, paths);
    if (recreated) {
      mounts++;
      favorites.records.forEach((record, index) => {
        record.data.id = 'bg.listview.Model-' + (100 * mounts + index);
      });
      if (mode === 'recreated changed foreign' && mounts > 1)
        favorites.records.find(record => record.data.Description === foreign).data.Deletable = false;
    }
  };
  mount();
  let ticks = 0;
  f.page.waitForTimeout = () => { if (++ticks > 6) throw Error('Fixture polling window ended'); };
  assert.equal((await f.run('favorites', {directory: undefined})).status, 'SUCCEEDED');
  const activateFiles = () => {
    if (recreated) {
      favorites.list.remove();
      favorites.root.remove();
    } else favorites.root.style.display = 'none';
    f.formEl.style.display = '';
    active.Controller.FController = form;
  };
  activateFiles();
  const treeTid = filesTid + ';MapTreeForm';
  const branch = treeTid + ';colNavigation_Сервер>Файлы';
  let expanded = false;
  let expansions = 0;
  const server = {get: () => 'Сервер'};
  const files = {parentNode: server, get: () => 'Файлы', isExpanded: () => expanded};
  const store = {$className: 'bg.app.MapTreeStore', getRoot: () => ({cascadeBy: visit => visit(files)})};
  f.addElement(f.formEl, 'div', {tid: treeTid + ';tree', ext: {getStore: () => store}});
  const shell = f.addElement(f.document.body, 'span', {
    tid: 'MF;MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText', text: 'Избранное',
  });
  let shellClicks = 0;
  shell.click = () => { shellClicks++; };
  const expander = f.addElement(f.formEl, 'span', {tid: branch + ';TreeExpander'});
  expander.click = () => {
    expansions++;
    expanded = true;
    const tree = f.addElement(f.formEl, 'span', {tid: branch + '>Избранное;TreeText', text: 'Избранное'});
    tree.click = recreated ? mount : favorites.activate;
  };
  cell.rect = {x: 400, y: 80, width: 120, height: 28};
  cell.click = () => {
    f.selection.splice(0, f.selection.length, f.item);
    f.position.record = f.item;
    if (mode === 'changed root folder') f.item.data.FilePath = '/analyst/Sub/';
  };
  let adds = 0;
  favoriteMenu(f, cell, 'btnAddToFavorites', 'Добавить в избранное', () => {
    assert.equal(expanded, true);
    adds++;
    if (recreated) {
      paths.push(path);
      return;
    }
    const record = {data: {id: 100, Title: f.item.data.FileName, Description: path,
      Data: {data: {qtip: path}}, IconCls: folder ? 'listviewform-image-folder-shortcut' : 'bg-icon-file-txt'}};
    for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.push(record);
    favorites.store.getCount = () => 21;
    favorites.store.getTotalCount = () => 21;
  });
  const result = await f.run('favorite_add', {path, directory: targetDirectory});
  if (mode === 'recreated changed foreign') {
    assert.equal(adds, 1);
    assert.equal(result.status, 'AMBIGUOUS');
    return;
  }
  if (mode === 'changed root folder') {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(adds, 0);
    assert.equal(favorites.store.getCount(), 20);
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.bookmark_result, 'added');
  assert.deepEqual(result.output.favorites.entries.map(entry => entry.path), [...prior, path]);
  activateFiles();
  const duplicate = await f.run('favorite_add', {path, directory: targetDirectory});
  assert.equal(duplicate.status, 'SUCCEEDED', JSON.stringify(duplicate));
  assert.equal(duplicate.output.bookmark_result, 'already_present');
  assert.equal(duplicate.output.favorites.count, 21);
  assert.equal(expansions, 1);
  assert.equal(shellClicks, 0);
  assert.equal(adds, 1);
});

for (const overlay of ['root message', 'foreign dialog', 'foreign menu', 'root mask message', 'root slow mask', 'Files message']) test(
  'adds a bookmark once with Favorites already open: ' + overlay, async () => {
    const f = storageFixture();
    // In a browser, a document-level query includes the body itself.
    const body = f.document.body;
    const query = f.document.querySelectorAll.bind(f.document);
    f.document.querySelectorAll = selector => body.matches(selector) ? [body, ...query(selector)] : query(selector);
    const filesCard = f.main.Items.Workspace.getActiveTab();
    const filesTab = filesCard.tab.el.dom;
    const favoritesTabTid = workspaceTabs + '-3';
    const favoritesTab = f.addElement(f.document.body, 'div', {tid: favoritesTabTid});
    const favoritesCard = {Controller: {FController: {}}, tab: {el: {dom: favoritesTab}}};
    const prior = directory + '/Sub/' + name;
    const path = f.item.data.FilePath;
    const form = filesCard.Controller.FController;
    const favorites = mountFavorites(f, [prior]);
    filesCard.Controller.FController = form;
    for (const element of [favorites.root, favorites.list, favorites.table, favorites.tiles]) {
      element.setAttribute('data-tid', element.getAttribute('data-tid').replace(prefix, 'MF;TF-3'));
    }
    const show = card => {
      const files = card === filesCard;
      filesTab.classList[files ? 'add' : 'remove']('x-tab-active');
      favoritesTab.classList[files ? 'remove' : 'add']('x-tab-active');
      f.main.Items.Workspace.getActiveTab = () => card;
      f.formEl.style.display = files ? '' : 'none';
      favorites.root.style.display = files ? 'none' : '';
    };
    show(favoritesCard);
    assert.equal((await f.run('favorites', {directory: undefined, tab_tid: favoritesTabTid})).status, 'SUCCEEDED');
    show(filesCard);
    const tree = f.addElement(f.formEl, 'span', {
      tid: filesTid + ';MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText', text: 'Избранное',
    });
    let opens = 0;
    let waits = 0;
    tree.click = () => {
      opens++;
      assert.ok(waits >= 2);
      assert.equal(body.classList.contains('bg-mask-message'), false);
      show(favoritesCard);
    };
    const cell = f.grid.children[0].children[0];
    cell.rect = {x: 400, y: 80, width: 120, height: 28};
    cell.click = () => f.selection.splice(0, f.selection.length, f.item);
    let adds = 0;
    favoriteMenu(f, cell, 'btnAddToFavorites', 'Добавить в избранное', () => {
      adds++;
      const record = {data: {id: 2, Title: name, Description: path,
        Data: {data: {qtip: path}}, IconCls: 'bg-icon-file-txt'}};
      for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.push(record);
      favorites.store.getCount = () => 2;
      favorites.store.getTotalCount = () => 2;
      const mask = {
        'root message': 'bg-mask-message', 'root mask message': 'x-mask-msg', 'root slow mask': 'bg-mask-slow',
      }[overlay];
      if (mask) body.classList.add(mask);
      if (overlay === 'Files message') f.formEl.classList.add('bg-mask-message');
      if (overlay === 'foreign dialog') f.showErrorDialog();
      if (overlay === 'foreign menu') f.addElement(body, 'div', {tid: 'other-menu', className: 'x-menu'});
      f.page.waitForTimeout = () => {
        if (++waits === 2) body.classList.remove('bg-mask-message');
        if (waits > 4) throw Error('Fixture polling window ended');
      };
    });
    const result = await f.run('favorite_add', {path});
    assert.equal(adds, 1);
    if (overlay !== 'root message') {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(opens, 0);
      assert.equal(waits, 0);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.tab_tid, favoritesTabTid);
    assert.equal(result.output.bookmark_result, 'added');
    assert.deepEqual(result.output.favorites.entries.map(entry => entry.path), [prior, path]);
    assert.equal(opens, 1);
  });

test('an acknowledged but unverified bookmark add recovers only after its original roster settles', async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  const form = active.Controller.FController;
  const path = f.item.data.FilePath;
  const prior = directory + '/Sub/' + name;
  const favorites = mountFavorites(f, [prior]);
  assert.equal((await f.run('favorites', {directory: undefined})).status, 'SUCCEEDED');
  favorites.root.style.display = 'none';
  f.formEl.style.display = '';
  active.Controller.FController = form;
  let opens = 0;
  const tree = f.addElement(f.formEl, 'span', {
    tid: filesTid + ';MapTreeForm;colNavigation_Сервер>Файлы>Избранное;TreeText', text: 'Избранное',
  });
  tree.click = () => {
    opens++;
    f.page.waitForTimeout = () => {
      favorites.activate();
      f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
    };
  };
  const cell = f.grid.children[0].children[0];
  cell.rect = {x: 400, y: 80, width: 120, height: 28};
  cell.click = () => f.selection.splice(0, f.selection.length, f.item);
  let adds = 0;
  favoriteMenu(f, cell, 'btnAddToFavorites', 'Добавить в избранное', () => { adds++; });

  const result = await f.run('favorite_add', {path});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'STORAGE_BROWSE_UNCONFIRMED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(adds, 1);
  assert.equal(opens, 1);
  assert.deepEqual(result.output.recovery_tab, {tab_tid: tabTid, prefix});
  await assert.rejects(() => f.run('favorites', {directory: undefined}), /pending Dock operation/);

  const id = result.operation_id;
  const inspected = await f.runtime.inspect({operationId: id});
  assert.deepEqual(inspected.output.recovery_options, ['accept_observed_state']);
  const observation = await f.runtime.observe({scope: 'roots'});
  assert.equal(observation.status, 'SUCCEEDED', JSON.stringify(observation));
  const recover = recoveryOperationId => f.runtime.recover(id, {
    strategy: 'accept_observed_state', observationId: observation.output.observation_id, recoveryOperationId,
  });
  await assert.rejects(() => recover('before-result'));
  assert.equal(f.runtime.hasUnsettledWork(), true);

  const record = {data: {id: 100, Title: name, Description: path, Data: {data: {qtip: path}}, IconCls: 'bg-icon-file-txt'}};
  for (const model of [favorites.store.getData(), favorites.store.getData().getSource()]) model.items.push(record);
  favorites.store.getCount = () => 2;
  favorites.store.getTotalCount = () => 2;

  const originalSession = f.main.FMapTree.FServerConnection.Session;
  f.main.FMapTree.FServerConnection.Session = {};
  await assert.rejects(() => recover('foreign-session'));
  assert.equal(f.runtime.hasUnsettledWork(), true);
  f.main.FMapTree.FServerConnection.Session = originalSession;
  f.prep.id = 'foreign-document';
  await assert.rejects(() => recover('foreign-document'));
  assert.equal(f.runtime.hasUnsettledWork(), true);
  f.prep.id = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.document_id;

  f.main.Items.Workspace.getActiveTab = () => f.card;
  const unrelatedTab = await f.runtime.observe({scope: 'roots'});
  await assert.rejects(() => f.runtime.recover(id, {
    strategy: 'accept_observed_state', observationId: unrelatedTab.output.observation_id,
    recoveryOperationId: 'bookmark-from-other-tab',
  }), /Observe the original module tab/);

  f.main.Items.Workspace.getActiveTab = () => ({...active});
  await assert.rejects(() => recover('foreign-card'));
  assert.equal(f.runtime.hasUnsettledWork(), true);
  f.main.Items.Workspace.getActiveTab = () => active;

  const verified = await recover('proved-original');
  assert.equal(verified.status, 'SUCCEEDED');
  assert.equal(verified.operation_id, id);
  assert.equal(verified.cleanup_complete, true);
  assert.equal(verified.output.bookmark_result, 'added');
  assert.deepEqual(verified.output.favorites.entries.map(entry => entry.path), [prior, path]);
  assert.equal(f.runtime.hasUnsettledWork(), false);
  assert.equal((await f.run('favorites', {directory: undefined})).status, 'SUCCEEDED');
  assert.equal(adds, 1);
  assert.equal(opens, 1);
});

for (const [message, status] of [
  ['Очистить список избранных файлов и папок?', 'SUCCEEDED'],
  ['Вы действительно хотите очистить «Избранное»?', 'AMBIGUOUS'],
]) test('only cancels the exact Favorites background confirmation: ' + message, async () => {
  const f = storageFixture();
  const favorites = mountFavorites(f, [directory + '/Same.txt', directory + '/Sub/']);
  favorites.list.rect = {x: 400, y: 180, width: 120, height: 100, bottom: 280};
  favorites.nodes.get(favorites.records[0]).rect = {x: 400, y: 216, width: 120, height: 28};
  favoritePrompt(f, 'Предыдущий диалог', 'Да', 'Нет', () => {}).classList.add('x-hidden-offsets');
  let ticks = 0;
  f.page.waitForTimeout = () => { if (++ticks > 3) throw Error('Fixture polling window ended'); };
  let cancelled = 0;
  favoriteMenu(f, favorites.list, 'mn.i', 'Очистить избранное…', () => {
    favoritePrompt(f, message, 'Очистить', 'Нет',
      () => assert.fail('Clearing the profile is forbidden'), () => cancelled++, 'msgbox-1');
  });
  const context = favorites.list.dispatchEvent;
  favorites.list.dispatchEvent = event => {
    assert.equal(event.clientY, 268);
    context(event);
  };
  f.globals.MouseEvent = class { constructor(type, options) { Object.assign(this, {type}, options); } };
  const result = await f.run('favorite_clear_cancel', {directory: undefined});
  assert.equal(result.status, status, JSON.stringify(result));
  assert.equal(cancelled, status === 'SUCCEEDED' ? 1 : 0);
  if (status !== 'SUCCEEDED') return;
  assert.equal(result.output.bookmark_result, 'cancelled');
  assert.equal(result.output.favorites.count, 2);
});

for (const invalid of ['second window', 'different question', 'unexpected button']) test(
  'leaves a bookmark confirmation open when there is a ' + invalid, async () => {
    const f = storageFixture();
    const path = directory + '/Same.txt';
    const favorites = mountFavorites(f, [path]);
    let responses = 0;
    favoriteMenu(f, favorites.nodes.get(favorites.records[0]), 'btnDelete', 'Убрать из избранного', () => {
      const question = invalid === 'different question' ? 'Вы действительно хотите удалить файл?'
        : 'Вы действительно хотите убрать выбранные элементы из "Избранного"?';
      const box = favoritePrompt(f, question, 'Убрать', 'Нет', () => responses++, () => responses++);
      if (invalid === 'second window') f.showErrorDialog();
      if (invalid === 'unexpected button') f.addElement(box, 'button', {tid: 'msgbox;tlb;cancel', text: 'Отмена'});
    });
    f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
    const result = await f.run('favorite_remove', {directory: undefined, path, confirm: true});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.cleanup_complete, false);
    assert.equal(responses, 0);
    assert.equal(f.runtime.hasUnsettledWork(), true);
  });

test('rejects a foreign bookmark and a mounted node with a mismatched native record before opening any action', async () => {
  const f = storageFixture();
  const path = directory + '/Same.txt';
  const foreign = '/common/Same.txt';
  const favorites = mountFavorites(f, [path, foreign]);
  const attempt = args => f.run('favorite_remove', {directory: undefined, confirm: true, ...args});
  await assert.rejects(attempt({path: foreign}), /outside the assigned directories/);
  const target = favorites.records[0];
  const node = favorites.nodes.get(target);
  node.setAttribute('data-recordid', favorites.records[1].internalId);
  node.click = () => assert.fail('A mismatched bookmark must not receive a click');
  const refused = await attempt({path});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.effect_possible, false);
  assert.equal(refused.cleanup_complete, true);
});

test('switches Favorites from table to tiles and preserves the complete bookmark model', async () => {
  const f = storageFixture();
  const {list, table, tiles} = mountFavorites(f, [directory + '/Same.txt', directory + '/Sub/']);
  tiles.click = () => {
    list.classList.add('bg-listview-tiles');
    f.components.get(tiles.id).pressed = true;
    f.components.get(table.id).pressed = false;
  };
  const result = await f.run('favorites_view', {directory: undefined, view: 'tile'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.favorites.view, 'tile');
  assert.equal(result.output.favorites.count, 2);
  assert.equal(result.output.directory, null);
  assert.equal(result.effect_possible, true);
});

for (const mode of ['ready', 'bound but masked', 'appears after expiry']) test(
  'opens an LGP only with proof from the original gesture: ' + mode, async () => {
  const f = storageFixture();
  const filesTab = f.main.Items.Workspace.getActiveTab().tab.el.dom;
  const path = '/test-user/packages/sales.lgp';
  f.sender.CurrentDirectory = '/test-user/packages/';
  f.bar.children.at(-1).setAttribute('data-tid', prefix + ';cnrNaviMode;b.s_Сервер>Файлы>test-user>packages');
  f.bar.children.at(-1).children[0].textContent = 'packages';
  f.item.data.FileName = 'sales.lgp';
  f.item.data.FilePath = path;
  f.folder.data.FilePath = '/test-user/packages/Sub/';
  const cell = f.grid.children[0].children[0];
  cell.setAttribute('data-tid', filesTid + ';colName_sales.lgp');
  cell.textContent = 'sales.lgp';
  const otherTab = f.addElement(f.document.body, 'div', {tid: workspaceTabs + '-3', className: 'x-tab'});
  const app = f.globals.bg.app;
  const pkg = Object.assign(new app.PackageTreeNode(), {PackageFileName: path, ReadOnly: true});
  const node = Object.assign(new app.WorkFlowTreeNode(), {ParentNode: {ParentNode: pkg}});
  const scenario = {tab: {el: {dom: otherTab}}, Controller: {Node: {data: {node}}, FController: new app.ModelForm()}};
  const nodes = mode === 'appears after expiry' ? [f.pkg] : [f.pkg, pkg];
  f.main.FMapTree.PackageNodes = {get Count() { return nodes.length; }, Items: i => nodes[i]};
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  let clicks = 0;
  let mask;
  const activate = () => {
    filesTab.classList.remove('x-tab-active');
    otherTab.classList.add('x-tab-active');
    f.main.Items.Workspace.getActiveTab = () => scenario;
  };
  cell.dispatchEvent = event => {
    clicks++;
    assert.equal(event.type, 'dblclick');
    if (mode !== 'appears after expiry') activate();
    if (mode !== 'ready') mask = holdTransition(f);
  };
  let result = await f.run('open_package', {directory: '/test-user/packages', name: 'sales.lgp'});
  if (mode === 'appears after expiry') {
    assert.equal(result.output.recovery_tab, undefined);
    nodes.push(pkg);
    activate();
    mask.remove();
    const recover = await observeRecovery(f, result, workspaceTabs + '-3');
    await assert.rejects(() => recover('unbound-package'), /Observe the original module tab/);
    assert.equal(f.runtime.hasUnsettledWork(), true);
    assert.equal(clicks, 1);
    return;
  }
  if (mode === 'bound but masked') {
    const recover = await observeRecovery(f, result, workspaceTabs + '-3');
    mask.remove();
    result = await recover('recover-package');
    assert.equal(result.cleanup_complete, true);
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.package_ref, {path, read_only: true, already_open: true});
  assert.equal(result.output.package_saved, false);
  assert.equal(f.tab.isConnected, true);
  assert.equal(clicks, 1);
});

test('navigates to the Files root past the leading icon-only Server breadcrumb', async () => {
  const f = storageFixture();
  const [files, ...folders] = f.bar.children;
  const server = f.addElement(f.bar, 'button', {tid: prefix + ';cnrNaviMode;b.s_Сервер', ext: {}});
  for (const crumb of [files, ...folders]) f.bar.appendChild(crumb);
  let filesClicks = 0;
  let serverClicks = 0;
  server.click = () => { serverClicks++; };
  files.click = () => {
    filesClicks++;
    f.sender.CurrentDirectory = '/';
    for (const crumb of folders) crumb.remove();
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.length = 0;
    f.store.getCount = () => 0;
    f.store.getTotalCount = () => 0;
    f.grid.children[0].style.display = 'none';
    f.store.loadCount++;
  };
  f.page.waitForTimeout = () => { throw Error('Files did not navigate to root'); };
  const result = await f.run('navigate', {destination: '/'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.directory, '/');
  assert.equal(filesClicks, 1);
  assert.equal(serverClicks, 0);
});

test('can enter an assigned nested root directly without entering its unassigned parent', async () => {
  const f = storageFixture();
  const oldCrumbs = f.bar.children.slice(1);
  f.sender.CurrentDirectory = '/';
  for (const crumb of oldCrumbs) crumb.remove();
  for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.length = 0;
  f.store.getCount = () => f.store.getRange().length;
  f.store.getTotalCount = f.store.getCount;
  f.grid.children[0].style.display = 'none';
  const edit = f.addElement(f.bar, 'button', {className: 'navigation-panel-btn-switch'});
  const addresses = [];
  f.globals.Event = class { constructor(type) { this.type = type; } };
  f.globals.KeyboardEvent = class { constructor(type, data) { Object.assign(this, {type}, data); } };
  edit.click = () => {
    const combo = f.addElement(f.bar, 'div', {tid: prefix + ';NavigationBar;NavigationPanel;inputItem',
      ext: {isXType: type => type === 'combobox'}});
    const input = f.addElement(combo, 'input');
    input.dispatchEvent = event => {
      if (event.key !== 'Enter') return;
      addresses.push(input.value);
      combo.remove();
      f.sender.CurrentDirectory = directory + '/';
      for (const crumb of oldCrumbs) f.bar.appendChild(crumb);
      f.store.loadCount++;
    };
  };
  const result = await f.run('navigate', {directory: '/', destination: directory});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(addresses, ['\\Файлы\\test-user\\inputs']);
  assert.equal(result.output.directory, directory);
});

test('returns exact path text in table order without reading the system clipboard', async () => {
  const f = storageFixture();
  f.item.data.FileName = 'Report #2.csv';
  f.item.data.FilePath = directory + '/Report #2.csv';
  const cell = f.grid.children[0].children[0];
  cell.setAttribute('data-tid', filesTid + ';colName_Report_#2.csv');
  cell.textContent = 'Report #2.csv';
  f.selection.push(f.item, f.folder);
  f.globals.navigator = {get clipboard() { throw Error('System clipboard must stay untouched'); }};
  const result = await f.run('full_paths');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.full_paths, directory + '/Sub/\n' + directory + '/Report #2.csv');
  assert.equal(result.effect_possible, false);
});

test('observes the file menu and closes only that menu without invoking its default command', async () => {
  const f = storageFixture();
  const cell = f.grid.children[0].children[0];
  f.selection.push(f.item);
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  let opens = 0;
  let closes = 0;
  cell.dispatchEvent = event => {
    assert.equal(event.type, 'contextmenu');
    opens++;
    const menu = f.addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu',
      ext: {$className: 'Ext.menu.Menu', hide() { closes++; menu.remove(); }}});
    f.addElement(menu, 'button', {tid: 'mn;btnDownload', text: 'Скачать', ext: {}});
    f.addElement(menu, 'button', {tid: 'mn;btnCopyFullPath', text: 'Копировать полный путь', ext: {}});
  };
  const result = await f.run('context', {name});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.menu.map(item => item.command).sort(), ['btnCopyFullPath', 'btnDownload']);
  assert.deepEqual([opens, closes], [1, 1]);
  assert.equal(result.cleanup_complete, true);
});

test('hides a visible column via its lazily mounted Columns submenu and keeps the model intact', async () => {
  const f = storageFixture();
  const header = f.addElement(f.formEl, 'div', {tid: filesTid + ';colName', ext: {}});
  const hidden = f.addElement(f.formEl, 'div', {tid: filesTid + ';colFileType', ext: {}});
  const menuTid = filesTid + ';colName;mn';
  const menu = f.addElement(f.document.body, 'div', {tid: menuTid, className: 'x-menu',
    ext: {$className: 'Ext.menu.Menu', hide() { menu.style.display = 'none'; sub.style.display = 'none'; }}});
  const sub = f.addElement(f.document.body, 'div', {tid: menuTid + ';columnItem;mn', className: 'x-menu',
    ext: {$className: 'Ext.menu.Menu', showBy() { sub.style.display = ''; }}});
  const childMenu = f.components.get(sub.id);
  const parentMenu = f.components.get(menu.id);
  const launcher = f.addElement(menu, 'button', {tid: menuTid + ';columnItem', ext: {menu: childMenu}});
  childMenu.el = undefined;
  sub.remove();
  childMenu.showBy = target => {
    assert.equal(target, launcher);
    f.document.body.appendChild(sub);
    childMenu.el = {dom: sub};
    sub.style.display = '';
  };
  let subHides = 0;
  childMenu.hide = () => { subHides++; sub.style.display = 'none'; };
  const item = f.addElement(sub, 'div', {tid: menuTid + ';columnItem;mn;mn.ch-2', className: 'x-menu-item-checked',
    ext: {$className: 'Ext.menu.CheckItem', checked: true, setChecked(checked) {
      this.checked = checked;
      hidden.style.display = checked ? '' : 'none';
    }}});
  let shown = 0;
  const headerCt = f.addElement(f.formEl, 'div', {tid: filesTid + ';pnlFileStorage;headercontainer',
    ext: {getMenu: () => parentMenu, showMenuBy(_event, element, column) {
      assert.equal(element, header);
      assert.equal(column, f.components.get(header.id));
      menu.style.display = '';
      shown++;
    }}});
  assert.ok(headerCt);
  parentMenu.hide();
  const result = await f.run('column', {column: 'type', visible: false});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.columns.some(column => column.column === 'type'), false);
  assert.equal(f.components.get(item.id).checked, false);
  assert.equal(result.output.entry_count, 3);
  assert.equal(shown, 1);
  assert.equal(subHides, 1);
  assert.equal(menu.style.display, 'none');
});

for (const [folderName, wrongFragment] of [
  ['', '#files'],
  ['inputs', '#filestorage/common/inputs'],
  ['Отчёты #2', '#filestorage/analyst/Отчёты #3'],
  ['Отчёты #2', '#filestorage/./%2e%2e/common/Отчёты #2'],
]) test('waits for and reopens the Share menu, rejecting ' + wrongFragment, async () => {
  const scope = '/analyst';
  const location = folderName ? scope + '/' + folderName : '/';
  const f = storageFixture({inputs: scope, packages: '/test-user/packages', exports: '/test-user/exports'});
  if (!folderName) assert.equal((await setupFilesOpen(f).open()).status, 'SUCCEEDED');
  else {
    f.sender.CurrentDirectory = location + '/';
    f.bar.children[1].children[0].textContent = 'analyst';
    f.bar.children[2].children[0].textContent = folderName;
    f.parent.data.FilePath = scope + '/';
    f.folder.data.FilePath = location + '/Sub/';
    f.item.data.FilePath = location + '/' + name;
  }
  f.globals.URL = URL;
  const nav = f.addElement(f.document.body, 'div', {tid: prefix + ';NavigationBar'});
  const tid = prefix + ';share';
  const base = f.workspaceContext.studioWorkspace.loginomUrl;
  for (const suffix of ['up', 'back', 'forward']) f.addElement(nav, 'button', {tid: prefix + ';' + suffix, ext: {}});
  const fragment = encodeURIComponent(folderName).replaceAll('%23', '#');
  let absolute = base + '#filestorage' + (folderName ? '/analyst/' + fragment : '');
  let relative = folderName ? base + '#filestorage/./' + fragment : null;
  const menuClickBuffer = 250;
  let now = 1000;
  f.globals.Ext.Date = {getElapsed: then => now - then};
  const menuState = {menuClickBuffer, lastHide: now};
  let clicks = 0;
  let closed = 0;
  let menu;
  let open = false;
  const expire = () => { throw Error('Fixture polling window ended'); };
  const button = f.addElement(nav, 'button', {tid, ext: {
    menu: menuState,
    hideMenu() { closed++; open = false; menuState.lastHide = now; menu.remove(); },
  }});
  button.click = () => {
    clicks++;
    if (now - menuState.lastHide < menuClickBuffer) return;
    assert.equal(open, false);
    open = true;
    menu = f.addElement(f.document.body, 'div', {tid: tid + ';mn', className: 'x-menu',
      ext: {$className: 'Ext.menu.Menu', hide() { menu.remove(); }}});
    let abs = '';
    let rel = '';
    f.addElement(menu, 'input', {tid: tid + ';mn;ShareForm;txtAbsoluteUrl', ext: {getValue: () => abs}});
    const relativeField = f.addElement(menu, 'input', {tid: tid + ';mn;ShareForm;txtRelativeUrl', ext: {getValue: () => rel}});
    relativeField.style.display = 'none';
    f.page.waitForTimeout = () => {
      abs = absolute;
      f.page.waitForTimeout = () => {
        rel = relative ?? '';
        f.page.waitForTimeout = () => { f.page.waitForTimeout = expire; };
      };
    };
  };
  const waitForBuffer = () => {
    const before = clicks;
    f.page.waitForTimeout = () => {
      if (clicks !== before) return expire();
      now += 80;
    };
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    waitForBuffer();
    const result = await f.run('share', {directory: location});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.share, {absolute, relative});
    assert.deepEqual(result.output.controls.slice(-4).map(({control}) => control), ['back', 'forward', 'up', 'share']);
  }
  if (wrongFragment.includes('/./')) relative = base + wrongFragment;
  else absolute = base + wrongFragment;
  waitForBuffer();
  const refused = await f.run('share', {directory: location});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.effect_possible, false);
  assert.equal(refused.cleanup_complete, true);
  assert.equal(refused.output.share, undefined);
  assert.equal(closed, 4);
  assert.equal(clicks, 4);
  assert.equal((await f.run('inspect', {directory: location})).status, 'SUCCEEDED');
});

for (const obstruction of ['replacement button', 'foreign dialog', 'no popup']) test(
  'Share opens at most once after the click buffer: ' + obstruction, async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = storageFixture();
    f.globals.Date = Date;
    const nav = f.addElement(f.document.body, 'div', {tid: prefix + ';NavigationBar'});
    const tid = prefix + ';share';
    const ext = {menu: {lastHide: 1000, menuClickBuffer: 250}, showMenu() { shows++; }};
    const button = f.addElement(nav, 'button', {tid, ext});
    let now = 1000;
    f.globals.Ext.Date = {getElapsed: then => now - then};
    let clicks = 0;
    let shows = 0;
    let waits = 0;
    let firstWaitClicks;
    button.click = () => { clicks++; };
    f.page.waitForTimeout = () => {
      if (++waits === 1) {
        firstWaitClicks = clicks;
        if (obstruction === 'replacement button') {
          button.remove();
          const replacement = f.addElement(nav, 'button', {tid, ext: {}});
          replacement.click = () => { clicks++; };
        }
        if (obstruction === 'foreign dialog') f.addElement(f.document.body, 'div', {className: 'x-window'});
        now += 250;
      } else if (waits === 4) {
        t.mock.timers.tick(10001);
      }
    };
    const result = await f.run('share');
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(clicks, obstruction === 'no popup' ? 1 : 0);
    assert.equal(shows, clicks);
    assert.equal(firstWaitClicks, 0);
  });

for (const mode of ['poll deadline', 'model deadline', 'menu stays open', 'cleanup transport error']) test(
  'cleans up an unpopulated Share form: ' + mode, async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = storageFixture();
    f.globals.Date = Date;
    const navigation = f.addElement(f.document.body, 'div', {tid: prefix + ';NavigationBar'});
    const tid = prefix + ';share';
    const stuck = mode === 'menu stays open';
    let hides = 0;
    let fallbackHides = 0;
    let popup;
    const button = f.addElement(navigation, 'button', {tid, ext: {
      hideMenu() { hides++; if (mode === 'poll deadline') popup.remove(); },
    }});
    button.click = () => {
      popup = f.addElement(f.document.body, 'div', {tid: tid + ';mn', className: 'x-menu',
        ext: {$className: 'Ext.menu.Menu', hide() { fallbackHides++; if (!stuck) popup.remove(); }}});
      for (const field of ['txtAbsoluteUrl', 'txtRelativeUrl']) {
        f.addElement(popup, 'input', {tid: tid + ';mn;ShareForm;' + field, ext: {getValue: () => ''}});
      }
      f.page.waitForTimeout = () => {
        if (mode === 'model deadline') f.globals.Date = {now: () => Date.now() + 10001};
        else t.mock.timers.tick(10001);
        if (mode === 'cleanup transport error') f.page.evaluate = async () => { throw Error('Fixture page disconnected'); };
      };
    };
    const result = await f.run('share');
    const prep = f.globals.__loginomDockPreparationV1;
    if (stuck || mode === 'cleanup transport error') {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
      assert.equal(popup.isConnected, true);
      assert.equal(hides, stuck ? 1 : 0);
      assert.equal(fallbackHides, stuck ? 1 : 0);
      assert.equal(prep.storageBrowseAttempt.id, result.operation_id);
      await assert.rejects(() => f.run('inspect'), /pending Dock operation/);
      return;
    }
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'STORAGE_BROWSE_PRECONDITION');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(hides, 1);
    assert.equal(fallbackHides, mode === 'model deadline' ? 1 : 0);
    assert.equal(popup.isConnected, false);
    assert.equal(prep.storageBrowseAttempt, undefined);
    f.globals.Date = Date;
    assert.equal((await f.run('inspect')).status, 'SUCCEEDED');
  });

test('refuses refresh before its gesture when model, address, binding or overlays are unverified', async () => {
  for (const tamper of [
    f => { f.store.getTotalCount = () => 4; },
    f => { f.sender.CurrentDirectory = '/test-user/exports/'; },
    f => { f.prepReceipt.stepSession.nativeSession = {}; },
    f => { f.showErrorDialog(); },
    f => { f.grid.children[0].children[0].textContent = 'different.csv'; },
  ]) {
    const f = storageFixture();
    let clicked = false;
    const button = f.addElement(f.formEl, 'button', {tid: filesTid + ';btnRefresh', ext: {}});
    button.click = () => { clicked = true; };
    tamper(f);
    const result = await f.run('refresh');
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(clicked, false);
  }
  const f = storageFixture();
  await assert.rejects(() => f.run('inspect', {directory: '/common'}), /outside the assigned/);
});

for (const [service, msgPrefix, blocker, mode] of [
  ['job'], ['job', 'msgbox'], ['job', 'msgbox-1'], ['publish'],
  ['job', 'msgbox-1', null, 'untagged root'], ['job', 'msgbox', null, 'held mask'],
  ['publish', null, 'bg-mask-message', 'Files mask'],
  ['publish', null, 'bg-mask-message', 'after closing'],
  ['publish', null, 'bg-mask-slow', 'Files mask'],
  ['publish', null, 'x-mask-msg', 'Files mask'],
  ['publish', null, 'bg-mask-message'],
  ['publish', null, 'x-mask-msg'], ['publish', null, 'x-mask bg-mask-message'],
  ['publish', null, 'x-mask bg-mask-slow'], ['publish', null, 'x-mask'],
]) test('waits for the service form and its cancellation: ' + [service, msgPrefix, blocker, mode].filter(Boolean).join(' '), async t => {
  const ownedMask = blocker === 'bg-mask-message' && mode === 'Files mask';
  const afterClosing = mode === 'after closing';
  const heldMask = mode === 'held mask';
  if (heldMask) t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const f = storageFixture();
  if (heldMask) f.globals.Date = Date;
  const packages = '/test-user/packages';
  f.sender.CurrentDirectory = packages + '/';
  f.bar.children.at(-1).children[0].textContent = 'packages';
  f.item.data.FileName = 'sale.lgp';
  f.item.data.FilePath = packages + '/sale.lgp';
  f.folder.data.FilePath = packages + '/Sub/';
  f.selection.push(f.item);
  const cell = f.grid.children[0].children[0];
  cell.setAttribute('data-tid', filesTid + ';colName_sale.lgp');
  cell.textContent = 'sale.lgp';
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  const container = f.addElement(f.document.body, 'div');
  container.appendChild(f.formEl);
  let cancels = 0;
  let opens = 0;
  let release;
  const publish = service === 'publish';
  cell.dispatchEvent = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu',
      ext: {$className: 'Ext.menu.Menu', hide() { menu.remove(); }}});
    const add = f.addElement(menu, 'button', {tid: publish ? 'mn;btnPublish' : 'mn;btnAddSchedulerJob', ext: {}});
    add.click = () => {
      opens++;
      menu.remove();
      f.page.waitForTimeout = () => {
        const formTid = publish ? prefix + ';PublishedPackagesAddForm' : 'MF;ModalWindow_JobEditor';
        const expire = () => { throw Error('Fixture polling window ended'); };
        if (msgPrefix) {
          const box = f.addElement(container, 'div', {tid: mode === 'untagged root' ? null : msgPrefix, className: 'x-window x-message-box',
            attrs: {role: 'alertdialog'}, ext: {$className: 'Ext.window.MessageBox', getTitle: () => 'Loginom 7.4.2'}});
          f.addElement(box, 'span', {tid: msgPrefix + ';p.h;p.t', text: 'Loginom 7.4.2'});
          f.addElement(box, 'div', {tid: msgPrefix + ';cnt;cnt;MessagesView',
            text: 'У текущего пользователя отсутствуют права на пакетное выполнение'});
          const ok = f.addElement(box, 'button', {tid: msgPrefix + ';tlb;ok', text: 'OK', ext: {}});
          ok.click = () => {
            cancels++;
            if (heldMask) {
              const mask = f.addElement(container, 'div', {className: 'bg-mask-slow'});
              release = () => { mask.remove(); box.classList.add('x-hidden-offsets'); };
              let waits = 0;
              f.page.waitForTimeout = () => { if (++waits > 1) t.mock.timers.tick(10001); };
              return;
            }
            f.page.waitForTimeout = () => {
              box.classList.add('x-hidden-offsets');
              f.page.waitForTimeout = expire;
            };
          };
          f.page.waitForTimeout = expire;
          return;
        }
        const dialog = f.addElement(container, 'div', {tid: formTid, className: 'x-window', ext: {modal: true}});
        const backdrop = publish ? f.addElement(container, 'div', {className: 'x-mask'}) : null;
        f.page.waitForTimeout = () => {
          const field = f.addElement(dialog, 'div', {tid: formTid + (publish ? ';cbxPackage' : ';JobEditor;cbxPackageFileName'),
            ext: {getRawValue: () => f.item.data.FilePath, disabled: publish}});
          if (publish) f.addElement(field, 'div', {className: 'x-mask'});
          if (mode === 'Files mask') f.formEl.classList.add(...blocker.split(' '));
          else if (blocker && !afterClosing) {
            f.addElement(dialog, 'div', {className: blocker, text: blocker === 'x-mask' ? 'Загрузка' : ''});
          }
          const cancel = f.addElement(dialog, 'button', {tid: formTid + (publish ? ';btnClose' : ';btnCancel'), ext: {}});
          cancel.click = () => {
            cancels++;
            f.page.waitForTimeout = () => {
              dialog.remove();
              backdrop?.remove();
              if (ownedMask) f.formEl.classList.remove(blocker);
              if (afterClosing) f.formEl.classList.add(blocker);
              f.page.waitForTimeout = expire;
            };
          };
          const submit = f.addElement(dialog, 'button', {tid: formTid + ';btnOK', ext: {}});
          submit.click = () => assert.fail('The service form must never be submitted');
          f.page.waitForTimeout = expire;
        };
      };
    };
  };
  const parameters = {command: 'cancel_service', tab_tid: tabTid, directory: packages, name: 'sale.lgp', service};
  let result = await f.run('cancel_service', parameters);
  if (blocker && !ownedMask) {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(cancels, afterClosing ? 1 : 0);
    return;
  }
  if (msgPrefix) {
    const {operation_id: id} = result;
    if (heldMask) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'STORAGE_SERVICE_FORBIDDEN');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, false);
      const inspected = await f.runtime.inspect({operationId: id});
      assert.equal(inspected.output.state, 'pending');
      assert.deepEqual(inspected.output.recovery_options, ['accept_observed_state']);
      assert.ok(inspected.output.next_steps.some(step => step.tool === 'dock_operation_recover'
        && step.arguments.operation_id === id && step.arguments.strategy === 'accept_observed_state'));
      await assert.rejects(() => f.run('inspect', {directory: packages}), /pending Dock operation/);
      const recover = async recoveryOperationId => {
        const observation = await f.runtime.observe({scope: 'roots'});
        return f.runtime.recover(id, {
          strategy: 'accept_observed_state', observationId: observation.output.observation_id, recoveryOperationId,
        });
      };
      await assert.rejects(() => recover('job-still-masked'), /does not prove/);
      await assert.rejects(() => f.run('inspect', {directory: packages}), /pending Dock operation/);
      release();
      result = await recover('job-dialog-closed');

      const op = findStudioOp('dock_storage_browse');
      const {browserTask} = op.prepare({operation_id: id, ...parameters}, {
        ...f.workspaceContext, getStorageBinding: () => f.binding,
      });
      const code = op.verifyCode({...browserTask, operationId: id, deadline: Date.now() + 5000, verifyCleanupOnly: true});
      const repeat = await Function('page', 'return (' + code + ')(page)')(f.page);
      assert.equal(repeat.status, 'NOT_APPLIED');
      assert.equal(repeat.error.code, 'STORAGE_SERVICE_FORBIDDEN');
      assert.equal(repeat.effect_possible, false);
      assert.equal(repeat.cleanup_complete, true);
    }
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'STORAGE_SERVICE_FORBIDDEN');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(f.runtime.hasUnsettledWork(), false);
    const inspected = await f.runtime.inspect({operationId: id});
    assert.equal(inspected.output.state, 'resolved');
    assert.deepEqual(inspected.output.recovery_options, []);
    assert.equal(cancels, 1);
    assert.equal(f.document.querySelectorAll('.x-window.x-hidden-offsets').length, 1);
    assert.equal((await f.run('inspect', {directory: packages})).status, 'SUCCEEDED');
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.service_cancelled, service);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(opens, 1);
  assert.equal(cancels, 1);
  assert.equal(f.document.querySelectorAll('.x-window').length, 0);
});

function mountFilesTree(f, container, tid, names) {
  const record = (text, parentNode = null, leaf = false) => ({get: key => key === 'text' ? text : null,
    isExpanded: () => !leaf, isLeaf: () => leaf, parentNode});
  const server = record('Сервер');
  const files = record('Файлы', server);
  const own = record('test-user', files);
  const input = record('inputs', own);
  const children = names.map(name => record(name, input, true));
  const foreign = record('unassigned', files);
  server.cascadeBy = visitor => [server, files, own, input, ...children, foreign].forEach(visitor);
  return f.addElement(container, 'div', {tid,
    ext: {getStore: () => ({$className: 'bg.app.MapTreeStore', getRoot: () => server})}});
}

for (const source of ['active Files', 'both trees', 'global navigator']) test('reports only assigned loaded tree directories from ' + source, async () => {
  const f = storageFixture();
  f.sender.CurrentDirectory = '/';
  for (const crumb of f.bar.children.slice(1)) crumb.remove();
  for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.length = 0;
  f.store.getCount = () => 0;
  f.store.getTotalCount = () => 0;
  f.grid.children[0].style.display = 'none';
  const hasLocalTree = source !== 'global navigator';
  if (hasLocalTree) mountFilesTree(f, f.formEl, filesTid + ';MapTreeForm;tree', ['Local']);
  const global = mountFilesTree(f, f.document.body, 'MF;MapTreeForm;tree', ['Global']);
  if (source === 'active Files') global.style.display = 'none';
  const otherForm = f.addElement(f.document.body, 'div', {tid: 'MF;TF-3;FileStorageForm'});
  mountFilesTree(f, otherForm, 'MF;TF-3;FileStorageForm;MapTreeForm;tree', ['Other tab']);
  const report = await f.run('inspect', {directory: '/'});
  assert.equal(report.status, 'SUCCEEDED', JSON.stringify(report));
  assert.equal(report.effect_possible, false);
  assert.equal(report.output.tab_tid, tabTid);
  assert.deepEqual(report.output.tree, [
    {path: directory, expanded: true, leaf: false},
    {path: directory + (hasLocalTree ? '/Local' : '/Global'), expanded: false, leaf: true},
  ]);
  assert.equal(JSON.stringify(report.output).includes('unassigned'), false);
});

for (const invalid of ['duplicate controls', 'wrong owner', 'wrong store', 'duplicate paths']) test(
  'refuses an unverified active Files tree with ' + invalid, async () => {
  const f = storageFixture();
  const tid = filesTid + ';MapTreeForm;tree';
  mountFilesTree(f, f.document.body, 'MF;MapTreeForm;tree', ['Global']);
  const tree = mountFilesTree(f, invalid === 'wrong owner' ? f.document.body : f.formEl, tid,
    invalid === 'duplicate paths' ? ['Local', 'Local'] : ['Local']);
  if (invalid === 'duplicate controls') mountFilesTree(f, f.formEl, tid, ['Duplicate']);
  if (invalid === 'wrong store') f.components.get(tree.id).getStore = () => f.store;
  const result = await f.run('inspect');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.tree, undefined);
});

test('row mark changes one Checked flag while movement follows ordered records', async () => {
  const f = storageFixture();
  const cell = f.render(f.folder);
  const mark = f.addElement(cell.parentElement, 'span', {className: 'x-grid-checkcolumn'});
  f.globals.window = {};
  f.globals.MouseEvent = class { constructor(type, data) { Object.assign(this, {type}, data); } };
  mark.rect = {x: 400, y: 80, width: 20, height: 24};
  const gestures = [];
  mark.click = () => {};
  mark.dispatchEvent = event => {
    gestures.push(event.type);
    assert.equal(event.bubbles, true);
    assert.equal(event.cancelable, true);
    assert.equal(event.view, f.globals.window);
    assert.equal(event.button, 0);
    assert.equal(event.clientX, 410);
    assert.equal(event.clientY, 92);
    if (gestures.join(',') === 'mousedown,mouseup,click') {
      f.folder.data.Checked = true;
      mark.classList.add('x-grid-checkcolumn-checked');
    }
  };
  f.page.waitForTimeout = () => { throw Error('Fixture polling window ended'); };
  const marked = await f.run('check', {name: 'Sub', checked: true});
  assert.equal(marked.status, 'SUCCEEDED', JSON.stringify(marked));
  assert.deepEqual(marked.output.entries.filter(entry => entry.checked).map(entry => entry.name), ['Sub']);
  assert.equal(marked.output.entries.some(entry => entry.focused), false);
  cell.click = () => {
    f.folder.data.Checked = false;
    f.selection.splice(0, f.selection.length, f.folder);
    f.position.record = f.folder;
  };
  f.selection.push(f.item);
  f.position.record = f.item;
  const previous = await f.run('move', {movement: 'previous'});
  assert.equal(previous.status, 'SUCCEEDED', JSON.stringify(previous));
  assert.equal(previous.output.entries.find(entry => entry.focused).name, 'Sub');
});

test('range selection includes both endpoints in the native order', async () => {
  const f = storageFixture();
  const parent = f.render(f.parent);
  f.selection.push(f.item);
  f.position.record = f.item;
  f.globals.MouseEvent = class { constructor(type, data) { Object.assign(this, {type}, data); } };
  parent.dispatchEvent = event => {
    assert.equal(event.type, 'click');
    assert.equal(event.shiftKey, true);
    f.selection.splice(0, f.selection.length, f.item, f.folder, f.parent);
    f.position.record = f.parent;
  };
  const result = await f.run('range', {name: '..'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.entries.filter(entry => entry.selected).map(entry => entry.name), ['..', 'Sub', name]);
  assert.equal(result.output.entries.find(entry => entry.focused).name, '..');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStorageBinding} from '../lib/storage-policy.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const directory = '/test-user/inputs';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
const prefix = 'MF;TF-2';
const filesTid = prefix + ';FileStorageForm';
const name = 'Данные (2).csv';

function storageFixture() {
  const f = createStudioFixture({tabTid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1'});
  const {metadata, loginomUrl} = f.workspaceContext.studioWorkspace;
  const binding = createStorageBinding({
    sessionId: metadata.sessionId, origin: new URL(loginomUrl).origin, build: '7.4.2',
    documentId: metadata.workspacePreparation.state.document_id, account: 'analyst',
    directories: {inputs: directory, packages: '/test-user/packages', exports: '/test-user/exports'},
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
    pinned: {actions: new Map(), selectors: new Map()},
    execute: async code => {
      const outcome = await Function('page', 'return (' + code + ')(page)')(f.page);
      if (loseReply && !code.includes('"receipt_read":true')) throw Error('Fixture reply lost');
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
  return {...f, formEl, bar, sender, store, grid, item, folder, parent, render, selection, position, run, runtime,
    loseReply: () => { loseReply = true; }};
}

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
  const inspected = await f.runtime.inspect('browse-1');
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

test('enters only the exact child folder and verifies the new address in the same tab', async () => {
  const f = storageFixture();
  const child = f.render(f.folder);
  const target = directory + '/Sub';
  let opens = 0;
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  child.dispatchEvent = event => {
    assert.equal(event.type, 'dblclick');
    opens++;
    f.sender.CurrentDirectory = target + '/';
    const button = f.addElement(f.bar, 'button', {tid: prefix + ';cnrNaviMode;b.s_Сервер>Файлы>test-user>inputs>Sub'});
    f.addElement(button, 'span', {text: 'Sub', className: 'x-btn-inner-default-toolbar-small'});
    f.store.loadCount++;
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) {
      collection.items.splice(0, collection.items.length, f.parent);
    }
    f.parent.data.FilePath = directory + '/';
    f.store.getCount = () => 1;
    f.store.getTotalCount = () => 1;
    for (const row of f.grid.children) row.style.display = 'none';
  };
  const denied = await f.run('navigate', {destination: f.item.data.FilePath});
  assert.equal(denied.status, 'NOT_APPLIED');
  const result = await f.run('navigate', {destination: target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.directory, target);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(opens, 1);
});

test('opens a new Files tab without closing or rebinding the prepared scenario', async () => {
  const f = storageFixture();
  const filesCard = f.main.Items.Workspace.getActiveTab();
  const filesTab = filesCard.tab.el.dom;
  filesTab.classList.remove('x-tab-active');
  filesTab.remove();
  f.formEl.style.display = 'none';
  f.tab.classList.add('x-tab-active');
  f.main.Items.Workspace.getActiveTab = () => f.card;
  const toolbar = f.addElement(f.document.body, 'div', {tid: 'MF;cntMain;tlbMainToolbar'});
  const button = f.addElement(toolbar, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnFilestorage', ext: {}});
  const scenarioRef = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  button.click = () => {
    f.tab.classList.remove('x-tab-active');
    filesTab.classList.add('x-tab-active');
    f.document.body.appendChild(filesTab);
    f.formEl.style.display = '';
    f.main.Items.Workspace.getActiveTab = () => filesCard;
    f.sender.CurrentDirectory = '/';
    for (const crumb of f.bar.children.slice(1)) crumb.remove();
    for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.length = 0;
    f.store.getCount = () => 0;
    f.store.getTotalCount = () => 0;
    f.grid.children[0].style.display = 'none';
  };
  const result = await f.run('open', {directory: '/', tab_tid: f.tab.getAttribute('data-tid')});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(f.tab.isConnected, true);
  assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef, scenarioRef);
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

test('sorts by size using its header, agreeing with the indicator and full ordered store', async () => {
  const f = storageFixture();
  const smaller = {isModel: true, data: {...f.item.data, FileName: 'small.csv', FilePath: directory + '/small.csv', Size: 0}};
  for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.push(smaller);
  f.store.getCount = () => 4;
  f.store.getTotalCount = () => 4;
  const header = f.addElement(f.formEl, 'div', {tid: filesTid + ';colSize', ext: {}});
  const label = f.addElement(header, 'span', {className: 'x-column-header-text-inner'});
  let direction;
  f.store.getSorters = () => ({getRange: () => direction ? [
    {getProperty: () => 'Type', getDirection: () => 'DESC'},
    {getProperty: () => 'Size', getDirection: () => direction},
  ] : []});
  label.click = () => {
    header.classList.remove('x-column-header-sort-' + direction);
    direction = direction === 'DESC' ? 'ASC' : 'DESC';
    header.classList.add('x-column-header-sort-' + direction);
    const files = direction === 'ASC' ? [smaller, f.item] : [f.item, smaller];
    f.store.getRange().splice(2, 2, ...files);
  };
  for (const [direction, sizes] of [['DESC', [27, 0]], ['ASC', [0, 27]], ['DESC', [27, 0]]]) {
    const result = await f.run('sort', {column: 'size'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.sorters.at(-1), {property: 'Size', direction});
    assert.deepEqual(result.output.entries.filter(entry => entry.kind === 'file').map(entry => entry.size_bytes), sizes);
  }
});

test('returns from Files to the prepared scenario without closing either tab', async () => {
  const f = storageFixture();
  const filesTab = f.main.Items.Workspace.getActiveTab().tab.el.dom;
  f.tab.click = () => {
    filesTab.classList.remove('x-tab-active');
    f.tab.classList.add('x-tab-active');
    f.main.Items.Workspace.getActiveTab = () => f.card;
  };
  const result = await f.run('return');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tab_tid, f.tab.getAttribute('data-tid'));
  assert.equal(result.output.directory, null);
  assert.equal(f.tab.isConnected, true);
  assert.equal(filesTab.isConnected, true);
});

test('switches Favorites from table to tiles and preserves the complete bookmark model', async () => {
  const f = storageFixture();
  const active = f.main.Items.Workspace.getActiveTab();
  active.Controller.FController = {};
  const root = f.addElement(f.document.body, 'div', {tid: prefix + ';FavoritesForm'});
  const model = f.makeStore([{data: {id: 'synthetic-favorite-1'}}, {data: {id: 'synthetic-favorite-2'}}]);
  const list = f.addElement(root, 'div', {tid: prefix + ';FavoritesForm;cntTile;ListView;tbl',
    ext: {getStore: () => model}});
  const table = f.addElement(root, 'button', {tid: prefix + ';FavoritesForm;btnTable', ext: {pressed: true}});
  const tiles = f.addElement(root, 'button', {tid: prefix + ';FavoritesForm;btnTile', ext: {pressed: false}});
  tiles.click = () => {
    list.classList.add('bg-listview-tiles');
    f.components.get(tiles.id).pressed = true;
    f.components.get(table.id).pressed = false;
  };
  const result = await f.run('favorites_view', {directory: undefined, view: 'tile'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.favorites, {view: 'tile', count: 2});
  assert.equal(result.output.directory, null);
  assert.equal(result.effect_possible, true);
});

test('activates the exact already-open LGP without replacing the prepared scenario', async () => {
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
  const otherTab = f.addElement(f.document.body, 'div', {tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-3', className: 'x-tab'});
  const app = f.globals.bg.app;
  const pkg = Object.assign(new app.PackageTreeNode(), {PackageFileName: path, ReadOnly: true});
  const node = Object.assign(new app.WorkFlowTreeNode(), {ParentNode: pkg});
  const scenario = {tab: {el: {dom: otherTab}}, Controller: {Node: {data: {node}}, FController: new app.ModelForm()}};
  const nodes = [f.pkg, pkg];
  f.main.FMapTree.PackageNodes = {Count: nodes.length, Items: i => nodes[i]};
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  cell.dispatchEvent = event => {
    assert.equal(event.type, 'dblclick');
    filesTab.classList.remove('x-tab-active');
    otherTab.classList.add('x-tab-active');
    f.main.Items.Workspace.getActiveTab = () => scenario;
  };
  const result = await f.run('open_package', {directory: '/test-user/packages', name: 'sales.lgp'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.package_ref, {path, read_only: true, already_open: true});
  assert.equal(result.output.package_saved, false);
  assert.equal(f.tab.isConnected, true);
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

test('hides a visible column via its native Columns submenu and keeps the model intact', async () => {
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
  f.addElement(menu, 'button', {tid: menuTid + ';columnItem', ext: {menu: childMenu}});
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
});

test('reads Share fields from the active directory and closes only its popup', async () => {
  const f = storageFixture();
  f.globals.URL = URL;
  const nav = f.addElement(f.document.body, 'div', {tid: prefix + ';NavigationBar'});
  const tid = prefix + ';NavigationBar;share';
  const button = f.addElement(nav, 'button', {tid, ext: {}});
  const base = f.workspaceContext.studioWorkspace.loginomUrl;
  const absolute = base + '#files/test-user/inputs';
  const relative = base + '#files/./inputs';
  let closed = 0;
  button.click = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: tid + ';mn', className: 'x-menu',
      ext: {$className: 'Ext.menu.Menu', hide() { closed++; menu.remove(); }}});
    f.addElement(menu, 'input', {tid: tid + ';mn;ShareForm;txtAbsoluteUrl', ext: {getValue: () => absolute}});
    f.addElement(menu, 'input', {tid: tid + ';mn;ShareForm;txtRelativeUrl', ext: {getValue: () => relative}});
  };
  const result = await f.run('share');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.share, {absolute, relative});
  assert.equal(closed, 1);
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

test('opens the exact scheduler form and submits only its Cancel control', async () => {
  const f = storageFixture();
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
  let cancels = 0;
  cell.dispatchEvent = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu',
      ext: {$className: 'Ext.menu.Menu', hide() { menu.remove(); }}});
    const add = f.addElement(menu, 'button', {tid: 'mn;btnAddSchedulerJob', ext: {}});
    add.click = () => {
      menu.remove();
      const dialog = f.addElement(f.document.body, 'div', {className: 'x-window', ext: {modal: true}});
      f.addElement(dialog, 'input', {tid: 'MF;ModalWindow_JobEditor;JobEditor;cbxPackageFileName',
        ext: {getRawValue: () => f.item.data.FilePath}});
      const cancel = f.addElement(dialog, 'button', {tid: 'MF;ModalWindow_JobEditor;btnCancel', ext: {}});
      cancel.click = () => { cancels++; dialog.remove(); };
    };
  };
  const result = await f.run('cancel_service', {directory: packages, name: 'sale.lgp', service: 'job'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.service_cancelled, 'job');
  assert.equal(result.output.package_saved, false);
  assert.equal(cancels, 1);
});

test('reports only assigned tree directories when reading the root table', async () => {
  const f = storageFixture();
  f.sender.CurrentDirectory = '/';
  for (const crumb of f.bar.children.slice(1)) crumb.remove();
  for (const collection of [f.store.getData(), f.store.getData().getSource()]) collection.items.length = 0;
  f.store.getCount = () => 0;
  f.store.getTotalCount = () => 0;
  f.grid.children[0].style.display = 'none';
  const record = (text, parentNode = null) => ({get: key => key === 'text' ? text : null,
    isExpanded: () => true, isLeaf: () => false, parentNode});
  const server = record('Сервер');
  const files = record('Файлы', server);
  const own = record('test-user', files);
  const input = record('inputs', own);
  const foreign = record('unassigned', files);
  server.cascadeBy = visitor => [server, files, own, input, foreign].forEach(visitor);
  f.addElement(f.document.body, 'div', {tid: 'MF;MapTreeForm;tree',
    ext: {getStore: () => ({$className: 'bg.app.MapTreeStore', getRoot: () => server})}});
  const report = await f.run('inspect', {directory: '/'});
  assert.equal(report.status, 'SUCCEEDED', JSON.stringify(report));
  assert.deepEqual(report.output.tree, [{path: directory, expanded: true, leaf: false}]);
  assert.equal(JSON.stringify(report.output).includes('unassigned'), false);
});

test('row mark changes one Checked flag while movement follows ordered records', async () => {
  const f = storageFixture();
  const cell = f.render(f.folder);
  const mark = f.addElement(cell.parentElement, 'span', {className: 'x-grid-checkcolumn'});
  mark.click = () => {
    f.folder.data.Checked = true;
    mark.classList.add('x-grid-checkcolumn-checked');
  };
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

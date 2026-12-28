import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const toolbarTid = 'MF;cntMain;tlbMainToolbar';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
const prefix = 'MF;TF-1';

function setup(options = {}) {
  const f = createStudioFixture({tabTid, ...options});
  f.tab.rect = {x: 450, y: 0, width: 120, height: 28};
  const toolbar = f.addElement(f.document.body, 'div', {tid: toolbarTid});
  toolbar.rect = {x: 0, y: 0, width: 48, height: 800};
  const add = (root, tid, props = {}) => f.addElement(root, 'div', {tid, ...props});
  const button = (root, tid, props = {}) => add(root, tid, {ext: {getXType: () => 'button'}, ...props});
  const expand = button(toolbar, toolbarTid + ';btnExpandCollapse');
  expand.rect = {x: 0, y: 0, width: 48, height: 20};
  let toggles = 0;
  expand.click = () => {
    toggles++;
    toolbar.rect.width = toolbar.rect.width === 48 ? 150 : 48;
    expand.className = toolbar.rect.width === 48 ? 'bg-icon-main-toolbar-arrow-right' : 'bg-icon-main-toolbar-arrow-left';
  };
  expand.className = 'bg-icon-main-toolbar-arrow-right';
  const splitter = add(f.document.body, 'MF;cntMain;bordersplitter');
  splitter.rect = {x: 150, y: 0, width: 0, height: 800};
  const bar = add(f.document.body, prefix + ';NavigationBar');
  bar.rect = {x: 150, y: 10, width: 800, height: 28};
  const nav = add(bar, prefix + ';NavigationBar;NavigationPanel');
  nav.rect = {...bar.rect};
  const crumb = (path, label) => {
    const el = button(nav, prefix + ';cnrNaviMode;b.s_' + path.join('>'), {text: label});
    el.rect = {x: 150 + 130 * (path.length - 1), y: 10, width: 120, height: 28};
    return el;
  };
  crumb(['Сервер'], 'Сервер');
  crumb(['Сервер', 'Пакеты'], 'Пакеты');
  crumb(['Сервер', 'Пакеты', 'Черновик'], 'Черновик');
  f.page.evaluate = async (code, arg) => structuredClone(await runInNewContext(
    typeof code === 'string' ? code : `(${code})(${JSON.stringify(arg)})`, f.globals,
  ));
  const run = async (command, args = {}, settings = {}) => {
    const lifecycle = ['lock', 'create_draft_control'].includes(command)
      || ['package_close', 'tree_close'].includes(command) && args.close_mode !== 'cancel';
    const op = findStudioOp(lifecycle ? 'dock_main_menu_lifecycle' : 'dock_main_menu');
    assert.ok(op, 'main menu is registered in Dock');
    const operationId = settings.operationId ?? 'menu-' + command;
    const {browserTask} = op.prepare({
      operation_id: operationId, document_id: 'doc-1', workflow_id: 'wf-1',
      tab_tid: settings.tabTid ?? tabTid, command, ...args,
    }, f.workspaceContext);
    const task = {...browserTask, operationId, deadline: Date.now() + 2000};
    const code = settings.verify ? '(' + op.verifyCode(task) + ')(page)' : op.browserCode(task);
    const result = await Function('page', 'return ' + code)(f.page);
    op.validateReceipt({parameters: task.parameters, checkpoint: browserTask}, result);
    return result;
  };
  f.globals.setTimeout = setTimeout;
  f.globals.Event = Event;
  return {...f, toolbar, expand, bar, nav, crumb, add, button, run, toggles: () => toggles};
}

test('expands, verifies and collapses the Studio toolbar without switching tabs', async () => {
  const f = setup();
  const expanded = await f.run('toolbar_width', {expanded: true});
  assert.equal(expanded.status, 'SUCCEEDED', expanded.error?.code);
  assert.equal(expanded.output.toolbar_width, 150);
  assert.equal(expanded.output.tab_tid, tabTid);
  assert.equal(expanded.output.package_saved, false);
  assert.equal((await f.run('toolbar_width', {expanded: true}, {verify: true})).status, 'SUCCEEDED');
  assert.equal(f.toggles(), 1);
  const collapsed = await f.run('toolbar_width', {expanded: false}, {operationId: 'collapse'});
  assert.equal(collapsed.status, 'SUCCEEDED');
  assert.equal(collapsed.output.toolbar_width, 48);
  assert.equal(f.toggles(), 2);
});

test('reports only numeric toolbar preferences and classifies an invalid stored value', async () => {
  const f = setup();
  let width = '-150';
  f.globals.localStorage = {getItem: key => {
    assert.equal(key, 'analyst:MainToolbarWidth');
    return width;
  }};
  const first = await f.run('inspect');
  assert.equal(first.status, 'SUCCEEDED', first.error?.code);
  assert.equal(first.output.stored_toolbar_width, -150);
  assert.equal(first.output.toolbar_preference, 'compact');
  width = 'invalid';
  const after = await f.run('inspect', {}, {operationId: 'invalid-preference'});
  assert.equal(after.status, 'SUCCEEDED', after.error?.code);
  assert.equal(after.output.stored_toolbar_width, null);
  assert.equal(after.output.toolbar_preference, 'invalid');
});

test('refuses a masked toolbar or a changed session before any gesture', async () => {
  const f = setup();
  const mask = f.add(f.document.body, 'mask', {className: 'x-mask'});
  assert.equal((await f.run('toolbar_width', {expanded: true})).status, 'NOT_APPLIED');
  mask.remove();
  f.main.FMapTree.FServerConnection.Session = {};
  assert.equal((await f.run('toolbar_width', {expanded: true})).status, 'NOT_APPLIED');
  assert.equal(f.toggles(), 0);
});

test('switches menu panels and keeps the original tab and path', async () => {
  const f = setup();
  const app = f.button(f.toolbar, toolbarTid + ';btnAvatar');
  const packages = f.button(f.toolbar, toolbarTid + ';btnPackagesMenu');
  app.rect = {x: 0, y: 30, width: 48, height: 20};
  packages.rect = {x: 0, y: 60, width: 48, height: 20};
  let panel = null;
  const toggle = name => {
    const open = panel?.getAttribute('data-tid') !== name;
    panel?.remove();
    panel = open ? f.add(f.document.body, name) : null;
    if (panel) panel.rect = {x: 55, y: 60, width: 350, height: 200};
    if (name === 'MF;MainMenuForm' && panel) {
      f.button(panel, name + ';btnSavePackage', {className: 'x-btn-disabled'});
      f.button(panel, name + ';btnOpenPackage');
    }
  };
  app.click = () => toggle('MF;AppMenuForm');
  packages.click = () => toggle('MF;MainMenuForm');
  const first = await f.run('panel', {panel: 'app', open: true});
  assert.equal(first.status, 'SUCCEEDED', first.error?.code);
  assert.equal(first.output.panel, 'app');
  const selected = await f.run('panel', {panel: 'packages', open: true}, {operationId: 'other-panel'});
  assert.equal(selected.status, 'SUCCEEDED', selected.error?.code);
  assert.equal(selected.output.panel, 'packages');
  assert.equal(selected.output.tab_tid, tabTid);
  assert.equal(selected.output.menu.find(item => item.name === 'btnSavePackage').enabled, false);
  assert.equal(selected.output.menu.find(item => item.name === 'btnOpenPackage').enabled, true);
  assert.equal((await f.run('panel', {panel: 'packages', open: false}, {operationId: 'close-panel'})).output.panel, null);
});

test('opens the actual file dialog and only cancels it, preserving the active view', async () => {
  const f = setup();
  const menu = f.add(f.document.body, 'MF;MainMenuForm');
  menu.rect = {x: 55, y: 40, width: 300, height: 300};
  const item = f.button(menu, 'MF;MainMenuForm;btnOpenPackage');
  item.rect = {x: 70, y: 50, width: 120, height: 28};
  let applied = 0;
  let cancelled = 0;
  item.click = () => {
    menu.remove();
    const dialog = f.add(f.document.body, 'OpenDialogForm', {className: 'x-window'});
    dialog.rect = {x: 50, y: 80, width: 400, height: 350};
    const apply = f.button(dialog, 'OpenDialogForm;btnOpen', {text: 'Открыть'});
    apply.rect = {x: 100, y: 150, width: 100, height: 25};
    apply.click = () => applied++;
    const cancel = f.button(dialog, 'OpenDialogForm;btnCancel', {text: 'Отмена'});
    cancel.rect = {x: 240, y: 150, width: 100, height: 25};
    cancel.click = () => { cancelled++; dialog.remove(); };
  };
  const result = await f.run('package_dialog_cancel', {dialog: 'open'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.dialog_cancelled, 'open');
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(applied, 0);
  assert.equal(cancelled, 1);
});

test('uses the active address bar and only verifies history when the expected route becomes active', async () => {
  const f = setup();
  const back = f.button(f.bar, prefix + ';back');
  back.rect = {x: 560, y: 10, width: 35, height: 28};
  const foreign = f.add(f.document.body, 'MF;TF;NavigationBar');
  const foreignBack = f.button(foreign, 'MF;TF;back');
  foreignBack.click = () => assert.fail('inactive frame used');
  back.click = () => {
    f.nav.children.at(-1).remove();
    f.crumb(['Сервер', 'Пакеты', 'Другой'], 'Другой');
    f.controller.Node = {data: {node: {}}};
  };
  const expected = ['Сервер', 'Пакеты', 'Другой'];
  const result = await f.run('history', {direction: 'back', path: expected});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.breadcrumbs, expected);
  assert.equal((await f.run('history', {direction: 'back', path: expected}, {verify: true})).status, 'SUCCEEDED');
});

test('reads the address editor and cancels with Escape in the same frame', async () => {
  const f = setup();
  const toggle = f.button(f.bar, prefix + ';cnrNaviMode;b-3');
  toggle.rect = {x: 600, y: 10, width: 25, height: 28};
  let key = null;
  toggle.click = () => {
    const editor = f.add(f.bar, prefix + ';cnrEditMode');
    const field = f.add(editor, prefix + ';cnrEditMode;inputItem', {ext: {getXType: () => 'combobox'}});
    const input = f.add(field, prefix + ';cnrEditMode;test-input');
    input.value = '\\Пакеты\\Черновик';
    input.rect = {x: 640, y: 10, width: 300, height: 28};
    f.components.get(field.id).inputEl = {dom: input};
    input.focus = () => { f.document.activeElement = input; };
    input.dispatchEvent = event => {
      key = event.key;
      if (key === 'Escape') editor.remove();
    };
  };
  f.globals.KeyboardEvent = class { constructor(_name, details) { Object.assign(this, details); } };
  const result = await f.run('address_edit', {mode: 'read'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.editor_path, '\\Пакеты\\Черновик');
  assert.equal(key, 'Escape');
  assert.deepEqual(result.output.breadcrumbs, ['Сервер', 'Пакеты', 'Черновик']);
});

function treeFixture(options = {}) {
  const f = setup(options);
  const root = f.add(f.document.body, 'MF;MapTreeForm');
  root.rect = {x: 400, y: 120, width: 420, height: 500};
  const server = {data: {text: 'Сервер', expanded: true}};
  const packages = {parentNode: server, data: {text: 'Пакеты', expanded: false}};
  const rows = new Map();
  const hooks = {};
  const view = {
    findItemByChild: el => el.parentElement,
    getRecord: el => rows.get(el),
    getStore: () => ({isLoading: () => false}),
  };
  const tree = f.add(root, 'MF;MapTreeForm;tree', {ext: view});
  let selected = null;
  f.components.get(tree.id).getSelectionModel = () => ({getSelection: () => selected ? [selected] : []});
  const container = f.add(tree, 'test-record');
  const label = f.add(container, 'MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText', {text: 'Пакеты'});
  const expander = f.add(container, 'MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeExpander');
  label.rect = {x: 480, y: 175, width: 100, height: 28};
  expander.rect = {x: 435, y: 175, width: 20, height: 28};
  rows.set(container, packages);
  expander.click = () => { packages.data.expanded = !packages.data.expanded; };
  label.dispatchEvent = event => {
    assert.equal(event.type, 'contextmenu');
    selected = packages;
    const menu = f.add(f.document.body, 'mn', {className: 'x-menu', ext: {}});
    menu.rect = {x: 600, y: 185, width: 150, height: 250};
    f.components.get(menu.id).hide = () => menu.remove();
    const finder = f.button(menu, 'mn;btnFindNode', {text: 'Найти...'});
    return hooks.openFind?.(finder);
  };
  f.globals.MouseEvent = class { constructor(type, details) { this.type = type; Object.assign(this, details); } };
  return {...f, root, tree, packages, label, rows, hooks, choose: value => { selected = value; }};
}

test('binds a navigation row to its tree record and checks both directions of expansion', async () => {
  const f = treeFixture();
  const selection = {path: ['Сервер', 'Пакеты']};
  const opened = await f.run('tree_expand', {...selection, expanded: true});
  assert.equal(opened.status, 'SUCCEEDED', opened.error?.code);
  assert.equal(opened.output.expanded, true);
  assert.equal(f.packages.data.expanded, true);
  const closed = await f.run('tree_expand', {...selection, expanded: false}, {operationId: 'tree-close'});
  assert.equal(closed.status, 'SUCCEEDED', closed.error?.code);
  assert.equal(f.packages.data.expanded, false);
  f.rows.clear();
  assert.equal((await f.run('tree_expand', {...selection, expanded: true}, {operationId: 'stale-row'})).status, 'NOT_APPLIED');
  assert.equal(f.packages.data.expanded, false);
});

test('inspects navigation commands for exactly the selected row and dismisses its menu', async () => {
  const f = treeFixture();
  const result = await f.run('tree_context', {path: ['Сервер', 'Пакеты']});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.selection, ['Сервер', 'Пакеты']);
  assert.ok(result.output.context_menu.some(item => item.name === 'btnFindNode' && item.enabled));
  assert.equal(f.document.querySelectorAll('.x-menu').length, 0);
});

test('searches by the admitted label and verifies the selected native record', async () => {
  const f = treeFixture();
  const match = {parentNode: f.packages, data: {text: 'Сценарий А'}};
  let term;
  f.hooks.openFind = finder => {
    finder.rect = {x: 630, y: 205, width: 100, height: 28};
    finder.click = () => {
      finder.parentElement.remove();
      const id = 'MF;FindNodeForm';
      const modal = f.add(f.document.body, id, {className: 'x-window'});
      modal.rect = {x: 460, y: 300, width: 400, height: 300};
      for (const [name, rawValue] of [['cbxNodeType', 'Все'], ['cbxSearchBy', 'По метке']]) {
        f.add(modal, id + ';' + name, {ext: {getValue: () => 0, getRawValue: () => rawValue}});
      }
      f.add(modal, id + ';chkFindFromSelection', {ext: {getValue: () => false}});
      const field = f.add(modal, id + ';edtLabel', {ext: {}});
      const editor = f.add(field, 'label-editor');
      editor.rect = {x: 500, y: 400, width: 220, height: 28};
      editor.focus = () => { f.document.activeElement = editor; };
      editor.dispatchEvent = () => {};
      f.components.get(field.id).inputEl = {dom: editor};
      const apply = f.button(modal, id + ';btnApply');
      apply.rect = {x: 600, y: 490, width: 70, height: 25};
      apply.click = () => { term = editor.value; f.choose(match); modal.remove(); };
    };
  };
  const expected = ['Сервер', 'Пакеты', 'Сценарий А'];
  const result = await f.run('tree_find', {path: ['Сервер', 'Пакеты'], node_type: 'all', criterion: 'label',
    query: 'Сценарий А', from_selection: false, destination: expected});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.selection, expected);
  assert.equal(result.output.search_result, 'found');
  assert.equal(term, 'Сценарий А');
});

test('cancels the exact dirty personal package prompt and refuses a different package before clicking', async () => {
  const personal = '/analyst/example.lgp';
  const f = setup({packagePath: personal});
  f.pkg.Package = {};
  f.pkg.PackageName = 'example';
  f.pkg.HasRunningNodes = () => false;
  const connection = f.main.FMapTree.FServerConnection;
  connection.Session.IsPackageModified = async pkg => pkg === f.pkg.Package;
  f.main.FMapTree.PackageNodes = {Count: 1, Items: () => f.pkg};
  const menu = f.add(f.document.body, 'MF;MainMenuForm');
  const close = f.button(menu, 'MF;MainMenuForm;btnClosePackage');
  close.rect = {x: 150, y: 120, width: 130, height: 28};
  let clicked = 0;
  let discard = 0;
  close.click = () => {
    clicked++;
    menu.remove();
    const modal = f.add(f.document.body, 'test-message', {className: 'x-window x-message-box'});
    f.add(modal, 'msgbox;cnt;cnt', {text: 'Сохранить изменения в пакете "example"?'});
    const save = f.button(modal, 'msgbox;tlb;yes', {text: 'Сохранить'});
    save.click = () => assert.fail('save was not requested');
    const no = f.button(modal, 'msgbox;tlb;no', {text: 'Не сохранять'});
    no.click = () => discard++;
    const cancel = f.button(modal, 'msgbox;tlb;cancel', {text: 'Отмена'});
    cancel.rect = {x: 150, y: 180, width: 120, height: 28};
    cancel.click = () => modal.remove();
  };
  const mismatch = await f.run('package_close', {package_path: '/analyst/other.lgp', close_mode: 'cancel'});
  assert.equal(mismatch.status, 'NOT_APPLIED');
  assert.equal(clicked, 0);
  const result = await f.run('package_close', {package_path: personal, close_mode: 'cancel'}, {operationId: 'cancel-package-close'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.close_result, 'cancelled');
  assert.equal(f.tab.isConnected, true);
  assert.equal(clicked, 1);
  assert.equal(discard, 0);
});

test('opens the About tab and reads the edition and version from its own frame', async () => {
  const f = setup();
  const menu = f.add(f.document.body, 'MF;AppMenuForm');
  const about = f.button(menu, 'MF;AppMenuForm;btnAbout');
  about.rect = {x: 150, y: 120, width: 130, height: 28};
  about.click = () => {
    menu.remove();
    f.tab.classList.remove('x-tab-active');
    const next = f.add(f.document.body, 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2', {
      text: 'О программе', className: 'x-tab-active',
    });
    const form = f.add(f.document.body, 'MF;TF-2;About');
    f.add(form, 'MF;TF-2;About;lblPlatformEditionValue', {text: 'Enterprise'});
    f.add(form, 'MF;TF-2;About;lblVersionValue', {text: '7.4.2'});
    const card = {tab: {el: {dom: next}}};
    f.main.Items.Workspace.getActiveTab = () => card;
  };
  const result = await f.run('section', {target: 'about'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.edition, 'Enterprise');
  assert.equal(result.output.version, '7.4.2');
});

test('context navigation confirms the requested address after selecting the native tree command', async () => {
  const f = treeFixture();
  f.hooks.openFind = finder => {
    const menu = finder.parentElement;
    const show = f.button(menu, 'mn;btnShow', {text: 'Перейти'});
    show.rect = {x: 630, y: 205, width: 100, height: 28};
    show.click = () => {
      menu.remove();
      f.root.remove();
      f.nav.children.at(-1).remove();
      f.controller.Node = {data: {node: f.packages.data.node}};
    };
  };
  f.packages.data.node = {};
  const path = ['Сервер', 'Пакеты'];
  const result = await f.run('tree_route', {path, destination: path, route: 'show'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.breadcrumbs, path);
  assert.equal(result.output.panel, null);
});

test('locks only on request and proves the lock surface without reading credentials', async () => {
  const f = setup();
  const menu = f.add(f.document.body, 'MF;AppMenuForm');
  const lock = f.button(menu, 'MF;AppMenuForm;btnLock');
  lock.rect = {x: 150, y: 120, width: 130, height: 28};
  lock.click = () => {
    menu.remove();
    const modal = f.add(f.document.body, 'LockForm', {className: 'bg-login'});
    const form = f.add(modal, 'LockForm;pnlLoginFormFields');
    const password = f.add(form, 'LockForm;edtPassword');
    Object.defineProperty(password, 'value', {get: () => assert.fail('credential was read')});
    f.add(modal, 'LockForm;pnlLoginBlank;cmp');
  };
  const result = await f.run('lock', {confirm_lock: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.locked, true);
  assert.equal(result.output.tab_tid, tabTid);
});

test('requires a popup from Studio when opening help and preserves the source tab', async () => {
  const f = setup();
  const menu = f.add(f.document.body, 'MF;AppMenuForm');
  const help = f.button(menu, 'MF;AppMenuForm;btnHelp');
  help.rect = {x: 150, y: 120, width: 130, height: 28};
  let onPopup;
  f.page.waitForEvent = type => {
    assert.equal(type, 'popup');
    return new Promise(resolve => { onPopup = resolve; });
  };
  help.click = () => { menu.remove(); onPopup({}); };
  const result = await f.run('external', {external_page: 'help'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.popup_opened, true);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal((await f.run('external', {external_page: 'help'}, {verify: true})).status, 'SUCCEEDED');
});

test('reads package availability through the disabled save group while refusing a foreign mask', async () => {
  const f = setup();
  const menu = f.add(f.document.body, 'MF;MainMenuForm');
  const disabled = f.add(menu, 'MF;MainMenuForm;pnlSaveClosePackage', {className: 'x-item-disabled x-masked'});
  f.add(disabled, 'native-mask', {className: 'x-mask'});
  f.button(disabled, 'MF;MainMenuForm;btnCloseAllPackages');
  const result = await f.run('inspect');
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.menu.find(item => item.name === 'btnCloseAllPackages').enabled, false);
  f.add(f.document.body, 'foreign-mask', {className: 'x-mask'});
  assert.equal((await f.run('inspect', {}, {operationId: 'foreign-with-disabled'})).status, 'NOT_APPLIED');
});

test('reads package locales from the properties form and cancels without applying', async () => {
  const f = treeFixture();
  f.hooks.openFind = finder => {
    const item = f.button(finder.parentElement, 'mn;btnEditProperties', {text: 'Свойства...'});
    item.rect = {x: 630, y: 205, width: 100, height: 28};
    item.click = () => {
      item.parentElement.remove();
      const form = f.add(f.document.body, 'PackageForm', {className: 'x-window'});
      f.add(form, 'PackageForm;cbxLocale', {ext: {getValue: () => 'ru_RU', getRawValue: () => 'Russian (Russia)'}});
      const cancel = f.button(form, 'PackageForm;btnCancel', {text: 'Отмена'});
      cancel.rect = {x: 800, y: 410, width: 110, height: 24};
      cancel.click = () => form.remove();
    };
  };
  const result = await f.run('tree_form_cancel', {path: ['Сервер', 'Пакеты'], form: 'package_properties'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.locale, {code: 'ru_RU', label: 'Russian (Russia)'});
  assert.equal(f.document.querySelectorAll('.x-window').length, 0);
});

test('creates a draft through Ctrl and verifies that the Home tab stays attached', async () => {
  const f = setup();
  f.tab.textContent = 'Начало';
  const allPackages = [f.pkg];
  f.main.FMapTree.PackageNodes = {get Count() { return allPackages.length; }, Items: index => allPackages[index]};
  const menu = f.add(f.document.body, 'MF;MainMenuForm');
  const draft = f.button(menu, 'MF;MainMenuForm;btnCreateUnsavedPackage');
  draft.rect = {x: 150, y: 120, width: 130, height: 28};
  f.globals.MouseEvent = class { constructor(type, details) { this.type = type; Object.assign(this, details); } };
  draft.dispatchEvent = event => {
    assert.equal(event.type, 'click');
    assert.equal(event.ctrlKey, true);
    menu.remove();
    const pkg = Object.assign(new f.pkg.constructor(), {ReadOnly: false, PackageFileName: ''});
    allPackages.push(pkg);
    const workflow = Object.assign(new f.workflow.constructor(), {ParentNode: pkg});
    const tab = f.add(f.document.body, 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2', {
      text: 'Сценарий', className: 'x-tab-active',
    });
    const card = {tab: {el: {dom: tab}}, Controller: {Node: {data: {node: workflow}},
      FController: new f.controller.FController.constructor()}};
    f.tab.classList.remove('x-tab-active');
    f.main.Items.Workspace.getActiveTab = () => card;
  };
  const result = await f.run('create_draft_control', {confirm_create_draft: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.draft_created, true);
  assert.equal(f.tab.isConnected, true);
  assert.equal(allPackages.length, 2);
});

test('cancels the address Save As form only for the active read-only package', async () => {
  const f = setup({readOnly: true, packagePath: '/analyst/example.lgp'});
  const save = f.button(f.bar, prefix + ';NavigationBar;tlb;b');
  save.rect = {x: 950, y: 10, width: 25, height: 28};
  let saved = 0;
  let cancelled = 0;
  save.click = () => {
    const modal = f.add(f.document.body, 'SaveDialogForm', {className: 'x-window'});
    const submit = f.button(modal, 'SaveDialogForm;btnOpen', {text: 'Сохранить'});
    submit.click = () => saved++;
    const cancel = f.button(modal, 'SaveDialogForm;btnCancel', {text: 'Отмена'});
    cancel.rect = {x: 150, y: 180, width: 120, height: 28};
    cancel.click = () => { cancelled++; modal.remove(); };
  };
  const result = await f.run('package_dialog_cancel', {dialog: 'address_save_as'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.dialog_cancelled, 'address_save_as');
  assert.equal(saved, 0);
  assert.equal(cancelled, 1);
});

test('resizes an expanded toolbar through its owned splitter and reads the new width', async () => {
  const f = setup();
  const expanded = await f.run('toolbar_width', {expanded: true});
  assert.equal(expanded.status, 'SUCCEEDED');
  const splitter = f.document.querySelectorAll('[data-tid="MF;cntMain;bordersplitter"]')[0];
  splitter.className = 'x-splitter-vertical';
  splitter.rect = {x: 150, y: 0, width: 5, height: 800};
  splitter.id = 'fixture-splitter';
  f.components.set(splitter.id, {el: {dom: splitter}, getXType: () => 'bordersplitter'});
  f.globals.innerWidth = 1280;
  let dragging = false;
  let moves = 0;
  f.page.mouse = {
    async move(x) {
      moves++;
      if (dragging) f.toolbar.rect.width = Math.round(x - 2.5);
    },
    async down() { assert.equal(dragging, false); dragging = true; },
    async up() { assert.equal(dragging, true); dragging = false; },
  };
  const result = await f.run('toolbar_resize', {width_px: 200});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.toolbar_width, 200);
  assert.equal(dragging, false);
  assert.equal(moves, 2);
});

test('closes the exact clean personal package from the tree and verifies the remaining workspace', async () => {
  const personal = '/analyst/example.lgp';
  const f = treeFixture({packagePath: personal});
  f.pkg.Package = {};
  f.pkg.HasRunningNodes = () => false;
  f.main.FMapTree.FServerConnection.Session.IsPackageModified = async () => false;
  const inventory = [f.pkg];
  f.main.FMapTree.PackageNodes = {get Count() { return inventory.length; }, Items: i => inventory[i]};
  f.packages.data.node = f.pkg;
  f.hooks.openFind = finder => {
    const menu = finder.parentElement;
    const close = f.button(menu, 'mn;btnClosePackage', {text: 'Закрыть пакет'});
    close.rect = {x: 630, y: 205, width: 100, height: 28};
    close.click = () => {
      menu.remove();
      f.root.remove();
      f.tab.remove();
      inventory.pop();
      const tab = f.add(f.document.body, 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2', {
        text: 'Начало', className: 'x-tab-active',
      });
      const card = {tab: {el: {dom: tab}}};
      f.main.Items.Workspace.getActiveTab = () => card;
    };
  };
  const path = ['Сервер', 'Пакеты'];
  const result = await f.run('tree_close', {path, package_path: personal, close_mode: 'clean'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.close_result, 'closed');
  assert.equal(f.tab.isConnected, false);
  assert.equal(inventory.length, 0);
});

test('Dock validates and records the admitted action through actionRuntime without replaying the gesture', async () => {
  const f = setup();
  const events = [];
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace: f.workspaceContext.studioWorkspace,
    onRecord: async record => events.push(record),
    execute: async code => structuredClone(await runInNewContext(code)(f.page)),
  });
  const op = findStudioOp('dock_main_menu');
  const request = {operation_id: 'menu-runtime', document_id: 'doc-1', workflow_id: 'wf-1',
    tab_tid: tabTid, command: 'toolbar_width', expanded: true};
  const result = await runtime.runStudioOp(op, request);
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.toolbar_width, 150);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.deepEqual(events.map(event => event.phase), ['studio_op_admitted', 'studio_op_completed']);
  assert.deepEqual(await runtime.runStudioOp(op, request), result);
  assert.equal(f.toggles(), 1);
});

test('keeps package release, draft creation and session lock out of the automatic shutdown profile', () => {
  const menu = findStudioOp('dock_main_menu');
  const lifecycle = findStudioOp('dock_main_menu_lifecycle');
  assert.ok(lifecycle);
  assert.equal(lifecycle.enabled({userProfile: true, config: {closeSavedPackageOnShutdown: true}}), false);
  assert.equal(lifecycle.enabled({userProfile: true, config: {acceptanceCleanupPackage: '/analyst/example.lgp'}}), false);
  assert.equal(lifecycle.enabled({userProfile: true, config: {}}), true);
  assert.equal(menu.enabled({userProfile: true, config: {closeSavedPackageOnShutdown: true}}), true);
  assert.equal(menu.tool.inputSchema.properties.close_mode.const, 'cancel');
  assert.equal(menu.tool.inputSchema.properties.command.enum.includes('lock'), false);
});

test('refuses closing a personal file outside the selected package directory before browser admission', () => {
  const personal = '/analyst/example.lgp';
  const f = setup({packagePath: personal});
  const op = findStudioOp('dock_main_menu_lifecycle');
  const request = {operation_id: 'menu-outside-directory', document_id: 'doc-1', workflow_id: 'wf-1',
    tab_tid: tabTid, command: 'package_close', package_path: personal, close_mode: 'discard'};
  const metadata = f.workspaceContext.studioWorkspace.metadata;
  f.workspaceContext.studioWorkspace.requireStorageBinding = true;
  f.workspaceContext.getStorageBinding = () => ({
    origin: 'https://studio.example.invalid', document_id: 'doc-1', session_id: metadata.sessionId,
    loginom_account: 'analyst', loginom_build: '7.4.2',
    directories: {packages: '/analyst/assigned', inputs: '/analyst/inputs', exports: '/analyst/exports'},
  });
  assert.throws(() => op.prepare(request, f.workspaceContext), /outside the selected Loginom directory/);
});

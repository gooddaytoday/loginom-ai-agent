import assert from 'node:assert/strict';
import {randomInt} from 'node:crypto';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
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
  const progress = button(toolbar, toolbarTid + ';btnProgress');
  progress.rect = {x: 0, y: 40, width: 48, height: 28};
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
  const cardRoot = add(f.document.body, prefix);
  f.card.el = {dom: cardRoot};
  const bar = add(cardRoot, prefix + ';NavigationBar', {ext: {ownerCt: f.card}});
  bar.rect = {x: 150, y: 10, width: 800, height: 28};
  cardRoot.rect = {...bar.rect};
  const nav = add(bar, prefix + ';NavigationBar;NavigationPanel', {ext: {ownerCt: f.components.get(bar.id)}});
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
    const request = {
      operation_id: operationId, document_id: 'doc-1', workflow_id: 'wf-1',
      tab_tid: settings.tabTid ?? tabTid, command, ...args,
    };
    validateActionParameters(op.tool.inputSchema, request);
    const {browserTask} = op.prepare(request, f.workspaceContext);
    const task = {...browserTask, operationId, deadline: Date.now() + (settings.deadlineMs ?? 2000)};
    const code = settings.verify ? '(' + op.verifyCode(task) + ')(page)' : op.browserCode(task);
    const result = await Function('page', 'return ' + code)(f.page);
    op.validateReceipt({parameters: task.parameters, checkpoint: browserTask}, result);
    return result;
  };
  f.globals.setTimeout = setTimeout;
  f.globals.Event = Event;
  return {...f, toolbar, expand, progress, bar, nav, crumb, add, button, run, toggles: () => toggles};
}

function messageBox(f, parent = f.document.body) {
  return f.add(parent, null, {className: 'x-window x-message-box',
    ext: {$className: 'Ext.window.MessageBox', modal: true}});
}

function consoleFixture(f, docked) {
  const tid = docked ? 'MF;ConsoleForm' : 'ConsoleForm';
  const root = f.add(f.document.body, tid, {
    className: docked ? 'x-docked-bottom x-panel-status-docked-bottom' : '',
    ext: {$className: 'bg.app.view.ConsoleForm'},
  });
  root.rect = {x: 300, y: 600, width: 300, height: 150};
  f.add(root, tid + ';tabProgressConfig');
  const contents = f.add(root, tid + ';ProgressForm');
  contents.style.display = 'none';
  f.progress.className = 'x-btn-pressed';
  return root;
}

for (const docked of [false, true]) {
  test('inspects and toggles the ' + (docked ? 'docked' : 'floating') + ' console with ProgressForm hidden', async () => {
    const f = setup();
    let root;
    let clicks = 0;
    f.progress.click = () => {
      clicks++;
      if (root) {
        root.remove();
        root = null;
        f.progress.className = '';
      } else {
        root = consoleFixture(f, docked);
      }
    };
    const opened = await f.run('processes', {open: true});
    assert.equal(opened.status, 'SUCCEEDED', opened.error?.code);
    assert.equal(opened.output.console_open, true);
    const inspection = await f.run('inspect');
    assert.equal(inspection.output.console_open, true);
    const closed = await f.run('processes', {open: false}, {operationId: 'close-console'});
    assert.equal(closed.status, 'SUCCEEDED', closed.error?.code);
    assert.equal(closed.output.console_open, false);
    assert.equal(clicks, 2);
  });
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

test('reports missing history controls and refuses to navigate using them', async () => {
  const f = addressFixture();
  const {output} = await f.run('inspect');
  for (const direction of ['back', 'forward', 'up']) {
    assert.equal(output.history.find(control => control.name === direction).visible, false);
    const result = await f.run('history', {direction, path: output.breadcrumbs}, {operationId: 'missing-' + direction});
    assertControlUnavailable(result, f);
  }
});

function addressFixture(suffix = 3, original = '\\Пакеты\\Черновик') {
  const f = setup();
  const panelComponent = f.components.get(f.nav.id);
  const mode = f.add(f.nav, prefix + ';cnrNaviMode', {ext: {ownerCt: panelComponent}});
  const crumbs = f.add(mode, null);
  for (const child of [...f.nav.children]) {
    if (child !== mode) crumbs.appendChild(child);
  }
  const crumb = (...args) => crumbs.appendChild(f.crumb(...args));
  const toggle = f.button(mode, prefix + ';cnrNaviMode;b-' + suffix, {
    className: 'navigation-panel-btn-switch',
    ext: {ownerCt: f.components.get(mode.id)},
  });
  toggle.rect = {x: 600, y: 10, width: 25, height: 28};
  const edit = {};
  const gestures = {clicks: [], keys: [], focus: 0, inputs: 0, writes: 0, saves: 0};
  edit.close = () => {
    edit.root.remove();
    mode.style.display = '';
  };
  edit.open = () => {
    const editor = f.add(f.nav, prefix + ';cnrEditMode', {ext: {ownerCt: panelComponent}});
    const field = f.add(editor, prefix + ';inputItem', {
      ext: {getXType: () => 'combobox', ownerCt: f.components.get(editor.id)},
    });
    const input = f.addElement(field, 'input');
    input.type = 'text';
    let value = original;
    Object.defineProperty(input, 'value', {
      get: () => value,
      set: next => { gestures.writes++; value = next; },
    });
    input.rect = {x: 640, y: 10, width: 300, height: 28};
    f.components.get(field.id).inputEl = {dom: input};
    f.add(field, prefix + ';inputItem;trg_picker');
    input.focus = () => { gestures.focus++; f.document.activeElement = input; };
    input.setSelectionRange = (start, end) => { input.selectionStart = start; input.selectionEnd = end; };
    input.dispatchEvent = event => {
      if (event.key) gestures.keys.push(event.key);
      if (event.type === 'input') gestures.inputs++;
      if (event.key === 'Escape') {
        edit.key = event.key;
        edit.close();
      }
      if (event.key === 'Enter') edit.submit?.(input.value);
    };
    mode.style.display = 'none';
    Object.assign(edit, {root: editor, field, input});
  };
  toggle.click = () => { gestures.clicks.push(toggle); edit.open(); };
  const save = f.button(f.bar, prefix + ';NavigationBar;tlb;b');
  save.click = () => { gestures.saves++; };
  f.page.keyboard = {async press(key) { gestures.keys.push(key); }};
  f.globals.KeyboardEvent = class { constructor(_name, details) { Object.assign(this, details); } };
  return {...f, nav: crumbs, panel: f.nav, crumb, mode, toggle, edit, original, gestures};
}

function assertControlUnavailable(result, f) {
  assert.equal(result.status, 'NOT_APPLIED', result.error?.code);
  assert.equal(result.error?.code, 'MAIN_MENU_CONTROL_UNAVAILABLE');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.gestures, {clicks: [], keys: [], focus: 0, inputs: 0, writes: 0, saves: 0});
}

const modulePath = ['Сервер', 'Пакеты', 'Черновик', 'Сервер'];
const scenarioPath = [...modulePath, 'Сценарий'];
const moduleAddress = '\\Пакеты\\Черновик\\Сервер';
const addressCommands = {
  address_edit: {mode: 'read'},
  address_apply: {address: moduleAddress, path: modulePath},
};

function moduleAddressFixture(suffix) {
  const f = addressFixture(suffix, moduleAddress + '\\Сценарий');
  f.nav.children[0].textContent = '';
  f.crumb(modulePath, 'Сервер');
  const scenario = f.crumb(scenarioPath, 'Сценарий');
  f.edit.submit = value => {
    assert.equal(value, moduleAddress);
    f.edit.close();
    scenario.remove();
    f.controller.Node = {data: {node: {}}};
  };
  return f;
}

function assertAddressResult(result, f, command, clicks) {
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(result.output.editor_open, false);
  if (command === 'address_edit') {
    assert.equal(result.output.address_result, 'cancelled');
    assert.equal(result.output.editor_path, f.original);
    assert.deepEqual(result.output.breadcrumbs, scenarioPath);
    assert.deepEqual(f.gestures, {clicks, keys: ['Escape'], focus: 1, inputs: 0, writes: 0, saves: 0});
    return;
  }
  assert.equal(result.output.address_result, 'applied');
  assert.deepEqual(result.output.breadcrumbs, modulePath);
  assert.deepEqual(f.gestures, {clicks, keys: ['Enter'], focus: 2, inputs: 1, writes: 1, saves: 0});
}

// Model the CSS pseudo-element covering the target without creating a DOM child.
function maskHitTarget(f, owner, target, transient) {
  owner.classList.add('bg-mask-message');
  const hit = f.document.elementFromPoint.bind(f.document);
  f.document.elementFromPoint = (x, y) => {
    const element = hit(x, y);
    if (!target.contains(element) || !owner.classList.contains('bg-mask-message')) return element;
    if (transient) owner.classList.remove('bg-mask-message');
    return owner;
  };
}

function moduleRepaintFixture(maskLocation) {
  const path = ['Сервер', 'Пакеты', 'Package1', 'Модуль1'];
  const address = '\\Пакеты\\Package1\\Модуль1';
  const f = addressFixture(3, address + '\\Сценарий');
  f.tab.textContent = 'Сценарий';
  f.nav.children.at(-1).remove();
  f.crumb(path.slice(0, -1), 'Package1');
  const ancestor = f.crumb(path, 'Модуль1');
  const scenario = f.crumb([...path, 'Сценарий'], 'Сценарий');
  const child = 'Подключения';
  const arrow = f.add(ancestor, null, {className: 'x-btn-wrap x-btn-split x-btn-split-right'});
  arrow.rect = {...ancestor.rect};
  f.globals.MouseEvent = class { constructor(type, detail) { this.type = type; Object.assign(this, detail); } };
  const menuTid = ancestor.getAttribute('data-tid') + ';mn';
  arrow.dispatchEvent = event => {
    assert.equal(event.type, 'click');
    assert.equal(f.tab.textContent, 'Модуль1');
    const menu = f.add(f.document.body, menuTid, {className: 'x-menu'});
    const item = f.button(menu, menuTid + ';' + child, {text: child});
    item.rect = {x: 400, y: 120, width: 130, height: 28};
    item.click = () => {
      menu.remove();
      f.crumb([...path, child], child);
      f.tab.textContent = child;
    };
  };
  const root = f.card.el.dom;
  let maskOwner = root;
  if (maskLocation === 'card') {
    root.id = 'scenario-tab';
    f.components.set(root.id, {el: {dom: root}, isMasked: () => false});
  } else if (maskLocation !== 'none') {
    const parent = maskLocation === 'hidden' ? f.add(root, null, {className: 'x-hidden-offsets'}) : root;
    maskOwner = f.add(parent, prefix + ';ModelForm', {ext: {isMasked: () => false}});
  }
  const finishNavigation = () => {
    f.controller.Node = {data: {node: {}}};
    f.tab.textContent = 'Модуль1';
  };
  f.edit.submit = value => {
    assert.equal(value, address);
    f.edit.close();
    scenario.remove();
  };
  return {f, address, path, child, arrow, maskOwner, finishNavigation};
}

for (const maskLocation of ['card', 'descendant', 'none']) {
  test('MENU-135 waits for module navigation before breadcrumb_child (' + maskLocation + ')', async () => {
    const {f, address, path, child, arrow, maskOwner, finishNavigation} = moduleRepaintFixture(maskLocation);
    const submit = f.edit.submit;
    f.edit.submit = value => {
      submit(value);
      if (maskLocation !== 'none') maskHitTarget(f, maskOwner, arrow, false);
    };
    // Advance the repaint when the operation first waits. At L31 only the breadcrumbs have changed.
    f.globals.setTimeout = (resolve, delay) => {
      f.globals.setTimeout = setTimeout;
      maskOwner.classList.remove('bg-mask-message');
      finishNavigation();
      setTimeout(resolve, delay);
    };
    const applied = await f.run('address_apply', {address, path});
    const tabAtReceipt = f.tab.textContent;
    const maskedAtReceipt = maskOwner.classList.contains('bg-mask-message');
    const selected = await f.run('breadcrumb_child', {path, child}, {deadlineMs: 650});
    assert.equal(applied.status, 'SUCCEEDED', applied.error?.code);
    assert.deepEqual(applied.output.breadcrumbs, path);
    assert.deepEqual({tabAtReceipt, maskedAtReceipt, childStatus: selected.status, childError: selected.error?.code},
      {tabAtReceipt: 'Модуль1', maskedAtReceipt: false, childStatus: 'SUCCEEDED', childError: undefined});
    assert.deepEqual(selected.output.breadcrumbs, [...path, child]);
    assert.equal(f.gestures.saves, 0);
  });
}

for (const maskLocation of ['card', 'descendant', 'hidden']) {
  test('address_apply checks the active card repaint mask (' + maskLocation + ')', async () => {
    const {f, address, path, maskOwner, finishNavigation} = moduleRepaintFixture(maskLocation);
    const submit = f.edit.submit;
    f.edit.submit = value => {
      submit(value);
      finishNavigation();
      maskOwner.classList.add('bg-mask-message');
    };
    const result = await f.run('address_apply', {address, path}, {deadlineMs: 650});
    assert.equal(maskOwner.classList.contains('bg-mask-message'), true);
    if (maskLocation === 'hidden') {
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.deepEqual(result.output.breadcrumbs, path);
    } else {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error?.code, 'MAIN_MENU_UNCONFIRMED');
      assert.equal(result.effect_possible, true);
    }
  });
}

test('address_apply confirms the current path without a view change', async () => {
  const f = addressFixture();
  f.edit.submit = () => f.edit.close();
  const path = ['Сервер', 'Пакеты', 'Черновик'];
  const result = await f.run('address_apply', {address: f.original, path}, {deadlineMs: 650});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.breadcrumbs, path);
});

for (const transient of [true, false]) {
  test('breadcrumb child respects ' + (transient ? 'a repaint mask' : 'a persistent mask'), async () => {
    const f = moduleAddressFixture(3);
    const root = f.card.el.dom;
    root.id = 'scenario-tab';
    f.components.set(root.id, {el: {dom: root}, isMasked: () => false});
    const ancestor = f.nav.children.at(-2);
    const arrow = f.add(ancestor, null, {className: 'x-btn-wrap x-btn-split x-btn-split-right'});
    arrow.rect = {...ancestor.rect};
    f.globals.MouseEvent = class { constructor(type, detail) { this.type = type; Object.assign(this, detail); } };
    const child = 'Подключения';
    const menuTid = ancestor.getAttribute('data-tid') + ';mn';
    let clicks = 0;
    let selections = 0;
    arrow.dispatchEvent = event => {
      clicks++;
      assert.equal(event.type, 'click');
      assert.equal(root.classList.contains('bg-mask-message'), false);
      const menu = f.add(f.document.body, menuTid, {className: 'x-menu'});
      const item = f.button(menu, menuTid + ';' + child, {text: child});
      item.rect = {x: 400, y: 120, width: 130, height: 28};
      item.click = () => {
        selections++;
        menu.remove();
        f.crumb([...modulePath, child], child);
        f.tab.textContent = child;
      };
    };
    assertAddressResult(await f.run('address_apply', addressCommands.address_apply), f, 'address_apply', [f.toggle]);
    maskHitTarget(f, root, arrow, transient);
    const result = await f.run('breadcrumb_child', {path: modulePath, child}, {deadlineMs: 650});
    if (transient) {
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.deepEqual(result.output.breadcrumbs, [...modulePath, child]);
      assert.deepEqual([clicks, selections], [1, 1]);
    } else {
      assert.equal(result.status, 'NOT_APPLIED', result.error?.code);
      assert.equal(result.error?.code, 'MAIN_MENU_BREADCRUMB_ARROW_UNAVAILABLE');
      assert.equal(result.effect_possible, false);
      assert.deepEqual([clicks, selections], [0, 0]);
    }
  });
}

function addSwitch(f, parent, tidSuffix = 3) {
  const button = f.button(parent, parent.getAttribute('data-tid') + ';b-' + tidSuffix, {
    className: 'navigation-panel-btn-switch',
    ext: {ownerCt: f.components.get(parent.id)},
  });
  button.click = () => { f.gestures.clicks.push(button); };
  return button;
}

function addInactiveAddress(f) {
  const tab = f.add(f.document.body, tabTid.replace(/-1$/, ''), {className: 'x-tab'});
  const root = f.add(f.document.body, 'MF;TF');
  const card = {el: {dom: root}, tab: {el: {dom: tab}}, Controller: f.controller};
  const bar = f.add(root, 'MF;TF;NavigationBar', {ext: {ownerCt: card}});
  const panel = f.add(bar, 'MF;TF;NavigationBar;NavigationPanel', {ext: {ownerCt: f.components.get(bar.id)}});
  const mode = f.add(panel, 'MF;TF;cnrNaviMode', {ext: {ownerCt: f.components.get(panel.id)}});
  addSwitch(f, mode);
  return card;
}

function duringAddressHitTest(f, change) {
  const hit = f.document.elementFromPoint.bind(f.document);
  f.document.elementFromPoint = (x, y) => {
    const target = hit(x, y);
    if (target === f.toggle) change();
    return target;
  };
}

const generatedSuffix = randomInt(104, 1000000);
const unavailableAddressCases = {
  'missing switch': f => f.toggle.remove(),
  'switch in the inactive card only': f => { addInactiveAddress(f); f.toggle.remove(); },
  'switch in a sibling container': f => {
    f.toggle.remove();
    addSwitch(f, f.add(f.panel, prefix + ';sibling', {ext: {ownerCt: f.components.get(f.panel.id)}}));
  },
  'panel outside the active card': f => f.document.body.appendChild(f.bar),
  'switch with a foreign Ext owner': f => { f.components.get(f.toggle.id).ownerCt = f.components.get(f.panel.id); },
  'old b-3 without the switch class': f => f.toggle.classList.remove('navigation-panel-btn-switch'),
  'two visible switches': f => addSwitch(f, f.mode),
  'a second hidden switch': f => { addSwitch(f, f.mode).style.display = 'none'; },
  'a second disabled switch': f => { addSwitch(f, f.mode).disabled = true; },
  'switch disabled by DOM': f => { f.toggle.disabled = true; },
  'switch disabled by Ext': f => { f.components.get(f.toggle.id).isDisabled = () => true; },
  'aria-disabled switch': f => f.toggle.setAttribute('aria-disabled', 'true'),
  'aria-disabled ancestor': f => f.mode.setAttribute('aria-disabled', 'true'),
  'switch hidden by CSS': f => { f.toggle.style.visibility = 'hidden'; },
  'switch hidden by Ext': f => f.toggle.classList.add('x-hidden-offsets'),
  'ancestor hidden by Ext': f => f.mode.classList.add('x-hidden-offsets'),
  'overlapped switch': f => { f.add(f.document.body, null).rect = {...f.toggle.rect}; },
  'switch detached during hit test': f => duringAddressHitTest(f, () => f.toggle.remove()),
  'missing navigation mode container': f => { f.mode.setAttribute('data-tid', prefix + ';other'); },
  'ambiguous navigation mode container': f => f.add(f.panel, prefix + ';cnrNaviMode'),
  'switch replaced during hit test': f => duringAddressHitTest(f, () => {
    f.toggle.remove();
    addSwitch(f, f.mode).rect = {...f.toggle.rect};
  }),
  'second switch inserted during hit test': f => duringAddressHitTest(f, () => {
    addSwitch(f, f.mode).style.display = 'none';
  }),
  'Ext owner changed during hit test': f => duringAddressHitTest(f, () => {
    f.components.get(f.toggle.id).ownerCt = f.components.get(f.panel.id);
  }),
  'active tab replaced during hit test': f => {
    const card = addInactiveAddress(f);
    duringAddressHitTest(f, () => {
      f.tab.classList.remove('x-tab-active');
      card.tab.el.dom.classList.add('x-tab-active');
      f.main.Items.Workspace.getActiveTab = () => card;
    });
  },
  'open editor missing the exact field': f => {
    f.edit.open();
    f.edit.field.remove();
  },
  'open editor with the former field path': f => {
    f.edit.open();
    f.edit.field.setAttribute('data-tid', prefix + ';cnrEditMode;inputItem');
  },
  'open editor with the exact field only outside it': f => {
    f.edit.open();
    f.panel.appendChild(f.edit.field);
  },
  'open editor with the exact field only in the inactive card': f => {
    f.edit.open();
    addInactiveAddress(f).el.dom.appendChild(f.edit.field);
  },
  'open editor with a second hidden exact field': f => {
    f.edit.open();
    f.add(f.edit.root, prefix + ';inputItem').style.display = 'none';
  },
  'open editor with a foreign Ext owner': f => {
    f.edit.open();
    f.components.get(f.edit.field.id).ownerCt = f.components.get(f.panel.id);
  },
};

for (const [command, args] of Object.entries(addressCommands)) {
  for (const suffix of [3, 7, 103, generatedSuffix]) {
    test(command + ' uses the active switch b-' + suffix, async () => {
      const f = moduleAddressFixture(suffix);
      const inspected = await f.run('inspect');
      assert.deepEqual(inspected.output.breadcrumbs, scenarioPath);
      const parameters = command === 'address_apply' ? {...args, path: inspected.output.breadcrumbs.slice(0, -1)} : args;
      assertAddressResult(await f.run(command, parameters), f, command, [f.toggle]);
    });
  }

  test(command + ' uses active b-7 when inactive b-3 is also present', async () => {
    const f = moduleAddressFixture(7);
    addInactiveAddress(f);
    assertAddressResult(await f.run(command, args), f, command, [f.toggle]);
  });

  test(command + ' uses the open verified editor without clicking a switch', async () => {
    const f = moduleAddressFixture(7);
    f.edit.open();
    assertAddressResult(await f.run(command, args), f, command, []);
  });

  test(command + ' reports the opening click when the editor field cannot be verified', async () => {
    const f = moduleAddressFixture(3);
    const click = f.toggle.click;
    f.toggle.click = () => {
      click();
      f.edit.field.remove();
    };
    const result = await f.run(command, args, {deadlineMs: 650});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error?.code, 'MAIN_MENU_UNCONFIRMED');
    assert.equal(result.effect_possible, true);
    assert.deepEqual(f.gestures, {clicks: [f.toggle], keys: [], focus: 0, inputs: 0, writes: 0, saves: 0});
  });

  for (const [name, change] of Object.entries(unavailableAddressCases)) {
    test(command + ' refuses ' + name + ' before any gesture', async () => {
      const f = moduleAddressFixture(3);
      change(f);
      assertControlUnavailable(await f.run(command, args), f);
    });
  }
}

test('reuses the inspected path with an unlabelled server root for Up and exact address apply', async () => {
  const f = addressFixture();
  f.nav.children[0].textContent = '';
  f.globals.navigator = {};
  Object.defineProperty(f.globals.navigator, 'clipboard', {get: () => assert.fail('User clipboard was accessed')});
  const inspected = await f.run('inspect');
  assert.equal(inspected.status, 'SUCCEEDED', inspected.error?.code);
  const full = inspected.output.breadcrumbs;
  f.tab.textContent = full.at(-1);
  const up = f.button(f.bar, prefix + ';up');
  up.rect = {x: 550, y: 10, width: 40, height: 28};
  let destination = f.nav.children.at(-1);
  let movesUp = 0;
  let submits = 0;
  up.click = () => {
    movesUp++;
    destination.remove();
    f.tab.textContent = 'Пакеты';
  };
  f.edit.submit = address => {
    submits++;
    assert.equal(address, f.original);
    f.edit.close();
    destination = f.crumb(['Сервер', 'Пакеты', 'Черновик'], 'Черновик');
    f.tab.textContent = 'Черновик';
  };
  const read = await f.run('address_edit', {mode: 'read'});
  assert.equal(read.status, 'SUCCEEDED', read.error?.code);
  const parent = await f.run('history', {direction: 'up', path: full.slice(0, -1)});
  assert.equal(parent.status, 'SUCCEEDED', parent.error?.code);
  const restored = await f.run('address_apply', {address: read.output.editor_path, path: full});
  assert.equal(restored.status, 'SUCCEEDED', restored.error?.code);
  assert.deepEqual(restored.output.breadcrumbs, ['Сервер', 'Пакеты', 'Черновик']);
  assert.equal(restored.output.tab_tid, tabTid);
  assert.deepEqual([movesUp, submits], [1, 1]);
});

test('reuses a breadcrumb ancestor named Сервер and rejects a blank non-root segment', async () => {
  const f = setup();
  f.nav.children[0].textContent = '';
  const nested = f.crumb(['Сервер', 'Пакеты', 'Черновик', 'Сервер'], 'Сервер');
  const scenario = f.crumb(['Сервер', 'Пакеты', 'Черновик', 'Сервер', 'Сценарий'], 'Сценарий');
  let visits = 0;
  nested.click = () => {
    visits++;
    scenario.remove();
    f.tab.textContent = 'Сервер';
  };
  const {output} = await f.run('inspect');
  const path = output.breadcrumbs.slice(0, -1);
  const result = await f.run('breadcrumb', {path});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.breadcrumbs, ['Сервер', 'Пакеты', 'Черновик', 'Сервер']);

  nested.textContent = '';
  const blank = await f.run('inspect', {}, {operationId: 'unnamed-child'});
  assert.deepEqual(blank.output.breadcrumbs, ['Сервер', 'Пакеты', 'Черновик', '']);
  await assert.rejects(f.run('breadcrumb', {path: blank.output.breadcrumbs}), /string is too short/);
  assert.equal(visits, 1);
});

for (const {name, destination, label, accepted} of [
  {name: 'empty server crumb', destination: 'Сервер', label: '', accepted: true},
  {name: 'labelled server crumb', destination: 'Сервер', label: 'Сервер', accepted: true},
  {name: 'empty foreign crumb', destination: 'Пакеты', label: '', accepted: false},
  {name: 'mismatched label', destination: 'Сервер', label: 'Пакеты', accepted: false},
]) {
  test('MENU-134 server breadcrumb lands on ' + name, async () => {
    const f = setup();
    const root = f.nav.children[0];
    root.click = () => {
      for (const crumb of [...f.nav.children]) crumb.remove();
      f.crumb([destination], label);
    };
    const result = await f.run('breadcrumb', {path: ['Сервер']}, {deadlineMs: 650});
    if (accepted) {
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.deepEqual(result.output.breadcrumbs, ['Сервер']);
    } else {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error?.code, 'MAIN_MENU_UNCONFIRMED');
    }
  });
}

test('MENU-145 keeps empty Enter distinct from a navigable server path', async () => {
  const f = addressFixture();
  const root = f.nav.children[0];
  root.textContent = '';
  const up = f.button(f.bar, prefix + ';up');
  let submits = 0;
  f.edit.submit = address => {
    submits++;
    assert.equal(address, '');
    f.edit.close();
    for (const crumb of [...f.nav.children].slice(1)) crumb.remove();
    up.disabled = true;
  };
  const empty = await f.run('address_empty');
  assert.equal(empty.status, 'SUCCEEDED', empty.error?.code);
  assert.equal(empty.output.address_result, 'empty');
  assert.deepEqual(empty.output.breadcrumbs, ['']);
  assert.equal(empty.output.tab_tid, tabTid);
  assert.equal(submits, 1);
});

test('refuses empty Enter when Up is missing before opening the editor', async () => {
  const f = addressFixture();
  const result = await f.run('address_empty');
  assertControlUnavailable(result, f);
});

test('MENU-145 does not confirm empty Enter if Up disappears after submitting', async () => {
  const f = addressFixture();
  const root = f.nav.children[0];
  root.textContent = '';
  const up = f.button(f.bar, prefix + ';up');
  f.edit.submit = () => {
    f.edit.close();
    for (const crumb of [...f.nav.children].slice(1)) crumb.remove();
    up.remove();
  };
  const result = await f.run('address_empty', {}, {deadlineMs: 650});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error?.code, 'MAIN_MENU_UNCONFIRMED');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.gestures, {clicks: [f.toggle], keys: ['Enter'], focus: 2, inputs: 1, writes: 1, saves: 0});
});

test('MENU-145 does not confirm empty Enter on a labelled root even if Up is disabled', async () => {
  const f = addressFixture();
  const up = f.button(f.bar, prefix + ';up');
  f.edit.submit = () => {
    f.edit.close();
    for (const crumb of [...f.nav.children].slice(1)) crumb.remove();
    up.disabled = true;
  };
  const result = await f.run('address_empty', {}, {deadlineMs: 650});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error?.code, 'MAIN_MENU_UNCONFIRMED');
});

test('submits an unknown address once and leaves the editor open', async () => {
  const f = addressFixture();
  f.nav.children[0].textContent = '';
  const address = '\\Пакеты\\Неизвестный';
  const submissions = [];
  f.edit.submit = value => submissions.push(value);
  const result = await f.run('address_reject', {address}, {deadlineMs: 4500});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.address_result, 'rejected');
  assert.equal(result.output.editor_open, true);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(f.edit.input.value, address);
  assert.deepEqual(submissions, [address]);
});

for (const cancel_with of ['escape', 'cursor']) {
  test('discards the typed address via ' + cancel_with + ' and restores the active route and history', async () => {
    const f = addressFixture();
    f.nav.children[0].textContent = '';
    f.edit.submit = () => assert.fail('Submitting the address was not requested');
    const address = '\\Пакеты\\Другой';
    const back = f.button(f.bar, prefix + ';back');
    back.disabled = true;
    const model = f.add(f.document.body, prefix + ';ModelForm');
    f.main.Items.Workspace.getActiveTab().Controller.FController.FView.el.dom = model;
    const cursor = f.button(model, prefix + ';ModelForm;btnCursor');
    cursor.rect = {x: 205, y: 100, width: 30, height: 28};
    f.components.get(cursor.id).focus = () => {
      assert.equal(f.document.activeElement, f.edit.input);
      assert.equal(f.edit.input.value, address);
      f.document.activeElement = cursor;
      f.edit.close();
    };
    f.page.keyboard = {async press(key) {
      assert.equal(key, 'Escape');
      assert.equal(f.document.activeElement, f.edit.input);
      assert.equal(f.edit.input.value, address);
      f.edit.close();
    }};
    const before = (await f.run('inspect')).output;
    const result = await f.run('address_cancel', {address, cancel_with});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.address_result, 'cancelled');
    assert.equal(result.output.editor_open, false);
    assert.deepEqual(result.output.breadcrumbs, before.breadcrumbs);
    assert.deepEqual(result.output.history, before.history);
    assert.equal(result.output.tab_tid, before.tab_tid);
    if (cancel_with === 'cursor') assert.equal(f.document.activeElement, cursor);
  });
}

for (const {mask, focus, replace, address = '\\Пакеты\\Другой'} of [
  {mask: 'transient', address: '\\Пакеты'},
  {focus: 'diagram', address: '\\Пакеты\\Диагностика'},
  {focus: 'editor'},
  {focus: 'body'},
  {focus: 'foreign tab'},
  {mask: 'persistent'},
  {mask: 'dialog'},
  {mask: 'transient', replace: 'view'},
  {mask: 'transient', replace: 'editor'},
]) {
  const condition = replace ? 'a changed ' + replace : mask ?? focus;
  test('MENU-147 cursor cancellation of ' + address + ' with ' + condition, async () => {
    const f = addressFixture();
    f.edit.submit = () => assert.fail('Submitting the address was not requested');
    const model = f.add(f.card.el.dom, prefix + ';ModelForm', {ext: {isMasked: () => false}});
    f.controller.FController.FView.el.dom = model;
    const cursor = f.button(model, prefix + ';ModelForm;btnCursor');
    cursor.rect = {x: 205, y: 100, width: 30, height: 28};
    const diagram = f.add(model, prefix + ';ModelForm;cmpDiagram');
    let focuses = 0;
    f.components.get(cursor.id).focus = () => {
      focuses++;
      assert.equal(f.document.activeElement, f.edit.input);
      assert.equal(f.edit.input.value, address);
      assert.equal(f.document.querySelectorAll('.x-boundlist').length, 0);
      assert.equal(model.classList.contains('bg-mask-message'), false);
      if (focus === 'editor') return;
      f.edit.close();
      f.document.activeElement = focus === 'diagram' ? diagram : focus === 'body' ? f.document.body
        : focus === 'foreign tab' ? addInactiveAddress(f).tab.el.dom : cursor;
    };
    const open = f.edit.open;
    f.edit.open = () => {
      open();
      const inputEvent = f.edit.input.dispatchEvent;
      f.edit.input.dispatchEvent = event => {
        inputEvent(event);
        if (event.type !== 'input' || !mask) return;
        if (mask === 'dialog') {
          messageBox(f);
          return;
        }
        maskHitTarget(f, model, cursor, mask === 'transient');
        if (replace) {
          const hit = f.document.elementFromPoint;
          f.document.elementFromPoint = (x, y) => {
            const element = hit(x, y);
            if (element === model) {
              if (replace === 'view') f.controller.Node.data.node = {};
              else { f.edit.close(); open(); }
            }
            return element;
          };
        }
      };
    };
    const before = (await f.run('inspect')).output;
    const result = await f.run('address_cancel', {address, cancel_with: 'cursor'}, {deadlineMs: 650});
    if (!replace && (mask === 'transient' || focus === 'diagram')) {
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.equal(result.output.editor_open, false);
      assert.equal(result.output.address_result, 'cancelled');
      assert.deepEqual(result.output.breadcrumbs, before.breadcrumbs);
      assert.deepEqual(result.output.history, before.history);
      assert.equal(focuses, 1);
    } else {
      assert.equal(result.status, 'AMBIGUOUS', result.error?.code);
      assert.equal(focuses, mask ? 0 : 1);
    }
    assert.deepEqual(f.gestures.keys, []);
    assert.equal(f.gestures.saves, 0);
  });
}

test('MENU-140 body Backspace requires disabled Studio Back and no browser back entry', async () => {
  const f = setup();
  const draft = f.document.querySelectorAll('[data-tid="' + prefix + ';cnrNaviMode;b.s_Сервер>Пакеты>Черновик"]')[0];
  draft.remove();
  f.document.activeElement = f.document.body;
  f.globals.history = {length: 2};
  f.globals.navigation = {canGoBack: false};
  let keys = 0;
  f.page.keyboard = {async press(key) {
    assert.equal(key, 'Backspace');
    assert.equal(f.document.activeElement, f.document.body);
    keys++;
  }};
  f.globals.history.length = 1;
  const missingBack = await f.run('backspace_outside', {}, {operationId: 'missing-back'});
  assert.equal(missingBack.status, 'NOT_APPLIED', missingBack.error?.code);
  assert.equal(missingBack.error?.code, 'MAIN_MENU_BACKSPACE_UNVERIFIED');
  assert.equal(missingBack.effect_possible, false);
  assert.equal(keys, 0);

  const back = f.button(f.bar, prefix + ';back');
  const studioBack = await f.run('backspace_outside', {}, {operationId: 'studio-back'});
  assert.equal(studioBack.status, 'NOT_APPLIED', studioBack.error?.code);
  assert.equal(keys, 0);

  back.disabled = true;
  f.globals.history.length = 2;
  f.globals.navigation.canGoBack = true;
  const browserBack = await f.run('backspace_outside', {}, {operationId: 'browser-back'});
  assert.equal(browserBack.status, 'NOT_APPLIED');
  assert.equal(browserBack.error?.code, 'MAIN_MENU_BACKSPACE_UNVERIFIED');

  delete f.globals.navigation;
  const unknownBack = await f.run('backspace_outside', {}, {operationId: 'unknown-back'});
  assert.equal(unknownBack.status, 'NOT_APPLIED');
  assert.equal(unknownBack.error?.code, 'MAIN_MENU_BACKSPACE_UNVERIFIED');
  assert.equal(keys, 0);

  f.globals.navigation = {canGoBack: false};
  const result = await f.run('backspace_outside', {}, {operationId: 'body-backspace'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(keys, 1);
  assert.equal(result.output.backspace_unchanged, true);
  assert.deepEqual(result.output.breadcrumbs, ['Сервер', 'Пакеты']);
  assert.equal(result.output.tab_tid, tabTid);

  delete f.globals.navigation;
  f.globals.history.length = 1;
  const fallback = await f.run('backspace_outside', {}, {operationId: 'single-history-entry'});
  assert.equal(fallback.status, 'SUCCEEDED', fallback.error?.code);
  assert.equal(keys, 2);
});

test('Backspace deletes the final character in the address editor and cancels without routing', async () => {
  const f = addressFixture();
  f.nav.children[0].textContent = '';
  f.edit.submit = () => assert.fail('Submitting the address was not requested');
  const address = '\\Пакеты\\ЧерновиК';
  f.page.keyboard = {async press(key) {
    assert.equal(key, 'Backspace');
    assert.equal(f.document.activeElement, f.edit.input);
    assert.equal(f.edit.input.value, address);
    const {selectionStart, selectionEnd} = f.edit.input;
    assert.equal(selectionStart, address.length);
    assert.equal(selectionEnd, address.length);
    f.edit.input.value = address.slice(0, -1);
  }};
  const result = await f.run('address_backspace', {address});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.address_result, 'backspace_verified');
  assert.equal(result.output.editor_open, false);
  assert.deepEqual(result.output.breadcrumbs, ['Сервер', 'Пакеты', 'Черновик']);
  assert.equal(f.edit.key, 'Escape');
});

function treeFixture(options = {}) {
  const f = setup(options);
  const root = f.add(f.document.body, 'MF;MapTreeForm');
  root.rect = {x: 400, y: 120, width: 420, height: 500};
  const server = {isRoot: () => true, data: {text: 'Сервер', root: true, expanded: true}};
  const packages = {parentNode: server, data: {text: 'Пакеты', expanded: false}};
  const store = {isLoading: () => false, getRoot: () => server};
  const rows = new Map();
  const hooks = {};
  const view = {
    findItemByChild: el => el.parentElement,
    getRecord: el => rows.get(el),
    getStore: () => store,
  };
  const tree = f.add(root, 'MF;MapTreeForm;tree', {ext: view});
  let selected = null;
  const selection = {
    getSelection: () => selected ? [selected] : [],
    select(record) { selected = record; },
  };
  f.components.get(tree.id).getSelectionModel = () => selection;
  const container = f.add(tree, 'test-record');
  const label = f.add(container, 'MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText', {text: 'Пакеты'});
  const expander = f.add(container, 'MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeExpander');
  label.rect = {x: 480, y: 175, width: 100, height: 28};
  expander.rect = {x: 435, y: 175, width: 20, height: 28};
  rows.set(container, packages);
  expander.click = () => { packages.data.expanded = !packages.data.expanded; };
  label.dispatchEvent = event => {
    assert.equal(event.type, 'contextmenu');
    const menu = f.add(f.document.body, 'mn', {className: 'x-menu', ext: {}});
    menu.rect = {x: 600, y: 185, width: 150, height: 250};
    f.components.get(menu.id).hide = () => menu.remove();
    const finder = f.button(menu, 'mn;btnFindNode', {text: 'Найти...'});
    return hooks.openFind?.(finder);
  };
  f.globals.MouseEvent = class { constructor(type, details) { this.type = type; Object.assign(this, details); } };
  return {...f, root, tree, packages, label, rows, hooks, choose: value => { selected = value; }};
}

test('reads and selects a descendant below a user row named Сервер and rejects a detached record', async () => {
  const f = treeFixture();
  const namedServer = {parentNode: f.packages, data: {text: 'Сервер', root: false}};
  const descendant = {parentNode: namedServer, data: {text: 'Модуль1', expanded: false}};
  const path = ['Сервер', 'Пакеты', 'Сервер', 'Модуль1'];
  const row = f.add(f.tree, 'test-descendant');
  f.add(row, 'MF;MapTreeForm;colNavigation_' + path.join('>') + ';TreeText', {text: 'Модуль1'});
  const expander = f.add(row, 'MF;MapTreeForm;colNavigation_' + path.join('>') + ';TreeExpander');
  expander.rect = {x: 435, y: 210, width: 20, height: 28};
  expander.click = () => { descendant.data.expanded = true; };
  f.rows.set(row, descendant);
  f.choose(descendant);

  const inspect = await f.run('tree_inspect');
  assert.deepEqual(inspect.output.selection, path);
  assert.ok(inspect.output.tree_rows.some(item => item.path.join('>') === path.join('>')));
  const open = await f.run('tree_expand', {path, expanded: true});
  assert.equal(open.status, 'SUCCEEDED', open.error?.code);
  assert.equal(descendant.data.expanded, true);

  descendant.data.expanded = false;
  f.packages.parentNode = {data: {text: 'Сервер', root: true}};
  const detached = await f.run('tree_inspect', {}, {operationId: 'detached-inspect'});
  assert.equal(detached.output.selection, undefined);
  assert.deepEqual(detached.output.tree_rows, []);
  const refused = await f.run('tree_expand', {path, expanded: true}, {operationId: 'detached-expand'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(descendant.data.expanded, false);
});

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

for (const changed of ['record', 'path', 'selection', 'scenario']) {
  test('leaves the context menu untouched if its ' + changed + ' changes', async () => {
    const f = treeFixture();
    let menu;
    let gestures = 0;
    f.hooks.openFind = finder => {
      menu = finder.parentElement;
      finder.click = () => { gestures++; };
      f.components.get(menu.id).hide = () => { gestures++; };
      if (changed === 'record') f.rows.set(f.label.parentElement, {...f.packages});
      if (changed === 'path') f.packages.data.text = 'Другая ветвь';
      if (changed === 'selection') f.choose(f.packages.parentNode);
      if (changed === 'scenario') f.controller.Node = {data: {node: {}}};
    };
    const result = await f.run('tree_find_cancel', {path: ['Сервер', 'Пакеты']}, {deadlineMs: 650});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(gestures, 0);
    assert.equal(menu.isConnected, true);
    assert.equal(f.document.querySelectorAll('[data-tid="MF;FindNodeForm"]').length, 0);
  });
}

function findFixture() {
  const f = treeFixture();
  const search = {};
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
      const editor = f.addElement(field, 'input', {tid: 'label-editor'});
      editor.type = 'text';
      editor.value = '';
      editor.rect = {x: 500, y: 400, width: 220, height: 28};
      editor.focus = () => { f.document.activeElement = editor; };
      editor.setSelectionRange = (start, end) => { editor.selectionStart = start; editor.selectionEnd = end; };
      editor.dispatchEvent = () => {};
      f.components.get(field.id).inputEl = {dom: editor};
      const apply = f.button(modal, id + ';btnApply');
      apply.rect = {x: 600, y: 490, width: 70, height: 25};
      apply.click = () => search.submit(editor.value, modal);
      const cancel = f.button(modal, id + ';btnCancel', {text: 'Отмена'});
      cancel.rect = {x: 690, y: 490, width: 70, height: 25};
      cancel.click = () => modal.remove();
      Object.assign(search, {modal, editor, apply});
      search.onOpen?.();
    };
  };
  return {...f, search, path: ['Сервер', 'Пакеты']};
}

test('searches by the admitted label and verifies the selected native record', async () => {
  const f = findFixture();
  const namedServer = {parentNode: f.packages, data: {text: 'Сервер'}};
  const match = {parentNode: namedServer, data: {text: 'Сценарий А'}};
  let term;
  f.search.submit = (value, modal) => { term = value; f.choose(match); modal.remove(); };
  const expected = ['Сервер', 'Пакеты', 'Сервер', 'Сценарий А'];
  const result = await f.run('tree_find', {path: ['Сервер', 'Пакеты'], node_type: 'all', criterion: 'label',
    query: 'Сценарий А', from_selection: false, destination: expected});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.selection, expected);
  assert.equal(result.output.search_result, 'found');
  assert.equal(term, 'Сценарий А');
});

for (const [node_type, label, resetType] of [
  ['all', 'Все', 'Производный компонент'],
  ['scenario', 'Узел сценария', 'Производный компонент'],
  ['derived', 'Производный компонент', 'Производный компонент'],
  ['connection', 'Подключение', 'Подключение'],
]) {
  test('search reset for ' + node_type + ' uses a resetting type and returns with the explicit criterion', async () => {
    const f = findFixture();
    const id = 'MF;FindNodeForm';
    const types = ['Все', 'Узел сценария', 'Производный компонент', 'Подключение'];
    const criteria = ['По метке', 'По имени', 'По GUID'];
    let activeType = 0;
    let criterion = 0;
    const resets = [];
    f.search.onOpen = () => {
      for (const [name, options, value, choose] of [
        ['cbxNodeType', types, () => activeType, index => {
          activeType = index;
          if (index >= 2 && criterion === 1) {
            resets.push(types[index]);
            criterion = 0;
          }
        }],
        ['cbxSearchBy', criteria, () => criterion, index => { criterion = index; }],
      ]) {
        const modal = f.search.modal;
        const tid = id + ';' + name;
        const control = f.document.querySelectorAll('[data-tid="' + tid + '"]')[0];
        const trigger = f.add(control, tid + ';trg_picker');
        trigger.rect = {x: 800, y: name === 'cbxNodeType' ? 350 : 385, width: 28, height: 20};
        const cmp = f.components.get(control.id);
        cmp.getValue = value;
        cmp.getRawValue = () => options[value()];
        let picker;
        cmp.getPicker = () => ({el: {dom: picker}});
        trigger.click = () => {
          picker = f.add(modal, tid + ';picker');
          picker.rect = {x: 480, y: 410, width: 150, height: 74};
          options.forEach((text, index) => {
            const option = f.add(picker, tid + ';option-' + index, {text, className: 'x-boundlist-item'});
            option.rect = {x: 480, y: 410 + 18 * index, width: 150, height: 18};
            option.click = () => { choose(index); picker.remove(); };
          });
        };
      }
    };
    const result = await f.run('tree_find_reset', {path: f.path, node_type, criterion: 'name'}, {deadlineMs: 700});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.deepEqual(resets, [resetType]);
    assert.equal(types[activeType], label);
    assert.equal(criteria[criterion], 'По имени');
    assert.equal(result.output.criterion_after_reset, 'label');
    assert.equal(result.output.criterion_after_choice, 'name');
    assert.equal(result.output.tab_tid, tabTid);
    assert.equal(f.document.querySelectorAll('[data-tid="' + id + '"]').length, 0);
    assert.equal((await f.run('tree_inspect')).status, 'SUCCEEDED');
  });
}

test('uses Enter in the clean disabled search, then cancels with the tree selection preserved', async () => {
  const f = findFixture();
  const open = f.hooks.openFind;
  f.hooks.openFind = finder => {
    open(finder);
    const show = finder.click;
    finder.click = () => {
      show();
      f.search.apply.disabled = true;
    };
  };
  const keys = [];
  f.page.keyboard = {async press(key) {
    assert.equal(f.document.activeElement, f.search.editor);
    assert.equal(f.search.editor.value, '');
    assert.equal(f.search.apply.disabled, true);
    keys.push(key);
  }};
  const result = await f.run('tree_find_cancel', {path: f.path});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(keys, ['Enter']);
  assert.equal(result.output.search_result, 'cancelled');
  const inspect = await f.run('tree_inspect');
  assert.deepEqual(inspect.output.selection, f.path);
});

test('a confirmed search miss leaves a field that can be cleared before cancellation', async () => {
  const f = findFixture();
  const query = 'Отсутствующая метка';
  let submissions = 0;
  f.search.submit = (value, modal) => {
    assert.equal(value, query);
    submissions++;
    f.search.editor.dispatchEvent = event => {
      assert.equal(event.type, 'input');
      f.search.apply.disabled = f.search.editor.value === '';
    };
    const toast = f.add(f.document.body, 'toast', {text: 'Ничего не найдено.',
      ext: {$className: 'Ext.window.Toast'}});
    const cancel = f.document.querySelectorAll('[data-tid="MF;FindNodeForm;btnCancel"]')[0];
    cancel.click = () => {
      assert.equal(f.search.editor.value, '');
      assert.equal(f.search.apply.disabled, true);
      toast.remove();
      modal.remove();
    };
  };
  const before = (await f.run('inspect')).output;
  const result = await f.run('tree_find_miss', {path: f.path, node_type: 'all', criterion: 'label',
    query, from_selection: false});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.search_result, 'miss');
  assert.equal(submissions, 1);
  assert.deepEqual(result.output.breadcrumbs, before.breadcrumbs);
  assert.deepEqual((await f.run('tree_inspect')).output.selection, f.path);
});

test('Backspace edits only the search label and cancels without submitting', async () => {
  const f = findFixture();
  const query = 'МеткаА';
  f.search.submit = () => assert.fail('Backspace must not submit the search');
  f.page.keyboard = {async press(key) {
    assert.equal(key, 'Backspace');
    assert.equal(f.document.activeElement, f.search.editor);
    assert.equal(f.search.editor.value, query);
    assert.equal(f.search.editor.selectionStart, query.length);
    assert.equal(f.search.editor.selectionEnd, query.length);
    f.search.editor.value = query.slice(0, -1);
  }};
  const result = await f.run('tree_find_backspace', {path: f.path, query});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.search_result, 'backspace_verified');
  const inspect = await f.run('tree_inspect');
  assert.deepEqual(inspect.output.selection, f.path);
});

function packageTreeFixture(packagePath, childLabel = null) {
  const f = treeFixture({packagePath});
  const path = ['Сервер', 'Пакеты', 'Черновик'];
  const packageRecord = {parentNode: f.packages, data: {text: 'Черновик', node: f.pkg}};
  if (childLabel) path.push(childLabel);
  const row = f.add(f.tree, 'test-draft-row');
  const label = f.add(row, 'MF;MapTreeForm;colNavigation_' + path.join('>') + ';TreeText', {text: path.at(-1)});
  const record = childLabel
    ? {parentNode: packageRecord, data: {text: childLabel, node: {ParentNode: f.pkg}}}
    : packageRecord;
  f.rows.set(row, record);
  label.rect = {x: 480, y: 210, width: 120, height: 28};
  const context = {};
  label.click = () => assert.fail('Opening the target row was not requested');
  label.dispatchEvent = event => {
    assert.equal(event.type, 'contextmenu');
    const menu = f.add(f.document.body, 'mn', {className: 'x-menu', ext: {}});
    menu.rect = {x: 600, y: 185, width: 150, height: 250};
    context.open?.(menu);
  };
  return {...f, path, record, context};
}

for (const {packagePath, bodyMask, blocker} of [
  {packagePath: ''},
  {packagePath: '/analyst/example.lgp'},
  {packagePath: '/analyst/example.lgp', bodyMask: true},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'active body mask'},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'masked main form'},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'x-masked body'},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'foreign x-mask'},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'masked modal'},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'mask message'},
  {packagePath: '/analyst/example.lgp', bodyMask: true, blocker: 'foreign dialog'},
]) {
  const name = bodyMask ? 'with ' + (blocker ?? 'an inactive body mask')
    : packagePath ? 'cancels the owned saved package wizard' : 'acknowledges the exact draft warning';
  test('MENU-107 tree publication ' + name, async () => {
    const f = packageTreeFixture(packagePath);
    const body = f.document.body;
    if (bodyMask) {
      // Real document queries include the BODY itself.
      f.document.querySelectorAll = selector => [
        ...(body.matches(selector) ? [body] : []), ...body.querySelectorAll(selector),
      ];
      f.main.isMasked = () => blocker === 'masked main form';
      if (blocker === 'active body mask') {
        body.id = 'main-form';
        f.components.set(body.id, {el: {dom: body}, isMasked: () => true});
      }
    }
    const scenario = {parentNode: f.record, data: {text: 'Сценарий', node: f.controller.Node.data.node}};
    f.choose(scenario);
    let gestures = 0;
    let warningName = 'Черновик';
    f.context.open = menu => {
      gestures++;
      const publish = f.button(menu, 'mn;btnPublishPackage');
      publish.rect = {x: 620, y: 205, width: 110, height: 28};
      publish.click = () => {
        assert.deepEqual(f.components.get(f.tree.id).getSelectionModel().getSelection(), [f.record]);
        gestures++;
        menu.remove();
        if (!packagePath) {
          const box = messageBox(f);
          box.rect = {x: 400, y: 300, width: 400, height: 160};
          f.add(box, 'msgbox;p.h;p.t', {text: 'Loginom 7.4.2'});
          f.add(box, 'msgbox;cnt;cmp', {className: 'x-message-box-warning'});
          f.add(box, 'msgbox;cnt;cnt;cmp', {text: 'Перед публикацией необходимо сохранить пакет "' + warningName + '"'});
          const footer = f.add(box, 'msgbox;tlb');
          const ok = f.button(footer, 'msgbox;tlb;ok', {text: 'OK'});
          ok.rect = {x: 550, y: 415, width: 100, height: 25};
          ok.click = () => { gestures++; box.classList.add('x-hidden-offsets'); };
          for (const id of ['yes', 'no', 'cancel']) {
            const hidden = f.button(footer, 'msgbox;tlb;' + id);
            hidden.style.display = 'none';
            hidden.click = () => assert.fail('Only OK is permitted');
          }
          return;
        }
        const id = 'MF;PublishedPackagesAddForm';
        const owner = f.add(body, null);
        const wizard = f.add(owner, id, {
          className: 'x-window', text: 'Добавление веб-сервиса',
          ext: {isMasked: () => blocker === 'masked modal'},
        });
        wizard.rect = {x: 400, y: 300, width: 400, height: 160};
        if (bodyMask) body.classList.add('bg-mask-message');
        if (blocker === 'x-masked body') body.classList.add('x-masked');
        if (blocker === 'foreign x-mask') f.add(owner, null, {className: 'x-mask'});
        if (blocker === 'mask message') f.add(body, null, {className: 'x-mask-msg', text: 'Подождите'});
        if (blocker === 'foreign dialog') messageBox(f);
        const cancel = f.button(wizard, id + ';btnClose', {text: 'Отмена'});
        cancel.rect = {x: 550, y: 415, width: 100, height: 25};
        cancel.click = () => {
          gestures++;
          owner.classList.add('x-hidden-offsets');
          body.classList.remove('bg-mask-message');
        };
      };
    };
    if (bodyMask) {
      const result = await f.run('tree_form_cancel', {path: f.path, form: 'publish'}, {deadlineMs: 650});
      if (blocker) {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error?.code, 'MAIN_MENU_UNCONFIRMED');
        assert.equal(gestures, 2);
      } else {
        assert.equal(result.status, 'SUCCEEDED', result.error?.code);
        assert.equal(result.output.form_cancelled, 'publish');
        assert.equal(result.output.package_saved, false);
        assert.equal(gestures, 3);
      }
      return;
    }
    const runtime = createActionRuntime({
      pinned: {actions: new Map(), selectors: new Map()},
      studioWorkspace: f.workspaceContext.studioWorkspace,
      execute: async code => structuredClone(await runInNewContext(code)(f.page)),
    });
    const identity = {document_id: 'doc-1', workflow_id: 'wf-1', tab_tid: tabTid};
    const op = findStudioOp('dock_main_menu');
    const request = {...identity, operation_id: 'tree-publish', command: 'tree_form_cancel', path: f.path, form: 'publish'};
    const result = await runtime.runStudioOp(op, request);
    assert.equal(result.output?.tab_tid, tabTid, result.error?.code);
    if (packagePath) {
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.equal(result.output.form_cancelled, 'publish');
      assert.equal(gestures, 3);
      f.record.data.node = Object.assign(new f.pkg.constructor(), {PackageFileName: packagePath});
      const other = await runtime.runStudioOp(op, {...request, operation_id: 'other-publish'});
      assert.equal(other.status, 'NOT_APPLIED', other.error?.code);
      assert.equal(gestures, 3);
    } else {
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.equal(result.output.publish_result, 'save_required');
      assert.equal(result.output.package_saved, false);
      assert.equal(gestures, 3);
      assert.equal(f.pkg.PackageFileName, '');
    }
    assert.equal(runtime.hasUnsettledWork(), false);
    const next = await runtime.runStudioOp(op, {...identity, operation_id: 'publish-inspect', command: 'inspect'});
    assert.equal(next.status, 'SUCCEEDED', next.error?.code);
    if (!packagePath) {
      const repeated = await runtime.runStudioOp(op, {...request, operation_id: 'publish-again'});
      assert.equal(repeated.status, 'SUCCEEDED', repeated.error?.code);
      assert.equal(repeated.output.publish_result, 'save_required');
      assert.equal(gestures, 6);
      warningName = 'Другой пакет';
      const stranger = await f.run('tree_form_cancel', {path: f.path, form: 'publish'}, {deadlineMs: 550});
      assert.equal(stranger.status, 'AMBIGUOUS');
      assert.equal(gestures, 8);
      const boxes = f.document.querySelectorAll('.x-message-box');
      assert.equal(boxes.length, 3);
      assert.equal(boxes.filter(box => !box.closest('.x-hidden-offsets')).length, 1);
    }
  });
}

test('acknowledges the save-required scheduler warning only for the prepared draft in the tree', async () => {
  const f = packageTreeFixture('');
  let acknowledged = 0;
  f.context.open = menu => {
    const addJob = f.button(menu, 'mn;btnAddSchedulerJob');
    addJob.rect = {x: 620, y: 205, width: 110, height: 28};
    addJob.click = () => {
      menu.remove();
      const owner = f.add(f.document.body, null);
      const box = messageBox(f, owner);
      box.rect = {x: 400, y: 300, width: 400, height: 160};
      f.add(box, 'msgbox;p.h;p.t', {text: 'Loginom 7.4.2'});
      f.add(box, 'msgbox;cnt;cmp', {className: 'x-message-box-warning'});
      f.add(box, 'msgbox;cnt;cnt;cmp', {text: 'Перед добавлением задачи необходимо сохранить пакет "Черновик"'});
      const footer = f.add(box, 'msgbox;tlb');
      const ok = f.button(footer, 'msgbox;tlb;ok', {text: 'OK'});
      ok.rect = {x: 550, y: 415, width: 100, height: 25};
      ok.click = () => { acknowledged++; owner.classList.add('x-hidden-offsets'); };
    };
  };
  const result = await f.run('tree_form_cancel', {path: f.path, form: 'package_job'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.scheduler_result, 'save_required');
  assert.equal(result.output.package_saved, false);
  assert.equal(acknowledged, 1);

  const repeated = await f.run('tree_form_cancel', {path: f.path, form: 'package_job'}, {operationId: 'job-again'});
  assert.equal(repeated.status, 'SUCCEEDED', repeated.error?.code);
  assert.equal(repeated.output.scheduler_result, 'save_required');
  f.record.data.node = Object.assign(new f.pkg.constructor(), {PackageFileName: ''});
  const foreign = await f.run('tree_form_cancel', {path: f.path, form: 'package_job'}, {operationId: 'foreign-job'});
  assert.equal(foreign.status, 'NOT_APPLIED', foreign.error?.code);
  assert.equal(acknowledged, 2);
  const boxes = f.document.querySelectorAll('.x-message-box');
  assert.equal(boxes.length, 2);
  assert.ok(boxes.every(box => box.checkVisibility() && box.parentElement.classList.contains('x-hidden-offsets')));
});

test('cancels the rootless module rename, ignoring hidden copies and protecting an open dialog', async () => {
  const f = packageTreeFixture('', 'Модуль1');
  let opened = 0;
  let cancelled = 0;
  const rename = () => {
    const box = messageBox(f);
    f.add(box, 'msgbox;p.h;p.t', {text: 'Переименование модуля'});
    const field = f.add(box, 'msgbox;cnt;cnt;txt');
    field.value = 'Модуль1';
    const footer = f.add(box, 'msgbox;tlb');
    f.button(footer, 'msgbox;tlb;ok', {text: 'OK'}).click = () => assert.fail('Applying a rename was not requested');
    const cancel = f.button(footer, 'msgbox;tlb;cancel', {text: 'Отмена'});
    cancel.rect = {x: 550, y: 415, width: 100, height: 25};
    cancel.click = () => {
      cancelled++;
      assert.equal(field.value, 'Модуль1');
      box.classList.add('x-hidden-offsets');
    };
    return box;
  };
  f.context.open = menu => {
    const properties = f.button(menu, 'mn;btnEditProperties');
    properties.rect = {x: 620, y: 205, width: 110, height: 28};
    properties.click = () => { opened++; menu.remove(); rename(); };
  };
  const args = {path: f.path, form: 'module_properties'};
  const alreadyOpen = rename();
  const blocked = await f.run('tree_form_cancel', args, {operationId: 'rename-blocked'});
  assert.equal(blocked.status, 'NOT_APPLIED', blocked.error?.code);
  assert.equal(blocked.error.code, 'MAIN_MENU_BLOCKED');
  assert.equal(opened, 0);
  assert.equal(cancelled, 0);

  alreadyOpen.classList.add('x-hidden-offsets');
  for (const operationId of ['rename-cancel', 'rename-again']) {
    const result = await f.run('tree_form_cancel', args, {operationId});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.form_cancelled, 'module_properties');
    assert.equal(result.output.package_saved, false);
  }
  assert.equal(opened, 2);
  assert.equal(cancelled, 2);
  assert.equal(f.record.data.text, 'Модуль1');
});

for (const outcome of ['permission', 'editor', 'quiet_package', 'quiet_node', 'unexpected_toast']) {
  test('saved scheduler target distinguishes ' + outcome, async () => {
    const byNode = outcome === 'quiet_node';
    const f = packageTreeFixture('/analyst/example.lgp', byNode ? 'Узел' : null);
    let acknowledged = 0;
    f.context.open = menu => {
      const addJob = f.button(menu, byNode ? 'mn;btnAddSchedulerJobByNode' : 'mn;btnAddSchedulerJob');
      addJob.rect = {x: 620, y: 205, width: 110, height: 28};
      addJob.click = () => {
        menu.remove();
        if (outcome.startsWith('quiet')) return;
        if (outcome === 'unexpected_toast') {
          const toast = f.showInfoToast('Неожиданный результат команды');
          setTimeout(() => toast.remove(), 100);
          return;
        }
        if (outcome === 'editor') {
          const id = 'MF;ModalWindow_JobEditor';
          const editor = f.add(f.document.body, id, {className: 'x-window'});
          f.button(editor, id + ';btnApply').click = () => assert.fail('Scheduling was not requested');
          const cancel = f.button(editor, id + ';btnCancel', {text: 'Отмена'});
          cancel.rect = {x: 550, y: 415, width: 100, height: 25};
          cancel.click = () => editor.classList.add('x-hidden-offsets');
          return;
        }
        const box = messageBox(f);
        f.add(box, 'msgbox;p.h;p.t', {text: 'Loginom 7.4.2'});
        f.add(box, 'msgbox;cnt;cnt;MessagesView', {text: 'У текущего пользователя отсутствуют права на пакетное выполнение.'});
        const ok = f.button(box, 'msgbox;tlb;ok', {text: 'OK'});
        ok.rect = {x: 550, y: 415, width: 100, height: 25};
        ok.click = () => { acknowledged++; box.classList.add('x-hidden-offsets'); };
      };
    };
    const result = await f.run('tree_form_cancel', {path: f.path, form: byNode ? 'node_job' : 'package_job'});
    if (outcome === 'unexpected_toast') {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.output.scheduler_result, undefined);
      assert.equal(acknowledged, 0);
      return;
    }
    const denied = outcome === 'permission';
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.scheduler_denied, denied ? true : undefined);
    assert.equal(result.output.scheduler_result, outcome.startsWith('quiet') ? 'editor_not_observed' : undefined);
    assert.equal(result.output.package_saved, false);
    assert.equal(acknowledged, denied ? 1 : 0);
    assert.equal(result.output.form_cancelled, outcome === 'editor' ? 'package_job' : undefined);
    const next = await f.run('tree_inspect');
    assert.deepEqual(next.output.selection, f.path);
  });
}

for (const command of ['package_close', 'tree_close']) {
  test('refuses clean close of a dirty package via ' + command + ' before UI effects or pending work', async () => {
    const packagePath = '/analyst/example.lgp';
    const fromTree = command === 'tree_close';
    const f = fromTree ? treeFixture({packagePath}) : setup({packagePath});
    f.pkg.Package = {};
    f.pkg.HasRunningNodes = () => false;
    f.main.FMapTree.PackageNodes = {Count: 1, Items: () => f.pkg};
    f.main.FMapTree.FServerConnection.Session.IsPackageModified = async () => true;
    let gestures = 0;
    if (fromTree) {
      f.packages.data.node = f.pkg;
      f.hooks.openFind = () => gestures++;
    } else {
      const open = f.button(f.toolbar, toolbarTid + ';btnPackagesMenu');
      open.rect = {x: 0, y: 80, width: 48, height: 28};
      open.click = () => {
        gestures++;
        const panel = f.add(f.document.body, 'MF;MainMenuForm');
        f.button(panel, 'MF;MainMenuForm;btnClosePackage');
      };
    }
    const runtime = createActionRuntime({
      pinned: {actions: new Map(), selectors: new Map()},
      studioWorkspace: f.workspaceContext.studioWorkspace,
      execute: async code => structuredClone(await runInNewContext(code)(f.page)),
    });
    const identity = {document_id: 'doc-1', workflow_id: 'wf-1', tab_tid: tabTid};
    const lifecycle = findStudioOp('dock_main_menu_lifecycle');
    const result = await runtime.runStudioOp(lifecycle, {
      ...identity, operation_id: 'refused-close', command, package_path: packagePath, close_mode: 'clean',
      ...(fromTree ? {path: ['Сервер', 'Пакеты']} : {}),
    });
    assert.equal(result.status, 'NOT_APPLIED', result.error?.code);
    assert.equal(result.error?.code, 'MAIN_MENU_PACKAGE_DIRTY_STATE');
    assert.equal(gestures, 0);
    assert.equal(runtime.hasUnsettledWork(), false);
    const next = await runtime.runStudioOp(findStudioOp('dock_main_menu'), {
      ...identity, operation_id: 'inspect-after-close-refusal', command: 'inspect',
    });
    assert.equal(next.status, 'SUCCEEDED', next.error?.code);
    assert.equal(next.output.panel, fromTree ? 'navigator' : null);
  });
}

test('cancels the initial Close All question only for both named clean packages', async () => {
  const packagePaths = ['/analyst/first.lgp', '/analyst/second.lgp'];
  const f = setup({packagePath: packagePaths[0]});
  const other = Object.assign(new f.pkg.constructor(), {PackageFileName: packagePaths[1], ReadOnly: false});
  for (const pkg of [f.pkg, other]) Object.assign(pkg, {Package: {}, HasRunningNodes: () => false});
  const packages = [f.pkg, other];
  f.main.FMapTree.PackageNodes = {get Count() { return packages.length; }, Items: index => packages[index]};
  let modified = other.Package;
  f.main.FMapTree.FServerConnection.Session.IsPackageModified = async handle => handle === modified;
  const second = f.add(f.document.body, 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2');
  const workspace = f.main.Items.Workspace;
  workspace.items = {items: [workspace.getActiveTab(), {
    tab: {el: {dom: second}},
    Controller: {Node: {data: {node: {ParentNode: other}}}},
  }]};
  const open = f.button(f.toolbar, toolbarTid + ';btnPackagesMenu');
  open.rect = {x: 0, y: 80, width: 48, height: 28};
  let opened = 0;
  let asked = 0;
  let cancelled = 0;
  let outcome = 'cancel';
  open.click = () => {
    opened++;
    const panel = f.add(f.document.body, 'MF;MainMenuForm');
    const group = f.button(panel, 'MF;MainMenuForm;btnCloseAllPackages');
    group.rect = {x: 220, y: 100, width: 120, height: 28};
    group.click = () => {
      asked++;
      panel.remove();
      const box = messageBox(f);
      f.add(box, 'msgbox;p.h;p.t', {text: outcome === 'wrong-title' ? 'Ошибка' : 'Loginom 7.4.2'});
      f.add(box, 'msgbox;cnt;cnt;cmp', {text: outcome === 'wrong-question' ? 'Сохранить все пакеты?' : 'Закрыть все пакеты?'});
      const footer = f.add(box, 'msgbox;tlb');
      const confirm = f.button(footer, 'msgbox;tlb;ok', {text: 'Закрыть'});
      confirm.click = () => assert.fail('Closing all packages was not authorized');
      const cancel = f.button(footer, 'msgbox;tlb;cancel', {text: outcome === 'wrong-button' ? 'Нет' : 'Отмена'});
      cancel.rect = {x: 520, y: 420, width: 110, height: 28};
      cancel.click = () => {
        cancelled++;
        if (outcome !== 'stays-open') box.classList.add('x-hidden-offsets');
      };
      if (outcome === 'two-prompts') messageBox(f);
      if (outcome === 'foreign-window') f.add(f.document.body, 'ForeignForm', {className: 'x-window'});
    };
  };
  const args = {package_paths: packagePaths};
  const dirty = await f.run('packages_close_all_cancel', args, {operationId: 'dirty-all'});
  assert.equal(dirty.status, 'NOT_APPLIED', dirty.error?.code);
  assert.equal(opened, 0);
  modified = null;
  packages.push({PackageFileName: '/analyst/extra.lgp'});
  const extra = await f.run('packages_close_all_cancel', args, {operationId: 'extra-package'});
  assert.equal(extra.status, 'NOT_APPLIED', extra.error?.code);
  assert.equal(opened, 0);
  packages.pop();
  const result = await f.run('packages_close_all_cancel', args);
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.close_all_cancelled, true);
  assert.equal(result.output.package_saved, false);
  const [hiddenBox] = f.document.querySelectorAll('.x-message-box');
  assert.equal(hiddenBox.checkVisibility(), true);
  assert.equal(hiddenBox.classList.contains('x-hidden-offsets'), true);

  const verified = await f.run('packages_close_all_cancel', args, {verify: true});
  assert.equal(verified.status, 'SUCCEEDED', verified.error?.code);
  const repeat = await f.run('packages_close_all_cancel', args, {operationId: 'close-all-again'});
  assert.equal(repeat.status, 'SUCCEEDED', repeat.error?.code);
  assert.equal(opened, 2);
  assert.equal(asked, 2);
  assert.equal(cancelled, 2);
  for (const scenario of ['wrong-title', 'wrong-question', 'wrong-button', 'two-prompts', 'foreign-window', 'stays-open']) {
    outcome = scenario;
    const refusing = await f.run('packages_close_all_cancel', args, {operationId: outcome, deadlineMs: 550});
    assert.equal(refusing.status, 'AMBIGUOUS', outcome);
    assert.equal(refusing.output.close_all_cancelled, undefined, outcome);
    assert.equal(cancelled, outcome === 'stays-open' ? 3 : 2, outcome);
    const stillOpen = f.document.querySelectorAll('.x-window').filter(box => !box.closest('.x-hidden-offsets'));
    assert.equal(stillOpen.length, ['two-prompts', 'foreign-window'].includes(outcome) ? 2 : 1, outcome);
    for (const box of stillOpen) box.classList.add('x-hidden-offsets');
  }
  assert.equal(asked, 8);
  assert.equal(f.tab.isConnected && second.isConnected, true);
  assert.deepEqual(packages, [f.pkg, other]);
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
  const open = f.button(f.toolbar, toolbarTid + ';btnPackagesMenu');
  open.rect = {x: 0, y: 80, width: 48, height: 28};
  let clicked = 0;
  let discard = 0;
  open.click = () => {
    const menu = f.add(f.document.body, 'MF;MainMenuForm');
    const close = f.button(menu, 'MF;MainMenuForm;btnClosePackage');
    close.rect = {x: 150, y: 120, width: 130, height: 28};
    close.click = () => {
      clicked++;
      menu.remove();
      const modal = messageBox(f);
      f.add(modal, 'msgbox;cnt;cnt', {text: 'Сохранить изменения в пакете "example"?'});
      const save = f.button(modal, 'msgbox;tlb;yes', {text: 'Сохранить'});
      save.click = () => assert.fail('save was not requested');
      const no = f.button(modal, 'msgbox;tlb;no', {text: 'Не сохранять'});
      no.click = () => discard++;
      const cancel = f.button(modal, 'msgbox;tlb;cancel', {text: 'Отмена'});
      cancel.rect = {x: 150, y: 180, width: 120, height: 28};
      cancel.click = () => modal.classList.add('x-hidden-offsets');
    };
  };
  const mismatch = await f.run('package_close', {package_path: '/analyst/other.lgp', close_mode: 'cancel'});
  assert.equal(mismatch.status, 'NOT_APPLIED');
  assert.equal(clicked, 0);
  const handle = f.pkg.Package;
  for (const operationId of ['cancel-package-close', 'cancel-again']) {
    const result = await f.run('package_close', {package_path: personal, close_mode: 'cancel'}, {operationId});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.close_result, 'cancelled');
    assert.equal(result.output.package_saved, false);
  }
  assert.equal(f.tab.isConnected, true);
  assert.equal(f.pkg.Package, handle);
  assert.equal(await connection.Session.IsPackageModified(handle), true);
  assert.equal(clicked, 2);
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
  f.nav.children[0].textContent = '';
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

function lockFixture(change) {
  const f = setup();
  const menu = f.add(f.document.body, 'MF;AppMenuForm');
  const lock = f.button(menu, 'MF;AppMenuForm;btnLock');
  lock.rect = {x: 150, y: 120, width: 130, height: 28};
  let clicks = 0;
  lock.click = () => {
    clicks++;
    menu.remove();
    f.tab.style.display = 'none';
    const modal = f.add(f.document.body, 'LockForm', {className: 'bg-login'});
    const form = f.add(modal, 'LockForm;pnlLoginFormFields');
    const password = f.add(form, 'LockForm;edtPassword');
    Object.defineProperty(password, 'value', {get: () => assert.fail('credential was read')});
    const surface = f.add(modal, 'LockForm;pnlLoginBlank;cmp');
    change?.(f, {modal, form, surface});
  };
  return {...f, clicks: () => clicks};
}

test('requires a visible browser window for lock even without automatic shutdown', async () => {
  for (const browserWindowMode of ['headless', undefined]) {
    const f = lockFixture();
    f.workspaceContext.studioWorkspace.metadata.browserWindowMode = browserWindowMode;
    await assert.rejects(f.run('lock', {confirm_lock: true}), /interactive Studio window/i);
    assert.equal(f.clicks(), 0);
    assert.equal(f.document.querySelectorAll('[data-tid="LockForm"]').length, 0);
  }
});

test('locks only on request and proves the lock surface without reading credentials', async () => {
  const f = lockFixture();
  f.workspaceContext.studioWorkspace.metadata.browserWindowMode = 'maximized';
  const result = await f.run('lock', {confirm_lock: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.locked, true);
  assert.equal(result.output.tab_tid, tabTid);
  assert.equal(result.output.panel, 'app');
  const verified = await f.run('lock', {confirm_lock: true}, {verify: true});
  assert.equal(verified.status, 'SUCCEEDED', verified.error?.code);
  assert.deepEqual(verified.output, result.output);
  assert.equal((await f.run('inspect')).status, 'NOT_APPLIED');
  f.controller.Node.data.node = {};
  assert.equal((await f.run('lock', {confirm_lock: true}, {verify: true})).status, 'AMBIGUOUS');
  assert.equal(f.clicks(), 1);
});

for (const [missing, change] of Object.entries({
  'lock class': (_, {modal}) => modal.classList.remove('bg-login'),
  'form fields': (_, {form}) => form.remove(),
  'unobstructed surface': (f, {surface}) => {
    f.add(f.document.body, 'overlay').rect = {...surface.rect};
  },
  'original card': f => { f.main.Items.Workspace.getActiveTab = () => ({...f.card}); },
  'original node': f => { f.controller.Node.data.node = {}; },
})) {
  test('refuses to confirm lock without the ' + missing, async () => {
    const f = lockFixture(change);
    f.workspaceContext.studioWorkspace.metadata.browserWindowMode = 'maximized';
    const result = await f.run('lock', {confirm_lock: true}, {deadlineMs: 650});
    assert.equal(result.status, 'AMBIGUOUS', result.error?.code);
    assert.equal(f.clicks(), 1);
  });
}

for (const [target, index, label, column] of [
  ['files', 2, 'Файлы', 'FileStorageForm;colDelete'],
  ['home', 3, 'Начало', 'HomePage;colActionClean'],
]) {
  test('opens ' + label + ' through its disabled column mask on first and repeated navigation', async () => {
    const f = setup();
    const sectionPrefix = 'MF;TF-' + index;
    const root = f.add(f.document.body, sectionPrefix);
    const tab = f.add(f.document.body, tabTid.replace(/-1$/, '-' + index));
    const bar = f.add(root, sectionPrefix + ';NavigationBar');
    const nav = f.add(bar, sectionPrefix + ';NavigationBar;NavigationPanel');
    f.add(nav, sectionPrefix + ';cnrNaviMode;b.s_Сервер>' + label, {text: label});
    const header = f.add(root, sectionPrefix + ';' + column, {
      className: 'x-column-header x-item-disabled x-masked-relative x-masked',
    });
    const mask = f.add(header, null, {className: 'x-mask x-border-box'});
    const card = {el: {dom: root}, tab: {el: {dom: tab}}};
    root.remove();
    const open = () => {
      if (!root.isConnected) f.document.body.appendChild(root);
      f.tab.classList.remove('x-tab-active');
      tab.classList.add('x-tab-active');
      f.main.Items.Workspace.getActiveTab = () => card;
    };
    const files = f.button(f.toolbar, toolbarTid + ';btnFilestorage');
    files.rect = {x: 0, y: 90, width: 48, height: 28};
    files.click = open;
    const avatar = f.button(f.toolbar, toolbarTid + ';btnAvatar');
    avatar.rect = {x: 0, y: 60, width: 48, height: 28};
    avatar.click = () => {
      const menu = f.add(f.document.body, 'MF;AppMenuForm');
      const home = f.button(menu, 'MF;AppMenuForm;btnHomePage');
      home.rect = {x: 150, y: 120, width: 130, height: 28};
      home.click = () => { menu.remove(); open(); };
    };
    for (const [operationId, fromTab] of [['first', tabTid], ['repeat', tab.getAttribute('data-tid')]]) {
      const result = await f.run('section', {target}, {operationId, tabTid: fromTab, deadlineMs: 650});
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.equal(result.output.breadcrumbs.at(-1), label);
    }
    for (const [name, change, restore] of [
      ['text', () => { mask.textContent = 'Загрузка'; }, () => { mask.textContent = ''; }],
      ['enabled', () => header.classList.remove('x-item-disabled'), () => header.classList.add('x-item-disabled')],
      ['outside', () => f.document.body.appendChild(header), () => root.appendChild(header)],
      ['message', () => mask.classList.add('x-mask-msg'), () => mask.classList.remove('x-mask-msg')],
    ]) {
      change();
      const result = await f.run('inspect', {}, {operationId: name, tabTid: tab.getAttribute('data-tid')});
      assert.equal(result.status, 'NOT_APPLIED', result.error?.code);
      assert.equal(result.error?.code, 'MAIN_MENU_BLOCKED');
      restore();
    }
  });
}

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

test('MENU-23/58 creates a Ctrl draft only from the Home tab with a close button', async () => {
  const f = setup();
  f.tab.textContent = 'Пакеты Закрыть эту вкладку';
  const caption = f.add(f.tab, null, {className: 'x-tab-inner', text: 'Пакеты'});
  const allPackages = [f.pkg];
  f.main.FMapTree.PackageNodes = {get Count() { return allPackages.length; }, Items: index => allPackages[index]};
  const menu = f.add(f.document.body, 'MF;MainMenuForm');
  const menuButton = f.button(menu, 'MF;MainMenuForm;btnCreateUnsavedPackage');
  menuButton.rect = {x: 150, y: 120, width: 130, height: 28};
  f.globals.MouseEvent = class { constructor(type, details) { this.type = type; Object.assign(this, details); } };
  const createDraft = () => {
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
  let menuClicks = 0;
  menuButton.click = menuButton.dispatchEvent = () => {
    menuClicks++;
    menu.remove();
    f.tab.remove();
    createDraft();
  };
  const refused = await f.run('create_draft_control', {confirm_create_draft: true}, {operationId: 'draft-from-packages'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error?.code, 'MAIN_MENU_HOME_UNVERIFIED');
  assert.equal(allPackages.length, 1);

  f.tab.textContent = 'Начало Закрыть эту вкладку';
  caption.textContent = 'Начало';
  const namedPackage = await f.run('create_draft_control', {confirm_create_draft: true}, {operationId: 'draft-from-named-package'});
  assert.equal(namedPackage.status, 'NOT_APPLIED');
  assert.equal(namedPackage.error?.code, 'MAIN_MENU_HOME_UNVERIFIED');
  assert.equal(menuClicks, 0);

  const home = f.add(f.card.el.dom, prefix + ';HomePage');
  const expectUnavailable = async operationId => {
    const result = await f.run('create_draft_control', {confirm_create_draft: true}, {operationId});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error?.code, 'MAIN_MENU_CONTROL_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(allPackages, [f.pkg]);
    assert.equal(menuClicks, 0);
    assert.equal(f.tab.isConnected, true);
  };
  await expectUnavailable('draft-button-missing');

  const homeButton = f.button(home, prefix + ';HomePage;btnCreateUnsavedPackage');
  homeButton.rect = {x: 400, y: 120, width: 130, height: 28};
  let homeClicks = 0;
  homeButton.dispatchEvent = event => {
    homeClicks++;
    assert.equal(event.type, 'click');
    assert.equal(event.ctrlKey, true);
    createDraft();
  };
  homeButton.classList.add('x-btn-disabled');
  await expectUnavailable('draft-button-disabled');
  homeButton.classList.remove('x-btn-disabled');

  const menuRect = menuButton.rect;
  menuButton.rect = homeButton.rect;
  await expectUnavailable('draft-button-covered');
  menuButton.rect = menuRect;
  assert.equal(homeClicks, 0);

  const result = await f.run('create_draft_control', {confirm_create_draft: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.draft_created, true);
  assert.equal(f.tab.isConnected, true);
  assert.equal(homeClicks, 1);
  assert.equal(menuClicks, 0);
  assert.equal(allPackages.length, 2);
});

test('cancels the address Save As form only for the active read-only package', async () => {
  const f = setup({readOnly: true, packagePath: '/analyst/example.lgp'});
  const neighbour = f.button(f.bar, prefix + ';NavigationBar;tlb;b-7');
  let neighbourClicks = 0;
  neighbour.click = () => { neighbourClicks++; };
  const missing = await f.run('inspect', {}, {operationId: 'missing-save-control'});
  assert.equal(missing.output.save_control.visible, false);
  const refused = await f.run('package_dialog_cancel', {dialog: 'address_save_as'}, {operationId: 'missing-address-save'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error?.code, 'MAIN_MENU_CONTROL_UNAVAILABLE');
  assert.equal(refused.effect_possible, false);
  assert.equal(neighbourClicks, 0);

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
  assert.equal(neighbourClicks, 0);
});

test('refuses address Save As on a writable package before clicking its exact control', async () => {
  const f = setup({packagePath: '/analyst/example.lgp'});
  const save = f.button(f.bar, prefix + ';NavigationBar;tlb;b');
  let clicks = 0;
  save.click = () => { clicks++; };
  const inspected = await f.run('inspect');
  assert.equal(inspected.output.save_control.visible, true);
  const result = await f.run('package_dialog_cancel', {dialog: 'address_save_as'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'MAIN_MENU_PACKAGE_UNVERIFIED');
  assert.equal(result.effect_possible, false);
  assert.equal(clicks, 0);
});

async function resizeFixture() {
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
      if (dragging) {
        f.toolbar.rect.width = Math.round(x - 2.5);
        const floating = f.document.querySelectorAll('[data-tid="ConsoleForm"]')[0];
        if (floating) {
          floating.remove();
          f.progress.className = '';
        }
      }
    },
    async down() { assert.equal(dragging, false); dragging = true; },
    async up() { assert.equal(dragging, true); dragging = false; },
  };
  return {...f, dragState: () => ({dragging, moves})};
}

for (const panel of [null, 'packages', 'navigator']) {
  test('resizes the toolbar and preserves panel ' + panel, async () => {
    const f = await resizeFixture();
    if (panel) f.add(f.document.body, panel === 'packages' ? 'MF;MainMenuForm' : 'MF;MapTreeForm');
    else consoleFixture(f, false);
    const result = await f.run('toolbar_resize', {width_px: 200});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.toolbar_width, 200);
    assert.equal(result.output.panel, panel);
    assert.equal(result.output.console_open, false);
    assert.deepEqual(f.dragState(), {dragging: false, moves: 2});
  });
}

test('refuses to resize with a docked console before any splitter gesture', async () => {
  const f = await resizeFixture();
  const docked = consoleFixture(f, true);
  const result = await f.run('toolbar_resize', {width_px: 200});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.code);
  assert.equal(docked.isConnected, true);
  assert.equal(f.toolbar.rect.width, 150);
  assert.deepEqual(f.dragState(), {dragging: false, moves: 0});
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

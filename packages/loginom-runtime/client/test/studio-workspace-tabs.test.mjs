import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const barTid = 'MF;cntMain;cntWorkspace;Workspace;t.br';
const scenarioTid = barTid + ';tb-1';

function workspaceFixture(packagePath = '/analyst/demo.lgp') {
  const f = createStudioFixture({tabTid: scenarioTid, packagePath});
  const {document, addElement, controller, card, main, pkg, tab} = f;
  const shell = addElement(document.body, 'div', {tid: barTid.slice(0, -5)});
  const root = addElement(shell, 'div', {tid: barTid});
  const item = {card, el: {dom: tab}};
  const items = [item];
  const bar = {el: {dom: root}, items: {items}};
  const workspace = main.Items.Workspace;
  let activeCard = card;
  workspace.getActiveTab = () => activeCard;
  workspace.tabBar = bar;
  workspace.el = {dom: shell};
  main.FMapTree.PackageNodes = {Count: 1, Items: () => pkg};
  pkg.PackageName = 'demo';
  document.title = 'Сценарий';
  root.appendChild(tab);
  addElement(tab, 'span', {className: 'x-tab-inner', text: 'Сценарий'});
  addElement(tab, 'span', {className: 'maptree-icon-workflow'});
  const cardRoot = addElement(shell, 'div', {tid: 'MF;TF-1'});
  const model = addElement(cardRoot, 'div', {tid: 'MF;TF-1;ModelForm'});
  addElement(cardRoot, 'span', {tid: 'MF;TF-1;cnrNaviMode;b.s_Сценарий', text: 'Сценарий'});
  controller.FController.FView.el.dom = model;
  card.el = {dom: cardRoot};
  card.tab = item;
  const activate = target => {
    for (const entry of items) {
      entry.el.dom.classList.remove('x-tab-active');
      entry.card.el.dom.style.display = 'none';
    }
    activeCard = target;
    if (target) {
      target.tab.el.dom.classList.add('x-tab-active');
      target.el.dom.style.display = '';
    }
  };
  const addTab = (suffix, label, icon, node = null, formName = node ? 'ModelForm' : 'HomePage') => {
    const header = addElement(root, 'div', {tid: barTid + ';tb' + suffix});
    addElement(header, 'span', {className: 'x-tab-inner', text: label});
    addElement(header, 'span', {className: 'maptree-icon-' + icon});
    const prefix = 'MF;TF' + suffix;
    const element = addElement(shell, 'div', {tid: prefix});
    const form = addElement(element, 'div', {tid: prefix + ';' + formName});
    const next = {el: {dom: element}, Controller: {Node: {data: {node}}, FController: {FView: {el: {dom: form}}}}};
    next.tab = {el: {dom: header}, card: next};
    items.push(next.tab);
    header.click = () => activate(next);
    element.style.display = 'none';
    return next;
  };
  tab.click = () => activate(card);
  f.globals.setTimeout = setTimeout;
  f.globals.KeyboardEvent = class {
    constructor(type, options) { Object.assign(this, {type}, options); }
  };
  return {...f, items, root, workspace, activate, addTab};
}

async function invoke(f, command, extra = {}) {
  const op = findStudioOp('dock_workspace_tabs');
  assert.ok(op, 'Dock exposes a workspace tab operation');
  const request = {command, operation_id: command, document_id: 'doc-1', workflow_id: 'wf-1', ...extra};
  const {browserTask} = op.prepare(request, f.workspaceContext);
  const run = runInNewContext(`async page => ${op.browserCode({
    ...browserTask, operationId: request.operation_id, deadline: Date.now() + 100,
  })}`);
  const result = await run({evaluate: async code => structuredClone(await runInNewContext(code, f.globals))});
  op.validateReceipt({parameters: request}, result);
  return result;
}

test('workspace tabs lists a fully clipped header and resolves the active package through its card', async () => {
  const f = workspaceFixture();
  f.tab.rect = {x: 400, y: 20, width: 120, height: 28};
  const result = await invoke(f, 'inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.tabs.map(({tab_tid, card_tid, package_path, visibility, active}) =>
    [tab_tid, card_tid, package_path, visibility, active]), [[scenarioTid, 'MF;TF-1', '/analyst/demo.lgp', 'clipped', true]]);
});

test('a long title is read in full together with its actual tooltip and close label', async () => {
  const f = workspaceFixture();
  const title = 'Длинное имя пакета '.repeat(8).trim();
  f.tab.querySelectorAll('.x-tab-inner')[0].textContent = title;
  f.tab.rect = {x: 20, y: 20, width: 900, height: 28};
  f.addElement(f.tab, 'span', {className: 'x-tab-close-btn', text: 'Закрыть эту вкладку'});
  const result = await invoke(f, 'inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.tabs[0].title, title);
  assert.equal(result.output.tabs[0].visibility, 'partial');
  assert.equal(result.output.tabs[0].tooltip, null);
  assert.equal(result.output.tabs[0].close_label, 'Закрыть эту вкладку');
});

test('select resolves duplicate captions by observed card and keeps the selected package visible on a new read', async () => {
  const f = workspaceFixture();
  const other = Object.assign(new f.globals.bg.app.PackageTreeNode(), {
    PackageName: 'other', PackageFileName: 'other/demo.lgp', ReadOnly: true,
  });
  f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, other][index]};
  f.addTab('-4', 'Сценарий', 'workflow', {ParentNode: other});
  const target = barTid + ';tb-4';
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'select', {observation_id: before.output.observation_id, tab_tid: target});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, target);
  const after = await invoke(f, 'inspect', {operation_id: 'after'});
  assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after.error));
  assert.equal(after.output.tabs.find(tab => tab.active).package_path, '/other/demo.lgp');
});

test('a replaced package hash cannot authorize a tab gesture while the old card is still visible', async () => {
  const f = workspaceFixture();
  f.addTab('', 'Начало', 'homepage');
  f.globals.location.hash = '#packages/./unrelated.lgp/Unit1/workflow';
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'select', {observation_id: before.output.observation_id, tab_tid: barTid + ';tb'});
  assert.equal(result.error?.code, 'WORKSPACE_ROUTE_MISMATCH');
  assert.equal(f.workspace.getActiveTab(), f.card);
});

test('closing the last package tab answers the owned first question with No and retains the package', async () => {
  const f = workspaceFixture();
  const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
  const answered = [];
  close.click = () => {
    f.tab.remove();
    f.card.el.dom.remove();
    f.items.pop();
    f.activate(null);
    const {dialog, mask} = f.showCloseConfirm(null, {message: 'Закрыть также пакет?'});
    const no = f.addElement(dialog, 'button', {tid: 'msgbox;tlb;no', text: 'Нет', ext: {}});
    no.click = () => {
      answered.push('Нет');
      dialog.remove();
      mask.remove();
    };
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'close', {observation_id: before.output.observation_id, tab_tid: scenarioTid});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, null);
  assert.equal(result.output.tabs.length, 0);
  assert.equal(result.output.packages[0].path, '/analyst/demo.lgp');
  assert.deepEqual(answered, ['Нет']);
});

test('cancelling the second question leaves a changed named package open without its closed tab', async () => {
  const f = workspaceFixture();
  f.pkg.Package = {};
  f.pkg.HasRunningNodes = () => false;
  f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => true;
  const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
  const answers = [];
  close.click = () => {
    f.tab.remove();
    f.card.el.dom.remove();
    f.items.pop();
    f.activate(null);
    const first = f.showCloseConfirm(null, {message: 'Закрыть также пакет?'});
    first.yesButton.click = () => {
      answers.push('Да');
      first.dialog.remove();
      first.mask.remove();
      const second = f.showCloseConfirm(null, {message: 'Сохранить изменения в пакете?'});
      second.yesButton.textContent = 'Сохранить';
      second.yesButton.click = () => assert.fail('Closing must never choose Save');
      const cancel = f.addElement(second.dialog, 'button', {tid: 'msgbox;tlb;cancel', text: 'Отмена', ext: {}});
      cancel.click = () => {
        answers.push('Отмена');
        second.dialog.remove();
        second.mask.remove();
      };
    };
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'close', {
    observation_id: first.output.observation_id, tab_tid: scenarioTid, close_mode: 'cancel_package_close',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.close_result, 'package_retained');
  assert.equal(result.output.tabs.length, 0);
  assert.equal(result.output.packages[0].path, '/analyst/demo.lgp');
  assert.deepEqual(answers, ['Да', 'Отмена']);
});

test('a negative modified flag alone cannot authorize unloading a draft as clean', async () => {
  const f = workspaceFixture(null);
  f.pkg.Package = {};
  f.pkg.HasRunningNodes = () => false;
  f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => false;
  const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
  let clicked = false;
  close.click = () => { clicked = true; };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'close', {
    observation_id: first.output.observation_id, tab_tid: scenarioTid, close_mode: 'close_clean_package',
  });
  assert.equal(result.error?.code, 'WORKSPACE_DRAFT_CLOSE_UNVERIFIED');
  assert.equal(clicked, false);
});

test('closing one clean saved package cascades only its cards and preserves another package', async () => {
  const f = workspaceFixture();
  const related = f.addTab('-3', 'Подключения', 'connections', {ParentNode: f.pkg});
  const other = Object.assign(new f.globals.bg.app.PackageTreeNode(), {
    PackageName: 'other', PackageFileName: 'other/demo.lgp', ReadOnly: true,
  });
  let packages = [f.pkg, other];
  f.main.FMapTree.PackageNodes = {get Count() { return packages.length; }, Items: index => packages[index]};
  const survivor = f.addTab('-4', 'Сценарий', 'workflow', {ParentNode: other});
  f.pkg.Package = {};
  f.pkg.HasRunningNodes = () => false;
  f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => false;
  f.main.FMapTree.ClosePackage = async (target, save, closeTabs) => {
    assert.equal(target, f.pkg);
    assert.equal(save, false);
    assert.equal(closeTabs, true);
    for (const card of [f.card, related]) {
      card.tab.el.dom.remove();
      card.el.dom.remove();
      f.items.splice(f.items.indexOf(card.tab), 1);
    }
    packages = [other];
    f.activate(survivor);
    return true;
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'close_package', {observation_id: first.output.observation_id, tab_tid: scenarioTid});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.close_result, 'package_unloaded');
  assert.deepEqual(result.output.tabs.map(tab => tab.tab_tid), [barTid + ';tb-4']);
  assert.deepEqual(result.output.packages.map(pkg => pkg.path), ['/other/demo.lgp']);
});

test('Home opens from an empty strip and reuses the same card on a second invocation', async () => {
  const f = workspaceFixture();
  f.tab.remove();
  f.card.el.dom.remove();
  f.items.pop();
  f.activate(null);
  f.root.style.display = 'none';
  const avatar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
  let home;
  avatar.click = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
    const control = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnHomePage', text: 'Начало', ext: {}});
    control.click = () => {
      menu.remove();
      f.root.style.display = '';
      home ??= f.addTab('', 'Начало', 'homepage');
      f.activate(home);
    };
  };
  const first = await invoke(f, 'inspect');
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first.error));
  const opened = await invoke(f, 'home', {observation_id: first.output.observation_id});
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
  const again = await invoke(f, 'home', {observation_id: opened.output.observation_id, operation_id: 'home-again'});
  assert.equal(again.status, 'SUCCEEDED', JSON.stringify(again.error));
  assert.equal(again.output.active_tab_tid, opened.output.active_tab_tid);
  assert.equal(again.output.tabs.length, 1);
});

test('About opens the service card through the avatar without replacing the scenario', async () => {
  const f = workspaceFixture();
  const avatar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
  avatar.click = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
    const control = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnAbout', text: 'О программе', ext: {}});
    control.click = () => {
      menu.remove();
      const about = f.addTab('-3', 'О программе', 'about', null, 'About');
      delete about.Controller.FController;
      f.activate(about);
    };
  };
  const first = await invoke(f, 'inspect');
  const opened = await invoke(f, 'about', {observation_id: first.output.observation_id});
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
  assert.equal(opened.output.active_tab_tid, barTid + ';tb-3');
  assert.ok(opened.output.tabs.some(tab => tab.tab_tid === scenarioTid));
});

test('scrolling changes the viewport without selecting a clipped tab', async () => {
  const f = workspaceFixture();
  const scroller = f.addElement(f.root, 'div', {className: 'x-box-inner x-box-scroller-body-horizontal'});
  scroller.clientWidth = 120;
  scroller.scrollWidth = 260;
  f.addElement(f.root, 'button', {className: 'x-box-scroller-right'});
  const clipped = f.addTab('', 'Начало', 'homepage');
  scroller.appendChild(f.tab);
  scroller.appendChild(clipped.tab.el.dom);
  clipped.tab.el.dom.rect.x = 150;
  let scrollLeft = 0;
  Object.defineProperty(scroller, 'scrollLeft', {
    get: () => scrollLeft,
    set: value => {
      clipped.tab.el.dom.rect.x -= value - scrollLeft;
      scrollLeft = value;
    },
  });
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'scroll', {observation_id: first.output.observation_id, direction: 'right'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(result.output.scroll_left, 20);
  assert.equal(result.output.tabs[1].visibility, 'partial');
});

test('Studio Back follows the active card history without switching tabs', async () => {
  const f = workspaceFixture();
  f.addTab('', 'Начало', 'homepage');
  const card = f.card.el.dom;
  const nav = f.addElement(card, 'div', {tid: 'MF;TF-1;NavigationBar', ext: {}});
  const back = f.addElement(nav, 'button', {tid: 'MF;TF-1;back', ext: {}});
  back.click = () => {
    f.controller.Node.data.node = f.pkg;
    const crumb = card.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
    crumb.setAttribute('data-tid', 'MF;TF-1;cnrNaviMode;b.s_demo');
    crumb.textContent = 'demo';
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'history', {observation_id: first.output.observation_id, direction: 'back'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(result.output.tabs[0].navigation_path.at(-1).label, 'demo');
});

test('a breadcrumb click follows the observed ancestor in the same card', async () => {
  const f = workspaceFixture();
  const card = f.card.el.dom;
  const scenario = card.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
  scenario.remove();
  const crumbTid = 'MF;TF-1;cnrNaviMode;b.s_demo';
  const crumb = f.addElement(card, 'button', {tid: crumbTid, text: 'demo', ext: {}});
  card.appendChild(scenario);
  crumb.click = () => {
    f.controller.Node.data.node = f.pkg;
    scenario.remove();
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'breadcrumb', {observation_id: first.output.observation_id, crumb_tid: crumbTid});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.deepEqual(result.output.tabs[0].navigation_path, [{tid: crumbTid, label: 'demo'}]);
});

test('Ctrl+Backspace focuses the bound child diagram and keeps that child while returning to its parent', async () => {
  const f = workspaceFixture();
  const parent = f.addTab('-2', 'Сценарий', 'workflow', f.workflow);
  const child = Object.assign(new f.globals.bg.app.WorkFlowTreeNode(), {ParentNode: {ParentNode: f.workflow}});
  f.controller.Node.data.node = child;
  Object.assign(f.prepReceipt, {nodeTargetWorkflowNode: child, navigationParentWorkflow: f.workflow});
  const diagram = f.addElement(f.card.el.dom, 'div', {tid: 'MF;TF-1;ModelForm;cmpDiagram'});
  f.controller.FController.FDiagram = {FmxGraph: {container: diagram}};
  diagram.focus = () => { f.document.activeElement = diagram; };
  diagram.dispatchEvent = event => {
    assert.equal(f.document.activeElement, diagram);
    assert.equal(event.key, 'Backspace');
    assert.equal(event.ctrlKey, true);
    f.activate(parent);
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'return_parent', {observation_id: first.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, barTid + ';tb-2');
  assert.ok(result.output.tabs.some(tab => tab.tab_tid === scenarioTid));
});

test('right arrow operates on the active header and activates its observed neighbor', async () => {
  const f = workspaceFixture();
  const neighbor = f.addTab('', 'Начало', 'homepage');
  f.tab.focus = () => { f.document.activeElement = f.tab; };
  f.tab.dispatchEvent = event => {
    assert.equal(f.document.activeElement, f.tab);
    assert.equal(event.key, 'ArrowRight');
    f.activate(neighbor);
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'tab_key', {observation_id: first.output.observation_id, direction: 'right'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, barTid + ';tb');
});

test('actionRuntime refuses a stale observation after a foreign tab switch before dispatch', async () => {
  const f = workspaceFixture();
  const home = f.addTab('', 'Начало', 'homepage');
  const page = {evaluate: async code => structuredClone(await runInNewContext(code, f.globals))};
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()}, ...f.workspaceContext,
    execute: code => runInNewContext(code)(page),
  });
  const op = findStudioOp('dock_workspace_tabs');
  const identity = {document_id: 'doc-1', workflow_id: 'wf-1'};
  const first = await runtime.runStudioOp(op, {...identity, operation_id: 'list', command: 'inspect'});
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first.error));
  f.activate(home);
  f.tab.click = () => assert.fail('A stale observation cannot dispatch');
  const result = await runtime.runStudioOp(op, {...identity, operation_id: 'choose', command: 'select',
    observation_id: first.output.observation_id, tab_tid: scenarioTid});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'WORKSPACE_TAB_OBSERVATION_STALE');
  assert.equal(f.workspace.getActiveTab(), home);
});

test('actionRuntime can inspect a prepared package page that has no workflow reference', async () => {
  const f = workspaceFixture();
  const {metadata} = f.workspaceContext.studioWorkspace;
  metadata.workflowRef = null;
  metadata.workspacePreparation.state.workflow_ref = null;
  delete f.prepReceipt.workflowId;
  const page = {evaluate: async code => structuredClone(await runInNewContext(code, f.globals))};
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()}, ...f.workspaceContext,
    execute: code => runInNewContext(code)(page),
  });
  const result = await runtime.runStudioOp(findStudioOp('dock_workspace_tabs'), {
    document_id: 'doc-1', operation_id: 'list', command: 'inspect',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.workflow_id, null);
});

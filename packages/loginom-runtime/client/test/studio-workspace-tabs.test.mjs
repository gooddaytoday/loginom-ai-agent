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
    if (icon) addElement(header, 'span', {className: 'maptree-icon-' + icon});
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
  for (const kind of ['KeyboardEvent', 'MouseEvent']) {
    f.globals[kind] = class {
      constructor(type, options) { Object.assign(this, {type}, options); }
    };
  }
  return {...f, items, root, workspace, activate, addTab};
}

async function invoke(f, command, extra = {}, {verifyOnly = false} = {}) {
  const op = findStudioOp('dock_workspace_tabs');
  assert.ok(op, 'Dock exposes a workspace tab operation');
  const request = {command, operation_id: command, document_id: 'doc-1', workflow_id: 'wf-1', ...extra};
  const {browserTask} = op.prepare(request, f.workspaceContext);
  const task = {...browserTask, operationId: request.operation_id, deadline: Date.now() + 250};
  const run = runInNewContext(verifyOnly ? op.verifyCode(task) : `async page => ${op.browserCode(task)}`);
  const context = f.globals;
  const result = await run({
    evaluate: async code => structuredClone(await runInNewContext(code, context)),
    mouse: {click: async (x, y, options) => {
      const cell = f.document.elementFromPoint(x, y);
      if (options.button === 'middle') cell.middleClick();
      else {
        assert.equal(options.button, 'right');
        cell.dispatchEvent({type: 'contextmenu'});
      }
    }},
  });
  op.validateReceipt({parameters: request}, result);
  return result;
}

function workspaceRuntime(f) {
  const page = {evaluate: async code => structuredClone(await runInNewContext(code, f.globals))};
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()}, ...f.workspaceContext,
    execute: code => runInNewContext(code)(page),
  });
  const op = findStudioOp('dock_workspace_tabs');
  return request => runtime.runStudioOp(op, {document_id: 'doc-1', workflow_id: 'wf-1', ...request});
}

test('workspace tabs lists a fully clipped header and resolves the active package through its card', async () => {
  const f = workspaceFixture();
  f.tab.rect = {x: 400, y: 20, width: 120, height: 28};
  const result = await invoke(f, 'inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.tabs.map(({tab_tid, card_tid, package_path, visibility, active}) =>
    [tab_tid, card_tid, package_path, visibility, active]), [[scenarioTid, 'MF;TF-1', '/analyst/demo.lgp', 'clipped', true]]);
});

test('workspace tabs tells callers which command parameters to supply or omit', async t => {
  const op = findStudioOp('dock_workspace_tabs');
  const {workspaceContext} = workspaceFixture();
  const observed = {observation_id: 'obs-1'};
  const target = {...observed, tab_tid: scenarioTid};
  const cases = [
    [{command: 'inspect', ...observed}, 'Omit observation_id for inspect.'],
    [{command: 'home'}, 'Supply a current observation_id from inspect or the previous dock_workspace_tabs response.'],
    [{command: 'select', ...observed}, 'Supply tab_tid for select, close, and close_package.'],
    [{command: 'return_parent', ...target}, 'Omit tab_tid for commands other than select, close, and close_package.'],
    [{command: 'close_package', ...target, close_mode: 'keep_package'},
      'Omit close_mode for close_package and other commands; close_mode is valid only for close.'],
    [{command: 'close', ...target, close_mode: 'invalid'}, 'Invalid close_mode for close.'],
    [{command: 'close', ...target, close_mode: 'discard_package'},
      'discard_package requires confirm_discard: true; omit confirm_discard otherwise.'],
    [{command: 'close', ...target, confirm_discard: true},
      'discard_package requires confirm_discard: true; omit confirm_discard otherwise.'],
    [{command: 'packages', ...observed}, 'Supply modifier (plain | ctrl) for packages.'],
    [{command: 'packages', ...observed, modifier: 'middle'}, 'Supply modifier (plain | ctrl) for packages.'],
    [{command: 'inspect', modifier: 'plain'}, 'Omit modifier for inspect.'],
    [{command: 'home_dialog_cancel', ...observed},
      'Supply dialog ("create" | "open") for home_dialog_cancel; omit dialog otherwise.'],
    [{command: 'inspect', dialog: 'open'},
      'Supply dialog ("create" | "open") for home_dialog_cancel; omit dialog otherwise.'],
  ];
  for (const [parameters, message] of cases) {
    await t.test(JSON.stringify(parameters), () => {
      const request = {operation_id: 'request', document_id: 'doc-1', workflow_id: 'wf-1', ...parameters};
      assert.throws(() => op.prepare(request, workspaceContext), {message});
    });
  }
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

test('closing the last package tab answers No only in the owned first question', async t => {
  for (const reason of [null, 'stuck MF mask', 'internal mask', 'other front window', 'missing backdrop']) {
    await t.test(reason ?? 'MF masked behind the modal', async () => {
      const f = workspaceFixture();
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
      const gestures = [];
      close.click = () => {
        gestures.push('close');
        removeWorkspaceTab(f, f.card);
        f.activate(null);
        root.classList.add('bg-mask-message');
        const {dialog, mask, yesButton} = f.showCloseConfirm(null, {message: 'Закрыть также пакет?'});
        yesButton.click = () => assert.fail('keep_package must retain the package');
        if (reason === 'internal mask') f.addElement(dialog, 'div', {className: 'bg-mask-message'});
        if (reason === 'other front window') f.WindowManager.front = {};
        if (reason === 'missing backdrop') mask.remove();
        const no = f.addElement(dialog, 'button', {tid: 'msgbox;tlb;no', text: 'Нет', ext: {}});
        no.click = () => {
          assert.equal(root.classList.contains('bg-mask-message'), true);
          gestures.push('Нет');
          dialog.remove();
          mask.remove();
          if (reason !== 'stuck MF mask') root.classList.remove('bg-mask-message');
        };
      };
      const result = await workspaceTransition(f, 'close', {tab_tid: scenarioTid});
      assert.equal(result.status, reason ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(gestures, !reason || reason === 'stuck MF mask' ? ['close', 'Нет'] : ['close']);
      if (reason) assert.equal(result.error.code, reason === 'stuck MF mask'
        ? 'WORKSPACE_PACKAGE_CLOSE_UNCONFIRMED' : 'WORKSPACE_CLOSE_DIALOG_UNVERIFIED');
      else {
        assert.equal(result.output.active_tab_tid, null);
        assert.equal(result.output.tabs.length, 0);
        assert.equal(result.output.packages[0].path, '/analyst/demo.lgp');
        assert.equal(result.output.package_saved, false);
      }
    });
  }
});

test('closing a clean package waits only for the active neighbor mask beside the close question', async t => {
  for (const mask of ['one frame', 'stuck', 'inactive tab']) {
    await t.test(mask, async () => {
      const f = workspaceFixture();
      const other = Object.assign(new f.globals.bg.app.PackageTreeNode(), {
        PackageName: 'other', PackageFileName: 'other/demo.lgp', ReadOnly: false,
      });
      f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, other][index]};
      const neighbor = f.addTab('-3', 'Сценарий', 'workflow', {ParentNode: other});
      const inactive = f.addTab('-4', 'Подмодель', 'workflow', {ParentNode: other});
      f.pkg.Package = {};
      f.pkg.HasRunningNodes = () => false;
      f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => false;
      const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
      const maskedForm = cardForm(mask === 'inactive tab' ? inactive : neighbor);
      let answers = 0;
      let polls = 0;
      let time = Date.now();
      f.globals.Date = class extends Date { static now() { return time; } };
      close.click = () => {
        removeWorkspaceTab(f, f.card);
        f.activate(neighbor);
        if (mask === 'inactive tab') inactive.el.dom.style.display = '';
        const prompt = f.showCloseConfirm(null, {message: 'Закрыть также пакет «demo»?'});
        maskedForm.classList.add('bg-mask-message');
        prompt.yesButton.click = () => {
          assert.equal(maskedForm.classList.contains('bg-mask-message'), false);
          answers++;
          prompt.dialog.remove();
          prompt.mask.remove();
          f.main.FMapTree.PackageNodes = {Count: 1, Items: () => other};
        };
        f.globals.setTimeout = resume => {
          polls++;
          time += 25;
          if (mask !== 'stuck') maskedForm.classList.remove('bg-mask-message');
          queueMicrotask(resume);
        };
      };
      const result = await workspaceTransition(f, 'close', {tab_tid: scenarioTid, close_mode: 'close_clean_package'});
      if (mask === 'one frame') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.close_result, 'package_unloaded');
        assert.equal(result.output.package_saved, false);
        assert.equal(result.output.active_tab_tid, barTid + ';tb-3');
        assert.deepEqual(result.output.packages.map(pkg => pkg.name), ['other']);
        assert.equal(polls, 1);
        assert.equal(answers, 1);
      } else {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, mask === 'stuck'
          ? 'WORKSPACE_TAB_CLOSE_UNCONFIRMED' : 'WORKSPACE_CLOSE_DIALOG_UNVERIFIED');
        if (mask === 'stuck') assert.ok(polls > 1);
        else assert.equal(polls, 0);
        assert.equal(answers, 0);
        assert.equal(f.main.FMapTree.PackageNodes.Count, 2);
      }
    });
  }
});

test('cancelling the second question leaves a changed named package open without its closed tab', async t => {
  for (const close_mode of ['cancel_package_close', 'dismiss_save_prompt']) {
    await t.test(close_mode, async () => {
      const f = workspaceFixture();
      f.pkg.Package = {};
      f.pkg.HasRunningNodes = () => false;
      f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => true;
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
      const answers = [];
      close.click = () => {
        f.tab.remove();
        f.card.el.dom.remove();
        f.items.pop();
        f.activate(null);
        const first = f.showCloseConfirm(null, {message: 'Закрыть также пакет?'});
        root.classList.add('bg-mask-message');
        first.yesButton.click = () => {
          assert.equal(root.classList.contains('bg-mask-message'), true);
          answers.push('Да');
          first.dialog.remove();
          first.mask.remove();
          const second = f.showCloseConfirm(null, {message: 'Сохранить изменения в пакете?'});
          second.yesButton.textContent = 'Сохранить';
          second.yesButton.click = () => assert.fail('Closing must never choose Save');
          const dismiss = close_mode === 'dismiss_save_prompt';
          const cancel = f.addElement(second.dialog, 'button', {
            tid: dismiss ? 'msgbox;p.h;close' : 'msgbox;tlb;cancel', text: dismiss ? '' : 'Отмена', ext: {},
          });
          cancel.click = () => {
            assert.equal(root.classList.contains('bg-mask-message'), true);
            answers.push('Отмена');
            second.dialog.remove();
            second.mask.remove();
            root.classList.remove('bg-mask-message');
          };
        };
      };
      const first = await invoke(f, 'inspect');
      const result = await invoke(f, 'close', {
        observation_id: first.output.observation_id, tab_tid: scenarioTid, close_mode,
      });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.close_result, 'package_retained');
      assert.equal(result.output.tabs.length, 0);
      assert.equal(result.output.packages[0].path, '/analyst/demo.lgp');
      assert.deepEqual(answers, ['Да', 'Отмена']);
    });
  }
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

test('closing the last package waits for the same new HomePage to be clear', async t => {
  for (const [name, status, expectedPolls] of [
    ['new HomePage', 'SUCCEEDED', 1],
    ['loading HomePage', 'SUCCEEDED', 2],
    ['foreign mask', 'AMBIGUOUS', 0],
    ['non-nested masks', 'AMBIGUOUS', 0],
    ['empty card', 'AMBIGUOUS', 0],
    ['replaced card', 'AMBIGUOUS', 1],
    ['replaced form', 'AMBIGUOUS', 1],
    ['another package remains', 'AMBIGUOUS', 0],
  ]) {
    await t.test(name, async () => {
      const f = workspaceFixture();
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      if (name !== 'non-nested masks') root.appendChild(f.workspace.el.dom);
      f.pkg.Package = {};
      f.pkg.HasRunningNodes = () => false;
      f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => false;
      const other = Object.assign(new f.globals.bg.app.PackageTreeNode(), {
        PackageName: 'other', PackageFileName: 'other/demo.lgp', ReadOnly: true,
      });
      const remaining = name === 'another package remains' ? [other] : [];
      f.main.FMapTree.PackageNodes = {Count: remaining.length + 1, Items: index => [f.pkg, ...remaining][index]};
      let closes = 0;
      let polls = 0;
      f.main.FMapTree.ClosePackage = async (target, save, closeTabs) => {
        closes++;
        assert.deepEqual([target, save, closeTabs], [f.pkg, false, true]);
        f.items.shift();
        f.tab.remove();
        f.card.el.dom.remove();
        f.main.FMapTree.PackageNodes = {Count: remaining.length, Items: index => remaining[index]};
        const loading = name === 'loading HomePage';
        const home = f.addTab('-2', 'Начало', loading || name === 'empty card' ? null : 'homepage');
        f.activate(home);
        const card = home.el.dom;
        const form = cardForm(home);
        const icon = loading && f.addElement(home.tab.el.dom, 'span', {className: 'x-tab-icon-el icon-tab'});
        if (loading || name === 'empty card') form.remove();
        card.classList.add('bg-mask-message');
        if (name === 'foreign mask') f.addElement(card, 'div', {className: 'bg-mask-message'});
        if (name === 'non-nested masks') root.classList.add('bg-mask-message');
        f.globals.setTimeout = resume => {
          polls++;
          assert.equal(closes, 1);
          card.classList.remove('bg-mask-message');
          if (loading && polls === 2) {
            card.appendChild(form);
            icon.classList.add('maptree-icon-homepage');
          }
          if (name === 'replaced card') {
            f.items.pop();
            home.tab.el.dom.remove();
            card.remove();
            f.activate(f.addTab('-2', 'Начало', 'homepage'));
          }
          if (name === 'replaced form') {
            form.remove();
            home.Controller.FController.FView.el.dom = f.addElement(card, 'div', {tid: 'MF;TF-2;HomePage'});
          }
          queueMicrotask(resume);
        };
        return true;
      };
      const result = await workspaceTransition(f, 'close_package', {tab_tid: scenarioTid});
      assert.equal(closes, 1);
      assert.equal(result.status, status, JSON.stringify(result.error));
      assert.equal(polls, expectedPolls);
      if (status === 'AMBIGUOUS') {
        assert.equal(result.error.code, 'WORKSPACE_CLOSE_SCOPE_CHANGED');
        assert.equal(result.cleanup_complete, false);
        return;
      }
      assert.equal(result.output.close_result, 'package_unloaded');
      assert.deepEqual(result.output.packages, []);
      assert.equal(result.output.active_tab_tid, barTid + ';tb-2');
      assert.deepEqual(result.output.tabs.map(tab => tab.form_tid), ['MF;TF-2;HomePage']);
      assert.equal(result.output.blocked, false);
    });
  }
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

function openHomeFromAvatar(f, start) {
  const avatar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
  avatar.click = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
    const control = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnHomePage', text: 'Начало', ext: {}});
    control.click = () => {
      menu.remove();
      start();
    };
  };
}

function addPendingHome(f) {
  const home = f.addTab('-3', '', null);
  const icon = f.addElement(home.tab.el.dom, 'span', {className: 'x-tab-icon-el x-tab-icon-el-main-panel icon-tab'});
  const form = home.Controller.FController.FView.el.dom;
  form.remove();
  f.activate(home);
  return {home, render() {
    icon.classList.remove('icon-tab');
    icon.classList.add('maptree-icon-homepage');
    home.el.dom.appendChild(form);
  }};
}

function addRecentCleanMask(f, home, ownerSuffix = 'colActionClean') {
  const form = home.Controller.FController.FView.el.dom;
  const owner = f.addElement(form, 'div', {tid: form.getAttribute('data-tid') + ';' + ownerSuffix});
  const mask = f.addElement(owner, 'div', {className: 'x-mask x-border-box', attrs: {role: 'presentation'}});
  const visible = mask.checkVisibility.bind(mask);
  mask.checkVisibility = () => home.el.dom.checkVisibility() && visible();
  return mask;
}

function addEmptyRecentGrid(f, home, isLoaded = () => true) {
  const form = home.Controller.FController.FView.el.dom;
  const source = {isLoaded, isLoading: () => false, getCount: () => 0, getData: () => ({items: []})};
  f.addElement(form, 'div', {tid: form.getAttribute('data-tid') + ';grdRecentPackages', ext: {
    $className: 'Ext.grid.Panel',
    getStore: () => ({...source, $className: 'Ext.data.ChainedStore', getSource: () => source, getRange: () => []}),
  }});
}

test('Home settles with the persistent mask of its recent cleanup column and can select the scenario', async () => {
  const f = workspaceFixture(null);
  f.addTab('-4', 'Пакеты', 'packages', null, 'PackagesListForm');
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  const steps = [];
  let clicks = 0;
  let mask;
  const setTimeout = f.globals.setTimeout;
  f.globals.setTimeout = (resume, delay) => {
    steps.shift()?.();
    setTimeout(resume, delay);
  };
  openHomeFromAvatar(f, () => {
    clicks++;
    const pending = addPendingHome(f);
    steps.push(() => root.classList.add('bg-mask-message'), () => {
      root.classList.remove('bg-mask-message');
      pending.render();
      addEmptyRecentGrid(f, pending.home);
      mask = addRecentCleanMask(f, pending.home);
    });
  });
  const before = await invoke(f, 'inspect');
  const opened = await invoke(f, 'home', {observation_id: before.output.observation_id});
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
  assert.equal(opened.output.blocked, false);
  assert.equal(opened.output.active_tab_tid, barTid + ';tb-3');
  assert.equal(mask.isConnected, true);
  const home = await invoke(f, 'inspect', {operation_id: 'observe-home'});
  assert.equal(home.output.blocked, false);
  assert.equal(home.output.active_tab_tid, opened.output.active_tab_tid);
  const selected = await invoke(f, 'select', {observation_id: home.output.observation_id, tab_tid: scenarioTid});
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
  const after = await invoke(f, 'inspect', {operation_id: 'observe-scenario'});
  assert.equal(after.output.active_tab_tid, scenarioTid);
  assert.deepEqual(after.output.tabs.filter(tab => tab.card_tid !== 'MF;TF-3'), before.output.tabs);
  assert.deepEqual(after.output.packages, before.output.packages);
  assert.equal(clicks, 1);
});

test('Home waits for its new active card to render and select returns to the original scenario', async () => {
  const f = workspaceFixture();
  f.addTab('-4', 'Соседний сценарий', 'workflow', f.controller.Node.data.node);
  f.workspaceContext.getStorageBinding = () => ({
    document_id: 'doc-1', session_id: f.workspaceContext.studioWorkspace.metadata.sessionId,
    origin: f.globals.location.origin, loginom_account: 'analyst', loginom_build: '7.4.2',
    directories: {packages: '/analyst', inputs: '/analyst/input', exports: '/analyst/output'},
  });
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  const render = [];
  let clicks = 0;
  f.globals.setTimeout = resume => {
    const advance = render.shift();
    assert.ok(advance, 'Home stopped changing');
    advance();
    queueMicrotask(resume);
  };
  openHomeFromAvatar(f, () => {
    clicks++;
    const pending = addPendingHome(f);
    let loaded = false;
    addEmptyRecentGrid(f, pending.home, () => loaded);
    render.push(() => {
      pending.render();
      root.classList.add('bg-mask-message');
    }, () => {
      loaded = true;
    }, () => {
      root.classList.remove('bg-mask-message');
      addRecentCleanMask(f, pending.home);
    });
  });
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'before-home'});
  const opened = await run({command: 'home', operation_id: 'home', observation_id: before.output.observation_id});
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
  assert.equal(opened.output.blocked, false);
  assert.deepEqual(opened.output.recent, []);
  assert.equal(render.length, 0);
  assert.equal(clicks, 1);
  const home = await run({command: 'inspect', operation_id: 'observe-home'});
  assert.equal(home.output.active_tab_tid, barTid + ';tb-3');
  assert.equal(home.output.tabs.find(tab => tab.active).form_tid, 'MF;TF-3;HomePage');
  assert.equal(home.output.route_consistent, null);
  const selected = await run({command: 'select', operation_id: 'select', observation_id: home.output.observation_id,
    tab_tid: scenarioTid});
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
  const after = await run({command: 'inspect', operation_id: 'observe-scenario'});
  assert.equal(after.output.active_tab_tid, scenarioTid);
  assert.deepEqual(after.output.tabs.filter(tab => tab.card_tid !== 'MF;TF-3'), before.output.tabs);
  assert.deepEqual(after.output.packages, before.output.packages);
});

test('LAB-8778 waits through the new Home card mask and the mounted form mask', async t => {
  for (const clears of [true, false]) {
    await t.test(clears ? 'card, form, then clean' : 'card remains masked until the deadline', async () => {
      const f = workspaceFixture(null);
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      root.appendChild(f.workspace.el.dom);
      f.globals.location.hash = '';
      const frames = [];
      let choices = 0;
      let polls = 0;
      let time = Date.now();
      f.globals.Date = class extends Date { static now() { return time; } };
      f.globals.setTimeout = (resume, delay) => {
        polls++;
        if (clears) assert.ok(frames.length, 'Home stopped changing');
        const advance = frames.shift();
        advance?.();
        time += delay;
        queueMicrotask(resume);
      };
      const avatar = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
      avatar.click = () => {
        const backdrop = f.addElement(root, 'div', {className: 'x-mask x-border-box', attrs: {role: 'presentation'}});
        const menu = f.addElement(root, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
        const choice = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnHomePage', text: 'Начало', ext: {}});
        choice.click = () => {
          choices++;
          menu.remove();
          backdrop.remove();
          const home = f.addTab('-2', '', null);
          const icon = f.addElement(home.tab.el.dom, 'span', {className: 'x-tab-icon-el icon-tab'});
          const form = home.Controller.FController.FView.el.dom;
          form.remove();
          f.activate(home);
          frames.push(() => home.el.dom.classList.add('bg-mask-message'));
          if (clears) frames.push(
            () => {
              home.el.dom.classList.remove('bg-mask-message');
              icon.classList.add('maptree-icon-homepage');
              home.el.dom.appendChild(form);
              form.classList.add('bg-mask-message');
            },
            () => form.classList.remove('bg-mask-message'),
          );
        };
      };
      const run = workspaceRuntime(f);
      const before = await run({command: 'inspect', operation_id: 'before-lab-8778'});
      const opened = await run({command: 'home', operation_id: 'home-lab-8778', observation_id: before.output.observation_id});
      assert.equal(choices, 1);
      if (!clears) {
        assert.equal(opened.status, 'AMBIGUOUS');
        assert.equal(opened.error.code, 'WORKSPACE_SERVICE_TAB_UNCONFIRMED');
        assert.equal(opened.cleanup_complete, false);
        assert.ok(polls > 1);
        return;
      }
      assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
      assert.equal(polls, 3);
      assert.equal(opened.output.active_tab_tid, barTid + ';tb-2');
      assert.equal(opened.output.blocked, false);
      assert.deepEqual(opened.output.packages, before.output.packages);
      const inspected = await run({command: 'inspect', operation_id: 'after-lab-8778'});
      assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected.error));
      assert.equal(inspected.output.tabs.find(tab => tab.active).form_tid, 'MF;TF-2;HomePage');
      assert.equal(inspected.output.blocked, false);
    });
  }
});

test('select waits while MF is masked before restoring the original scenario', async () => {
  const f = recentFixture();
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  addRecentCleanMask(f, f.home);
  const select = f.tab.click;
  let clicks = 0;
  f.tab.click = () => {
    clicks++;
    root.classList.add('bg-mask-message');
    f.globals.setTimeout = resume => {
      select();
      root.classList.remove('bg-mask-message');
      queueMicrotask(resume);
    };
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe'});
  const result = await run({command: 'select', operation_id: 'select', tab_tid: scenarioTid,
    observation_id: before.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(clicks, 1);
  assert.equal((await run({command: 'inspect', operation_id: 'fresh'})).output.active_tab_tid, scenarioTid);
});

test('actionRuntime waits for the ModelForm mask on return from Home and accepts a fresh inspect', async () => {
  const f = workspaceFixture(null);
  const model = f.controller.FController;
  const form = model.FView.el.dom;
  const diagram = f.addElement(form, 'div');
  model.FDiagram = {FmxGraph: {container: diagram}};
  openHomeFromAvatar(f, () => {
    const home = f.addTab('-2', 'Начало', 'homepage');
    addEmptyRecentGrid(f, home);
    addRecentCleanMask(f, home);
    f.activate(home);
  });
  let clicks = 0;
  const activateScenario = f.tab.click;
  f.tab.click = () => {
    clicks++;
    activateScenario();
    f.document.activeElement = f.tab;
    form.classList.add('bg-mask-message');
  };
  f.globals.setTimeout = resume => {
    form.classList.remove('bg-mask-message');
    f.document.activeElement = diagram;
    queueMicrotask(resume);
  };

  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'before-home'});
  const opened = await run({command: 'home', operation_id: 'home', observation_id: before.output.observation_id});
  assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
  const home = await run({command: 'inspect', operation_id: 'observe-home'});
  assert.equal(home.status, 'SUCCEEDED', JSON.stringify(home.error));
  assert.equal(home.output.blocked, false);
  assert.equal(home.output.active_tab_tid, barTid + ';tb-2');

  const request = {command: 'select', operation_id: 'select', observation_id: home.output.observation_id,
    tab_tid: scenarioTid};
  const selected = await run(request);
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
  assert.equal(selected.output.active_tab_tid, scenarioTid);
  assert.equal(selected.output.active_focus, 'diagram');
  assert.equal(selected.output.blocked, false);
  assert.equal(selected.output.package_saved, false);
  assert.equal(form.classList.contains('bg-mask-message'), false);

  const after = await run({command: 'inspect', operation_id: 'observe-scenario'});
  assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after.error));
  assert.equal(after.output.active_tab_tid, scenarioTid);
  assert.equal(after.output.active_focus, 'diagram');
  assert.equal(after.output.blocked, false);
  assert.deepEqual(after.output.tabs.filter(tab => tab.card_tid !== 'MF;TF-2'), before.output.tabs);
  assert.deepEqual(after.output.packages, before.output.packages);
  assert.deepEqual(await run(request), selected);
  assert.equal(clicks, 1);
});

test('select only waits for the sole mask on the original ModelForm', async t => {
  const cases = [
    ['persistent mask', 'WORKSPACE_TAB_UNCONFIRMED', () => {}],
    ['mask on a child', 'WORKSPACE_UI_BLOCKED', (f, form) => {
      form.classList.remove('bg-mask-message');
      f.addElement(form, 'div', {className: 'bg-mask-message'});
    }],
    ['extra mask', 'WORKSPACE_UI_BLOCKED', f => f.addElement(f.document.body, 'div', {className: 'x-mask'})],
    ['dialog', 'WORKSPACE_UI_BLOCKED', f => f.showErrorDialog()],
    ['menu', 'WORKSPACE_UI_BLOCKED', f => f.addElement(f.document.body, 'div', {className: 'x-menu'})],
    ['label editor', 'WORKSPACE_LABEL_EDIT_ACTIVE', (f, form) => {
      f.addElement(form, 'div', {className: 'mxCellEditor'});
    }],
    ['text input', 'WORKSPACE_TEXT_INPUT_ACTIVE', (f, form) => {
      f.document.activeElement = f.addElement(form, 'input');
    }],
    ['replacement card', 'WORKSPACE_UI_BLOCKED', f => {
      f.card.el.dom.remove();
      f.tab.remove();
      f.items.shift();
      const card = f.addTab('-1', 'Сценарий', 'workflow', f.controller.Node.data.node);
      f.items.unshift(f.items.pop());
      f.activate(card);
      card.Controller.FController.FView.el.dom.classList.add('bg-mask-message');
    }],
    ['replacement form', 'WORKSPACE_UI_BLOCKED', (f, form) => {
      form.remove();
      f.controller.FController.FView.el.dom = f.addElement(f.card.el.dom, 'div', {
        tid: form.getAttribute('data-tid'), className: 'bg-mask-message',
      });
    }],
    ['replacement owner', 'WORKSPACE_UI_BLOCKED', f => {
      f.controller.Node.data.node = {ParentNode: f.pkg};
    }],
    ['tab inventory change', 'WORKSPACE_TAB_CHANGED', f => f.addTab('-3', 'О программе', 'about', null, 'About')],
    ['package inventory change', 'WORKSPACE_TAB_CHANGED', f => {
      const other = new f.globals.bg.app.PackageTreeNode();
      f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, other][index]};
    }],
    ['route change', 'WORKSPACE_UI_BLOCKED', f => { f.globals.location.hash = '#packages/./unrelated.lgp'; }],
  ];
  for (const [name, code, change] of cases) {
    await t.test(name, async () => {
      const f = workspaceFixture(null);
      const home = f.addTab('-2', 'Начало', 'homepage');
      addEmptyRecentGrid(f, home);
      addRecentCleanMask(f, home);
      f.activate(home);
      let clicks = 0;
      let polls = 0;
      let browserTime = Date.now();
      f.globals.Date = {now: () => browserTime};
      f.globals.setTimeout = (resume, delay) => {
        polls++;
        browserTime += delay;
        queueMicrotask(resume);
      };
      const activateScenario = f.tab.click;
      f.tab.click = () => {
        clicks++;
        activateScenario();
        f.document.activeElement = f.tab;
        const form = f.controller.FController.FView.el.dom;
        form.classList.add('bg-mask-message');
        change(f, form);
      };
      const before = await invoke(f, 'inspect');
      assert.equal(before.output.blocked, false);
      const selected = await invoke(f, 'select', {observation_id: before.output.observation_id, tab_tid: scenarioTid});
      assert.equal(selected.status, 'AMBIGUOUS', JSON.stringify(selected.error));
      assert.equal(selected.error.code, code);
      assert.equal(selected.cleanup_complete, false);
      assert.equal(clicks, 1);
      assert.equal(polls > 0, name === 'persistent mask');
    });
  }
});

test('Home refuses another active tab while the expected card is still rendering', async () => {
  const f = workspaceFixture();
  const neighbor = f.addTab('-4', 'Соседний сценарий', 'workflow', f.controller.Node.data.node);
  openHomeFromAvatar(f, () => addPendingHome(f));
  f.globals.setTimeout = resume => {
    f.activate(neighbor);
    queueMicrotask(resume);
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'home', {observation_id: before.output.observation_id});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WORKSPACE_TAB_CHANGED');
  assert.equal(f.workspace.getActiveTab(), neighbor);
});

test('Home refuses a replacement for the new card even if it has the same TID and form', async () => {
  const f = workspaceFixture();
  let pending;
  let replacement;
  openHomeFromAvatar(f, () => { pending = addPendingHome(f); });
  f.globals.setTimeout = resume => {
    pending.home.tab.el.dom.remove();
    pending.home.el.dom.remove();
    f.items.pop();
    replacement = f.addTab('-3', 'Начало', 'homepage');
    f.activate(replacement);
    queueMicrotask(resume);
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'home', {observation_id: before.output.observation_id});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WORKSPACE_TAB_CHANGED');
  assert.equal(f.workspace.getActiveTab(), replacement);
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

test('About waits for the main mask, delayed menu and the same unfinished tab', async () => {
  const f = workspaceFixture();
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  const avatar = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
  const stages = [];
  let choices = 0;
  avatar.click = () => {
    root.classList.add('bg-mask-message');
    stages.push(() => {
      const backdrop = f.addElement(root, 'div', {className: 'x-mask x-border-box', attrs: {role: 'presentation'}});
      const menu = f.addElement(root, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
      const button = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnAbout', text: 'О программе', ext: {}});
      button.click = () => {
        assert.equal(root.classList.contains('bg-mask-message'), false);
        choices++;
        const about = f.addTab('-3', 'О программе', null, null, 'About');
        const form = about.Controller.FController.FView.el.dom;
        form.remove();
        f.addElement(about.tab.el.dom, 'span', {className: 'x-tab-icon-el icon-tab'});
        f.activate(about);
        menu.remove();
        stages.push(() => {
          backdrop.remove();
          about.el.dom.appendChild(form);
          f.addElement(about.tab.el.dom, 'span', {className: 'maptree-icon-about'});
        });
      };
    }, () => root.classList.remove('bg-mask-message'));
  };
  f.globals.setTimeout = resume => {
    assert.ok(stages.length);
    stages.shift()();
    queueMicrotask(resume);
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe'});
  const result = await run({command: 'about', operation_id: 'about', observation_id: before.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(choices, 1);
  assert.equal((await run({command: 'inspect', operation_id: 'fresh'})).output.active_tab_tid, barTid + ';tb-3');
});

test('scrolling changes the viewport without selecting a clipped tab', async () => {
  const f = workspaceFixture();
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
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
      root.classList.add('bg-mask-message');
      f.globals.setTimeout = resume => {
        root.classList.remove('bg-mask-message');
        queueMicrotask(resume);
      };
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

test('Studio Up follows the scenario, module, package and Packages list in one card', async () => {
  const f = workspaceFixture();
  f.addTab('', 'Начало', 'homepage');
  const card = f.card.el.dom;
  const prefix = 'MF;TF-1';
  const nav = f.addElement(card, 'div', {tid: prefix + ';NavigationBar', ext: {}});
  const up = f.addElement(nav, 'button', {tid: prefix + ';up', ext: {}});
  const labels = ['Сервер', 'Пакеты', 'demo', 'Модуль1', 'Сценарий'];
  const scenario = card.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
  scenario.remove();
  const crumbs = labels.slice(0, -1).map(label =>
    f.addElement(card, 'span', {tid: prefix + ';cnrNaviMode;b.s_' + label, text: label}));
  card.appendChild(scenario);
  crumbs.push(scenario);
  const module = {ParentNode: f.pkg};
  f.workflow.ParentNode = module;
  const icon = f.tab.querySelectorAll('.maptree-icon-workflow')[0];
  let form = cardForm(f.card);
  let observed = await invoke(f, 'inspect');
  assert.equal(observed.status, 'SUCCEEDED', JSON.stringify(observed.error));
  assert.deepEqual(observed.output.tabs[0].navigation_path.map(crumb => crumb.label), labels);

  for (const [formName, iconName, node] of [
    ['ListViewForm', 'modelunit', module],
    ['PackageListForm', 'package', f.pkg],
    ['PackagesListForm', 'packages', null],
  ]) {
    up.click = () => {
      form.remove();
      form = f.addElement(card, 'div', {tid: prefix + ';' + formName});
      delete f.controller.FController.FView;
      f.controller.Node.data.node = node;
      icon.setAttribute('class', 'maptree-icon-' + iconName);
      crumbs.pop().remove();
    };
    observed = await invoke(f, 'history', {
      operation_id: 'up-' + formName, observation_id: observed.output.observation_id, direction: 'up',
    });
    assert.equal(observed.status, 'SUCCEEDED', JSON.stringify(observed.error));
    assert.equal(observed.output.active_tab_tid, scenarioTid);
    const active = observed.output.tabs.find(tab => tab.active);
    assert.equal(active.form_tid, prefix + ';' + formName);
    assert.equal(active.package_index, node ? 0 : null);
    assert.deepEqual(active.navigation_path.map(crumb => crumb.label), labels.slice(0, crumbs.length));
  }
});

test('Studio Up stops on an out-of-scope package or form', async t => {
  for (const change of ['wizard', 'different package', 'missing form after mask']) {
    await t.test(change, async () => {
      const f = workspaceFixture();
      const card = f.card.el.dom;
      const nav = f.addElement(card, 'div', {tid: 'MF;TF-1;NavigationBar', ext: {}});
      const up = f.addElement(nav, 'button', {tid: 'MF;TF-1;up', ext: {}});
      const other = new f.globals.bg.app.PackageTreeNode();
      f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, other][index]};
      let polls = 0;
      f.globals.setTimeout = resume => {
        polls++;
        card.classList.remove('bg-mask-message');
        queueMicrotask(resume);
      };
      up.click = () => {
        if (change === 'different package') {
          f.controller.Node.data.node = other;
          return;
        }
        cardForm(f.card).remove();
        if (change === 'wizard') {
          f.controller.FController.FView.el.dom = f.addElement(card, 'div', {tid: 'MF;TF-1;WizrdMCF'});
        } else {
          card.classList.add('bg-mask-message');
        }
      };
      const result = await workspaceTransition(f, 'history', {direction: 'up'});
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
      assert.equal(result.error.code, 'WORKSPACE_HISTORY_SCOPE_CHANGED');
      assert.equal(polls, change === 'missing form after mask' ? 1 : 0);
    });
  }
});

test('a breadcrumb click follows the observed ancestor into its form in the same card', async () => {
  const f = workspaceFixture();
  const card = f.card.el.dom;
  const scenario = card.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
  scenario.remove();
  const crumbTid = 'MF;TF-1;cnrNaviMode;b.s_demo';
  const crumb = f.addElement(card, 'button', {tid: crumbTid, text: 'demo', ext: {}});
  card.appendChild(scenario);
  crumb.click = () => {
    f.controller.Node.data.node = f.pkg;
    cardForm(f.card).remove();
    f.controller.FController.FView.el.dom = f.addElement(card, 'div', {tid: 'MF;TF-1;PackageListForm'});
    scenario.remove();
  };
  const first = await invoke(f, 'inspect');
  const result = await invoke(f, 'breadcrumb', {observation_id: first.output.observation_id, crumb_tid: crumbTid});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(result.output.tabs[0].form_tid, 'MF;TF-1;PackageListForm');
  assert.deepEqual(result.output.tabs[0].navigation_path, [{tid: crumbTid, label: 'demo'}]);
});

test('WTAB-52 breadcrumb deduplicates only to a unique open ancestor', async t => {
  for (const target of ['unique ancestor', 'unrelated tab', 'two matching tabs']) {
    await t.test(target, async () => {
      const f = workspaceFixture();
      const addCrumb = (card, label) => f.addElement(card.el.dom, 'button', {
        tid: `${card.el.dom.getAttribute('data-tid')};cnrNaviMode;b.s_${label}`, text: label, ext: {},
      });
      const deduplicates = target === 'unique ancestor';
      addCrumb(f.card, target === 'unrelated tab' ? 'Другая подмодель' : 'Подмодель');
      if (target === 'unrelated tab') f.controller.Node.data.node = {ParentNode: f.pkg};
      const child = f.addTab('-2', 'Дочерняя подмодель', 'workflow', {ParentNode: f.workflow});
      addCrumb(child, 'Сценарий');
      const crumb = addCrumb(child, 'Подмодель');
      addCrumb(child, 'Дочерняя подмодель');
      if (target === 'two matching tabs') {
        const duplicate = f.addTab('-3', 'Подмодель', 'workflow', f.workflow);
        addCrumb(duplicate, 'Сценарий');
        addCrumb(duplicate, 'Подмодель');
      }
      f.activate(child);
      crumb.click = () => {
        f.activate(f.card);
        if (deduplicates) {
          f.globals.setTimeout = resume => {
            removeWorkspaceTab(f, child);
            queueMicrotask(resume);
          };
        } else {
          removeWorkspaceTab(f, child);
          f.globals.setTimeout = () => assert.fail('Unexpected wait after the child tab closed');
        }
      };

      const result = await workspaceTransition(f, 'breadcrumb', {crumb_tid: crumb.getAttribute('data-tid')});
      assert.equal(result.effect_possible, true);
      if (deduplicates) {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.active_tab_tid, scenarioTid);
        assert.deepEqual(result.output.tabs.map(tab => tab.tab_tid), [scenarioTid]);
      } else {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, 'WORKSPACE_HISTORY_SCOPE_CHANGED');
      }
    });
  }
});

test('history and breadcrumbs wait for ModelForm to remount in the same card', async t => {
  for (const action of ['back', 'forward', 'breadcrumb']) {
    for (const masked of [true, false]) {
      await t.test(action + (masked ? ' / masked' : ' / unmasked'), async () => {
        const f = workspaceFixture();
        f.addTab('', 'Начало', 'homepage');
        const card = f.card.el.dom;
        const original = cardForm(f.card);
        const child = card.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
        child.remove();
        const crumbTid = 'MF;TF-1;cnrNaviMode;b.s_demo';
        const crumb = f.addElement(card, 'button', {tid: crumbTid, text: 'demo', ext: {}});
        card.appendChild(child);
        const nav = f.addElement(card, 'div', {tid: 'MF;TF-1;NavigationBar', ext: {}});
        const button = action === 'breadcrumb' ? crumb
          : f.addElement(nav, 'button', {tid: 'MF;TF-1;' + action, ext: {}});
        let clicks = 0;
        let polls = 0;
        button.click = () => {
          clicks++;
          original.remove();
          if (masked) card.classList.add('bg-mask-message');
          f.globals.setTimeout = resume => {
            if (++polls === 1) {
              const remounted = f.addElement(card, 'div', {tid: 'MF;TF-1;ModelForm', className: 'bg-mask-message'});
              f.controller.FController.FView.el.dom = remounted;
              f.controller.Node.data.node = f.pkg;
              child.remove();
              card.classList.remove('bg-mask-message');
            } else {
              assert.equal(polls, 2);
              cardForm(f.card).classList.remove('bg-mask-message');
            }
            queueMicrotask(resume);
          };
        };
        const result = await workspaceTransition(f, action === 'breadcrumb' ? action : 'history',
          action === 'breadcrumb' ? {crumb_tid: crumbTid} : {direction: action});
        assert.equal(result.status, masked ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result.error));
        assert.equal(clicks, 1);
        assert.equal(polls, masked ? 2 : 0);
        if (masked) {
          assert.equal(result.output.active_tab_tid, scenarioTid);
          assert.equal(result.output.tabs[0].form_tid, 'MF;TF-1;ModelForm');
          assert.deepEqual(result.output.tabs[0].navigation_path, [{tid: crumbTid, label: 'demo'}]);
        } else assert.equal(result.error.code, 'WORKSPACE_HISTORY_SCOPE_CHANGED');
      });
    }
  }
});

test('history reports missing and disabled native controls before a gesture', async t => {
  for (const direction of ['back', 'forward']) {
    for (const state of ['missing', 'disabled', 'isDisabled']) {
      await t.test(direction + ' / ' + state, async () => {
        const f = workspaceFixture();
        const nav = f.addElement(f.card.el.dom, 'div', {tid: 'MF;TF-1;NavigationBar', ext: {}});
        if (state !== 'missing') {
          const button = f.addElement(nav, 'button', {
            tid: 'MF;TF-1;' + direction, ext: state === 'disabled' ? {disabled: true} : {isDisabled: () => true},
          });
          button.click = () => assert.fail('A disabled history control must not be clicked');
        }
        const result = await workspaceTransition(f, 'history', {direction});
        assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
        assert.equal(result.error.code, 'WORKSPACE_HISTORY_UNAVAILABLE');
      });
    }
  }
});

test('history does not confirm navigation when only the ModelForm element changes', async () => {
  const f = workspaceFixture();
  const card = f.card.el.dom;
  const nav = f.addElement(card, 'div', {tid: 'MF;TF-1;NavigationBar', ext: {}});
  const button = f.addElement(nav, 'button', {tid: 'MF;TF-1;back', ext: {}});
  button.click = () => {
    cardForm(f.card).remove();
    f.controller.FController.FView.el.dom = f.addElement(card, 'div', {tid: 'MF;TF-1;ModelForm'});
  };
  const result = await workspaceTransition(f, 'history', {direction: 'back'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WORKSPACE_HISTORY_UNCONFIRMED');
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

test('Ctrl+Backspace waits for the existing parent to remount with its breadcrumb', async t => {
  for (const foreign of [false, true]) {
    await t.test(foreign ? 'unrelated workflow' : 'same parent card', async () => {
      const f = workspaceFixture();
      const parent = f.addTab('-2', 'Подмодель', 'workflow', f.workflow);
      const child = Object.assign(new f.globals.bg.app.WorkFlowTreeNode(), {ParentNode: {ParentNode: f.workflow}});
      f.controller.Node.data.node = child;
      Object.assign(f.prepReceipt, {nodeTargetWorkflowNode: child, navigationParentWorkflow: f.workflow});
      const diagram = f.addElement(f.card.el.dom, 'div', {tid: 'MF;TF-1;ModelForm;cmpDiagram'});
      f.controller.FController.FDiagram = {FmxGraph: {container: diagram}};
      diagram.focus = () => { f.document.activeElement = diagram; };
      const addCrumb = label => f.addElement(parent.el.dom, 'span', {
        tid: 'MF;TF-2;cnrNaviMode;b.s_' + label, text: label,
      });
      const crumb = addCrumb('Сценарий');
      let presses = 0;
      let polls = 0;
      diagram.dispatchEvent = event => {
        assert.equal(event.key, 'Backspace');
        assert.equal(event.ctrlKey, true);
        presses++;
        crumb.remove();
        cardForm(parent).remove();
        parent.el.dom.classList.add('bg-mask-message');
        if (foreign) parent.Controller.Node.data.node = {ParentNode: f.pkg};
        f.activate(parent);
        f.globals.setTimeout = resume => {
          polls++;
          parent.Controller.FController.FView.el.dom = f.addElement(parent.el.dom, 'div', {tid: 'MF;TF-2;ModelForm'});
          addCrumb('Сценарий');
          addCrumb('Подмодель');
          parent.el.dom.classList.remove('bg-mask-message');
          queueMicrotask(resume);
        };
      };
      const result = await workspaceTransition(f, 'return_parent');
      assert.equal(result.status, foreign ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(presses, 1);
      assert.equal(polls, foreign ? 0 : 1);
      if (foreign) assert.equal(result.error.code, 'WORKSPACE_PARENT_SCOPE_CHANGED');
      else {
        const active = result.output.tabs.find(tab => tab.active);
        assert.equal(active.tab_tid, barTid + ';tb-2');
        assert.deepEqual(active.navigation_path.map(crumb => crumb.label), ['Сценарий', 'Подмодель']);
        assert.ok(result.output.tabs.some(tab => tab.tab_tid === scenarioTid));
      }
    });
  }
});

test('Ctrl+Backspace waits for the parent binding on the same new card', async () => {
  const f = workspaceFixture();
  const child = Object.assign(new f.globals.bg.app.WorkFlowTreeNode(), {ParentNode: {ParentNode: f.workflow}});
  f.controller.Node.data.node = child;
  Object.assign(f.prepReceipt, {nodeTargetWorkflowNode: child, navigationParentWorkflow: f.workflow});
  const diagram = f.addElement(f.card.el.dom, 'div', {tid: 'MF;TF-1;ModelForm;cmpDiagram'});
  f.controller.FController.FDiagram = {FmxGraph: {container: diagram}};
  diagram.focus = () => { f.document.activeElement = diagram; };
  let presses = 0;
  diagram.dispatchEvent = event => {
    assert.equal(event.key, 'Backspace');
    assert.equal(event.ctrlKey, true);
    presses++;
    const pending = f.addTab('-2', 'Сценарий', 'workflow', null, 'ModelForm');
    f.activate(pending);
    f.globals.setTimeout = resume => {
      pending.Controller.Node.data.node = f.workflow;
      queueMicrotask(resume);
    };
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe'});
  const result = await run({command: 'return_parent', operation_id: 'parent', observation_id: before.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(presses, 1);
  assert.equal((await run({command: 'inspect', operation_id: 'fresh'})).output.active_tab_tid, barTid + ';tb-2');
});

test('Ctrl+Backspace accepts a new submodel card only for an ancestor of the active node', async t => {
  for (const foreign of [false, true]) {
    await t.test(foreign ? 'unrelated submodel' : 'ancestor submodel', async () => {
      const f = workspaceFixture();
      class ModelGenericNodeTreeNode {}
      const submodel = Object.assign(new ModelGenericNodeTreeNode(), {ParentNode: f.workflow});
      const child = Object.assign(new f.globals.bg.app.WorkFlowTreeNode(), {ParentNode: submodel});
      f.controller.Node.data.node = child;
      Object.assign(f.prepReceipt, {nodeTargetWorkflowNode: child, navigationParentWorkflow: f.workflow});
      const diagram = f.addElement(cardForm(f.card), 'div', {tid: 'MF;TF-1;ModelForm;cmpDiagram'});
      f.controller.FController.FDiagram = {FmxGraph: {container: diagram}};
      diagram.focus = () => { f.document.activeElement = diagram; };
      let presses = 0;
      diagram.dispatchEvent = event => {
        assert.equal(event.key, 'Backspace');
        assert.equal(event.ctrlKey, true);
        presses++;
        const node = foreign ? Object.assign(new ModelGenericNodeTreeNode(), {ParentNode: f.workflow}) : submodel;
        f.activate(f.addTab('-3', 'Подмодель', null, node));
      };
      const result = await workspaceTransition(f, 'return_parent');
      assert.equal(result.status, foreign ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(presses, 1);
      if (foreign) assert.equal(result.error.code, 'WORKSPACE_PARENT_SCOPE_CHANGED');
      else {
        const active = result.output.tabs.find(tab => tab.active);
        assert.equal(active.tab_tid, barTid + ';tb-3');
        assert.equal(active.icon, null);
      }
    });
  }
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

test('cancelling the Home create and open pickers with either modifier preserves the exact Home card', async () => {
  for (const dialog of ['create', 'open']) {
    for (const modifier of ['plain', 'ctrl']) {
      const f = workspaceFixture();
      const home = f.addTab('', 'Начало', 'homepage');
      f.activate(home);
      const opening = dialog === 'open';
      const root = home.Controller.FController.FView.el.dom;
      const button = opening ? 'btnOpenPackage' : 'btnCreatePackage';
      const control = f.addElement(root, 'button', {tid: 'MF;TF;HomePage;' + button, ext: {}});
      let cancelled = false;
      const launch = () => {
        root.classList.add('bg-mask-message');
        const mask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
        const tid = opening ? 'OpenDialogForm' : 'SaveDialogForm';
        const picker = f.addElement(f.document.body, 'div', {
          tid, className: 'x-window', ext: {modal: true, $className: 'bg.filedialog.view.OpenDialogForm'},
        });
        f.WindowManager.front = f.globals.Ext.getCmp(picker.id);
        f.WindowManager.mask = {dom: mask};
        if (!opening) {
          f.addElement(picker, 'button', {tid: tid + ';btnOpen', text: 'Сохранить', ext: {disabled: true}});
        }
        const cancel = f.addElement(picker, 'button', {tid: tid + ';btnCancel', text: 'Отмена', ext: {}});
        cancel.click = () => {
          assert.equal(root.classList.contains('bg-mask-message'), true);
          picker.remove();
          mask.remove();
          root.classList.remove('bg-mask-message');
          cancelled = true;
        };
      };
      control.click = () => {
        assert.equal(modifier, 'plain');
        launch();
      };
      control.dispatchEvent = event => {
        assert.equal(event.type, 'click');
        assert.equal(event.ctrlKey, true);
        assert.equal(modifier, 'ctrl');
        launch();
      };
      const before = await invoke(f, 'inspect');
      const result = await invoke(f, 'home_dialog_cancel', {observation_id: before.output.observation_id, dialog, modifier});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(cancelled, true);
      assert.deepEqual(result.output.tabs, before.output.tabs);
      assert.deepEqual(result.output.packages, before.output.packages);
    }
  }
});

test('Home picker only ignores its own HomePage mask behind the verified dialog', async t => {
  for (const reason of ['stuck Home mask', 'internal mask', 'foreign dialog', 'other front window', 'missing backdrop']) {
    await t.test(reason, async () => {
      const f = workspaceFixture();
      const home = f.addTab('', 'Начало', 'homepage');
      f.activate(home);
      const root = cardForm(home);
      const open = f.addElement(root, 'button', {tid: 'MF;TF;HomePage;btnCreatePackage', ext: {}});
      const gestures = [];
      open.click = () => {
        gestures.push('open');
        root.classList.add('bg-mask-message');
        const dialog = f.addElement(f.document.body, 'div', {tid: 'SaveDialogForm', className: 'x-window', ext: {
          modal: true, $className: 'bg.filedialog.view.OpenDialogForm',
        }});
        f.WindowManager.front = f.globals.Ext.getCmp(dialog.id);
        const mask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
        f.WindowManager.mask = {dom: mask};
        const save = f.addElement(dialog, 'button', {tid: 'SaveDialogForm;btnOpen', text: 'Сохранить', ext: {}});
        save.click = () => assert.fail('Cancelling must never choose Save');
        const cancel = f.addElement(dialog, 'button', {tid: 'SaveDialogForm;btnCancel', text: 'Отмена', ext: {}});
        cancel.click = () => {
          gestures.push('cancel');
          dialog.remove();
          mask.remove();
          if (reason !== 'stuck Home mask') root.classList.remove('bg-mask-message');
        };
        if (reason === 'internal mask') f.addElement(dialog, 'div', {className: 'bg-mask-message'});
        if (reason === 'foreign dialog') f.showErrorDialog();
        if (reason === 'other front window') f.WindowManager.front = {};
        if (reason === 'missing backdrop') mask.remove();
      };
      const result = await workspaceTransition(f, 'home_dialog_cancel', {dialog: 'create', modifier: 'plain'});
      assert.equal(result.status, 'AMBIGUOUS');
      const stuck = reason === 'stuck Home mask';
      assert.equal(result.error.code, stuck ? 'WORKSPACE_HOME_CANCEL_UNCONFIRMED' : 'WORKSPACE_HOME_PICKER_SCOPE_CHANGED');
      assert.deepEqual(gestures, stuck ? ['open', 'cancel'] : ['open']);
    });
  }
});

test('Ctrl-create from Home opens a new unsaved scenario while keeping the original Home in the background', async t => {
  for (const [name, placeMask, waits] of [
    ['clean', () => null, false],
    ['confirmed ModelForm', (_f, _home, target) => cardForm(target), true],
    ['foreign card', f => f.card.el.dom, false],
    ['loading ModelForm', (_f, _home, target) => target.el.dom, true],
    ['sibling cards', (_f, home, target) => {
      home.el.dom.style.display = '';
      home.el.dom.classList.add('bg-mask-message');
      return target.el.dom;
    }, false],
  ]) {
    await t.test(name, async () => {
      const f = workspaceFixture();
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      root.appendChild(f.workspace.el.dom);
      const home = f.addTab('', 'Начало', 'homepage');
      f.activate(home);
      const control = f.addElement(cardForm(home), 'button', {
        tid: 'MF;TF;HomePage;btnCreateUnsavedPackage', ext: {},
      });
      let clicks = 0;
      let polls = 0;
      control.dispatchEvent = event => {
        clicks++;
        assert.equal(event.ctrlKey, true);
        const draft = Object.assign(new f.globals.bg.app.PackageTreeNode(), {PackageName: 'Package1', ReadOnly: false});
        f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, draft][index]};
        const target = f.addTab('-3', 'Сценарий', 'workflow', {ParentNode: draft});
        f.activate(target);
        const form = cardForm(target);
        if (name === 'loading ModelForm') form.remove();
        if (name === 'foreign card') f.card.el.dom.style.display = '';
        const mask = placeMask(f, home, target);
        mask?.classList.add('bg-mask-message');
        f.globals.setTimeout = resume => {
          polls++;
          assert.equal(clicks, 1);
          mask?.classList.remove('bg-mask-message');
          home.el.dom.classList.remove('bg-mask-message');
          if (name === 'loading ModelForm') target.el.dom.appendChild(form);
          queueMicrotask(resume);
        };
      };
      const result = await workspaceTransition(f, 'home_create_draft', {modifier: 'ctrl'});
      assert.equal(clicks, 1);
      if (name !== 'clean' && !waits) {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
        assert.equal(polls, 0);
        return;
      }
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(polls, waits ? 1 : 0);
      assert.equal(result.output.blocked, false);
      assert.equal(result.output.active_tab_tid, barTid + ';tb-3');
      assert.equal(result.output.tabs.find(tab => tab.active).form_tid, 'MF;TF-3;ModelForm');
      assert.equal(result.output.tabs.find(tab => tab.card_tid === 'MF;TF').active, false);
      assert.deepEqual(result.output.packages[1], {name: 'Package1', path: null, read_only: false});
      assert.equal(result.output.package_saved, false);
    });
  }
});

function recentFixture(f = workspaceFixture(), suffix = '', paths = ['/analyst/demo.lgp', '/analyst/copy.lgp']) {
  const home = f.addTab(suffix, 'Начало', 'homepage');
  f.activate(home);
  const recent = paths.map((path, index) => ({data: {
    id: 'recent-' + index, UserName: 'analyst', Favorite: false, PackageName: 'demo',
    FilePath: path, OpenDate: '2026-01-01T10:00:00Z',
  }}));
  const store = {
    isLoaded: () => true, isLoading: () => false,
    getCount: () => recent.length, getTotalCount: () => recent.length, getData: () => ({items: recent}),
  };
  const chainedStore = {...store, $className: 'Ext.data.ChainedStore', getSource: () => store, getRange: () => recent};
  const root = home.Controller.FController.FView.el.dom;
  const formTid = root.getAttribute('data-tid');
  const grid = f.addElement(root, 'div', {tid: formTid + ';grdRecentPackages', ext: {
    $className: 'Ext.grid.Panel',
    getStore: () => chainedStore,
    getView: () => view,
    getSelectionModel: () => ({getSelection: () => selected}),
  }});
  const rows = new Map(recent.map((record, index) => {
    const row = f.addElement(grid, 'table');
    const cell = f.addElement(row, 'td', {tid: formTid + ';colPackageName_' + index,
      text: record.data.PackageName, attrs: {'data-qtip': record.data.FilePath}});
    cell.rect = {x: 400, y: 170 + index * 30, width: 100, height: 20};
    return [record, {row, cell}];
  }));
  const view = {
    getNode: record => rows.get(record)?.row,
    getRecord: row => recent.find(record => rows.get(record).row === row),
  };
  let selected = [];
  const file = {Size: 1024, Time: new Date('2026-01-01T10:00:00Z')};
  const files = {FileExists: async () => true, GetFileInfo: async () => file,
    OpenFile: async () => ({ReadBuffer: async bytes => bytes.fill(7)}),
  };
  f.globals.bg.TBGFileOpenMode = {fomRead: 0};
  f.globals.bg.TBGShareFileMode = {sfmShareDenyWrite: 1};
  f.prepReceipt.stepSession.nativeSession.get_FileStorage = async () => files;
  f.globals.ReleaseObject = async () => {};
  f.workspaceContext.getStorageBinding = () => ({
    document_id: 'doc-1', session_id: f.workspaceContext.studioWorkspace.metadata.sessionId,
    origin: f.globals.location.origin, loginom_account: 'analyst', loginom_build: '7.4.2',
    directories: {packages: '/analyst', inputs: '/analyst/input', exports: '/analyst/output'},
  });
  return {...f, home, recent, rows, files, store, chainedStore, select: record => { selected = [record]; }};
}

test('Home preserves other blockers and protects recent cleanup', async t => {
  const cases = [
    ['mask at another column', f => addRecentCleanMask(f, f.home, 'colPackageName'), false],
    ['additional workspace mask', f => f.addElement(f.document.body, 'div', {className: 'x-mask'}), true],
    ['additional dialog', f => f.addElement(f.document.body, 'div', {className: 'x-message-box'}), true],
    ['additional menu', f => f.addElement(f.document.body, 'div', {className: 'x-menu'}), true],
    ['recent store loading', f => { f.chainedStore.isLoading = () => true; }, true],
    ['recent source loading', f => { f.store.isLoading = () => true; }, true],
  ];
  for (const [name, block, localMask] of cases) {
    await t.test(name, async () => {
      const f = recentFixture();
      if (localMask) addRecentCleanMask(f, f.home);
      block(f);
      const before = await invoke(f, 'inspect');
      assert.equal(before.output.blocked, true);
      const selected = await invoke(f, 'select', {observation_id: before.output.observation_id, tab_tid: scenarioTid});
      assert.equal(selected.status, 'NOT_APPLIED');
      assert.equal(selected.error.code, 'WORKSPACE_UI_BLOCKED');
      assert.equal(f.workspace.getActiveTab(), f.home);
    });
  }
  const f = recentFixture();
  addRecentCleanMask(f, f.home);
  const observed = await invoke(f, 'inspect');
  assert.equal(observed.output.blocked, false);
  const removed = await invoke(f, 'recent_remove', {
    observation_id: observed.output.observation_id, package_path: f.recent[0].data.FilePath, row_id: 'recent-0',
  });
  assert.equal(removed.status, 'NOT_APPLIED');
  assert.equal(removed.error.code, 'WORKSPACE_UI_BLOCKED');
  assert.equal(f.recent.length, 2);
});

test('Ctrl-open a recent package reuses the already open scenario by exact path and keeps Home', async () => {
  const f = recentFixture();
  f.rows.get(f.recent[0]).cell.dispatchEvent = event => {
    assert.equal(event.ctrlKey, true);
    f.activate(f.card);
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'recent_open', {
    observation_id: before.output.observation_id, modifier: 'ctrl',
    package_path: '/analyst/demo.lgp', row_id: 'recent-0',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(result.output.tabs.find(tab => tab.card_tid === 'MF;TF').active, false);
  assert.equal(result.output.packages.length, 1);
  assert.equal(result.output.tabs.length, 2);
});

function addRecentScenario(f, path) {
  const pkg = Object.assign(new f.globals.bg.app.PackageTreeNode(), {
    PackageName: 'copy', PackageFileName: path, ReadOnly: false,
  });
  f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, pkg][index]};
  return f.addTab('-3', 'Сценарий', 'workflow', {ParentNode: pkg});
}

test('recent open waits for the exact active ModelForm and allows a fresh inspect', async t => {
  for (const [modifier, reuse] of [['plain', false], ['ctrl', false], ['ctrl', true]]) {
    await t.test(modifier + (reuse ? ' existing scenario' : ' new scenario'), async () => {
      const f = recentFixture();
      const record = f.recent[reuse ? 0 : 1];
      const {id, FilePath: path} = record.data;
      const {cell} = f.rows.get(record);
      let clicks = 0;
      let polls = 0;
      const open = () => {
        clicks++;
        const homeForm = cardForm(f.home);
        homeForm.classList.add('bg-mask-message');
        let card = reuse ? f.card : null;
        f.globals.setTimeout = resume => {
          polls++;
          if (polls === 1) card ??= addRecentScenario(f, path);
          if (polls === 2) {
            homeForm.classList.remove('bg-mask-message');
            if (modifier === 'plain') removeWorkspaceTab(f, f.home);
            f.activate(card);
            cardForm(card).classList.add('bg-mask-message');
          }
          if (polls === 3) cardForm(card).classList.remove('bg-mask-message');
          queueMicrotask(resume);
        };
      };
      cell.click = () => {
        assert.equal(modifier, 'plain');
        open();
      };
      cell.dispatchEvent = event => {
        assert.equal(modifier, 'ctrl');
        assert.equal(event.ctrlKey, true);
        open();
      };

      const run = workspaceRuntime(f);
      const before = await run({command: 'inspect', operation_id: 'before'});
      const request = {command: 'recent_open', operation_id: 'open', observation_id: before.output.observation_id,
        modifier, package_path: path, row_id: id};
      const opened = await run(request);
      assert.equal(opened.status, 'SUCCEEDED', JSON.stringify(opened.error));
      assert.equal(opened.output.active_tab_tid, reuse ? scenarioTid : barTid + ';tb-3');
      assert.equal(opened.output.tabs.find(tab => tab.active).package_path, path);
      assert.equal(opened.output.tabs.some(tab => tab.form_tid.endsWith(';HomePage')), modifier === 'ctrl');
      assert.equal(opened.output.blocked, false);
      assert.equal(opened.output.package_saved, false);
      assert.deepEqual(await run(request), opened);
      const after = await run({command: 'inspect', operation_id: 'after'});
      assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after.error));
      assert.deepEqual(after.output.tabs, opened.output.tabs);
      assert.deepEqual(after.output.packages, opened.output.packages);
      assert.deepEqual({clicks, polls}, {clicks: 1, polls: 3});
    });
  }
});

test('recent open refuses foreign blockers and changes to a masked ModelForm transition', async t => {
  const cases = [
    ['foreign mask', (f, card, form) => {
      form.classList.remove('bg-mask-message');
      f.addElement(form, 'div', {className: 'bg-mask-message'});
    }],
    ['foreign dialog', f => f.showErrorDialog()],
    ['foreign menu', f => f.addElement(f.document.body, 'div', {className: 'x-menu'})],
    ['wrong active scenario', f => {
      f.activate(f.card);
      f.controller.FController.FView.el.dom.classList.add('bg-mask-message');
    }],
    ['wrong package path', (f, card) => { card.Controller.Node.data.node.ParentNode.PackageFileName = '/analyst/other.lgp'; }],
    ['changed neighbor', f => f.addTab('-4', 'О программе', 'about', null, 'About')],
    ['changed route', f => { f.globals.location.hash = '#packages/./unrelated.lgp'; }],
    ['replacement form', (f, card, form) => {
      form.remove();
      card.Controller.FController.FView.el.dom = f.addElement(card.el.dom, 'div', {tid: 'MF;TF-3;ModelForm'});
    }, true],
    ['replacement owner', (f, card, form) => {
      const current = card.Controller.Node.data.node;
      card.Controller.Node.data.node = {ParentNode: current.ParentNode};
      form.classList.remove('bg-mask-message');
    }, true],
    ['replacement card', (f, card) => {
      card.tab.el.dom.remove();
      card.el.dom.remove();
      f.items.pop();
      f.activate(f.addTab('-3', 'Сценарий', 'workflow', card.Controller.Node.data.node));
    }, true],
    ['persistent mask'],
  ];
  for (const [name, change, afterPoll] of cases) {
    await t.test(name, async () => {
      const f = recentFixture();
      const record = f.recent[1];
      const {id, FilePath: path} = record.data;
      let clicks = 0;
      let polls = 0;
      let browserTime = Date.now();
      f.globals.Date = class extends Date { static now() { return browserTime; } };
      f.rows.get(record).cell.dispatchEvent = event => {
        assert.equal(event.ctrlKey, true);
        clicks++;
        const card = addRecentScenario(f, path);
        const form = card.Controller.FController.FView.el.dom;
        f.activate(card);
        form.classList.add('bg-mask-message');
        if (!afterPoll) change?.(f, card, form);
        f.globals.setTimeout = (resume, delay) => {
          polls++;
          browserTime += delay;
          if (afterPoll) change(f, card, form);
          queueMicrotask(resume);
        };
      };
      const before = await invoke(f, 'inspect');
      assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
      const opened = await invoke(f, 'recent_open', {modifier: 'ctrl', observation_id: before.output.observation_id,
        package_path: path, row_id: id});
      assert.equal(opened.status, 'AMBIGUOUS');
      assert.equal(opened.cleanup_complete, false);
      assert.equal(opened.error.code, change ? 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED' : 'WORKSPACE_HOME_OPEN_UNCONFIRMED');
      assert.equal(clicks, 1);
      if (change) assert.equal(polls, afterPoll ? 1 : 0);
      else assert.ok(polls > 1);
    });
  }
});

test('Home opens About through its own menu while its cleanup column stays masked', async () => {
  const f = recentFixture();
  addRecentCleanMask(f, f.home);
  const avatar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
  let clicked = 0;
  avatar.click = () => {
    const menu = f.addElement(f.document.body, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
    const about = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnAbout', text: 'О программе', ext: {}});
    about.click = () => {
      clicked++;
      menu.remove();
      f.activate(f.addTab('-3', 'О программе', 'about', null, 'About'));
    };
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'about', {observation_id: before.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, barTid + ';tb-3');
  assert.equal(clicked, 1);
});

test('Home opens a recent package through its own context menu while the cleanup column stays masked', async () => {
  const f = recentFixture();
  addRecentCleanMask(f, f.home);
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  const record = f.recent[0];
  let opened = 0;
  f.rows.get(record).cell.dispatchEvent = event => {
    assert.equal(event.type, 'contextmenu');
    f.select(record);
    const menu = f.addElement(f.document.body, 'div', {tid: 'mnRecentPackages', className: 'x-menu'});
    const open = f.addElement(menu, 'div', {tid: 'mnRecentPackages;mniOpen', ext: {}});
    root.classList.add('bg-mask-message');
    f.globals.setTimeout = resume => {
      root.classList.remove('bg-mask-message');
      queueMicrotask(resume);
    };
    open.click = () => {
      assert.equal(root.classList.contains('bg-mask-message'), false);
      opened++;
      root.classList.add('bg-mask-message');
      f.globals.setTimeout = resume => {
        root.classList.remove('bg-mask-message');
        menu.remove();
        queueMicrotask(resume);
      };
      f.home.tab.el.dom.remove();
      f.home.el.dom.remove();
      f.items.splice(f.items.indexOf(f.home.tab), 1);
      f.activate(f.card);
    };
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'recent_open', {
    observation_id: before.output.observation_id, package_path: record.data.FilePath, row_id: 'recent-0', modifier: 'context',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(opened, 1);
});

test('remove one recent record through its owned menu and preserve its file and the other record', async () => {
  const f = recentFixture();
  const record = f.recent[0];
  const checked = [];
  const fileInfo = f.files.GetFileInfo;
  f.files.GetFileInfo = async path => {
    checked.push(path);
    return fileInfo(path);
  };
  f.rows.get(record).cell.dispatchEvent = event => {
    assert.equal(event.type, 'contextmenu');
    f.select(record);
    const menu = f.addElement(f.document.body, 'div', {tid: 'mnRecentPackages', className: 'x-menu', ext: {}});
    const remove = f.addElement(menu, 'button', {tid: 'mnRecentPackages;mniRemoveRecord', ext: {}});
    remove.click = () => {
      f.recent.splice(0, 1);
      f.rows.get(record).row.remove();
      f.rows.delete(record);
      menu.remove();
    };
  };
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'recent_remove', {
    observation_id: before.output.observation_id, package_path: '/analyst/demo.lgp', row_id: 'recent-0',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.recent, before.output.recent.slice(1));
  assert.deepEqual(result.output.tabs, before.output.tabs);
  assert.deepEqual(checked, ['/analyst/demo.lgp', '/analyst/demo.lgp']);
  assert.equal(result.output.file_unchanged, true);
});

async function checkHomePickerOpen(modifier, foreignMask = false) {
  const f = recentFixture();
  addRecentCleanMask(f, f.home);
  const mainRoot = f.addElement(f.document.body, 'div', {tid: 'MF'});
  const root = f.home.Controller.FController.FView.el.dom;
  const openButton = f.addElement(root, 'button', {tid: 'MF;TF;HomePage;btnOpenPackage', ext: {}});
  const path = '/analyst/copy.lgp';
  const gestures = {picker: 0, open: 0};
  let pickerPolls = 0;
  let formPolls = 0;
  const launch = () => {
    gestures.picker++;
    root.classList.add('bg-mask-message');
    const mask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
    const picker = f.addElement(f.document.body, 'div', {
      tid: 'OpenDialogForm', className: 'x-window', ext: {
        modal: true, $className: 'bg.filedialog.view.OpenDialogForm',
      },
    });
    f.WindowManager.front = f.globals.Ext.getCmp(picker.id);
    f.WindowManager.mask = {dom: mask};
    let field;
    const fieldHost = f.addElement(picker, 'div', {tid: 'OpenDialogForm;edtFileName', ext: {
      setValue: value => {
        field.value = value;
        mainRoot.classList.add('bg-mask-message');
        f.globals.setTimeout = resume => {
          pickerPolls++;
          assert.deepEqual(gestures, {picker: 1, open: 0});
          mainRoot.classList.remove('bg-mask-message');
          queueMicrotask(resume);
        };
      },
      getValue: () => field.value,
    }});
    field = f.addElement(fieldHost, 'input');
    const open = f.addElement(picker, 'button', {tid: 'OpenDialogForm;btnOpen', text: 'Открыть', ext: {}});
    open.click = () => {
      gestures.open++;
      assert.equal(field.value, path);
      assert.equal(root.classList.contains('bg-mask-message'), true);
      root.classList.remove('bg-mask-message');
      assert.equal(mainRoot.classList.contains('bg-mask-message'), false);
      const pkg = Object.assign(new f.globals.bg.app.PackageTreeNode(), {
        PackageName: 'copy', PackageFileName: path, ReadOnly: false,
      });
      f.main.FMapTree.PackageNodes = {Count: 2, Items: index => [f.pkg, pkg][index]};
      const target = f.addTab('-3', 'Сценарий', 'workflow', {ParentNode: pkg});
      const form = cardForm(target);
      form.remove();
      f.activate(target);
      const loadingMask = foreignMask ? f.addElement(target.el.dom, 'div') : target.el.dom;
      loadingMask.classList.add('bg-mask-message');
      f.globals.setTimeout = resume => {
        assert.deepEqual(gestures, {picker: 1, open: 1});
        if (++formPolls === 1) {
          loadingMask.classList.remove('bg-mask-message');
          if (modifier === 'plain') removeWorkspaceTab(f, f.home);
          picker.remove();
          mask.remove();
          target.el.dom.appendChild(form);
          form.classList.add('bg-mask-message');
        } else {
          assert.equal(formPolls, 2);
          form.classList.remove('bg-mask-message');
        }
        queueMicrotask(resume);
      };
    };
  };
  openButton.click = () => {
    assert.equal(modifier, 'plain');
    launch();
  };
  openButton.dispatchEvent = event => {
    assert.equal(modifier, 'ctrl');
    assert.equal(event.type, 'click');
    assert.equal(event.ctrlKey, true);
    launch();
  };
  const observed = await invoke(f, 'inspect');
  const result = await invoke(f, 'home_open_file', {
    observation_id: observed.output.observation_id, modifier, package_path: path,
  });
  assert.deepEqual(gestures, {picker: 1, open: 1});
  assert.equal(pickerPolls, 1);
  if (foreignMask) {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
    assert.equal(formPolls, 0);
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(formPolls, 2);
  assert.equal(result.output.blocked, false);
  assert.equal(result.output.tabs.find(tab => tab.active).package_path, path);
  assert.equal(result.output.tabs.some(tab => tab.form_tid.endsWith(';HomePage')), modifier === 'ctrl');
}

test('Home picker opens the exact file and awaits its own ModelForm', async t => {
  await t.test('plain with a loading card mask', () => checkHomePickerOpen('plain'));
  await t.test('ctrl with a loading card mask', () => checkHomePickerOpen('ctrl'));
  await t.test('foreign mask inside loading card', () => checkHomePickerOpen('plain', true));
});

function addPackagesList(f, records, suffix = '-8') {
  const tab = f.addTab(suffix, 'Пакеты', 'packages', null, 'PackagesListForm');
  const root = tab.Controller.FController.FView.el.dom;
  const formTid = root.getAttribute('data-tid');
  const store = {$className: 'Ext.data.Store', isLoading: () => false, isLoaded: () => false,
    getRange: () => records, getCount: () => records.length, getData: () => ({items: records}),
  };
  const rows = new Map();
  const view = {getNode: record => rows.get(record), getRecord: row => records.find(record => rows.get(record) === row)};
  let selected = [];
  const selection = {getSelection: () => selected, select: record => { selected = [record]; }};
  const grid = f.addElement(root, 'div', {tid: formTid + ';grdPackagesList', ext: {
    $className: 'Ext.grid.Panel', getStore: () => store, getView: () => view, getSelectionModel: () => selection,
  }});
  for (const [index, record] of records.entries()) {
    const row = f.addElement(grid, 'table');
    const cell = f.addElement(row, 'td', {tid: formTid + ';colName_' + index, text: record.data.Name});
    cell.rect = {x: 400, y: 170 + index * 30, width: 100, height: 20};
    rows.set(record, row);
  }
  for (const name of ['btnCreate', 'btnOpen', 'btnAutoSave', 'btnSave', 'btnSaveAll', 'btnEdit', 'btnClose', 'btnCloseAll']) {
    f.addElement(root, 'button', {tid: formTid + ';' + name,
      ext: {disabled: !['btnCreate', 'btnOpen', 'btnAutoSave'].includes(name)}});
  }
  return {tab, grid, rows, selection};
}

test('Packages reports the empty grid, no selection and the actual available commands', async () => {
  const f = workspaceFixture();
  f.main.FMapTree.PackageNodes = {Count: 0, Items: () => null};
  const originalIndex = f.items.indexOf(f.card.tab);
  f.items.splice(originalIndex, 1);
  f.tab.remove();
  f.card.el.dom.remove();
  const {tab} = addPackagesList(f, []);
  f.activate(tab);
  const page = {evaluate: async code => structuredClone(await runInNewContext(code, f.globals))};
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()}, ...f.workspaceContext,
    execute: code => runInNewContext(code)(page),
  });
  const result = await runtime.runStudioOp(findStudioOp('dock_workspace_tabs'), {
    command: 'inspect', operation_id: 'empty-packages', document_id: 'doc-1', workflow_id: 'wf-1',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.package_list.rows, []);
  assert.deepEqual(result.output.package_list.selected_ids, []);
  assert.equal(result.output.package_list.controls.btnOpen, true);
  assert.equal(result.output.package_list.controls.btnAutoSave, true);
  assert.equal(result.output.package_list.controls.btnSave, false);
  assert.equal(result.output.package_list.controls.btnClose, false);
});

test('double-clicking a Packages row activates its native owner and retains the list card and selection', async () => {
  const f = workspaceFixture();
  const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp',
    Version: '1.0.0', Locale: 'ru-RU', Published: false, PackageNode: f.pkg}};
  const {tab, rows, selection} = addPackagesList(f, [record]);
  f.activate(tab);
  rows.get(record).querySelectorAll('td')[0].dispatchEvent = event => {
    assert.equal(event.type, 'dblclick');
    assert.equal(selection.getSelection()[0], record);
    f.activate(f.card);
  };
  const observed = await invoke(f, 'inspect');
  const result = await invoke(f, 'package_list_activate', {
    observation_id: observed.output.observation_id, row_id: 'row-1', gesture: 'double_click',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(result.output.tabs.find(entry => entry.card_tid === 'MF;TF-8').active, false);
  assert.equal(selection.getSelection()[0], record);
});

test('Packages accepts in-place activation for plain gestures on the captured card', async t => {
  for (const gesture of ['double_click', 'enter', 'ctrl_enter', 'foreign tab']) {
    await t.test(gesture, async () => {
      const f = workspaceFixture();
      const home = f.addTab('', 'Начало', 'homepage');
      const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
      const {tab, rows} = addPackagesList(f, [record], '-2');
      f.activate(tab);
      const oldForm = cardForm(tab);
      const cell = rows.get(record).querySelectorAll('td')[0];
      cell.focus = () => { f.document.activeElement = cell; };
      let gestures = 0;
      let polls = 0;
      cell.dispatchEvent = event => {
        assert.equal(event.type, gesture === 'double_click' ? 'dblclick' : 'keydown');
        assert.equal(!!event.ctrlKey, gesture === 'ctrl_enter');
        gestures++;
        oldForm.remove();
        tab.el.dom.classList.add('bg-mask-message');
        if (gesture === 'foreign tab') f.activate(home);
        f.globals.setTimeout = resume => {
          polls++;
          const form = f.addElement(tab.el.dom, 'div', {tid: 'MF;TF-2;PackageListForm'});
          tab.Controller.FController.FView.el.dom = form;
          tab.Controller.Node.data.node = f.pkg;
          tab.tab.el.dom.querySelectorAll('.maptree-icon-packages')[0].className = 'maptree-icon-package';
          tab.el.dom.classList.remove('bg-mask-message');
          queueMicrotask(resume);
        };
      };
      const rejected = ['ctrl_enter', 'foreign tab'].includes(gesture);
      const result = await workspaceTransition(f, 'package_list_activate', {
        row_id: 'row-1', gesture: gesture === 'foreign tab' ? 'enter' : gesture,
      });
      assert.equal(result.status, rejected ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(gestures, 1);
      assert.equal(polls, rejected ? 0 : 1);
      if (rejected) assert.equal(result.error.code, 'WORKSPACE_PACKAGE_LIST_CHANGED');
      else {
        const active = result.output.tabs.find(tab => tab.active);
        assert.equal(active.form_tid, 'MF;TF-2;PackageListForm');
        assert.equal(active.package_path, '/analyst/demo.lgp');
        assert.deepEqual(result.output.tabs.map(tab => tab.tab_tid), [scenarioTid, barTid + ';tb', barTid + ';tb-2']);
      }
    });
  }
});

test('plain Packages activation waits for cleared breadcrumbs only under the card mask', async t => {
  for (const gesture of ['double_click', 'enter']) {
    for (const frame of ['masked', 'mask inside card', 'unmasked', 'foreign mask', 'mask clears early',
      'changed icon', 'changed form']) {
      await t.test(gesture + ' / ' + frame, async () => {
        const f = workspaceFixture();
        const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
        const {tab, rows} = addPackagesList(f, [record], '-2');
        const card = tab.el.dom;
        tab.Controller.Node.data.node = {};
        f.activate(tab);
        const crumbs = ['Сервер', 'Пакеты'].map(label => f.addElement(card, 'span', {
          tid: 'MF;TF-2;cnrNaviMode;b.s_' + label, text: label,
        }));
        const cell = rows.get(record).querySelectorAll('td')[0];
        cell.focus = () => { f.document.activeElement = cell; };
        let gestures = 0;
        let polls = 0;
        const mask = frame === 'mask inside card' ? f.addElement(card, 'div')
          : frame === 'foreign mask' ? f.addElement(f.document.body, 'div') : card;
        cell.dispatchEvent = event => {
          assert.equal(event.type, gesture === 'double_click' ? 'dblclick' : 'keydown');
          gestures++;
          crumbs.forEach(crumb => crumb.remove());
          if (frame !== 'unmasked') mask.classList.add('bg-mask-message');
          if (frame === 'changed icon') {
            tab.tab.el.dom.querySelectorAll('.maptree-icon-packages')[0].className = 'maptree-icon-package';
          }
          if (frame === 'changed form') cardForm(tab).setAttribute('data-tid', 'MF;TF-2;PackageForm');
          f.globals.setTimeout = resume => {
            assert.equal(++polls, 1);
            mask.classList.remove('bg-mask-message');
            if (frame !== 'mask clears early') {
              cardForm(tab).remove();
              tab.Controller.FController.FView.el.dom = f.addElement(card, 'div', {tid: 'MF;TF-2;PackageListForm'});
              tab.Controller.Node.data.node = f.pkg;
            }
            queueMicrotask(resume);
          };
        };
        const result = await workspaceTransition(f, 'package_list_activate', {row_id: 'row-1', gesture});
        const succeeds = frame === 'masked' || frame === 'mask inside card';
        assert.equal(result.status, succeeds ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result.error));
        if (succeeds) assert.equal(result.output.tabs.find(tab => tab.active).form_tid, 'MF;TF-2;PackageListForm');
        else assert.equal(result.error.code, 'WORKSPACE_PACKAGE_LIST_CHANGED');
        assert.equal(gestures, 1);
        assert.equal(polls, succeeds || frame === 'mask clears early' ? 1 : 0);
      });
    }
  }
});

test('a Packages row waits for the owner of the same newly activated card', async () => {
  const f = workspaceFixture();
  const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
  const {tab, rows} = addPackagesList(f, [record]);
  f.activate(tab);
  let clicks = 0;
  rows.get(record).querySelectorAll('td')[0].dispatchEvent = event => {
    assert.equal(event.type, 'dblclick');
    clicks++;
    const card = f.addTab('-9', 'demo', 'package', null, 'PackageForm');
    f.activate(card);
    f.globals.setTimeout = resume => {
      card.Controller.Node.data.node = f.pkg;
      queueMicrotask(resume);
    };
  };
  const run = workspaceRuntime(f);
  const observed = await run({command: 'inspect', operation_id: 'observe'});
  const result = await run({command: 'package_list_activate', operation_id: 'activate',
    observation_id: observed.output.observation_id, row_id: 'row-1', gesture: 'double_click'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(clicks, 1);
  assert.equal((await run({command: 'inspect', operation_id: 'fresh'})).output.active_tab_tid, barTid + ';tb-9');
});

function addPackagesNavigator(f, opened = () => {}, linked = (_root, _panel, _mask, finish) => finish(), closed = null) {
  const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: f.pkg.PackageFileName, PackageNode: f.pkg}};
  const root = f.document.querySelectorAll('[data-tid="MF"]')[0] ?? f.addElement(f.document.body, 'div', {tid: 'MF'});
  const toggle = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnNavigator', ext: {}});
  const gestures = {navigator: 0, link: 0};
  let list;
  let closePanel;
  toggle.click = () => {
    gestures.navigator++;
    if (closePanel) return closePanel();
    const mask = f.addElement(root, 'div', {className: 'x-mask x-border-box', attrs: {role: 'presentation'}});
    const panel = f.addElement(root, 'div', {tid: 'MF;MapTreeForm', className: 'x-layer'});
    if (closed) closePanel = () => closed(root, panel, mask);
    const tree = f.addElement(panel, 'div', {tid: 'MF;MapTreeForm;tree'});
    const link = f.addElement(tree, 'span', {tid: 'MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText', text: 'Пакеты'});
    link.rect = {x: 340, y: 170, width: 100, height: 20};
    const follow = () => {
      gestures.link++;
      assert.equal(root.classList.contains('bg-mask-message'), false);
      linked(root, panel, mask, (hidePanel = true) => {
        if (!list) list = addPackagesList(f, [record]).tab;
        f.activate(list);
        if (hidePanel) {
          panel.remove();
          mask.remove();
        }
      }, record);
    };
    link.click = follow;
    link.dispatchEvent = event => {
      assert.equal(event.ctrlKey, true);
      follow();
    };
    opened(root, panel);
  };
  return gestures;
}

test('Packages is opened through its navigator route and repeated entry reuses the same list', async () => {
  const f = workspaceFixture();
  const gestures = addPackagesNavigator(f);
  const observed = await invoke(f, 'inspect');
  const first = await invoke(f, 'packages', {observation_id: observed.output.observation_id, modifier: 'ctrl'});
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first.error));
  f.activate(f.card);
  const reopened = await invoke(f, 'inspect', {operation_id: 'observe-again'});
  const second = await invoke(f, 'packages', {
    operation_id: 'packages-again', observation_id: reopened.output.observation_id, modifier: 'ctrl',
  });
  assert.equal(second.status, 'SUCCEEDED', JSON.stringify(second.error));
  assert.equal(first.output.active_tab_tid, second.output.active_tab_tid);
  assert.equal(second.output.package_list.rows[0].package_index, 0);
  assert.deepEqual(gestures, {navigator: 2, link: 2});
});

test('Packages waits out the main-form mask with Home ready and clicks its link once', async () => {
  const f = recentFixture();
  f.recent.length = 0;
  const localMask = addRecentCleanMask(f, f.home);
  let root;
  const gestures = addPackagesNavigator(f, main => {
    root = main;
    root.classList.add('bg-mask-message');
  });
  f.globals.setTimeout = resume => {
    assert.deepEqual(gestures, {navigator: 1, link: 0});
    assert.equal(localMask.isConnected, true);
    root.classList.remove('bg-mask-message');
    queueMicrotask(resume);
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe'});
  assert.equal(before.output.blocked, false);
  const request = {command: 'packages', operation_id: 'packages', modifier: 'ctrl',
    observation_id: before.output.observation_id};
  const result = await run(request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, barTid + ';tb-8');
  assert.deepEqual(result.output.packages, before.output.packages);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(await run(request), result);
  assert.deepEqual(gestures, {navigator: 1, link: 1});
});

test('LAB-8803 WTAB-21 plain waits for nested masks after the navigator closes itself', async () => {
  const f = recentFixture(workspaceFixture(null), '-2');
  f.globals.location.hash = '';
  f.recent.length = 0;
  addRecentCleanMask(f, f.home);
  f.activate(f.card);
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  root.appendChild(f.workspace.el.dom);
  const avatar = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
  let homeClicks = 0;
  avatar.click = () => {
    const menu = f.addElement(root, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
    const choice = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnHomePage', text: 'Начало', ext: {}});
    choice.click = () => {
      homeClicks++;
      menu.remove();
      f.activate(f.home);
    };
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe'});
  const home = await run({command: 'home', operation_id: 'home', observation_id: before.output.observation_id});
  assert.equal(home.status, 'SUCCEEDED', JSON.stringify(home.error));
  assert.equal(homeClicks, 1);
  assert.deepEqual(home.output.recent, []);

  const frames = [];
  const maskClass = 'bg-mask-message';
  const gestures = addPackagesNavigator(f, (main, panel) => {
    main.classList.add(maskClass);
    const link = panel.querySelectorAll('[data-tid="MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText"]')[0];
    frames.push(() => {
      assert.deepEqual(gestures, {navigator: 1, link: 0});
      main.classList.remove(maskClass);
      assert.equal(f.document.elementFromPoint(390, 180), link);
    });
  }, (main, panel, backdrop, _finish, record) => {
    main.classList.add(maskClass);
    frames.push(() => {
      panel.remove();
      backdrop.remove();
      const {tab} = addPackagesList(f, [record], '-3');
      const icon = tab.tab.el.dom.querySelectorAll('.maptree-icon-packages')[0];
      const card = tab.el.dom;
      const form = cardForm(tab);
      icon.classList.remove('maptree-icon-packages');
      icon.classList.add('x-tab-icon-el', 'icon-tab');
      form.remove();
      f.activate(tab);
      frames.push(
        () => card.classList.add(maskClass),
        () => {
          card.appendChild(form);
          icon.classList.add('maptree-icon-packages');
          form.classList.add(maskClass);
        },
        () => main.classList.remove(maskClass),
        () => card.classList.remove(maskClass),
        () => form.classList.remove(maskClass),
      );
    });
  });
  f.globals.setTimeout = resume => {
    assert.equal(gestures.navigator, 1);
    assert.ok(frames.length, 'all scheduled frames have settled');
    frames.shift()();
    queueMicrotask(resume);
  };

  const observed = await run({command: 'inspect', operation_id: 'observe-home'});
  assert.equal(observed.status, 'SUCCEEDED', JSON.stringify(observed.error));
  assert.equal(observed.output.active_tab_tid, barTid + ';tb-2');
  const result = await run({command: 'packages', operation_id: 'packages', modifier: 'plain',
    observation_id: observed.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(frames, []);
  assert.deepEqual(gestures, {navigator: 1, link: 1});
  assert.equal(result.output.active_tab_tid, barTid + ';tb-3');
  assert.equal(result.output.tabs.find(tab => tab.active).form_tid, 'MF;TF-3;PackagesListForm');
  assert.equal(result.output.package_list.rows[0].package_index, 0);
  assert.deepEqual(result.output.packages, before.output.packages);
  const fresh = await run({command: 'inspect', operation_id: 'fresh'});
  assert.equal(fresh.status, 'SUCCEEDED', JSON.stringify(fresh.error));
  assert.equal(fresh.output.blocked, false);
});

test('WTAB-21 waits for the main mask that appears after following Packages', async t => {
  for (const modifier of ['plain', 'ctrl']) {
    await t.test(modifier, async () => {
      const f = recentFixture();
      f.recent.length = 0;
      addRecentCleanMask(f, f.home);
      const gestures = addPackagesNavigator(f, undefined, (root, panel, mask, finish) => {
        root.classList.add('bg-mask-message');
        f.globals.setTimeout = resume => {
          assert.deepEqual(gestures, {navigator: 1, link: 1});
          if (panel.isConnected) {
            finish();
            root.appendChild(mask);
          } else {
            root.classList.remove('bg-mask-message');
            mask.remove();
          }
          queueMicrotask(resume);
        };
      });
      const run = workspaceRuntime(f);
      const before = await run({command: 'inspect', operation_id: 'observe'});
      const result = await run({command: 'packages', operation_id: 'packages', modifier,
        observation_id: before.output.observation_id});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.active_tab_tid, barTid + ';tb-8');
      assert.deepEqual(gestures, {navigator: 1, link: 1});
      const fresh = await run({command: 'inspect', operation_id: 'fresh'});
      assert.equal(fresh.status, 'SUCCEEDED', JSON.stringify(fresh.error));
      assert.equal(fresh.output.blocked, false);
    });
  }
});

test('Packages closes the navigator once after it is ready and waits through its closing mask', async () => {
  const f = recentFixture();
  const stages = [];
  const gestures = addPackagesNavigator(f, undefined, (root, panel, mask, finish) => {
    root.classList.add('bg-mask-message');
    stages.push(() => {
      finish(false);
      root.classList.remove('bg-mask-message');
    });
  }, (root, panel, mask) => {
    assert.equal(root.classList.contains('bg-mask-message'), false);
    assert.deepEqual(gestures, {navigator: 2, link: 1});
    panel.remove();
    root.classList.add('bg-mask-message');
    stages.push(() => root.classList.remove('bg-mask-message'), () => mask.remove());
  });
  f.globals.setTimeout = resume => {
    assert.ok(stages.length);
    stages.shift()();
    queueMicrotask(resume);
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe'});
  const result = await run({command: 'packages', operation_id: 'packages', modifier: 'plain',
    observation_id: before.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(gestures, {navigator: 2, link: 1});
  assert.deepEqual(stages, []);
  const fresh = await run({command: 'inspect', operation_id: 'fresh'});
  assert.equal(fresh.status, 'SUCCEEDED', JSON.stringify(fresh.error));
  assert.equal(fresh.output.blocked, false);
});

test('Packages accepts only the same unfinished list card after the gesture', async t => {
  for (const change of ['render', 'replace card', 'replace owner', 'extra tab', 'wrong type']) {
    await t.test(change, async () => {
      const f = recentFixture();
      let polls = 0;
      const gestures = addPackagesNavigator(f, undefined, (root, panel, mask, _finish, record) => {
        const {tab} = addPackagesList(f, [record]);
        const header = tab.tab.el.dom;
        const icon = header.querySelectorAll('.maptree-icon-packages')[0];
        icon.classList.remove('maptree-icon-packages');
        icon.classList.add('x-tab-icon-el', 'icon-tab');
        const form = tab.Controller.FController.FView.el.dom;
        form.remove();
        f.activate(tab);
        panel.remove();
        f.globals.setTimeout = resume => {
          polls++;
          mask.remove();
          if (change === 'replace card') {
            header.remove();
            tab.el.dom.remove();
            f.items.pop();
            f.activate(addPackagesList(f, [record]).tab);
          } else {
            tab.el.dom.appendChild(form);
            icon.classList.add(change === 'wrong type' ? 'maptree-icon-about' : 'maptree-icon-packages');
            if (change === 'replace owner') tab.Controller.Node.data.node = f.pkg;
            if (change === 'extra tab') f.addTab('-9', 'О программе', 'about', null, 'About');
          }
          queueMicrotask(resume);
        };
      });
      const run = workspaceRuntime(f);
      const before = await run({command: 'inspect', operation_id: 'observe'});
      const result = await run({command: 'packages', operation_id: 'packages', modifier: 'ctrl',
        observation_id: before.output.observation_id});
      assert.deepEqual(gestures, {navigator: 1, link: 1});
      assert.equal(polls, 1);
      if (change === 'render') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal((await run({command: 'inspect', operation_id: 'fresh'})).output.active_tab_tid, barTid + ';tb-8');
      } else {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED');
      }
    });
  }
});

test('Packages distinguishes a persistent transition from a foreign blocker after following the link', async t => {
  const cases = [
    ['persistent main mask', null],
    ['persistent nested masks', null],
    ['foreign mask', f => f.addElement(f.document.body, 'div', {className: 'x-mask'})],
    ['foreign dialog', f => f.showErrorDialog()],
    ['panel replaced', (f, root, panel) => {
      panel.remove();
      f.addElement(root, 'div', {tid: 'MF;MapTreeForm', className: 'x-layer'});
    }],
    ['wrong route', f => { f.globals.location.hash = '#packages/./unrelated.lgp'; }],
  ];
  for (const [name, change] of cases) {
    await t.test(name, async () => {
      const f = recentFixture();
      addRecentCleanMask(f, f.home);
      let polls = 0;
      let clock = Date.now();
      f.globals.Date = class extends Date { static now() { return clock; } };
      f.workspaceContext.now = () => clock;
      const start = clock;
      f.globals.setTimeout = (resume, delay) => {
        polls++;
        assert.deepEqual(gestures, {navigator: 1, link: 1});
        clock += delay;
        queueMicrotask(resume);
      };
      const gestures = addPackagesNavigator(f, undefined, (root, panel, _backdrop, finish) => {
        root.classList.add('bg-mask-message');
        if (name === 'persistent nested masks') {
          root.appendChild(f.workspace.el.dom);
          finish();
          const target = f.workspace.getActiveTab();
          target.el.dom.classList.add('bg-mask-message');
          cardForm(target).classList.add('bg-mask-message');
        }
        change?.(f, root, panel);
      });
      const run = workspaceRuntime(f);
      const before = await run({command: 'inspect', operation_id: 'observe'});
      assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
      const request = {command: 'packages', operation_id: 'packages', modifier: 'plain',
        observation_id: before.output.observation_id};
      const result = await run(request);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, change ? 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED' : 'WORKSPACE_PACKAGE_LIST_UNCONFIRMED');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(await run(request), result);
      assert.deepEqual(gestures, {navigator: 1, link: 1});
      const timeout = findStudioOp('dock_workspace_tabs').action.timeout_ms;
      assert.equal(polls, change ? 0 : Math.ceil(timeout / 25) - 1);
      assert.equal(clock - start, polls * 25);
    });
  }
});

test('Packages withholds the link when the navigator never becomes safe', async t => {
  const cases = [
    ['persistent main-form mask', null],
    ['mask on a child of MF', (f, root) => f.addElement(root, 'div', {className: 'bg-mask-message'})],
    ['extra backdrop', (f, root) => f.addElement(root, 'div', {className: 'x-mask x-border-box', attrs: {role: 'presentation'}})],
    ['duplicate cleanup mask', f => addRecentCleanMask(f, f.home)],
    ['foreign dialog', f => f.addElement(f.document.body, 'div', {className: 'x-message-box'})],
    ['foreign menu', f => f.addElement(f.document.body, 'div', {className: 'x-menu'})],
    ['recent store loading', f => { f.chainedStore.isLoading = () => true; }],
    ['recent source loading', f => { f.store.isLoading = () => true; }],
    ['navigator replaced', (f, root, panel) => {
      panel.remove();
      f.addElement(root, 'div', {tid: 'MF;MapTreeForm', className: 'x-layer'});
    }],
    ['route changed', f => { f.globals.location.hash = '#packages/./unrelated.lgp'; }],
  ];
  for (const [name, change] of cases) {
    await t.test(name, async () => {
      const f = recentFixture();
      addRecentCleanMask(f, f.home);
      let polls = 0;
      let browserTime = Date.now();
      f.globals.Date = class extends Date {
        static now() { return browserTime; }
      };
      const gestures = addPackagesNavigator(f, (root, panel) => {
        root.classList.add('bg-mask-message');
        f.globals.setTimeout = (resume, delay) => {
          if (polls++ === 0 && change) {
            root.classList.remove('bg-mask-message');
            change(f, root, panel);
          }
          browserTime += delay;
          queueMicrotask(resume);
        };
      });
      const before = await invoke(f, 'inspect');
      assert.equal(before.output.blocked, false);
      const result = await invoke(f, 'packages', {observation_id: before.output.observation_id, modifier: 'ctrl'});
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, 'WORKSPACE_PACKAGE_LIST_ROUTE_UNAVAILABLE');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(gestures, {navigator: 1, link: 0});
      assert.equal(f.workspace.getActiveTab(), f.home);
      assert.ok(change ? polls === 1 : polls > 1);
    });
  }
});

test('Packages rechecks the link hit point immediately before clicking', async () => {
  const f = recentFixture();
  addRecentCleanMask(f, f.home);
  const gestures = addPackagesNavigator(f);
  const elementFromPoint = f.document.elementFromPoint.bind(f.document);
  let hits = 0;
  f.document.elementFromPoint = (x, y) => ++hits === 1 ? elementFromPoint(x, y) : f.document.body;
  const before = await invoke(f, 'inspect');
  const result = await invoke(f, 'packages', {observation_id: before.output.observation_id, modifier: 'ctrl'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WORKSPACE_PACKAGE_LIST_ROUTE_UNAVAILABLE');
  assert.equal(hits, 2);
  assert.deepEqual(gestures, {navigator: 1, link: 0});
});

test('middle-clicking a recent row sends one native middle click and retains Home behind the scenario', async () => {
  const f = recentFixture();
  const cell = f.rows.get(f.recent[0]).cell;
  let clicks = 0;
  cell.middleClick = () => {
    clicks++;
    f.activate(f.card);
  };
  const observed = await invoke(f, 'inspect');
  const result = await invoke(f, 'recent_open', {
    observation_id: observed.output.observation_id, modifier: 'middle',
    package_path: '/analyst/demo.lgp', row_id: 'recent-0',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, scenarioTid);
  assert.equal(result.output.tabs.find(tab => tab.card_tid === 'MF;TF').active, false);
  assert.equal(clicks, 1);
});

function addRecentMissingFileDialog(f, path, prefix = 'msgbox-1') {
  const mask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
  const dialog = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box',
    ext: {$className: 'Ext.window.MessageBox', modal: true, zIndexManager: f.WindowManager}});
  f.WindowManager.front = f.globals.Ext.getCmp(dialog.id);
  f.WindowManager.mask = {dom: mask};
  f.addElement(dialog, 'div', {tid: prefix + ';p.h;p.t', text: 'Не удалось найти файл'});
  f.addElement(dialog, 'div', {tid: prefix + ';cnt;cnt;cmp',
    text: `Не удалось найти файл "${path}". Возможно, он переименован, перемещён или удалён. Вы хотите удалить этот пакет из списка недавних пакетов?`});
  const yes = f.addElement(dialog, 'button', {tid: prefix + ';tlb;yes', text: 'Удалить', ext: {}});
  yes.click = () => assert.fail('The recent history must not be deleted');
  const no = f.addElement(dialog, 'button', {tid: prefix + ';tlb;no', text: 'Нет', ext: {}});
  return {dialog, mask, no};
}

test('actionRuntime waits for the captured Home card mask before the recent Ctrl-open refusal dialog', async () => {
  const f = recentFixture();
  const homeCard = f.home.el.dom;
  const localMask = addRecentCleanMask(f, f.home);
  const record = f.recent[1];
  const {row, cell} = f.rows.get(record);
  const path = record.data.FilePath;
  const checks = [];
  let clicks = 0;
  let polls = 0;
  let declined = 0;
  f.files.FileExists = async checkedPath => {
    checks.push(checkedPath);
    return true;
  };
  cell.click = () => assert.fail('Unexpected plain gesture');
  cell.dispatchEvent = event => {
    assert.equal(event.ctrlKey, true);
    clicks++;
    homeCard.classList.add('bg-mask-message');
  };
  f.globals.setTimeout = resume => {
    polls++;
    assert.equal(declined, 0);
    homeCard.classList.remove('bg-mask-message');
    const {dialog, mask, no} = addRecentMissingFileDialog(f, path);
    no.click = () => {
      assert.equal(homeCard.classList.contains('bg-mask-message'), false);
      assert.equal(mask.isConnected, true);
      declined++;
      dialog.remove();
      mask.remove();
      f.document.activeElement = row;
    };
    queueMicrotask(resume);
  };
  const run = workspaceRuntime(f);
  const before = await run({operation_id: 'before', command: 'inspect'});
  const request = {operation_id: 'open', command: 'recent_open', modifier: 'ctrl',
    observation_id: before.output.observation_id, package_path: path, row_id: 'recent-1'};
  const rejected = await run(request);
  assert.equal(rejected.status, 'FAILED', JSON.stringify(rejected.error));
  assert.equal(rejected.error.code, 'WORKSPACE_RECENT_OPEN_REFUSED');
  assert.equal(rejected.cleanup_complete, true);
  assert.equal(rejected.effect_possible, true);
  assert.deepEqual(await run(request), rejected);
  const home = await run({operation_id: 'after-refusal', command: 'inspect'});
  assert.equal(home.status, 'SUCCEEDED');
  assert.equal(home.output.blocked, false);
  assert.equal(localMask.isConnected, true);
  assert.deepEqual(home.output.tabs, before.output.tabs);
  assert.deepEqual(home.output.packages, before.output.packages);
  assert.deepEqual(home.output.recent, before.output.recent);
  assert.deepEqual(checks, [path, path]);
  assert.deepEqual({clicks, polls, declined}, {clicks: 1, polls: 1, declined: 1});
});

test('recent open only waits on the captured Home before the Ctrl refusal', async t => {
  const cases = [
    ['foreign Home mask', (f, form) => f.addElement(form, 'div', {className: 'bg-mask-message'})],
    ['changed Home form', (f, form) => {
      const replacement = f.addElement(f.home.el.dom, 'div', {tid: 'MF;TF;HomePage', className: 'bg-mask-message'});
      f.home.Controller.FController.FView.el.dom = replacement;
      form.remove();
    }],
    ['changed route', (f, form) => {
      form.classList.add('bg-mask-message');
      f.globals.location.hash = '#packages/./unrelated.lgp';
    }],
    ['persistent plain Home mask', (f, form) => form.classList.add('bg-mask-message'), 'plain', true],
    ['persistent Home mask', (f, form) => form.classList.add('bg-mask-message'), 'ctrl', true],
  ];
  for (const [name, change, modifier = 'ctrl', persistent = false] of cases) {
    await t.test(name, async () => {
      const f = recentFixture();
      const form = f.home.Controller.FController.FView.el.dom;
      const record = f.recent[1];
      const {id, FilePath: path} = record.data;
      const {cell} = f.rows.get(record);
      let clicks = 0;
      let polls = 0;
      let browserTime = Date.now();
      f.globals.Date = class extends Date { static now() { return browserTime; } };
      const open = () => {
        clicks++;
        change(f, form);
        f.globals.setTimeout = (resume, delay) => {
          polls++;
          browserTime += delay;
          queueMicrotask(resume);
        };
      };
      cell.click = open;
      cell.dispatchEvent = event => {
        assert.equal(event.ctrlKey, true);
        open();
      };
      const before = await invoke(f, 'inspect');
      assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
      const opened = await invoke(f, 'recent_open', {modifier, observation_id: before.output.observation_id,
        package_path: path, row_id: id});
      assert.equal(opened.status, 'AMBIGUOUS');
      assert.equal(opened.cleanup_complete, false);
      assert.equal(opened.error.code, persistent ? 'WORKSPACE_HOME_OPEN_UNCONFIRMED' : 'WORKSPACE_HOME_OPEN_SCOPE_CHANGED');
      assert.equal(clicks, 1);
      if (persistent) assert.ok(polls > 1);
      else assert.equal(polls, 0);
    });
  }
});

test('actionRuntime settles the exact recent Ctrl-open refusal after one No and can select the scenario', async () => {
  const f = recentFixture();
  const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
  const localMask = addRecentCleanMask(f, f.home);
  const record = f.recent[1];
  const {row, cell} = f.rows.get(record);
  const path = record.data.FilePath;
  const checks = [];
  let clicks = 0;
  let declined = 0;
  f.files.FileExists = async checkedPath => {
    checks.push(checkedPath);
    return true;
  };
  cell.click = () => assert.fail('E020 must block a subsequent plain gesture');
  cell.dispatchEvent = event => {
    assert.equal(event.ctrlKey, true);
    clicks++;
    root.classList.add('bg-mask-message');
    const {dialog, mask, no} = addRecentMissingFileDialog(f, path, 'msgbox');
    no.click = () => {
      assert.equal(root.classList.contains('bg-mask-message'), false);
      assert.equal(localMask.isConnected, true);
      assert.equal(mask.isConnected, true);
      declined++;
      dialog.remove();
      f.document.activeElement = row;
      root.classList.add('bg-mask-message');
      f.globals.setTimeout = resume => {
        root.classList.remove('bg-mask-message');
        mask.remove();
        queueMicrotask(resume);
      };
    };
    f.globals.setTimeout = resume => {
      assert.equal(declined, 0);
      root.classList.remove('bg-mask-message');
      queueMicrotask(resume);
    };
  };
  const run = workspaceRuntime(f);
  const before = await run({operation_id: 'before', command: 'inspect'});
  const request = {operation_id: 'open', command: 'recent_open', modifier: 'ctrl',
    observation_id: before.output.observation_id, package_path: path, row_id: 'recent-1'};
  const rejected = await run(request);
  assert.equal(rejected.status, 'FAILED', JSON.stringify(rejected.error));
  assert.equal(rejected.error.code, 'WORKSPACE_RECENT_OPEN_REFUSED');
  assert.equal(rejected.cleanup_complete, true);
  assert.equal(rejected.effect_possible, true);
  assert.equal(declined, 1);
  assert.deepEqual(checks, [path, path]);
  assert.deepEqual(await run(request), rejected);
  const home = await run({operation_id: 'after-refusal', command: 'inspect'});
  assert.equal(home.status, 'SUCCEEDED');
  assert.equal(home.output.blocked, false);
  assert.equal(localMask.isConnected, true);
  assert.deepEqual(home.output.tabs, before.output.tabs);
  assert.deepEqual(home.output.packages, before.output.packages);
  assert.deepEqual(home.output.recent, before.output.recent);
  const plain = await run({...request, operation_id: 'plain', modifier: 'plain', observation_id: home.output.observation_id});
  assert.equal(plain.status, 'NOT_APPLIED');
  assert.equal(plain.error.code, 'WORKSPACE_HOME_MODIFIER_UNSETTLED');
  const selected = await run({operation_id: 'select', command: 'select',
    observation_id: home.output.observation_id, tab_tid: scenarioTid});
  assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
  const after = await run({operation_id: 'after-select', command: 'inspect'});
  assert.equal(after.output.active_tab_tid, scenarioTid);
  assert.deepEqual(after.output.packages, before.output.packages);
  assert.equal(clicks, 1);
  assert.equal(declined, 1);
});

test('actionRuntime keeps an unverified recent Ctrl-open pending after its dialog is dismissed', async () => {
  const f = recentFixture();
  const run = workspaceRuntime(f);
  const before = await run({operation_id: 'before', command: 'inspect'});
  const request = {operation_id: 'open', command: 'recent_open', modifier: 'ctrl',
    observation_id: before.output.observation_id, package_path: '/analyst/copy.lgp', row_id: 'recent-1'};
  let clicks = 0;
  let dialog;
  f.rows.get(f.recent[1]).cell.dispatchEvent = event => {
    assert.equal(event.ctrlKey, true);
    clicks++;
    dialog = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box'});
  };
  const rejected = await run(request);
  assert.equal(rejected.status, 'AMBIGUOUS');
  assert.equal(rejected.cleanup_complete, false);
  dialog.remove();
  await assert.rejects(run({operation_id: 'after', command: 'inspect'}), /Resolve the pending Dock operation first/);
  assert.deepEqual(await run(request), rejected);
  assert.equal(clicks, 1);
});

test('recent Ctrl-open keeps pending for another path, an extra overlay or an unconfirmed No', async t => {
  for (const reason of ['other path', 'extra overlay', 'wrong backdrop', 'mixed prefixes', 'history changed', 'overlay after No']) {
    await t.test(reason, async () => {
      const f = recentFixture();
      addRecentCleanMask(f, f.home);
      const record = f.recent[1];
      const {row, cell} = f.rows.get(record);
      const path = record.data.FilePath;
      const run = workspaceRuntime(f);
      const before = await run({operation_id: 'before', command: 'inspect'});
      const request = {operation_id: 'open', command: 'recent_open', modifier: 'ctrl',
        observation_id: before.output.observation_id, package_path: path, row_id: 'recent-1'};
      let clicks = 0;
      let declined = 0;
      cell.dispatchEvent = () => {
        clicks++;
        const {dialog, mask, no} = addRecentMissingFileDialog(f, reason === 'other path' ? f.recent[0].data.FilePath : path);
        if (reason === 'extra overlay') f.addElement(f.document.body, 'div', {className: 'x-mask'});
        if (reason === 'wrong backdrop') f.WindowManager.mask = null;
        if (reason === 'mixed prefixes') no.setAttribute('data-tid', 'msgbox;tlb;no');
        no.click = () => {
          declined++;
          dialog.remove();
          mask.remove();
          f.document.activeElement = row;
          if (reason === 'history changed') record.data.Favorite = true;
          if (reason === 'overlay after No') f.addElement(f.document.body, 'div', {className: 'x-mask'});
        };
      };
      const result = await run(request);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, false);
      await assert.rejects(run({operation_id: 'after', command: 'inspect'}), /Resolve the pending Dock operation first/);
      assert.deepEqual(await run(request), result);
      assert.equal(clicks, 1);
      assert.equal(declined, ['history changed', 'overlay after No'].includes(reason) ? 1 : 0);
    });
  }
});

test('a failed Ctrl-open leaves ordinary recent opening blocked in the same Home session', async () => {
  const f = recentFixture();
  const cell = f.rows.get(f.recent[0]).cell;
  let error;
  cell.dispatchEvent = () => {
    error = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box'});
  };
  cell.click = () => assert.fail('The ordinary retry must stop before dispatch');
  const observed = await invoke(f, 'inspect');
  const target = {package_path: '/analyst/demo.lgp', row_id: 'recent-0'};
  const first = await invoke(f, 'recent_open', {...target, observation_id: observed.output.observation_id, modifier: 'ctrl'});
  assert.equal(first.status, 'AMBIGUOUS');
  error.remove();
  const fresh = await invoke(f, 'inspect', {operation_id: 'after-error'});
  const second = await invoke(f, 'recent_open', {
    ...target, operation_id: 'ordinary', observation_id: fresh.output.observation_id, modifier: 'plain',
  });
  assert.equal(second.status, 'NOT_APPLIED', JSON.stringify(second.error));
  assert.equal(second.error.code, 'WORKSPACE_HOME_MODIFIER_UNSETTLED');
});

test('modified Enter on a selected Packages row keeps Packages active', async () => {
  const f = workspaceFixture();
  const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
  const {tab, rows} = addPackagesList(f, [record]);
  f.activate(tab);
  const cell = rows.get(record).querySelectorAll('td')[0];
  let delivered = false;
  cell.focus = () => { f.document.activeElement = cell; };
  cell.dispatchEvent = event => {
    assert.equal(event.key, 'Enter');
    assert.equal(event.ctrlKey, true);
    delivered = true;
  };
  const observed = await invoke(f, 'inspect');
  const result = await invoke(f, 'package_list_activate', {
    observation_id: observed.output.observation_id, row_id: 'row-1', gesture: 'ctrl_enter',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(delivered, true);
  assert.equal(result.output.active_tab_tid, observed.output.active_tab_tid);
  assert.equal(result.output.package_list_result.activated, false);
});

test('Open from Packages reaches its own file picker and cancellation returns to the same list', async () => {
  const f = workspaceFixture();
  const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
  const {tab} = addPackagesList(f, [record]);
  f.activate(tab);
  const root = tab.Controller.FController.FView.el.dom;
  const open = root.querySelectorAll('button').find(el => el.getAttribute('data-tid').endsWith(';btnOpen'));
  let cancelled = false;
  open.click = () => {
    const mask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
    const form = f.addElement(f.document.body, 'div', {
      tid: 'OpenDialogForm', className: 'x-window', ext: {
        modal: true, $className: 'bg.filedialog.view.OpenDialogForm',
      },
    });
    f.WindowManager.front = f.globals.Ext.getCmp(form.id);
    f.WindowManager.mask = {dom: mask};
    const cancel = f.addElement(form, 'button', {tid: 'OpenDialogForm;btnCancel', text: 'Отмена', ext: {}});
    cancel.click = () => {
      cancelled = true;
      form.remove();
      mask.remove();
    };
  };
  const observed = await invoke(f, 'inspect');
  const result = await invoke(f, 'package_list_open_cancel', {observation_id: observed.output.observation_id});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.active_tab_tid, observed.output.active_tab_tid);
  assert.deepEqual(result.output.package_list, observed.output.package_list);
  assert.equal(cancelled, true);
});

test('a recent file missing from storage reactivates its existing in-memory scenario only', async () => {
  const f = recentFixture();
  f.files.FileExists = async () => false;
  const target = {package_path: '/analyst/copy.lgp', row_id: 'recent-1', modifier: 'ctrl'};
  f.rows.get(f.recent[1]).cell.dispatchEvent = () => assert.fail('A missing and unloaded file must stop before Ctrl');
  const observed = await invoke(f, 'inspect');
  const missing = await invoke(f, 'recent_open', {...target, observation_id: observed.output.observation_id});
  assert.equal(missing.status, 'NOT_APPLIED', JSON.stringify(missing.error));
  assert.equal(missing.error.code, 'WORKSPACE_RECENT_FILE_UNAVAILABLE');

  f.rows.get(f.recent[0]).cell.dispatchEvent = () => f.activate(f.card);
  const reopened = await invoke(f, 'recent_open', {
    operation_id: 'in-memory', observation_id: observed.output.observation_id,
    package_path: '/analyst/demo.lgp', row_id: 'recent-0', modifier: 'ctrl',
  });
  assert.equal(reopened.status, 'SUCCEEDED', JSON.stringify(reopened.error));
  assert.equal(reopened.output.active_tab_tid, scenarioTid);
  assert.equal(reopened.output.packages.length, 1);
});

test('header and in-card navigation reject a foreign overlay on the first frame', async t => {
  for (const command of ['tab_key', 'history', 'breadcrumb']) {
    for (const overlay of ['mask', 'menu', 'dialog']) {
      await t.test(command + ' / ' + overlay, async () => {
        const f = workspaceFixture();
        const card = f.card.el.dom;
        let gestures = 0;
        let polls = 0;
        let blocker;
        const showBlocker = () => {
          gestures++;
          blocker = f.addElement(f.document.body, 'div', {className: {
            mask: 'bg-mask-message', menu: 'x-menu', dialog: 'x-message-box',
          }[overlay]});
        };
        f.globals.setTimeout = resume => {
          polls++;
          blocker.remove();
          queueMicrotask(resume);
        };
        let request;
        if (command === 'tab_key') {
          const home = f.addTab('-2', 'Начало', 'homepage');
          f.tab.focus = () => { f.document.activeElement = f.tab; };
          f.tab.dispatchEvent = () => { f.activate(home); showBlocker(); };
          request = {direction: 'right'};
        } else {
          const nav = f.addElement(card, 'div', {tid: 'MF;TF-1;NavigationBar', ext: {}});
          const crumbTid = 'MF;TF-1;cnrNaviMode;b.s_demo';
          const crumb = f.addElement(card, 'button', {tid: crumbTid, text: 'demo', ext: {}});
          const child = card.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
          card.appendChild(child);
          const back = f.addElement(nav, 'button', {tid: 'MF;TF-1;back', ext: {}});
          crumb.click = back.click = () => { child.remove(); showBlocker(); };
          request = command === 'history' ? {direction: 'back'} : {crumb_tid: crumbTid};
        }
        const before = await invoke(f, 'inspect');
        const result = await invoke(f, command, {...request, observation_id: before.output.observation_id});
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, command === 'tab_key' ? 'WORKSPACE_TAB_CHANGED' : 'WORKSPACE_HISTORY_SCOPE_CHANGED');
        assert.equal(gestures, 1);
        assert.equal(polls, 0);
      });
    }
  }
});

test('recent Ctrl-open waits for the HomePage mask on its exact refusal dialog', async () => {
  const f = recentFixture();
  const form = f.home.Controller.FController.FView.el.dom;
  const {row, cell} = f.rows.get(f.recent[1]);
  const path = f.recent[1].data.FilePath;
  addRecentCleanMask(f, f.home);
  let clicks = 0;
  let declined = 0;
  let polls = 0;
  cell.dispatchEvent = event => {
    assert.equal(event.ctrlKey, true);
    clicks++;
    const {dialog, mask, no} = addRecentMissingFileDialog(f, path);
    form.classList.add('bg-mask-message');
    f.globals.setTimeout = resume => {
      polls++;
      assert.equal(declined, 0);
      form.classList.remove('bg-mask-message');
      queueMicrotask(resume);
    };
    no.click = () => {
      assert.equal(form.classList.contains('bg-mask-message'), false);
      declined++;
      dialog.remove();
      mask.remove();
      f.document.activeElement = row;
    };
  };
  const run = workspaceRuntime(f);
  const before = await run({command: 'inspect', operation_id: 'observe-masked-refusal'});
  const request = {command: 'recent_open', operation_id: 'masked-refusal', modifier: 'ctrl', package_path: path,
    row_id: 'recent-1', observation_id: before.output.observation_id};
  const result = await run(request);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error.code, 'WORKSPACE_RECENT_OPEN_REFUSED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(await run(request), result);
  const after = await run({command: 'inspect', operation_id: 'after-masked-refusal'});
  assert.equal(after.status, 'SUCCEEDED');
  assert.equal(after.output.blocked, false);
  assert.deepEqual(after.output.recent, before.output.recent);
  assert.equal(clicks, 1);
  assert.equal(declined, 1);
  assert.equal(polls, 1);
});

function applyWorkspaceMasks(f, frames, complete) {
  let mask;
  const advance = () => {
    mask?.classList.remove('bg-mask-message');
    mask = frames.shift()?.();
    if (mask) mask.classList.add('bg-mask-message');
    else complete();
  };
  f.globals.setTimeout = resume => {
    assert.ok(mask, 'unexpected extra poll after all transition masks cleared');
    advance();
    queueMicrotask(resume);
  };
  advance();
}

const cardForm = card => card.Controller.FController.FView.el.dom;
const cardMasks = card => [() => card.el.dom, () => cardForm(card)];

function removeWorkspaceTab(f, card) {
  f.items.splice(f.items.indexOf(card.tab), 1);
  card.tab.el.dom.remove();
  card.el.dom.remove();
}

async function workspaceTransition(f, command, options) {
  const before = await invoke(f, 'inspect');
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
  return invoke(f, command, {observation_id: before.output.observation_id, ...options});
}

test('About accepts Home auto-close only when opening a new About card', async t => {
  for (const change of ['close Home', 'close scenario', 'close Home with existing About']) {
    await t.test(change, async () => {
      const f = workspaceFixture();
      f.globals.location.hash = '';
      const home = f.addTab('-2', 'Начало', 'homepage');
      const existing = change === 'close Home with existing About'
        ? f.addTab('-3', 'О программе', 'about', null, 'About') : null;
      f.activate(home);
      if (change === 'close Home') removeWorkspaceTab(f, f.card);
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      const avatar = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
      let clicks = 0;
      let mounted = false;
      avatar.click = () => {
        const menu = f.addElement(root, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
        const button = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnAbout', text: 'О программе', ext: {}});
        button.click = () => {
          clicks++;
          menu.remove();
          if (existing) {
            f.activate(existing);
            removeWorkspaceTab(f, home);
            return;
          }
          const about = f.addTab('-3', 'О программе', null, null, 'About');
          const form = cardForm(about);
          form.remove();
          const icon = f.addElement(about.tab.el.dom, 'span', {className: 'x-tab-icon-el icon-tab'});
          f.activate(about);
          f.globals.setTimeout = resume => {
            applyWorkspaceMasks(f, [() => about.el.dom], () => {
              removeWorkspaceTab(f, change === 'close scenario' ? f.card : home);
              about.el.dom.appendChild(form);
              icon.classList.add('maptree-icon-about');
              mounted = true;
            });
            queueMicrotask(resume);
          };
        };
      };
      const result = await workspaceTransition(f, 'about');
      assert.equal(clicks, 1);
      if (!existing) assert.equal(mounted, true);
      if (change === 'close Home') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.active_tab_tid, barTid + ';tb-3');
        assert.deepEqual(result.output.tabs.map(tab => tab.form_tid), ['MF;TF-3;About']);
        assert.equal(result.output.blocked, false);
        assert.equal(f.globals.location.hash, '');
      } else {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, 'WORKSPACE_TAB_CHANGED');
      }
    });
  }
});

test('Home and About wait for masks on MF and both confirmed cards after the AppMenu command', async t => {
  for (const [command, label, icon, suffix, button] of [
    ['home', 'Начало', 'homepage', 'HomePage', 'btnHomePage'],
    ['about', 'О программе', 'about', 'About', 'btnAbout'],
  ]) {
    await t.test(command, async () => {
      const f = workspaceFixture();
      const target = f.addTab('-2', label, icon, null, suffix);
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      const avatar = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
      const gestures = [];
      avatar.click = () => {
        gestures.push('avatar');
        const panel = f.addElement(root, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
        const choice = f.addElement(panel, 'button', {tid: 'MF;AppMenuForm;' + button, text: label, ext: {}});
        choice.click = () => {
          gestures.push(command);
          panel.remove();
          applyWorkspaceMasks(f, [() => root, ...cardMasks(f.card), () => {
            f.activate(target);
            return target.el.dom;
          }, () => cardForm(target)], () => {});
        };
      };
      const result = await workspaceTransition(f, command);
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.active_tab_tid, barTid + ';tb-2');
      assert.deepEqual(gestures, ['avatar', command]);
    });
  }
});

test('plain and Ctrl Packages wait for source and list roots, including during navigator closing', async t => {
  for (const modifier of ['plain', 'ctrl']) {
    await t.test(modifier, async () => {
      const f = recentFixture();
      let list;
      const gestures = addPackagesNavigator(f, () => {}, (root, _panel, _mask, finish) => {
        applyWorkspaceMasks(f, [() => root, ...cardMasks(f.home), () => {
          finish(false);
          list = f.workspace.getActiveTab();
          return list.el.dom;
        }, () => cardForm(list)], () => {});
      }, (root, panel, backdrop) => {
        applyWorkspaceMasks(f, [() => root, ...cardMasks(list)], () => {
          panel.remove();
          backdrop.remove();
        });
      });
      const result = await workspaceTransition(f, 'packages', {modifier});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.package_list.rows[0].package_index, 0);
      assert.deepEqual(gestures, {navigator: 2, link: 1});
      assert.equal((await invoke(f, 'inspect')).output.blocked, false);
    });
  }
});

test('select and Ctrl+Backspace wait on source and target card roots with one gesture', async t => {
  for (const command of ['select', 'return_parent']) {
    for (const overlay of [null, ...foreignOverlays]) {
      await t.test(command + ' / ' + (overlay ?? 'own roots'), async () => {
        const f = workspaceFixture();
        const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
        let target;
        let gestures = 0;
        let polls;
        const transition = () => {
          gestures++;
          if (overlay) {
            polls = transientWorkspaceOverlay(f, overlay);
            return;
          }
          applyWorkspaceMasks(f, [() => root, ...cardMasks(f.card), () => {
            if (!target) target = f.addTab('-2', 'Сценарий', 'workflow', f.workflow);
            f.activate(target);
            return target.el.dom;
          }, () => cardForm(target)], () => {});
        };
        let options;
        if (command === 'select') {
          target = f.addTab('-2', 'Начало', 'homepage');
          target.tab.el.dom.click = transition;
          options = {tab_tid: barTid + ';tb-2'};
        } else {
          const child = Object.assign(new f.globals.bg.app.WorkFlowTreeNode(), {ParentNode: {ParentNode: f.workflow}});
          f.controller.Node.data.node = child;
          Object.assign(f.prepReceipt, {nodeTargetWorkflowNode: child, navigationParentWorkflow: f.workflow});
          const diagram = f.addElement(cardForm(f.card), 'div', {tid: 'MF;TF-1;ModelForm;cmpDiagram'});
          f.controller.FController.FDiagram = {FmxGraph: {container: diagram}};
          diagram.focus = () => { f.document.activeElement = diagram; };
          diagram.dispatchEvent = event => {
            assert.equal(event.key, 'Backspace');
            assert.equal(event.ctrlKey, true);
            transition();
          };
        }
        const result = await workspaceTransition(f, command, options);
        assert.equal(result.status, overlay ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
        if (overlay) assert.equal(polls(), 0);
        else assert.equal(result.output.active_tab_tid, barTid + ';tb-2');
        assert.equal(gestures, 1);
      });
    }
  }
});

test('Packages accepts Home auto-close only for plain gestures opening a new card', async t => {
  for (const [gesture, create, keepHome, success] of [
    ['double_click', true, false, true],
    ['enter', true, false, true],
    ['enter', true, true, true],
    ['enter', false, false, false],
    ['ctrl_enter', false, false, false],
  ]) {
    const change = keepHome ? 'keep Home' : 'close Home';
    await t.test(`${gesture} / ${create ? 'new card' : 'existing card'} / ${change}`, async () => {
      const f = workspaceFixture();
      const home = f.addTab('-2', 'Начало', 'homepage');
      const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
      const {tab, rows} = addPackagesList(f, [record]);
      f.activate(tab);
      const cell = rows.get(record).querySelectorAll('td')[0];
      cell.focus = () => { f.document.activeElement = cell; };
      let gestures = 0;
      cell.dispatchEvent = event => {
        gestures++;
        assert.equal(event.type, gesture === 'double_click' ? 'dblclick' : 'keydown');
        assert.equal(!!event.ctrlKey, gesture === 'ctrl_enter');
        if (!keepHome) removeWorkspaceTab(f, home);
        if (create) f.activate(f.addTab('-9', 'demo', 'package', f.pkg, 'PackageForm'));
        else if (gesture === 'enter') f.activate(f.card);
      };
      const result = await workspaceTransition(f, 'package_list_activate', {gesture, row_id: 'row-1'});
      assert.equal(gestures, 1);
      if (success) {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.active_tab_tid, barTid + ';tb-9');
        assert.equal(result.output.tabs.some(tab => tab.form_tid === 'MF;TF-2;HomePage'), keepHome);
      } else {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.error.code, 'WORKSPACE_PACKAGE_LIST_CHANGED');
      }
    });
  }
});

test('Packages accepts list auto-close only when a plain gesture activates an existing package card', async t => {
  for (const [gesture, change, succeeds] of [
    ['enter', 'close list', true],
    ['double_click', 'close list', true],
    ['enter', 'close another tab too', false],
    ['ctrl_enter', 'close list', false],
    ['alt_enter', 'close list', false],
    ['shift_enter', 'close list', false],
    ['enter', 'activate foreign form', false],
    ['enter', 'create target', false],
    ['enter', 'change surviving list', false],
  ]) {
    await t.test(`${gesture} / ${change}`, async () => {
      const f = workspaceFixture();
      const existing = change === 'create target' ? null : f.addTab('-2', 'demo', 'package', f.pkg,
        change === 'activate foreign form' ? 'ConnectionsForm' : 'PackageListForm');
      const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
      const {tab, rows} = addPackagesList(f, [record], '-3');
      f.activate(tab);
      const cell = rows.get(record).querySelectorAll('td')[0];
      cell.focus = () => { f.document.activeElement = cell; };
      let gestures = 0;
      cell.dispatchEvent = event => {
        gestures++;
        assert.equal(event.type, gesture === 'double_click' ? 'dblclick' : 'keydown');
        assert.equal(!!event.ctrlKey, gesture === 'ctrl_enter');
        assert.equal(!!event.altKey, gesture === 'alt_enter');
        assert.equal(!!event.shiftKey, gesture === 'shift_enter');
        if (change === 'change surviving list') {
          tab.tab.el.dom.querySelectorAll('.maptree-icon-packages')[0].className = 'maptree-icon-package';
        } else {
          removeWorkspaceTab(f, tab);
        }
        if (change === 'close another tab too') removeWorkspaceTab(f, f.card);
        f.activate(existing ?? f.addTab('-2', 'demo', 'package', f.pkg, 'PackageForm'));
      };
      const result = await workspaceTransition(f, 'package_list_activate', {gesture, row_id: 'row-1'});
      assert.equal(gestures, 1);
      assert.equal(result.status, succeeds ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result.error));
      if (succeeds) {
        assert.equal(result.output.active_tab_tid, barTid + ';tb-2');
        assert.deepEqual(result.output.tabs.map(entry => entry.tab_tid), [scenarioTid, barTid + ';tb-2']);
        assert.equal(result.output.tabs.find(entry => entry.active).form_tid, 'MF;TF-2;PackageListForm');
        assert.deepEqual(result.output.package_list_result, {
          activated: true, list_tab_tid: barTid + ';tb-3', package_index: 0, row_id: 'row-1',
        });
      } else {
        assert.equal(result.error.code, 'WORKSPACE_PACKAGE_LIST_CHANGED');
      }
    });
  }
});

test('Packages activation waits only on roots allowed for its gesture', async t => {
  for (const gesture of ['double_click', 'ctrl_enter']) {
    for (const overlay of [null, ...foreignOverlays]) {
      await t.test(gesture + ' / ' + (overlay ?? 'own roots'), async () => {
        const f = workspaceFixture();
        const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
        const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
        const {tab, rows} = addPackagesList(f, [record]);
        f.activate(tab);
        const cell = rows.get(record).querySelectorAll('td')[0];
        cell.focus = () => { f.document.activeElement = cell; };
        let gestures = 0;
        let polls;
        const modified = gesture === 'ctrl_enter';
        cell.dispatchEvent = event => {
          assert.equal(event.type, modified ? 'keydown' : 'dblclick');
          gestures++;
          if (overlay) {
            polls = transientWorkspaceOverlay(f, overlay);
            return;
          }
          const frames = [() => root, ...cardMasks(tab)];
          if (!modified) frames.push(...cardMasks(f.card).map(show => () => {
            f.activate(f.card);
            return show();
          }));
          let time = Date.now();
          f.globals.Date = class extends Date { static now() { return time; } };
          applyWorkspaceMasks(f, frames.map(show => () => {
            time += 25;
            return show();
          }), () => { time += 25; });
        };
        const result = await workspaceTransition(f, 'package_list_activate', {gesture, row_id: 'row-1'});
        assert.equal(result.status, overlay ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
        if (overlay) assert.equal(polls(), 0);
        else {
          assert.equal(result.output.package_list_result.activated, !modified);
          assert.equal(result.output.active_tab_tid, modified ? barTid + ';tb-8' : scenarioTid);
        }
        assert.equal(gestures, 1);
      });
    }
  }
});

test('closing the last tab and unloading its package waits for the new HomePage', async t => {
  for (const [close_mode, path] of [['close_clean_package', '/analyst/demo.lgp'],
    ['discard_package', '/analyst/demo.lgp'], ['discard_package', null]]) {
    for (const foreignMask of [false, true]) {
      const storage = path ? 'saved package' : 'draft';
      await t.test(close_mode + ' / ' + storage + ' / ' + (foreignMask ? 'foreign mask' : 'loading HomePage'), async () => {
        const f = workspaceFixture(path);
        const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
        const discard = close_mode === 'discard_package';
        f.pkg.Package = {};
        f.pkg.HasRunningNodes = () => false;
        f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => discard;
        const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
        const gestures = [];
        let mounted = false;
        const unload = prompt => {
          assert.equal(root.classList.contains('bg-mask-message'), true);
          root.classList.remove('bg-mask-message');
          prompt.dialog.remove();
          prompt.mask.remove();
          f.main.FMapTree.PackageNodes = {Count: 0, Items: () => null};
          const {home, render} = addPendingHome(f);
          const mask = foreignMask ? f.addElement(home.el.dom, 'div') : home.el.dom;
          applyWorkspaceMasks(f, [() => mask], () => {
            render();
            mounted = true;
          });
        };
        close.click = () => {
          gestures.push('close');
          removeWorkspaceTab(f, f.card);
          f.activate(null);
          const first = f.showCloseConfirm(null, {message: 'Закрыть также пакет?'});
          root.classList.add('bg-mask-message');
          first.yesButton.click = () => {
            assert.equal(root.classList.contains('bg-mask-message'), true);
            gestures.push('yes');
            if (!discard) return unload(first);
            first.dialog.remove();
            first.mask.remove();
            const second = f.showCloseConfirm(null, {message: 'Сохранить изменения в пакете?'});
            second.yesButton.click = () => assert.fail('Closing must never choose Save');
            const no = f.addElement(second.dialog, 'button', {tid: 'msgbox;tlb;no', text: 'Не сохранять', ext: {}});
            no.click = () => {
              gestures.push('discard');
              unload(second);
            };
          };
        };
        const result = await workspaceTransition(f, 'close', {tab_tid: scenarioTid, close_mode,
          ...(discard ? {confirm_discard: true} : {}),
        });
        assert.deepEqual(gestures, discard ? ['close', 'yes', 'discard'] : ['close', 'yes']);
        assert.equal(mounted, !foreignMask);
        if (foreignMask) {
          assert.equal(result.status, 'AMBIGUOUS');
          assert.equal(result.error.code, 'WORKSPACE_CLOSE_DIALOG_UNVERIFIED');
        } else {
          assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
          assert.equal(result.output.close_result, 'package_unloaded');
          assert.deepEqual(result.output.packages, []);
          assert.deepEqual(result.output.tabs.map(tab => tab.form_tid), ['MF;TF-3;HomePage']);
          assert.equal(result.output.blocked, false);
        }
      });
    }
  }
});

test('close and close_package await the original closing card and reject one-frame foreign overlays', async t => {
  for (const command of ['close', 'close_package']) {
    for (const overlay of [null, 'bg-mask-message', 'x-menu', 'x-message-box']) {
      await t.test(command + ' / ' + (overlay ?? 'own roots'), async () => {
        const f = workspaceFixture();
        const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
        const cascade = command === 'close_package';
        const keep = cascade ? f.addTab('-2', 'Начало', 'homepage')
          : f.addTab('-2', 'Сценарий', 'workflow', f.workflow);
        const close = f.addElement(f.tab, 'span', {className: 'x-tab-close-btn'});
        let gestures = 0;
        let polls = 0;
        const remove = () => {
          f.items.shift();
          f.tab.remove();
          f.card.el.dom.remove();
          f.activate(keep);
          if (cascade) f.main.FMapTree.PackageNodes = {Count: 0, Items: () => null};
          else applyWorkspaceMasks(f, cardMasks(keep), () => {});
        };
        close.click = () => {
          gestures++;
          if (overlay) {
            const blocker = f.addElement(f.document.body, 'div', {className: overlay});
            f.globals.setTimeout = resume => {
              polls++;
              blocker.remove();
              remove();
              queueMicrotask(resume);
            };
          } else applyWorkspaceMasks(f, [() => root, ...cardMasks(f.card)], remove);
        };
        f.pkg.Package = {};
        f.pkg.HasRunningNodes = () => false;
        f.prepReceipt.stepSession.nativeSession.IsPackageModified = () => false;
        f.main.FMapTree.ClosePackage = async (target, save, closeTabs) => {
          assert.equal(target, f.pkg);
          assert.equal(save, false);
          assert.equal(closeTabs, true);
          close.click();
          return true;
        };
        const result = await workspaceTransition(f, command, {tab_tid: scenarioTid});
        assert.equal(result.status, overlay ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(gestures, 1);
        assert.equal(polls, 0);
        if (!overlay) assert.equal(result.output.close_result, cascade ? 'package_unloaded' : 'tab_closed');
      });
    }
  }
});

test('select accepts only an exact connected mask root in the active document', async t => {
  const cases = {
    'no mask': () => {},
    'unrelated card': ({foreign}) => foreign.el.dom.classList.add('bg-mask-message'),
    'descendant': ({f, form}) => f.addElement(form, 'div', {className: 'bg-mask-message'}),
    'same data-tid': ({f, form}) => f.addElement(f.document.body, 'div', {
      tid: form.getAttribute('data-tid'), className: 'bg-mask-message',
    }),
    'disconnect during classification': ({form}) => {
      form.classList.add('bg-mask-message');
      const visible = form.checkVisibility.bind(form);
      let checks = 0;
      form.checkVisibility = () => {
        const result = visible();
        if (++checks === 2) form.remove();
        return result;
      };
    },
    'other document': ({f, form}) => {
      form.ownerDocument = {body: f.document.body};
      form.classList.add('bg-mask-message');
    },
    'x-mask': ({form}) => form.classList.add('bg-mask-message', 'x-mask'),
    'x-mask-msg': ({form}) => form.classList.add('bg-mask-message', 'x-mask-msg'),
    'role=empty': ({form}) => {
      form.classList.add('bg-mask-message');
      form.setAttribute('role', '');
    },
    'role=presentation': ({form}) => {
      form.classList.add('bg-mask-message');
      form.setAttribute('role', 'presentation');
    },
    'non-nested MF and card': ({root, target}) => {
      root.classList.add('bg-mask-message');
      target.el.dom.classList.add('bg-mask-message');
    },
    'nested MF and card': ({root, target}) => {
      root.classList.add('bg-mask-message');
      target.el.dom.classList.add('bg-mask-message');
    },
    'nested card and form': ({target, form}) => {
      target.el.dom.classList.add('bg-mask-message');
      form.classList.add('bg-mask-message');
    },
    'MF and two sibling tabs': ({f, root, target}) => {
      f.card.el.dom.style.display = '';
      for (const mask of [root, f.card.el.dom, target.el.dom]) mask.classList.add('bg-mask-message');
    },
    'MF and unrelated card': ({root, foreign}) => {
      root.classList.add('bg-mask-message');
      foreign.el.dom.classList.add('bg-mask-message');
    },
    'duplicate mask node': ({f, form}) => {
      form.classList.add('bg-mask-message');
      const query = f.document.querySelectorAll.bind(f.document);
      f.document.querySelectorAll = selector => {
        const nodes = query(selector);
        return selector === '.bg-mask-message,.x-mask,.x-mask-msg' && nodes.includes(form) ? [...nodes, form] : nodes;
      };
    },
  };
  for (const [name, placeMask] of Object.entries(cases)) {
    await t.test(name, async () => {
      const f = workspaceFixture();
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      if (name !== 'non-nested MF and card') root.appendChild(f.workspace.el.dom);
      const target = f.addTab('-2', 'Начало', 'homepage');
      const foreign = f.addTab('-3', 'О программе', 'about', null, 'About');
      const activate = target.tab.el.dom.click;
      let gestures = 0;
      let polls = 0;
      f.globals.setTimeout = resume => {
        polls++;
        assert.equal(gestures, 1);
        for (const mask of root.querySelectorAll('.bg-mask-message')) mask.classList.remove('bg-mask-message');
        root.classList.remove('bg-mask-message');
        queueMicrotask(resume);
      };
      target.tab.el.dom.click = () => {
        gestures++;
        activate();
        foreign.el.dom.style.display = '';
        placeMask({f, root, target, foreign, form: cardForm(target)});
      };
      const result = await workspaceTransition(f, 'select', {tab_tid: barTid + ';tb-2'});
      const waits = name.startsWith('nested ');
      const succeeds = name === 'no mask' || waits;
      assert.equal(result.status, succeeds ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result.error));
      if (succeeds) assert.equal(result.output.blocked, false);
      else assert.equal(result.error.code, 'WORKSPACE_UI_BLOCKED');
      assert.equal(gestures, 1);
      assert.equal(polls, waits ? 1 : 0);
    });
  }
});

const foreignOverlays = ['bg-mask-message', 'x-menu', 'x-message-box'];

function transientWorkspaceOverlay(f, className, firstReadOnly = false) {
  const blocker = f.addElement(f.document.body, 'div', {className});
  if (firstReadOnly) {
    const query = f.document.querySelectorAll.bind(f.document);
    let snapshots = 0;
    f.document.querySelectorAll = selector => {
      if (selector === '[data-tid]' && ++snapshots === 2) blocker.remove();
      return query(selector);
    };
  }
  let polls = 0;
  f.globals.setTimeout = resume => {
    polls++;
    blocker.remove();
    queueMicrotask(resume);
  };
  return () => polls;
}

test('the first AppMenu and navigator frames reject foreign overlays before following a command', async t => {
  for (const command of ['home', 'packages']) {
    for (const overlay of foreignOverlays) {
      await t.test(command + ' / ' + overlay, async () => {
        const f = workspaceFixture();
        let polls;
        let toggles = 0;
        let links = 0;
        let navigator;
        if (command === 'packages') {
          navigator = addPackagesNavigator(f, () => { polls = transientWorkspaceOverlay(f, overlay, true); });
        } else {
          const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
          const avatar = f.addElement(root, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnAvatar', ext: {}});
          avatar.click = () => {
            toggles++;
            const menu = f.addElement(root, 'div', {tid: 'MF;AppMenuForm', className: 'x-window', ext: {}});
            const choice = f.addElement(menu, 'button', {tid: 'MF;AppMenuForm;btnHomePage', text: 'Начало', ext: {}});
            choice.click = () => { links++; };
            polls = transientWorkspaceOverlay(f, overlay);
          };
        }
        const options = command === 'packages' ? {modifier: 'plain'} : {};
        const result = await workspaceTransition(f, command, options);
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(polls(), 0);
        assert.deepEqual(navigator ?? {navigator: toggles, link: links}, {navigator: 1, link: 0});
      });
    }
  }
});

test('picker cancellation waits for the captured origin and rejects foreign overlays before Cancel', async t => {
  for (const command of ['home_dialog_cancel', 'package_list_open_cancel']) {
    for (const overlay of [null, ...foreignOverlays]) {
      await t.test(command + ' / ' + (overlay ?? 'own roots'), async () => {
        const f = workspaceFixture();
        const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
        const record = {data: {id: 'row-1', Index: 0, Name: 'demo', Path: '/analyst/demo.lgp', PackageNode: f.pkg}};
        const fromList = command === 'package_list_open_cancel';
        const origin = fromList ? addPackagesList(f, [record]).tab : f.addTab('-2', 'Начало', 'homepage');
        f.activate(origin);
        const form = cardForm(origin);
        const suffix = fromList ? ';btnOpen' : ';btnOpenPackage';
        const open = fromList ? form.querySelectorAll('button').find(el => el.getAttribute('data-tid').endsWith(suffix))
          : f.addElement(form, 'button', {tid: form.getAttribute('data-tid') + suffix, ext: {}});
        let clicks = 0;
        let cancellations = 0;
        let polls;
        open.click = () => {
          clicks++;
          const backdrop = f.addElement(root, 'div', {className: 'x-mask'});
          const dialog = f.addElement(f.document.body, 'div', {tid: 'OpenDialogForm', className: 'x-window', ext: {
            modal: true, $className: 'bg.filedialog.view.OpenDialogForm',
          }});
          f.WindowManager.front = f.globals.Ext.getCmp(dialog.id);
          f.WindowManager.mask = {dom: backdrop};
          const cancel = f.addElement(dialog, 'button', {tid: 'OpenDialogForm;btnCancel', text: 'Отмена', ext: {}});
          cancel.click = () => {
            assert.equal([root, origin.el.dom, form].some(el => el.classList.contains('bg-mask-message')), false);
            cancellations++;
            dialog.remove();
            backdrop.remove();
          };
          if (overlay) polls = transientWorkspaceOverlay(f, overlay);
          else applyWorkspaceMasks(f, [() => root, () => origin.el.dom, ...(fromList ? [() => form] : [])], () => {});
        };
        const options = fromList ? {} : {dialog: 'open', modifier: 'plain'};
        const result = await workspaceTransition(f, command, options);
        assert.equal(result.status, overlay ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(clicks, 1);
        assert.equal(cancellations, overlay ? 0 : 1);
        if (overlay) assert.equal(polls(), 0);
      });
    }
  }
});

test('recent removal validates its Home before and after the single removal gesture', async t => {
  const lastRowCases = ['last row cleanup', 'wrong column on last row', 'foreign mask after file check'];
  const staleTotal = 'stale total';
  const staleLastTotal = 'stale total with last row cleanup';
  const rejectedStores = new Map([
    ['total above limit', {getTotalCount: () => 10001}],
    ['incomplete source rows', {getCount: () => 2}],
    ['remote filter', {remoteFilter: true}],
    ['remote sort', {remoteSort: true}],
    ['buffered store', {isBufferedStore: true}],
    ['paged store', {getPageSize: () => 25}],
    ['other proxy', {getProxy: () => ({type: 'memory'})}],
    ['active filter', {}],
  ]);
  for (const overlay of [null, ...foreignOverlays, 'recent clean', ...lastRowCases, staleTotal, staleLastTotal,
    ...rejectedStores.keys()]) {
    await t.test(overlay ?? 'own roots', async () => {
      const f = recentFixture();
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      const last = lastRowCases.includes(overlay) || overlay === staleLastTotal;
      if (last) f.rows.get(f.recent.pop()).row.remove();
      const storeOverride = rejectedStores.get(overlay);
      if (overlay === staleTotal || overlay === staleLastTotal || storeOverride) {
        const total = f.recent.length;
        Object.assign(f.store, {
          $className: 'Ext.data.Store', remoteFilter: false, remoteSort: false, isFiltered: () => true,
          getProxy: () => ({type: 'localstorage'}), getPageSize: () => 0, getTotalCount: () => total,
          getData: () => ({items: f.recent, getSource: () => ({items: [...f.recent]})}),
        });
      }
      if (overlay === 'foreign mask after file check') {
        const getFileInfo = f.files.GetFileInfo;
        let reads = 0;
        f.files.GetFileInfo = async () => {
          if (++reads === 2) f.addElement(f.document.body, 'div', {className: 'x-mask'});
          return getFileInfo();
        };
      }
      const record = f.recent[0];
      let cleanupMask;
      let menus = 0;
      let removals = 0;
      let polls;
      f.rows.get(record).cell.dispatchEvent = event => {
        assert.equal(event.type, 'contextmenu');
        menus++;
        f.select(record);
        const menu = f.addElement(f.document.body, 'div', {tid: 'mnRecentPackages', className: 'x-menu', ext: {}});
        const remove = f.addElement(menu, 'button', {tid: 'mnRecentPackages;mniRemoveRecord', ext: {}});
        applyWorkspaceMasks(f, [() => root, ...cardMasks(f.home)], () => {});
        remove.click = () => {
          removals++;
          f.recent.shift();
          f.rows.get(record).row.remove();
          f.rows.delete(record);
          menu.remove();
          if (storeOverride) {
            Object.assign(f.store, overlay === 'active filter'
              ? {getData: () => ({items: f.recent, getSource: () => ({items: [...f.recent, record]})})}
              : storeOverride);
            polls = () => 0;
          } else if (overlay === 'recent clean' || last) {
            const owner = overlay === 'wrong column on last row' ? 'colPackageName' : 'colActionClean';
            cleanupMask = addRecentCleanMask(f, f.home, owner);
            let waited = 0;
            f.globals.setTimeout = resume => { waited++; queueMicrotask(resume); };
            polls = () => waited;
          } else if (overlay && overlay !== staleTotal) polls = transientWorkspaceOverlay(f, overlay);
          else applyWorkspaceMasks(f, [() => root, ...cardMasks(f.home)], () => {});
        };
      };
      const options = {package_path: '/analyst/demo.lgp', row_id: 'recent-0'};
      const result = await workspaceTransition(f, 'recent_remove', options);
      const rejected = overlay && !['last row cleanup', staleTotal, staleLastTotal].includes(overlay);
      assert.equal(result.status, rejected ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
      if (rejected) {
        assert.equal(result.error.code, overlay === 'foreign mask after file check'
          ? 'WORKSPACE_TAB_CHANGED' : 'WORKSPACE_RECENT_SCOPE_CHANGED');
        assert.equal(polls(), 0);
      } else {
        assert.equal(result.output.file_unchanged, true);
        assert.equal(result.output.recent.length, last ? 0 : 1);
        if (last) {
          assert.equal(polls(), 0);
          assert.equal(cleanupMask.isConnected, true);
          assert.equal(result.output.blocked, false);
          const verify = () => invoke(f, 'recent_remove', {...options, observation_id: 'inspect'}, {verifyOnly: true});
          const proof = await verify();
          assert.equal(proof.status, 'SUCCEEDED', JSON.stringify(proof.error));
          assert.deepEqual(structuredClone(proof.output), structuredClone(result.output));
          const foreignMask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
          const blockedProof = await verify();
          assert.equal(blockedProof.status, 'AMBIGUOUS');
          assert.equal(blockedProof.error.code, 'WORKSPACE_TAB_PROOF_UNAVAILABLE');
          foreignMask.remove();
          const selected = await invoke(f, 'select', {observation_id: result.output.observation_id, tab_tid: scenarioTid});
          assert.equal(selected.status, 'SUCCEEDED', JSON.stringify(selected.error));
          f.activate(f.home);
          const inspected = await invoke(f, 'inspect');
          assert.equal(inspected.output.blocked, false);
          assert.deepEqual(inspected.output.recent, result.output.recent);
        }
      }
      assert.equal(menus, 1);
      assert.equal(removals, 1);
    });
  }
});

test('recent removal reaches empty Home when LocalStorage totalCount lags both removals', async () => {
  const f = recentFixture();
  const [first, last] = f.recent;
  let totalCount = 2;
  Object.assign(f.store, {
    $className: 'Ext.data.Store', remoteFilter: false, remoteSort: false,
    getProxy: () => ({type: 'localstorage'}), getPageSize: () => 0, getTotalCount: () => totalCount,
  });
  let cleanupMask;
  for (const record of [first, last]) {
    const {cell, row} = f.rows.get(record);
    cell.dispatchEvent = event => {
      assert.equal(event.type, 'contextmenu');
      f.select(record);
      const menu = f.addElement(f.document.body, 'div', {tid: 'mnRecentPackages', className: 'x-menu', ext: {}});
      const remove = f.addElement(menu, 'button', {tid: 'mnRecentPackages;mniRemoveRecord', ext: {}});
      remove.click = () => {
        f.recent.shift();
        row.remove();
        f.rows.delete(record);
        menu.remove();
        if (record === last) {
          totalCount = 1;
          cleanupMask = addRecentCleanMask(f, f.home);
        }
      };
    };
  }

  const before = await invoke(f, 'inspect');
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
  assert.equal(before.output.recent.length, 2);
  const remove = (record, observation) => invoke(f, 'recent_remove', {
    operation_id: 'remove-' + record.data.id, observation_id: observation.observation_id,
    package_path: record.data.FilePath, row_id: record.data.id,
  });
  const oneLeft = await remove(first, before.output);
  assert.equal(oneLeft.status, 'SUCCEEDED', JSON.stringify(oneLeft.error));
  assert.deepEqual(oneLeft.output.recent, before.output.recent.slice(1));
  assert.equal(oneLeft.output.file_unchanged, true);
  assert.equal(f.store.getCount(), 1);
  assert.equal(f.store.getTotalCount(), 2);

  const empty = await remove(last, oneLeft.output);
  assert.equal(f.store.getCount(), 0);
  assert.equal(f.store.getTotalCount(), 1);
  assert.equal(cleanupMask?.isConnected, true);
  assert.equal(empty.status, 'SUCCEEDED', JSON.stringify(empty.error));
  assert.deepEqual(empty.output.recent, []);
  assert.deepEqual(empty.output.tabs, before.output.tabs);
  assert.equal(empty.output.blocked, false);
  assert.equal(empty.output.file_unchanged, true);
});

test('recent removal accepts only same-second OpenDate truncation during LocalStorage sync', async t => {
  const withMilliseconds = '2026-01-01T10:00:29.041Z';
  const truncated = '2026-01-01T10:00:29.000Z';
  for (const [change, fields] of [
    ['truncate milliseconds', {OpenDate: new Date(truncated)}],
    ['different second', {OpenDate: new Date('2026-01-01T10:00:30.000Z')}],
    ['different milliseconds', {OpenDate: new Date('2026-01-01T10:00:29.042Z')}],
    ['different name', {PackageName: 'renamed'}],
    ['different path', {FilePath: '/analyst/other.lgp'}],
    ['different favorite', {Favorite: true}],
    ['different id', {id: 'renamed-id'}],
    ['different owner', {UserName: 'other-user'}],
    ['different order', {}],
  ]) {
    await t.test(change, async () => {
      const paths = ['/analyst/demo.lgp', '/analyst/copy.lgp'];
      if (change === 'different order') paths.push('/analyst/third.lgp');
      const f = recentFixture(workspaceFixture(), '', paths);
      f.globals.Date = Date;
      const [record, survivor] = f.recent;
      survivor.data.OpenDate = new Date(withMilliseconds);
      const {cell, row} = f.rows.get(record);
      const beforeTotal = f.recent.length;
      Object.assign(f.store, {
        $className: 'Ext.data.Store', remoteFilter: false, remoteSort: false,
        getProxy: () => ({type: 'localstorage'}), getPageSize: () => 0, getTotalCount: () => beforeTotal,
      });
      let removals = 0;
      cell.dispatchEvent = event => {
        assert.equal(event.type, 'contextmenu');
        f.select(record);
        const menu = f.addElement(f.document.body, 'div', {tid: 'mnRecentPackages', className: 'x-menu', ext: {}});
        const remove = f.addElement(menu, 'button', {tid: 'mnRecentPackages;mniRemoveRecord', ext: {}});
        remove.click = () => {
          removals++;
          f.recent.shift();
          row.remove();
          menu.remove();
          Object.assign(survivor.data, fields);
          if (change === 'different order') f.recent.reverse();
        };
      };
      const result = await workspaceTransition(f, 'recent_remove', {package_path: paths[0], row_id: 'recent-0'});
      assert.equal(removals, 1);
      if (change === 'truncate milliseconds') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.file_unchanged, true);
        assert.deepEqual(result.output.recent, [{
          id: 'recent-1', name: 'demo', path: paths[1], favorite: false, opened_at: truncated,
        }]);
      } else {
        assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
        assert.equal(result.error.code, 'WORKSPACE_RECENT_SCOPE_CHANGED');
      }
    });
  }
});

test('select requires a clean reread after reaching its target', async () => {
  const f = workspaceFixture();
  const target = f.addTab('-2', 'Начало', 'homepage');
  const getActive = f.workspace.getActiveTab;
  let gestures = 0;
  let reads = 0;
  target.tab.el.dom.click = () => {
    gestures++;
    f.activate(target);
    f.workspace.getActiveTab = () => {
      if (++reads === 2) cardForm(target).classList.add('bg-mask-message');
      return getActive();
    };
  };
  const result = await workspaceTransition(f, 'select', {tab_tid: barTid + ';tb-2'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WORKSPACE_TAB_CHANGED');
  assert.equal(gestures, 1);
  assert.equal(reads, 2);
});

test('scroll allows the main root and refuses a single card mask, menu or dialog', async t => {
  for (const overlay of [null, ...foreignOverlays]) {
    await t.test(overlay ?? 'main root', async () => {
      const f = workspaceFixture();
      const root = f.addElement(f.document.body, 'div', {tid: 'MF'});
      const scroller = f.addElement(f.root, 'div', {className: 'x-box-inner x-box-scroller-body-horizontal'});
      f.addElement(f.root, 'span', {className: 'x-box-scroller-right'});
      scroller.scrollWidth = 100;
      scroller.clientWidth = 50;
      let left = 0;
      let gestures = 0;
      let polls;
      Object.defineProperty(scroller, 'scrollLeft', {
        get: () => left,
        set: value => {
          gestures++;
          left = value;
          if (overlay === 'bg-mask-message') {
            applyWorkspaceMasks(f, [() => f.card.el.dom], () => {});
          } else if (overlay) polls = transientWorkspaceOverlay(f, overlay);
          else applyWorkspaceMasks(f, [() => root], () => {});
        },
      });
      const result = await workspaceTransition(f, 'scroll', {direction: 'right'});
      assert.equal(result.status, overlay ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result.error));
      if (overlay) assert.equal(result.error.code, 'WORKSPACE_TAB_CHANGED');
      if (polls) assert.equal(polls(), 0);
      assert.equal(gestures, 1);
      assert.equal(left, 20);
    });
  }
});

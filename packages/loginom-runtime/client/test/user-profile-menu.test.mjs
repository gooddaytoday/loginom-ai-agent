import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const toolbarTid = 'MF;cntMain;tlbMainToolbar';
const menuTid = 'MF;AppMenuForm';
const prefix = 'MF;TF-1';
const tabTid = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';

function setup(width = 48) {
  const f = createStudioFixture({tabTid, readOnly: true, account: 'test-user'});
  f.tab.rect = {x: 400, y: 0, width: 120, height: 28};
  const add = (root, tid, props = {}) => f.addElement(root, 'div', {tid, ...props});
  const button = (root, tid, props = {}) => add(root, tid, {ext: {getXType: () => 'button'}, ...props});
  const toolbar = add(f.document.body, toolbarTid);
  toolbar.rect = {x: 0, y: 0, width, height: 800};
  const expand = button(toolbar, toolbarTid + ';btnExpandCollapse', {
    className: 'bg-icon-main-toolbar-arrow-' + (width === 48 ? 'right' : 'left'),
  });
  expand.rect = {x: 0, y: 0, width, height: 20};
  const avatar = button(toolbar, toolbarTid + ';btnAvatar', {className: 'bg-logo-button'});
  avatar.rect = {x: 0, y: 24, width, height: 28};
  const caption = add(avatar, null, {className: 'x-btn-inner', text: 'Loginom'});
  caption.rect = {x: 28, y: 24, width: width === 48 ? 0 : 50, height: 28};
  f.card.el = {dom: add(f.document.body, prefix)};
  f.card.el.dom.rect = {x: 400, y: 30, width: 800, height: 750};
  f.globals.setTimeout = setTimeout;
  f.page.evaluate = async (code, arg) => structuredClone(await runInNewContext(
    typeof code === 'string' ? code : `(${code})(${JSON.stringify(arg)})`, f.globals,
  ));

  async function run(command, args = {}, {tool = 'dock_user_profile', activeTab = tabTid, id = command,
    deadlineMs = 1500, verify = false} = {}) {
    const op = findStudioOp(tool);
    assert.ok(op, `${tool} is registered in Dock`);
    const request = {operation_id: id, document_id: 'doc-1', workflow_id: 'wf-1', tab_tid: activeTab, command, ...args};
    validateActionParameters(op.tool.inputSchema, request);
    const {browserTask} = op.prepare(request, f.workspaceContext);
    const task = {...browserTask, operationId: id, deadline: Date.now() + deadlineMs};
    const code = verify ? '(' + op.verifyCode(task) + ')(page)' : op.browserCode(task);
    const result = await Function('page', 'return ' + code)(f.page);
    if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output);
    op.validateReceipt({parameters: task.parameters, checkpoint: browserTask}, result);
    return result;
  }

  return {...f, add, button, toolbar, expand, avatar, caption, run};
}

test('reads compact and expanded toolbar with avatar caption state and no package effect', async () => {
  for (const [width, expanded] of [[48, false], [150, true]]) {
    const result = await setup(width).run('menu_state');
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.toolbar, {width, expanded, avatar_visible: true, caption_visible: expanded});
    assert.equal(result.output.menu_open, false);
    assert.equal(result.output.package_saved, false);
    assert.equal(result.effect_possible, false);
  }
});

const shown = ['btnHomePage', 'btnHelp', 'btnQA', 'btnAbout', 'btnChangePassword', 'btnLock', 'btnLogOut'];
const hidden = ['btnAppearance', 'btnQuit', 'sepAppearance'];
const retired = ['txtVersion', 'btnCheckNewVersion', 'btnGoToNewVersion'];

function showMenu(f, title = 'test-user') {
  const panel = f.add(f.document.body, menuTid, {ext: {
    $className: 'bg.app.view.AppMenuForm', zIndexManager: f.WindowManager,
  }});
  panel.rect = {x: 150, y: 0, width: 220, height: 300};
  const header = f.add(panel, menuTid + ';p.h');
  const label = f.add(header, menuTid + ';p.h;p.t', {text: title});
  header.rect = label.rect = {x: 150, y: 0, width: 220, height: 28};
  const commands = Object.fromEntries([...shown, ...hidden].map(name => {
    const button = name === 'btnHomePage'
      ? f.addElement(panel, 'a', {tid: menuTid + ';' + name, text: name, ext: {getXType: () => 'button'}})
      : f.button(panel, menuTid + ';' + name, {text: name});
    button.rect = {x: 150, y: 32 + 28 * shown.indexOf(name), width: 220, height: 28};
    if (hidden.includes(name)) button.style.display = 'none';
    return [name, button];
  }));
  const mask = f.add(f.document.body, null, {className: 'x-mask'});
  mask.rect = {x: 150, y: 0, width: 1100, height: 800};
  f.document.body.appendChild(panel);
  f.WindowManager.front = f.components.get(panel.id);
  f.WindowManager.mask = {dom: mask};
  f.avatar.classList.add('x-btn-pressed');
  return {panel, mask, label, commands, close() {
    panel.remove();
    mask.remove();
    f.WindowManager.front = null;
    f.WindowManager.mask = null;
    f.avatar.classList.remove('x-btn-pressed');
  }};
}

test('opens and closes the existing app panel by avatar at both widths and checks private menu state', async () => {
  for (const width of [48, 150]) {
    const f = setup(width);
    let menu;
    f.avatar.click = () => {
      if (menu) {
        menu.close();
        menu = null;
      } else {
        menu = showMenu(f);
      }
    };
    const runPanel = (open, id) => f.run('panel', {panel: 'app', open}, {tool: 'dock_main_menu', id});
    assert.equal((await runPanel(true, 'open-app')).output.panel, 'app');
    const result = await f.run('menu_state');
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.menu, {
      title_status: 'matches',
      commands: Object.fromEntries([...shown.map(name => [name, 'enabled']), ...hidden.map(name => [name, 'hidden']),
        ...retired.map(name => [name, 'missing'])]),
      commands_match: true,
    });
    assert.equal(result.output.menu_open, true);
    assert.doesNotMatch(JSON.stringify(result), /test-user/);
    assert.equal((await runPanel(false, 'close-app')).output.panel, null);
    assert.equal((await f.run('menu_state', {}, {id: 'closed-menu'})).output.menu_open, false);
  }
});

test('presses Esc once with profile focus and verifies the same menu remains open', async () => {
  const f = setup();
  const {panel, commands} = showMenu(f);
  commands.btnHomePage.rect = {x: 155, y: 35, width: 180, height: 22};
  f.document.activeElement = commands.btnHomePage;
  let keys = 0;
  f.page.keyboard = {press: async key => {
    assert.equal(key, 'Escape');
    assert.ok(panel.contains(f.document.activeElement));
    keys++;
  }};
  const result = await f.run('probe_escape');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.escape_kept_menu_open, true);
  assert.equal(result.output.menu_open, true);
  assert.equal((await f.run('probe_escape', {}, {verify: true})).status, 'SUCCEEDED');
  assert.equal(keys, 1);
});

function showDiagram(f) {
  const form = f.add(f.card.el.dom, prefix + ';ModelForm');
  f.controller.FController.FView.el.dom = form;
  const diagram = f.add(form, prefix + ';ModelForm;cmpDiagram', {className: 'x-component x-focus'});
  form.rect = diagram.rect = {...f.card.el.dom.rect};
  return diagram;
}

test('opens the profile menu from the canvas and sends one Escape to Home without navigation', async () => {
  for (const width of [48, 150]) {
    const f = setup(width);
    const diagram = showDiagram(f);
    f.document.title = 'Scenario 1';
    f.document.activeElement = diagram;
    diagram.click = () => assert.fail('must not click the canvas');
    let menu;
    let avatarClicks = 0;
    let transfers = 0;
    f.avatar.click = () => {
      avatarClicks++;
      menu = showMenu(f);
      const {btnHomePage} = menu.commands;
      btnHomePage.click = () => assert.fail('must not navigate to Home');
      btnHomePage.focus = () => {
        assert.equal(f.document.activeElement, diagram);
        transfers++;
        f.document.activeElement = btnHomePage;
      };
    };
    const keys = [];
    f.page.keyboard = {press: async key => {
      assert.equal(f.document.activeElement, menu.commands.btnHomePage);
      keys.push(key);
    }};

    const opened = await f.run('panel', {panel: 'app', open: true}, {tool: 'dock_main_menu'});
    assert.equal(opened.status, 'SUCCEEDED', opened.error?.message);
    assert.equal(opened.output.panel, 'app');
    assert.equal(f.document.activeElement, diagram);
    assert.equal(f.document.elementFromPoint(800, 400), menu.mask);
    const observed = await f.run('menu_state');
    assert.equal(observed.status, 'SUCCEEDED', observed.error?.message);
    assert.equal(observed.output.menu_open, true);
    assert.equal(f.document.activeElement, diagram);

    const result = await f.run('probe_escape');
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.escape_kept_menu_open, true);
    assert.equal(result.output.tab_tid, tabTid);
    assert.equal(result.output.package_saved, false);
    assert.equal(f.document.title, 'Scenario 1');
    assert.equal((await f.run('probe_escape', {}, {verify: true})).status, 'SUCCEEDED');
    assert.deepEqual(keys, ['Escape']);
    assert.equal(transfers, 1);
    assert.equal(avatarClicks, 1);
  }
});

test('withholds Escape if the Home focus transfer fails or a dialog appears during it', async () => {
  for (const outcome of ['focus-unchanged', 'dialog-opened']) {
    const f = setup();
    f.document.activeElement = showDiagram(f);
    const {btnHomePage} = showMenu(f).commands;
    let transfers = 0;
    btnHomePage.focus = () => {
      transfers++;
      if (outcome === 'dialog-opened') {
        f.document.activeElement = btnHomePage;
        f.showErrorDialog();
      }
    };
    f.page.keyboard = {press: () => assert.fail('must not dispatch Escape')};

    const result = await f.run('probe_escape');
    assert.equal(result.status, 'NOT_APPLIED', outcome);
    assert.equal(result.error.code, 'USER_PROFILE_FOCUS_TRANSFER_UNVERIFIED', outcome);
    assert.equal(result.effect_possible, false);
    assert.equal(transfers, 1);
  }
});

test('refuses to transfer focus from body, another canvas, a canvas child or an editable canvas', async () => {
  for (const source of ['body', 'foreign-canvas', 'canvas-child', 'editable-canvas']) {
    const f = setup();
    const diagram = showDiagram(f);
    const {btnHomePage} = showMenu(f).commands;
    if (source === 'body') f.document.activeElement = f.document.body;
    if (source === 'foreign-canvas') {
      f.document.activeElement = f.add(f.document.body, 'MF;TF-2;ModelForm;cmpDiagram', {className: diagram.className});
    }
    if (source === 'canvas-child') f.document.activeElement = f.add(diagram, 'canvas-child');
    if (source === 'editable-canvas') {
      diagram.isContentEditable = true;
      f.document.activeElement = diagram;
    }
    btnHomePage.focus = () => assert.fail('must not transfer focus');
    f.page.keyboard = {press: () => assert.fail('must not dispatch Escape')};

    const result = await f.run('probe_escape');
    assert.equal(result.status, 'NOT_APPLIED', source);
    assert.equal(result.error.code, 'USER_PROFILE_FOCUS_REQUIRED', source);
    assert.equal(result.effect_possible, false);
  }
});

function showAbout(f) {
  const about = f.add(f.card.el.dom, prefix + ';About', {className: 'bg-about'});
  about.rect = {...f.card.el.dom.rect};
  const field = (name, text) => {
    const element = f.add(about, prefix + ';About;' + name, {text});
    element.rect = {...about.rect};
    return element;
  };
  field('lblPlatformEditionValue', 'Enterprise');
  field('lblVersionValue', '7.4.2');
  field('lblLegalCopyright', '© Loginom');
  return {about, field};
}

test('waits for the visible About update announcement and reads installation fields without following links', async () => {
  const f = setup();
  const {field} = showAbout(f);
  const update = field('lblCheckingVersion', 'Проверка наличия обновлений');
  const announcement = field('btnGoToNewVersion', 'Актуальная версия 7.5.1');
  announcement.style.display = 'none';
  announcement.click = () => assert.fail('must not follow an update link');
  setTimeout(() => {
    update.style.display = 'none';
    announcement.style.display = '';
  }, 70);

  const result = await f.run('about_state');
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.about, {
    form_tid: prefix + ';About', edition: 'Enterprise', version: '7.4.2', copyright: '© Loginom',
    update_status: 'new_version', latest_version: '7.5.1',
  });
  assert.equal(result.effect_possible, false);
});

test('uses section for About → Home → same About and verifies the Home form, title and closed menu', async () => {
  const f = setup();
  const {about, field} = showAbout(f);
  field('lblActualVersion', 'Установлена актуальная версия');

  const homeTabTid = tabTid.replace('tb-1', 'tb-2');
  const homePrefix = 'MF;TF-2';
  const homeTab = f.add(f.document.body, homeTabTid, {className: 'x-tab'});
  homeTab.rect = {x: 530, y: 0, width: 120, height: 28};
  const homeRoot = f.add(f.document.body, homePrefix);
  homeRoot.rect = {x: 400, y: 30, width: 800, height: 750};
  const homePage = f.add(homeRoot, homePrefix + ';HomePage');
  const disabledColumn = f.add(homePage, homePrefix + ';HomePage;colActionClean', {
    className: 'x-column-header x-item-disabled x-masked-relative x-masked',
  });
  const localMask = f.add(disabledColumn, null, {className: 'x-mask x-border-box'});
  localMask.rect = {...homeRoot.rect};
  const bar = f.add(homeRoot, homePrefix + ';NavigationBar');
  const nav = f.add(bar, homePrefix + ';NavigationBar;NavigationPanel');
  f.add(nav, homePrefix + ';cnrNaviMode;b.s_Начало', {text: 'Начало'});
  for (const el of [...homeRoot.querySelectorAll('[data-tid]')]) el.rect = {...homeRoot.rect};
  const homeCard = {el: {dom: homeRoot}, tab: {el: {dom: homeTab}}};
  homeRoot.remove();
  f.main.Items.Workspace.getActiveTab = () => f.tab.classList.contains('x-tab-active') ? f.card : homeCard;
  f.avatar.click = () => {
    const menu = showMenu(f);
    const activate = home => {
      menu.close();
      f.tab.className = home ? 'x-tab' : 'x-tab x-tab-active';
      homeTab.className = home ? 'x-tab x-tab-active' : 'x-tab';
      about.style.display = home ? 'none' : '';
      if (home) f.document.body.appendChild(homeRoot);
      else homeRoot.remove();
      f.document.title = home ? 'Начало · Loginom' : 'О программе · Loginom';
    };
    menu.commands.btnHomePage.click = () => activate(true);
    menu.commands.btnAbout.click = () => activate(false);
  };
  const initial = await f.run('about_state', {}, {id: 'first-about'});
  assert.equal(initial.status, 'SUCCEEDED', initial.error?.message);
  assert.equal(initial.output.about.update_status, 'up_to_date');
  const toHome = await f.run('section', {target: 'home'}, {tool: 'dock_main_menu', id: 'to-home'});
  assert.equal(toHome.status, 'SUCCEEDED', toHome.error?.code);
  const home = await f.run('menu_state', {}, {activeTab: homeTabTid});
  assert.equal(home.status, 'SUCCEEDED', home.error?.message);
  assert.equal(home.output.menu_open, false);
  assert.deepEqual(home.output.home, {title_matches: true, retained_about_form_tids: [initial.output.about.form_tid]});
  const back = await f.run('section', {target: 'about'}, {tool: 'dock_main_menu', activeTab: homeTabTid, id: 'back'});
  assert.equal(back.status, 'SUCCEEDED', back.error?.code);
  const again = await f.run('about_state', {}, {id: 'same-about'});
  assert.equal(again.output.menu_open, false);
  assert.equal(again.output.about.form_tid, initial.output.about.form_tid);
  assert.ok(about.isConnected);
});

test('observes profile, caption and floating Processes across the existing toolbar width gesture', async () => {
  const f = setup(150);
  const menu = showMenu(f);
  const floating = f.add(f.document.body, 'ConsoleForm', {ext: {$className: 'bg.app.view.ConsoleForm'}});
  floating.rect = {x: 400, y: 600, width: 400, height: 150};
  f.add(floating, 'ConsoleForm;ProgressForm').rect = {...floating.rect};
  let toggles = 0;
  f.expand.click = () => {
    toggles++;
    const expanded = toggles === 2;
    f.toolbar.rect.width = expanded ? 150 : 48;
    f.caption.rect.width = expanded ? 50 : 0;
    f.expand.className = 'bg-icon-main-toolbar-arrow-' + (expanded ? 'left' : 'right');
    if (!expanded) {
      menu.close();
      floating.remove();
    }
  };
  const before = await f.run('menu_state');
  assert.equal(before.output.floating_processes_visible, true);
  assert.equal(before.output.menu_open, true);
  for (const expanded of [false, true]) {
    const change = await f.run('toolbar_width', {expanded}, {tool: 'dock_main_menu', id: 'width-' + expanded});
    assert.equal(change.status, 'SUCCEEDED', change.error?.code);
    const after = await f.run('menu_state', {}, {id: 'state-' + expanded});
    assert.equal(after.status, 'SUCCEEDED', after.error?.message);
    assert.equal(after.output.toolbar.expanded, expanded);
    assert.equal(after.output.toolbar.caption_visible, expanded);
    assert.equal(after.output.menu_open, false);
    assert.equal(after.output.floating_processes_visible, false);
  }
  assert.equal(toggles, 2);
});

test('rejects Escape with foreign focus, a foreign dialog or an extra mask, without dispatching a key', async () => {
  for (const blocker of ['focus', 'dialog', 'mask']) {
    const f = setup();
    const {commands} = showMenu(f);
    f.document.activeElement = blocker === 'focus' ? f.tab : commands.btnHelp;
    if (blocker === 'dialog') f.showErrorDialog('test-user');
    if (blocker === 'mask') {
      const foreign = f.add(f.document.body, null, {className: 'x-column-header x-item-disabled x-masked'});
      f.add(foreign, null, {className: 'x-mask'});
    }
    f.page.keyboard = {press: () => assert.fail('must not dispatch Escape')};
    const result = await f.run('probe_escape');
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.effect_possible, false);
    assert.equal(result.error.code, blocker === 'focus' ? 'USER_PROFILE_FOCUS_REQUIRED' : 'USER_PROFILE_BLOCKED');
    assert.doesNotMatch(JSON.stringify(result), /test-user/);
  }
});

test('reports delayed menu closure after Escape and never replays the uncertain key', async () => {
  const f = setup();
  const menu = showMenu(f);
  f.document.activeElement = menu.commands.btnHomePage;
  let presses = 0;
  f.page.keyboard = {press: async () => {
    presses++;
    setTimeout(() => menu.close(), 70);
  }};
  const result = await f.run('probe_escape');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'USER_PROFILE_ESCAPE_CHANGED_MENU');
  assert.equal(result.effect_possible, true);
  assert.notEqual((await f.run('probe_escape')).status, 'SUCCEEDED');
  assert.equal(presses, 1);
});

test('distinguishes a visible failed update check, continued checking and no observed status', async () => {
  for (const expected of ['unavailable', 'checking', 'unobserved']) {
    const f = setup();
    const {field} = showAbout(f);
    const failed = field('lblUnknownVersion', expected === 'unobserved' ? '' : 'Не удалось проверить наличие обновлений');
    if (expected === 'checking') {
      failed.style.display = 'none';
      field('lblCheckingVersion', 'Проверка наличия обновлений');
    }
    const result = await f.run('about_state', {}, {deadlineMs: 850});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.about.update_status, expected);
    assert.equal(result.output.about.latest_version, null);
  }
  const f = setup();
  const result = await f.run('about_state');
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'USER_PROFILE_ABOUT_REQUIRED');
});

test('accepts distinct command states through actionRuntime and keeps a different title out of output and logs', async () => {
  const f = setup();
  const {panel, commands} = showMenu(f, 'synthetic-display-name');
  commands.btnHelp.disabled = true;
  commands.btnQuit.style.display = '';
  f.button(panel, menuTid + ';btnExtra');
  const events = [];
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace: f.workspaceContext.studioWorkspace,
    onRecord: async record => events.push(record),
    execute: async code => structuredClone(await runInNewContext(code)(f.page)),
  });
  const op = findStudioOp('dock_user_profile');
  const request = {operation_id: 'profile-runtime', document_id: 'doc-1', workflow_id: 'wf-1',
    tab_tid: tabTid, command: 'menu_state'};
  const result = await runtime.runStudioOp(op, request);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.menu.title_status, 'differs');
  assert.equal(result.output.menu.commands.btnHelp, 'disabled');
  assert.equal(result.output.menu.commands.btnQuit, 'enabled');
  assert.equal(result.output.menu.commands_match, false);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.doesNotMatch(JSON.stringify({result, events}), /test-user|synthetic-display-name|btnExtra/);
  assert.deepEqual(await runtime.runStudioOp(op, request), result);
  await assert.rejects(() => runtime.runStudioOp(op, {...request, command: 'lock'}), /Invalid parameters.command/);
});

test('rejects stale profile scenario identifiers before browser execution', async t => {
  const {workspaceContext} = setup();
  const {studioWorkspace} = workspaceContext;
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace,
    execute: async () => assert.fail('must not dispatch a browser action'),
  });
  const op = findStudioOp('dock_user_profile');
  const request = {document_id: 'doc-1', workflow_id: 'wf-1', tab_tid: tabTid, command: 'menu_state'};

  for (const [field, staleId] of [['document_id', 'previous-doc'], ['workflow_id', 'previous-wf']]) {
    await t.test(field, async () => {
      await assert.rejects(
        () => runtime.runStudioOp(op, {...request, operation_id: 'stale-' + field, [field]: staleId}),
        {message: `${field} does not match the prepared Studio scenario. `
          + 'Use the current identifiers from the latest successful dock_prepare for the intended scenario.'},
      );
    });
  }

  await t.test('workspace is not ready', async () => {
    studioWorkspace.metadata.workspaceReady = false;
    await assert.rejects(
      () => runtime.runStudioOp(op, {...request, operation_id: 'not-ready', document_id: 'previous-doc'}),
      {message: 'A matching prepared Studio scenario is required'},
    );
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const op = () => findStudioOp('dock_admin_inspect');
const request = (command, args = {}) => ({
  operation_id: 'admin-1', document_id: 'doc-1', workflow_id: 'wf-1', command, ...args,
});
const browser = (fx, command, args, timeout = 2_000) => {
  const operation = op();
  assert.ok(operation, 'Dock exposes dock_admin_inspect');
  const input = request(command, args);
  const {browserTask, parameters} = operation.prepare(input, fx.workspaceContext);
  const task = {...browserTask, operationId: input.operation_id, deadline: Date.now() + timeout};
  return {
    run: async () => {
      const result = await Function('page', 'return ' + operation.browserCode(task))(fx.page);
      operation.validateReceipt({parameters}, result);
      if (result.status === 'SUCCEEDED')
        validateActionParameters(operation.action.output_schema, result.output, 'output');
      return result;
    },
    verify: flags => Function('return ' + operation.verifyCode({
      ...task, deadline: Date.now() + timeout, ...flags,
    }))()(fx.page),
  };
};

test('a Designer session can inspect both admin entries without a writable package', async () => {
  const fx = createStudioFixture({readOnly: true});
  const result = await browser(fx, 'access_status').run();
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.access, {toolbar_visible: false, tree_visible: false});
  assert.equal(result.output.package_saved, false);
});

function adminFixture(name) {
  const fx = createStudioFixture({account: 'operator'});
  const tab = fx.addElement(fx.document.body, 'div', {tid: 'MF;Workspace;t.br;tb-2', className: 'x-tab x-tab-active'});
  fx.tab.classList.remove('x-tab-active');
  const root = fx.addElement(fx.document.body, 'div', {tid: 'MF;TF-2'});
  const formTid = 'MF;TF-2;' + name;
  const form = fx.addElement(root, 'div', {tid: formTid});
  fx.main.Items.Workspace.getActiveTab = () => ({tab: {el: {dom: tab}}, el: {dom: root}});
  fx.document.elementFromPoint = undefined;
  const add = (tid, ext, parent = form, options = {}) => fx.addElement(parent, 'div', {
    tid: formTid + ';' + tid, ext, ...options,
  });
  const button = (tid, click, ext = {}, parent = form, options) => {
    const el = add(tid, ext, parent, options);
    el.click = click;
    return el;
  };
  const grid = (tid, rows, storeOpts) => {
    let selected = [];
    const store = fx.makeStore(rows, storeOpts);
    const selection = {getSelection: () => selected, select: record => { selected = [record]; }};
    const cmp = {getStore: () => store, getSelectionModel: () => selection};
    const el = add(tid, cmp);
    return {el, cmp: fx.components.get(el.id), store, selection};
  };
  const modal = (tid, type = tid) => add(tid, {$className: 'bg.admin.view.' + type, modal: true}, fx.document.body, {
    className: 'x-window', attrs: {role: 'dialog'},
  });
  return {...fx, adminTab: tab, root, form, formTid, add, button, grid, modal,
    record: (data, id = data.Title) => ({data, getId: () => id})};
}

function adminRuntime(fx) {
  const {studioWorkspace} = fx.workspaceContext;
  return createActionRuntime({studioWorkspace, now: () => Date.now(), pinned: {actions: new Map(), selectors: new Map()},
    execute: code => {
      if (code.includes('function workspaceUiCapability(')) {
        const activeTabTid = fx.main.Items.Workspace.getActiveTab().tab.el.dom.getAttribute('data-tid');
        return {status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1',
          phase: 'observed', effect_possible: false, error: null, trace: [], output: {
            authenticated: true, origin: fx.globals.location.origin, loginom_build: fx.globals.bg.app.Version,
            workflow_ref: {...studioWorkspace.metadata.workflowRef, tab_tid: activeTabTid}, ui: {elements: []},
          }};
      }
      return Function('return ' + code)()(fx.page);
    }});
}

test('reads loaded users when ExtJS total is zero and cancels inspection of the exact user', async () => {
  const fx = adminFixture('UserListForm');
  const record = fx.record({Title: 'operator', DisplayName: 'Operator', AuthMode: 1, Roles: 3, MustChangePassword: false});
  fx.grid('cntTile;ListView', [record], {totalCount: 0});
  let cancellations = 0;
  fx.button('btnDelete', () => assert.fail('delete'), {disabled: true});
  fx.button('btnEdit', () => {
    const dialog = fx.modal('UserForm');
    fx.add('UserForm;edtLogin', {getValue: () => 'operator', readOnly: true}, dialog);
    fx.add('UserForm;cbxAuthMode', {getValue: () => 1}, dialog);
    fx.add('UserForm;edtPassword', {getValue: () => assert.fail('password value read')}, dialog);
    fx.button('UserForm;btnApply', () => assert.fail('apply'), {}, dialog);
    fx.button('UserForm;btnCancel', () => { cancellations++; dialog.remove(); }, {}, dialog);
  });
  const list = await browser(fx, 'users_list').run();
  assert.equal(list.status, 'SUCCEEDED');
  assert.equal(list.output.items.length, 1);
  assert.equal(list.output.items[0].Title, 'operator');
  const inspect = await browser(fx, 'user_inspect', {login: 'operator', operation_id: 'admin-2'}).run();
  assert.equal(inspect.status, 'SUCCEEDED');
  assert.equal(inspect.output.controls.btnDelete, true);
  assert.equal(inspect.output.editor.auth_mode.disabled, false);
  assert.equal(cancellations, 1);
});

test('cancels a user dialog that opens after the inspection budget expires', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout']});
  const fx = adminFixture('UserListForm');
  fx.globals.Date = Date;
  fx.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  fx.grid('cntTile;ListView', [fx.record({Title: 'operator'})]);
  fx.button('btnDelete', () => assert.fail('delete'), {disabled: true});
  let dialog;
  let cancellations = 0;
  fx.button('btnEdit', () => {
    setTimeout(() => {
      dialog = fx.modal('UserForm');
      fx.button('UserForm;btnCancel', () => { cancellations++; dialog.remove(); }, {}, dialog);
    }, 350);
  });

  const result = await browser(fx, 'user_inspect', {login: 'operator'}, 500).run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(cancellations, 1);
  assert.equal(dialog.isConnected, false);
  assert.equal(fx.prep.adminInspect, undefined);
});

test('verifies manual cleanup and allows the next inspection after a blocked user dialog', async t => {
  t.mock.timers.enable({apis: ['Date']});
  const fx = adminFixture('UserListForm');
  fx.globals.Date = Date;
  fx.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  fx.grid('cntTile;ListView', [fx.record({Title: 'operator'})]);
  fx.button('btnDelete', () => assert.fail('delete'), {disabled: true});
  let dialog;
  let error;
  let cancelClicks = 0;
  fx.button('btnEdit', () => {
    dialog = fx.modal('UserForm');
    error = fx.showErrorDialog();
    fx.button('UserForm;btnCancel', () => { cancelClicks++; dialog.remove(); }, {}, dialog);
    fx.document.elementFromPoint = () => error;
  });

  const inspect = browser(fx, 'user_inspect', {login: 'operator'}, 500);
  const failed = await inspect.run();
  assert.equal(failed.status, 'NOT_APPLIED');
  assert.equal(failed.cleanup_complete, false);

  const verify = () => inspect.verify({verifyCleanupOnly: true});
  assert.equal((await verify()).cleanup_complete, false);
  dialog.remove();
  assert.equal((await verify()).cleanup_complete, false);
  error.remove();
  fx.document.elementFromPoint = undefined;

  const recovered = await verify();
  assert.equal(recovered.status, 'NOT_APPLIED');
  assert.equal(recovered.effect_possible, false);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(cancelClicks, 0);
  const next = await browser(fx, 'users_list', {operation_id: 'admin-2'}).run();
  assert.equal(next.status, 'SUCCEEDED');
});

test('settings use category and name, strip the Python grouping marker and redact in the browser', async () => {
  const fx = adminFixture('ServerSettingsForm');
  const settings = [
    {Category: 'LDAP', Name: 'Port', Value: 389},
    {Category: 'Connection', Name: 'Port', Value: 80},
    {Category: '\u200bPython', Name: 'PythonEnvs', Value: ['venv']},
    {Category: 'LDAP', Name: 'Password', Value: '\u001b'.repeat(8), ReadOnly: true},
    {Category: 'OpenID', Name: 'OpenIDSecret', Value: 'fixture-only-opaque'},
    {Category: 'Log', Name: 'LogFileName', Value: '/fixture/log'},
    {Category: 'Connection', Name: 'Bind', Value: 'fixture-bind'},
    {Category: 'Connection', Name: 'UnixSocket', Value: '/fixture/socket'},
    {Category: 'Connection', Name: 'SSLCertificateFile', Value: '/fixture/cert'},
    {Category: 'Connection', Name: 'SSLPrivateKeyFile', Value: '/fixture/key'},
    {Category: 'OpenID', Name: 'AccessToken', Value: 'fixture-token'},
    {Category: 'Misc', Name: 'Unknown', Value: '\u001b'.repeat(8)},
  ];
  fx.grid('grdSettings', settings.map((row, i) => fx.record(row, i)));
  fx.button('btnSave', () => assert.fail('save'), {disabled: true});
  const list = await browser(fx, 'server_settings_list').run();
  assert.equal(list.status, 'SUCCEEDED');
  assert.equal(list.output.controls.btnSave, true);
  assert.equal(list.output.items.find(row => row.name === 'PythonEnvs').category, 'Python');
  assert.deepEqual(list.output.items.filter(row => row.name === 'Port').map(row => row.value), [389, 80]);
  const protectedRows = list.output.items.slice(3);
  assert.ok(protectedRows.every(row => row.present && !Object.hasOwn(row, 'value')));
  assert.equal(protectedRows[0].disabled, true);
  assert.doesNotMatch(JSON.stringify(list), /fixture-|\/fixture|\\u001b/);
  const search = await browser(fx, 'server_settings_search', {
    operation_id: 'settings-2', query: 'port', category: 'Connection', column: 'name',
  }).run();
  assert.equal(search.status, 'SUCCEEDED');
  assert.deepEqual(search.output.items.map(row => row.value), [80]);
  const hidden = await browser(fx, 'server_settings_search', {
    operation_id: 'settings-3', query: 'fixture-only', column: 'value',
  }).run();
  assert.deepEqual(hidden.output.items, []);
});

function dispatcherFixture({onSend = () => {}} = {}) {
  const fx = adminFixture('SessionsManagerForm');
  fx.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  const packageRow = fx.record({NodeType: 2, Executing: false, Percent: 30, Path: 'draft.lgp'}, 'client/package');
  const client = fx.record({NodeType: 1, SessionType: 2, Executing: true,
    iconCls: 'bg-TBGManagedSessionType-mstClient'}, 'client');
  const group = fx.record({NodeType: 1, iconCls: 'bg-TBGManagedSessionType-mstShared'}, 'group');
  const root = fx.record({}, 'root');
  root.childNodes = [client, group];
  client.childNodes = [packageRow];
  group.childNodes = [];
  packageRow.childNodes = [];
  const {cmp, store, selection} = fx.grid('trpSessions', []);
  store.getRoot = () => root;
  const rows = new Map();
  let sent = 0;
  let cancelled = 0;
  let broadcast = false;
  let onOpen = () => {};
  for (const record of [client, group, packageRow]) {
    const row = fx.add('fixture-row-' + record.getId());
    rows.set(row, record);
    row.dispatchEvent = () => {
      const menu = fx.addElement(fx.document.body, 'div', {className: 'x-menu', ext: {hide: () => menu.remove()}});
      const addItem = (tid, click, ext = {}) => {
        const item = fx.addElement(menu, 'div', {tid, ext});
        item.click = click;
      };
      addItem('mn;btnSendMessage', () => {
        menu.remove();
        const dialog = fx.addElement(fx.document.body, 'div', {className: 'x-window x-message-box', ext: {modal: true}});
        const box = (tid, ext, text) => fx.addElement(dialog, 'div', {tid, ext, text});
        box('msgbox;p.h;p.t', {}, broadcast ? 'Отправить сообщение всем' : 'Отправить сообщение пользователю');
        let value = '';
        box('msgbox;cnt;cnt;txtarea', {setValue: next => { value = next; }, getValue: () => value});
        box('msgbox;tlb;ok', {}).click = () => {
          sent++;
          dialog.remove();
          onSend();
        };
        box('msgbox;tlb;cancel', {}).click = () => { cancelled++; dialog.remove(); };
        onOpen();
      }, {disabled: record !== client});
      addItem('mn;btnSendMessageToAll', () => assert.fail('broadcast'));
      addItem('mn;btnClose', () => assert.fail('close session'));
      addItem('mn;btnStop', () => assert.fail('stop session'), {disabled: record !== client});
    };
  }
  cmp.getView = () => ({
    getNode: record => [...rows].find(([, candidate]) => candidate === record)?.[0],
    getRecord: row => rows.get(row),
  });
  fx.button('btnMaintenance', () => assert.fail('maintenance'));
  return {...fx, group, selection, counts: () => ({sent, cancelled}),
    retargetWhenOpening: () => { onOpen = () => selection.select(group); },
    showBroadcastDialog: () => { broadcast = true; }};
}

test('reads nested dispatcher rows and inspects controls without clicking session actions', async () => {
  const fx = dispatcherFixture();
  const list = await browser(fx, 'sessions_list').run();
  assert.equal(list.status, 'SUCCEEDED');
  const pkg = list.output.items.find(row => row.key === 'client/package');
  assert.equal(pkg.Executing, false);
  assert.equal(pkg.effective_executing, true);
  assert.equal(pkg.parent_key, 'client');
  const found = await browser(fx, 'sessions_search', {operation_id: 'dispatcher-2', query: 'draft.lgp'}).run();
  assert.deepEqual(found.output.items, [pkg]);
  const inspect = await browser(fx, 'session_inspect', {operation_id: 'dispatcher-3', target_session: 'group'}).run();
  assert.equal(inspect.status, 'SUCCEEDED');
  assert.equal(inspect.output.controls.btnSendMessage, true);
  assert.deepEqual(fx.counts(), {sent: 0, cancelled: 0});
});

test('sends only to an exact live session and confirms the bounded text with one gesture', async () => {
  const fx = dispatcherFixture();
  const args = {target_session: 'client', text: 'a'.repeat(5000)};
  for (const mode of ['preview', 'cancel', 'send']) {
    const invocation = browser(fx, 'send_message', {...args, mode, operation_id: mode});
    const result = await invocation.run();
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.effect_possible, mode === 'send');
    assert.deepEqual(result.output.message, {
      target_session: 'client', mode, character_count: 5000, confirmed: mode === 'send',
    });
    assert.deepEqual(await invocation.verify(), result);
  }
  assert.deepEqual(fx.counts(), {sent: 1, cancelled: 2});
  const group = await browser(fx, 'send_message', {...args, mode: 'send', target_session: 'group', operation_id: 'deny'}).run();
  assert.equal(group.status, 'NOT_APPLIED');
  assert.deepEqual(fx.counts(), {sent: 1, cancelled: 2});
  assert.throws(() => browser(fx, 'send_message', {...args, mode: 'send', text: args.text + 'b'}), /1–5000/);
  assert.throws(() => browser(fx, 'send_message', {mode: 'send', text: args.text}), /arguments/);
});

test('a change of recipient before confirmation cancels the private message', async () => {
  const fx = dispatcherFixture();
  fx.retargetWhenOpening();
  const result = await browser(fx, 'send_message', {mode: 'send', target_session: 'client', text: 'Probe'}).run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(fx.counts(), {sent: 0, cancelled: 1});
});

test('executor releases an unsent private message after manual cleanup', async () => {
  const fx = dispatcherFixture();
  const error = fx.showErrorDialog();
  const runtime = adminRuntime(fx);
  const refused = await runtime.runStudioOp(op(), request('send_message', {
    mode: 'send', target_session: 'client', text: 'Probe',
  }));
  assert.equal(refused.cleanup_complete, false);
  assert.deepEqual(fx.counts(), {sent: 0, cancelled: 0});
  const next = () => runtime.runStudioOp(op(), request('access_status', {operation_id: 'admin-2'}));
  await assert.rejects(next, /Resolve the pending Dock operation/);

  fx.adminTab.classList.remove('x-tab-active');
  fx.tab.classList.add('x-tab-active');
  fx.main.Items.Workspace.getActiveTab = () => fx.card;
  const recover = async () => {
    const observed = await runtime.observe({scope: 'all'});
    return runtime.recover('admin-1', {strategy: 'accept_observed_state', recoveryOperationId: 'recover-message',
      observationId: observed.output.observation_id});
  };
  await assert.rejects(recover, /does not prove/);
  assert.ok(error.isConnected);
  error.remove();

  const recovered = await recover();
  assert.equal(recovered.status, 'NOT_APPLIED');
  assert.equal(recovered.effect_possible, false);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.effect_possible, false);
  assert.equal((await next()).status, 'SUCCEEDED');
  assert.deepEqual(fx.counts(), {sent: 0, cancelled: 0});
});

test('executor recovers a sent private message after manual cleanup without resending', async t => {
  t.mock.timers.enable({apis: ['Date']});
  let error;
  let mask;
  const fx = dispatcherFixture({onSend: () => {
    error = fx.showErrorDialog();
    mask = fx.addElement(fx.document.body, 'div', {className: 'x-mask-msg'});
  }});
  fx.globals.Date = Date;
  fx.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const runtime = adminRuntime(fx);
  const failed = await runtime.runStudioOp(op(), request('send_message', {
    mode: 'send', target_session: 'client', text: 'Probe',
  }));
  assert.equal(failed.status, 'AMBIGUOUS');
  assert.equal(failed.effect_possible, true);
  assert.equal(failed.cleanup_complete, false);
  assert.deepEqual(fx.counts(), {sent: 1, cancelled: 0});
  const next = () => runtime.runStudioOp(op(), request('access_status', {operation_id: 'admin-2'}));
  await assert.rejects(next, /Resolve the pending Dock operation/);

  fx.adminTab.classList.remove('x-tab-active');
  fx.tab.classList.add('x-tab-active');
  fx.main.Items.Workspace.getActiveTab = () => fx.card;
  const recover = async () => {
    const observed = await runtime.observe({scope: 'all'});
    return runtime.recover('admin-1', {strategy: 'accept_observed_state', recoveryOperationId: 'recover-message',
      observationId: observed.output.observation_id});
  };
  await assert.rejects(recover, /does not prove/);
  assert.ok(error.isConnected && mask.isConnected);
  error.remove();
  await assert.rejects(recover, /does not prove/);
  assert.ok(mask.isConnected);
  mask.remove();

  const recovered = await recover();
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(recovered.effect_possible, true);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(recovered.output.package_saved, false);
  assert.deepEqual(recovered.output.message, {
    target_session: 'client', mode: 'send', character_count: 5, confirmed: true,
  });
  assert.equal((await next()).status, 'SUCCEEDED');
  assert.deepEqual(fx.counts(), {sent: 1, cancelled: 0});
});

test('opens the Navigator to check the admin branch for a Designer and closes it afterwards', async () => {
  const fx = createStudioFixture({readOnly: true});
  fx.document.elementFromPoint = undefined;
  let nav;
  const toggle = fx.addElement(fx.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnNavigator'});
  toggle.click = () => {
    if (nav?.isConnected) nav.remove();
    else {
      nav = fx.addElement(fx.document.body, 'div', {tid: 'MF;MapTreeForm', className: 'x-window', ext: {modal: true}});
      fx.addElement(nav, 'div', {tid: 'MF;MapTreeForm;colNavigation_Сервер>Файлы;TreeText'});
    }
  };
  const result = await browser(fx, 'access_status').run();
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.access, {toolbar_visible: false, tree_visible: false});
  assert.equal(nav.isConnected, false);
});

test('navigates through the Admin breadcrumb and opens the exact tile', async () => {
  const fx = adminFixture('ServerSettingsForm');
  fx.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  const crumb = fx.addElement(fx.root, 'button', {tid: 'MF;TF-2;cnrNaviMode;b.s_Сервер>Администрирование'});
  crumb.click = () => {
    fx.form.remove();
    const start = fx.addElement(fx.root, 'div', {tid: 'MF;TF-2;AdminStartForm'});
    const tile = fx.addElement(start, 'span', {tid: 'MF;TF-2;AdminStartForm;cntTile;ListView;headercontainer;title_1',
      text: 'Общие папки'});
    tile.dispatchEvent = event => {
      assert.equal(event.type, 'dblclick');
      start.remove();
      fx.addElement(fx.root, 'div', {tid: 'MF;TF-2;SharedDirectoriesForm'});
    };
  };
  const result = await browser(fx, 'navigate', {section: 'shared_directories'}).run();
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.section, 'shared_directories');
});

test('user search reports rendered highlights independently from the selected record', async () => {
  const fx = adminFixture('UserListForm');
  const login = fx.record({Title: 'login-one', DisplayName: 'Chosen Person'});
  const other = fx.record({Title: 'login-two', DisplayName: 'Other Person'});
  const {selection} = fx.grid('cntTile;ListView', [login, other]);
  selection.select(other);
  fx.button('tbrActions;btnSearch', () => {
    const search = fx.addElement(fx.document.body, 'div', {className: 'bg-buttonmenu-form'});
    const loginOption = fx.record({name: 'Логин', value: 'Title'});
    const nameOption = fx.record({name: 'Полное имя', value: 'DisplayName'});
    let selected;
    let query;
    fx.add('GridMenuItemController;cbxColumns', {
      getStore: () => ({getRange: () => [loginOption, nameOption]}),
      displayField: 'name', valueField: 'value', select: row => { selected = row; }, getSelection: () => selected,
    }, search);
    fx.add('GridMenuItemController;fldInput', {setValue: value => { query = value; }, getValue: () => query}, search);
    fx.button('GridMenuItemController;btnApply', () => {
      assert.equal(selected, nameOption);
      assert.equal(query, 'Chosen');
      fx.addElement(fx.form, 'span', {className: 'bg-gridmenu-searched', text: 'Chosen'});
      search.remove();
    }, {}, search);
  });
  const result = await browser(fx, 'users_search', {column: 'full_name', query: 'Chosen'}).run();
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.search, {column: 'full_name', highlighted_count: 1,
    selected: 'login-two', selection_matches: false});
});

test('shared-directory filters preserve Everyone and restore permission rows before cancelling', async () => {
  const fx = adminFixture('SharedDirectoriesForm');
  const folder = fx.record({Title: 'team-folder'});
  const everyone = fx.record({Title: 'Everyone', DisplayName: 'Все', Granted: true, Data: {UserKind: 2}});
  const user = fx.record({Title: 'sample-user', DisplayName: 'Sample Person', Granted: false});
  const {selection} = fx.grid('grdSharedDirectories', [folder]);
  fx.grid('grdPermissions', [everyone]);
  selection.select(folder);
  let cancelled = false;
  fx.button('btnEdit', () => {
    const dialog = fx.modal('SharedDirectoryForm');
    fx.add('SharedDirectoryForm;edtName', {getValue: () => 'team-folder', readOnly: true}, dialog);
    fx.add('SharedDirectoryForm;edtPath', {getValue: () => assert.fail('path value read'), readOnly: true}, dialog);
    const allRows = [everyone, user];
    let shown = allRows;
    const store = fx.makeStore(allRows);
    store.getCount = () => shown.length;
    store.getRange = () => shown;
    store.getData = () => ({items: shown, getSource: () => ({items: allRows})});
    fx.add('SharedDirectoryForm;grdUsers', {getStore: () => store}, dialog);
    for (const [tid, key] of [['txtLoginFilterField', 'Title'], ['txtFullNameFilterField', 'DisplayName']]) {
      let value = '';
      const input = fx.add('SharedDirectoryForm;' + tid, {
        getValue: () => value,
        setValue: next => {
          value = next;
          shown = allRows.filter(row => row.data[key].toLowerCase().includes(next.toLowerCase()));
        },
      }, dialog);
      fx.button('SharedDirectoryForm;' + tid + ';trg_ClearFilterTrigger', () => {
        value = '';
        shown = allRows;
      }, {}, input);
    }
    fx.button('SharedDirectoryForm;btnApply', () => assert.fail('apply'), {}, dialog);
    fx.button('SharedDirectoryForm;btnCancel', () => { cancelled = true; dialog.remove(); }, {}, dialog);
  });
  const list = await browser(fx, 'shared_dirs_list').run();
  assert.equal(list.status, 'SUCCEEDED');
  assert.equal(list.output.editor.permissions[0].UserKind, 2);
  const result = await browser(fx, 'shared_dir_inspect', {operation_id: 'dirs-2', directory: 'team-folder',
    login_filter: 'Everyone', full_name_filter: 'Sample'}).run();
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.editor.everyone_present, true);
  assert.deepEqual(result.output.editor.path, {read_only: true, disabled: false});
  assert.deepEqual(result.output.editor.filters.map(filter => [filter.filtered_count, filter.restored_count]), [[1, 2], [1, 2]]);
  assert.equal(cancelled, true);
});

test('closes each nested settings editor and cancels its original cell without saving', async () => {
  const fx = adminFixture('ServerSettingsForm');
  const kinds = [
    ['UserRoleNameMap', 'RoleMapingForm'],
    ['ClaimsToVariables', 'ClaimsToVariablesForm', 'StringListEditorForm'],
    ['AllowedImageURLs', 'AllowURLsForm'],
    ['AllowedLinkURLs', 'AllowURLsForm'],
    ['PythonEnvs', 'StringListEditorForm'],
  ];
  const rows = kinds.map(([Name]) => fx.record({Category: '\u200bGroup', Name, Value: null}, Name));
  const {cmp} = fx.grid('grdSettings', rows);
  const column = {dataIndex: 'Value'};
  let editor;
  let closed = 0;
  let cancelled = 0;
  const plugin = {
    startEdit(record, actualColumn) {
      assert.equal(actualColumn, column);
      this.editing = true;
      this.context = {record, column};
      editor = fx.add('grdSettings;tbl;celleditor');
      fx.button('grdSettings;tbl;celleditor;list;trg_roles', () => {
        const [, tid, type = tid] = kinds.find(([name]) => name === record.data.Name);
        const dialog = fx.modal(tid, type);
        if (tid === 'AllowURLsForm') fx.add(tid + ';rbAny', {getValue: () => false}, dialog);
        else fx.add(tid + ';' + (tid === 'RoleMapingForm' ? 'grdPermissions' : 'grdList'), {
          getStore: () => fx.makeStore([fx.record({})]),
        }, dialog);
        fx.button(tid + (tid === 'AllowURLsForm' ? ';p.h;close' : ';btnCancel'), () => {
          closed++;
          dialog.remove();
        }, {}, dialog);
      }, {}, editor);
    },
    cancelEdit() {
      cancelled++;
      this.editing = false;
      editor.remove();
    },
  };
  cmp.findPlugin = name => name === 'cellediting' ? plugin : null;
  cmp.getColumnManager = () => ({getColumns: () => [column]});
  fx.button('btnSave', () => assert.fail('save'), {disabled: true});
  for (const [name, kind] of kinds) {
    const result = await browser(fx, 'server_settings_inspect_editor', {operation_id: name, category: 'Group', name}).run();
    assert.equal(result.status, 'SUCCEEDED', name);
    assert.equal(result.output.editor.kind, kind);
  }
  assert.equal(closed, kinds.length);
  assert.equal(cancelled, kinds.length);
});

test('executor verifies manual settings cleanup from the original scenario tab', async t => {
  t.mock.timers.enable({apis: ['Date']});
  const fx = adminFixture('ServerSettingsForm');
  fx.globals.Date = Date;
  fx.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const {cmp} = fx.grid('grdSettings', [fx.record({Category: '\u200bPython', Name: 'PythonEnvs', Value: []})]);
  const column = {dataIndex: 'Value'};
  let cell;
  let dialog;
  let cancelDialog;
  let error;
  const plugin = {
    startEdit(record) {
      this.editing = true;
      this.context = {record, column};
      cell = fx.add('grdSettings;tbl;celleditor');
      fx.button('grdSettings;tbl;celleditor;list;trg_roles', () => {
        dialog = fx.modal('StringListEditorForm');
        cancelDialog = fx.button('StringListEditorForm;btnCancel', () => dialog.remove(), {}, dialog);
        error = fx.showErrorDialog();
        fx.document.elementFromPoint = () => error;
      }, {}, cell);
    },
    cancelEdit() {
      this.editing = false;
      cell.remove();
    },
  };
  cmp.findPlugin = name => name === 'cellediting' ? plugin : null;
  cmp.getColumnManager = () => ({getColumns: () => [column]});
  const save = fx.button('btnSave', () => assert.fail('save'), {disabled: true});

  const runtime = adminRuntime(fx);
  const run = (command, args) => runtime.runStudioOp(op(), request(command, args));
  const failed = await run('server_settings_inspect_editor', {category: 'Python', name: 'PythonEnvs'});
  assert.equal(failed.status, 'NOT_APPLIED');
  assert.equal(failed.cleanup_complete, false);
  assert.ok(error.isConnected && dialog.isConnected && plugin.editing);
  const next = () => run('access_status', {operation_id: 'admin-2'});
  await assert.rejects(next, /Resolve the pending Dock operation/);
  const recover = async () => {
    const observed = await runtime.observe({scope: 'all'});
    return runtime.recover('admin-1', {strategy: 'accept_observed_state', recoveryOperationId: 'recover-settings',
      observationId: observed.output.observation_id});
  };
  await assert.rejects(recover, /Observe the original module tab/);
  fx.adminTab.classList.remove('x-tab-active');
  fx.tab.classList.add('x-tab-active');
  fx.main.Items.Workspace.getActiveTab = () => fx.card;
  for (const element of [fx.root, fx.form, save, cell]) element.style.display = 'none';

  // The error and nested dialog are still open, then only the nested dialog, then the cell editor.
  await assert.rejects(recover, /does not prove/);
  error.remove();
  fx.document.elementFromPoint = undefined;
  await assert.rejects(recover, /does not prove/);
  cancelDialog.click();
  await assert.rejects(recover, /does not prove/);
  plugin.cancelEdit();
  const saveModel = fx.components.get(save.id);
  saveModel.disabled = false;
  await assert.rejects(recover, /does not prove/);
  saveModel.disabled = true;

  const recovered = await recover();
  assert.equal(recovered.status, 'NOT_APPLIED');
  assert.equal(recovered.effect_possible, false);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(fx.main.Items.Workspace.getActiveTab(), fx.card);
  assert.equal((await next()).status, 'SUCCEEDED');
});

test('refuses and cancels a message dialog whose title indicates broadcast', async () => {
  const fx = dispatcherFixture();
  fx.showBroadcastDialog();
  const result = await browser(fx, 'send_message', {mode: 'send', target_session: 'client', text: 'Probe'}).run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(fx.counts(), {sent: 0, cancelled: 1});
});

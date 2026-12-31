import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime, redactStudioForLog } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const op = () => findStudioOp('dock_connection_firebird');

test('Firebird admission and nested receipts omit database data in the executor journal', () => {
  assert.ok(op(), 'dock_connection_firebird is registered');
  const action_key = 'connection.firebird';
  const checkpoint = { account: 'studio-account-marker', origin: 'https://studio.example.test' };
  const admitted = { phase: 'studio_op_admitted', action_key, checkpoint, parameters: {
    action: 'read', label: 'selector-marker', settings: { connection_string: 'admission-marker' },
  } };
  const receipt = {
    action_key, action_revision: '1', operation_id: 'firebird-request', status: 'SUCCEEDED',
    cleanup_complete: true, effect_possible: false, phase: 'verified', trace: [], checkpoint,
    output: {
      label: 'label-marker', settings: { connection_string: 'db.example.test/3050:db.fdb', login: 'login-marker' },
      tested_settings: { comment: 'tested-marker', password: 'synthetic-password-marker' }, properties: [{ value: 'property-marker' }],
      connection_dialog_state: { initial_database: 'dialog-marker' }, unknown_detail: { value: 'extra-marker' },
      package_saved: false,
    },
  };
  const inspected = { output: { operation: { recovery: { outcome: receipt } } } };
  const journal = [redactStudioForLog(admitted), redactStudioForLog(inspected), op().redactForLog(receipt)];
  const serialized = JSON.stringify(journal);
  for (const value of ['selector', 'admission', 'label', 'login', 'tested', 'property', 'dialog', 'extra']) {
    assert.ok(!serialized.includes(value + '-marker'), value);
  }
  assert.ok(!serialized.includes('db.example.test'));
  assert.ok(!serialized.includes('synthetic-password-marker'));
  assert.deepEqual(journal[0].checkpoint, checkpoint);
  assert.deepEqual(journal[1].output.operation.recovery.outcome.checkpoint, checkpoint);
  assert.equal(receipt.output.settings.connection_string, 'db.example.test/3050:db.fdb');
});

test('Firebird admits a writable draft with a native TCP address and refuses credentials and invalid timeouts', () => {
  const { workspaceContext } = createStudioFixture();
  const request = { operation_id: 'firebird-request', document_id: 'doc-1', workflow_id: 'wf-1', action: 'create' };
  const settings = { connection_string: 'db.example.test/3050:db.fdb', character_set: 'UTF8', busy_timeout: 2073600 };
  const prepared = op().prepare({ ...request, settings }, workspaceContext);
  assert.deepEqual(prepared.browserTask.parameters.settings, settings);
  assert.throws(() => op().prepare({ ...request, settings: { ...settings, busy_timeout: 2073601 } }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, settings: { password: 'synthetic-marker' } }, workspaceContext));
  for (const connection_string of ['https://db.example.test/one', 'db.example.test/70000:db.fdb',
    'operator:example@db.example.test', 'db.example.test:../db.fdb', 'db.example.test:db.fdb?token=marker']) {
    assert.throws(() => op().prepare({ ...request, settings: { connection_string } }, workspaceContext),
      error => !error.message.includes(connection_string));
  }
});

const sampleId = 'e0000000-0000-4000-8000-000000000001';
const fixtureAddress = 'db.example.test/3050:db.fdb';

function firebirdFixture({
  connectionString = fixtureAddress, status = 0, icon = 'fbunidacdbconnection', testFailure,
} = {}) {
  const f = createStudioFixture();
  const { document, globals, pkg, workflow, controller, components } = f;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm';
  const F = W + ';IBUniDACDBConnectionWizard';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} };
  workflow.ParentNode = module;
  controller.FController.FDiagram = { FNodes: { FCollection: [] } };
  const connections = module.FConnectionsNode, scenario = controller.FController;
  const actions = new Map(), edits = new Map(), clicks = [], journal = [];
  let tick = Date.now(), chosen, sequence = 0;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const tid = el => el.getAttribute('data-tid');
  const cmp = el => components.get(el.id);
  const el = (parent, name, ext = {}, text = '', className = '') => {
    const node = f.addElement(parent, 'div', { tid: name, ext, text, className });
    const query = node.querySelectorAll.bind(node);
    node.querySelectorAll = css => {
      const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[match[1]];
      return query('[data-tid]').filter(child => tid(child)[method](match[2]));
    };
    return node;
  };
  const decorateBody = document.body.querySelectorAll.bind(document.body);
  document.body.querySelectorAll = css => {
    const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
    const method = match && { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[match[1]];
    return match ? decorateBody('[data-tid]').filter(child => tid(child)[method](match[2])) : decorateBody(css);
  };
  const button = (parent, name, fn, text = '') => {
    const node = el(parent, tid(parent) + ';' + name, {}, text);
    actions.set(node, fn);
    return node;
  };

  const moduleRoot = el(document.body, prefix);
  const listRoot = el(document.body, C);
  const defaults = { label_mode: true, comment: '', login: 'user',
    login_prompt: true, without_client: false, system_tables: false, quote_names: true, character_set: 'UTF8',
    clear_pool_on_deactivate: false, single_session: false, busy_timeout: 0 };
  const records = [];
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), {
    FView: { el: { dom: listRoot } },
    ListView: { getNode: record => record.element, getRecord: el => records.find(record => record.element === el) },
  });
  const addCard = (path, status, icon) => {
    const id = sampleId.slice(0, -1) + (records.length + 1);
    const model = { ParentNode: connections, Visibility: 0, FConnectionNode: { Guid: Promise.resolve(id) } };
    const settings = { ...defaults, connection_string: path, title: path || 'Firebird' };
    const record = { settings, data: { Data: model, IconCls: 'bg-vendor-icon-' + icon, Group: 'Firebird',
      Title: settings.title, ConnectionPath: path, GeneratedTitle: true, ConnectionStatus: status, Deletable: true } };
    record.element = button(listRoot, 'row-' + records.length, () => { chosen = record; });
    records.push(record);
    view.Store = { ...f.makeStore(records), getRange: () => [...records] };
    return record;
  };
  const record = addCard(connectionString, status, icon);
  const tree = el(listRoot, C + ';pnlConnectionsTree');
  const vendor = button(tree, 'headercontainer;text_Источники_данных>Базы_данных>Firebird;TreeText',
    () => addCard('', 0, 'fbunidacdbconnection'), 'Firebird');
  const leaf = { data: { iconCls: 'bg-vendor-icon-fbunidacdbconnection' } };
  view.Items = { pnlConnectionsTree: { getView: () => ({ findItemByChild: el => el,
    getRecord: el => el === vendor ? leaf : null }) } };
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const crumb = el(document.body, prefix + ';cnrNaviMode;b.s_Demo', { _node: { data: { node: module } } });
  actions.set(crumb, () => navigate(module, { FView: { el: { dom: moduleRoot } } }));
  button(moduleRoot, 'ListView;headercontainer;title_Подключения', () => navigate(connections, view), 'Подключения');
  button(moduleRoot, 'ListView;headercontainer;title_Scenario', () => navigate(workflow, scenario), 'Scenario');
  navigate(workflow, scenario);
  globals.bg.ext = { GetSelectedGridRecords: () => chosen ? [chosen] : [], GetStoreSource: store => store };
  globals.Ext.Msg = {};
  const msg = (message, options, title = '') => {
    const root = el(document.body, 'msgbox', {}, '', 'x-window x-message-box');
    Object.assign(globals.Ext.Msg, { el: { dom: root }, cfg: {}, getTitle: () => title, title,
      msg: { el: { dom: el(root, 'msgbox;cnt;cnt;cmp', {}, message) } } });
    components.set(root.id, globals.Ext.Msg);
    for (const [name, text, after] of options) {
      button(root, 'tlb;' + name, () => { root.remove(); after?.(); }, text);
    }
  };

  const open = () => {
    const { settings, data } = chosen, model = data.Data;
    const wizard = el(document.body, W), form = el(wizard, F), values = { ...settings };
    navigate({ ParentNode: model }, { FModelNode: model.FConnectionNode });
    const peds = {
      connection_string: 'DatabasePath', login: 'Login', password: 'Password', login_prompt: 'LoginPrompt',
      system_tables: 'SystemTables', quote_names: 'QuotedObjectNames', without_client: 'WithoutClient',
      character_set: 'CharacterSet', clear_pool_on_deactivate: 'ClearPoolOnDeactivate',
      single_session: 'SingleConnectionMode', busy_timeout: 'BusyTimeout',
    };
    let busyDisabled = false;
    const autoTitle = () => { if (values.label_mode) values.title = values.connection_string || 'Firebird'; };
    for (const [name, suffix] of Object.entries({
      title: 'fldLabel', label_mode: 'cbxConnectionTitleMode', comment: 'fldDescription',
      ...Object.fromEntries(Object.entries(peds).map(([field, ped]) => [field, 'ped' + ped + ';ValueControl'])),
    })) {
      const field = el(form, F + ';' + suffix, {
        getValue: () => { assert.notEqual(name, 'password'); return values[name]; },
        disabled: ['login_prompt', 'without_client', 'password'].includes(name),
      });
      const input = el(field, tid(field) + ';InputEl');
      input.type = name === 'password' ? 'password' : 'text';
      cmp(field).inputEl = { dom: input };
      const control = cmp(field);
      if (name === 'busy_timeout' || name === 'clear_pool_on_deactivate') {
        Object.defineProperty(control, 'disabled', { get: () => name === 'busy_timeout' ? busyDisabled : values.single_session });
      }
      edits.set(input, value => {
        if (value !== undefined) values[name] = name === 'busy_timeout' ? Number(value) : value;
        if (name === 'connection_string') autoTitle();
      });
      const choices = { label_mode: [['Автоматическая метка', true], ['Пользовательская метка', false]],
        character_set: [['UTF8', 'UTF8'], ['WIN1251', 'WIN1251']] }[name];
      if (choices) button(field, 'trg_picker', () => {
        const picker = el(document.body, tid(field) + ';boundlist');
        Object.assign(control, { isExpanded: true, getPicker: () => ({ el: { dom: picker } }),
          valueField: 'value', displayField: 'text',
          getStore: () => f.makeStore(choices.map(([text, value]) => ({ get: key => key === 'text' ? text : value }))),
        });
        for (const [text, value] of choices) {
          const option = button(picker, text, () => { picker.remove(); values[name] = value; autoTitle(); }, text);
          option.classList.add('x-boundlist-item');
        }
      });
      if (typeof values[name] === 'boolean' && name !== 'label_mode') {
        button(field, 'DisplayEl', () => {
          assert.equal(Boolean(cmp(field).disabled), false);
          values[name] = !values[name];
          if (name === 'single_session') busyDisabled = !values[name];
        });
      }
    }
    const pathField = form.children.find(el => tid(el).endsWith('pedDatabasePath;ValueControl'));
    button(pathField, 'trg_picker', () => {
      const dialog = el(document.body, F + ';pedDatabasePath;InterbasePathForm',
        { $className: 'bg.wizards.connection.view.InterbasePathForm' }, '', 'x-window');
      const path = { mode: 'remote', server: 'stale.example.test', database: 'stale.fdb', protocol: 0 };
      for (const [mode, suffix] of [['local', 'rbLocal'], ['remote', 'rbRemote']]) {
        const radio = el(dialog, tid(dialog) + ';' + suffix, { getValue: () => path.mode === mode });
        button(radio, 'DisplayEl', () => { path.mode = mode; });
      }
      for (const [name, suffix] of [['server', 'txtPathServer'], ['database', 'txtPathTable']]) {
        const field = el(dialog, tid(dialog) + ';' + suffix, { getValue: () => path[name] });
        const input = el(field, tid(field) + ';InputEl');
        cmp(field).inputEl = { dom: input };
        edits.set(input, value => { path[name] = value; });
      }
      el(dialog, tid(dialog) + ';cbxPathProtocol', { getValue: () => path.protocol });
      button(dialog, 'btnApply', () => {
        values.connection_string = path.mode === 'local' ? path.database : path.server + ':' + path.database;
        dialog.remove();
      });
      button(dialog, 'btnCancel', () => dialog.remove(), 'Отмена');
    });
    const discard = () => { wizard.remove(); navigate(connections, view); };
    button(wizard, 'btnDone', () => {
      autoTitle();
      // Studio keeps the applied clearing flag when the control is locked at Done.
      if (values.single_session) values.clear_pool_on_deactivate = settings.clear_pool_on_deactivate;
      Object.assign(settings, values);
      Object.assign(data, { Title: values.title, GeneratedTitle: values.label_mode, ConnectionPath: values.connection_string });
      discard();
    });
    button(form, 'btnTestConnection', () => {
      if (!values.connection_string) {
        msg('Тестирование соединения. Не указана строка подключения', [['ok', 'OK']]);
        return;
      }
      if (testFailure) {
        msg(testFailure, [['ok', 'OK']], 'Тестирование соединения');
        return;
      }
      const root = el(document.body, 'DBLoginPromptForm',
        { $className: 'bg.app.view.DBLoginPromptForm' }, '', 'x-window');
      for (const [name, value] of [['edtDatabasePath', values.connection_string], ['edtDatabaseTag', values.title]]) {
        el(root, tid(root) + ';' + name, { getValue: () => value, readOnly: true });
      }
      const password = el(root, tid(root) + ';edtPassword', { getValue: () => assert.fail('Read password') });
      const input = el(password, tid(password) + ';InputEl');
      input.type = 'password';
      cmp(password).inputEl = { dom: input };
      button(root, 'btnApply', () => assert.fail('Submitted DB login'), 'Подключиться');
      button(root, 'btnCancel', () => root.remove(), 'Отмена');
    });
    button(wizard, 'btnClose', () => msg('Вы действительно хотите закрыть мастер настройки?',
      [['yes', 'Да', discard], ['no', 'Нет']]));
  };
  button(listRoot, 'tbrActions;btnConfigConnection', () => {
    if (chosen.data.ConnectionStatus !== 1) return open();
    msg('Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?', [
      ['yes', 'Да', () => { chosen.data.ConnectionStatus = 2; open(); }],
      ['no', 'Да, больше не спрашивать', () => assert.fail('Changed a global Studio preference')],
      ['cancel', 'Нет'],
    ]);
  });
  const removeCard = () => {
    const target = chosen;
    msg('Действительно удалить подключение ' + target.data.Title + '?', [
      ['yes', 'Удалить', () => {
        target.element.remove();
        records.splice(records.indexOf(target), 1);
        view.Store = { ...f.makeStore(records), getRange: () => [...records] };
        chosen = null;
      }],
      ['no', 'Нет'],
    ], 'Удаление подключения');
  };
  const deleteButton = button(listRoot, 'tbrActions;btnDeleteConnection', removeCard);
  view.FCustomItems = { btnDeleteConnection: cmp(deleteButton) };
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      selector = selector.replace(/:visible$/, '');
      const css = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const node = document.querySelectorAll(css).find(node => node.checkVisibility());
      assert.ok(node, css);
      const click = async options => {
        if (options.trial) return;
        clicks.push(tid(node));
        actions.get(node)();
      };
      let draft;
      return { click, dblclick: click, fill: async value => { draft = value; },
        press: async key => { assert.equal(key, 'Tab'); edits.get(node)(draft); } };
    },
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: entry => journal.push(entry),
  });
  return { clicks, journal, settings: record.settings, record, records, async run(action, args = {}) {
    const outcome = await runtime.runStudioOp(op(), {
      operation_id: 'firebird-' + ++sequence, document_id: 'doc-1', workflow_id: 'wf-1',
      action, ...(action !== 'create' && { connection_id: sampleId }), ...args,
    });
    if (outcome.cleanup_complete) assert.equal(controller.Node.data.node, workflow);
    assert.ok(!clicks.some(tid => /btnSave|btnExecute/.test(tid)));
    return outcome;
  } };
}

test('explicit Firebird read returns the verified address and locked login controls, while the journal omits both', async () => {
  const fixture = firebirdFixture();
  const out = await fixture.run('read');
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.settings.connection_string, fixtureAddress);
  assert.equal(out.output.settings.login_prompt, true);
  assert.equal(out.output.settings.editable.password, false);
  assert.equal(out.effect_possible, false);
  assert.equal(out.output.package_saved, false);
  assert.ok(!JSON.stringify(fixture.journal).includes(fixtureAddress));
});

test('editing Firebird settings uses the visible flags, validates dependencies and reopens the applied card', async () => {
  const fixture = firebirdFixture();
  const settings = { title: 'Firebird example', comment: 'Line one\nLine two', login: 'demo_login',
    character_set: 'WIN1251', system_tables: true, quote_names: false, clear_pool_on_deactivate: true };
  const out = await fixture.run('update', { settings });
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  for (const [name, value] of Object.entries(settings)) assert.equal(out.output.settings[name], value, name);
  assert.equal(out.output.settings.label_mode, 'custom');
  assert.equal(out.output.settings.connection_string, fixtureAddress);
  assert.equal(out.output.settings.editable.clear_pool_on_deactivate, true);

  const single = await fixture.run('update', { settings: { single_session: true, busy_timeout: 2073600 } });
  assert.equal(single.status, 'SUCCEEDED', JSON.stringify(single));
  assert.equal(single.output.settings.single_session, true);
  assert.equal(single.output.settings.busy_timeout, 2073600);
  assert.equal(single.output.settings.clear_pool_on_deactivate, true);
  assert.equal(single.output.settings.editable.clear_pool_on_deactivate, false);
  assert.equal(single.output.settings.character_set, 'WIN1251');

  const changed = await fixture.run('update', {
    settings: { single_session: false, busy_timeout: 0, clear_pool_on_deactivate: false },
  });
  assert.equal(changed.status, 'SUCCEEDED', JSON.stringify(changed));
  assert.equal(changed.output.settings.single_session, false);
  assert.equal(changed.output.settings.busy_timeout, 0);
  assert.equal(changed.output.settings.clear_pool_on_deactivate, false);
  assert.equal(changed.output.settings.editable.clear_pool_on_deactivate, true);
});

test('switching a Firebird pool with clearing disabled to a single session preserves that flag', async () => {
  const fixture = firebirdFixture();
  const out = await fixture.run('update', { settings: { single_session: true, busy_timeout: 9 } });
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.settings.single_session, true);
  assert.equal(out.output.settings.busy_timeout, 9);
  assert.equal(out.output.settings.clear_pool_on_deactivate, false);
  assert.equal(out.output.settings.editable.clear_pool_on_deactivate, false);
});

test('LAB-10506: Firebird refuses to apply a clearing change on entering single-session mode', async () => {
  const fixture = firebirdFixture();
  fixture.settings.clear_pool_on_deactivate = true;
  fixture.settings.busy_timeout = 9;
  const original = { ...fixture.settings };
  const out = await fixture.run('update', {
    settings: { single_session: true, clear_pool_on_deactivate: false, busy_timeout: 9, quote_names: false },
  });
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.error.code, 'FIREBIRD_POOL_MODE_REQUIRED');
  assert.match(out.error.message, /single_session:false.*single_session:true/);
  assert.equal(out.effect_possible, false);
  assert.equal(out.cleanup_complete, true);
  assert.deepEqual(fixture.settings, original);
  assert.ok(!fixture.clicks.some(tid => /btnDone|pedClearPoolOnDeactivate|pedSingleConnectionMode|pedQuotedObjectNames/.test(tid)));

  const pool = await fixture.run('update', { settings: { single_session: false, clear_pool_on_deactivate: false } });
  assert.equal(pool.status, 'SUCCEEDED', JSON.stringify(pool));
  assert.equal(pool.output.settings.clear_pool_on_deactivate, false);
  assert.equal(pool.output.settings.single_session, false);
  const single = await fixture.run('update', { settings: { single_session: true } });
  assert.equal(single.status, 'SUCCEEDED', JSON.stringify(single));
  assert.equal(single.output.settings.clear_pool_on_deactivate, false);
  assert.equal(single.output.settings.single_session, true);
});

test('Firebird refuses enabling clearing together with a persisted switch to a single session', async () => {
  const fixture = firebirdFixture();
  const original = { ...fixture.settings };
  const out = await fixture.run('update', {
    settings: { clear_pool_on_deactivate: true, single_session: true, quote_names: false },
  });
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.error.code, 'FIREBIRD_POOL_MODE_REQUIRED');
  assert.equal(out.effect_possible, false);
  assert.equal(out.cleanup_complete, true);
  assert.deepEqual(fixture.settings, original);
  assert.ok(!fixture.clicks.some(tid => /btnDone|pedClearPoolOnDeactivate|pedSingleConnectionMode|pedQuotedObjectNames/.test(tid)));
});

test('incompatible Firebird creation is refused before adding a card', async () => {
  const fixture = firebirdFixture({ status: 1 });
  const out = await fixture.run('create', {
    settings: { connection_string: fixtureAddress, single_session: true, clear_pool_on_deactivate: true, busy_timeout: 9 },
  });
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.error.code, 'FIREBIRD_POOL_MODE_REQUIRED');
  assert.equal(out.effect_possible, false);
  assert.equal(out.cleanup_complete, true);
  assert.deepEqual(fixture.clicks, []);
  assert.equal(fixture.records.length, 1);
  assert.equal(fixture.record.data.ConnectionStatus, 1);
});

test('changing a locked Firebird clearing flag is rejected before editing or testing', async () => {
  for (const action of ['update', 'cancel', 'test']) {
    const fixture = firebirdFixture();
    fixture.settings.single_session = true;
    fixture.settings.clear_pool_on_deactivate = true;
    const original = { ...fixture.settings };
    const out = await fixture.run(action, {
      settings: { clear_pool_on_deactivate: false, quote_names: false },
    });
    assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
    assert.equal(out.error.code, 'FIREBIRD_POOL_MODE_REQUIRED');
    assert.equal(out.effect_possible, false);
    assert.equal(out.cleanup_complete, true);
    assert.deepEqual(fixture.settings, original);
    assert.ok(!fixture.clicks.some(tid => /btnDone|btnTestConnection|pedClearPoolOnDeactivate|pedQuotedObjectNames/.test(tid)));
  }
});

for (const clearPool of [false, true]) {
  test(`repeating Firebird clearing ${clearPool} succeeds when entering and staying in a single session`, async () => {
    const fixture = firebirdFixture();
    fixture.settings.clear_pool_on_deactivate = clearPool;
    const settings = { single_session: true, clear_pool_on_deactivate: clearPool };
    const switched = await fixture.run('update', { settings });
    assert.equal(switched.status, 'SUCCEEDED', JSON.stringify(switched));
    assert.equal(switched.output.settings.single_session, true);
    assert.equal(switched.output.settings.clear_pool_on_deactivate, clearPool);
    assert.equal(switched.output.settings.editable.clear_pool_on_deactivate, false);
    assert.ok(!fixture.clicks.some(tid => tid.includes('pedClearPoolOnDeactivate')));

    const clicksBefore = fixture.clicks.length;
    const repeated = await fixture.run('update', { settings });
    assert.equal(repeated.status, 'SUCCEEDED', JSON.stringify(repeated));
    assert.deepEqual(repeated.output.settings, switched.output.settings);
    const repeatedClicks = fixture.clicks.slice(clicksBefore);
    assert.ok(!repeatedClicks.some(tid => /pedClearPoolOnDeactivate|pedSingleConnectionMode/.test(tid)));
    assert.equal(repeatedClicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
  });
}

test('a refused Firebird clearing change still reports an authorized deactivation', async () => {
  const fixture = firebirdFixture({ status: 1 });
  const out = await fixture.run('update', { allow_deactivate: true, settings: {
    single_session: true, clear_pool_on_deactivate: true,
  } });
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.equal(out.error.code, 'FIREBIRD_POOL_MODE_REQUIRED');
  assert.equal(out.effect_possible, true);
  assert.equal(out.cleanup_complete, true);
  assert.equal(out.output.deactivated_for_edit, true);
  assert.equal(out.output.connection_id, sampleId);
  assert.equal(fixture.record.data.ConnectionStatus, 2);
  assert.ok(!fixture.clicks.some(tid => /btnDone|pedClearPoolOnDeactivate|pedSingleConnectionMode/.test(tid)));
});

test('cancel discards Firebird changes and confirms the previous settings in a reopened wizard', async () => {
  const fixture = firebirdFixture();
  const out = await fixture.run('cancel', {
    settings: { connection_string: 'other.example.test:trial.fdb', quote_names: false,
      clear_pool_on_deactivate: true, single_session: true, busy_timeout: 9 },
  });
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.rolled_back, true);
  assert.equal(out.output.settings.connection_string, fixtureAddress);
  assert.equal(out.output.settings.quote_names, true);
  assert.equal(out.output.settings.single_session, false);
  assert.equal(out.output.settings.clear_pool_on_deactivate, false);
  assert.equal(out.output.settings.busy_timeout, 0);
  assert.equal(out.effect_possible, false);
  assert.equal(fixture.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
  assert.ok(fixture.clicks.some(tid => tid.includes('pedClearPoolOnDeactivate')));
  assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnDone')));
});

test('the Firebird address builder replaces stale values and proves the applied TCP address', async () => {
  const fixture = firebirdFixture();
  const connection_dialog = { action: 'apply', mode: 'remote', protocol: 'tcp',
    server: 'other.example.test/3051', database: 'examples/trial.fdb' };
  const out = await fixture.run('update', { connection_dialog });
  const expected = 'other.example.test/3051:examples/trial.fdb';
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.settings.connection_string, expected);
  assert.equal(out.output.settings.title, expected);
  assert.deepEqual(out.output.connection_dialog_state, { initial_matches_source: false, applied_string: expected });
  assert.ok(!JSON.stringify(out).includes('stale'));
});

test('the Firebird wizard test cancels the owned login prompt and reports that live verification did not occur', async () => {
  const fixture = firebirdFixture();
  fixture.settings.clear_pool_on_deactivate = true;
  const out = await fixture.run('test', {
    settings: { connection_string: 'other.example.test:trial.fdb', single_session: true, busy_timeout: 9 },
  });
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.test_passed, false);
  assert.equal(out.output.test_error_category, 'login_required');
  assert.equal(out.output.live_verified, false);
  assert.equal(out.output.settings.connection_string, fixtureAddress);
  assert.equal(out.output.settings.single_session, false);
  assert.equal(out.output.settings.clear_pool_on_deactivate, true);
  assert.equal(out.output.settings.busy_timeout, 0);
  assert.equal(out.output.tested_settings.connection_string, 'other.example.test:trial.fdb');
  assert.equal(out.output.tested_settings.single_session, true);
  assert.equal(out.output.tested_settings.clear_pool_on_deactivate, true);
  assert.equal(out.output.tested_settings.busy_timeout, 9);
  assert.equal(out.output.tested_settings.editable.clear_pool_on_deactivate, false);
  assert.ok(fixture.clicks.includes('DBLoginPromptForm;btnCancel'));
  assert.ok(!fixture.clicks.includes('DBLoginPromptForm;btnApply'));
});

for (const clearPool of [true, false]) {
  test(`Firebird test reports draft clearing ${clearPool} in a single session and verifies rollback`, async () => {
    const fixture = firebirdFixture();
    fixture.settings.clear_pool_on_deactivate = !clearPool;
    const out = await fixture.run('test', {
      settings: { clear_pool_on_deactivate: clearPool, single_session: true, busy_timeout: 9 },
    });
    assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
    assert.equal(out.output.test_error_category, 'login_required');
    assert.equal(out.output.tested_settings.clear_pool_on_deactivate, clearPool);
    assert.equal(out.output.tested_settings.single_session, true);
    assert.equal(out.output.tested_settings.busy_timeout, 9);
    assert.equal(out.output.tested_settings.editable.clear_pool_on_deactivate, false);
    assert.equal(out.output.settings.clear_pool_on_deactivate, !clearPool);
    assert.equal(out.output.settings.single_session, false);
    assert.equal(out.output.settings.busy_timeout, 0);
    assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnDone')));
  });
}

test('create adds exactly one Firebird card through the database catalog and verifies the configured copy', async () => {
  const fixture = firebirdFixture();
  const out = await fixture.run('create', { settings: {
    connection_string: 'examples/new.fdb', single_session: true, clear_pool_on_deactivate: false,
  } });
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.settings.connection_string, 'examples/new.fdb');
  assert.equal(out.output.settings.single_session, true);
  assert.equal(out.output.settings.clear_pool_on_deactivate, false);
  assert.equal(out.output.status, 'untested');
  assert.equal(out.output.active, false);
  assert.equal(fixture.records.length, 2);
  assert.equal(fixture.record.data.ConnectionPath, fixtureAddress);
  assert.notEqual(out.output.connection_id, sampleId);
});

test('Firebird delete uses the shared confirmation and verifies that the same card disappears', async () => {
  const fixture = firebirdFixture();
  const outcome = await fixture.run('delete', { confirm_delete: true });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify({ outcome, clicks: fixture.clicks }));
  assert.equal(outcome.output.deleted, true);
  assert.equal(outcome.output.connection_id, sampleId);
  assert.equal(fixture.records.length, 0);
  assert.ok(fixture.clicks.includes('msgbox;tlb;yes'));
});

test('unsafe existing Firebird data is omitted from a read and cannot be tested', async () => {
  const marker = 'unsafe-existing-marker';
  const fixture = firebirdFixture({ connectionString: 'db.example.test:db.fdb?token=' + marker });
  fixture.settings.login = marker;
  fixture.settings.comment = marker;
  const read = await fixture.run('read', { connection_dialog: { action: 'inspect' } });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.settings.connection_string, '');
  assert.equal(read.output.label, '');
  assert.deepEqual(read.output.connection_dialog_state, { initial_matches_source: false });
  assert.ok(!JSON.stringify(read).includes(marker));

  const attempt = await fixture.run('test', { settings: { connection_string: fixtureAddress } });
  assert.equal(attempt.status, 'NOT_APPLIED', JSON.stringify(attempt));
  assert.equal(attempt.error.code, 'FIREBIRD_UNSAFE_ADDRESS');
  assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnTestConnection')));
  assert.ok(!JSON.stringify(fixture.journal).includes(marker));
});

test('unsafe Firebird list addresses prevent opening or deactivating an active card', async () => {
  const fixture = firebirdFixture({ connectionString: 'db.example.test:../db.fdb', status: 1 });
  for (const action of ['update', 'cancel', 'test']) {
    const outcome = await fixture.run(action, {
      allow_deactivate: true, settings: { connection_string: fixtureAddress },
    });
    assert.equal(outcome.status, 'NOT_APPLIED', JSON.stringify(outcome));
    assert.equal(outcome.error.code, 'FIREBIRD_UNSAFE_ADDRESS');
    assert.equal(outcome.effect_possible, false);
    assert.equal(fixture.record.data.ConnectionStatus, 1);
    assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnConfigConnection')));
  }
});

test('active cards require explicit deactivation and the wizard never suppresses future warnings', async () => {
  const fixture = firebirdFixture({ status: 1 });
  const denied = await fixture.run('read');
  assert.equal(denied.status, 'NOT_APPLIED', JSON.stringify(denied));
  assert.equal(denied.error.code, 'FIREBIRD_ACTIVE_DEACTIVATE_REQUIRED');
  assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnConfigConnection')));
  assert.equal(fixture.record.data.ConnectionStatus, 1);

  const out = await fixture.run('read', { allow_deactivate: true });
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.deactivated_for_edit, true);
  assert.equal(out.output.active, false);
  assert.equal(out.effect_possible, true);
});

test('empty Firebird addresses report local validation and Warehouse cards are outside the route', async () => {
  const fixture = firebirdFixture({ connectionString: '' });
  const out = await fixture.run('test');
  assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
  assert.equal(out.output.test_error_category, 'empty_connection_string');
  assert.equal(out.output.test_passed, false);

  const warehouse = firebirdFixture({ icon: 'fbwarehouseconnection' });
  const mismatch = await warehouse.run('read');
  assert.equal(mismatch.status, 'NOT_APPLIED', JSON.stringify(mismatch));
  assert.equal(mismatch.error.code, 'FIREBIRD_NOT_FOUND');
  assert.ok(!warehouse.clicks.some(tid => tid.endsWith(';btnConfigConnection')));
});

test('native Firebird test failures return a category without raw diagnostics', async () => {
  const fixture = firebirdFixture({ testFailure: 'Connection refused (diagnostic-detail-marker)' });
  const result = await fixture.run('test');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_error_category, 'connection_refused');
  assert.equal(result.output.live_verified, false);
  assert.ok(!JSON.stringify({ result, journal: fixture.journal }).includes('diagnostic-detail-marker'));
});

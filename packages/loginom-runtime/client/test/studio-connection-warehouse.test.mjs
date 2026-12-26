import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'warehouse', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_warehouse');

test('Dock admits remote and local Firebird file paths without recording connection details', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(op(), 'dock_connection_warehouse is registered');
  for (const connection_string of ['db.example.test/3051:/data/demo.fdb', '/data/demo.fdb']) {
    const settings = { connection_string, character_set: 'UTF8' };
    const prepared = op().prepare({ ...request, action: 'create', settings }, workspaceContext);
    assert.deepEqual(prepared.browserTask.parameters.settings, settings);
    assert.deepEqual(prepared.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create', scope: 'wizard' });
  }
});

test('rejects credentials in addresses, wrong selectors and fields unavailable in Studio', () => {
  const { workspaceContext } = createStudioFixture();
  for (const patch of [
    { label: 'extra' }, { auth: { password: 'synthetic' } },
    { auth: { password_ref: { env: 'LOGINOM_REST_SECRET_SAMPLE' } } },
    { settings: { without_client: false } }, { settings: { character_set: 'LATIN1' } },
    { settings: { connection_string: 'user:synthetic@db.example.test:/data/demo.fdb' } },
    { settings: { connection_string: '/data/demo\u001b.fdb' } },
    { connection_dialog: { database: 'password=synthetic' } },
  ]) assert.throws(() => op().prepare({ ...request, action: 'create', ...patch }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'update' }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'test', label: 'Demo', scope: 'list',
    settings: { connection_string: '/data/demo.fdb' } }, workspaceContext));
});

test('resolves an indirect password once and rejects traversal and symlinks', t => {
  const directory = mkdtempSync(join(tmpdir(), 'warehouse-fixture-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const previous = process.env.LOGINOM_DW_SECRETS_DIR;
  process.env.LOGINOM_DW_SECRETS_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.LOGINOM_DW_SECRETS_DIR;
    else process.env.LOGINOM_DW_SECRETS_DIR = previous;
  });
  const sample = 'synthetic' + '-firebird';
  writeFileSync(join(directory, 'input'), sample + '\r\n');
  writeFileSync(join(directory, 'oversize'), 'x'.repeat(4097));
  writeFileSync(join(directory, 'invalid'), Buffer.from([0xff]));
  if (process.platform !== 'win32') {
    symlinkSync(join(directory, 'input'), join(directory, 'link'));
    symlinkSync(directory, join(directory, 'parent'));
  }
  const { workspaceContext } = createStudioFixture();
  const prepare = file => ({
    ...op().prepare({ ...request, action: 'create', auth: { password_ref: { file } } }, workspaceContext),
    id: request.operation_id,
  });
  const operation = prepare('input');
  assert.deepEqual(operation.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create', scope: 'wizard' });
  const primed = [];
  op().beforeExecute(operation, workspaceContext, { prime: ({ secret }) => primed.push(secret) });
  assert.deepEqual(primed, [sample]);
  const task = { ...operation.browserTask, operationId: operation.id };
  assert.ok(op().browserCode(task).includes(sample));
  assert.throws(() => op().browserCode(task), { code: 'WAREHOUSE_SECRET_REF_UNAVAILABLE' });
  op().beforeExecute(operation, workspaceContext);
  op().cleanup(operation);
  assert.throws(() => op().browserCode(task), { code: 'WAREHOUSE_SECRET_REF_UNAVAILABLE' });
  for (const file of ['../input', '/input', 'oversize', 'invalid', '.',
    ...(process.platform !== 'win32' ? ['link', 'parent/input'] : [])]) {
    assert.throws(() => op().beforeExecute(prepare(file), workspaceContext), { code: 'WAREHOUSE_SECRET_REF_UNAVAILABLE' });
  }
});

function warehouseFixture({ style = 'success', initialStatus = 0, initialLoginPrompt = false,
  failReopen = false, retainPassword = false, empty = false, collectionStores = false } = {}) {
  const f = createStudioFixture();
  const { document, globals, pkg, workflow, controller, components } = f;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm', F = W + ';class_1';
  const R = F + ';pedDatabasePath;InterbasePathForm', P = 'DBLoginPromptForm';
  const vendor = 'Deductor Warehouse [Firebird]';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} }, connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  const actions = new Map(), inputs = new Map(), records = [], journal = [], clicks = [];
  const scenarioView = controller.FController;
  const collection = rows => ({ getRange: () => [...rows], getCount: () => rows.length });
  let tick = Date.now(), chosen, seq = 0, hydrate, checkedPassword, mode = style;
  let store = collectionStores ? collection(records) : f.makeStore(records);
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const tid = el => el.getAttribute('data-tid');
  const cmp = el => components.get(el.id);
  const el = (parent, name, ext = {}, text = '', className = '') =>
    adapt(f.addElement(parent, 'div', { tid: name, text, ext, className }));
  const button = (parent, name, text, click) => {
    const node = el(parent, name, {}, text);
    actions.set(node, click);
    return node;
  };
  function adapt(root) {
    const query = root.querySelectorAll.bind(root);
    root.querySelectorAll = css => {
      if (css.startsWith('[data-tid=') && css.endsWith(']')) {
        const name = JSON.parse(css.slice('[data-tid='.length, -1));
        return query('[data-tid]').filter(node => tid(node) === name);
      }
      const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[match[1]];
      return query('[data-tid]').filter(node => tid(node)[method](match[2]));
    };
    return root;
  }
  adapt(document.body);
  adapt(document);
  const moduleRoot = el(document.body, 'module');
  const listRoot = el(document.body, C);
  const moduleView = { FView: { el: { dom: moduleRoot } } };
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), {
    FView: { el: { dom: listRoot } }, Store: {},
    ListView: { getNode: record => record.element, getRecord: element => records.find(r => r.element === element) },
  });
  globals.bg.ext = {
    GetStoreSource: source => source === view.Store ? store : source,
    GetSelectedGridRecords: () => chosen ? [chosen] : [],
  };
  const status = (record, value) => { record.data.ConnectionStatus = value; };
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const crumb = button(document.body, prefix + ';cnrNaviMode;b.s_Demo', 'Module', () => navigate(module, moduleView));
  cmp(crumb)._node = { data: { node: module } };
  button(moduleRoot, prefix + ';ListView;headercontainer;title_Подключения', 'Подключения', () => navigate(connections, view));
  button(moduleRoot, prefix + ';ListView;headercontainer;title_Scenario', 'Scenario', () => navigate(workflow, scenarioView));
  navigate(workflow, scenarioView);

  const defaults = {
    cbxConnectionTitleMode: true, fldLabel: vendor, fldDescription: '', DatabasePath: '', Login: '',
    Password: '', LoginPrompt: false, SystemTables: false, QuotedObjectNames: true,
    ClearPoolOnDeactivate: false, CharacterSet: 'UTF8', WithoutClient: false,
  };
  const add = (data = {}, state = {}) => {
    const guid = 'e0000000-0000-4000-8000-' + String(records.length + 1).padStart(12, '0');
    const card = { ParentNode: connections, FConnectionNode: {}, Guid: Promise.resolve(guid) };
    const record = { state: { ...defaults, ...state }, data: {
      Data: card, IconCls: 'bg-vendor-icon-fbddwconnection', Group: vendor,
      Title: vendor, ConnectionPath: '', ConnectionStatus: 0, ...data,
    } };
    record.element = button(listRoot, C + ';row-' + records.length, '', () => { chosen = record; });
    records.push(record);
    if (!collectionStores) store = f.makeStore(records);
    return record;
  };
  const base = empty ? null : add({ Title: 'Example DW', ConnectionStatus: initialStatus, ConnectionPath: 'db.example.test/3051:/data/example.fdb' }, {
    cbxConnectionTitleMode: false, fldLabel: 'Example DW', DatabasePath: 'db.example.test/3051:/data/example.fdb',
    Login: 'fixture', Password: '********', LoginPrompt: initialLoginPrompt,
  });
  const branch = C + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Хранилища_данных';
  const vendorLeaf = button(listRoot, branch + '>Deductor_Warehouse_[Firebird];TreeText', vendor, () => add());
  vendorLeaf.style.display = 'none';
  button(listRoot, branch + ';TreeExpander', '', () => { vendorLeaf.style.display = ''; });

  const box = (message, buttons, { title = '', details, offscreen = false } = {}) => {
    const root = el(document.body, null, { title }, '', 'x-window x-message-box');
    if (offscreen) root.rect.left = -10000;
    const prefix = offscreen ? 'msgbox' : 'msgbox-1';
    cmp(root).msg = { el: { dom: el(root, prefix + ';cnt;cnt;cmp', {}, message) } };
    if (details) button(root, 'DetailPanel;btnDetais', 'Технические подробности', () => {
      el(root, prefix + ';cnt;cnt;MessagesView', {}, details);
    });
    for (const [name, caption, fn] of buttons) button(root, prefix + ';tlb;' + name, caption, () => { root.remove(); fn?.(); });
    return root;
  };
  const ok = [['ok', 'OK']];
  const editor = (root, suffix, values, key, { password = false, choices, onEdit, readOnly } = {}) => {
    const name = tid(root) + ';' + suffix;
    const host = el(root, name, { getValue: () => values[key], readOnly });
    const input = el(host, name + ';InputEl');
    input.type = password ? 'password' : 'text';
    cmp(host).inputEl = { dom: input };
    inputs.set(input, v => {
      values[key] = v || (key === 'CharacterSet' ? null : '');
      onEdit?.();
    });
    if (typeof values[key] === 'boolean' && !choices) {
      button(host, name + ';DisplayEl', '', () => { values[key] = !values[key]; onEdit?.(); });
    }
    if (choices) {
      const rows = choices.map(([text, value]) => ({ get: key => key === 'text' ? text : value }));
      Object.assign(cmp(host), {
        valueField: 'value', displayField: 'text',
        getStore: () => collectionStores ? collection(rows) : f.makeStore(rows),
      });
      button(host, name + ';trg_picker', '', () => {
        const picker = el(document.body, name + ';boundlist');
        Object.assign(cmp(host), { isExpanded: true, getPicker: () => ({ el: { dom: picker } }) });
        for (const [text, value] of choices) {
          const item = button(picker, name + ';boundlist;' + text, text, () => {
            values[key] = value; cmp(host).isExpanded = false; picker.remove(); onEdit?.();
          });
          item.classList.add('x-boundlist-item');
        }
      });
    }
    return host;
  };
  const failTest = details => box('Ошибка проверки подключения', ok, { details });
  const testResult = () => {
    if (mode === 'success') box('Тестирование соединения прошло успешно', ok);
    else if (mode === 'failure') failTest('Unable to complete network request. Failed to locate host machine.');
    else if (mode === 'invalid-path') failTest('Не удалось получить путь к БД');
    else {
      const prompt = el(document.body, P, { $className: 'bg.app.view.DBLoginPromptForm', title: 'Подключение к БД' }, '', 'x-window');
      const values = { login: 'fixture', pw: '', path: '/data/example.fdb', tag: 'Example DW' };
      editor(prompt, 'edtDatabasePath', values, 'path', { readOnly: true });
      editor(prompt, 'edtDatabaseTag', values, 'tag', { readOnly: true });
      editor(prompt, 'edtLogin', values, 'login');
      editor(prompt, 'edtPassword', values, 'pw', { password: true });
      button(prompt, P + ';btnApply', 'Подключиться', () => {
        checkedPassword = values.pw;
        prompt.remove();
        if (mode === 'prompt-success') box('Тестирование соединения прошло успешно', ok);
        else failTest('Your user name and password are not defined. ' + values.pw);
      });
      button(prompt, P + ';btnCancel', 'Отмена', () => { prompt.remove(); failTest('Подключение прервано'); });
    }
  };
  const open = record => {
    const wizardNode = record.data.Data;
    const wizard = el(document.body, W);
    const form = el(wizard, F);
    navigate({ ParentNode: wizardNode }, { FModelNode: wizardNode.FConnectionNode });
    const values = { ...record.state };
    if (record.appliedPassword === undefined && !values.DatabasePath && !values.Login) {
      hydrate = () => {
        values.Login = 'hydrated-default';
        values.Password = '********';
      };
    }
    const label = () => { if (values.cbxConnectionTitleMode) values.fldLabel = values.DatabasePath || vendor; };
    editor(form, 'cbxConnectionTitleMode', values, 'cbxConnectionTitleMode', {
      choices: [['Автоматическая метка', true], ['Пользовательская метка', false]], onEdit: label,
    });
    editor(form, 'fldLabel', values, 'fldLabel');
    editor(form, 'fldDescription', values, 'fldDescription');
    for (const key of ['DatabasePath', 'Login', 'Password', 'LoginPrompt', 'SystemTables',
      'QuotedObjectNames', 'ClearPoolOnDeactivate', 'CharacterSet', 'WithoutClient']) {
      const options = key === 'CharacterSet' ? { choices: ['ASCII', 'UTF8', 'WIN1251'].map(v => [v, v]) }
        : { password: key === 'Password', readOnly: key === 'WithoutClient', onEdit: label };
      const host = editor(form, 'ped' + key + ';ValueControl', values, key, options);
      if (key === 'DatabasePath') button(host, tid(host) + ';trg_picker', '', () => {
        const path = el(document.body, R, { $className: 'bg.wizards.connection.view.InterbasePathForm' }, '', 'x-window');
        const parsed = /^([^:/]+)(?:\/\d+)?:([\s\S]*)$/.exec(values.DatabasePath);
        const state = { rbLocal: !parsed, rbRemote: !!parsed, server: parsed?.[1] ?? '', db: parsed?.[2] ?? values.DatabasePath, protocol: parsed ? 0 : null };
        for (const key of ['rbLocal', 'rbRemote']) {
          const radio = el(path, R + ';' + key, { getValue: () => state[key] });
          button(radio, tid(radio) + ';DisplayEl', '', () => {
            state.rbLocal = key === 'rbLocal'; state.rbRemote = key === 'rbRemote';
          });
        }
        editor(path, 'cbxPathProtocol', state, 'protocol', { choices: [['TCP/IP', 0], ['NetBEUI', 1], ['SPX/IPX', 2]] });
        editor(path, 'txtPathServer', state, 'server');
        editor(path, 'txtPathTable', state, 'db');
        button(path, R + ';btnApply', 'ОК', () => {
          values.DatabasePath = state.rbRemote ? state.server + ':' + state.db : state.db;
          label();
          path.remove();
        });
        button(path, R + ';btnCancel', 'Отмена', () => path.remove());
      });
    }
    const close = () => { wizard.remove(); navigate(connections, view); };
    button(wizard, W + ';btnClose', 'Закрыть', () => box('Вы действительно хотите закрыть мастер настройки?',
      [['yes', 'Да', close], ['no', 'Нет']]));
    for (const [name, activate] of [['btnDone', false], ['btnExecute', true]]) {
      button(wizard, W + ';' + name, '', () => {
        record.appliedPassword = values.Password;
        const password = retainPassword ? record.state.Password : values.Password;
        record.state = {
          ...values, fldLabel: values.fldLabel || vendor,
          Password: values.LoginPrompt || password ? '********' : '',
        };
        record.data.Title = values.fldLabel;
        record.data.ConnectionPath = values.DatabasePath;
        if (activate) status(record, values.DatabasePath ? 1 : 3);
        // Studio may recreate grid rows after applying the wizard.
        record.element.remove();
        record.element = button(listRoot, C + ';recreated-' + ++seq, '', () => { chosen = record; });
        close();
      });
    }
    button(form, F + ';btnTestConnection', 'Тестировать', testResult);
  };
  const toolbar = (name, action) => button(listRoot, C + ';tbrActions;' + name, '', () => action(chosen));
  let configAttempts = 0;
  toolbar('btnConfigConnection', row => {
    if (failReopen && ++configAttempts === 2) return;
    if (row.data.ConnectionStatus !== 1) return open(row);
    box('Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?', [
      ['yes', 'Да', () => { status(row, 2); open(row); }],
      ['no', 'Да, больше не спрашивать', () => assert.fail('Unexpected global preference change')],
      ['cancel', 'Нет'],
    ]);
  });
  toolbar('btnConnect', row => {
    status(row, row.data.ConnectionStatus === 1 ? 2 : row.data.ConnectionPath ? 1 : 3);
    if (row.data.ConnectionStatus === 3) box('Не указана строка подключения', ok);
  });
  toolbar('btnTestConnection', testResult);
  let inspector;
  const inspectButton = button(listRoot, C + ';btnShowDescription', '', () => {
    if (inspector) {
      inspector.remove();
      inspector = null;
      inspectButton.classList.remove('x-btn-pressed');
      return;
    }
    const rows = [
      { data: { text: 'Кодовая страница', DisplayValue: 'UTF8', leaf: true }, getDepth: () => 1 },
      { data: { text: 'Пароль', DisplayValue: 'native' + '-fixture', leaf: true }, getDepth: () => 1 },
    ];
    const root = { childNodes: rows, cascadeBy: fn => [root, ...rows].forEach(fn) };
    view.FPropertyInspector = { FModelNode: chosen.data.Data };
    inspector = el(listRoot, C + ';PropertyInspector;trpInspector', { getStore: () => ({ getRoot: () => root }) });
    inspectButton.classList.add('x-btn-pressed');
  });
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      if (ms >= 1200 && hydrate) { hydrate(); hydrate = null; }
    },
    locator(selector) {
      const css = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const node = document.querySelectorAll(css).find(node => node.checkVisibility());
      assert.ok(node, css);
      const click = async options => {
        if (options.trial) return;
        clicks.push(tid(node));
        actions.get(node)();
      };
      return { click, dblclick: click, fill: async text => inputs.get(node)(text), press: async () => {} };
    },
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record),
  });
  let operation = 0;
  const hidden = box('Ошибка проверки подключения', ok, { offscreen: true });
  return {
    records, base, clicks, journal, checkedPassword: () => checkedPassword, testStyle: value => { mode = value; },
    async run(action, args = { label: 'Example DW' }) {
      const outcome = await runtime.runStudioOp(op(), { ...request, operation_id: 'warehouse-' + ++operation, action, ...args });
      assert.equal(outcome.cleanup_complete, true, JSON.stringify(outcome));
      assert.equal(controller.Node.data.node, workflow);
      assert.deepEqual(document.querySelectorAll('.x-window'), [hidden]);
      return outcome;
    },
  };
}

test('creates and operates on a warehouse with collection-backed lists and comboboxes', async () => {
  const f = warehouseFixture({ empty: true, collectionStores: true });
  assert.equal(f.records.length, 0);
  const created = await f.run('create', {});
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  assert.equal(f.records.length, 1);
  const selector = { connection_id: created.output.connection_id };

  const read = await f.run('read', selector);
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.settings.connection_string, '');
  assert.equal(read.output.settings.label_mode, 'auto');

  const updated = await f.run('update', {
    ...selector,
    settings: { label_mode: 'custom', title: 'Collection DW' },
    connection_dialog: { mode: 'remote', protocol: 'tcpip', server: 'db.example.test/3051', database: '/data/example.fdb' },
  });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.settings.label_mode, 'custom');
  assert.equal(updated.output.label, 'Collection DW');
  assert.equal(updated.output.settings.connection_string, 'db.example.test/3051:/data/example.fdb');

  const tested = await f.run('test', selector);
  assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
  assert.equal(tested.output.test_passed, true);
  assert.equal(tested.output.package_saved, false);
});

test('create overwrites the delayed credentials and uses the current row on reopen', async () => {
  const f = warehouseFixture();
  const result = await f.run('create', { settings: {
    connection_string: '/data/new.fdb', login: 'requested', character_set: 'WIN1251',
    system_tables: true, clear_pool: true, quote_names: false, comment: 'line 1\nline 2',
  } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.label, '/data/new.fdb');
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.provider, 'warehouse');
  assert.equal(result.output.settings.character_set, 'WIN1251');
  assert.equal(f.records[1].state.Login, 'requested');
  assert.equal(f.records[1].state.Password, '');
});

test('create with only a password reference applies it and finishes the wizard', async t => {
  const env = 'LOGINOM_DW_SECRET_TEST_FIXTURE';
  const previous = process.env[env];
  const sample = 'synthetic' + '-firebird';
  process.env[env] = sample;
  t.after(() => {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
  });

  const f = warehouseFixture();
  const outcome = await f.run('create', { auth: { password_ref: { env } } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.auth.secret_applied, true);
  assert.ok(f.clicks.some(tid => tid.endsWith(';btnDone')));
  assert.equal(f.records[1].appliedPassword, sample);
  assert.ok(!JSON.stringify(outcome).includes(sample));
  assert.ok(!JSON.stringify(f.journal).includes(sample));
});

test('apply preserves an explicit port and cancel verifies the original settings', async () => {
  const f = warehouseFixture();
  const outcome = await f.run('update', { label: 'Example DW', connection_dialog: {
    mode: 'remote', server: 'db.example.test/3051', database: '/data/revised.fdb',
  } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.connection_dialog_state, {
    initial_mode: 'remote', initial_protocol: 'tcpip', initial_server: 'db.example.test',
    initial_database: '/data/example.fdb', applied_string: 'db.example.test/3051:/data/revised.fdb',
  });
  const cancel = await f.run('cancel', { connection_id: outcome.output.connection_id, verify_stay_open: true,
    settings: { comment: 'trial', character_set: null } });
  assert.equal(cancel.status, 'SUCCEEDED', JSON.stringify(cancel));
  assert.equal(cancel.output.stayed_open, true);
  assert.deepEqual(cancel.output.settings, outcome.output.settings);
});

test('clear_password confirms an update that enables the login prompt despite the password mask', async () => {
  const f = warehouseFixture();
  const outcome = await f.run('update', { label: 'Example DW', settings: { login_prompt: true },
    auth: { clear_password: true } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.auth.login_prompt, true);
  assert.equal(outcome.output.auth.password_masked, true);
});

test('clear_password confirms an update with an already enabled login prompt despite the password mask', async () => {
  const f = warehouseFixture({ initialLoginPrompt: true });
  const outcome = await f.run('update', { label: 'Example DW', auth: { clear_password: true } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.auth.login_prompt, true);
  assert.equal(outcome.output.auth.password_masked, true);
});

test('clear_password requires an empty field on reopen when the login prompt is disabled', async () => {
  const args = { label: 'Example DW', settings: { login_prompt: false }, auth: { clear_password: true } };
  const cleared = warehouseFixture();
  const outcome = await cleared.run('update', args);
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.auth.login_prompt, false);
  assert.equal(outcome.output.auth.password_masked, false);
  assert.equal(cleared.base.state.Password, '');

  const retained = warehouseFixture({ retainPassword: true });
  const rejected = await retained.run('update', args);
  assert.equal(retained.base.appliedPassword, '');
  assert.equal(rejected.status, 'AMBIGUOUS');
  assert.equal(rejected.error.code, 'WAREHOUSE_UNCONFIRMED');
});

for (const [action, style, stage, button] of [
  ['update', 'success', 'after Done', 'btnDone'],
  ['connect', 'failure', 'after a failed connection test', 'btnTestConnection'],
  ['connect', 'prompt-failure', 'after a password prompt', 'btnTestConnection'],
]) {
  test('reopen timeout ' + stage + ' leaves the Warehouse operation ambiguous', async () => {
    const f = warehouseFixture({ style, initialStatus: 1, failReopen: true });
    const outcome = await f.run(action, { label: 'Example DW', allow_deactivate: true,
      ...(action === 'update' && { settings: { comment: 'updated' } }) });
    assert.ok(f.clicks.some(tid => tid?.endsWith(';' + button)));
    assert.equal(f.clicks.filter(tid => tid?.endsWith(';btnConfigConnection')).length, 2);
    assert.equal(outcome.output.deactivated_for_edit, true);
    assert.equal(outcome.effect_possible, true);
    assert.equal(outcome.status, 'AMBIGUOUS');
    assert.equal(outcome.error.code, 'WAREHOUSE_UNCONFIRMED');
  });
}

test('verified connect checks the wizard before activation and never presses persistent warning dismissal', async () => {
  const f = warehouseFixture({ style: 'failure', initialStatus: 1 });
  const refused = await f.run('connect');
  assert.equal(refused.error.code, 'WAREHOUSE_ACTIVE_DEACTIVATE_REQUIRED');
  assert.equal(f.base.data.ConnectionStatus, 1);
  const failure = await f.run('connect', { label: 'Example DW', allow_deactivate: true });
  assert.equal(failure.error.code, 'WAREHOUSE_CONNECT_TEST_FAILED');
  assert.equal(failure.output.test_error_category, 'unknown_host');
  assert.equal(failure.output.deactivated_for_edit, true);
  assert.equal(f.base.data.ConnectionStatus, 2);
  assert.equal(f.clicks.some(tid => tid?.endsWith(';btnExecute')), false);
  f.testStyle('success');
  const connected = await f.run('connect');
  assert.equal(connected.status, 'SUCCEEDED', JSON.stringify(connected));
  assert.equal(connected.output.live_verified, true);
  const unavailable = await f.run('test', { label: 'Example DW', scope: 'list' });
  assert.equal(unavailable.error.code, 'WAREHOUSE_TEST_UNAVAILABLE');
  const disconnected = await f.run('disconnect');
  assert.equal(disconnected.output.status, 'off');
  const flagOnly = await f.run('connect', { label: 'Example DW', scope: 'list', verify: true });
  assert.equal(flagOnly.output.live_verified, false);
});

test('classifies the Studio local database path diagnostic as invalid_path', async () => {
  const f = warehouseFixture({ style: 'invalid-path' });
  const outcome = await f.run('test', { label: 'Example DW', settings: { connection_string: '/data/missing.fdb' } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.test_passed, false);
  assert.equal(outcome.output.test_error_category, 'invalid_path');
});

test('handles password prompts in both scopes and emits sanitized test diagnostics', async () => {
  const f = warehouseFixture({ style: 'prompt-failure' });
  const missing = await f.run('test', { label: 'Example DW', scope: 'list' });
  assert.equal(missing.error.code, 'WAREHOUSE_PASSWORD_PROMPT_REQUIRED', JSON.stringify(missing));
  const cancelled = await f.run('test', { label: 'Example DW', prompt_auth: { action: 'cancel' },
    settings: { comment: 'trial' } });
  assert.equal(cancelled.output.test_error_category, 'prompt_cancelled');
  assert.equal(cancelled.output.tested_settings.comment, 'trial');
  assert.equal(f.base.state.fldDescription, '');
  const sample = 'synthetic' + '-prompt';
  const env = 'LOGINOM_DW_SECRET_TEST_FIXTURE';
  const old = process.env[env];
  process.env[env] = sample;
  try {
    const tested = await f.run('test', { label: 'Example DW', prompt_auth: { login: 'fixture', password_ref: { env } } });
    assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
    assert.equal(tested.output.test_error_category, 'auth_failed');
    assert.equal(f.checkedPassword(), sample);
    assert.ok(!JSON.stringify(tested).includes(sample));
    assert.ok(!JSON.stringify(f.journal).includes(sample));
  } finally {
    if (old === undefined) delete process.env[env];
    else process.env[env] = old;
  }
});

test('list activation reports Studio error for a blank card without attempting a live test', async () => {
  const f = warehouseFixture();
  const created = await f.run('create', {});
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  const result = await f.run('connect', { connection_id: created.output.connection_id, scope: 'list' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.status, 'error');
  assert.equal(result.output.active, false);
  assert.equal(result.output.live_verified, false);
  assert.equal(f.clicks.some(tid => tid?.endsWith(';btnTestConnection')), false);
});

test('read masks inspector values and inspect leaves the directly entered address intact', async () => {
  const f = warehouseFixture();
  const outcome = await f.run('read', { label: 'Example DW', include_properties: true,
    connection_dialog: { action: 'inspect' } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.properties, [
    { name: 'Кодовая страница', depth: 0, value: 'UTF8' },
    { name: 'Пароль', depth: 0, value_redacted: true },
  ]);
  assert.equal(outcome.output.connection_dialog_state.applied_string, null);
  assert.equal(outcome.output.settings.connection_string, f.base.state.DatabasePath);
  assert.equal(outcome.output.auth.password_masked, true);
  assert.equal(outcome.output.auth.secret_applied, false);
});

test('allows an empty custom label and refreshes it without switching to auto mode', async () => {
  const f = warehouseFixture();
  const updated = await f.run('update', { label: 'Example DW', settings: { title: '' }, allow_empty_title: true });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.label, '');
  assert.equal(updated.output.settings.label_mode, 'custom');
  const refreshed = await f.run('update', { label: '', refresh_title: true });
  assert.equal(refreshed.status, 'SUCCEEDED', JSON.stringify(refreshed));
  assert.equal(refreshed.output.label, f.base.state.DatabasePath);
  assert.equal(refreshed.output.settings.label_mode, 'custom');
});

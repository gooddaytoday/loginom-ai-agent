import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createExecutionJournal } from '../lib/execution-journal.mjs';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'mysql', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_mysql');

test('Dock admits a MySQL draft without recording connection details', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(op(), 'dock_connection_mysql is registered');
  const settings = {
    connection_string: 'db.example.test:3306:sales',
    without_client: true,
    wait_timeout_transaction: 120,
    clear_pool: true,
    lock_timeout: 'default',
    ssl: { use_ssl: true, cert_check_mode: 'ca_only' },
  };
  const draft = op().prepare({ ...request, action: 'create', settings }, workspaceContext);
  assert.deepEqual(draft.browserTask.parameters.settings, settings);
  assert.deepEqual(draft.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create', scope: 'wizard' });
});

const sampleId = n => 'e1000000-0000-4000-8000-' + String(n).padStart(12, '0');
const queryTid = el => el.getAttribute('data-tid');
const defaults = {
  label_mode: true, title: 'MySQL', comment: '', connection_string: 'db.example.test:3306:sales',
  login: 'analyst', login_prompt: true, without_client: false, system_tables: false, quote_names: true,
  clear_pool: false, wait_timeout_transaction: 30, single_session: false, busy_timeout: 0,
  connection_timeout: 20, lock_timeout: -1,
};
const sslDefaults = { use_ssl: false, cert_check_mode: 2, ca_cert_path: '', client_cert_path: '', client_key_path: '' };
const peds = {
  connection_string: 'DatabasePath', login: 'Login', login_prompt: 'LoginPrompt', without_client: 'WithoutClient',
  system_tables: 'SystemTables', quote_names: 'QuotedObjectNames', clear_pool: 'ClearPoolOnDeactivate',
  wait_timeout_transaction: 'WaitTimeoutTransaction', single_session: 'SingleConnectionMode',
  busy_timeout: 'BusyTimeout', connection_timeout: 'ConnectionTimeout', lock_timeout: 'LockTimeout',
  use_ssl: 'UseSSL', cert_check_mode: 'CertCheckMode', ca_cert_path: 'SSLCA',
  client_cert_path: 'SSLCert', client_key_path: 'SSLKey',
};
const ped = name => 'ped' + name + ';ValueControl';

function fixture({ status = 0, mode = 'success', policy = false, stuck = false, busyDisabled = false,
  race = false, empty = false, duplicate = false, stalePath = false, pathApplyMismatch = false,
  delayedFields = [], stuckClose = false,
  deletable = true, quickUntested = false, consumers = [], submodels = [],
  visibility = 0, delayedSummary = false, delayedLockTimeout = undefined, fieldAccess = {}, propertyRows, recordExecution } = {}) {
  const f = createStudioFixture(), { document, globals, pkg, workflow, controller, components } = f;
  const { workflow_ref: ref } = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm', F = W + ';MySQLUniDACDBConnectionWizard';
  const R = F + ';pedDatabasePath;DatabasePathForm', S = W + ';SSLParamsForm', P = 'DBLoginPromptForm';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} }, connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  workflow.FSubNodes = { FItems: submodels };
  const actions = new Map(), edits = new Map(), records = [], clicks = [], journal = [], primed = [], submitted = {};
  const scenarioView = controller.FController;
  scenarioView.FDiagram = { FNodes: { FCollection: [] } };
  let tick = Date.now(), chosen, sequence = 0;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const cmp = el => components.get(el.id);
  function adapt(root) {
    const query = root.querySelectorAll.bind(root);
    root.querySelectorAll = css => {
      const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[match[1]];
      return query('[data-tid]').filter(node => queryTid(node)[method](match[2]));
    };
    return root;
  }
  adapt(document.body);
  const el = (parent, tid, ext = {}, text = '', className = '') =>
    adapt(f.addElement(parent, 'div', { tid, text, ext, className }));
  const button = (parent, suffix, fn, caption = '') => {
    const node = el(parent, queryTid(parent) + ';' + suffix, {}, caption);
    actions.set(node, fn);
    return node;
  };
  const moduleRoot = el(document.body, prefix);
  const listRoot = el(document.body, C);
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), {
    FView: { el: { dom: listRoot } },
    Store: f.makeStore([]),
    ListView: { getNode: record => record.element, getRecord: node => records.find(r => r.element === node) },
  });
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const crumb = el(document.body, prefix + ';cnrNaviMode;b.s_Demo', { _node: { data: { node: module } } });
  actions.set(crumb, () => navigate(module, { FView: { el: { dom: moduleRoot } } }));
  button(moduleRoot, 'ListView;headercontainer;title_Подключения', () => navigate(connections, view), 'Подключения');
  button(moduleRoot, 'ListView;headercontainer;title_Scenario', () => navigate(workflow, scenarioView), 'Scenario');
  navigate(workflow, scenarioView);
  const add = (title, state, connectionStatus = 0) => {
    const model = {
      ParentNode: connections,
      Visibility: Promise.resolve(visibility),
      FConnectionNode: { Guid: Promise.resolve(sampleId(records.length + 1)) },
    };
    const record = { state, ssl: { ...sslDefaults }, data: {
      Data: model, IconCls: 'bg-vendor-icon-myunidacdbconnection', Group: 'MySQL',
      Title: title, ConnectionPath: state.connection_string, ConnectionStatus: connectionStatus,
      Deletable: deletable,
    } };
    record.element = button(listRoot, 'row-' + records.length, () => { chosen = record; });
    records.push(record);
    view.Store = f.makeStore(records);
    return record;
  };
  const base = empty ? null : add('Example MySQL', { ...defaults, label_mode: false, title: 'Example MySQL' }, status);
  if (duplicate) add('Example MySQL', { ...defaults });
  if (consumers.length && base) {
    scenarioView.FDiagram.FNodes.FCollection = consumers.map(() => ({
      data: Promise.resolve({ SourceNode: base.data.Data }),
    }));
  }
  const branch = 'pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
  const vendor = button(listRoot, branch + '>MySQL;TreeText', () => add('MySQL', { ...defaults, connection_string: '' }));
  vendor.style.display = 'none';
  button(listRoot, branch + ';TreeExpander', () => { vendor.style.display = ''; });

  const errorBox = {}, normal = {};
  globals.Ext.Msg = normal;
  globals.bg.ext = {
    errormessage: { ErrorMsg: { FInstance: { FMessageBox: errorBox } } },
    GetSelectedGridRecords: () => chosen ? [chosen] : [],
  };
  const msg = (message, options, isError = false, technical) => {
    const id = isError ? 'msgbox-1' : 'msgbox';
    const root = el(document.body, id, {}, '', 'x-window x-message-box');
    const native = isError ? errorBox : normal;
    Object.assign(native, { el: { dom: root }, cfg: {},
      msg: { el: { dom: el(root, id + ';cnt;cnt;cmp', {}, message) } } });
    components.set(root.id, native);
    if (technical) {
      const detail = el(root, id + ';DetailPanel;cmpDetailText', {}, technical);
      detail.style.display = 'none';
      button(root, 'DetailPanel;btnDetais', () => { detail.style.display = ''; });
    }
    for (const [name, caption, fn] of options) button(root, 'tlb;' + name, () => { root.remove(); fn?.(); }, caption);
  };
  const editor = (root, suffix, values, key, options = {}) => {
    const name = queryTid(root) + ';' + suffix;
    const access = fieldAccess[key] ?? {};
    const loadedAt = tick + (delayedFields.includes(key) || (key === 'lock_timeout' && delayedLockTimeout !== undefined) ? 250 : 0);
    const field = el(root, name, {
      getValue: () => tick < loadedAt ? (key === 'lock_timeout' && delayedLockTimeout !== undefined ? delayedLockTimeout : null) : values[key],
      readOnly: access.readOnly ?? options.readOnly,
    });
    const input = el(field, name + ';InputEl');
    input.type = options.password ? 'password' : 'text';
    input.readOnly = access.inputReadOnly ?? (Boolean(options.choices) && key !== 'lock_timeout');
    cmp(field).inputEl = { dom: input };
    if (access.disabled || options.disabled) {
      Object.defineProperty(cmp(field), 'disabled', { get: access.disabled ? () => true : options.disabled });
    }
    const write = value => { values[key] = value; options.change?.(); };
    edits.set(input, value => {
      assert.ok(!cmp(field).disabled && !cmp(field).readOnly);
      if (value !== undefined) {
        assert.equal(input.readOnly, false);
        write(typeof values[key] === 'number' && !options.password ? Number(value) : value);
      }
      options.blur?.();
    });
    if (typeof values[key] === 'boolean' && !options.choices) button(field, 'DisplayEl', () => {
      assert.ok(!cmp(field).disabled && !cmp(field).readOnly);
      write(!values[key]);
    });
    if (options.choices) button(field, 'trg_picker', () => {
      assert.ok(!cmp(field).disabled && !cmp(field).readOnly);
      const picker = el(document.body, name + ';boundlist');
      Object.assign(cmp(field), {
        isExpanded: true, getPicker: () => ({ el: { dom: picker } }),
        valueField: 'Value', displayField: 'Text',
        getStore: () => f.makeStore(options.choices.map(([text, value]) => ({ get: key => key === 'Value' ? value : text }))),
      });
      for (const [caption, value] of options.choices) {
        const option = button(picker, 'item-' + value, () => { picker.remove(); write(value); }, caption);
        option.classList.add('x-boundlist-item');
      }
    });
    return field;
  };
  const ok = [['ok', 'OK']];
  const testResult = address => {
    if (mode === 'success') msg('Тестирование соединения прошло успешно', ok);
    else if (mode.startsWith('prompt')) {
      const root = el(document.body, P, { $className: 'bg.app.view.DBLoginPromptForm' }, '', 'x-window');
      const login = { label: 'Example MySQL', path: address, user: 'analyst', pw: '' };
      editor(root, 'edtDatabaseTag', login, 'label', { readOnly: true });
      editor(root, 'edtDatabasePath', login, 'path', { readOnly: true });
      editor(root, 'edtLogin', login, 'user');
      editor(root, 'edtPassword', login, 'pw', { password: true });
      button(root, 'btnApply', () => {
        submitted.prompt = login.pw;
        root.remove();
        if (mode === 'prompt-failure') msg("Access denied for user 'analyst' " + login.pw, ok, true);
        else msg('Тестирование соединения прошло успешно', ok);
      }, 'Подключиться');
      button(root, 'btnCancel', () => { root.remove(); msg('Подключение прервано', ok, true); }, 'Отмена');
    } else if (mode.startsWith('details:')) msg('Ошибка', ok, true, mode.slice(8));
    else msg(mode, ok, true);
  };
  const sslSummary = ssl => {
    if (!ssl.use_ssl) return '';
    if (ssl.cert_check_mode === 0 && !ssl.ca_cert_path && !ssl.client_cert_path && !ssl.client_key_path) return '';
    return 'SSL:' + ssl.cert_check_mode + ':' + [ssl.ca_cert_path, ssl.client_cert_path, ssl.client_key_path].filter(Boolean).join(',');
  };
  const open = record => {
    const wizard = el(document.body, W), form = el(wizard, F), model = record.data.Data;
    navigate({ ParentNode: model }, { FModelNode: model.FConnectionNode });
    const discard = () => { wizard.remove(); navigate(connections, view); };
    const values = { ...record.state, title: record.state.title || 'MySQL', password: '\x1b'.repeat(8) };
    let sslValues = { ...record.ssl }, pathWindow;
    let renderedSummary = sslSummary(sslValues), summaryReadyAt = 0;
    let busy = busyDisabled && !values.single_session;
    const autoTitle = () => { if (values.label_mode) values.title = values.connection_string !== '' ? values.connection_string : 'MySQL'; };
    editor(form, 'cbxConnectionTitleMode', values, 'label_mode', { choices: [['Авто', true], ['Вручную', false]], change: autoTitle });
    const title = editor(form, 'fldLabel', values, 'title');
    const refresh = button(title, 'trg_trgReturnDefaultConnectionTitle', () => { values.title = 'MySQL'; });
    if (values.label_mode) refresh.style.display = 'none';
    editor(form, 'fldDescription', values, 'comment');
    editor(form, ped('Password'), values, 'password', { password: true, disabled: () => policy || values.login_prompt });
    for (const name of Object.keys(defaults).filter(name => peds[name])) {
      const options = {
        connection_string: { blur: autoTitle },
        login_prompt: { disabled: () => policy },
        clear_pool: { disabled: () => values.single_session },
        lock_timeout: { choices: [['По умолчанию', -1], ['∞', 2147483647], ['5', 5], ['10', 10], ['20', 20], ['30', 30], ['60', 60], ['120', 120]] },
        single_session: { change: () => { busy = !values.single_session; } },
        busy_timeout: { disabled: () => busy },
      }[name];
      const field = editor(form, ped(peds[name]), values, name, options);
      if (name === 'connection_string') button(field, 'trg_picker', () => {
        if (pathWindow) { document.body.appendChild(pathWindow); return; }
        pathWindow = el(document.body, R, { $className: 'bg.wizards.connection.view.DatabasePathForm' }, '', 'x-window');
        const [server = '', db = ''] = values.connection_string.split(':');
        const path = stalePath ? { server: 'abandoned.example.test', db: 'stale' } : { server, db };
        editor(pathWindow, 'cbxPathServer', path, 'server');
        editor(pathWindow, 'txtPathTable', path, 'db');
        button(pathWindow, 'btnApply', () => {
          values.connection_string = path.db && !pathApplyMismatch ? (path.server || 'null') + ':' + path.db : path.server;
          pathWindow.remove();
        });
        button(pathWindow, 'btnCancel', () => pathWindow.remove(), 'Отмена');
      });
    }
    const summary = el(form, F + ';edtSSLParams', {
      getValue: () => tick < summaryReadyAt ? renderedSummary : sslSummary(sslValues),
      readOnly: true,
    });
    button(summary, 'trg_btnSSLOpenParams', () => {
      const root = el(document.body, S, { $className: 'bg.wizards.connection.view.SSLParamsForm' }, '', 'x-window');
      const draft = { ...sslValues, keyPassword: '\x1b'.repeat(8) };
      for (const name of Object.keys(sslDefaults)) editor(root, ped(peds[name]), draft, name,
        name === 'cert_check_mode' ? { choices: [['Отключена', 0], ['Только подпись', 1], ['Полная', 2]] } : {});
      editor(root, ped('SSLKeyPassword'), draft, 'keyPassword', { password: true });
      button(root, 'btnApply', () => {
        const { keyPassword, ...fields } = draft;
        if (keyPassword !== '\x1b'.repeat(8)) submitted.key = keyPassword;
        if (delayedSummary) {
          renderedSummary = sslSummary(sslValues);
          summaryReadyAt = tick + 250;
        }
        sslValues = fields;
        root.remove();
      });
      button(root, 'btnCancel', () => root.remove(), 'Отмена');
    });
    button(wizard, 'btnClose', () => msg('Вы действительно хотите закрыть мастер настройки?',
      [['yes', 'Да', () => { if (!stuckClose) discard(); }], ['no', 'Нет']]));
    for (const name of ['btnDone', 'btnExecute']) button(wizard, name, () => {
      if (stuck && name === 'btnDone') return;
      const { password, ...state } = values;
      // Studio ignores a changed pool flag on Done while single-session mode locks it.
      if (name === 'btnDone' && state.single_session) state.clear_pool = record.state.clear_pool;
      if (password !== '\x1b'.repeat(8)) submitted.wizard = password;
      record.state = state;
      record.ssl = sslValues;
      record.data.Title = state.title;
      record.data.ConnectionPath = state.connection_string;
      if (name === 'btnExecute') record.data.ConnectionStatus = 1;
      discard();
    });
    button(form, 'btnTestConnection', () => testResult(values.connection_string));
  };
  button(listRoot, 'tbrActions;btnConfigConnection', () => {
    if (race) chosen.data.ConnectionStatus = 1;
    if (chosen.data.ConnectionStatus !== 1) return open(chosen);
    msg('Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?', [
      ['yes', 'Да', () => { chosen.data.ConnectionStatus = 2; open(chosen); }],
      ['no', 'Да, больше не спрашивать', () => assert.fail('Global preference must never change')],
      ['cancel', 'Нет'],
    ]);
  });
  button(listRoot, 'tbrActions;btnConnect', () => {
    chosen.data.ConnectionStatus = chosen.data.ConnectionStatus === 1 ? (quickUntested ? 0 : 2) : 1;
  });
  button(listRoot, 'tbrActions;btnTestConnection', () => testResult(chosen.data.ConnectionPath));
  button(listRoot, 'tbrActions;btnDeleteConnection', () => {
    const target = chosen;
    msg('Удалить подключение?', [
      ['yes', 'Удалить', () => {
        const idx = records.indexOf(target);
        if (idx !== -1) {
          records.splice(idx, 1);
          target.element.remove();
          chosen = undefined;
          view.Store = f.makeStore(records);
        }
      }],
      ['no', 'Нет'],
    ]);
  });
  let inspector;
  const toggle = button(listRoot, 'btnShowDescription', () => {
    if (inspector) {
      inspector.remove();
      inspector = null;
      toggle.classList.remove('x-btn-pressed');
      return;
    }
    const rows = propertyRows ?? [
      { data: { text: 'Настройка кавычек', DisplayValue: 'Обратные апострофы' }, getDepth: () => 1 },
      { data: { text: 'Системные таблицы', DisplayValue: false }, getDepth: () => 1 },
      { data: { text: 'Пароль', DisplayValue: 'stored-' + 'fixture' }, getDepth: () => 1 },
    ];
    const root = { childNodes: rows, cascadeBy: callback => [root, ...rows].forEach(callback) };
    view.FPropertyInspector = { FModelNode: chosen.data.Data };
    inspector = el(listRoot, C + ';PropertyInspector;trpInspector', { getStore: () => ({ getRoot: () => root }) });
    toggle.classList.add('x-btn-pressed');
  });
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      const css = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const node = document.querySelectorAll(css).find(node => node.checkVisibility());
      assert.ok(node, css);
      const click = async options => {
        if (options.trial) return;
        clicks.push(queryTid(node));
        actions.get(node)();
      };
      let stagedText;
      return {
        click, dblclick: click, focus: async () => {},
        fill: async text => { stagedText = text; },
        press: async key => { assert.equal(key, 'Tab'); edits.get(node)(stagedText); },
      };
    },
  };
  const execute = code => runInNewContext(code, { Date: globals.Date })(page);
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute, onRecord: async record => {
      journal.push(record);
      await recordExecution?.(record);
    },
    redactor: Object.assign(value => value, { prime: obj => primed.push(obj.secret) }),
  });
  return {
    records, base, clicks, journal, primed, submitted, workspaceContext: f.workspaceContext,
    requestFailure: runtime.requestFailure,
    runBrowser(browserTask) {
      const task = { ...browserTask, operationId: request.operation_id, deadline: tick + 20_000 };
      return execute('async page => ' + op().browserCode(task));
    },
    async run(action, args = action === 'create' ? {} : { label: 'Example MySQL' }) {
      const outcome = await runtime.runStudioOp(op(), { ...request, operation_id: 'mysql-' + ++sequence, action, ...args });
      if (outcome.cleanup_complete) assert.equal(controller.Node.data.node, workflow);
      return outcome;
    },
  };
}

test('reads the exact MySQL quote setting reported by the Studio inspector', async () => {
  const quotes = 'Апострофы ``';
  const f = fixture({ propertyRows: [
    { data: { text: 'Настройка кавычек', DisplayValue: quotes, TuneValue: quotes }, getDepth: () => 3 },
  ] });
  const read = await f.run('read', { connection_id: sampleId(1), include_properties: true });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.properties, [{ name: 'Настройка кавычек', depth: 2, value: quotes }]);
});

test('reads the five typed MySQL inspector flags through their display strings', async () => {
  const expected = [
    { name: 'Показывать системные таблицы', depth: 2, value: false },
    { name: 'Обрамлять имена кавычками', depth: 2, value: true },
    { name: 'Не использовать клиент СУБД', depth: 2, value: false },
    { name: 'Работать в одной сессии', depth: 2, value: false },
    { name: 'Очищать пул при деактивации', depth: 3, value: false },
  ];
  const f = fixture({ propertyRows: expected.map(({ name, depth, value }) => ({
    data: { text: name, DisplayValue: String(value), TuneValue: value },
    getDepth: () => depth + 1,
  })) });
  const read = await f.run('read', { connection_id: sampleId(1), include_properties: true });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.properties, expected);
});

test('redacts other MySQL inspector values and omits the entire inspector from the journal', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mysql-properties-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const redacted = [
    { text: 'Настройка кавычек', DisplayValue: 'Апострофы `` ' },
    { text: 'Настройка кавычек', DisplayValue: 'fixture-quote-text', TuneValue: 'fixture-quote-text' },
    { text: 'Обрамлять имена кавычками', DisplayValue: 'true', TuneValue: 'true' },
    { text: 'Работать в одной сессии', DisplayValue: 'false' },
    { text: 'работать в одной сессии', TuneValue: false },
    { text: 'Посторонний флаг', DisplayValue: true },
    { text: 'Адрес', TuneValue: 'inspector.example.test:4306:demo' },
    { text: 'Логин', DisplayValue: 'inspector-fixture-user' },
    { text: 'Пароль', DisplayValue: 'inspector-fixture-password' },
    { text: 'Путь к библиотеке', DisplayValue: 'fixture/lib/client.so' },
    { text: 'Сертификат SSL', TuneValue: 'fixture/ssl/ca.pem' },
    { text: 'Использовать SSL', DisplayValue: 'true', TuneValue: true },
  ];
  const quotes = 'Апострофы ``';
  const f = fixture({
    propertyRows: [...redacted,
      { text: 'Настройка кавычек', DisplayValue: quotes, TuneValue: quotes },
      { text: 'Показывать системные таблицы', DisplayValue: 'false', TuneValue: false },
    ].map(data => ({ data, getDepth: () => 3 })),
    recordExecution: createExecutionJournal({ directory, metadata: {} }),
  });
  const read = await f.run('read', { connection_id: sampleId(1), include_properties: true });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.properties, [
    ...redacted.map(({ text }) => ({ name: text, depth: 2, value_redacted: true })),
    { name: 'Настройка кавычек', depth: 2, value: quotes },
    { name: 'Показывать системные таблицы', depth: 2, value: false },
  ]);
  const log = readFileSync(join(directory, 'execution-events.jsonl'), 'utf8');
  assert.match(log, /"status":"SUCCEEDED"/);
  assert.doesNotMatch(log, /"properties"|Настройка кавычек|Показывать системные таблицы|Апострофы/);
});

test('verified connect tests first and refuses deferred activation on a closed port', async () => {
  const failed = fixture({ mode: 'Connection refused' });
  const refusal = await failed.run('connect');
  assert.equal(refusal.status, 'NOT_APPLIED', JSON.stringify(refusal));
  assert.equal(refusal.effect_possible, false, JSON.stringify(refusal));
  assert.equal(refusal.output.connection_id, undefined);
  assert.equal(refusal.error?.code, 'MYSQL_CONNECT_TEST_FAILED', JSON.stringify(refusal));
  assert.equal(refusal.output.live_verified, false);
  assert.equal(refusal.output.test_error_category, 'connection_refused');
  assert.equal(failed.base.data.ConnectionStatus, 0);
  assert.ok(!failed.clicks.some(tid => tid.endsWith(';btnExecute')));
  const ok = fixture();
  const outcome = await ok.run('connect');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.live_verified, true);
  assert.ok(ok.clicks.findIndex(tid => tid.endsWith(';btnExecute')) > ok.clicks.findIndex(tid => tid.endsWith(';btnTestConnection')));
});

test('verified connect failure on an active card reports FAILED with deactivation receipt', async () => {
  const active = fixture({ status: 1, mode: 'Connection refused' });
  const out = await active.run('connect', { label: 'Example MySQL', allow_deactivate: true });
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.equal(out.effect_possible, true, JSON.stringify(out));
  assert.equal(out.cleanup_complete, true);
  assert.equal(out.error?.code, 'MYSQL_CONNECT_TEST_FAILED', JSON.stringify(out));
  assert.equal(out.output.deactivated_for_edit, true);
  assert.equal(out.output.live_verified, false);
  assert.equal(out.output.connection_id, sampleId(1));
  assert.equal(active.base.data.ConnectionStatus, 2);
});

test('wizard test leaves effect_possible false while list test records effect_possible true', async () => {
  const wizard = fixture({ mode: 'Connection refused' });
  const wizardOut = await wizard.run('test', { label: 'Example MySQL', scope: 'wizard' });
  assert.equal(wizardOut.status, 'SUCCEEDED', JSON.stringify(wizardOut));
  assert.equal(wizardOut.effect_possible, false, JSON.stringify(wizardOut));

  const list = fixture({ mode: 'Connection refused' });
  const listOut = await list.run('test', { label: 'Example MySQL', scope: 'list' });
  assert.equal(listOut.status, 'SUCCEEDED', JSON.stringify(listOut));
  assert.equal(listOut.effect_possible, true, JSON.stringify(listOut));
});

test('verified connect waits for the wizard address before matching the login prompt', async () => {
  const f = fixture({ mode: 'prompt', delayedFields: ['connection_string', 'connection_timeout'] });
  const out = await f.run('connect', { label: 'Example MySQL', prompt_auth: { action: 'cancel' } });
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.effect_possible, false, JSON.stringify(out));
  assert.equal(out.error?.code, 'MYSQL_CONNECT_TEST_FAILED', JSON.stringify(out));
  assert.equal(out.output.test_error_category, 'prompt_cancelled');
  assert.equal(out.cleanup_complete, true);
  assert.equal(f.base.data.ConnectionStatus, 0);
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnExecute')));
});

test('requires wizard scope for explicit connect verification at admission', () => {
  const { workspaceContext } = createStudioFixture();
  assert.throws(() => op().prepare({
    ...request, action: 'connect', label: 'Example MySQL', scope: 'list', verify: true,
  }, workspaceContext), { code: 'MYSQL_VERIFY_REQUIRES_WIZARD' });
});

test('browser refuses explicit list verification before interacting with Studio', async () => {
  const f = fixture({ mode: 'Connection refused' });
  const { browserTask } = op().prepare({ ...request, action: 'connect', label: 'Example MySQL', scope: 'list' }, f.workspaceContext);
  const out = await f.runBrowser({ ...browserTask, parameters: { ...browserTask.parameters, verify: true } });
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.error?.code, 'MYSQL_VERIFY_REQUIRES_WIZARD');
  assert.equal(f.base.data.ConnectionStatus, 0);
  assert.deepEqual(f.clicks, []);
});

test('unverified activation and disconnect handle off and quick untested transitions (MYSQL-164)', async () => {
  for (const quickUntested of [false, true]) {
    for (const args of [{ verify: false }, { scope: 'list' }]) {
      const f = fixture({ mode: 'Connection refused', quickUntested });
      const out = await f.run('connect', { connection_id: '{' + sampleId(1) + '}', ...args });
      assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
      assert.equal(out.output.live_verified, false);
      assert.ok(!f.clicks.some(tid => tid.endsWith(';btnTestConnection')));
      const off = await f.run('disconnect');
      assert.equal(off.status, 'SUCCEEDED', JSON.stringify(off));
      assert.equal(off.output.status, quickUntested ? 'untested' : 'off');
      assert.equal(off.output.active, false);
    }
  }
});

test('disconnect with explicit list scope matches the default after unverified activation (MYSQL-164)', async () => {
  const receipts = [];
  for (const scope of [{}, { scope: 'list' }]) {
    const f = fixture();
    const target = { connection_id: sampleId(1) };
    const on = await f.run('connect', { ...target, scope: 'list', verify: false });
    assert.equal(on.status, 'SUCCEEDED', JSON.stringify(on));
    assert.equal(on.output.status, 'on');
    assert.equal(on.output.live_verified, false);

    const off = await f.run('disconnect', { ...target, ...scope });
    assert.equal(off.status, 'SUCCEEDED', JSON.stringify(off));
    assert.equal(off.cleanup_complete, true);
    assert.equal(off.output.scope, 'list');
    assert.equal(off.output.status, 'off');
    assert.equal(off.output.active, false);
    assert.equal(f.base.data.ConnectionStatus, 2);
    receipts.push(off.output);
  }
  assert.deepEqual(receipts[1], receipts[0]);
});

test('selects MySQL label mode with a read-only combo input and types a numeric lock timeout', async () => {
  const f = fixture();
  const result = await f.run('update', {
    label: 'Example MySQL', settings: { label_mode: 'auto', lock_timeout: 9 },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.label_mode, 'auto');
  assert.equal(result.output.settings.title, defaults.connection_string);
  assert.equal(result.output.settings.lock_timeout, 9);
});

test('refuses to copy a stored unsafe address into the MySQL title before switching to auto', async () => {
  const address = 'db.example.test:sales?client_secret=' + 'fixture-only';
  for (const [options, status, code, effect, clean, wizardAddress = address] of [
    [{}, 'NOT_APPLIED', 'MYSQL_UNSAFE_ADDRESS', false, true],
    [{}, 'NOT_APPLIED', 'MYSQL_UNSAFE_ADDRESS', false, true, 123],
    [{ status: 1 }, 'FAILED', 'MYSQL_UNSAFE_ADDRESS', true, true],
    [{ stuckClose: true }, 'AMBIGUOUS', 'MYSQL_UNCONFIRMED', true, false],
  ]) {
    const f = fixture(options);
    f.base.data.ConnectionPath = address;
    f.base.state.connection_string = wizardAddress;
    const result = await f.run('update', {
      label: 'Example MySQL', allow_deactivate: true, settings: { label_mode: 'auto' },
    });
    assert.ok(f.base.data.Title === 'Example MySQL', 'the visible label stayed unchanged');
    assert.equal(f.base.state.label_mode, false);
    assert.ok(!f.clicks.some(tid => /cbxConnectionTitleMode;.*item-true$|;btnDone$/.test(tid)));
    assert.equal(result.status, status);
    assert.equal(result.error?.code, code);
    assert.equal(result.effect_possible, effect);
    assert.equal(result.cleanup_complete, clean);
    assert.equal(result.output.deactivated_for_edit, options.status === 1 ? true : undefined);
    assert.equal(f.base.data.ConnectionStatus, options.status === 1 ? 2 : 0);
  }
});

test('allows MySQL auto title after a safe address replaces an unsafe stored one', async () => {
  const safe = 'next.example.test:sales';
  for (const patch of [
    { settings: { label_mode: 'auto', connection_string: safe } },
    { settings: { label_mode: 'auto' },
      connection_dialog: { action: 'apply', server: 'next.example.test', database: 'sales' } },
  ]) {
    const f = fixture();
    f.base.state.connection_string = f.base.data.ConnectionPath = 'db.example.test:sales?pwd=' + 'fixture-only';
    const result = await f.run('update', { label: 'Example MySQL', ...patch });
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(f.base.state.label_mode, true);
    assert.equal(f.base.data.Title, safe);
    assert.equal(result.output.settings.title, safe);
  }
});

test('selects MySQL certificate check mode with a read-only combo input', async () => {
  const f = fixture();
  const result = await f.run('update', {
    label: 'Example MySQL', settings: { ssl: { use_ssl: true, cert_check_mode: 'ca_only' } },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.ssl.cert_check_mode, 'ca_only');
});

test('refuses selection on disabled or read-only MySQL components and typing into a read-only lock timeout', async () => {
  for (const [fieldAccess, settings] of [
    [{ label_mode: { disabled: true } }, { label_mode: 'auto' }],
    [{ label_mode: { readOnly: true } }, { label_mode: 'auto' }],
    [{ lock_timeout: { inputReadOnly: true } }, { lock_timeout: 9 }],
  ]) {
    const f = fixture({ fieldAccess });
    const result = await f.run('update', { label: 'Example MySQL', settings });
    assert.equal(result.error?.code, 'MYSQL_FIELD_DISABLED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.ok(!f.clicks.some(tid => tid.endsWith(';trg_picker') || tid.endsWith(';btnDone')));
  }
});

test('applies all MySQL settings including Direct, wait_timeout_transaction, clear_pool, and 3-mode SSL', async () => {
  const f = fixture({ empty: true });
  const caPath = 'ssl/team=qa/db_password.pem';
  const settings = {
    label_mode: 'custom', title: 'Edited MySQL (tier=dev)', comment: 'line 1\nretry_count=3',
    connection_string: 'db.example.test:3306:next',
    login: 'mysql-test-user', login_prompt: false, without_client: true, system_tables: true, quote_names: false,
    clear_pool: false, wait_timeout_transaction: 31536000, single_session: true, busy_timeout: 42,
    connection_timeout: 17, lock_timeout: 'infinite',
    ssl: { use_ssl: true, cert_check_mode: 'ca_only', ca_cert_path: caPath,
      client_cert_path: 'ssl/client.pem', client_key_path: 'ssl/client-key.pem' },
  };
  const draft = await f.run('create', { settings });
  assert.equal(draft.status, 'SUCCEEDED', JSON.stringify(draft));
  assert.deepEqual(draft.output.settings, {
    ...settings,
    ssl: { ...settings.ssl, summary: `SSL:1:${caPath},ssl/client.pem,ssl/client-key.pem` },
  });
  assert.equal(draft.output.label, settings.title);
  assert.equal(draft.output.package_saved, false);
  const read = await f.run('read', { connection_id: draft.output.connection_id, include_properties: true });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.settings, draft.output.settings);
  assert.deepEqual(read.output.properties, [
    { name: 'Настройка кавычек', depth: 0, value: 'Обратные апострофы' },
    { name: 'Системные таблицы', depth: 0, value: false },
    { name: 'Пароль', depth: 0, value_redacted: true },
  ]);
  assert.doesNotMatch(JSON.stringify(f.journal), /db\.example\.test|\b3306\b|mysql-test-user|ca\.pem|Edited MySQL|stored-fixture/);

  // Turn SSL off while preserving paths (MYSQL-42), then test disable mode (MYSQL-36).
  const sslOff = await f.run('update', {
    connection_id: draft.output.connection_id,
    settings: { wait_timeout_transaction: 1, lock_timeout: 9, ssl: { use_ssl: false } },
  });
  assert.equal(sslOff.status, 'SUCCEEDED', JSON.stringify(sslOff));
  assert.equal(sslOff.output.settings.wait_timeout_transaction, 1);
  assert.equal(sslOff.output.settings.lock_timeout, 9);
  assert.equal(sslOff.output.settings.ssl.use_ssl, false);
  assert.equal(sslOff.output.settings.ssl.ca_cert_path, caPath);
  assert.equal(sslOff.output.settings.ssl.summary, '');

  const sslDisableEmpty = await f.run('update', {
    connection_id: draft.output.connection_id,
    settings: { ssl: { use_ssl: true, cert_check_mode: 'disable', ca_cert_path: '', client_cert_path: '', client_key_path: '' } },
  });
  assert.equal(sslDisableEmpty.status, 'SUCCEEDED', JSON.stringify(sslDisableEmpty));
  assert.equal(sslDisableEmpty.output.settings.ssl.use_ssl, true);
  assert.equal(sslDisableEmpty.output.settings.ssl.cert_check_mode, 'disable');
  assert.equal(sslDisableEmpty.output.settings.ssl.summary, '');

  const reset = await f.run('update', {
    connection_id: draft.output.connection_id, refresh_title: true,
    settings: { lock_timeout: 'default', ssl: { cert_check_mode: 'full' } },
  });
  assert.equal(reset.status, 'SUCCEEDED', JSON.stringify(reset));
  assert.equal(reset.output.settings.lock_timeout, 'default');
  assert.equal(reset.output.settings.label_mode, 'custom');
  assert.equal(reset.output.settings.title, 'MySQL');
  assert.equal(reset.output.settings.ssl.cert_check_mode, 'full');
  assert.equal(reset.output.settings.ssl.summary, 'SSL:2:');

  const emptyTitle = await f.run('update', {
    connection_id: draft.output.connection_id, allow_empty_title: true, settings: { title: '' },
  });
  assert.equal(emptyTitle.status, 'SUCCEEDED', JSON.stringify(emptyTitle));
  assert.equal(emptyTitle.output.settings.title, 'MySQL');
});

const delayedWizardValues = {
  wait_timeout_transaction: 30, connection_timeout: 20, busy_timeout: 0,
  login_prompt: true, without_client: false, system_tables: false, quote_names: true,
  clear_pool: false, single_session: false,
};

for (const action of ['read', 'update', 'create']) {
  test(`${action} waits for MySQL wizard timeouts and flags to load`, async () => {
    const f = fixture({ delayedFields: Object.keys(delayedWizardValues) });
    const result = await f.run(action, {
      ...(action !== 'create' && { label: 'Example MySQL' }),
      ...(action !== 'read' && { settings: { connection_string: 'db.example.test:3306:next' } }),
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    for (const [name, value] of Object.entries(delayedWizardValues)) {
      assert.equal(result.output.settings[name], value, name);
    }
  });
}

test('handles async SSL summary updates for MYSQL-36 empty and non-empty transitions', async () => {
  const f = fixture({ delayedSummary: true });
  f.base.ssl = {
    use_ssl: true, cert_check_mode: 2,
    ca_cert_path: 'ssl/ca.pem', client_cert_path: 'ssl/client.pem', client_key_path: 'ssl/client-key.pem',
  };
  const emptySummary = await f.run('update', {
    label: 'Example MySQL',
    settings: { ssl: { use_ssl: true, cert_check_mode: 'disable', ca_cert_path: '', client_cert_path: '', client_key_path: '' } },
  });
  assert.equal(emptySummary.status, 'SUCCEEDED', JSON.stringify(emptySummary));
  assert.equal(emptySummary.output.settings.ssl.use_ssl, true);
  assert.equal(emptySummary.output.settings.ssl.cert_check_mode, 'disable');
  assert.equal(emptySummary.output.settings.ssl.summary, '');

  const caOnly = await f.run('update', {
    label: 'Example MySQL',
    settings: { ssl: { use_ssl: true, cert_check_mode: 'ca_only', ca_cert_path: 'ssl/ca-a.pem' } },
  });
  assert.equal(caOnly.status, 'SUCCEEDED', JSON.stringify(caOnly));
  assert.equal(caOnly.output.settings.ssl.cert_check_mode, 'ca_only');
  assert.equal(caOnly.output.settings.ssl.ca_cert_path, 'ssl/ca-a.pem');

  const full = await f.run('update', {
    label: 'Example MySQL',
    settings: { ssl: { use_ssl: true, cert_check_mode: 'full', ca_cert_path: 'ssl/ca-b.pem' } },
  });
  assert.equal(full.status, 'SUCCEEDED', JSON.stringify(full));
  assert.equal(full.output.settings.ssl.cert_check_mode, 'full');
  assert.equal(full.output.settings.ssl.ca_cert_path, 'ssl/ca-b.pem');
  assert.equal(full.output.settings.ssl.summary, 'SSL:2:ssl/ca-b.pem');
});

test('waits for lock_timeout to hydrate past transient non-positive or string values', async () => {
  for (const transient of ['loading', 0]) {
    const f = fixture({ delayedLockTimeout: transient });
    f.base.state.lock_timeout = 9;
    const result = await f.run('read');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.settings.lock_timeout, 9);
  }
});

test('waits for SSL flag and certificate mode to load independently', async () => {
  for (const name of ['use_ssl', 'cert_check_mode']) {
    const f = fixture({ delayedFields: [name] });
    const result = await f.run('read');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.settings.ssl.use_ssl, false);
    assert.equal(result.output.settings.ssl.cert_check_mode, 'full');
  }
});

test('reads null lock timeout and pre-existing out-of-range wait_timeout_transaction (MYSQL-46/47/74/103/178)', async () => {
  for (const legacyWait of [0, 31536001]) {
    const f = fixture({ delayedFields: ['connection_timeout'] });
    f.base.state.lock_timeout = null;
    f.base.state.wait_timeout_transaction = legacyWait;
    const result = await f.run('read');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.settings.connection_timeout, 20);
    assert.equal(result.output.settings.lock_timeout, null);
    assert.equal(result.output.settings.wait_timeout_transaction, legacyWait);
  }
});

test('connection_dialog inspects 3-part address, verifies cancel, applies with blur, and replaces stale dialog', async () => {
  const f = fixture();
  const inspect = await f.run('read', { label: 'Example MySQL', connection_dialog: { action: 'inspect' } });
  assert.equal(inspect.status, 'SUCCEEDED', JSON.stringify(inspect));
  assert.deepEqual(inspect.output.connection_dialog_state, {
    initial_server: 'db.example.test', initial_database: '3306', applied_string: null,
  });
  const cancel = await f.run('cancel', {
    label: 'Example MySQL', verify_stay_open: true,
    connection_dialog: { action: 'cancel', server: 'abandoned.example.test', database: 'stale' },
  });
  assert.equal(cancel.status, 'SUCCEEDED', JSON.stringify(cancel));
  assert.equal(cancel.output.stayed_open, true);
  assert.equal(f.base.state.connection_string, defaults.connection_string);
  assert.ok(f.clicks.includes('msgbox;tlb;no'));

  const update = await f.run('update', {
    label: 'Example MySQL', settings: { label_mode: 'auto' },
    connection_dialog: { action: 'apply', server: 'new.example.test', database: 'next' },
  });
  assert.equal(update.status, 'SUCCEEDED', JSON.stringify(update));
  assert.equal(update.output.settings.title, 'new.example.test:next');
  assert.equal(update.output.connection_dialog_state.applied_string, 'new.example.test:next');

  const serverOnly = await f.run('update', {
    connection_id: sampleId(1), connection_dialog: { action: 'apply', server: 'db-only', database: '' },
  });
  assert.equal(serverOnly.status, 'SUCCEEDED', JSON.stringify(serverOnly));
  assert.equal(serverOnly.output.settings.connection_string, 'db-only');

  const stale = fixture({ stalePath: true });
  const replaced = await stale.run('update', {
    label: 'Example MySQL', connection_dialog: { action: 'apply', server: 'next.example.test', database: 'analytics' },
  });
  assert.equal(replaced.status, 'SUCCEEDED', JSON.stringify(replaced));
  assert.equal(replaced.output.connection_dialog_state.initial_database, 'stale');
  assert.equal(replaced.output.settings.connection_string, 'next.example.test:analytics');
});

test('reports confirmed MySQL deactivation when a mismatched applied address is discarded', async () => {
  for (const stuckClose of [false, true]) {
    const f = fixture({ status: 1, pathApplyMismatch: true, stuckClose });
    const result = await f.run('update', {
      label: 'Example MySQL', allow_deactivate: true,
      connection_dialog: { action: 'apply', server: 'next.example.test', database: 'sales' },
    });
    assert.equal(result.status, stuckClose ? 'AMBIGUOUS' : 'FAILED');
    assert.equal(result.error?.code, stuckClose ? 'MYSQL_UNCONFIRMED' : 'MYSQL_PATH_UNCONFIRMED');
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, !stuckClose);
    assert.equal(result.output.deactivated_for_edit, stuckClose ? undefined : true);
    assert.equal(f.base.data.ConnectionStatus, 2);
    assert.equal(f.base.data.ConnectionPath, defaults.connection_string);
    assert.equal(f.base.data.Title, 'Example MySQL');
    assert.ok(f.clicks.includes('msgbox;tlb;yes'));
    assert.ok(f.clicks.some(tid => tid.endsWith(';DatabasePathForm;btnApply')));
    assert.ok(f.clicks.some(tid => tid.endsWith(';btnClose')));
    assert.ok(!f.clicks.some(tid => /;(btnExecute|btnDone)$/.test(tid)));
  }
});

test('preserves single space in MySQL address and automatic title (MYSQL-17)', async () => {
  const f = fixture({ empty: true });
  const result = await f.run('create', { settings: { label_mode: 'auto', connection_string: ' ' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.connection_string, ' ');
  assert.equal(result.output.settings.title, ' ');
});

test('handles active card deactivation warning and late race without clicking global opt-out', async () => {
  const active = fixture({ status: 1 });
  const denied = await active.run('read');
  assert.equal(denied.error?.code, 'MYSQL_ACTIVE_DEACTIVATE_REQUIRED', JSON.stringify(denied));
  assert.equal(active.base.data.ConnectionStatus, 1);
  const allowed = await active.run('read', { label: 'Example MySQL', allow_deactivate: true });
  assert.equal(allowed.status, 'SUCCEEDED', JSON.stringify(allowed));
  assert.equal(allowed.output.deactivated_for_edit, true);
  assert.equal(allowed.output.status, 'off');

  const raced = fixture({ race: true });
  const refused = await raced.run('update', { label: 'Example MySQL', settings: { title: 'Unsafe to apply' } });
  assert.equal(refused.error?.code, 'MYSQL_ACTIVE_DEACTIVATE_REQUIRED', JSON.stringify(refused));
  assert.ok(raced.clicks.includes('msgbox;tlb;cancel'));
  assert.equal(raced.base.data.ConnectionStatus, 1);
  assert.ok(![...raced.clicks, ...active.clicks].includes('msgbox;tlb;no'));
});

test('refuses a conflicting MySQL create before adding a card', async () => {
  const f = fixture({ empty: true });
  const result = await f.run('create', { settings: { single_session: true, clear_pool: true } });

  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error?.code, 'MYSQL_POOL_MODE_REQUIRED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.records, []);
  assert.ok(!f.clicks.some(tid => tid.endsWith('>MySQL;TreeText') || tid.endsWith(';btnDone')));
});

test('refuses clearing the stored pool flag while enabling single-session mode', async () => {
  const f = fixture();
  f.base.state.clear_pool = true;
  const before = { ...f.base.state };

  const result = await f.run('update', {
    label: 'Example MySQL', settings: { single_session: true, clear_pool: false, busy_timeout: 17 },
  });

  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error?.code, 'MYSQL_POOL_MODE_REQUIRED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.ok(f.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(f.clicks.includes('msgbox;tlb;yes'));
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnDone')));
  assert.deepEqual(f.base.state, before);
});

test('refuses setting a new pool flag in single-session mode with or without an explicit mode', async () => {
  for (const settings of [{ clear_pool: true }, { single_session: true, clear_pool: true }]) {
    const f = fixture();
    f.base.state.single_session = true;
    const before = { ...f.base.state };

    const result = await f.run('update', { label: 'Example MySQL', settings });

    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, 'MYSQL_POOL_MODE_REQUIRED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.ok(f.clicks.includes('msgbox;tlb;yes'));
    assert.ok(!f.clicks.some(tid => tid.endsWith(';btnDone')));
    assert.deepEqual(f.base.state, before);
  }
});

test('enables single-session mode with the stored pool flag and allows repeating the flag', async () => {
  const f = fixture({ busyDisabled: true });
  const pooled = await f.run('update', { label: 'Example MySQL', settings: { clear_pool: true } });
  assert.equal(pooled.status, 'SUCCEEDED', JSON.stringify(pooled));
  assert.equal(pooled.output.settings.single_session, false);
  assert.equal(pooled.output.settings.clear_pool, true);
  const clicksBeforeSingleSession = f.clicks.length;

  const enabled = await f.run('update', {
    label: 'Example MySQL', settings: { single_session: true, busy_timeout: 17 },
  });
  assert.equal(enabled.status, 'SUCCEEDED', JSON.stringify(enabled));
  assert.equal(enabled.output.settings.single_session, true);
  assert.equal(enabled.output.settings.busy_timeout, 17);
  assert.equal(enabled.output.settings.clear_pool, true);

  const repeated = await f.run('update', {
    label: 'Example MySQL', settings: { single_session: true, clear_pool: true, busy_timeout: 18 },
  });
  assert.equal(repeated.status, 'SUCCEEDED', JSON.stringify(repeated));
  assert.equal(repeated.output.settings.clear_pool, true);
  assert.equal(repeated.output.settings.busy_timeout, 18);
  assert.ok(!f.clicks.slice(clicksBeforeSingleSession).some(tid => tid.endsWith(';pedClearPoolOnDeactivate;ValueControl;DisplayEl')));
});

test('cancels a single-session trial and preserves the original pool settings', async () => {
  const f = fixture();
  f.base.state.clear_pool = true;
  const before = { ...f.base.state };

  const result = await f.run('cancel', {
    label: 'Example MySQL', verify_stay_open: true,
    settings: { single_session: true, clear_pool: false, busy_timeout: 17 },
  });

  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.stayed_open, true);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.ok(f.clicks.includes('msgbox;tlb;no'));
  assert.ok(f.clicks.includes('msgbox;tlb;yes'));
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnDone')));
  assert.deepEqual(f.base.state, before);
});

test('reports confirmed deactivation even when the requested pool edit is refused', async () => {
  const f = fixture({ status: 1 });
  f.base.state.clear_pool = true;
  const before = { ...f.base.state };

  const result = await f.run('update', {
    label: 'Example MySQL', allow_deactivate: true, settings: { single_session: true, clear_pool: false },
  });

  assert.equal(result.status, 'FAILED', JSON.stringify(result));
  assert.equal(result.error?.code, 'MYSQL_POOL_MODE_REQUIRED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.deactivated_for_edit, true);
  assert.equal(f.base.data.ConnectionStatus, 2);
  assert.ok(f.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnDone')));
  assert.deepEqual(f.base.state, before);
});

test('keeps the pool edit refusal ambiguous when wizard cleanup cannot be confirmed', async () => {
  const f = fixture({ stuckClose: true });
  f.base.state.clear_pool = true;
  const before = { ...f.base.state };

  const result = await f.run('update', {
    label: 'Example MySQL', settings: { single_session: true, clear_pool: false },
  });

  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error?.code, 'MYSQL_UNCONFIRMED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.ok(f.clicks.includes('msgbox;tlb;yes'));
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnDone')));
  assert.deepEqual(f.base.state, before);
});

test('coordinates single_session, clear_pool, and busy_timeout and reports AMBIGUOUS when stuck', async () => {
  const disabled = fixture({ busyDisabled: true });
  const refused = await disabled.run('update', { label: 'Example MySQL', settings: { busy_timeout: 11 } });
  assert.equal(refused.error?.code, 'MYSQL_FIELD_DISABLED', JSON.stringify(refused));

  const on = await disabled.run('update', {
    label: 'Example MySQL', settings: { single_session: true, clear_pool: false, busy_timeout: 11 },
  });
  assert.equal(on.status, 'SUCCEEDED', JSON.stringify(on));
  assert.equal(on.output.settings.single_session, true);
  assert.equal(on.output.settings.clear_pool, false);
  assert.equal(on.output.settings.busy_timeout, 11);

  const off = await disabled.run('update', {
    label: 'Example MySQL', settings: { single_session: false, clear_pool: true, busy_timeout: 22 },
  });
  assert.equal(off.status, 'SUCCEEDED', JSON.stringify(off));
  assert.equal(off.output.settings.single_session, false);
  assert.equal(off.output.settings.clear_pool, true);
  assert.equal(off.output.settings.busy_timeout, 22);

  const stuck = fixture({ stuck: true });
  const result = await stuck.run('update', { label: 'Example MySQL', settings: { lock_timeout: 3000000 } });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(stuck.base.state.lock_timeout, -1);
});

test('delete confirms removal, supports cancel, and fails closed on consumers, submodels, or read-only card', async () => {
  const cancelled = fixture();
  const keep = await cancelled.run('delete', { label: 'Example MySQL', cancel_delete: true });
  assert.equal(keep.status, 'SUCCEEDED', JSON.stringify(keep));
  assert.equal(keep.output.deleted, false);
  assert.equal(keep.output.cancelled, true);
  assert.equal(cancelled.records.length, 1);
  assert.ok(cancelled.clicks.includes('msgbox;tlb;no'));

  const deleted = fixture();
  const removed = await deleted.run('delete', { label: 'Example MySQL', confirm_delete: true });
  assert.equal(removed.status, 'SUCCEEDED', JSON.stringify(removed));
  assert.equal(removed.output.deleted, true);
  assert.equal(removed.output.cancelled, false);
  assert.equal(deleted.records.length, 0);
  assert.ok(deleted.clicks.includes('msgbox;tlb;yes'));

  const withConsumer = fixture({ consumers: ['ref-1'] });
  const blocked = await withConsumer.run('delete', { label: 'Example MySQL', confirm_delete: true });
  assert.equal(blocked.error?.code, 'MYSQL_HAS_CONSUMERS', JSON.stringify(blocked));
  assert.equal(withConsumer.records.length, 1);

  const withSubmodel = fixture({ submodels: [{ FIsSubmodel: true }] });
  const unverifiable = await withSubmodel.run('delete', { label: 'Example MySQL', confirm_delete: true });
  assert.equal(unverifiable.error?.code, 'MYSQL_CONSUMERS_UNVERIFIABLE', JSON.stringify(unverifiable));
  assert.equal(withSubmodel.records.length, 1);

  const locked = fixture({ deletable: false });
  const denied = await locked.run('delete', { label: 'Example MySQL', confirm_delete: true });
  assert.equal(denied.error?.code, 'MYSQL_DELETE_UNAVAILABLE', JSON.stringify(denied));
  assert.equal(locked.records.length, 1);

  const protectedCard = fixture({ visibility: 1 });
  const protectedRemoved = await protectedCard.run('delete', { label: 'Example MySQL', confirm_delete: true });
  assert.equal(protectedRemoved.status, 'SUCCEEDED', JSON.stringify(protectedRemoved));
  assert.equal(protectedRemoved.output.deleted, true);
  assert.equal(protectedCard.records.length, 0);

  for (const visibility of [2, 3, null]) {
    const shared = fixture({ visibility });
    const refused = await shared.run('delete', { label: 'Example MySQL', confirm_delete: true });
    assert.equal(refused.error?.code, 'MYSQL_CONSUMERS_UNVERIFIABLE', JSON.stringify({ visibility, refused }));
    assert.equal(shared.records.length, 1);
  }
});

test('delete with explicit list scope matches confirmation and cancellation without scope', async () => {
  for (const confirm of [true, false]) {
    const receipts = [];
    for (const scope of [{}, { scope: 'list' }]) {
      const f = fixture();
      const decision = confirm ? { confirm_delete: true } : { cancel_delete: true };
      const outcome = await f.run('delete', { connection_id: sampleId(1), ...scope, ...decision });
      assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      assert.equal(outcome.cleanup_complete, true);
      assert.equal(outcome.output.scope, 'list');
      assert.equal(outcome.output.deleted, confirm);
      assert.equal(outcome.output.cancelled, !confirm);
      assert.equal(f.records.length, confirm ? 0 : 1);
      assert.ok(f.clicks.includes(confirm ? 'msgbox;tlb;yes' : 'msgbox;tlb;no'));
      receipts.push(outcome.output);
    }
    assert.deepEqual(receipts[1], receipts[0]);
  }
});

test('rejects invalid MySQL scope and delete flag combinations without effects', async () => {
  const f = fixture({ status: 1 });
  const target = { connection_id: sampleId(1) };
  const requests = [
    { action: 'disconnect', ...target, scope: 'wizard' },
    { action: 'delete', ...target, scope: 'wizard', confirm_delete: true },
    { action: 'delete', ...target, scope: 'wizard', cancel_delete: true },
    { action: 'delete', ...target, scope: 'list' },
    { action: 'delete', ...target, scope: 'list', confirm_delete: true, cancel_delete: true },
    { action: 'delete', ...target, scope: 'list', confirm_delete: false, cancel_delete: false },
  ];
  for (const scope of ['list', 'wizard']) {
    requests.push({ action: 'create', scope });
    for (const action of ['read', 'update', 'cancel']) requests.push({ action, ...target, scope });
  }
  for (const { action, ...args } of requests) {
    await assert.rejects(f.run(action, args), error => {
      const refusal = f.requestFailure(error);
      assert.equal(refusal.error.code, 'REQUEST_REJECTED');
      assert.equal(refusal.phase, 'request_rejected');
      assert.equal(refusal.effect_possible, false);
      return true;
    }, JSON.stringify({ action, ...args }));
  }
  assert.deepEqual(f.clicks, []);
  assert.deepEqual(f.journal, []);
  assert.equal(f.records.length, 1);
  assert.equal(f.base.data.ConnectionStatus, 1);
});

test('validates selector, ranges, combinations, credentials, and delete flags at admission', async () => {
  const { workspaceContext } = createStudioFixture();
  const rejects = [
    { label: 'extra' },
    { auth: { password: 'synthetic' } },
    { auth: { password_ref: { env: 'PATH' } } },
    { settings: { login_prompt: true }, auth: { password_ref: { env: 'LOGINOM_MYSQL_SECRET_FIXTURE' } } },
    { settings: { ssl: { cert_check_mode: 'invalid' } } },
    { settings: { title: 'x'.repeat(5001) } },
    { settings: { title: '' } },
    { settings: { wait_timeout_transaction: 0 } },
    { settings: { wait_timeout_transaction: -1 } },
    { settings: { wait_timeout_transaction: 31536001 } },
    { settings: { wait_timeout_transaction: 3.5 } },
    { settings: { connection_timeout: -1 } },
    { settings: { connection_timeout: 2073601 } },
    { settings: { busy_timeout: 2073601 } },
    { settings: { lock_timeout: -1 } },
    { settings: { lock_timeout: 0 } },
    { settings: { lock_timeout: 2147483648 } },
    { settings: { connection_string: 'mysql://login:synthetic@db.example.test/db' } },
    { settings: { connection_string: 'host\u001b:db' } },
    { connection_dialog: { action: 'apply', server: 'db.example.test' } },
    { connection_dialog: { action: 'apply', server: '', database: 'sales' } },
    { connection_dialog: { action: 'inspect', database: 'db' } },
    { confirm_delete: true },
    { cancel_delete: true },
  ];
  for (const patch of rejects) {
    assert.throws(() => op().prepare({ ...request, action: 'create', ...patch }, workspaceContext), JSON.stringify(patch));
  }
  for (const action of ['cancel', 'test']) {
    assert.throws(() => op().prepare({
      ...request, action, label: 'Example MySQL', settings: { single_session: true, clear_pool: true },
    }, workspaceContext));
  }
  assert.throws(() => op().prepare({ ...request, action: 'read' }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'read', label: 'dual', connection_id: sampleId(1) }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'delete', label: 'Example MySQL' }, workspaceContext));
  assert.throws(() => op().prepare({
    ...request, action: 'delete', label: 'Example MySQL', confirm_delete: true, cancel_delete: true,
  }, workspaceContext));
  const duplicates = fixture({ duplicate: true });
  assert.equal((await duplicates.run('read')).error.code, 'MYSQL_LABEL_AMBIGUOUS');
  assert.equal((await duplicates.run('read', { connection_id: sampleId(1) })).status, 'SUCCEEDED');
});

test('rejects assignments in MySQL connection addresses and keeps ordinary SSL paths', () => {
  const { workspaceContext } = createStudioFixture();
  for (const key of ['access_token', 'db_password', 'client_secret', 'user_pwd', 'socket_timeout']) {
    const assignment = `${key}=fixture-value`;
    const address = `db.example.test:3306:sales?${assignment}`;
    for (const patch of [
      { settings: { connection_string: address } },
      { connection_dialog: { action: 'apply', server: address, database: 'sales' } },
      { connection_dialog: { action: 'apply', server: 'db.example.test', database: `sales;${assignment}` } },
    ]) {
      assert.throws(() => op().prepare({ ...request, action: 'create', ...patch }, workspaceContext),
        /without embedded credentials or control characters/);
    }
  }
  const settings = { connection_string: 'db.example.test:3306:sales', ssl: { ca_cert_path: 'ssl/team=qa/db_password.pem' } };
  const draft = op().prepare({ ...request, action: 'create', settings }, workspaceContext);
  assert.deepEqual(draft.browserTask.parameters.settings, settings);
});

test('blocks secret assignments in MySQL SSL paths at admission and in replies', async t => {
  const paths = {
    ca_cert_path: 'ssl/db_password' + '=ca.pem',
    client_cert_path: 'ssl/client_secret' + '=fixture-cert.pem',
    client_key_path: 'ssl/access_token' + '=fixture-key.pem',
  };
  await t.test('rejects assignments in each of the three path fields', () => {
    const { workspaceContext } = createStudioFixture();
    for (const [field, path] of Object.entries(paths)) {
      assert.throws(() => op().prepare({
        ...request, action: 'create', settings: { ssl: { [field]: path } },
      }, workspaceContext), /without embedded credentials or control characters/);
    }
  });
  await t.test('redacts legacy values in the SSL paths and summary', async () => {
    const f = fixture();
    Object.assign(f.base.ssl, { use_ssl: true, ...paths });
    const result = await f.run('test', { label: 'Example MySQL' });
    assert.equal(result.status, 'SUCCEEDED');
    for (const settings of [result.output.settings, result.output.tested_settings]) {
      for (const field of [...Object.keys(paths), 'summary']) {
        assert.ok(settings.ssl[field] === '[redacted]', field + ' was redacted');
      }
    }
    const recorded = JSON.stringify([result, op().redactForLog(result), f.journal]);
    assert.ok(Object.values(paths).every(path => !recorded.includes(path.split('=')[1])));
  });
});

test('reports sanitized MySQL test error categories without echoing raw diagnostics', async () => {
  for (const [mode, category] of [
    ['Не указана строка подключения', 'empty_connection_string'],
    ['Неверный формат строки подключения', 'invalid_format'],
    ['Invalid argument: Port=BAD', 'invalid_port'],
    ["Unknown MySQL server host 'nonexistent.invalid' (-2)", 'unknown_host'],
    ["Can't connect to local MySQL server through socket '/tmp/mysql.sock' (111)", 'local_socket_failed'],
    ["Can't connect to server on '127.0.0.1' (115)", 'connection_refused'],
    ['Connection refused', 'connection_refused'],
    ["Can't connect to MySQL server on 'db.example.test' (110): Connection timed out", 'timeout'],
    ['No such file or directory', 'ssl_file_missing'],
    ['details:Unable to load client private key', 'ssl_key_load_failed'],
    ['SSL connection error: certificate verify failed', 'ssl_cert_verify_failed'],
    ['prompt', 'prompt_cancelled'],
    ['Истекло время ожидания ввода логина и пароля', 'prompt_timeout'],
    ["Access denied for user 'root'@'localhost'", 'auth_failed'],
    ["Unknown database 'missing_db'", 'database_not_found'],
    ['Connection timed out', 'timeout'],
    ['Unexpected native error', 'other'],
  ]) {
    const f = fixture({ mode });
    const output = await f.run('test', { label: 'Example MySQL', scope: 'list' });
    assert.equal(output.status, 'SUCCEEDED', JSON.stringify(output));
    assert.equal(output.output.test_passed, false);
    assert.equal(output.output.test_error_category, category, mode);
    assert.ok(!JSON.stringify(output).includes(mode.replace(/^details:/, '')) || mode === 'prompt');
  }
});

test('resolves all three MySQL secret references, primes redaction, and respects password policy', async t => {
  const name = 'LOGINOM_MYSQL_SECRET_FIXTURE';
  const previous = process.env[name];
  const sample = 'synthetic-' + 'mysql';
  process.env[name] = sample;
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  const password_ref = { env: name };
  const f = fixture();
  const updated = await f.run('update', {
    label: 'Example MySQL', auth: { password_ref }, ssl_key_password_ref: password_ref,
    settings: { comment: sample, ssl: { use_ssl: true } },
  });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.secret_applied, true);
  assert.equal(updated.output.ssl_key_secret_applied, true);
  assert.deepEqual(f.submitted, { wizard: sample, key: sample });
  assert.equal(updated.output.settings.comment, '[redacted]');
  assert.deepEqual(f.primed, [sample, sample]);
  assert.ok(!JSON.stringify([updated, f.journal]).includes(sample));
  assert.ok(!JSON.stringify(f.journal).includes(name));

  const prompt = fixture({ mode: 'prompt-failure' });
  const result = await prompt.run('test', {
    label: 'Example MySQL', prompt_auth: { action: 'submit', login: 'test-user', password_ref },
    settings: { wait_timeout_transaction: 77 },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_error_category, 'auth_failed');
  assert.equal(result.output.tested_settings.wait_timeout_transaction, 77);
  assert.equal(result.output.settings.wait_timeout_transaction, 30);
  assert.equal(prompt.submitted.prompt, sample);
  assert.deepEqual(prompt.primed, [sample]);
  assert.ok(!JSON.stringify([result, prompt.journal]).includes(sample));
  const cancelled = await prompt.run('test', { label: 'Example MySQL', prompt_auth: { action: 'cancel' } });
  assert.equal(cancelled.output.test_error_category, 'prompt_cancelled');
  assert.ok(!JSON.stringify([cancelled, prompt.journal]).includes(sample));

  const trialCancel = fixture();
  const cancelOut = await trialCancel.run('cancel', {
    label: 'Example MySQL', auth: { password_ref }, ssl_key_password_ref: password_ref,
  });
  assert.equal(cancelOut.status, 'SUCCEEDED', JSON.stringify(cancelOut));
  assert.equal(cancelOut.output.secret_applied, undefined);
  assert.equal(cancelOut.output.ssl_key_secret_applied, undefined);

  const trialTest = fixture({ mode: 'Connection refused' });
  const testOut = await trialTest.run('test', {
    label: 'Example MySQL', auth: { password_ref }, ssl_key_password_ref: password_ref,
  });
  assert.equal(testOut.status, 'SUCCEEDED', JSON.stringify(testOut));
  assert.equal(testOut.output.secret_applied, undefined);
  assert.equal(testOut.output.ssl_key_secret_applied, undefined);

  const policy = fixture({ policy: true });
  for (const patch of [{ auth: { password_ref } }, { settings: { login_prompt: false } }]) {
    const denied = await policy.run('update', { label: 'Example MySQL', ...patch });
    assert.equal(denied.error?.code, 'MYSQL_PASSWORD_SAVE_DISABLED', JSON.stringify(denied));
    assert.deepEqual(policy.submitted, {});
  }
  assert.ok(!policy.clicks.some(tid => tid.endsWith(';btnDone')));

  const readOnlyPassword = fixture({ fieldAccess: { password: { inputReadOnly: true } } });
  const denied = await readOnlyPassword.run('update', { label: 'Example MySQL', auth: { password_ref } });
  assert.equal(denied.error?.code, 'MYSQL_PASSWORD_SAVE_DISABLED', JSON.stringify(denied));
  assert.deepEqual(readOnlyPassword.submitted, {});
  assert.ok(!readOnlyPassword.clicks.some(tid => tid.endsWith(';btnDone')));
});

test('verified MySQL connect refuses a stored unsafe address after deactivation and cleans up', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mysql-refusal-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const f = fixture({ status: 1, recordExecution: createExecutionJournal({ directory, metadata: {} }) });
  const [login, syntheticPassword, host, port, syntheticToken] =
    ['mysql-fixture-user', 'fake-mysql-password', 'unsafe-mysql.example.test', '43109', 'fake-mysql-token'];
  const address = `mysql://${login}:${syntheticPassword}@${host}:${port}/sales?token=${syntheticToken}`;
  Object.assign(f.base.state, { connection_string: address, login });
  f.base.data.ConnectionPath = address;

  const result = await f.run('connect', { connection_id: sampleId(1), allow_deactivate: true });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error?.code, 'MYSQL_UNSAFE_ADDRESS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.deactivated_for_edit, true);
  assert.equal(f.base.data.ConnectionStatus, 2);
  assert.ok(f.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(!f.clicks.some(tid => /;(btnTestConnection|btnExecute|btnDone)$/.test(tid)));

  const log = readFileSync(join(directory, 'execution-events.jsonl'), 'utf8');
  assert.ok(log.includes('MYSQL_UNSAFE_ADDRESS'));
  for (const privateValue of [address, login, syntheticPassword, host, port, syntheticToken]) {
    assert.ok(!JSON.stringify([result, op().redactForLog(result), f.journal, log]).includes(privateValue));
  }
});

test('redacts pre-existing credentialed addresses in read and connection_dialog inspect', async () => {
  const sample = 'synthetic-' + 'legacy';
  for (const address of [
    'user:' + sample + '@db.example.test:3306:sales',
    'db.example.test:password=' + sample,
    'mysql://user:' + sample + '@db.example.test/sales',
  ]) {
    const f = fixture();
    Object.assign(f.base.state, { connection_string: address, title: address, label_mode: true });
    Object.assign(f.base.data, { ConnectionPath: address, Title: address });
    const result = await f.run('read', { connection_id: sampleId(1), connection_dialog: { action: 'inspect' } });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.connection_dialog_state, {
      initial_server: '', initial_database: '', applied_string: null,
    });
    assert.equal(result.output.settings.connection_string, '[redacted]');
    assert.equal(result.output.settings.title, '[redacted]');
    assert.equal(result.output.label, '[redacted]');
    assert.equal(JSON.stringify([result, f.journal]).includes(sample), false);
  }
});

test('masks MySQL addresses with stored credential assignments in read and inspect', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mysql-address-read-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sample = 'stored-fixture-value';
  const recordExecution = createExecutionJournal({ directory, metadata: {} });
  for (const [separator, key] of [['?', 'access_token'], [';', 'db_password'], ['&', 'client_secret'], ['?', 'user_pwd']]) {
    const assignment = `${key}=${sample}`;
    const address = `db.example.test:sales${separator}${assignment}`;
    const f = fixture({ recordExecution });
    Object.assign(f.base.state, { connection_string: address, title: address, label_mode: true, comment: assignment });
    Object.assign(f.base.data, { ConnectionPath: address, Title: address });
    for (const dialog of [{}, { connection_dialog: { action: 'inspect' } }]) {
      const result = await f.run('read', { connection_id: sampleId(1), ...dialog });
      assert.equal(result.status, 'SUCCEEDED');
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.output.settings.connection_string, '[redacted]');
      assert.equal(result.output.settings.title, '[redacted]');
      assert.equal(result.output.settings.comment, '[redacted]');
      assert.equal(result.output.label, '[redacted]');
      if (dialog.connection_dialog) {
        assert.deepEqual(result.output.connection_dialog_state, {
          initial_server: '', initial_database: '', applied_string: null,
        });
      }
      assert.equal(JSON.stringify([result, op().redactForLog(result), f.journal]).includes(sample), false);
    }

    f.clicks.length = 0;
    const result = await f.run('test', { connection_id: sampleId(1) });
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error?.code, 'MYSQL_UNSAFE_ADDRESS');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.ok(!f.clicks.some(tid => /;(btnTestConnection|btnExecute|btnDone)$/.test(tid)));
    assert.equal(JSON.stringify([result, op().redactForLog(result), f.journal]).includes(sample), false);
  }
  const log = readFileSync(join(directory, 'execution-events.jsonl'), 'utf8');
  assert.ok(log.includes('MYSQL_UNSAFE_ADDRESS'));
  assert.doesNotMatch(log, /db\.example\.test|stored-fixture-value/);
});

test('reads bounded UTF-8 secret files under LOGINOM_MYSQL_SECRETS_DIR without symlinks or reuse', t => {
  const root = mkdtempSync(join(tmpdir(), 'mysql-fixture-'));
  const name = 'LOGINOM_MYSQL_SECRETS_DIR', prev = process.env[name];
  process.env[name] = root;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env[name]; else process.env[name] = prev;
  });
  const sample = 'synthetic-' + 'file-ю';
  mkdirSync(join(root, 'nested'));
  writeFileSync(join(root, 'nested/input'), sample);
  writeFileSync(join(root, 'max'), 'a'.repeat(4096));
  writeFileSync(join(root, 'large'), 'a'.repeat(4097));
  writeFileSync(join(root, 'invalid'), Buffer.from([0xff]));
  writeFileSync(join(root, 'mask'), '\x1b'.repeat(8));
  for (const [file, invalid] of [['nul', '\0'], ['cr', '\r'], ['lf', '\n']]) {
    writeFileSync(join(root, file), sample + invalid);
  }
  if (process.platform !== 'win32') {
    symlinkSync(join(root, 'nested/input'), join(root, 'leaf'));
    symlinkSync(join(root, 'nested'), join(root, 'alias'));
  }

  const prep = file => ({
    ...op().prepare({ ...request, action: 'create', auth: { password_ref: { file } } }, createStudioFixture().workspaceContext),
    id: request.operation_id,
  });
  const operation = prep('nested/input'), primed = [];
  const task = { ...operation.browserTask, operationId: operation.id };
  op().beforeExecute(operation, null, { prime: obj => primed.push(obj.secret) });
  assert.deepEqual(primed, [sample]);
  const code = op().browserCode(task);
  assert.ok(code.includes(sample));
  assert.ok(!code.includes('nested/input'));
  assert.throws(() => op().browserCode(task), { code: 'MYSQL_SECRET_REF_UNAVAILABLE' });
  op().beforeExecute(operation);
  op().cleanup(operation);
  assert.throws(() => op().browserCode(task), { code: 'MYSQL_SECRET_REF_UNAVAILABLE' });

  const max = prep('max');
  op().beforeExecute(max);
  op().cleanup(max);
  for (const file of ['../nested/input', '/nested/input', 'nested', 'nested//input', 'a:stream', 'large', 'invalid', 'mask',
    'nul', 'cr', 'lf', ...(process.platform !== 'win32' ? ['leaf', 'alias/input'] : [])]) {
    assert.throws(() => op().beforeExecute(prep(file)), error =>
      error.code === 'MYSQL_SECRET_REF_UNAVAILABLE' && error.message === error.code, file);
  }
});

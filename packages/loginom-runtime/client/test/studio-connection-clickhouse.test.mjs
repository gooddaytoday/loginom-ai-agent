import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'clickhouse', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_clickhouse');

test('Dock admits a ClickHouse draft without recording connection details', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(op(), 'dock_connection_clickhouse is registered');
  const settings = { connection_string: 'db.example.test:9440:db', compression: 'lz4', lock_timeout: 'default' };
  const draft = op().prepare({ ...request, action: 'create', settings }, workspaceContext);
  assert.deepEqual(draft.browserTask.parameters.settings, settings);
  assert.deepEqual(draft.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create', scope: 'wizard' });
});

const sampleId = n => 'e0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const queryTid = el => el.getAttribute('data-tid');
const defaults = {
  label_mode: true, title: 'ClickHouse', comment: '', connection_string: 'db.example.test:9440:db',
  login: 'default', login_prompt: true, cluster: null, local_timezone: true, compression: 0,
  system_tables: false, quote_names: true, without_client: false, send_timeout: 120, recv_timeout: 120,
  connection_timeout: 20, single_session: false, busy_timeout: 0, lock_timeout: -1,
};
const sslDefaults = { use_ssl: false, cert_check_mode: 2, ca_cert_path: '', client_cert_path: '', client_key_path: '' };
const peds = {
  connection_string: 'DatabasePath', login: 'Login', login_prompt: 'LoginPrompt', cluster: 'Cluster',
  local_timezone: 'IsLocalTimeZone', compression: 'CompressionMethod', system_tables: 'SystemTables',
  quote_names: 'QuotedObjectNames', without_client: 'WithoutClient', send_timeout: 'SendTimeout',
  recv_timeout: 'RecvTimeout', connection_timeout: 'ConnectionTimeout', single_session: 'SingleConnectionMode',
  busy_timeout: 'BusyTimeout', lock_timeout: 'LockTimeout',
  use_ssl: 'UseSSL', cert_check_mode: 'CertCheckMode', ca_cert_path: 'SSLCA',
  client_cert_path: 'SSLCert', client_key_path: 'SSLKey',
};
const ped = name => 'ped' + name + ';ValueControl';

function fixture({ status = 0, statusAfterTest, mode = 'success', policy = false, stuck = false, busyDisabled = false,
  race = false, empty = false, duplicate = false, stalePath = false, delayedFields = [], readOnlyInputs = [],
  certModeStore, clearsZeroLockTimeout = true, afterDone, stuckCleanup = false } = {}) {
  const f = createStudioFixture(), { document, globals, pkg, workflow, controller, components } = f;
  const { workflow_ref: ref } = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm', F = W + ';ClickHouseDBConnectionWizard';
  const R = F + ';pedDatabasePath;DatabasePathForm', S = W + ';SSLParamsForm', P = 'DBLoginPromptForm';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} }, connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  const actions = new Map(), edits = new Map(), records = [], clicks = [], journal = [], primed = [], submitted = {};
  const scenarioView = controller.FController;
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
  button(moduleRoot, 'ListView;headercontainer;title_Scenario', () => {
    if (!stuckCleanup) navigate(workflow, scenarioView);
  }, 'Scenario');
  navigate(workflow, scenarioView);
  const add = (title, state, connectionStatus = 0) => {
    const model = { ParentNode: connections, FConnectionNode: { Guid: Promise.resolve(sampleId(records.length + 1)) } };
    const record = { state, ssl: { ...sslDefaults }, data: {
      Data: model, IconCls: 'bg-vendor-icon-clickhousedbconnection', Group: 'ClickHouse',
      Title: title, ConnectionPath: state.connection_string, ConnectionStatus: connectionStatus,
    } };
    record.element = button(listRoot, 'row-' + records.length, () => { chosen = record; });
    records.push(record);
    view.Store = f.makeStore(records);
    return record;
  };
  const base = empty ? null : add('Example CH', { ...defaults, label_mode: false, title: 'Example CH' }, status);
  if (duplicate) add('Example CH', { ...defaults });
  const branch = 'pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
  const vendor = button(listRoot, branch + '>ClickHouse;TreeText', () => add('ClickHouse', { ...defaults, connection_string: '' }));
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
    const loadedAt = tick + (delayedFields.includes(key) ? 250 : 0);
    const field = el(root, name, { getValue: () => tick < loadedAt ? null : values[key], readOnly: options.readOnly });
    const input = el(field, name + ';InputEl');
    input.type = options.password ? 'password' : 'text';
    input.readOnly = readOnlyInputs.includes(key);
    cmp(field).inputEl = { dom: input };
    if (options.disabled) Object.defineProperty(cmp(field), 'disabled', { get: options.disabled });
    const write = value => { values[key] = value; options.change?.(); };
    edits.set(input, value => {
      assert.ok(!cmp(field).disabled && !cmp(field).readOnly && !input.readOnly);
      if (value !== undefined) write(typeof values[key] === 'number' && !options.password ? Number(value) : value);
      options.blur?.();
    });
    if (typeof values[key] === 'boolean' && !options.choices) button(field, 'DisplayEl', () => {
      assert.ok(!cmp(field).disabled && !cmp(field).readOnly);
      write(!values[key]);
    });
    if (options.choices) button(field, 'trg_picker', () => {
      const picker = el(document.body, name + ';boundlist');
      const choices = options.choices.filter(([, value]) => value !== options.hiddenChoice);
      const rows = options.choices.map(([text, value]) => ({ get: key => key === 'Value' ? value : text }));
      const visibleRows = rows.filter(row => row.get('Value') !== options.hiddenChoice);
      const store = f.makeStore(rows, { visibleRows, ...options.store });
      store.getRange = () => visibleRows;
      Object.assign(cmp(field), {
        isExpanded: true, getPicker: () => ({ el: { dom: picker } }),
        valueField: 'Value', displayField: 'text', getStore: () => store,
      });
      for (const [caption, value] of choices) {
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
      const login = { label: 'Example CH', path: address, user: 'default', pw: '' };
      editor(root, 'edtDatabaseTag', login, 'label', { readOnly: true });
      editor(root, 'edtDatabasePath', login, 'path', { readOnly: true });
      editor(root, 'edtLogin', login, 'user');
      editor(root, 'edtPassword', login, 'pw', { password: true });
      button(root, 'btnApply', () => {
        submitted.prompt = login.pw;
        root.remove();
        if (mode === 'prompt-failure') msg('Authentication failed ' + login.pw, ok, true);
        else msg('Тестирование соединения прошло успешно', ok);
      }, 'Подключиться');
      button(root, 'btnCancel', () => { root.remove(); msg('Подключение прервано', ok, true); }, 'Отмена');
    } else if (mode.startsWith('details:')) msg('Ошибка', ok, true, mode.slice(8));
    else msg(mode, ok, true);
  };
  const open = record => {
    const wizard = el(document.body, W), form = el(wizard, F), model = record.data.Data;
    navigate({ ParentNode: model }, { FModelNode: model.FConnectionNode });
    const discard = () => { wizard.remove(); navigate(connections, view); };
    const values = { ...record.state, title: record.state.title || 'ClickHouse', password: '\x1b'.repeat(8) };
    let sslValues = { ...record.ssl }, pathWindow;
    let busy = busyDisabled && !values.single_session;
    const autoTitle = () => { if (values.label_mode) values.title = values.connection_string || 'ClickHouse'; };
    editor(form, 'cbxConnectionTitleMode', values, 'label_mode', { choices: [['Авто', true], ['Вручную', false]], change: autoTitle });
    const title = editor(form, 'fldLabel', values, 'title');
    const refresh = button(title, 'trg_trgReturnDefaultConnectionTitle', () => { values.title = 'ClickHouse'; });
    if (values.label_mode) refresh.style.display = 'none';
    editor(form, 'fldDescription', values, 'comment');
    editor(form, ped('Password'), values, 'password', { password: true, disabled: () => policy || values.login_prompt });
    for (const name of Object.keys(defaults).filter(name => peds[name])) {
      const options = {
        connection_string: { blur: autoTitle },
        login_prompt: { disabled: () => policy },
        without_client: { readOnly: true },
        compression: { choices: [['Без сжатия', 0], ['LZ4', 1]] },
        lock_timeout: { choices: [['По умолчанию', -1], ['∞', 2147483647], ['5', 5]] },
        single_session: { change: () => { busy = !values.single_session; } },
        busy_timeout: { disabled: () => busy },
      }[name];
      const field = editor(form, ped(peds[name]), values, name, options);
      if (name === 'cluster' && mode === 'cluster-prompt') button(field, 'trg_picker', () => {
        const prompt = el(document.body, P, { $className: 'bg.app.view.DBLoginPromptForm' }, '', 'x-window');
        const login = { label: 'Example CH', path: values.connection_string, user: 'default', pw: '' };
        editor(prompt, 'edtDatabaseTag', login, 'label', { readOnly: true });
        editor(prompt, 'edtDatabasePath', login, 'path', { readOnly: true });
        editor(prompt, 'edtLogin', login, 'user');
        editor(prompt, 'edtPassword', login, 'pw', { password: true });
        const finish = message => {
          prompt.remove();
          const toast = el(document.body, 'toast-1', {}, message, 'x-window bg-notify-msg-color-error');
          button(toast, 'p.h;close', () => toast.remove());
        };
        button(prompt, 'btnCancel', () => finish('Ошибка получения списка кластеров: подключение прервано'), 'Отмена');
        button(prompt, 'btnApply', () => finish('Ошибка получения списка кластеров: Connection refused'), 'Подключиться');
      });
      if (name === 'connection_string') button(field, 'trg_picker', () => {
        if (pathWindow) { document.body.appendChild(pathWindow); return; }
        pathWindow = el(document.body, R, { $className: 'bg.wizards.connection.view.DatabasePathForm' }, '', 'x-window');
        const [server = '', db = ''] = values.connection_string.split(':');
        const path = stalePath ? { server: 'abandoned.example.test', db: 'stale' } : { server, db };
        editor(pathWindow, 'cbxPathServer', path, 'server');
        editor(pathWindow, 'txtPathTable', path, 'db');
        button(pathWindow, 'btnApply', () => {
          values.connection_string = path.db ? path.server + ':' + path.db : path.server;
          pathWindow.remove();
        });
        button(pathWindow, 'btnCancel', () => pathWindow.remove(), 'Отмена');
      });
    }
    for (const name of ['pedCharacterSet', 'pedClearPoolOnDeactivate']) {
      const field = el(form, F + ';' + name);
      field.style.display = 'none';
    }
    const addHiddenSources = (root, fields) => {
      for (const name of fields) {
        const base = queryTid(root) + ';ped' + name;
        el(root, base + ';SwitchButton').style.display = 'none';
        el(root, base + ';VariableControl', { getStore: () => ({ getCount: () => 0 }) }).style.display = 'none';
      }
    };
    addHiddenSources(form, ['DatabasePath', 'Login', 'SendTimeout', 'Cluster', 'IsLocalTimeZone', 'Password', 'LoginPrompt']);
    const summary = el(form, F + ';edtSSLParams', { getValue: () => sslValues.use_ssl ? 'SSL' : '', readOnly: true });
    button(summary, 'trg_btnSSLOpenParams', () => {
      const root = el(document.body, S, { $className: 'bg.wizards.connection.view.SSLParamsForm' }, '', 'x-window');
      const draft = { ...sslValues, keyPassword: '\x1b'.repeat(8) };
      const certModeOptions = certModeStore ? {
        choices: [['  Отключена', 0], ['  Только подпись', 1], ['  Полная', 2]],
        hiddenChoice: 1,
        store: { filtered: true, totalCount: 3, ...certModeStore },
      } : { choices: [['Отключена', 0], ['Полная', 2]] };
      for (const name of Object.keys(sslDefaults)) {
        const field = editor(root, ped(peds[name]), draft, name, name === 'cert_check_mode' ? certModeOptions : {});
        if (!name.endsWith('_path') || mode !== 'ssl-picker') continue;
        button(field, 'trg_picker', () => {
          const picker = el(document.body, 'OpenDialogForm', {
            $className: 'bg.filedialog.view.OpenDialogForm', modal: true, zIndexManager: globals.Ext.WindowManager,
          }, '', 'x-window');
          globals.Ext.WindowManager.front = cmp(picker);
          button(picker, 'up', () => assert.fail('Unexpected file-navigation gesture'));
          button(picker, 'btnOpen', () => assert.fail('Unexpected file selection'));
          button(picker, 'btnCancel', () => {
            picker.remove();
            globals.Ext.WindowManager.front = null;
          }, 'Отмена');
        });
      }
      addHiddenSources(root, ['UseSSL', 'CertCheckMode', 'SSLCA', 'SSLKeyPassword']);
      editor(root, ped('SSLKeyPassword'), draft, 'keyPassword', { password: true });
      button(root, 'btnApply', () => {
        const { keyPassword, ...fields } = draft;
        if (keyPassword !== '\x1b'.repeat(8)) submitted.key = keyPassword;
        sslValues = fields;
        root.remove();
      });
      button(root, 'btnCancel', () => root.remove(), 'Отмена');
    });
    const center = el(wizard, W + ';cntCenter');
    center.rect = { ...center.rect, width: 1232 };
    button(wizard, 'btnResize', () => { center.rect.width = center.rect.width === 1232 ? 900 : 1232; });
    button(wizard, 'btnClose', () => msg('Вы действительно хотите закрыть мастер настройки?',
      [['yes', 'Да', discard], ['no', 'Нет']]));
    for (const name of ['btnDone', 'btnExecute']) button(wizard, name, () => {
      if (stuck && name === 'btnDone') return;
      const { password, ...state } = values;
      if (clearsZeroLockTimeout && state.lock_timeout === 0) state.lock_timeout = null;
      if (password !== '\x1b'.repeat(8)) submitted.wizard = password;
      record.state = state;
      record.ssl = sslValues;
      record.data.Title = state.title;
      record.data.ConnectionPath = state.connection_string;
      if (name === 'btnExecute') record.data.ConnectionStatus = 1;
      if (name === 'btnDone') afterDone?.(record);
      discard();
    });
    button(form, 'btnTestConnection', () => {
      if (statusAfterTest !== undefined) record.data.ConnectionStatus = statusAfterTest;
      testResult(values.connection_string);
    });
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
  button(listRoot, 'tbrActions;btnConnect', () => { chosen.data.ConnectionStatus = chosen.data.ConnectionStatus === 1 ? 2 : 1; });
  button(listRoot, 'tbrActions;btnTestConnection', () => testResult(chosen.data.ConnectionPath));
  let inspector;
  const toggle = button(listRoot, 'btnShowDescription', () => {
    if (inspector) {
      inspector.remove();
      inspector = null;
      toggle.classList.remove('x-btn-pressed');
      return;
    }
    const rows = [
      { data: { text: 'Настройка кавычек', DisplayValue: 'Двойные кавычки' }, getDepth: () => 1 },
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
    execute, onRecord: record => journal.push(record),
    redactor: Object.assign(value => value, { prime: obj => primed.push(obj.secret) }),
  });
  return {
    records, base, clicks, journal, primed, submitted, workspaceContext: f.workspaceContext,
    runBrowser(browserTask) {
      const task = { ...browserTask, operationId: request.operation_id, deadline: tick + 20_000 };
      return execute('async page => ' + op().browserCode(task));
    },
    async run(action, args = action === 'create' ? {} : { label: 'Example CH' }) {
      const outcome = await runtime.runStudioOp(op(), { ...request, operation_id: 'ch-' + ++sequence, action, ...args });
      if (outcome.cleanup_complete) assert.equal(controller.Node.data.node, workflow);
      return outcome;
    },
  };
}

test('verified connect tests first and refuses deferred activation on a closed port', async () => {
  const failed = fixture({ mode: 'Connection refused' });
  const refusal = await failed.run('connect');
  assert.equal(refusal.status, 'NOT_APPLIED', JSON.stringify(refusal));
  assert.equal(refusal.effect_possible, false);
  assert.equal(refusal.cleanup_complete, true);
  assert.equal(refusal.error?.code, 'CLICKHOUSE_CONNECT_TEST_FAILED', JSON.stringify(refusal));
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

test('verified connect waits for the wizard address before matching the login prompt', async () => {
  const f = fixture({ mode: 'prompt', delayedFields: ['connection_string', 'connection_timeout'] });
  const out = await f.run('connect', { label: 'Example CH', prompt_auth: { action: 'cancel' } });
  assert.equal(out.error?.code, 'CLICKHOUSE_CONNECT_TEST_FAILED', JSON.stringify(out));
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.effect_possible, false);
  assert.equal(out.output.test_error_category, 'prompt_cancelled');
  assert.equal(out.cleanup_complete, true);
  assert.equal(f.base.data.ConnectionStatus, 0);
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnExecute')));
});

test('verified connect reports a change when its wizard test fails after a status change or deactivation', async () => {
  for (const [options, deactivated, finalStatus] of [
    [{ statusAfterTest: 3 }, undefined, 3],
    [{ status: 1 }, true, 2],
  ]) {
    const f = fixture({ mode: 'Connection refused', ...options });
    const out = await f.run('connect', { label: 'Example CH', allow_deactivate: true });
    assert.equal(out.status, 'FAILED', JSON.stringify(out));
    assert.equal(out.error?.code, 'CLICKHOUSE_CONNECT_TEST_FAILED');
    assert.equal(out.effect_possible, true);
    assert.equal(out.cleanup_complete, true);
    assert.equal(out.output.connection_id, sampleId(1));
    assert.equal(out.output.deactivated_for_edit, deactivated);
    assert.equal(f.base.data.ConnectionStatus, finalStatus);
    assert.ok(!f.clicks.some(tid => tid.endsWith(';btnExecute')));
  }
});

test('requires wizard scope for explicit connect verification at admission', () => {
  const { workspaceContext } = createStudioFixture();
  assert.throws(() => op().prepare({
    ...request, action: 'connect', label: 'Example CH', scope: 'list', verify: true,
  }, workspaceContext), { code: 'CLICKHOUSE_VERIFY_REQUIRES_WIZARD' });
});

test('browser refuses explicit list verification before interacting with Studio', async () => {
  const f = fixture({ mode: 'Connection refused' });
  const { browserTask } = op().prepare({ ...request, action: 'connect', label: 'Example CH', scope: 'list' }, f.workspaceContext);
  const out = await f.runBrowser({ ...browserTask, parameters: { ...browserTask.parameters, verify: true } });
  assert.equal(out.status, 'NOT_APPLIED', JSON.stringify(out));
  assert.equal(out.error?.code, 'CLICKHOUSE_VERIFY_REQUIRES_WIZARD');
  assert.equal(f.base.data.ConnectionStatus, 0);
  assert.deepEqual(f.clicks, []);
});

test('unverified activation and disconnect only confirm the flag', async () => {
  for (const args of [{ verify: false }, { scope: 'list' }]) {
    const f = fixture({ mode: 'Connection refused' });
    const out = await f.run('connect', { connection_id: '{' + sampleId(1) + '}', ...args });
    assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
    assert.equal(out.output.live_verified, false);
    assert.ok(!f.clicks.some(tid => tid.endsWith(';btnTestConnection')));
    assert.equal((await f.run('disconnect')).output.status, 'off');
  }
});

test('applies ClickHouse settings and reads them back from the same card', async () => {
  const f = fixture({ empty: true });
  const settings = {
    label_mode: 'custom', title: 'Edited title', comment: 'line 1\nline 2', connection_string: 'db.example.test:9440:next',
    login: 'analyst', login_prompt: false, cluster: 'cluster-a', local_timezone: false, compression: 'lz4',
    system_tables: true, quote_names: false, send_timeout: 0, recv_timeout: 2073600, connection_timeout: 17,
    single_session: true, busy_timeout: 42, lock_timeout: 'infinite',
    ssl: { use_ssl: true, cert_check_mode: 'disable', ca_cert_path: '/demo/ca.pem',
      client_cert_path: '/demo/cert.pem', client_key_path: '/demo/key.pem' },
  };
  const draft = await f.run('create', { settings });
  assert.equal(draft.status, 'SUCCEEDED', JSON.stringify(draft));
  assert.deepEqual(draft.output.settings, { ...settings, without_client: false, ssl: { ...settings.ssl, summary: 'SSL' } });
  assert.equal(draft.output.package_saved, false);
  const read = await f.run('read', { connection_id: draft.output.connection_id, include_properties: true });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.deepEqual(read.output.settings, draft.output.settings);
  assert.deepEqual(read.output.properties, [
    { name: 'Настройка кавычек', depth: 0, value: 'Двойные кавычки' },
    { name: 'Пароль', depth: 0, value_redacted: true },
  ]);
  assert.doesNotMatch(JSON.stringify(f.journal), /db\.example\.test|ca\.pem|Edited title|stored-fixture/);
  const reset = await f.run('update', { connection_id: draft.output.connection_id, refresh_title: true,
    settings: { lock_timeout: 'default' } });
  assert.equal(reset.status, 'SUCCEEDED', JSON.stringify(reset));
  assert.equal(reset.output.settings.lock_timeout, 'default');
  assert.equal(reset.output.settings.label_mode, 'custom');
  assert.equal(reset.output.settings.title, 'ClickHouse');
  const emptyTitle = await f.run('update', { connection_id: draft.output.connection_id, allow_empty_title: true,
    settings: { title: '' } });
  assert.equal(emptyTitle.status, 'SUCCEEDED', JSON.stringify(emptyTitle));
});

test('switches ClickHouse dropdowns with read-only text inputs', async () => {
  const f = fixture({ readOnlyInputs: ['label_mode', 'compression', 'cert_check_mode', 'lock_timeout'] });
  for (const [label_mode, compression, cert_check_mode, lock_timeout] of [
    ['auto', 'lz4', 'disable', 'infinite'],
    ['custom', 'none', 'full', 'default'],
  ]) {
    const settings = { label_mode, compression, lock_timeout, ssl: { use_ssl: true, cert_check_mode } };
    const out = await f.run('update', { connection_id: sampleId(1), settings });
    assert.equal(out.status, 'SUCCEEDED', JSON.stringify(out));
    assert.equal(out.output.settings.label_mode, label_mode);
    assert.equal(out.output.settings.compression, compression);
    assert.equal(out.output.settings.ssl.cert_check_mode, cert_check_mode);
    assert.equal(out.output.settings.lock_timeout, lock_timeout);
  }
});

test('persists both certificate modes from the locally filtered ClickHouse SSL dropdown', async () => {
  const f = fixture({ certModeStore: {}, readOnlyInputs: ['cert_check_mode'] });
  f.base.ssl.use_ssl = true;
  const selector = { connection_id: sampleId(1) };
  assert.equal((await f.run('read', selector)).output.settings.ssl.cert_check_mode, 'full');
  for (const cert_check_mode of ['disable', 'full']) {
    const updated = await f.run('update', { ...selector, settings: { ssl: { cert_check_mode } } });
    assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
    const read = await f.run('read', selector);
    assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
    assert.equal(read.output.settings.ssl.cert_check_mode, cert_check_mode);
  }
});

test('refuses remote-filtered, buffered, or loading ClickHouse SSL dropdowns', async () => {
  for (const flag of ['remoteFilter', 'buffered', 'loading']) {
    const f = fixture({ certModeStore: { [flag]: true }, readOnlyInputs: ['cert_check_mode'] });
    f.base.ssl.use_ssl = true;
    const result = await f.run('update', {
      connection_id: sampleId(1), settings: { ssl: { cert_check_mode: 'disable' } },
    });
    assert.equal(result.status, 'NOT_APPLIED', flag);
    assert.equal(result.error?.code, 'CLICKHOUSE_EDIT_UNAVAILABLE', flag);
    assert.equal(result.effect_possible, false, flag);
    assert.equal(result.cleanup_complete, true, flag);
    assert.equal(f.base.ssl.cert_check_mode, 2, flag);
    assert.ok(!f.clicks.some(tid => tid.endsWith(';item-0')), flag);
  }
});

const delayedWizardValues = {
  send_timeout: 120, recv_timeout: 120, connection_timeout: 20, busy_timeout: 0,
  login_prompt: true, local_timezone: true, system_tables: false, quote_names: true,
  without_client: false, single_session: false,
};

for (const action of ['read', 'update', 'create']) {
  test(`${action} waits for ClickHouse wizard timeouts and flags to load`, async () => {
    const f = fixture({ delayedFields: Object.keys(delayedWizardValues) });
    const result = await f.run(action, {
      ...(action !== 'create' && { label: 'Example CH' }),
      ...(action !== 'read' && { settings: { connection_string: 'db.example.test:9440:next' } }),
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    for (const [name, value] of Object.entries(delayedWizardValues)) {
      assert.equal(result.output.settings[name], value, name);
    }
  });
}

test('waits for the SSL flag and certificate mode to load independently', async () => {
  for (const name of ['use_ssl', 'cert_check_mode']) {
    const f = fixture({ delayedFields: [name] });
    const result = await f.run('read');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.settings.ssl.use_ssl, false);
    assert.equal(result.output.settings.ssl.cert_check_mode, 'full');
  }
});

test('reads an empty lock timeout after the ClickHouse wizard loads (CH-78)', async () => {
  const f = fixture({ delayedFields: ['connection_timeout'] });
  f.base.state.lock_timeout = null;
  const result = await f.run('read');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.connection_timeout, 20);
  assert.equal(result.output.settings.lock_timeout, null);
});

test('applies only the explicit server and database and blurs the path for auto-title', async () => {
  const f = fixture();
  const inspect = await f.run('read', { label: 'Example CH', connection_dialog: { action: 'inspect' } });
  assert.equal(inspect.status, 'SUCCEEDED', JSON.stringify(inspect));
  assert.deepEqual(inspect.output.connection_dialog_state, {
    initial_server: 'db.example.test', initial_database: '9440', applied_string: null,
  });
  const cancel = await f.run('cancel', { label: 'Example CH', verify_stay_open: true,
    connection_dialog: { action: 'cancel', server: 'abandoned.example.test:1234', database: 'stale' } });
  assert.equal(cancel.status, 'SUCCEEDED', JSON.stringify(cancel));
  assert.equal(cancel.output.stayed_open, true);
  assert.equal(f.base.state.connection_string, defaults.connection_string);
  assert.ok(f.clicks.includes('msgbox;tlb;no'));
  const update = await f.run('update', { label: 'Example CH', settings: { label_mode: 'auto' },
    connection_dialog: { action: 'apply', server: 'new.example.test:8443', database: 'next' } });
  assert.equal(update.status, 'SUCCEEDED', JSON.stringify(update));
  assert.equal(update.output.settings.title, 'new.example.test:8443:next');
  assert.equal(update.output.connection_dialog_state.applied_string, update.output.settings.connection_string);
  const direct = await f.run('update', { connection_id: sampleId(1), settings: { connection_string: 'host:9440:db' } });
  assert.equal(direct.output.settings.title, 'host:9440:db');
});

test('preserves edge spaces in the ClickHouse address and its automatic title', async () => {
  const f = fixture({ empty: true });
  const connection_string = ' db.example.test:9440:next ';
  const result = await f.run('create', { settings: { label_mode: 'auto', connection_string } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.connection_string, connection_string);
  assert.equal(result.output.settings.title, result.output.settings.connection_string);
});

test('replaces both cancelled values when Studio reuses the address dialog', async () => {
  const f = fixture({ stalePath: true });
  const result = await f.run('update', { label: 'Example CH',
    connection_dialog: { action: 'apply', server: 'next.example.test:9440', database: 'analytics' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.connection_dialog_state.initial_database, 'stale');
  assert.equal(result.output.settings.connection_string, 'next.example.test:9440:analytics');
});

test('E8002 accepts only the explicit deactivation and cancels a late warning', async () => {
  const active = fixture({ status: 1 });
  const denied = await active.run('read');
  assert.equal(denied.error?.code, 'CLICKHOUSE_ACTIVE_DEACTIVATE_REQUIRED', JSON.stringify(denied));
  assert.equal(active.base.data.ConnectionStatus, 1);
  const allowed = await active.run('read', { label: 'Example CH', allow_deactivate: true });
  assert.equal(allowed.status, 'SUCCEEDED', JSON.stringify(allowed));
  assert.equal(allowed.output.deactivated_for_edit, true);
  assert.equal(allowed.output.status, 'off');
  const raced = fixture({ race: true });
  const refused = await raced.run('update', { label: 'Example CH', settings: { title: 'Unsafe to apply' } });
  assert.equal(refused.error?.code, 'CLICKHOUSE_ACTIVE_DEACTIVATE_REQUIRED', JSON.stringify(refused));
  assert.ok(raced.clicks.includes('msgbox;tlb;cancel'));
  assert.equal(raced.base.data.ConnectionStatus, 1);
  assert.ok(![...raced.clicks, ...active.clicks].includes('msgbox;tlb;no'));
});

test('uses the current busy timeout availability and confirms the wizard actually closed', async () => {
  const initial = fixture();
  const open = await initial.run('update', { label: 'Example CH', settings: { busy_timeout: 11, lock_timeout: 1 } });
  assert.equal(open.status, 'SUCCEEDED', JSON.stringify(open));
  assert.equal(open.output.settings.busy_timeout, 11);
  const disabled = fixture({ busyDisabled: true });
  const refused = await disabled.run('update', { label: 'Example CH', settings: { busy_timeout: 11 } });
  assert.equal(refused.error?.code, 'CLICKHOUSE_FIELD_DISABLED', JSON.stringify(refused));
  const resumed = await disabled.run('update', { label: 'Example CH', settings: { single_session: true, busy_timeout: 11 } });
  assert.equal(resumed.status, 'SUCCEEDED', JSON.stringify(resumed));
  const stuck = fixture({ stuck: true });
  const result = await stuck.run('update', { label: 'Example CH', settings: { lock_timeout: 3000000 } });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(stuck.base.state.lock_timeout, -1);
});

test('updates the busy timeout together with enabling or disabling single session', async () => {
  const f = fixture({ busyDisabled: true });
  for (const [single_session, busy_timeout] of [[true, 11], [false, 22]]) {
    const result = await f.run('update', { label: 'Example CH', settings: { single_session, busy_timeout } });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.settings.single_session, single_session);
    assert.equal(result.output.settings.busy_timeout, busy_timeout);
  }
});

test('validates selector, values, credentials, and action-specific arguments at admission', async () => {
  const { workspaceContext } = createStudioFixture();
  const rejects = [
    { label: 'extra' }, { auth: { password: 'synthetic' } }, { auth: { password_ref: { env: 'PATH' } } },
    { settings: { without_client: false } }, { settings: { ssl: { cert_check_mode: 'ca_only' } } },
    { settings: { title: 'x'.repeat(5001) } }, { settings: { title: '' } },
    { settings: { lock_timeout: -1 } }, { settings: { lock_timeout: 2147483648 } },
    { settings: { recv_timeout: 2073601 } }, { settings: { send_timeout: 1.5 } },
    { settings: { connection_string: 'clickhouse://login:synthetic@db.example.test/db' } },
    { settings: { connection_string: 'host\u001b:db' } },
    { connection_dialog: { action: 'apply', server: 'db.example.test:9440' } },
    { connection_dialog: { action: 'inspect', database: 'db' } },
  ];
  for (const patch of rejects) assert.throws(() => op().prepare({ ...request, action: 'create', ...patch }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'read' }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'read', label: 'dual', connection_id: sampleId(1) }, workspaceContext));
  const duplicates = fixture({ duplicate: true });
  assert.equal((await duplicates.run('read')).error.code, 'CLICKHOUSE_LABEL_AMBIGUOUS');
  assert.equal((await duplicates.run('read', { connection_id: sampleId(1) })).status, 'SUCCEEDED');
});

test('reports sanitized native test categories without echoing diagnostics', async () => {
  for (const [mode, category] of [
    ['Не указана строка подключения', 'empty_connection_string'],
    ['Неверный формат строки подключения', 'invalid_format'], ['Порт указан неверно', 'invalid_port'],
    ['Name or service not known', 'unknown_host'], ['Connection refused', 'connection_refused'],
    ['No such file or directory', 'ssl_file_missing'], ['details:Unable to load client private key', 'ssl_key_load_failed'],
    ['prompt', 'prompt_cancelled'], ['Истекло время ожидания ввода логина и пароля', 'prompt_timeout'],
    ['Authentication failed', 'auth_failed'], ['Connection timed out', 'timeout'], ['Unexpected native error', 'other'],
  ]) {
    const f = fixture({ mode });
    const output = await f.run('test', { label: 'Example CH', scope: 'list' });
    assert.equal(output.status, 'SUCCEEDED', JSON.stringify(output));
    assert.equal(output.output.test_passed, false);
    assert.equal(output.output.test_error_category, category, mode);
    assert.ok(!JSON.stringify(output).includes(mode.replace(/^details:/, '')) || mode === 'prompt');
  }
});

test('resolves all three secret references, primes redaction, and keeps secrets out of receipts and records', async t => {
  const name = 'LOGINOM_CH_SECRET_FIXTURE';
  const previous = process.env[name];
  const sample = 'synthetic-' + 'clickhouse';
  process.env[name] = sample;
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  const password_ref = { env: name };
  const f = fixture();
  const updated = await f.run('update', { label: 'Example CH', auth: { password_ref }, ssl_key_password_ref: password_ref,
    settings: { comment: sample, ssl: { use_ssl: true } } });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.secret_applied, true);
  assert.equal(updated.output.ssl_key_secret_applied, true);
  assert.deepEqual(f.submitted, { wizard: sample, key: sample });
  assert.equal(updated.output.settings.comment, '[redacted]');
  assert.deepEqual(f.primed, [sample, sample]);
  assert.ok(!JSON.stringify([updated, f.journal]).includes(sample));
  assert.ok(!JSON.stringify(f.journal).includes(name));

  const prompt = fixture({ mode: 'prompt-failure' });
  const result = await prompt.run('test', { label: 'Example CH', prompt_auth: { action: 'submit', login: 'test-user', password_ref },
    settings: { send_timeout: 37 } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_error_category, 'auth_failed');
  assert.equal(result.output.tested_settings.send_timeout, 37);
  assert.equal(result.output.settings.send_timeout, 120);
  assert.equal(prompt.submitted.prompt, sample);
  assert.deepEqual(prompt.primed, [sample]);
  assert.ok(!JSON.stringify([result, prompt.journal]).includes(sample));
  const cancelled = await prompt.run('test', { label: 'Example CH', prompt_auth: { action: 'cancel' } });
  assert.equal(cancelled.output.test_error_category, 'prompt_cancelled');
  assert.ok(!JSON.stringify([cancelled, prompt.journal]).includes(sample));

  const policy = fixture({ policy: true });
  for (const patch of [{ auth: { password_ref } }, { settings: { login_prompt: false } }]) {
    const denied = await policy.run('update', { label: 'Example CH', ...patch });
    assert.equal(denied.error?.code, 'CLICKHOUSE_PASSWORD_SAVE_DISABLED', JSON.stringify(denied));
    assert.deepEqual(policy.submitted, {});
  }
  assert.ok(!policy.clicks.some(tid => tid.endsWith(';btnDone')));
});

test('does not disclose embedded credentials in a pre-existing address or automatic label', async () => {
  const f = fixture();
  const address = 'clickhouse://:' + 'legacy-fixture' + '@db.example.test/db';
  Object.assign(f.base.state, { connection_string: address, title: address, label_mode: true });
  Object.assign(f.base.data, { ConnectionPath: address, Title: address });
  const result = await f.run('read', { connection_id: sampleId(1) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.label, '[redacted]');
  assert.equal(result.output.settings.connection_string, '[redacted]');
  assert.equal(result.output.settings.title, '[redacted]');
});

test('reads properties and masks a saved address without opening the dialog for credentials', async () => {
  const sample = 'synthetic-' + 'legacy';
  for (const address of [
    'user:' + sample + '@db.example.test:9440:db',
    'db.example.test:password=' + sample,
    'user:prefix:' + sample + '@db.example.test:9440:db',
  ]) {
    const f = fixture();
    Object.assign(f.base.state, { connection_string: address, title: address, label_mode: true });
    Object.assign(f.base.data, { ConnectionPath: address, Title: address });
    const result = await f.run('read', {
      connection_id: sampleId(1), include_properties: true, connection_dialog: { action: 'inspect' },
    });
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(result.output.properties, [
      { name: 'Настройка кавычек', depth: 0, value: 'Двойные кавычки' },
      { name: 'Пароль', depth: 0, value_redacted: true },
    ]);
    assert.deepEqual(result.output.connection_dialog_state, {
      initial_server: '', initial_database: '', applied_string: null,
    });
    assert.equal(result.output.settings.connection_string, '[redacted]');
    assert.equal(JSON.stringify([result, f.journal]).includes(sample), false);
    assert.equal(result.output.settings.title, '[redacted]');
    assert.equal(result.output.label, '[redacted]');
    assert.ok(!f.clicks.some(tid => tid.endsWith(';pedDatabasePath;ValueControl;trg_picker')));
  }
});

test('reads bounded UTF-8 files under the configured root without following symlinks or reusing secrets', t => {
  const root = mkdtempSync(join(tmpdir(), 'clickhouse-fixture-'));
  const name = 'LOGINOM_CH_SECRETS_DIR', prev = process.env[name];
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
  assert.throws(() => op().browserCode(task), { code: 'CLICKHOUSE_SECRET_REF_UNAVAILABLE' });
  op().beforeExecute(operation);
  op().cleanup(operation);
  assert.throws(() => op().browserCode(task), { code: 'CLICKHOUSE_SECRET_REF_UNAVAILABLE' });

  const max = prep('max');
  op().beforeExecute(max);
  op().cleanup(max);
  for (const file of ['../nested/input', '/nested/input', 'nested', 'nested//input', 'a:stream', 'large', 'invalid', 'mask',
    'nul', 'cr', 'lf', ...(process.platform !== 'win32' ? ['leaf', 'alias/input'] : [])]) {
    assert.throws(() => op().beforeExecute(prep(file)), error =>
      error.code === 'CLICKHOUSE_SECRET_REF_UNAVAILABLE' && error.message === error.code, file);
  }
});

test('CH-40 makes wizard activation with an edited address explicit and keeps verification separate', async () => {
  const settings = { connection_string: 'closed.example.test:9440:next', connection_timeout: 2 };
  const draft = fixture({ mode: 'Connection refused' });
  const result = await draft.run('connect', { label: 'Example CH', settings });
  assert.equal(result.error?.code, 'CLICKHOUSE_CONNECT_TEST_FAILED', JSON.stringify(result));
  assert.equal(result.output.live_verified, false);
  assert.equal(draft.base.data.ConnectionPath, defaults.connection_string);
  assert.ok(!draft.clicks.some(tid => tid.endsWith(';btnExecute')));

  const activated = fixture({ mode: 'Connection refused' });
  const flag = await activated.run('connect', { label: 'Example CH', settings, verify: false });
  assert.equal(flag.status, 'SUCCEEDED', JSON.stringify(flag));
  assert.equal(flag.output.live_verified, false);
  assert.equal(activated.base.data.ConnectionPath, settings.connection_string);
  assert.equal(activated.base.state.connection_timeout, 2);
  assert.ok(!activated.clicks.some(tid => tid.endsWith(';btnTestConnection')));
});

test('reports hidden pool and binding controls and password policy without reading secret values', async () => {
  const f = fixture({ policy: true, busyDisabled: true });
  const result = await f.run('read', { label: 'Example CH', include_controls: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  const controls = result.output.controls;
  assert.deepEqual(controls.pool_cleanup, { present: true, visible: false, editable: false });
  assert.deepEqual(controls.character_set, { present: true, visible: false, editable: false });
  for (const name of ['password', 'login_prompt', 'without_client', 'busy_timeout']) assert.equal(controls[name].editable, false);
  for (const name of ['address', 'password', 'cluster', 'use_ssl', 'ssl_ca', 'ssl_key_password']) {
    assert.deepEqual(controls.variable_sources[name], { switch_visible: false, selector_visible: false, option_count: 0 });
  }
});

test('only an explicit cluster probe opens the picker and reports its cancelled prompt as a sanitized failure', async () => {
  const f = fixture({ mode: 'cluster-prompt' });
  const result = await f.run('test', { label: 'Example CH', cluster_probe: true,
    settings: { connection_string: '' }, prompt_auth: { action: 'cancel' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_passed, false);
  assert.equal(result.output.test_error_category, 'prompt_cancelled');
  assert.equal(result.output.cluster_editable, true);
  assert.equal(result.output.settings.connection_string, defaults.connection_string);
  assert.ok(f.clicks.some(tid => tid.endsWith(';pedCluster;ValueControl;trg_picker')));
  assert.ok(f.clicks.some(tid => tid.endsWith('DBLoginPromptForm;btnCancel')));
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnTestConnection') || tid.endsWith(';btnExecute')));
  assert.equal(JSON.stringify(result).includes('Ошибка получения списка'), false);
});

for (const action of ['create', 'update']) {
  test(`CH-78 reports a failed ${action} and permits same-session repair when zero reopens empty`, async () => {
    const f = fixture({ empty: action === 'create' });
    const selector = { connection_id: sampleId(1) };
    const outcome = await f.run(action, {
      ...(action === 'update' && selector), settings: { lock_timeout: 0, send_timeout: 45 },
    });
    assert.equal(outcome.status, 'FAILED', JSON.stringify(outcome));
    assert.equal(outcome.error.code, 'CLICKHOUSE_LOCK_TIMEOUT_ZERO_NOT_APPLIED');
    assert.equal(outcome.effect_possible, true);
    assert.equal(outcome.cleanup_complete, true);
    assert.deepEqual(outcome.output, selector);
    const read = await f.run('read', selector);
    assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
    assert.equal(read.output.connection_id, outcome.output.connection_id);
    assert.equal(read.output.settings.lock_timeout, null);
    assert.equal(read.output.settings.send_timeout, 45);
    const fixed = await f.run('update', { ...selector, settings: { lock_timeout: 1 } });
    assert.equal(fixed.status, 'SUCCEEDED', JSON.stringify(fixed));
    assert.equal(fixed.output.connection_id, outcome.output.connection_id);
    assert.equal(fixed.output.settings.lock_timeout, 1);
    assert.equal(fixed.output.package_saved, false);
    assert.equal(f.records.length, 1);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 2);
    assert.ok(!f.clicks.some(tid => /;btnSave(?:As)?$/.test(tid)));
  });
}

test('CH-78 confirms zero if the card reopens with a literal zero', async () => {
  const f = fixture({ clearsZeroLockTimeout: false });
  const outcome = await f.run('update', { label: 'Example CH', settings: { lock_timeout: 0 } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.settings.lock_timeout, 0);
});

for (const [label, afterDone] of [
  ['the timeout value is unavailable', record => { delete record.state.lock_timeout; }],
  ['another setting differs', record => { record.state.send_timeout = 46; }],
  ['the list address differs', record => { record.data.ConnectionPath = 'other.example.test:9440:db'; }],
  ['the list label differs', record => { record.data.Title = 'Different card label'; }],
  ['the card GUID changes', record => { record.data.Data.FConnectionNode.Guid = Promise.resolve(sampleId(2)); }],
  ['scenario cleanup is incomplete', undefined],
]) {
  test(`CH-78 keeps the operation pending when ${label}`, async () => {
    const f = fixture({ afterDone, stuckCleanup: !afterDone });
    const selector = { connection_id: sampleId(1) };
    const outcome = await f.run('update', { ...selector, settings: { lock_timeout: 0, send_timeout: 45 } });
    assert.equal(outcome.status, 'AMBIGUOUS', JSON.stringify(outcome));
    assert.equal(outcome.error.code, 'CLICKHOUSE_UNCONFIRMED');
    assert.equal(outcome.effect_possible, true);
    assert.equal(outcome.cleanup_complete, Boolean(afterDone));
    await assert.rejects(f.run('read', selector), /Resolve the pending Dock operation first/);
  });
}

test('CH-51 cancels only the SSL dialog and applies independent fields after confirming SSL rollback', async () => {
  const f = fixture();
  const outcome = await f.run('update', {
    label: 'Example CH', cancel_ssl: true, settings: {
      send_timeout: 45, ssl: { use_ssl: true, cert_check_mode: 'disable', ca_cert_path: 'test/ca.pem' },
    },
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.ssl_dialog_cancelled, true);
  assert.equal(outcome.output.settings.send_timeout, 45);
  assert.deepEqual(outcome.output.settings.ssl, {
    use_ssl: false, cert_check_mode: 'full', ca_cert_path: '', client_cert_path: '', client_key_path: '', summary: '',
  });
  assert.deepEqual(f.base.ssl, sslDefaults);
});

test('CH-49 opens and cancels all three owned TLS file pickers without changing paths', async () => {
  const f = fixture({ mode: 'ssl-picker' });
  const result = await f.run('ssl_files');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.ssl_file_pickers, ['ca_cert_path', 'client_cert_path', 'client_key_path']);
  assert.equal(result.effect_possible, false);
  assert.equal(f.clicks.filter(tid => tid === 'OpenDialogForm;btnCancel').length, 3);
  assert.deepEqual(f.base.ssl, sslDefaults);
});

test('CH-04 resizes the wizard in both directions and discards the verified trial', async () => {
  const f = fixture();
  const result = await f.run('resize', { label: 'Example CH',
    settings: { connection_string: 'trial.example.test:9440:next', cluster: 'trial-cluster' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.resize_verified, true);
  assert.equal(result.output.settings.connection_string, defaults.connection_string);
  assert.equal(result.effect_possible, false);
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnResize')).length, 2);
});

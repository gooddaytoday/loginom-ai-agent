import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'postgres', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_postgres');

test('Dock admits a PostgreSQL and SSL patch without recording connection details', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(op(), 'dock_connection_postgres is registered');
  const settings = { connection_string: 'pg.example.test:5432:demo', ssl: { use_ssl: true, cert_check_mode: 'full' } };
  const prepared = op().prepare({ ...request, action: 'create', settings }, workspaceContext);
  assert.deepEqual(prepared.browserTask.parameters.settings, settings);
  assert.deepEqual(prepared.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create' });
});

test('rejects credentials, unsafe SSL paths, read-only patches and inapplicable arguments before Studio', () => {
  const { workspaceContext } = createStudioFixture();
  const invalid = [
    { password: 'synthetic' }, { settings: { secret: 'synthetic' } },
    { ssl: { key_password: 'synthetic' } }, { settings: { ssl: { key_password: 'synthetic' } } },
    { settings: { without_client: true } }, { settings: { lock_timeout: 0 } },
    { settings: { connection_timeout: 2073601 } }, { connection_dialog: { server: 'pg.example.test', secret: 'synthetic' } },
    ...['demo:synthetic@pg.example.test', 'postgres://pg.example.test', 'password=synthetic', 'demo\u001b']
      .map(connection_string => ({ settings: { connection_string } })),
    ...['relative.crt', '//share/file', '/demo/../test.crt', '/demo/a%2fb', '/demo/a\\b', '/demo/a?b']
      .map(ca_cert_path => ({ ssl: { ca_cert_path } })),
  ];
  for (const patch of invalid) {
    assert.throws(() => op().prepare({ ...request, action: 'create', ...patch }, workspaceContext));
  }
  assert.throws(() => op().prepare({ ...request, action: 'connect', label: 'Demo', settings: {} }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'create' }, createStudioFixture({ readOnly: true }).workspaceContext));
});

function postgresFixture({
  delayTitles = false, delaySession = false, resultDelay = 0, createDelay = 0, deactivateDuringEdit = false,
  tabMask = false, dualMasks = false, changeSelection = false, foreignOverlay,
  portRollback, validationMarker = 'icon', validatePortOnTab = false,
} = {}) {
  const f = createStudioFixture();
  const { document, globals, controller, workflow, pkg, components, card } = f;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module A' }, { label: 'Scenario' }];
  const prefix = ref.prefix, listTid = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} }, connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  const handlers = new Map(), fields = new Map(), records = [], journal = [];
  const deactivationClicks = { yes: 0, no: 0 };
  const deleteClicks = { button: 0, confirm: 0 };
  const invalidPortPattern = /:(?:65536|-1|abc):demo$/;
  let tick = Date.now(), chosen, next = 0, operation = 0, tabbed = 0, nativeTest = 'pass', failOpen, pendingTitle;
  let connectionClicks = 0, doneClicks = 0, pendingResult, interruptClose = false, afterClose;
  let postgresDoubleClicks = 0, createAt, loseCreateResponse;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const errorBox = {};
  const cmp = el => components.get(el.id);
  const el = (root, tid, options = {}) => f.addElement(root, 'div', { tid, ...options });
  const button = (root, tid, label, action) => {
    const node = el(root, tid, { text: label, ext: {} });
    handlers.set(node, action);
    return node;
  };
  const moduleRoot = el(document.body, 'module'), listRoot = el(document.body, listTid);
  const tabPanel = el(document.body, prefix);
  const mainRoot = el(document.body, 'MF');
  card.el = { dom: tabPanel };
  const scenarioView = controller.FController;
  const moduleView = { FView: { el: { dom: moduleRoot } } };
  const render = { getNode: record => record.element, getRecord: element => records.find(record => record.element === element) };
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } }, Store: {}, ListView: render });
  const store = { getRange: () => records, getCount: () => records.length };
  globals.bg.ext = { GetStoreSource: () => store, GetSelectedGridRecords: () => chosen ? [chosen] : [],
    errormessage: { ErrorMsg: { FInstance: errorBox } } };
  function navigate(node, form) {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  }
  const crumb = button(document.body, prefix + ';cnrNaviMode;b.s_Demo', 'Demo module', () => navigate(module, moduleView));
  cmp(crumb)._node = { data: { node: module } };
  button(moduleRoot, prefix + ';ListView;headercontainer;title_Подключения', 'Подключения', () => navigate(connections, view));
  button(moduleRoot, prefix + ';ListView;headercontainer;title_Scenario', 'Scenario', () => navigate(workflow, scenarioView));
  navigate(workflow, scenarioView);

  const modal = (tid, title, className) => el(document.body, tid, { className: 'x-window', ext: { title, modal: true, $className: className } });
  function box(title, message, caption, after = () => {}, error = false) {
    const prefix = error ? 'msgbox-2' : 'msgbox';
    const root = modal(undefined, title);
    const component = cmp(root);
    component.cfg = { title };
    component.msg = { el: { dom: el(root, prefix + ';cnt;cnt', { text: message }) } };
    if (error) errorBox.FMessageBox = component;
    else globals.Ext.Msg = component;
    button(root, prefix + ';tlb;' + (caption === 'OK' ? 'ok' : 'yes'), caption, () => { root.remove(); after(); });
    return root;
  }
  function editor(root, suffix, values, key, options = {}) {
    const tid = root.getAttribute('data-tid') + ';' + suffix;
    const host = el(root, tid, { ext: { getValue: () => suffix === 'pedLockTimeout;ValueControl' && /^\d+$/.test(values[key])
      ? Number(values[key]) : values[key], ...options } });
    const input = el(host, tid + ';input', { ext: {} });
    fields.set(input, value => { values[key] = options.numeric ? Number(value) : value; });
    cmp(host).inputEl = { dom: input };
    if (typeof values[key] === 'boolean') button(host, tid + ';DisplayEl', '', () => { values[key] = !values[key]; });
    if (options.choices) {
      const store = f.makeStore(options.choices.map(([label]) => ({ get: () => label })));
      Object.assign(cmp(host), { displayField: 'text', getStore: () => store });
      button(host, tid + ';trg_picker', '', () => {
        const picker = el(document.body, tid + ';boundlist');
        Object.assign(cmp(host), { isExpanded: true, getPicker: () => ({ el: { dom: picker } }) });
        for (const [label, value] of options.choices) {
          const option = button(picker, tid + ';option_' + label, label, () => {
            values[key] = value;
            options.onChoice?.(value);
            cmp(host).isExpanded = false;
            picker.remove();
          });
          option.classList.add('x-boundlist-item');
        }
      });
    }
    return input;
  }
  const state = {
    cbxConnectionTitleMode: true, fldLabel: 'PostgreSQL', fldDescription: '', DatabasePath: '', Login: '',
    LoginPrompt: false, SystemTables: false, QuotedObjectNames: true, WithoutClient: true, ClearPoolOnDeactivate: false,
    SingleConnectionMode: false, BusyTimeout: 0, ConnectionTimeout: 20, LockTimeout: -1,
  };
  const tlsState = { UseSSL: false, CertCheckMode: 2, SSLCA: '', SSLCert: '', SSLKey: '' };
  const add = () => {
    const connection_id = 'e0000000-0000-4000-8000-' + String(++next).padStart(12, '0');
    const card = { ParentNode: connections, FConnectionNode: {}, Guid: Promise.resolve(connection_id) };
    const record = { config: { ...state }, tls: { ...tlsState }, data: {
      Data: card, IconCls: 'bg-vendor-icon-postgresunidacdbconnection', Group: 'PostgreSQL',
      Title: 'PostgreSQL', ConnectionPath: '', GeneratedTitle: true, ConnectionStatus: 0, Deletable: true,
    } };
    record.element = button(listRoot, listTid + ';row-' + next, '', () => { chosen = record; });
    records.push(record);
    return record;
  };
  const remove = row => {
    records.splice(records.indexOf(row), 1);
    row.element.remove();
  };
  const setStatus = (row, value) => {
    row.data.ConnectionStatus = value;
    row.element.classList.remove('bg-icon-connection_on', 'bg-icon-connection_off');
    row.element.classList.add(value === 1 ? 'bg-icon-connection_on' : 'bg-icon-connection_off');
  };
  const toolbar = (name, action) => button(listRoot, listTid + ';tbrActions;' + name, name, () => action(chosen));
  const postgres = button(listRoot, listTid + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>PostgreSQL;TreeText',
    'PostgreSQL', () => {
      if (loseCreateResponse) {
        loseCreateResponse();
        throw Error('PostgreSQL create response lost');
      }
      if (createDelay) createAt = tick + createDelay;
      else add();
    });
  toolbar('btnConnect', row => setStatus(row, 2));
  const propertyBranch = 'DisplayValue_PostgreSQL>Подключение>Настройки_подключения_к_БД';
  let inspector, inspectorExpands = 0;
  const inspectorToggle = button(listRoot, listTid + ';btnShowDescription', 'Свойства', () => {
    inspectorToggle.classList.remove('x-btn-pressed');
    if (inspector) {
      inspector.remove();
      inspector = undefined;
      return;
    }
    inspectorToggle.classList.add('x-btn-pressed');
    inspector = el(listRoot, listTid + ';PropertyInspector;trpInspector', { ext: {} });
    const row = f.addElement(inspector, 'tr');
    row.setAttribute('aria-expanded', 'false');
    el(row, tid(inspector) + ';' + propertyBranch);
    const expander = f.addElement(row, 'span', { className: 'x-tree-expander' });
    handlers.set(expander, () => {
      inspectorExpands++;
      row.setAttribute('aria-expanded', 'true');
      if (inspectorExpands === 1) {
        el(inspector, tid(inspector) + ';' + propertyBranch + '>Настройка_кавычек', { text: '""' });
      } else {
        const property = { name: 'Настройка кавычек', DisplayValue: '""', TuneValue: 'raw_value' };
        const root = { cascadeBy: visit => visit({ get: key => property[key] }) };
        cmp(inspector).getStore = () => ({ getRoot: () => root });
      }
    });
  });
  toolbar('btnDeleteConnection', row => {
    deleteClicks.button++;
    box('Удаление подключения', 'Действительно удалить подключение PostgreSQL?', 'Удалить', () => {
      deleteClicks.confirm++;
      remove(row);
    });
  });
  toolbar('btnConfigConnection', row => {
    if (failOpen) return failOpen(row);
    if (row.data.ConnectionStatus === 1 || (deactivateDuringEdit && operation > 1)) {
      if (deactivateDuringEdit) setStatus(row, 1);
      const masks = dualMasks ? [tabPanel, listRoot] : [tabMask ? tabPanel : listRoot];
      for (const mask of masks) mask.classList.add('bg-mask-message');
      const backdrop = el(dualMasks ? mainRoot : masks[0], undefined, { className: 'x-mask' });
      const unmask = () => {
        backdrop.remove();
        for (const mask of masks) mask.classList.remove('bg-mask-message');
      };
      const root = box('Loginom 7.4.2', 'Настройка узла приведет к его деактивации. Продолжить?', 'Да', () => {
        deactivationClicks.yes++;
        unmask();
        setStatus(row, 2);
        openWizard(row);
      });
      button(root, 'msgbox;tlb;cancel', 'Нет', () => {
        deactivationClicks.no++;
        root.remove();
        unmask();
      });
      if (foreignOverlay) el(document.body, undefined, { className: foreignOverlay });
      return;
    }
    openWizard(row);
  });
  function openWizard(row) {
    const data = row.data, draft = { ...row.config };
    const setDefaultTitle = () => {
      const update = () => { draft.fldLabel = draft.DatabasePath || 'PostgreSQL'; };
      if (delayTitles) pendingTitle = update;
      else update();
    };
    let tls = { ...row.tls }, rejectedPort = false;
    const openedAt = tick, initialSingleSession = draft.SingleConnectionMode;
    const wizard = el(document.body, wizardTid);
    navigate({ ParentNode: data.Data }, { FModelNode: data.Data.FConnectionNode });
    const exit = () => { wizard.remove(); navigate(connections, view); };
    const done = () => {
      pendingTitle?.();
      pendingTitle = undefined;
      if (draft.fldLabel === '') draft.fldLabel = 'PostgreSQL';
      Object.assign(data, { Title: draft.fldLabel, ConnectionPath: draft.DatabasePath, GeneratedTitle: draft.cbxConnectionTitleMode });
      if (portRollback === 'stale-list-title' && invalidPortPattern.test(row.config.fldLabel))
        data.Title = row.config.fldLabel;
      row.config = draft;
      row.tls = tls;
      exit();
    };
    for (const name of Object.keys(state)) {
      const pick = name === 'cbxConnectionTitleMode' ? [['Автоматическая метка', true], ['Пользовательская метка', false]]
        : name === 'LockTimeout' ? [['По умолчанию', -1], ['∞', 2147483647]] : null;
      const suffix = /^(fld|cbx)/.test(name) ? name : 'ped' + name + ';ValueControl';
      const parent = ['DatabasePath', 'Login'].includes(name)
        ? el(wizard, wizardTid + ';DBConnectionWizard;ped' + name, { className: 'propedit', ext: {} })
        : wizard;
      const input = editor(parent, parent === wizard ? 'DBConnectionWizard;' + suffix : 'ValueControl', draft, name, {
        choices: pick, disabled: name === 'WithoutClient', numeric: name.endsWith('Timeout'),
        onChoice: name === 'cbxConnectionTitleMode' && portRollback ? auto => { if (auto) setDefaultTitle(); } : undefined,
      });
      if (name === 'ClearPoolOnDeactivate')
        Object.defineProperty(cmp(input.parentElement), 'disabled', { get: () =>
          delaySession && tick < openedAt + 1000 ? initialSingleSession : draft.SingleConnectionMode });
      if (name === 'BusyTimeout')
        Object.defineProperty(cmp(input.parentElement), 'disabled', { get: () => !draft.SingleConnectionMode });
      if (name === 'DatabasePath') {
        input.parentElement.classList.add('x-form-item');
        Object.assign(cmp(input.parentElement), { isValid: () => true, getActiveErrors: () => [] });
        input.tab = () => {
          if (validatePortOnTab && invalidPortPattern.test(draft.DatabasePath))
            parent.classList.add('propedit-invalid');
          else if (draft.cbxConnectionTitleMode || delayTitles) setDefaultTitle();
          tabbed++;
        };
      }
    }
    button(wizard, wizardTid + ';fldLabel;trg_trgReturnDefaultConnectionTitle', '', setDefaultTitle);
    const unreadablePassword = { getValue: () => assert.fail('Password values must stay unread') };
    el(wizard, wizardTid + ';DBConnectionWizard;pedPassword;ValueControl', { ext: {
      ...unreadablePassword, get disabled() { return draft.LoginPrompt; },
    } });
    const sslSummary = () => tls.UseSSL && (tls.CertCheckMode !== 0 || tls.SSLCA || tls.SSLCert || tls.SSLKey)
      ? 'SSL /demo/summary-only.crt' : '';
    el(wizard, wizardTid + ';edtSSLParams', { ext: { getValue: sslSummary, readOnly: true } });
    button(wizard, wizardTid + ';edtSSLParams;trg_btnSSLOpenParams', '', () => {
      const root = modal(wizardTid + ';SSLParamsForm', 'Настройки SSL', 'bg.wizards.connection.view.SSLParamsForm'), copy = { ...tls };
      for (const name of Object.keys(tls)) editor(root, 'ped' + name + ';ValueControl', copy, name, {
        choices: name === 'CertCheckMode' ? [['Отключена', 0], ['Только подпись', 1], ['Полная', 2]] : null,
      });
      el(root, tid(root) + ';pedSSLKeyPassword;ValueControl', { ext: {
        ...unreadablePassword, get readOnly() { return !copy.UseSSL; },
      } });
      button(root, tid(root) + ';btnCancel', 'Отмена', () => root.remove());
      button(root, tid(root) + ';btnApply', 'OK', () => {
        tls = copy;
        root.remove();
      });
    });
    button(wizard, wizardTid + ';DBConnectionWizard;pedDatabasePath;ValueControl;trg_picker', '', () => {
      const root = modal(wizardTid + ';DBConnectionWizard;pedDatabasePath;DatabasePathForm',
        'Строка подключения', 'bg.wizards.connection.view.DatabasePathForm');
      const [server = '', database = ''] = draft.DatabasePath.split(':');
      const path = { server, database };
      editor(root, 'cbxPathServer', path, 'server');
      editor(root, 'txtPathTable', path, 'database');
      button(root, tid(root) + ';btnApply', 'OK', () => {
        draft.DatabasePath = path.database ? path.server + ':' + path.database : path.server;
        if (delayTitles) setDefaultTitle();
        root.remove();
      });
      button(root, tid(root) + ';btnCancel', 'Отмена', () => root.remove());
    });
    const password = () => {
      const root = modal('DBLoginPromptForm', 'Подключение к БД', 'bg.app.view.DBLoginPromptForm');
      el(root, 'DBLoginPromptForm;edtDatabaseTag', { ext: { readOnly: true, getValue: () => data.Title } });
      el(root, 'DBLoginPromptForm;edtDatabasePath', { ext: { readOnly: true, getValue: () => draft.DatabasePath } });
      el(root, 'DBLoginPromptForm;edtPassword', { ext: { inputType: 'password' } });
      button(root, 'DBLoginPromptForm;btnApply', 'Подключиться', () => assert.fail('Unexpected password submission'));
      button(root, 'DBLoginPromptForm;btnCancel', 'Отмена', () => {
        root.remove();
        box('Loginom 7.4.2', 'Подключение прервано', 'OK', undefined, true);
        if (nativeTest === 'interrupt-cancel') throw Error('Cancelled the prompt before losing the click response');
      });
    };
    button(wizard, wizardTid + ';btnTestConnection', 'Тестировать', () => {
      connectionClicks++;
      if (draft.LoginPrompt && nativeTest !== 'defer') {
        password();
        if (nativeTest === 'interrupt-test') throw Error('Opened the prompt before losing the click response');
        return;
      }
      const showResult = () => {
        if (typeof nativeTest === 'object') {
          const root = box('Loginom 7.4.2', 'Тестирование соединения', 'OK', undefined, true);
          const details = button(root, 'msgbox-2;cnt;DetailPanel;btnDetais', 'Подробнее', () => {
            el(root, 'msgbox-2;cnt;cnt;MessagesView', { text: nativeTest.details });
            details.setAttribute('aria-expanded', 'true');
          });
        } else if (nativeTest === 'fail') box('Loginom 7.4.2', 'Тестирование соединения', 'OK', undefined, true);
        else box('Тестирование соединения', 'Тестирование соединения прошло успешно', 'OK');
      };
      if (!resultDelay) return showResult();
      const mask = el(wizard, 'connection-mask', { className: 'x-mask-msg' });
      pendingResult = { at: tick + resultDelay, show: () => { mask.remove(); showResult(); } };
    });
    button(wizard, wizardTid + ';btnExecute', 'Подключить', () => {
      connectionClicks++;
      done();
      setStatus(row, 1);
    });
    button(wizard, wizardTid + ';btnDone', 'Готово', () => {
      doneClicks++;
      const invalidPort = invalidPortPattern.test(draft.DatabasePath);
      if (invalidPort || draft.Login === 'invalid_neighbor') {
        rejectedPort = invalidPort;
        if (invalidPort && portRollback) data.Title = draft.fldLabel;
        const propTid = wizardTid + ';DBConnectionWizard;ped' + (invalidPort ? 'DatabasePath' : 'Login');
        const propEdit = wizard.querySelectorAll('[data-tid=' + JSON.stringify(propTid) + ']')[0];
        const message = invalidPort ? 'Порт указан неверно' : 'Укажите имя пользователя';
        if (validationMarker === 'native') cmp(propEdit).hasActiveError = () => true;
        else if (validationMarker === 'class') propEdit.classList.add('propedit-invalid');
        else el(propEdit, undefined, { className: 'x-form-invalid-icon', attrs: { 'data-errorqtip': '<ul><li>' + message + '</li></ul>' } });
        return;
      }
      if (draft.Login === 'invalid_actor') {
        box('Loginom 7.4.2', 'Invalid login invalid_actor', 'OK', undefined, true);
        return;
      }
      done();
    });
    button(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      if (JSON.stringify(draft) === JSON.stringify(row.config) && JSON.stringify(tls) === JSON.stringify(row.tls)) {
        exit();
        afterClose?.(row);
        afterClose = undefined;
      } else {
        box('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', 'Да', () => {
          if (rejectedPort && portRollback) {
            // Studio rolls back the path but keeps the title cached before validation.
            row.config.fldLabel = data.Title;
            if (portRollback === 'address') data.ConnectionPath += '_changed';
            if (portRollback === 'login') row.config.Login = 'changed_login';
          }
          exit();
        });
        if (interruptClose) throw Error('Opened the close confirmation before losing the click response');
      }
    });
  }
  const tid = el => el.getAttribute('data-tid');
  const query = document.body.querySelectorAll.bind(document.body);
  document.body.querySelectorAll = css => adapt(css, query);
  function adapt(css, query) {
    const attr = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
    const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' };
    return attr ? query('[data-tid]').filter(el => tid(el)[method[attr[1]]](attr[2])) : query(css);
  }
  const wrap = root => {
    for (const child of root.children) wrap(child);
    if (root === document.body || root.adapted) return;
    const query = root.querySelectorAll.bind(root);
    root.querySelectorAll = css => adapt(css, query);
    root.adapted = true;
  };
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => { wrap(document.body); return structuredClone(await fn(dispatch, arg)); }, dispose: async () => {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      if (createAt !== undefined && tick >= createAt) {
        add();
        createAt = undefined;
      }
      pendingTitle?.();
      pendingTitle = undefined;
      if (pendingResult && tick >= pendingResult.at) {
        pendingResult.show();
        pendingResult = undefined;
      }
    },
    locator(selector) {
      const byId = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const expander = /^tr:has\((.+)\) \.x-tree-expander$/.exec(selector);
      const candidates = expander
        ? [...document.querySelectorAll(expander[1])].flatMap(cell => cell.closest('tr').querySelectorAll('.x-tree-expander'))
        : document.querySelectorAll(byId);
      const node = candidates.find(node => node.checkVisibility());
      assert.ok(node, selector);
      const click = async options => {
        if (!options.trial) return handlers.get(node)();
        if (changeSelection && tid(node) === 'msgbox;tlb;yes' && chosen?.data.ConnectionStatus === 1)
          chosen = records.find(record => record !== chosen);
      };
      const dblclick = async options => {
        if (node === postgres && !options.trial) postgresDoubleClicks++;
        return click(options);
      };
      return { click, dblclick, fill: async value => fields.get(node)(value), focus: async () => {}, press: async () => node.tab?.() };
    },
  };
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return { records, journal, deactivationClicks, deleteClicks, inspectorOpen: () => Boolean(inspector), inspectorExpands: () => inspectorExpands,
    toggleInspector: () => handlers.get(inspectorToggle)(), tabbed: () => tabbed, connectionClicks: () => connectionClicks,
    postgresDoubleClicks: () => postgresDoubleClicks, advanceClock: page.waitForTimeout,
    scenarioActive: () => controller.Node.data.node === workflow,
    addBlank: add, removeCard: remove, loseCreateResponse: callback => { loseCreateResponse = callback; },
    doneClicks: () => doneClicks, afterNextCleanClose: callback => { afterClose = callback; },
    interruptClose: () => { interruptClose = true; },
    failOpen: (callback = () => {}) => { failOpen = callback; }, testResult: value => { nativeTest = value; },
    async run(action, parameters, { cleanup = true } = {}) {
      const receipt = await runtime.runStudioOp(op(), { ...request, operation_id: 'postgres-' + ++operation, action, ...parameters });
      assert.equal(receipt.cleanup_complete, cleanup, JSON.stringify(receipt));
      if (!cleanup) return receipt;
      assert.equal(controller.Node.data.node, workflow);
      assert.equal(document.querySelectorAll('.x-window').filter(node => node.checkVisibility()).length, 0);
      return receipt;
    },
  };
}

test('dismisses the open close confirmation when the PostgreSQL wizard close is interrupted', async () => {
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  f.interruptClose();
  const cancelled = await f.run('cancel', { ...select, settings: { comment: 'unsaved edit' } });
  assert.equal(cancelled.cleanup_complete, true);
  assert.deepEqual((await f.run('read', select)).output.settings, created.output.settings);
});

test('creates and reopens PostgreSQL settings with SSL and the automatic title from the path dialog', async () => {
  const f = postgresFixture({ delayTitles: true });
  const created = await f.run('create', {
    connection_dialog: { server: 'pg.example.test:5432', database: 'demo' },
    settings: { single_session: true, session_timeout: 23, lock_timeout: 45, system_tables: true,
      ssl: { use_ssl: true, cert_check_mode: 'ca_only', ca_cert_path: '/demo/ca.crt' } },
  });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  assert.equal(created.output.package_saved, false);
  assert.equal(f.tabbed(), 1);
  assert.equal(created.output.settings.title, 'pg.example.test:5432:demo');
  assert.equal(created.output.settings.lock_timeout, 45);
  assert.equal(created.output.settings.ssl.cert_check_mode, 'ca_only');
  const selector = { connection_id: created.output.connection_id };
  const read = await f.run('read', selector);
  assert.deepEqual(read.output.settings, created.output.settings);
  assert.equal(read.output.enabled.without_client, false);
  assert.equal(read.output.enabled.ssl.use_ssl, true);
  assert.doesNotMatch(JSON.stringify(f.journal), /pg\.example\.test|ca\.crt/);
});

test('cancel and test restore settings, including when a password prompt interrupts the test', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo',
    connection_string: 'pg.example.test:5432:demo' } });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  const select = { label: 'Demo' };
  const draft = { ...select, settings: { lock_timeout: 'infinite', login: 'demo_reader', comment: 'trial note' },
    ssl: { use_ssl: true, cert_check_mode: 'disable', client_key_path: '/demo/client.key' } };
  const cancelled = await f.run('cancel', draft);
  assert.deepEqual(cancelled.output.settings, created.output.settings);
  const success = await f.run('test', draft);
  assert.equal(success.output.test_passed, true);
  assert.equal(success.output.tested_settings.lock_timeout, 'infinite');
  assert.equal(success.output.tested_settings.ssl.client_key_path, '/demo/client.key');
  assert.deepEqual(success.output.settings, created.output.settings);
  f.testResult('fail');
  const failed = await f.run('test', draft);
  assert.equal(failed.output.test_passed, false);
  assert.deepEqual(failed.output.settings, created.output.settings);
  const prompt = await f.run('test', { ...select, settings: { login_prompt: true } });
  assert.equal(prompt.status, 'NOT_APPLIED', JSON.stringify(prompt));
  assert.equal(prompt.error.code, 'POSTGRES_PASSWORD_PROMPT_REQUIRED');
  assert.deepEqual((await f.run('read', select)).output.settings, created.output.settings);
  assert.doesNotMatch(JSON.stringify(f.journal), /Demo|demo_reader|trial note|client\.key|pg\.example\.test/);
});

test('cancels the password prompt on a saved card with an automatic address label', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { connection_dialog: { server: 'pg.example.test:5432', database: 'demo' },
    settings: { login_prompt: true } });
  assert.equal(created.output.label, 'pg.example.test:5432:demo');
  const select = { connection_id: created.output.connection_id };
  const prompt = await f.run('test', { ...select, settings: { connection_string: 'trial.example.test:5432:demo' } });
  assert.equal(prompt.status, 'NOT_APPLIED', JSON.stringify(prompt));
  assert.equal(prompt.error.code, 'POSTGRES_PASSWORD_PROMPT_REQUIRED');
  assert.deepEqual((await f.run('read', select)).output.settings, created.output.settings);
});

test('cleans up an interrupted password prompt and restores the original settings', async () => {
  for (const interruption of ['interrupt-test', 'interrupt-cancel']) {
    const f = postgresFixture();
    const created = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo' } });
    const config = { ...f.records[0].config };
    f.testResult(interruption);
    const result = await f.run('test', { connection_id: created.output.connection_id, settings: { login_prompt: true } });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.deepEqual(f.records[0].config, config);
  }
});

test('dismisses results arriving at the poll deadline and during wizard cleanup', async () => {
  for (const [resultDelay, result] of [[52_000, 'pass'], [55_000, 'fail']]) {
    const f = postgresFixture({ resultDelay });
    const created = await f.run('create');
    const select = { connection_id: created.output.connection_id };
    const config = { ...f.records[0].config };
    f.testResult(result);
    const receipt = await f.run('test', { ...select, settings: { comment: 'trial note' } });
    assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
    assert.equal(receipt.error.code, 'POSTGRES_UNCONFIRMED');
    assert.deepEqual(f.records[0].config, config);
  }
});

test('rejects enabling clear_pool with single_session before Studio', () => {
  const { workspaceContext } = createStudioFixture();
  assert.throws(() => op().prepare({ ...request, action: 'create',
    settings: { single_session: true, clear_pool: true } }, workspaceContext), /clear_pool.*single_session: false/);
});

test('enforces the effective connection timeout only when testing or connecting', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { connection_timeout: 120 } });
  assert.equal(created.output.settings.connection_timeout, 120);
  const select = { connection_id: created.output.connection_id };
  for (const action of ['test', 'connect']) {
    const refused = await f.run(action, select);
    assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
    assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED');
    assert.deepEqual(refused.output.invalid_fields, ['connection_timeout']);
    assert.equal(refused.effect_possible, false);
  }
  await assert.rejects(() => f.run('test', { ...select, settings: { connection_timeout: 120 } }), /connection_timeout.*45/);
  assert.equal(f.connectionClicks(), 0);

  const trial = await f.run('test', { ...select, settings: { connection_timeout: 10 } });
  assert.equal(trial.output.test_passed, true);
  assert.equal(trial.output.tested_settings.connection_timeout, 10);
  assert.equal(trial.output.settings.connection_timeout, 120);

  const boundary = await f.run('update', { ...select, settings: { connection_timeout: 45 } });
  assert.equal(boundary.output.settings.connection_timeout, 45);
  assert.equal((await f.run('test', select)).output.test_passed, true);
  const updated = await f.run('update', { ...select, settings: { connection_timeout: 120 } });
  assert.equal(updated.output.settings.connection_timeout, 120);
});

test('rejects a saved connection timeout after deactivating an active PostgreSQL card', async () => {
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  assert.equal((await f.run('connect', select)).output.status, 'on');
  // Model an already-active card with a saved value above the Dock test limit.
  f.records[0].config.ConnectionTimeout = 120;
  const connectionClicks = f.connectionClicks();

  const refused = await f.run('test', { ...select, allow_deactivate: true });
  assert.equal(refused.status, 'FAILED');
  assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.deepEqual(refused.output.invalid_fields, ['connection_timeout']);
  assert.equal(refused.output.deactivated_for_edit, true);
  assert.equal(refused.effect_possible, true);
  assert.equal(refused.cleanup_complete, true);
  assert.deepEqual(f.deactivationClicks, { yes: 1, no: 0 });
  assert.equal(f.connectionClicks(), connectionClicks);

  const read = await f.run('read', select);
  assert.equal(read.output.status, 'off');
  assert.deepEqual(read.output.settings, { ...created.output.settings, connection_timeout: 120 });
});

test('keeps a PostgreSQL timeout refusal ambiguous if saved settings change after deactivation and close', async () => {
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  assert.equal((await f.run('connect', select)).output.status, 'on');
  f.records[0].config.ConnectionTimeout = 120;
  f.afterNextCleanClose(row => { row.config.Login = 'changed_login'; });

  const refused = await f.run('test', { ...select, allow_deactivate: true });
  assert.equal(refused.status, 'AMBIGUOUS');
  assert.equal(refused.error.code, 'POSTGRES_UNCONFIRMED');
  assert.equal(refused.effect_possible, true);
  assert.equal(refused.output.deactivated_for_edit, true);
  assert.equal(refused.output.invalid_fields, undefined);
});

test('switches between clearing the pool and using a single session', async () => {
  const f = postgresFixture({ delaySession: true });
  const created = await f.run('create', { settings: { clear_pool: true } });
  const select = { connection_id: created.output.connection_id };
  const single = await f.run('update', { ...select,
    settings: { single_session: true, clear_pool: false, session_timeout: 15 } });
  assert.equal(single.status, 'SUCCEEDED', JSON.stringify(single));
  assert.equal(single.output.settings.clear_pool, false);
  assert.equal(single.output.settings.single_session, true);
  assert.equal(single.output.settings.session_timeout, 15);
  assert.equal((await f.run('read', select)).output.enabled.clear_pool, false);

  const pool = await f.run('update', { ...select, settings: { clear_pool: true, single_session: false } });
  assert.equal(pool.status, 'SUCCEEDED', JSON.stringify(pool));
  assert.equal(pool.output.settings.clear_pool, true);
  assert.equal(pool.output.settings.single_session, false);
  const implicit = await f.run('update', { ...select, settings: { single_session: true } });
  assert.equal(implicit.status, 'SUCCEEDED', JSON.stringify(implicit));
  assert.equal(implicit.output.settings.clear_pool, false);
});

for (const settings of [
  { single_session: false },
  { single_session: false, session_timeout: 0 },
]) {
  const withTimeout = Object.hasOwn(settings, 'session_timeout');
  test(`returns to pool mode and restores clear_pool${withTimeout ? ' after setting timeout to zero' : ''}`, async () => {
    const f = postgresFixture();
    const created = await f.run('create', { settings: { clear_pool: true } });
    const select = { connection_id: created.output.connection_id };
    const single = await f.run('update', { ...select, settings: { single_session: true, session_timeout: 15 } });
    assert.equal(single.output.settings.clear_pool, false);

    const pool = await f.run('update', { ...select, settings });
    assert.equal(pool.status, 'SUCCEEDED', JSON.stringify(pool));
    assert.equal(pool.output.settings.clear_pool, true);
    assert.equal(pool.output.settings.session_timeout, withTimeout ? 0 : 15);
    const read = await f.run('read', select);
    assert.equal(read.output.enabled.session_timeout, false);
    assert.deepEqual(read.output.settings, pool.output.settings);
  });
}

test('updates and activates an existing card, then disconnects it idempotently', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo' } });
  const select = { connection_id: created.output.connection_id };
  const duplicate = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo' } });
  assert.equal(duplicate.error.code, 'CONNECTION_LABEL_AMBIGUOUS');
  assert.equal(f.records.length, 1);
  const updated = await f.run('update', { ...select, settings: { login_prompt: true, lock_timeout: 'default' },
    connection_dialog: { server: 'pg.example.test', database: 'demo', action: 'cancel' }, refresh_title: true });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.settings.label_mode, 'custom');
  assert.equal(updated.output.settings.title, 'PostgreSQL');
  assert.equal(updated.output.settings.connection_string, '');
  assert.equal(updated.output.settings.login_prompt, true);
  const before = f.connectionClicks();
  const prompt = await f.run('connect', select);
  assert.equal(prompt.status, 'NOT_APPLIED', JSON.stringify(prompt));
  assert.equal(prompt.error.code, 'POSTGRES_PASSWORD_PROMPT_REQUIRED');
  assert.equal(f.connectionClicks() - before, 1);
  assert.equal(f.records[0].data.ConnectionStatus, 0);
  f.testResult('defer');
  const active = await f.run('connect', select);
  assert.equal(active.output.active, true);
  assert.equal(active.output.status, 'on');
  assert.equal(active.output.live_verified, true);
  assert.equal(f.connectionClicks() - before, 3);
  assert.equal((await f.run('update', select)).error.code, 'POSTGRES_EDIT_UNAVAILABLE');
  const off = await f.run('disconnect', select);
  assert.equal(off.output.active, false);
  assert.equal(off.output.status, 'off');
  assert.equal((await f.run('disconnect', select)).effect_possible, false);
});

test('waits for the default title when refreshing a custom label', async () => {
  const f = postgresFixture({ delayTitles: true });
  const created = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo',
    connection_string: 'pg.example.test:5432:demo' } });
  const refreshed = await f.run('update', { connection_id: created.output.connection_id, refresh_title: true });
  assert.equal(refreshed.status, 'SUCCEEDED', JSON.stringify(refreshed));
  assert.equal(refreshed.output.settings.label_mode, 'custom');
  assert.equal(refreshed.output.settings.title, 'pg.example.test:5432:demo');
});

test('waits for the automatic title after writing the connection string directly', async () => {
  const f = postgresFixture({ delayTitles: true });
  const created = await f.run('create');
  const connection_string = 'pg.example.test:5432:demo';
  const updated = await f.run('update', { connection_id: created.output.connection_id, settings: { connection_string } });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.label, connection_string);
  assert.equal(updated.output.settings.title, connection_string);
});

test('failed creation rolls back only the provisional blank card', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo' } });
  f.failOpen();
  const failure = await f.run('create');
  assert.equal(failure.status, 'NOT_APPLIED', JSON.stringify(failure));
  assert.equal(failure.effect_possible, false);
  assert.deepEqual(f.deleteClicks, { button: 1, confirm: 1 });
  assert.equal(f.records.length, 1);
  assert.equal(await f.records[0].data.Data.Guid, created.output.connection_id);
});

test('keeps a PostgreSQL create ambiguous when its card appears after the wait', async () => {
  const f = postgresFixture({ createDelay: 5000 });
  const failure = await f.run('create', {}, { cleanup: false });
  assert.equal(failure.status, 'AMBIGUOUS');
  assert.equal(failure.error.code, 'POSTGRES_UNCONFIRMED');
  assert.equal(failure.effect_possible, true);
  assert.equal(failure.operation_id, 'postgres-1');
  assert.equal(f.postgresDoubleClicks(), 1);
  assert.equal(f.scenarioActive(), true);
  assert.equal(f.records.length, 0);

  await f.advanceClock(501);
  assert.equal(f.records.length, 1);
  const replay = await f.run('create', { operation_id: failure.operation_id }, { cleanup: false });
  assert.deepEqual(replay, failure);
  assert.equal(f.postgresDoubleClicks(), 1);
  assert.equal(f.scenarioActive(), true);
});

test('preserves a foreign blank PostgreSQL card when the create response is lost', async () => {
  const f = postgresFixture();
  let foreign;
  f.loseCreateResponse(() => { foreign = f.addBlank(); });
  const failure = await f.run('create', {}, { cleanup: false });

  assert.deepEqual(f.deleteClicks, { button: 0, confirm: 0 });
  assert.deepEqual(f.records, [foreign]);
  assert.equal(failure.status, 'AMBIGUOUS');
  assert.equal(failure.error.code, 'POSTGRES_UNCONFIRMED');
  assert.equal(failure.effect_possible, true);
});

test('keeps a PostgreSQL create ambiguous when the selected card disappears before rollback', async t => {
  for (const replace of [false, true]) {
    await t.test(replace ? 'with a foreign blank card' : 'with the original list restored', async () => {
      const f = postgresFixture();
      let foreign;
      f.failOpen(row => {
        f.removeCard(row);
        if (replace) foreign = f.addBlank();
      });
      const failure = await f.run('create', {}, { cleanup: false });

      assert.deepEqual(f.deleteClicks, { button: 0, confirm: 0 });
      assert.deepEqual(f.records, replace ? [foreign] : []);
      assert.equal(failure.status, 'AMBIGUOUS');
      assert.equal(failure.error.code, 'POSTGRES_UNCONFIRMED');
      assert.equal(failure.effect_possible, true);
    });
  }
});

test('PG-31 restores the automatic title when only the mode changes', async () => {
  for (const connection_string of ['', 'pg.example.test:5432:demo']) {
    const f = postgresFixture({ delayTitles: true });
    const created = await f.run('create', { settings: { label_mode: 'custom', title: 'Demo', connection_string } });
    const select = { connection_id: created.output.connection_id };
    const updated = await f.run('update', { ...select, settings: { label_mode: 'auto' } });
    assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
    assert.equal(updated.output.settings.title, connection_string || 'PostgreSQL');
    assert.deepEqual((await f.run('read', select)).output.settings, updated.output.settings);
  }
});

test('PG-73 refuses activation after a failed connection test', async () => {
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  f.testResult({ details: 'SSL certificate verify failed: synthetic_ca' });
  const refused = await f.run('connect', select);
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  assert.equal(refused.error.code, 'POSTGRES_CONNECT_TEST_FAILED');
  assert.match(refused.error.message, /\bssl_cert_verify_failed\b/);
  assert.deepEqual(refused.output, { test_passed: false, test_error_category: 'ssl_cert_verify_failed' });
  assert.doesNotMatch(JSON.stringify([refused, f.journal]), /synthetic_ca|certificate verify failed/);
  assert.equal(f.connectionClicks(), 1);
  assert.equal(f.records[0].data.ConnectionStatus, 0);
  assert.deepEqual((await f.run('read', select)).output.settings, created.output.settings);
});

test('PG-16–19 reads the Studio path dialog and preserves omitted fields', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
  const select = { connection_id: created.output.connection_id };
  const initial = { initial_server: 'pg.example.test', initial_database: '5432' };
  const inspected = await f.run('read', { ...select, connection_dialog: { action: 'inspect' } });
  assert.deepEqual(inspected.output.connection_dialog_state, { ...initial, applied_server: null, applied_database: null });
  assert.equal(inspected.output.settings.connection_string, 'pg.example.test:5432:demo');
  const cancelled = await f.run('update', { ...select, connection_dialog: { action: 'cancel', database: 'cancelled_db' } });
  assert.deepEqual(cancelled.output.connection_dialog_state, inspected.output.connection_dialog_state);
  assert.equal(cancelled.output.settings.connection_string, inspected.output.settings.connection_string);
  const applied = await f.run('update', { ...select, connection_dialog: {} });
  assert.deepEqual(applied.output.connection_dialog_state, {
    ...initial, applied_server: 'pg.example.test', applied_database: '5432',
  });
  assert.equal(applied.output.settings.connection_string, 'pg.example.test:5432');
  const changed = await f.run('update', { ...select, connection_dialog: { database: 'other_db' } });
  assert.deepEqual(changed.output.connection_dialog_state, {
    ...initial, applied_server: 'pg.example.test', applied_database: 'other_db',
  });
  assert.equal(changed.output.settings.connection_string, 'pg.example.test:other_db');
  assert.doesNotMatch(JSON.stringify(f.journal), /pg\.example\.test|other_db|initial_server|applied_database/);
  await assert.rejects(() => f.run('read', { ...select, connection_dialog: { action: 'inspect', server: '' } }));
  await assert.rejects(() => f.run('read', { ...select, connection_dialog: {} }));
});

test('PG-22–24 reports rejected validation and rolls back create and update', async () => {
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  for (const port of ['65536', '-1', 'abc']) {
    const failedCreate = await f.run('create', { settings: { connection_string: `pg.example.test:${port}:demo` } });
    assert.equal(failedCreate.status, 'NOT_APPLIED', JSON.stringify(failedCreate));
    assert.equal(failedCreate.error.code, 'POSTGRES_VALIDATION_FAILED');
    assert.match(failedCreate.error.message, /connection_string/);
    assert.deepEqual(failedCreate.output.invalid_fields, ['connection_string']);
    assert.equal(f.records.length, 1);
  }
  const failedUpdate = await f.run('update', { ...select, settings: { login: 'invalid_actor' } });
  assert.equal(failedUpdate.status, 'NOT_APPLIED', JSON.stringify(failedUpdate));
  assert.equal(failedUpdate.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.deepEqual(failedUpdate.output.invalid_fields, []);
  assert.doesNotMatch(JSON.stringify(failedUpdate), /invalid_actor/);
  assert.deepEqual((await f.run('read', select)).output.settings, created.output.settings);
});

test('PG-92 and PG-94 read an empty lock timeout and accept numeric infinity', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { lock_timeout: 2147483647 } });
  assert.equal(created.output.settings.lock_timeout, 'infinite');
  const select = { connection_id: created.output.connection_id };
  f.records[0].config.LockTimeout = '';
  assert.equal((await f.run('read', select)).output.settings.lock_timeout, 'empty');
  const updated = await f.run('update', { ...select, settings: { comment: 'demo note' } });
  assert.equal(updated.output.settings.lock_timeout, 'empty');
});

test('PG-29, PG-32 and PG-33 preserve manual titles across address changes and reopen by GUID', async () => {
  const f = postgresFixture({ delayTitles: true });
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  const title = 'Demo ' + 'x'.repeat(4995);
  const updated = await f.run('update', { ...select, settings: { title, label_mode: 'custom' },
    connection_dialog: { server: 'pg.example.test:5432', database: 'demo' } });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.settings.title, title);
  const changed = await f.run('update', { ...select, settings: { title: 'After Tab', connection_string: 'other.example.test:5432' } });
  assert.equal(changed.output.settings.title, 'After Tab');
  assert.equal((await f.run('read', select)).output.label, 'After Tab');
  const empty = await f.run('update', { ...select, settings: { title: '' } });
  assert.equal(empty.output.settings.title, 'PostgreSQL');
  assert.equal(empty.output.settings.label_mode, 'custom');
  await assert.rejects(() => f.run('update', { ...select, settings: { title: title + 'x' } }));
  await assert.rejects(() => f.run('read', { label: '' }));
});

test('PG-04, PG-05, PG-38, PG-56 and PG-63 expose inspector and SSL state without reading passwords', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { ssl: { use_ssl: true }, settings: { login_prompt: true } });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  const select = { connection_id: created.output.connection_id };
  const enabled = await f.run('read', { ...select, include_properties: true });
  assert.deepEqual(enabled.output.properties, { quote_setting: '""' });
  assert.equal(f.inspectorExpands(), 1);
  assert.equal(enabled.output.enabled.password, false);
  assert.equal(enabled.output.enabled.ssl.key_password, true);
  assert.equal(enabled.output.ssl_summary_present, true);
  assert.equal(f.inspectorOpen(), false);
  assert.doesNotMatch(JSON.stringify(enabled), /summary-only/);
  f.toggleInspector();
  await f.run('update', { ...select, ssl: { use_ssl: false }, settings: { login_prompt: false } });
  const disabled = await f.run('read', { ...select, include_properties: true });
  assert.deepEqual(disabled.output.properties, { quote_setting: '""' });
  assert.equal(f.inspectorExpands(), 2);
  assert.equal(disabled.output.enabled.password, true);
  assert.equal(disabled.output.enabled.ssl.key_password, false);
  assert.equal(disabled.output.ssl_summary_present, false);
  assert.equal(f.inspectorOpen(), true);
  await assert.rejects(() => f.run('update', { ...select, include_properties: false }));
});

test('enables SSL with verification disabled and an empty native SSL summary', async () => {
  const f = postgresFixture();
  const ssl = { use_ssl: true, cert_check_mode: 'disable' };
  const created = await f.run('create', { ssl });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  const read = await f.run('read', { connection_id: created.output.connection_id });
  assert.equal(read.output.settings.ssl.use_ssl, true);
  assert.equal(read.output.settings.ssl.cert_check_mode, 'disable');
  assert.equal(read.output.ssl_summary_present, false);
});

test('PG-100 and PG-147 require explicit opt-in to deactivate while opening the wizard', async () => {
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  for (const action of ['read', 'update', 'cancel', 'test']) {
    assert.equal((await f.run('connect', select)).output.status, 'on');
    const refused = await f.run(action, select);
    assert.equal(refused.error.code, 'POSTGRES_EDIT_UNAVAILABLE');
    assert.equal(f.records[0].data.ConnectionStatus, 1);
    const deactivated = await f.run(action, { ...select, allow_deactivate: true });
    assert.equal(deactivated.status, 'SUCCEEDED', JSON.stringify(deactivated));
    assert.equal(deactivated.output.deactivated_for_edit, true);
    assert.equal(deactivated.output.status, 'off');
    assert.deepEqual(deactivated.output.settings, created.output.settings);
  }
  assert.equal((await f.run('read', { ...select, allow_deactivate: true })).output.deactivated_for_edit, undefined);
  await assert.rejects(() => f.run('connect', { ...select, allow_deactivate: false }));
});

test('B4 attributes nested inline validation to the owning PostgreSQL property', async () => {
  const f = postgresFixture();
  const created = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
  const select = { connection_id: created.output.connection_id };
  const settings = { connection_string: 'pg.example.test:65536:demo' };

  const failedCreate = await f.run('create', { settings });
  assert.equal(failedCreate.status, 'NOT_APPLIED', JSON.stringify(failedCreate));
  assert.equal(failedCreate.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.deepEqual(failedCreate.output.invalid_fields, ['connection_string']);
  assert.equal(f.records.length, 1);

  const failedUpdate = await f.run('update', { ...select, settings });
  assert.equal(failedUpdate.status, 'NOT_APPLIED', JSON.stringify(failedUpdate));
  assert.equal(failedUpdate.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.deepEqual(failedUpdate.output.invalid_fields, ['connection_string']);
  assert.deepEqual((await f.run('read', select)).output.settings, created.output.settings);

  const neighbor = await f.run('update', { ...select, settings: { login: 'invalid_neighbor' } });
  assert.equal(neighbor.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.deepEqual(neighbor.output.invalid_fields, ['login']);

  assert.equal((await f.run('connect', select)).output.status, 'on');
  const deactivated = await f.run('update', { ...select, settings, allow_deactivate: true });
  assert.equal(deactivated.status, 'FAILED', JSON.stringify(deactivated));
  assert.equal(deactivated.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.deepEqual(deactivated.output.invalid_fields, ['connection_string']);
  assert.equal(deactivated.output.deactivated_for_edit, true);
  const read = await f.run('read', select);
  assert.equal(read.output.status, 'off');
  assert.deepEqual(read.output.settings, created.output.settings);
});

test('CommonPropEdit validation is scoped to the field that owns it', async t => {
  for (const validationMarker of ['native', 'class']) {
    await t.test(validationMarker, async () => {
      const f = postgresFixture({ validationMarker });
      const created = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
      const select = { connection_id: created.output.connection_id };
      const refused = await f.run('update', { ...select, settings: { login: 'invalid_neighbor' } });
      assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED');
      assert.deepEqual(refused.output.invalid_fields, ['login']);
    });
  }
});

test('C04/B4 restores the cached automatic PostgreSQL title after native port validation', async t => {
  for (const active of [false, true]) {
    await t.test(active ? 'B4 active' : 'C04 inactive', async () => {
      const f = postgresFixture({ dualMasks: true, portRollback: 'title' });
      const created = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
      const select = { connection_id: created.output.connection_id };
      if (active) assert.equal((await f.run('connect', select)).output.status, 'on');

      const doneBefore = f.doneClicks();
      const refused = await f.run('update', { ...select, allow_deactivate: active,
        settings: { label_mode: 'auto', connection_string: 'pg.example.test:65536:demo' } });
      assert.equal(refused.status, active ? 'FAILED' : 'NOT_APPLIED', JSON.stringify(refused));
      assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED');
      assert.equal(refused.effect_possible, active);
      assert.equal(refused.output.deactivated_for_edit, active ? true : undefined);
      assert.deepEqual(refused.output.invalid_fields, ['connection_string']);
      assert.equal(f.doneClicks() - doneBefore, 2);
      assert.equal(f.records[0].data.Title, created.output.settings.title);
      const read = await f.run('read', select);
      assert.equal(read.status, 'SUCCEEDED');
      assert.notEqual(read.output.status, 'on');
      assert.deepEqual(read.output.settings, created.output.settings);
    });
  }
});

test('C04/B4 reports inline port validation on Tab before the automatic title changes', async t => {
  for (const active of [false, true]) {
    await t.test(active ? 'B4 active' : 'C04 inactive', async () => {
      const f = postgresFixture({ dualMasks: true, validatePortOnTab: true });
      const created = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
      assert.equal(created.status, 'SUCCEEDED');
      const select = { connection_id: created.output.connection_id };
      if (active) assert.equal((await f.run('connect', select)).output.status, 'on');
      const row = { ...f.records[0].data };
      const doneBefore = f.doneClicks();

      const refused = await f.run('update', { ...select, allow_deactivate: active,
        settings: { connection_string: 'pg.example.test:65536:demo' } });
      assert.equal(refused.status, active ? 'FAILED' : 'NOT_APPLIED', JSON.stringify(refused));
      assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED', JSON.stringify(refused));
      assert.equal(refused.effect_possible, active);
      assert.equal(refused.cleanup_complete, true);
      assert.equal(refused.output.deactivated_for_edit, active ? true : undefined);
      assert.deepEqual(refused.output.invalid_fields, ['connection_string']);
      assert.equal(f.doneClicks() - doneBefore, 0);
      assert.deepEqual(f.records[0].data, active ? { ...row, ConnectionStatus: 2 } : row);
      const read = await f.run('read', select);
      assert.equal(read.status, 'SUCCEEDED');
      assert.equal(read.output.active, false);
      assert.equal(read.output.label, row.Title);
      assert.equal(Object.hasOwn(read.output, 'invalid'), false);
      assert.deepEqual(read.output.settings, created.output.settings);
    });
  }
});

test('restores a blank PostgreSQL card after native port validation poisons its title', async () => {
  const f = postgresFixture({ portRollback: 'title' });
  const created = await f.run('create');
  assert.equal(created.status, 'SUCCEEDED');
  const select = { connection_id: created.output.connection_id };
  const row = { ...f.records[0].data };
  assert.equal(row.Title, 'PostgreSQL');
  assert.equal(row.ConnectionPath, '');
  assert.equal(row.ConnectionStatus, 0);
  assert.equal(row.GeneratedTitle, true);
  assert.equal(row.Deletable, true);

  const doneBefore = f.doneClicks();
  const refused = await f.run('update', { ...select, settings: { connection_string: 'pg.example.test:65536:demo' } });
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.equal(refused.effect_possible, false);
  assert.equal(refused.cleanup_complete, true);
  assert.deepEqual(refused.output.invalid_fields, ['connection_string']);
  assert.equal(f.doneClicks() - doneBefore, 2);
  assert.deepEqual(f.records[0].data, row);
  const read = await f.run('read', select);
  assert.equal(read.status, 'SUCCEEDED');
  assert.equal(read.output.label, 'PostgreSQL');
  assert.deepEqual(read.output.settings, created.output.settings);
});

test('removes the temporary PostgreSQL card after create rejects an invalid port and leaves a cached title', async () => {
  const f = postgresFixture({ portRollback: 'title' });
  const existing = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
  assert.equal(existing.status, 'SUCCEEDED');
  const initial = f.records.map(({ data }) => ({ ...data }));
  const select = { connection_id: existing.output.connection_id };
  const connection_string = 'pg.example.test:65536:demo';
  const doneBefore = f.doneClicks();

  const refused = await f.run('create', { settings: { connection_string } });
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  assert.equal(refused.error.code, 'POSTGRES_VALIDATION_FAILED');
  assert.equal(refused.effect_possible, false);
  assert.equal(refused.cleanup_complete, true);
  assert.deepEqual(refused.output.invalid_fields, ['connection_string']);
  assert.equal(f.doneClicks() - doneBefore, 2);
  assert.deepEqual(f.records.map(({ data }) => data), initial);
  const read = await f.run('read', select);
  assert.equal(read.status, 'SUCCEEDED');
  assert.deepEqual(read.output.settings, existing.output.settings);
});

test('preserves the temporary PostgreSQL card when create rollback cannot be verified', async t => {
  for (const [portRollback, doneAttempts] of [['login', 1], ['stale-list-title', 2]]) {
    await t.test(portRollback, async () => {
      const f = postgresFixture({ portRollback });
      const connection_string = 'pg.example.test:65536:demo';
      const refused = await f.run('create', { settings: { connection_string } });

      assert.equal(refused.status, 'AMBIGUOUS');
      assert.equal(refused.error.code, 'POSTGRES_UNCONFIRMED');
      assert.equal(refused.effect_possible, true);
      assert.equal(f.doneClicks(), doneAttempts);
      assert.equal(f.records.length, 1);
      assert.equal(f.records[0].data.Title, connection_string);
      if (portRollback === 'login') assert.equal(f.records[0].config.Login, 'changed_login');
    });
  }
});

test('cached PostgreSQL title recovery requires unchanged settings and matching list readback', async t => {
  for (const [portRollback, doneAttempts] of [['address', 1], ['login', 1], ['stale-list-title', 2]]) {
    await t.test(portRollback, async () => {
      const f = postgresFixture({ portRollback });
      const created = await f.run('create', { settings: { connection_string: 'pg.example.test:5432:demo' } });
      const doneBefore = f.doneClicks();
      const refused = await f.run('update', { connection_id: created.output.connection_id,
        settings: { connection_string: 'pg.example.test:65536:demo' } });
      assert.equal(refused.status, 'AMBIGUOUS');
      assert.equal(refused.error.code, 'POSTGRES_UNCONFIRMED');
      assert.equal(f.doneClicks() - doneBefore, doneAttempts);
    });
  }
});

test('C10/B2 handles the tab panel mask and verifies the selected card before confirming', async t => {
  await t.test('confirms with explicit consent and reads the unchanged settings afterward', async () => {
    const f = postgresFixture({ tabMask: true });
    const created = await f.run('create');
    const select = { connection_id: created.output.connection_id };
    assert.equal((await f.run('connect', select)).output.status, 'on');

    const cancelled = await f.run('cancel', { ...select, allow_deactivate: true, settings: { comment: 'unsaved edit' } });
    assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
    assert.equal(cancelled.output.deactivated_for_edit, true);
    assert.deepEqual(f.deactivationClicks, { yes: 1, no: 0 });
    const read = await f.run('read', select);
    assert.equal(read.status, 'SUCCEEDED');
    assert.equal(read.output.status, 'off');
    assert.deepEqual(read.output.settings, created.output.settings);
  });

  await t.test('declines the prompt when the card becomes active during opening', async () => {
    const f = postgresFixture({ tabMask: true, deactivateDuringEdit: true });
    const created = await f.run('create');
    const refused = await f.run('cancel', { connection_id: created.output.connection_id, allow_deactivate: false });
    assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
    assert.equal(refused.error.code, 'POSTGRES_EDIT_UNAVAILABLE');
    assert.deepEqual(f.deactivationClicks, { yes: 0, no: 1 });
    assert.equal(f.records[0].data.ConnectionStatus, 1);
  });

  await t.test('declines when the selection changes to another active card during the trial click', async () => {
    const f = postgresFixture({ tabMask: true, changeSelection: true });
    const other = await f.run('create', { settings: { comment: 'other card' } });
    assert.equal((await f.run('connect', { connection_id: other.output.connection_id })).output.status, 'on');
    const created = await f.run('create');
    const select = { connection_id: created.output.connection_id };
    assert.equal((await f.run('connect', select)).output.status, 'on');

    const refused = await f.run('read', { ...select, allow_deactivate: true });
    assert.deepEqual(f.deactivationClicks, { yes: 0, no: 1 });
    assert.deepEqual(f.records.map(record => record.data.ConnectionStatus), [1, 1]);
    assert.equal(refused.error.code, 'POSTGRES_UNCONFIRMED');
  });
});

test('allows both PostgreSQL list masks during deactivation', async t => {
  for (const action of ['cancel', 'update']) {
    await t.test(action, async () => {
      const f = postgresFixture({ dualMasks: true });
      const created = await f.run('create');
      const select = { connection_id: created.output.connection_id };
      assert.equal((await f.run('connect', select)).output.status, 'on');

      const settings = { comment: 'edited comment' };
      const receipt = await f.run(action, { ...select, allow_deactivate: true, settings });
      assert.equal(receipt.status, 'SUCCEEDED');
      assert.equal(receipt.output.status, 'off');
      assert.equal(receipt.output.deactivated_for_edit, true);
      assert.deepEqual(f.deactivationClicks, { yes: 1, no: 0 });
      const read = await f.run('read', select);
      assert.deepEqual(read.output.settings, action === 'cancel'
        ? created.output.settings : { ...created.output.settings, ...settings });
    });
  }
});

test('both PostgreSQL list masks still forbid foreign overlays during deactivation', async t => {
  for (const foreignOverlay of ['x-mask-msg', 'bg-mask-message', 'x-menu', 'x-window']) {
    await t.test(foreignOverlay, async () => {
      const f = postgresFixture({ dualMasks: true, foreignOverlay });
      const created = await f.run('create');
      const select = { connection_id: created.output.connection_id };
      assert.equal((await f.run('connect', select)).output.status, 'on');

      const receipt = await f.run('update', { ...select, allow_deactivate: true, settings: { comment: 'edited comment' } },
        { cleanup: false });
      assert.equal(receipt.status, 'AMBIGUOUS');
      assert.deepEqual(f.deactivationClicks, { yes: 0, no: 0 });
      assert.equal(f.records[0].data.ConnectionStatus, 1);
    });
  }
});

for (const { action, settings, code } of [
  { action: 'update', settings: { connection_string: 'pg.example.test:65536:demo' }, code: 'POSTGRES_VALIDATION_FAILED' },
  { action: 'test', settings: { login_prompt: true }, code: 'POSTGRES_PASSWORD_PROMPT_REQUIRED' },
]) {
  test(`a refused PostgreSQL ${action} after deactivation allows the next Dock read`, async () => {
    const f = postgresFixture();
    const created = await f.run('create');
    const select = { connection_id: created.output.connection_id };
    assert.equal((await f.run('connect', select)).output.status, 'on');

    const refused = await f.run(action, { ...select, settings, allow_deactivate: true });
    assert.equal(refused.status, 'FAILED', JSON.stringify(refused));
    assert.equal(refused.error.code, code);
    assert.equal(refused.cleanup_complete, true);
    assert.equal(refused.effect_possible, true);
    assert.equal(refused.output.deactivated_for_edit, true);
    if (action === 'update') assert.deepEqual(refused.output.invalid_fields, ['connection_string']);

    const read = await f.run('read', select);
    assert.equal(read.status, 'SUCCEEDED');
    assert.equal(read.output.active, false);
    assert.deepEqual(read.output.settings, created.output.settings);
  });
}

test('declines an unexpected edit deactivation prompt without touching the active card', async () => {
  const f = postgresFixture({ deactivateDuringEdit: true });
  const created = await f.run('create');
  const result = await f.run('update', { connection_id: created.output.connection_id });
  assert.equal(result.error.code, 'POSTGRES_EDIT_UNAVAILABLE');
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].data.ConnectionStatus, 1);
});

test('test diagnostics expose only a closed category, including when details start collapsed', async () => {
  const cases = [
    ['Порт указан неверно', 'invalid_port'],
    ['could not connect to server: Name or service not known', 'unknown_host'],
    ['ECONNREFUSED', 'connection_refused'],
    ['database "private_db" does not exist', 'database_not_found'],
    ['role "" does not exist', 'missing_login'],
    ['SCRAM: no password supplied', 'auth_failed'],
    ['1. SSL connection is not allowed', 'ssl_unavailable'],
    ['1. Failed to verify SSL connection, X509_v error: unable to get local issuer certificate', 'ssl_cert_verify_failed'],
    ['1. Файл "/user/demo/does-not-exist.crt" не найден', 'ssl_file_missing'],
    ['server does not support SSL', 'ssl_unavailable'],
    ['SSL certificate: IP address mismatch', 'ssl_cert_verify_failed'],
    ['private key does not match the certificate', 'ssl_key_mismatch'],
    ['SSL certificate: No such file /demo/private-ca.crt', 'ssl_file_missing'],
    ['PEM routines: bad decrypt', 'ssl_key_password_required'],
    ['could not connect to server: timed out', 'timeout'],
    ['unrecognized error', 'other'],
  ];
  const f = postgresFixture();
  const created = await f.run('create');
  const select = { connection_id: created.output.connection_id };
  for (const [message, category] of cases) {
    f.testResult({ details: message + '\ndiagnostic_fixture_marker' });
    const receipt = await f.run('test', select);
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
    assert.equal(receipt.output.test_passed, false);
    assert.equal(receipt.output.test_error_category, category);
    assert.doesNotMatch(JSON.stringify(receipt), /diagnostic_fixture_marker|private_db|private-ca|does-not-exist/);
  }
  assert.doesNotMatch(JSON.stringify(f.journal), /diagnostic_fixture_marker|private_db|private-ca|does-not-exist/);
});

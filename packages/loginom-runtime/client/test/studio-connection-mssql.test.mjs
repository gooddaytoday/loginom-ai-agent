import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from './support/studio-fixture.mjs';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { validateActionParameters } from '../lib/action-catalog.mjs';

const request = { operation_id: 'mssql', document_id: 'doc-1', workflow_id: 'wf-1' };
const id = 'e0000000-0000-4000-8000-000000000001';

test('admits a prepared MS SQL edit without persisting the address or login in the operation parameters', async () => {
  const { connectionMsSqlOp } = await import('../lib/studio-ops/connection-mssql.mjs');
  const { workspaceContext } = createStudioFixture();
  const settings = { connection_string: 'db.example.test:1433:demo', login: 'test-user', lock_timeout: 'infinite' };
  const draft = connectionMsSqlOp.prepare({ ...request, action: 'update', connection_id: id, settings }, workspaceContext);
  assert.deepEqual(draft.browserTask.parameters.settings, settings);
  assert.deepEqual(draft.parameters, {
    document_id: 'doc-1', workflow_id: 'wf-1', action: 'update', scope: 'wizard', connection_id: id,
  });
});

test('reads the bound MS SQL wizard and returns to the prepared scenario without applying', async () => {
  const ui = wizardFixture();
  const outcome = await ui.run('read');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.connection_id, id);
  assert.equal(outcome.output.settings.connection_timeout, 20);
  assert.equal(outcome.output.settings.login_prompt, true);
  assert.equal(outcome.output.settings.editable.login_prompt, false);
  assert.equal(outcome.output.settings.password_editable, false);
  assert.equal(outcome.output.package_saved, false);
  assert.ok(!ui.clicks.some(tid => tid.endsWith(';btnDone')));
});

function wizardFixture({
  odbcWarning = false, testMessage, prompt = false, empty = false, encrypted = false,
  title = 'Example MS SQL', connectionPath = 'db.example.test:1433:demo', rowAfterDone = {}, closeDialog,
} = {}) {
  const f = createStudioFixture(), { document, globals, pkg, workflow, controller } = f;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm', F = W + ';MsSQLUniDACDBConnectionWizard';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} }, connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  const actions = new Map(), edits = new Map(), clicks = [];
  const browserReadbacks = [];
  const scenarioView = controller.FController;
  scenarioView.FDiagram = {};
  const td = el => el.getAttribute('data-tid');
  const el = (parent, tid, ext = {}, text = '', tag = 'div') => f.addElement(parent, tag, { tid, text, ext });
  const button = (parent, name, fn, text = '') => {
    const node = el(parent, td(parent) + ';' + name, {}, text);
    actions.set(node, fn);
    return node;
  };
  const modRoot = el(document.body, prefix);
  const listRoot = el(document.body, C);
  const drop = el(listRoot, C + ';cntTile;ListView');
  drop.rect = { x: 420, y: 120, width: 300, height: 200 };
  const parent = { ParentNode: connections, FConnectionNode: { Guid: id } };
  const wizardNode = { ParentNode: parent };
  const record = { data: {
    Data: parent, IconCls: 'bg-vendor-icon-mssqloledbunidacdbconnection', Group: 'MS SQL',
    Title: title, ConnectionPath: connectionPath, ConnectionStatus: 0, GeneratedTitle: false,
  } };
  let selection = [];
  const rows = empty ? [] : [record];
  const store = f.makeStore(rows);
  store.getRange = () => rows.slice();
  store.getCount = () => rows.length;
  store.getData = () => ({ items: rows });
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), {
    FView: { el: { dom: listRoot } }, Store: store,
    ListView: { el: { dom: drop }, getNode: () => row, getRecord: node => node === row ? record : null,
      getSelectionModel: () => ({ deselectAll: () => { selection = []; }, select: selected => { selection = selected; } }) },
  });
  const goto = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    modRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const crumb = el(document.body, prefix + ';cnrNaviMode;b.s_Demo', { _node: { data: { node: module } } });
  actions.set(crumb, () => goto(module, { FView: { el: { dom: modRoot } } }));
  button(modRoot, 'ListView;headercontainer;title_Подключения', () => goto(connections, view), 'Подключения');
  button(modRoot, 'ListView;headercontainer;title_Scenario', () => goto(workflow, scenarioView), 'Scenario');
  const row = button(drop, 'card', () => { selection = [record]; });
  if (empty) row.style.display = 'none';
  const catalog = el(listRoot, C + ';pnlConnectionsTree');
  const vendor = button(catalog, 'headercontainer;text_Источники_данных>Базы_данных>MS_SQL;TreeText', () => {
    record.data.ConnectionPath = '';
    record.data.Title = 'MS SQL';
    record.data.GeneratedTitle = true;
    saved.DatabasePath = '';
    saved.fldLabel = 'MS SQL';
    saved.cbxConnectionTitleMode = true;
    rows.push(record);
    row.style.display = '';
  }, 'MS SQL');
  vendor.rect = { x: 220, y: 125, width: 100, height: 28 };
  const family = { data: { text: 'Базы данных' } };
  const leaf = { data: { text: 'MS SQL', leaf: true, iconCls: record.data.IconCls }, parentNode: family };
  const root = { childNodes: [leaf], cascadeBy: fn => [root, leaf].forEach(fn) };
  Object.assign(f.components.get(catalog.id), {
    getStore: () => ({ getRoot: () => root }), getNode: () => vendor, getRecord: () => leaf,
  });
  view.Items = { pnlConnectionsTree: f.components.get(catalog.id) };
  globals.bg.ext = { GetStoreSource: value => value, GetSelectedGridRecords: () => selection };
  globals.CSS = { escape: value => value };
  goto(workflow, scenarioView);

  const saved = {
    cbxConnectionTitleMode: false, fldLabel: record.data.Title, fldDescription: 'Synthetic note',
    DatabasePath: record.data.ConnectionPath, Login: 'fixture', LoginPrompt: true,
    WithoutClient: !odbcWarning && !empty, Encrypt: encrypted, TrustServerCert: odbcWarning || empty, SystemTables: false, QuotedObjectNames: true,
    CharacterSet: 'Russian', ClearPoolOnDeactivate: false, SingleConnectionMode: false,
    BusyTimeout: 0, ConnectionTimeout: 20, LockTimeout: -1,
  };
  const showError = message => {
    const box = el(document.body, 'msgbox-1', { cfg: {} });
    box.className = 'x-window x-message-box';
    const native = f.components.get(box.id);
    native.msg = { el: { dom: el(box, 'msgbox-1;cnt;cnt;cmp', {}, message) } };
    globals.bg.ext.errormessage = { ErrorMsg: { FInstance: { FMessageBox: native } } };
    button(box, 'tlb;ok', () => box.remove(), 'OK');
  };
  const showPrompt = path => {
    const tid = 'DBLoginPromptForm';
    const box = el(document.body, tid, { $className: 'bg.app.view.DBLoginPromptForm' });
    box.className = 'x-window';
    el(box, tid + ';edtDatabasePath', { readOnly: true, getValue: () => path });
    el(box, tid + ';edtDatabaseTag', { readOnly: true });
    const password = el(box, tid + ';edtPassword', { getValue: () => assert.fail('Prompt password read') });
    const input = el(password, td(password) + ';InputEl', {}, '', 'input');
    input.type = 'password';
    f.components.get(password.id).inputEl = { dom: input };
    button(box, 'btnCancel', () => { box.remove(); showError('Подключение прервано'); }, 'Отмена');
    button(box, 'btnApply', () => {
      assert.equal(input.value, '');
      box.remove();
      showError(testMessage);
    }, 'Подключиться');
  };
  button(listRoot, 'tbrActions;btnTestConnection', () => {
    record.data.ConnectionStatus = 3;
    showError(testMessage);
  }, 'Тестировать подключение');
  button(listRoot, 'tbrActions;btnConnect', () => { record.data.ConnectionStatus = 1; }, 'Активировать подключение');
  let draft;
  const dirty = () => JSON.stringify(saved) !== JSON.stringify(draft);
  const config = button(listRoot, 'tbrActions;btnConfigConnection', () => {
    draft = { ...saved };
    const wizard = el(document.body, W);
    const pane = el(wizard, F);
    el(wizard, W + ';cardWizardPanel;p.h;p.t', {}, 'MS SQL (параметры подключения)');
    goto(wizardNode, { FView: { el: { dom: wizard } }, FModelNode: parent.FConnectionNode });
    const close = () => { wizard.remove(); goto(connections, view); };
    button(wizard, 'btnClose', () => {
      if (!dirty() && !(empty && closeDialog)) return close();
      const confirmation = f.showCloseConfirm(wizard, { message: closeDialog?.message });
      const message = confirmation.dialog.children[0];
      const prefix = closeDialog?.prefix ?? 'msgbox';
      if (closeDialog) {
        message.setAttribute('data-tid', prefix + ';cnt;cnt;cmp');
        confirmation.yesButton.setAttribute('data-tid', prefix + ';tlb;yes');
      } else confirmation.dialog.setAttribute('data-tid', prefix);
      globals.Ext.Msg = f.components.get(confirmation.dialog.id);
      globals.Ext.Msg.cfg = { title: 'Подтвердить' };
      globals.Ext.Msg.msg = { el: { dom: message } };
      const dismiss = () => {
        confirmation.mask.remove();
        confirmation.dialog.remove();
        wizard.classList.remove('bg-mask-message');
      };
      actions.set(confirmation.yesButton, () => { dismiss(); close(); });
      actions.set(el(confirmation.dialog, prefix + ';tlb;no', {}, 'Нет', 'button'), dismiss);
    }, 'Закрыть');
    const done = button(wizard, 'btnDone', () => {
      if (draft.DatabasePath === '') return;
      if (odbcWarning && !done.getAttribute('data-qtip')) {
        done.setAttribute('data-qtip', 'Всё равно продолжить');
        const error = button(wizard, 'btnError', () => assert.fail('Unexpected error click'));
        error.setAttribute('data-qtip', 'ODBC-драйвер не установлен (MSODBCSQL, FreeTDS)');
        return;
      }
      if (!saved.ClearPoolOnDeactivate && draft.ClearPoolOnDeactivate && draft.SingleConnectionMode) {
        draft.ClearPoolOnDeactivate = false;
      }
      Object.assign(saved, draft);
      record.data.ConnectionPath = saved.DatabasePath;
      record.data.Title = saved.fldLabel;
      Object.assign(record.data, rowAfterDone);
      close();
    }, 'Готово');
    button(wizard, 'btnExecute', () => assert.fail('Unexpected activation'), 'Подключить');
    button(wizard, 'btnResize', () => assert.fail('Unexpected resize'));
    button(pane, 'btnTestConnection', () => {
      assert.ok(testMessage, 'Unexpected test');
      if (prompt) showPrompt(draft.DatabasePath);
      else showError(testMessage);
    }, 'Тестировать');
    for (const [name, value] of Object.entries(draft)) {
      const field = el(pane, F + ';' + (/^(?:fld|cbx)/.test(name) ? name : 'ped' + name + ';ValueControl'), {
        getValue: () => draft[name], disabled: name === 'LoginPrompt', isValid: () => true,
      });
      const cmp = f.components.get(field.id);
      if (['TrustServerCert', 'LockTimeout', 'ClearPoolOnDeactivate'].includes(name)) {
        Object.defineProperty(cmp, 'disabled', { get: () => name === 'ClearPoolOnDeactivate'
          ? draft.SingleConnectionMode : !draft.WithoutClient });
      }
      if (typeof value !== 'boolean') {
        const input = el(field, td(field) + ';InputEl', {}, '', name === 'fldDescription' ? 'textarea' : 'input');
        f.components.get(field.id).inputEl = { dom: input };
        input.value = String(value);
        edits.set(input, value => { input.value = value; draft[name] = typeof saved[name] === 'number' ? Number(value) : value; });
      } else {
        button(field, 'DisplayEl', () => {
          assert.equal(cmp.disabled, false);
          draft[name] = !draft[name];
          if (name === 'WithoutClient') draft.TrustServerCert = !draft.WithoutClient;
        });
      }
    }
    const trigger = el(pane, F + ';pedDatabasePath;ValueControl;trg_picker');
    actions.set(trigger, () => {
      const dialog = el(document.body, F + ';pedDatabasePath;DatabasePathForm',
        { $className: 'bg.wizards.connection.view.DatabasePathForm' });
      dialog.className = 'x-window';
      const [oldServer, oldDatabase] = draft.DatabasePath.split(':');
      const path = { cbxPathServer: oldServer, txtPathTable: oldDatabase ?? '' };
      for (const name of Object.keys(path)) {
        const field = el(dialog, td(dialog) + ';' + name, { getValue: () => path[name] });
        const input = el(field, td(field) + ';InputEl', {}, '', 'input');
        input.value = path[name];
        f.components.get(field.id).inputEl = { dom: input };
        edits.set(input, value => { path[name] = input.value = value; });
      }
      const serverTid = td(dialog) + ';cbxPathServer';
      const server = dialog.querySelectorAll('[data-tid=' + JSON.stringify(serverTid) + ']')[0];
      const pick = el(dialog, serverTid + ';boundlist');
      pick.style.display = 'none';
      const combo = f.components.get(server.id);
      combo.getPicker = () => ({ el: { dom: pick }, getStore: () => f.makeStore([]) });
      combo.isExpanded = false;
      actions.set(el(server, serverTid + ';trg_picker'), () => {
        combo.isExpanded = !combo.isExpanded;
        pick.style.display = combo.isExpanded ? '' : 'none';
      });
      button(dialog, 'btnCancel', () => dialog.remove(), 'Отмена');
      button(dialog, 'btnApply', () => {
        draft.DatabasePath = path.cbxPathServer + ':' + path.txtPathTable;
        const field = document.querySelectorAll('[data-tid=' + JSON.stringify(F + ';pedDatabasePath;ValueControl;InputEl') + ']')[0];
        field.value = draft.DatabasePath;
        dialog.remove();
      }, 'OK');
    });
    const password = el(pane, F + ';pedPassword;ValueControl', { disabled: true, getValue: () => assert.fail('Password read') });
    const input = el(password, td(password) + ';InputEl', {}, '', 'input');
    input.type = 'password';
    f.components.get(password.id).inputEl = { dom: input };
  });
  const page = {
    mouse: {
      async move() {},
      async down() { assert.equal(rows.length, 0); },
      async up() { actions.get(vendor)(); actions.get(config)(); },
    },
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return {
        async evaluate(fn, arg) {
          const result = structuredClone(await fn(dispatch, arg));
          browserReadbacks.push(result);
          return result;
        },
        dispose: async () => {},
      };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      const css = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1).replace(/:visible$/, '')) + ']' : selector;
      const node = document.querySelectorAll(css).find(node => node.checkVisibility());
      assert.ok(node, css);
      const click = async options => {
        if (options?.trial) return;
        clicks.push(td(node));
        actions.get(node)();
      };
      let stagedText;
      return {
        click, dblclick: click, fill: async text => { stagedText = node.value = text; },
        press: async key => key === 'Enter' ? click() : edits.get(node)(stagedText),
      };
    },
  };
  let tick = Date.now(), sequence = 0;
  globals.Date = { now: () => tick };
  const execute = code => runInNewContext(code, { Date: globals.Date })(page);
  const registered = findStudioOp('dock_connection_mssql');
  const runtime = registered && createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute, redactor: value => value,
  });
  return { clicks, saved, browserReadbacks, async run(action, args = {}) {
    const { connectionMsSqlOp } = await import('../lib/studio-ops/connection-mssql.mjs');
    const operationId = 'mssql-' + ++sequence;
    const input = {
      ...request, operation_id: operationId, action, ...(action !== 'create' && { connection_id: id }), ...args,
    };
    const { browserTask } = connectionMsSqlOp.prepare(input, f.workspaceContext);
    const outcome = runtime ? await runtime.runStudioOp(registered, input)
      : await execute('async page => ' + connectionMsSqlOp.browserCode({ ...browserTask, operationId, deadline: tick + 115000 }));
    if (outcome.status === 'SUCCEEDED') validateActionParameters(connectionMsSqlOp.action.output_schema, outcome.output);
    connectionMsSqlOp.validateReceipt({ browserTask }, outcome);
    if (outcome.cleanup_complete) assert.equal(controller.Node.data.node, workflow);
    return outcome;
  } };
}

test('applies a complete address after Tab and rereads the same card with the new settings', async () => {
  const ui = wizardFixture();
  const outcome = await ui.run('update', {
    settings: { connection_string: 'db.example.test:1544:second', comment: 'Строка 1\n二行目', connection_timeout: 0 },
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.applied, true);
  assert.equal(outcome.output.settings.connection_string, 'db.example.test:1544:second');
  assert.equal(outcome.output.settings.comment, 'Строка 1\n二行目');
  assert.equal(outcome.output.settings.connection_timeout, 0);
  assert.equal(outcome.output.connection_id, id);
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
});

test('confirms a timeout update by GUID with a masked existing path and title', async () => {
  const connectionPath = 'db.example.test;demo';
  const title = 'Example ' + connectionPath;
  const ui = wizardFixture({ title, connectionPath });
  const outcome = await ui.run('update', { connection_id: id, settings: { connection_timeout: 35 } });

  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.connection_id, id);
  assert.equal(outcome.output.applied, true);
  assert.equal(outcome.output.settings.connection_timeout, 35);
  assert.equal(outcome.output.settings.connection_string, '[redacted]');
  assert.equal(outcome.output.settings.title, '[redacted]');
  assert.ok(!JSON.stringify(outcome).includes(connectionPath));
  assert.ok(!JSON.stringify(ui.browserReadbacks).includes(connectionPath));
  assert.equal(ui.saved.DatabasePath, connectionPath);
  assert.equal(ui.saved.fldLabel, title);
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
  assert.equal(outcome.output.package_saved, false);
});

test('withholds apply confirmation when the row differs from the original wizard values', async t => {
  const connectionPath = 'db.example.test;demo';
  const title = 'Example ' + connectionPath;
  const differences = {
    path: { ConnectionPath: 'db.example.test;other' },
    title: { Title: 'Other ' + connectionPath },
    label_mode: { GeneratedTitle: true },
    status: { ConnectionStatus: 1 },
    identity: { Data: { Guid: 'e0000000-0000-4000-8000-000000000002' } },
  };
  for (const [field, rowAfterDone] of Object.entries(differences)) {
    await t.test(field, async () => {
      const ui = wizardFixture({ title, connectionPath, rowAfterDone });
      const outcome = await ui.run('update', { settings: { connection_timeout: 35 } });

      assert.equal(outcome.status, 'AMBIGUOUS', JSON.stringify(outcome));
      assert.equal(outcome.error.code, 'MSSQL_UNCONFIRMED');
      assert.equal(outcome.cleanup_complete, true);
      assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 1);
      assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
    });
  }
});

test('requires explicit consent before repeating Done after the missing ODBC driver warning', async () => {
  const ui = wizardFixture({ odbcWarning: true });
  const settings = { connection_string: 'db.example.test:1433:other' };
  const denied = await ui.run('update', { settings });
  assert.equal(denied.status, 'NOT_APPLIED', JSON.stringify(denied));
  assert.equal(denied.error.code, 'MSSQL_ODBC_WARNING_REQUIRED');
  assert.equal(ui.saved.DatabasePath, 'db.example.test:1433:demo');
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
  const applied = await ui.run('update', { settings, allow_odbc_warning: true });
  assert.equal(applied.status, 'SUCCEEDED', JSON.stringify(applied));
  assert.equal(applied.output.warning_accepted, true);
  assert.equal(ui.saved.DatabasePath, settings.connection_string);
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnDone')).length, 3);
});

test('uses the entire explicit server and port in the path builder instead of its truncated cached pair', async () => {
  const ui = wizardFixture();
  const outcome = await ui.run('update', {
    path_dialog: { action: 'apply', server: 'db.example.test:1544', database: 'newdb' },
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.path_dialog.database, '1433');
  assert.equal(outcome.output.settings.connection_string, 'db.example.test:1544:newdb');
});

test('distinguishes a wizard test from a list test and classifies failures without exposing the message', async () => {
  const ui = wizardFixture({ testMessage: 'Unknown host (fixture diagnostic)' });
  const expected_address = 'db.example.test:1433:demo';
  const wizard = await ui.run('test', { expected_address });
  assert.equal(wizard.status, 'SUCCEEDED', JSON.stringify(wizard));
  assert.equal(wizard.output.status, 'untested');
  assert.equal(wizard.output.test_passed, false);
  assert.equal(wizard.output.test_error_category, 'unknown_host');
  const list = await ui.run('test', { scope: 'list', expected_address });
  assert.equal(list.status, 'SUCCEEDED', JSON.stringify(list));
  assert.equal(list.output.status, 'error');
  assert.equal(list.output.test_error_category, 'unknown_host');
  assert.ok(!JSON.stringify(list).includes('fixture diagnostic'));
  const activated = await ui.run('connect', { scope: 'list', expected_address });
  assert.equal(activated.status, 'SUCCEEDED', JSON.stringify(activated));
  assert.equal(activated.output.active, true);
  assert.equal(activated.output.live_verified, false);
});

test('creates exactly one blank MS SQL card through the provider leaf and inspects its initialized wizard', async () => {
  const ui = wizardFixture({ empty: true });
  const result = await ui.run('create');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.created, true);
  assert.equal(result.output.settings.connection_timeout, 20);
  assert.equal(result.output.settings.connection_string, '');
  assert.equal(result.output.status, 'untested');
  assert.equal(ui.clicks.filter(tid => tid.endsWith('Базы_данных>MS_SQL;TreeText')).length, 1);
  assert.ok(!ui.clicks.some(tid => /^msgbox.*;tlb;/.test(tid)));
  assert.ok(!ui.clicks.some(tid => tid.endsWith(';btnDone')));
});

test('discards the new wizard through a confirmation without a dialog data-tid and keeps the blank card', async t => {
  for (const prefix of ['msgbox', 'msgbox-1']) {
    await t.test(prefix, async () => {
      const ui = wizardFixture({ empty: true, closeDialog: { prefix } });
      const outcome = await ui.run('create', { create_via: 'double_click' });
      assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      assert.equal(outcome.cleanup_complete, true);
      assert.equal(outcome.output.created, true);
      assert.equal(outcome.output.connection_id, id);
      assert.equal(outcome.output.settings.connection_string, '');
      assert.equal(outcome.output.package_saved, false);
      assert.equal(ui.clicks.filter(tid => tid.endsWith('Базы_данных>MS_SQL;TreeText')).length, 1);
      assert.deepEqual(ui.clicks.filter(tid => tid.startsWith(prefix + ';tlb;')), [prefix + ';tlb;yes']);
      assert.ok(!ui.clicks.some(tid => /;btn(?:Done|Save|SaveAs)$/.test(tid)));
    });
  }
});

test('keeps the staged changes after No, then discards and rereads the original values', async () => {
  const ui = wizardFixture({ closeDialog: { prefix: 'msgbox-1' } });
  const outcome = await ui.run('cancel', {
    keep_then_discard: true, settings: { connection_timeout: 2073600, connection_string: '   ' },
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.kept_then_discarded, true);
  assert.equal(outcome.output.draft.connection_string, '   ');
  assert.equal(outcome.output.settings.connection_timeout, 20);
  assert.equal(ui.saved.DatabasePath, 'db.example.test:1433:demo');
  assert.deepEqual(ui.clicks.filter(tid => tid.startsWith('msgbox-1;tlb;')), ['msgbox-1;tlb;no', 'msgbox-1;tlb;yes']);
});

test('does not answer an unrelated question after requesting wizard close', async () => {
  const ui = wizardFixture({
    empty: true, closeDialog: { prefix: 'msgbox-1', message: 'Вы действительно хотите удалить подключение?' },
  });
  const outcome = await ui.run('create', { create_via: 'double_click' });
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.error.code, 'MSSQL_UNCONFIRMED');
  assert.equal(outcome.cleanup_complete, false);
  assert.equal(ui.clicks.filter(tid => tid.endsWith('Базы_данных>MS_SQL;TreeText')).length, 1);
  assert.ok(!ui.clicks.some(tid => tid.startsWith('msgbox-1;tlb;')));
});

test('cancels the owned login prompt by default and submits only an explicitly empty password', async () => {
  const ui = wizardFixture({ prompt: true, testMessage: 'Connection refused' });
  const expected_address = 'db.example.test:1433:demo';
  const refused = await ui.run('test', { expected_address: 'other.example.invalid:1433:demo' });
  assert.equal(refused.error.code, 'MSSQL_ADDRESS_MISMATCH');
  assert.ok(!ui.clicks.some(tid => tid.endsWith(';btnTestConnection')));
  const cancelled = await ui.run('test', { expected_address });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.equal(cancelled.output.test_error_category, 'prompt_cancelled');
  assert.equal(cancelled.effect_possible, false);
  assert.ok(!ui.clicks.includes('DBLoginPromptForm;btnApply'));
  const attempted = await ui.run('test', { expected_address, prompt: 'submit_empty' });
  assert.equal(attempted.status, 'SUCCEEDED', JSON.stringify(attempted));
  assert.equal(attempted.output.test_error_category, 'connection_refused');
  assert.equal(attempted.effect_possible, true);
});

test('binds the newly opened drag wizard to the only card added to the inventory', async () => {
  const ui = wizardFixture({ empty: true });
  const result = await ui.run('create', { create_via: 'drag' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.created, true);
  assert.equal(result.output.connection_id, id);
  assert.equal(result.output.settings.connection_timeout, 20);
  assert.ok(!ui.clicks.some(tid => tid.endsWith(';btnDone')));
});

test('rereads the prior address after Studio keeps the wizard open on an empty address', async () => {
  const ui = wizardFixture();
  const outcome = await ui.run('update', { settings: { connection_string: '' } });
  assert.equal(outcome.status, 'NOT_APPLIED', JSON.stringify(outcome));
  assert.equal(outcome.error.code, 'MSSQL_EMPTY_ADDRESS_REJECTED');
  assert.equal(ui.saved.DatabasePath, 'db.example.test:1433:demo');
  assert.equal(ui.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
});

test('exposes the different pool flag in the draft and in the reopened single-session wizard', async () => {
  const ui = wizardFixture();
  const outcome = await ui.run('update', {
    settings: { clear_pool_on_deactivate: true, single_session: true, busy_timeout: 78 },
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.draft.clear_pool_on_deactivate, true);
  assert.equal(outcome.output.draft.editable.clear_pool_on_deactivate, false);
  assert.equal(outcome.output.settings.clear_pool_on_deactivate, false);
  assert.equal(outcome.output.settings.busy_timeout, 78);
});

test('requires a separate explicit trust setting before switching encrypted Direct to ODBC', async () => {
  const ui = wizardFixture({ encrypted: true });
  const denied = await ui.run('update', { settings: { mode: 'odbc' } });
  assert.equal(denied.status, 'NOT_APPLIED', JSON.stringify(denied));
  assert.equal(denied.error.code, 'MSSQL_TRUST_CHANGE_REQUIRED');
  assert.ok(!ui.clicks.some(tid => tid.endsWith(';pedWithoutClient;ValueControl;DisplayEl')));
  const allowed = await ui.run('update', { settings: { mode: 'odbc', trust_server_certificate: true } });
  assert.equal(allowed.status, 'SUCCEEDED', JSON.stringify(allowed));
  assert.equal(allowed.output.settings.trust_server_certificate, true);
  assert.equal(allowed.output.settings.editable.trust_server_certificate, false);
  assert.equal(allowed.output.settings.encrypt, true);
});

test('inspects the server picker in the address constructor without selecting or applying', async () => {
  const ui = wizardFixture();
  const result = await ui.run('read', { path_dialog: { action: 'inspect', inspect_servers: true } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.path_dialog.server_options_count, 0);
  assert.equal(result.output.settings.connection_string, 'db.example.test:1433:demo');
  assert.ok(ui.clicks.every(tid => !/;btnDone$|;DatabasePathForm;btnApply$/.test(tid)));
});

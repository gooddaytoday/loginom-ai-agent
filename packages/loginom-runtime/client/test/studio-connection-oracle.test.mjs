import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const connectionId = 'c' + '0'.repeat(7) + '-0000-4000-8000-' + '0'.repeat(11) + '1';
const request = { document_id: 'doc-1', workflow_id: 'wf-1', connection_id: connectionId };
const defaults = {
  DatabasePath: 'SYNTHETIC_TNS', Login: '', LoginPrompt: true, WithoutClient: false, SystemTables: false,
  QuotedObjectNames: true, ClearPoolOnDeactivate: false, SingleConnectionMode: false,
  ConnectionTimeout: 20, BusyTimeout: 0,
};

function oracleFixture(initial = {}, {
  layeredTestError = false, foreignTestError = false, suppressWarning = false, filterByAddress = false,
  disableWarningYes = false, initiallySelected = false, groupBy, sortBy, automaticTitle = false, flipSortOnApply = false,
} = {}) {
  const ui = createStudioFixture();
  const { globals, controller, components, document, workflow, pkg, workspaceContext } = ui;
  const ref = workspaceContext.studioWorkspace.metadata.workflowRef;
  const prefix = ref.prefix;
  const base = prefix + ';ConnectionsViewWizard';
  const wizardTid = prefix + ';WizardModelConnectionForm';
  const model = controller.FController;
  model.FDiagram = {};
  const connections = {};
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;

  const handlers = new Map();
  const steps = [];
  const cmp = el => components.get(el.id);
  const el = (parent, tid, caption = '', click, className = '') => {
    const node = ui.addElement(parent, 'div', { tid, text: caption, ext: {}, className });
    if (click) handlers.set(node, click);
    return node;
  };
  const moduleRoot = el(document.body, 'module');
  const listRoot = el(document.body, base);
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } } });
  function navigate(node, form) {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  }
  const crumb = el(document.body, prefix + ';cnrNaviMode;b.s_0', 'Module',
    () => navigate(module, { FView: { el: { dom: moduleRoot } } }));
  cmp(crumb)._node = { data: { node: module } };
  const showList = () => navigate(connections, view);
  el(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', showList);
  el(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Сценарий', () => navigate(workflow, model));

  const applied = { ...defaults, ...initial };
  const generatedTitle = path => path || 'Oracle';
  let appliedComment = '';
  const Data = { Guid: connectionId };
  const record = { data: {
    Data, Title: automaticTitle ? generatedTitle(applied.DatabasePath) : 'Oracle',
    ConnectionPath: applied.DatabasePath, Group: 'Oracle',
    IconCls: 'bg-vendor-icon-oracleunidacdbconnection', ConnectionStatus: 0, GeneratedTitle: automaticTitle,
  } };
  let selected = initiallySelected ? [record] : [];
  const row = el(listRoot, base + ';row_0', 'Oracle', () => { selected = [record]; });
  const entries = [record];
  const gridRows = new Map([[record, row]]);
  const collapsed = new Set();
  if (groupBy) {
    const neighbor = { data: { ...record.data, Title: 'Sibling', ConnectionPath: 'SYNTHETIC_TNS_MIDDLE',
      Data: { Guid: connectionId.slice(0, -1) + '3' } } };
    entries.push(neighbor);
    gridRows.set(neighbor, el(listRoot, base + ';row_2', 'Sibling'));
    collapsed.add(record.data[groupBy]);
    selected = [neighbor];
  }
  const tree = el(listRoot, base + ';pnlConnectionsTree');
  const vendorTid = base + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>Oracle;TreeText';
  const vendor = el(tree, vendorTid, 'Oracle', () => {
    const Data = { Guid: connectionId.slice(0, -1) + '2' };
    const created = { data: { ...record.data, Data, Title: 'Oracle', ConnectionPath: '', GeneratedTitle: true } };
    gridRows.set(created, el(listRoot, base + ';row_1', 'Oracle'));
    entries.push(created);
  });
  const treeRoot = { childNodes: [], isExpanded: () => true };
  const branch = { data: { text: 'Базы данных' }, parentNode: treeRoot, isExpanded: () => true };
  const leaf = { data: { text: 'Oracle', iconCls: record.data.IconCls }, parentNode: branch, isLeaf: () => true };
  treeRoot.cascadeBy = visit => [treeRoot, branch, leaf].forEach(visit);
  const decoyTid = base + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Хранилища_данных>Oracle;TreeText';
  el(tree, decoyTid, 'Oracle', () => assert.fail('Warehouse leaf clicked'));
  Object.assign(cmp(tree), { getStore: () => ({ getRoot: () => treeRoot }),
    getView: () => ({ getNode: () => vendor, getRecord: () => leaf }) });
  view.Items = { pnlConnectionsTree: cmp(tree) };
  const source = { getRange: () => entries.slice(), getCount: () => entries.length };
  const filter = { getDisabled: () => false, getProperty: () => 'ConnectionPath' };
  let sortDirection = 'ASC';
  const orderedEntries = () => {
    const rows = entries.filter(item => !filterByAddress || item.data.ConnectionPath === defaults.DatabasePath);
    if (sortBy) rows.sort((a, b) => a.data[sortBy].localeCompare(b.data[sortBy]) * (sortDirection === 'ASC' ? 1 : -1));
    return rows;
  };
  const visibleEntries = () => orderedEntries().filter(item => !collapsed.has(item.data[groupBy]));
  const store = {
    getRange: orderedEntries, getCount: () => orderedEntries().length,
    getFilters: () => ({ items: filterByAddress ? [filter] : [] }),
    getSorters: () => ({ items: sortBy ? [{ getProperty: () => sortBy, getDirection: () => sortDirection }] : [] }),
    getGrouper: () => groupBy ? { getProperty: () => groupBy } : null,
    getGroups: () => ({ items: [...new Set(orderedEntries().map(item => item.data[groupBy]))].map(key => ({
      getGroupKey: () => key,
      getRange: () => orderedEntries().filter(item => item.data[groupBy] === key),
    })) }),
  };
  view.Store = store;
  view.ListView = {
    el: { dom: listRoot }, getNode: item => visibleEntries().includes(item) ? gridRows.get(item) : null,
    getRecord: node => [...gridRows].find(([, element]) => element === node)?.[0],
    groupingFeature: { isExpanded: key => !collapsed.has(key), collapse: key => collapsed.add(key),
      expand: key => collapsed.delete(key) },
    getSelectionModel: () => ({ deselectAll: () => { selected = []; }, select: records => { selected = records; } }),
  };
  globals.bg.ext = { GetStoreSource: () => source, GetSelectedGridRecords: () => selected };
  el(listRoot, base + ';tbrActions;btnConfigConnection', 'Настроить', open);
  el(listRoot, base + ';tbrActions;btnConnect', 'Подключить', () => {
    assert.deepEqual(selected, [record]);
    record.data.ConnectionStatus = record.data.ConnectionStatus === 1 ? 2 : 1;
  });

  el(listRoot, base + ';tbrActions;btnTestConnection', 'Тестировать', () => {
    assert.deepEqual(selected, [record]);
    testConnection(applied.DatabasePath, applied.Login, true);
  });

  function dialog(title, message, answers) {
    const box = el(document.body, 'msgbox', '', undefined, 'x-message-box');
    const msg = el(box, 'msgbox;cnt;cnt;cmp', message);
    globals.Ext.Msg = Object.assign(cmp(box), { cfg: { title }, msg: { el: { dom: msg } } });
    for (const [name, caption, fn] of answers) {
      el(box, 'msgbox;tlb;' + name, caption, () => { box.remove(); fn(); });
    }
    return globals.Ext.Msg;
  }

  function testConnection(address, login, list = false) {
    const errorResult = (message, detail, next = () => {}) => {
      const error = dialog('Loginom 7.4.2', message, [['ok', 'OK', next]]);
      if (detail) el(error.el.dom, 'msgbox;cnt;cnt;MessagesView', detail);
      globals.bg.ext.errormessage = { ErrorMsg: { FInstance: { FMessageBox: error } } };
    };
    if (foreignTestError) {
      errorResult('Ошибка сохранения параметров интерфейса');
      return;
    }
    if (address === '') {
      errorResult('Не указана строка подключения');
      return;
    }
    const prompt = el(document.body, 'DBLoginPromptForm', '', undefined, 'x-window');
    cmp(prompt).$className = 'bg.app.view.DBLoginPromptForm';
    const promptField = (name, value, readOnly) => {
      const field = el(prompt, 'DBLoginPromptForm;' + name);
      const input = ui.addElement(field, 'input', { ext: {} });
      input.value = value;
      input.type = name === 'edtPassword' ? 'password' : 'text';
      Object.assign(cmp(field), { getValue: () => input.value, readOnly, inputEl: { dom: input } });
      handlers.set(input, nextValue => { input.value = nextValue; });
      return input;
    };
    promptField('edtDatabaseTag', 'Oracle', true);
    promptField('edtDatabasePath', address, true);
    const loginInput = promptField('edtLogin', login, false);
    const passwordInput = promptField('edtPassword', '', false);
    document.activeElement = login ? passwordInput : loginInput;
    el(prompt, 'DBLoginPromptForm;btnCancel', 'Отмена', () => {
      prompt.remove();
      if (list) record.data.ConnectionStatus = 3;
      if (layeredTestError) errorResult('Тестирование соединения', undefined,
        () => errorResult('Тестирование соединения', 'Подключение прервано'));
      else errorResult('Подключение прервано');
    });
    el(prompt, 'DBLoginPromptForm;btnApply', 'Подключиться', () => {
      assert.equal(loginInput.value, 'synthetic-user');
      assert.equal(passwordInput.value, 'synthetic-value');
      prompt.remove();
      errorResult('Ошибка проверки подключения',
        address.startsWith('127.') ? 'Connection refused: ' + address : 'Cannot load OCI: libclntsh.so');
    });
  }

  function open() {
    if (record.data.ConnectionStatus === 1) {
      if (suppressWarning) {
        record.data.ConnectionStatus = 0;
        return open();
      }
      const box = dialog('Loginom 7.4.2', 'Настройка узла приведет к его деактивации.', [
        ['yes', 'Да', () => { record.data.ConnectionStatus = 0; open(); }],
        ['no', 'Да, больше не спрашивать', () => assert.fail('Profile setting changed')],
        ['cancel', 'Нет', () => {}],
      ]);
      if (disableWarningYes) {
        cmp(box.el.dom.querySelectorAll('[data-tid="msgbox;tlb;yes"]')[0]).disabled = true;
      }
      return;
    }
    const root = el(document.body, wizardTid);
    const formTid = wizardTid + ';OracleUniDACDBConnectionWizard';
    const panel = el(root, formTid);
    const parent = { ParentNode: connections, FConnectionNode: Data, Guid: Data.Guid };
    navigate({ ParentNode: parent }, { FView: { el: { dom: root } }, FModelNode: Data });
    const draft = { ...applied };
    let switchedToPool = false;
    const field = (parent, tid, read, disabled = () => false, toggle) => {
      const node = el(parent, tid);
      const input = ui.addElement(node, 'input', { tid: tid + ';InputEl' });
      Object.defineProperty(input, 'disabled', { get: disabled });
      Object.assign(cmp(node), { getValue: () => read(input), inputEl: { dom: input } });
      if (toggle) el(node, tid + ';DisplayEl', '', () => {
        assert.equal(disabled(), false);
        toggle();
      });
      return input;
    };
    for (const [name, value] of Object.entries(draft)) {
      const disabled = () => name === 'LoginPrompt'
        || name === 'ClearPoolOnDeactivate' && draft.SingleConnectionMode
        || name === 'ConnectionTimeout' && !draft.WithoutClient
        || name === 'BusyTimeout' && switchedToPool && !draft.SingleConnectionMode;
      const flag = typeof value === 'boolean';
      const input = field(panel, formTid + ';ped' + name + ';ValueControl',
        () => draft[name], disabled, flag ? () => {
          draft[name] = !draft[name];
          if (name === 'SingleConnectionMode' && !draft[name]) switchedToPool = true;
        } : undefined);
      input.value = String(value);
      if (name === 'DatabasePath' && draft.WithoutClient) {
        input.setAttribute('placeholder', 'host[:port]/ServiceName | host:port:SID');
      }
      handlers.set(input, v => { draft[name] = typeof value === 'number' ? (v === '' ? null : Math.round(Number(v))) : v; });
    }
    const password = field(panel, formTid + ';pedPassword;ValueControl', () => assert.fail('Password read'), () => true);
    password.type = 'password';
    cmp(el(root, wizardTid + ';cbxConnectionTitleMode')).getValue = () => automaticTitle;
    const readTitle = input => automaticTitle ? generatedTitle(draft.DatabasePath) : input.value;
    const title = field(root, wizardTid + ';fldLabel', readTitle);
    title.value = record.data.Title || 'Oracle';
    handlers.set(title, value => { title.value = value; });
    const comment = field(root, wizardTid + ';fldDescription', input => input.value);
    comment.value = appliedComment;
    handlers.set(comment, value => { comment.value = value; });
    el(panel, formTid + ';btnTestConnection', 'Тестировать', () => testConnection(draft.DatabasePath, draft.Login));
    const close = () => { root.remove(); selected = []; showList(); };
    el(root, wizardTid + ';btnClose', 'Закрыть', () => dialog(
      'Подтвердить', 'Вы действительно хотите закрыть мастер настройки?',
      [['yes', 'Да', close], ['no', 'Нет', () => {}]],
    ));
    el(root, wizardTid + ';btnDone', 'Готово', () => {
      for (const timeout of ['ConnectionTimeout', 'BusyTimeout']) if (draft[timeout] === null) draft[timeout] = 0;
      if (!draft.WithoutClient) draft.ConnectionTimeout = applied.ConnectionTimeout;
      if (draft.SingleConnectionMode) draft.ClearPoolOnDeactivate = applied.ClearPoolOnDeactivate;
      Object.assign(applied, draft);
      appliedComment = comment.value;
      record.data.Title = readTitle(title);
      record.data.ConnectionPath = applied.DatabasePath;
      if (flipSortOnApply) sortDirection = 'DESC';
      close();
    });
  }

  navigate(workflow, model);
  let tick = Date.now(), index = 0;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(value) {
      const selector = value.replace(/:visible$/, '');
      const query = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const locate = () => {
        const node = document.querySelectorAll(query).find(item => item.checkVisibility());
        assert.ok(node, 'A visible Studio control must match ' + selector);
        return node;
      };
      const click = async options => {
        const node = locate();
        if (options.trial) return;
        steps.push(node.getAttribute('data-tid'));
        await handlers.get(node)();
      };
      return { click, dblclick: click, fill: async input => handlers.get(locate())(input),
        press: async key => { if (key !== 'Tab') await click({}); } };
    },
  };
  const runtime = createActionRuntime({ ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page) });
  return { applied, steps, entries, collapsed, orderedEntries, visibleEntries,
    selection: () => selected.map(item => item.data.Data.Guid), async run(action, args = {}, cleanupComplete = !foreignTestError) {
    const op = findStudioOp('dock_connection_oracle');
    assert.ok(op, 'Oracle Dock operation must be registered');
    const { connection_id, ...ids } = request;
    const target = action === 'create' ? {} : { connection_id };
    const result = await runtime.runStudioOp(op, { ...ids, ...target, action, operation_id: 'oracle-' + ++index, ...args });
    assert.equal(result.cleanup_complete, cleanupComplete, JSON.stringify(result));
    if (!foreignTestError) assert.equal(controller.Node.data.node, workflow);
    assert.ok(!steps.some(tid => /;(btnSave|btnSaveAs)$/.test(tid)));
    return result;
  } };
}

test('restores a collapsed Oracle group after its edited card moves under label sorting', async () => {
  const fixture = oracleFixture({}, { groupBy: 'Group', sortBy: 'Title' });
  const neighbor = fixture.entries[1];
  const result = await fixture.run('update', { settings: { title: 'Zulu' }, expect: { title: 'Zulu' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.connection_id, connectionId);
  assert.equal(result.output.matches.title, true);
  assert.deepEqual(fixture.orderedEntries().map(item => item.data.Title), ['Sibling', 'Zulu']);
  assert.deepEqual([...fixture.collapsed], ['Oracle']);
  assert.deepEqual(fixture.selection(), [neighbor.data.Data.Guid]);
  assert.equal(fixture.steps.filter(tid => tid.endsWith(';btnDone')).length, 1);
});

test('confirms the applied automatic label and path by GUID after the original label group disappears', async () => {
  const fixture = oracleFixture({}, { groupBy: 'Title', sortBy: 'ConnectionPath', automaticTitle: true });
  const neighbor = fixture.entries[1];
  const address = 'SYNTHETIC_TNS_ZULU';
  const result = await fixture.run('update', {
    settings: { connection_string: address }, expect: { connection_string: address, title: address },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.connection_id, connectionId);
  assert.deepEqual(result.output.matches, { connection_string: true, title: true });
  assert.deepEqual(fixture.visibleEntries(), [neighbor, fixture.entries[0]]);
  assert.deepEqual(fixture.selection(), [neighbor.data.Data.Guid]);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_TNS/);
});

test('refuses a path-only edit before it can move a card in a collapsed path-sorted group', async () => {
  const fixture = oracleFixture({}, { groupBy: 'Group', sortBy: 'ConnectionPath' });
  const neighbor = fixture.entries[1];
  const result = await fixture.run('update', { settings: { connection_string: 'SYNTHETIC_TNS_ZULU' } });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ORACLE_UPDATE_EXPOSURE_UNVERIFIED');
  assert.equal(result.effect_possible, false);
  assert.equal(fixture.applied.DatabasePath, defaults.DatabasePath);
  assert.deepEqual(fixture.orderedEntries(), fixture.entries);
  assert.deepEqual([...fixture.collapsed], ['Oracle']);
  assert.deepEqual(fixture.selection(), [neighbor.data.Data.Guid]);
  assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnDone')));
});

test('allows path edits in a collapsed vendor group when the path is outside the sort keys', async () => {
  const fixture = oracleFixture({}, { groupBy: 'Group', sortBy: 'Title' });
  const result = await fixture.run('update', {
    settings: { connection_string: 'SYNTHETIC_TNS_ZULU' },
    expect: { connection_string: 'SYNTHETIC_TNS_ZULU' },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.matches.connection_string, true);
  assert.deepEqual(fixture.orderedEntries(), fixture.entries);
  assert.deepEqual(fixture.visibleEntries(), []);
  assert.deepEqual(fixture.selection(), [fixture.entries[1].data.Data.Guid]);
});

test('refuses to blank an Oracle title when the wizard fallback would hide a collapsed group change', async () => {
  const fixture = oracleFixture({}, { groupBy: 'Title' });
  const result = await fixture.run('update', { settings: { title: '' } });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ORACLE_UPDATE_EXPOSURE_UNVERIFIED');
  assert.equal(fixture.entries[0].data.Title, 'Oracle');
  assert.deepEqual(fixture.visibleEntries(), [fixture.entries[1]]);
  assert.deepEqual(fixture.selection(), [fixture.entries[1].data.Data.Guid]);
  assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnDone')));
});

test('reports unconfirmed cleanup when the sort direction changes with the same row order', async () => {
  const fixture = oracleFixture({}, { sortBy: 'Title', flipSortOnApply: true, initiallySelected: true });
  const result = await fixture.run('update', { settings: { system_tables: true } }, false);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'ORACLE_UNCONFIRMED');
  assert.equal(result.effect_possible, true);
  assert.equal(fixture.applied.SystemTables, true);
  assert.deepEqual(fixture.selection(), [connectionId]);
  assert.equal(fixture.steps.filter(tid => tid.endsWith(';btnDone')).length, 1);
});

test('rejects both clear_pool changes in the final single-session mode before applying any field', async () => {
  for (const applied of [false, true]) {
    for (const singleSession of [false, true]) {
      const fixture = oracleFixture({ ClearPoolOnDeactivate: applied, SingleConnectionMode: singleSession });
      const result = await fixture.run('update', {
        settings: { clear_pool: !applied, single_session: true, system_tables: true },
      });
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'ORACLE_CLEAR_POOL_REQUIRES_POOL');
      assert.equal(result.effect_possible, false);
      assert.equal(fixture.applied.ClearPoolOnDeactivate, applied);
      assert.equal(fixture.applied.SingleConnectionMode, singleSession);
      assert.equal(fixture.applied.SystemTables, false);
      assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnDone')));
    }
  }
});

test('keeps the applied clear_pool and OCI timeout, while persisting busy_timeout through the return to pool', async () => {
  const fixture = oracleFixture({
    ClearPoolOnDeactivate: true, WithoutClient: true, ConnectionTimeout: 14, BusyTimeout: 12, SingleConnectionMode: true,
  });
  const result = await fixture.run('update', {
    settings: { clear_pool: true, without_client: false, connection_timeout: 22, busy_timeout: 27, single_session: false },
    expect: { clear_pool: true, connection_timeout: 14, busy_timeout: 27 },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.matches, { clear_pool: true, connection_timeout: true, busy_timeout: true });
  assert.equal(result.output.connection_timeout_discarded, true);
  assert.equal(fixture.applied.SingleConnectionMode, false);
  assert.equal(fixture.applied.ClearPoolOnDeactivate, true);
  assert.equal(fixture.applied.ConnectionTimeout, 14);
  assert.equal(fixture.applied.BusyTimeout, 27);
  assert.equal(result.output.settings.editable.busy_timeout, true);
});

test('activation only confirms the flag, and requires explicit permission for each status change', async () => {
  const fixture = oracleFixture();
  const activate = await fixture.run('connect', { allow_activation: true });
  assert.equal(activate.status, 'SUCCEEDED', JSON.stringify(activate));
  assert.equal(activate.output.status, 'on');
  assert.equal(activate.output.live_verified, false);
  const inactive = await fixture.run('disconnect', { allow_deactivate: true });
  assert.equal(inactive.status, 'SUCCEEDED', JSON.stringify(inactive));
  assert.equal(inactive.output.status, 'off');
  assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnTestConnection')));
});

test('cancels the owned login prompt without publishing the draft address or login or applying edits', async () => {
  const fixture = oracleFixture();
  const result = await fixture.run('test', {
    settings: { connection_string: 'SYNTHETIC_DRAFT_TNS', login: 'synthetic-user' },
    expect: { connection_string: 'SYNTHETIC_TNS', login: '' },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_result, 'prompt_cancelled');
  assert.equal(result.output.live_verified, false);
  assert.equal(result.output.prompt_seen, true);
  assert.equal(result.output.prompt_initial_focus, 'password');
  assert.deepEqual(result.output.matches, { connection_string: true, login: true });
  assert.ok(fixture.steps.includes('DBLoginPromptForm;btnCancel'));
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC|synthetic-user/);
  assert.equal(fixture.applied.DatabasePath, 'SYNTHETIC_TNS');
  assert.equal(fixture.applied.Login, '');
});

test('refuses to open active configuration when native prompting cannot be guaranteed', async () => {
  for (const suppressWarning of [true, false]) {
    const fixture = oracleFixture({}, { suppressWarning });
    await fixture.run('connect', { allow_activation: true });
    const result = await fixture.run('active_warning', { allow_deactivate: true, decision: 'cancel' });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'ORACLE_WARNING_NOT_GUARANTEED');
    assert.equal(fixture.entries[0].data.ConnectionStatus, 1);
    assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnConfigConnection')));
  }
});

test('explicit consent to deactivate uses the owned native warning and checks the final status', async () => {
  const fixture = oracleFixture();
  await fixture.run('connect', { allow_activation: true });
  const result = await fixture.run('active_warning', { allow_deactivate: true, decision: 'deactivate' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.status, 'untested');
  assert.ok(fixture.steps.includes('msgbox;tlb;yes'));
  assert.ok(!fixture.steps.includes('msgbox;tlb;no'));
});

test('cleans up an owned warning through native Cancel if the affirmative control cannot be used', async () => {
  const fixture = oracleFixture({}, { disableWarningYes: true });
  await fixture.run('connect', { allow_activation: true });
  const result = await fixture.run('active_warning', { allow_deactivate: true, decision: 'deactivate' });
  assert.notEqual(result.status, 'SUCCEEDED');
  assert.equal(fixture.entries[0].data.ConnectionStatus, 1);
  assert.deepEqual(fixture.steps.filter(tid => tid.startsWith('msgbox;tlb;')), ['msgbox;tlb;cancel']);
});

test('refuses to apply an address edit when an active filter cannot be restored safely', async () => {
  const fixture = oracleFixture({}, { filterByAddress: true, initiallySelected: true });
  const result = await fixture.run('update', { settings: { connection_string: 'SYNTHETIC_OTHER' } });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ORACLE_UPDATE_EXPOSURE_UNVERIFIED');
  assert.equal(fixture.applied.DatabasePath, defaults.DatabasePath);
  assert.equal(fixture.entries[0].data.Data.Guid, connectionId);
  assert.deepEqual(fixture.selection(), [connectionId]);
  assert.ok(!fixture.steps.some(tid => /;(btnConfigConnection|btnDone)$/.test(tid)));
});

test('observes BusyTimeout on a fresh opening, after switching back to pool and after reopening', async () => {
  const fixture = oracleFixture({ BusyTimeout: 27 });
  const result = await fixture.run('read', { inspect_busy_timeout: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.busy_timeout_editable, { fresh: true, returned_to_pool: false, reopened: true });
  assert.equal(result.output.settings.busy_timeout, 27);
  assert.equal(fixture.applied.BusyTimeout, 27);
  assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnDone')));
});

test('applies fractional Oracle timer entries after native rounding and verifies both values', async () => {
  const fixture = oracleFixture({ WithoutClient: true });
  const result = await fixture.run('update', {
    settings: { busy_timeout: 1.5, connection_timeout: 2.5 },
    expect: { busy_timeout: 2, connection_timeout: 3 },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.matches, { busy_timeout: true, connection_timeout: true });
});

test('reports the Direct address formats from the native hint without exposing the address', async () => {
  const fixture = oracleFixture({ WithoutClient: true, DatabasePath: 'SYNTHETIC_DIRECT' });
  const result = await fixture.run('read');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.direct_address_formats, ['host[:port]/ServiceName', 'host:port:SID']);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_DIRECT/);
});

test('explicitly applies the same Oracle draft only after the OCI error is acknowledged', async () => {
  const fixture = oracleFixture({ DatabasePath: 'SYNTHETIC_OLD_TNS' });
  const settings = { connection_string: 'SYNTHETIC_TNS', login: 'synthetic-login', comment: 'synthetic-comment' };
  const result = await fixture.run('update', { settings, expect: settings, test_oci_before_apply: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_result, 'oci_unavailable');
  assert.deepEqual(result.output.matches, { connection_string: true, login: true, comment: true });
  const ordered = fixture.steps.filter(tid => /;(btnConfigConnection|btnTestConnection|ok|btnDone)$/.test(tid));
  assert.deepEqual(ordered.map(tid => tid.split(';').at(-1)),
    ['btnConfigConnection', 'btnTestConnection', 'ok', 'btnDone', 'btnConfigConnection']);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-(login|comment)|SYNTHETIC_TNS|libclntsh/);
});

test('distinguishes empty, Direct SID, Direct ServiceName and OCI tests without returning diagnostics', async () => {
  const cases = [
    ['', false, 'cancel', 'empty_address'],
    ['127.0.0.1:1:SYNTHETIC_SID', true, 'submit_synthetic', 'connection_refused'],
    ['127.0.0.1:1/SYNTHETIC_SERVICE', true, 'submit_synthetic', 'connection_refused'],
    ['SYNTHETIC_TNS', false, 'submit_synthetic', 'oci_unavailable'],
  ];
  for (const [DatabasePath, WithoutClient, prompt, expected] of cases) {
    const fixture = oracleFixture({ DatabasePath, WithoutClient });
    const result = await fixture.run('test', { prompt });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.test_result, expected);
    assert.equal(result.output.prompt_seen, Boolean(DatabasePath));
    assert.equal(result.output.live_verified, false);
    assert.doesNotMatch(JSON.stringify(result), /libclntsh|SYNTHETIC|synthetic-value|Connection refused/);
  }
});

test('creates a blank Oracle card by the exact database leaf when an Oracle label already exists', async () => {
  const fixture = oracleFixture();
  const result = await fixture.run('create');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.connection_id, connectionId.slice(0, -1) + '2');
  assert.equal(result.output.status, 'untested');
  assert.equal(fixture.entries.length, 2);
  assert.equal(fixture.entries[0].data.ConnectionPath, 'SYNTHETIC_TNS');
  assert.equal(fixture.entries[1].data.ConnectionPath, '');
});

test('accepts integer timeout boundaries and preserves the previously applied clear_pool in a single session', async () => {
  const fixture = oracleFixture({ ClearPoolOnDeactivate: true, WithoutClient: true });
  const result = await fixture.run('update', {
    settings: { clear_pool: true, single_session: true, busy_timeout: 2073600, connection_timeout: null },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.clear_pool, true);
  assert.equal(result.output.settings.editable.clear_pool, false);
  assert.equal(result.output.settings.busy_timeout, 2073600);
  assert.equal(result.output.settings.connection_timeout, 0);
  for (const value of [-1, 2073601, 'letters']) {
    await assert.rejects(() => fixture.run('update', { settings: { busy_timeout: value } }), /Invalid/);
  }
  await assert.rejects(() => fixture.run('read', { expect: { busy_timeout: 1.5 } }), /Invalid/);
  assert.equal(fixture.steps.filter(tid => tid.endsWith(';btnDone')).length, 1);
});

test('keeps the edited wizard open on request and then discards the draft with the original applied values', async () => {
  const fixture = oracleFixture({ WithoutClient: true });
  const result = await fixture.run('cancel', {
    settings: { connection_string: 'SYNTHETIC_DRAFT_TNS', login: 'synthetic-user', busy_timeout: 1, connection_timeout: 0 },
    keep_then_discard: true, expect: { connection_string: 'SYNTHETIC_TNS', login: '', busy_timeout: 0, connection_timeout: 20 },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.discarded, true);
  assert.equal(result.output.kept_draft, true);
  assert.ok(Object.values(result.output.matches).every(Boolean));
  assert.ok(!fixture.steps.some(tid => tid.endsWith(';btnDone')));
});

test('returns the applied value comparisons for a completed list test', async () => {
  const fixture = oracleFixture();
  const result = await fixture.run('test', { scope: 'list', expect: { connection_string: 'SYNTHETIC_TNS', login: '' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_result, 'prompt_cancelled');
  assert.equal(result.output.status, 'error');
  assert.deepEqual(result.output.matches, { connection_string: true, login: true });
  assert.equal(result.output.settings, undefined);
});

test('uses the specific result from the next native test dialog, including diagnostics in MessagesView', async () => {
  const fixture = oracleFixture({}, { layeredTestError: true });
  const result = await fixture.run('test', { scope: 'list' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_result, 'prompt_cancelled');
  assert.equal(result.output.status, 'error');
  assert.equal(fixture.steps.filter(tid => tid === 'msgbox;tlb;ok').length, 2);
});

test('does not acknowledge an unrelated native error while an Oracle test is pending', async () => {
  const fixture = oracleFixture({}, { foreignTestError: true });
  const result = await fixture.run('test');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.cleanup_complete, false);
  assert.ok(!fixture.steps.includes('msgbox;tlb;ok'));
  assert.doesNotMatch(JSON.stringify(result), /параметров интерфейса/);
});
